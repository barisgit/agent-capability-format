/**
 * The stale sweep of planning: the sidecar entries a plan no longer wants, and the removals,
 * kept drifted files and forced re-records that follow from them.
 */
import path from "node:path";
import {
  ACF_SYSTEM_OWNER,
  type AcfCapability,
  type AcfOwnership,
  type CapletConfig,
  type Diagnostic,
  type ScopeRoot,
  type TargetId,
} from "@caplet/core";
import { resolveDiffPath } from "../apply/apply-diffs.js";
import {
  diskDriftFs,
  hashOwnedRegions,
  type ManagedEntry,
  ownershipKey,
  ownsRegions,
  readSidecar,
  relativeSidecarPath,
  sidecarPath,
} from "../apply/sidecar.js";
import type { ClaudeRootPlan } from "./claude-marketplace.js";
import { physicalPath } from "./fs.js";
import { displayPath } from "./plan-view.js";
import {
  effectiveRefusal,
  RefusalRemovals,
  type RefusedOutput,
  type RefusedUnit,
  refusedDriftDiagnostic,
  refusedUnitOf,
} from "./refused-output.js";
import {
  type EmittedDiff,
  type OutputRoot,
  plannedRemoval,
  type RootContext,
  type StaleSidecarEntry,
  scopeOutputRoots,
  sidecarOwner,
} from "./workflow.js";

/**
 * The facet keys ({@link capabilityFacetKeys}) of each capability of one scope that apply to a
 * reader of the shared skills root this run does not plan: a configured default target, or any
 * known reader when the run plans none.
 */
export type ScopeFacets = ReadonlyMap<string, ReadonlySet<string>>;

/** The plan's scopes, targets and desired diffs the sweep compares the sidecars against. */
export type SweepInput = {
  scopes: readonly ScopeRoot[];
  targets: readonly TargetId[];
  config: CapletConfig;
  cwd: string;
  desired: readonly EmittedDiff[];
  /** {@link ScopeFacets} by scope. */
  unplannedReaderFacets: ReadonlyMap<string, ScopeFacets>;
  /** `<install root>\0<capability>` pairs a held capability keeps. */
  keptOutput: ReadonlySet<string>;
  /** What a refusal removes of a blocked capability's earlier output, by the same key. */
  refusedOutput: ReadonlyMap<string, RefusedOutput>;
  /** `physicalPath`s of the files caplet cannot edit; their entries stay as recorded. */
  uneditable: ReadonlySet<string>;
  /** Claude install roots of the plan, which decide whether a removal is a migration. */
  claudeRoots: readonly ClaudeRootPlan[];
};

/** The removals and bookkeeping the sweep adds to the plan. */
export type SweepResult = {
  deletes: EmittedDiff[];
  /** `acf.apply.drift` for each removal kept because the user changed its owned regions. */
  diagnostics: Diagnostic[];
  /** {@link diffPathKey}s of paths to apply even when their bytes are already as planned. */
  forcedPaths: ReadonlySet<string>;
  /** `<capability>\0<path>` of each stale entry, by install root. */
  staleByRoot: Map<string, Set<string>>;
  staleEntries: StaleSidecarEntry[];
  /** The context of every output root the sweep read, by install root. */
  rootContexts: Map<string, RootContext>;
};

/**
 * Finds sidecar entries the plan no longer wants and plans their removal.
 *
 * An owned region is stale when no desired diff of the same capability owns it at the same path.
 * Native roots belong to a selected target whose plan is complete, so any stale region there is
 * removed, including a renamed skill's directory, a file dropped from a kept skill and a renamed
 * MCP server key. The canonical root is shared with targets this run may not have planned, so an
 * entry there is kept while its capability and facet still apply to a reader of that root this
 * run did not plan, unless this run planned that facet into the canonical root. Regions another capability now owns are released without a
 * delete, and a partly stale entry forces its path so the remaining regions are re-recorded. An
 * entry whose regions are all still desired, but which no desired diff records with exactly those
 * regions, is superseded and goes the same way, deleting nothing.
 * A refusal fails closed: the earlier output of the refused components of a blocked capability
 * (`refusedOutput`) is removed and the rest stays as installed; a whole refusal, or one whose
 * earlier output cannot be told apart per component, removes all of it. Each removal is reported
 * once as `acf.support.removed` with the refusal's recovery; a refused region kept because the
 * user edited the file gets `acf.apply.drift` naming the refused component instead.
 *
 * Entries for regions of a file caplet cannot edit safely (`uneditable`) stay as they are.
 *
 * A removal whose owned regions no longer hash to the sidecar's record was edited by the user, so
 * it is not planned: the file and its entry stay and `acf.apply.drift` says why, on every plan
 * until the user deletes or restores the content. The exception is the retirement of loose
 * Claude output for a capability that became a plugin (a `registered` gate), which keeps the
 * removal flagged `drifted` for the migration to release.
 */
