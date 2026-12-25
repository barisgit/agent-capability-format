import { existsSync } from "node:fs";
import path from "node:path";
import { type Diagnostic, readCapletConfig, targetIds } from "@caplet/core";
import { type ArgsDef, defineCommand } from "citty";
import { ownedPathViolations, readSidecar, sidecarPath } from "../apply/sidecar.js";
import { appliedCounts, claudeJson, printClaude } from "../internal/apply-flow.js";
import { applyEmitPlan } from "../internal/apply-plan.js";
import { readCwd, readExplicitScope, validationError } from "../internal/args.js";
import { runCommandSafely } from "../internal/command.js";
import { printJson, readJson } from "../internal/json.js";
import { removeManifestEntries } from "../internal/manifest.js";
import { refuseMissingManifests } from "../internal/missing-manifest.js";
import { exitCodeForDiagnostics, printDiagnostics, reporter } from "../internal/output.js";
import { displayPath } from "../internal/plan-view.js";
import { planRemoval, type RemovalRoot, removalRoots } from "../internal/removal.js";
import { inferScope, resolveScopeRoots } from "../internal/scopes.js";
import { specToCittyArgs } from "../internal/spec.js";
import { requestedTargets } from "../internal/target-selection.js";
import { checkUnrecordedRegions } from "../internal/unrecorded-regions.js";

export const removeCommand = defineCommand({
  meta: { name: "remove", description: "remove a capability and its managed output" },
  args: specToCittyArgs("remove") as ArgsDef,
  async run(context) {
    await runCommandSafely("remove", context.args, () => removeCapabilities(context.args));
  },
});

/**
 * Removes the named capabilities from the manifest and deletes their managed output. Every output
 * root is checked first, so a refused removal changes nothing.
 */
async function removeCapabilities(args: Record<string, unknown>): Promise<void> {
  const names = removalNames(args);
  const cwd = readCwd(args);
  process.chdir(cwd);
  const json = readJson(args);
  // Output roots come from caplet.yml, so an unreadable one would aim cleanup at the wrong roots.
  const { config, diagnostics: configDiagnostics } = await readCapletConfig(cwd);
  const configError = configDiagnostics.find((diagnostic) => diagnostic.severity === "error");
  if (configError !== undefined) {
    throw validationError(
      `refusing to remove with invalid ${configError.path ?? "caplet.yml"}: ${configError.message}`,
      configError.code,
    );
  }
  const scope = await inferScope(readExplicitScope(args), cwd);
  const root = (await resolveScopeRoots(scope, cwd))[0];
  if (root === undefined) throw validationError(`unable to resolve ${scope} scope`);
  await refuseMissingManifests([root], cwd);
  const targets = requestedTargets(args) ?? [...targetIds];
  const resolvedCwd = path.resolve(cwd);
  const roots = removalRoots({ scopeRoot: root, targets, config, cwd: resolvedCwd });
  // Check every root before changing anything so a refused removal leaves the manifest,
  // the outputs and the sidecars as they were.
  const violations: string[] = [];
  for (const { installRoot, boundary } of roots) {
    const sidecar = await readSidecar(sidecarPath(installRoot));
    for (const name of names) {
      violations.push(...(await ownedPathViolations(sidecar, installRoot, name, boundary)));
    }
  }
  if (violations.length > 0) {
    throw validationError(
      `refusing to remove ${names.join(", ")}: ${violations.join("; ")}`,
      "acf.apply.outside-root",
    );
  }
  const unrecorded = await checkUnrecordedRegions(root, names, config, resolvedCwd);
  const plan = await planRemoval({ cwd: resolvedCwd, roots, names });
  const { keptSnapshots } = await removeManifestEntries(root, names);
  const applied = await applyEmitPlan(plan);
  const diagnostics: Diagnostic[] = [
    ...unrecorded,
    ...plan.diagnostics,
    ...applied.diagnostics,
    ...keptSnapshots.map(
      (snapshot): Diagnostic => ({
        severity: "warn",
        code: "acf.remove.snapshot-kept",
        path: snapshot,
        message: `left ${snapshot} in place: caplet's lock does not record installing it`,
      }),
    ),
  ];
  const exitCode = exitCodeForDiagnostics(diagnostics, args);
  const remaining = await remainingOutput(roots, names);
  if (json) {
    printJson("remove", exitCode === 0, diagnostics, {
      removed: names,
      remaining: remaining.files,
      scope,
      applied: appliedCounts(applied),
      ...claudeJson(applied.claude),
    });
  } else {
    const out = reporter(args);
    const { files } = appliedCounts(applied);
    if (remaining.files.length === 0) out.done(`Removed ${names.join(", ")} (${scope} scope)`);
    else {
      out.warn(
        `Removed ${names.join(", ")} from capabilities.yml (${scope} scope), but output of ${remaining.names.join(", ")} is still in place in ${remaining.files.map(displayPath).join(", ")}`,
      );
    }
    out.details([["Managed", `${files} managed ${files === 1 ? "file" : "files"} cleaned`]]);
    printClaude(out, applied.claude, "applied");
    printDiagnostics(diagnostics, args);
  }
  if (exitCode !== 0) process.exitCode = exitCode;
}

/** The files at `roots` caplet still records for `names` after a removal, and whose they are. */
async function remainingOutput(
  roots: readonly RemovalRoot[],
  names: readonly string[],
): Promise<{ names: string[]; files: string[] }> {
  const left = { names: new Set<string>(), files: new Set<string>() };
  for (const { installRoot } of roots) {
    for (const entry of (await readSidecar(sidecarPath(installRoot))).managed) {
      const file = path.resolve(installRoot, entry.path);
      if (!names.includes(entry.capability) || !existsSync(file)) continue;
      left.names.add(entry.capability);
      left.files.add(file);
    }
  }
  return { names: [...left.names], files: [...left.files].sort() };
}

/** The capability names given to `caplet remove`, each once; at least one is required. */
function removalNames(args: Record<string, unknown>): string[] {
  const positionals = Array.isArray(args._) ? args._ : [args.name];
  const names = [
    ...new Set(
      positionals.filter((value): value is string => typeof value === "string" && value !== ""),
    ),
  ];
  if (names.length === 0) throw validationError("name is required");
  return names;
}
