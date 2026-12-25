/** Refusal of a scope whose capabilities.yml is gone while caplet still has output installed. */
import {
  ACF_SYSTEM_OWNER,
  type Diagnostic,
  readCapletConfig,
  resolveScopeCapabilities,
  type ScopeRoot,
  targetIds,
} from "@caplet/core";
import { danglingManifest, missingManifestDiagnostic, readLockfile } from "@caplet/installer";
import { readSidecar, sidecarPath } from "../apply/sidecar.js";
import { validationError } from "./args.js";
import { exists } from "./fs.js";
import { scopeOutputRoots } from "./workflow.js";

/**
 * `acf.capabilities-yml.missing` when the scope has a dangling capabilities.yml link, or none while
 * its lock has entries, or a sidecar of any of its output roots records a capability that is no
 * longer in `capabilities/`: reading the missing file as empty would uninstall that. A hand-written
 * capability still in place needs no manifest.
 */
export async function missingManifest(
  root: ScopeRoot,
  cwd: string,
): Promise<Diagnostic | undefined> {
  if (await exists(root.manifestPath)) return undefined;
  const locked = ((await readLockfile(root.lockPath))?.entries.length ?? 0) > 0;
  const refused = locked || (await danglingManifest(root.manifestPath));
  if (!refused && !(await recordsGoneCapability(root, cwd))) return undefined;
  return await missingManifestDiagnostic(root);
}

/** Stops a command, before it changes any scope, on the first {@link missingManifest}. */
export async function refuseMissingManifests(
  roots: readonly ScopeRoot[],
  cwd: string,
): Promise<void> {
  for (const root of roots) {
    const missing = await missingManifest(root, cwd);
    if (missing !== undefined) throw validationError(missing.message, missing.code);
  }
}

/** Whether a sidecar of the scope, for any known target, records a capability no longer there. */
async function recordsGoneCapability(root: ScopeRoot, cwd: string): Promise<boolean> {
  const { config } = await readCapletConfig(cwd);
  const { capabilities } = await resolveScopeCapabilities(root, { lock: null });
  const known = new Set([
    ACF_SYSTEM_OWNER,
    ...capabilities.map((capability) => capability.manifest.name),
  ]);
  for (const { installRoot } of scopeOutputRoots(root, targetIds, config, cwd)) {
    const { managed } = await readSidecar(sidecarPath(installRoot));
    if (managed.some((entry) => !known.has(entry.capability))) return true;
  }
  return false;
}