export async function sweepStaleSidecarEntries(input: SweepInput): Promise<SweepResult> {
  const desired = desiredOwnership(input.desired);
  const result: SweepAccumulator = {
    deletes: [],
    diagnostics: [],
    forcedPaths: new Set(),
    staleByRoot: new Map(),
    staleEntries: [],
    rootContexts: new Map(),
  };
  const removals = new RefusalRemovals();
  for (const scopeRoot of input.scopes) {
    const scopeFacets = input.unplannedReaderFacets.get(scopeRoot.scope);
    for (const root of scopeOutputRoots(scopeRoot, input.targets, input.config, input.cwd)) {
      if (result.rootContexts.has(root.installRoot)) continue;
      result.rootContexts.set(root.installRoot, root.context);
      const sidecar = await readSidecar(sidecarPath(root.installRoot));
      const refusals = new Map<string, RefusedOutput>();
      for (const entry of sidecar.managed) {
        const refused = input.refusedOutput.get(`${root.installRoot}\u0000${entry.capability}`);
        if (refused === undefined || refusals.has(entry.capability)) continue;
        const capability = entry.capability;
        refusals.set(
          capability,
          effectiveRefusal(refused, sidecar.managed, capability, root.installRoot),
        );
      }
      for (const entry of sidecar.managed) {
        if (entry.capability === ACF_SYSTEM_OWNER) continue;
        sweepEntry(entry, { root, desired, scopeFacets, input, result, refusals, removals });
      }
    }
  }
  result.diagnostics.push(...removals.diagnostics());
  return result;
}

/**
 * The key of the file a plan item writes, `<install root>\0<sidecar path>`, as
 * {@link SweepResult.forcedPaths} holds it.
 */
export function diffPathKey(item: EmittedDiff): string {
  const relative = relativeSidecarPath(
    item.installRoot,
    resolveDiffPath(item.installRoot, item.diff.path),
  );
  return `${item.installRoot}\u0000${relative}`;
}

/** The facet keys (`<family>\0<name>`) of `capability`, matched against sidecar entry facets. */
export function capabilityFacetKeys(capability: AcfCapability): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const facet of capability.skills) keys.add(`skill\u0000${facet.name}`);
  for (const facet of capability.agents) keys.add(`agent\u0000${facet.name}`);
  for (const facet of capability.commands) keys.add(`command\u0000${facet.name}`);
  for (const facet of capability.instructions) keys.add(`instruction\u0000${facet.name}`);
  for (const bucket of Object.keys(capability.hooks?.buckets ?? {}))
    keys.add(`hook\u0000${bucket}`);
  for (const server of capability.mcp?.servers ?? []) keys.add(`mcp\u0000${server.name}`);
  return keys;
}

type SweepAccumulator = SweepResult & { forcedPaths: Set<string> };

/** The owned regions and facets the desired diffs claim, keyed for lookup by sidecar entry. */
type DesiredOwnership = {
  /** `<path key>\0<capability>\0<ownership key>` */
  owns: ReadonlySet<string>;
  /** The capabilities that own each `<path key>\0<ownership key>`. */
  owners: ReadonlyMap<string, ReadonlySet<string>>;
  /** The component of the sidecar entry each desired diff records, by {@link entryKey}. */
  entries: ReadonlyMap<string, ManagedEntry["facet"]>;
  /** `<install root>\0<capability>\0<family>\0<name>` */
  facets: ReadonlySet<string>;
};

