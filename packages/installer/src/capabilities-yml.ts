import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  type CapabilitiesYml,
  CREDENTIAL_IN_URL,
  capabilitiesYmlKnownKeys,
  capabilitiesYmlSchema,
  closestKey,
  type Diagnostic,
  isErrno,
  linkTarget,
  parseYaml,
  pushZodIssues,
  type ScopeRoot,
  sourceUrlCredentialProblem,
  validateApplicabilityDecl,
} from "@caplet/core";
import { entrySourceId, readLockfile } from "./lockfile.js";

/**
 * Reads and validates a scope's `capabilities.yml`. A missing file (or a
 * dangling link) reads as an empty manifest with `missing` set, which is only what the user wants
 * while nothing is installed ({@link missingManifestDiagnostic}). Unparseable or invalid content, or a source URL carrying credentials, yields
 * error diagnostics and an empty manifest, so nothing from it is used; duplicate source
 * entries are reported and kept.
 */
export async function readCapabilitiesYml(
  manifestPath: string,
): Promise<{ value: CapabilitiesYml; diagnostics: Diagnostic[]; missing?: true }> {
  let raw: string;
  try {
    raw = await readFile(manifestPath, "utf8");
  } catch (error) {
    if (isErrno(error, "ENOENT"))
      return { value: emptyCapabilitiesYml(), diagnostics: [], missing: true };
    throw error;
  }

  const diagnostics: Diagnostic[] = [];
  let parsedYaml: unknown;
  try {
    parsedYaml = parseYaml(raw);
  } catch (error) {
    diagnostics.push({
      severity: "error",
      code: "acf.capabilities-yml.invalid",
      message: error instanceof Error ? error.message : "invalid capabilities.yml",
      path: manifestPath,
    });
    return { value: emptyCapabilitiesYml(), diagnostics };
  }

  const parsed = capabilitiesYmlSchema.safeParse(parsedYaml);
  if (!parsed.success) {
    describeUnknownKeys(parsed.error.issues);
    pushZodIssues(diagnostics, parsed.error, manifestPath, {
      baseCode: "acf.capabilities-yml.invalid",
      unknownKeyCode: "acf.capabilities-yml.unknown-key",
    });
    return { value: emptyCapabilitiesYml(), diagnostics };
  }

  const value = parsed.data as CapabilitiesYml;
  const credentialDiagnostics = credentialSourceDiagnostics(value, manifestPath);
  if (credentialDiagnostics.length > 0) {
    // Nothing from this manifest is used: any later message naming the entry could echo it.
    return { value: emptyCapabilitiesYml(), diagnostics: credentialDiagnostics };
  }
  for (const entry of value.capabilities)
    validateApplicabilityDecl(entry, diagnostics, manifestPath);
  if (diagnostics.some((diagnostic) => diagnostic.severity === "error"))
    return { value: emptyCapabilitiesYml(), diagnostics };
  diagnostics.push(...duplicateEntryDiagnostics(value, path.dirname(manifestPath)));
  return { value, diagnostics };
}

/** Whether the missing `manifestPath` is a dangling link, which proves the scope had a manifest. */
export async function danglingManifest(manifestPath: string): Promise<boolean> {
  return (await linkTarget(manifestPath)) !== manifestPath;
}

/**
 * `acf.capabilities-yml.missing`: the scope has no manifest while something is installed for it,
 * or only a dangling link, so its absence must not uninstall or reselect anything. Names both ways
 * out; `caplet init` creates only a project manifest.
 */
export async function missingManifestDiagnostic(root: ScopeRoot): Promise<Diagnostic> {
  const { manifestPath, scope } = root;
  const empty =
    scope === "project"
      ? "run `caplet init` in the project to create an empty one"
      : `write \`{ acf: 1, capabilities: [] }\` to ${manifestPath}`;
  if (await danglingManifest(manifestPath)) {
    // Without a lock an empty manifest does not deselect the snapshots an earlier one installed.
    const unlocked =
      (await readLockfile(root.lockPath)) === null
        ? ` The lock is missing too, so also delete what you do not want from ${root.capabilitiesDir}: caplet would treat it as hand-written.`
        : "";
    return {
      severity: "error",
      code: "acf.capabilities-yml.missing",
      message: `capabilities.yml at ${manifestPath} is a dangling link to ${await linkTarget(manifestPath)}, so caplet cannot tell what the ${scope} scope selects and changed nothing. Restore that file, or ${empty} and run \`caplet apply\` to uninstall what it selected.${unlocked}`,
      path: manifestPath,
    };
  }
  return {
    severity: "error",
    code: "acf.capabilities-yml.missing",
    message: `capabilities.yml is missing at ${manifestPath}, but caplet still has capabilities installed for the ${scope} scope, so nothing was changed. Restore the file to keep them, or ${empty} and run \`caplet apply\` to uninstall them.`,
    path: manifestPath,
  };
}

function describeUnknownKeys(
  issues: { code: string; keys?: string[]; path: PropertyKey[]; message: string }[],
): void {
  for (const issue of issues) {
    if (issue.code !== "unrecognized_keys" || issue.keys === undefined) continue;
    const pathKey = issue.path
      .filter((segment): segment is string => typeof segment === "string")
      .join(".");
    const knownKeys = capabilitiesYmlKnownKeys[pathKey] ?? [];
    issue.message = issue.keys
      .map((key) => {
        const suggestion = closestKey(key, knownKeys);
        const hint = suggestion === undefined ? "" : ` — did you mean "${suggestion}"?`;
        return `unknown key "${key}"${hint}`;
      })
      .join("; ");
  }
}

function credentialSourceDiagnostics(value: CapabilitiesYml, manifestPath: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  value.capabilities.forEach((entry, index) => {
    if (entry.source.kind !== "git") return;
    const problem = sourceUrlCredentialProblem(entry.source.url);
    if (problem === null) return;
    diagnostics.push({
      severity: "error",
      code: CREDENTIAL_IN_URL,
      message: problem,
      path: manifestPath,
      data: { index },
    });
  });
  return diagnostics;
}

function duplicateEntryDiagnostics(value: CapabilitiesYml, manifestDir: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const seen = new Set<string>();
  for (const entry of value.capabilities) {
    const id = entrySourceId(entry, manifestDir);
    if (seen.has(id)) {
      diagnostics.push({
        severity: "error",
        code: "acf.capabilities-yml.duplicate-entry",
        message: `duplicate capabilities.yml source: ${id}`,
        path: manifestDir,
        data: { sourceId: id },
      });
    }
    seen.add(id);
  }
  return diagnostics;
}

function emptyCapabilitiesYml(): CapabilitiesYml {
  return { acf: 1, capabilities: [] };
}