function desiredOwnership(desired: readonly EmittedDiff[]): DesiredOwnership {
  const owns = new Set<string>();
  const owners = new Map<string, Set<string>>();
  const entries = new Map<string, ManagedEntry["facet"]>();
  const facets = new Set<string>();
  for (const item of desired) {
    const key = diffPathKey(item);
    entries.set(entryKey(key, item.capabilityName, item.diff.owns), item.diff.facet);
    for (const own of item.diff.owns) {
      owns.add(`${key}\u0000${item.capabilityName}\u0000${ownershipKey(own)}`);
      const regionKey = `${key}\u0000${ownershipKey(own)}`;
      const regionOwners = owners.get(regionKey) ?? new Set<string>();
      regionOwners.add(item.capabilityName);
      owners.set(regionKey, regionOwners);
    }
    const facet = item.diff.facet;
    if (facet !== undefined) {
      facets.add(
        `${item.installRoot}\u0000${item.capabilityName}\u0000${facet.family}\u0000${facet.name}`,
      );
    }
  }
  return { owns, owners, entries, facets };
}

/** A sidecar entry's path key, capability and owned regions, as the stale-entry removal matches it. */
function entryKey(pathKey: string, capability: string, owns: readonly AcfOwnership[]): string {
  return `${pathKey}\u0000${capability}\u0000${owns.map(ownershipKey).sort().join("|")}`;
}

/** Sweeps one sidecar entry of `root` into `result`, as {@link sweepStaleSidecarEntries} describes. */
function sweepEntry(
  entry: ManagedEntry,
  sweep: {
    root: OutputRoot;
    desired: DesiredOwnership;
    scopeFacets: ScopeFacets | undefined;
    input: SweepInput;
    result: SweepAccumulator;
    /** What refusals remove of each blocked capability's earlier output at `root`. */
    refusals: ReadonlyMap<string, RefusedOutput>;
    removals: RefusalRemovals;
  },
): void {
  const { root, desired, input, result } = sweep;
  const { installRoot, context } = root;
  if (
    ownsRegions(entry.owns) &&
    input.uneditable.has(physicalPath(path.resolve(installRoot, entry.path)))
  ) {
    const refused = sweep.refusals.get(entry.capability);
    if (refused?.whole) sweep.removals.wholeRemoval(entry.capability, refused, undefined);
    return;
  }
  const pathKey = `${installRoot}\u0000${entry.path}`;
  const stale = entry.owns.filter(
    (own) => !desired.owns.has(`${pathKey}\u0000${entry.capability}\u0000${ownershipKey(own)}`),
  );
  // An entry whose regions are all still desired but that no desired diff records any more, such as
  // the entry of a capability that has since gained a server in the same file, is superseded: it
  // goes like a stale one, deleting nothing, once the entry that replaces it is recorded.
  const recorded = entryKey(pathKey, entry.capability, entry.owns);
  if (stale.length === 0 && desired.entries.has(recorded)) {
    // Still desired. A recorded hash that no longer matches the owned regions on disk is stale
    // sidecar metadata: force the path so the sidecar heals even when the bytes are up to date.
    const disk = diskDriftFs(installRoot);
    const wholeFile = entry.owns.some((own) => own.kind === "file");
    const current = wholeFile ? disk.readBytes(entry.path) : disk.readText(entry.path);
    if (hashOwnedRegions(current, entry.owns) !== entry.hash) result.forcedPaths.add(pathKey);
    // An entry recorded before its writer named the component gains it in the sidecar alone.
    const facet = desired.entries.get(recorded);
    if (entry.facet === undefined && facet !== undefined) {
      result.staleEntries.push({
        installRoot,
        path: entry.path,
        capability: entry.capability,
        owns: entry.owns,
        owner: sidecarOwner({ ...context, carrier: entry.carrier ?? "loose" }),
        facet,
      });
    }
    return;
  }
  const refused = sweep.refusals.get(entry.capability);
  if (refused !== undefined && !refused.whole) {
    removeRefusedRegions(entry, stale, refused, sweep);
    return;
  }
  if (refused === undefined) {
    if (input.keptOutput.has(`${installRoot}\u0000${entry.capability}`)) return;
    if (
      context.destination === "canonical" &&
      keptInCanonicalRoot(entry, installRoot, sweep.scopeFacets, desired.facets)
    ) {
      return;
    }
  }
  const recipients = new Set<string>();
  const orphaned = stale.filter((own) => {
    const owners = desired.owners.get(`${pathKey}\u0000${ownershipKey(own)}`);
    for (const owner of owners ?? []) recipients.add(owner);
    return owners === undefined;
  });
  let removal: EmittedDiff | undefined;
  if (orphaned.length > 0) {
    const planned = plannedRemoval({
      entry,
      owns: orphaned,
      installRoot,
      context,
      claudeRoots: input.claudeRoots,
    });
    if ("kept" in planned) {
      result.diagnostics.push(planned.kept);
      if (refused !== undefined) sweep.removals.wholeRemoval(entry.capability, refused, undefined);
      return;
    }
    removal = planned.removal;
  }
  const bucket = result.staleByRoot.get(installRoot) ?? new Set<string>();
  bucket.add(`${entry.capability}\u0000${entry.path}`);
  result.staleByRoot.set(installRoot, bucket);
  result.staleEntries.push({
    installRoot,
    path: entry.path,
    capability: entry.capability,
    owns: entry.owns,
    owner: sidecarOwner({ ...context, carrier: entry.carrier ?? "loose" }),
    ...(recipients.size === 0 ? {} : { recipients: [...recipients].sort() }),
  });
  // Regions the entry keeps, or that another capability now owns, are re-recorded at the path.
  if (orphaned.length < entry.owns.length) result.forcedPaths.add(pathKey);
  if (removal !== undefined) {
    result.deletes.push(removal);
    if (refused !== undefined) sweep.removals.wholeRemoval(entry.capability, refused, removal);
  }
}

/**
 * Plans removing the regions of `entry`, the earlier output of a blocked capability, that belong
 * to its refused `units`; the rest of the entry stays recorded, as applying the removal shrinks it.
 */
function removeRefusedRegions(
  entry: ManagedEntry,
  stale: readonly AcfOwnership[],
  refusal: RefusedOutput,
  sweep: {
    root: OutputRoot;
    input: SweepInput;
    result: SweepAccumulator;
    removals: RefusalRemovals;
  },
): void {
  const refused = new Set<RefusedUnit>();
  const owns = stale.filter((own) => {
    const unit = refusedUnitOf(entry, own, refusal.units);
    if (unit !== undefined) refused.add(unit);
    return unit !== undefined;
  });
  if (owns.length === 0) return;
  const { installRoot, context } = sweep.root;
  const planned = plannedRemoval({
    entry,
    owns,
    installRoot,
    context,
    claudeRoots: sweep.input.claudeRoots,
  });
  if ("kept" in planned) {
    const file = path.resolve(installRoot, entry.path);
    const target = [...refused][0]?.target ?? context.targetId;
    sweep.result.diagnostics.push(
      refusedDriftDiagnostic(
        { path: file, targetId: target },
        entry,
        [...refused],
        displayPath(file),
      ),
    );
    return;
  }
  sweep.result.deletes.push(planned.removal);
  for (const unit of refused) {
    sweep.removals.removed(entry.capability, unit, refusal, planned.removal);
  }
}

/**
 * Whether the shared canonical root keeps `entry` although this plan does not write it: its
 * capability and facet still apply to a reader of that root outside this run, and this run did
 * not plan that facet there.
 */
function keptInCanonicalRoot(
  entry: ManagedEntry,
  installRoot: string,
  scopeFacets: ScopeFacets | undefined,
  plannedFacets: ReadonlySet<string>,
): boolean {
  const facets = scopeFacets?.get(entry.capability);
  if (facets === undefined) return false;
  const facet = entry.facet;
  if (facet === undefined) return true;
  return (
    facets.has(`${facet.family}\u0000${facet.name}`) &&
    !plannedFacets.has(
      `${installRoot}\u0000${entry.capability}\u0000${facet.family}\u0000${facet.name}`,
    )
  );
}
