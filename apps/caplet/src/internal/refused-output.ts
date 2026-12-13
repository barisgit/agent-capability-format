/**
 * Refusals fail closed (capability-model-layers, Writers honor the table or refuse): what a
 * refusal removes of a blocked capability's earlier output, and how the sweep reports it.
 */
import path from "node:path";
import {
  capabilityDataDir,
  instructionMarkerName,
  mcpServerPointer,
} from "@caplet/adapters/common";
import {
  type AcfOwnership,
  componentLabel,
  type Diagnostic,
  type OutcomeFamily,
  readSupportData,
  type SupportRemoval,
  supportRemovedDiagnostic,
  type TargetId,
} from "@caplet/core";
import type { ManagedEntry } from "../apply/sidecar.js";
import type { ClaudeRefusal } from "../hosts/claude/plan.js";
import type { EmittedDiff } from "./workflow.js";

/** A component a target refuses, with the recovery its refusal names. */
export type RefusedUnit = {
  family: OutcomeFamily;
  component: string;
  target: TargetId;
  recovery: string;
};

/**
 * The earlier output of a blocked capability at one root that its refusals remove: all of it
 * (`whole`), or only the owned regions of the refused `units`. `sharedWith` names the hosts
 * outside this run that read the same shared root, which lose what is removed there.
 */
export type RefusedOutput = {
  whole: boolean;
  units: RefusedUnit[];
  sharedWith: readonly TargetId[];
};

/** Families whose output the sweep tells apart per component. */
const locatable: ReadonlySet<OutcomeFamily> = new Set([
  "skill",
  "agent",
  "command",
  "instruction",
  "hook",
  "mcp",
]);

/** Families whose output always carried what tells it apart per component. */
const alwaysAttributed: ReadonlySet<OutcomeFamily> = new Set(["skill", "mcp"]);

/**
 * What the refusals of a blocked capability on `target` remove of its earlier output there: each
 * refused component's own output when every refusal blocks only a component the sweep can locate,
 * else the capability's whole output.
 */
export function refusedOutput(
  diagnostics: readonly Diagnostic[],
  target: TargetId,
  sharedWith: readonly TargetId[],
): RefusedOutput {
  const units: RefusedUnit[] = [];
  let whole = false;
  for (const refusal of diagnostics) {
    if (refusal.code !== "acf.support.refused" || (refusal.targetId ?? target) !== target) continue;
    const data = readSupportData(refusal);
    if (data === undefined) {
      whole = true;
      continue;
    }
    if (data.blocks !== "component" || !locatable.has(data.family)) whole = true;
    units.push({
      family: data.family,
      component: data.component,
      target,
      recovery: data.recovery ?? "",
    });
  }
  return { whole, units, sharedWith };
}

/** The refused components of one target and their recovery, as `acf.support.removed` names them. */
export function describeRefusal(units: readonly RefusedUnit[]): ClaudeRefusal {
  return {
    refused: [...new Set(units.map((unit) => componentLabel(unit)))].join(", "),
    recovery: [...new Set(units.map((unit) => unit.recovery))].join("; "),
  };
}

/**
 * Records in `output`, by `<root>\0<capability>`, what the refusals in `diagnostics` remove of
 * the blocked `capability` at each of `roots`: its install root on `targetId`, and the shared
 * skills root with the hosts outside this run that also read it. Refusals of several targets
 * reading one root add up.
 */
export function recordRefusedOutput(
  output: Map<string, RefusedOutput>,
  input: {
    capability: string;
    targetId: TargetId;
    diagnostics: readonly Diagnostic[];
    roots: ReadonlyArray<readonly [string, readonly TargetId[]]>;
  },
): void {
  for (const [root, sharedWith] of input.roots) {
    const key = `${root}\u0000${input.capability}`;
    const next = refusedOutput(input.diagnostics, input.targetId, sharedWith);
    const earlier = output.get(key);
    output.set(
      key,
      earlier === undefined
        ? next
        : {
            whole: earlier.whole || next.whole,
            units: [...earlier.units, ...next.units],
            sharedWith: [...new Set([...earlier.sharedWith, ...next.sharedWith])],
          },
    );
  }
}

/**
 * `refused` for `capability` at `installRoot` as the sweep applies it: whole when an entry there
 * cannot be told apart per component and a refused unit could own it, such as a file recorded
 * before writers named its component, because removing too little would leave the refused unit
 * installed.
 */
export function effectiveRefusal(
  refused: RefusedOutput,
  entries: readonly ManagedEntry[],
  capability: string,
  installRoot: string,
): RefusedOutput {
  if (refused.whole || refused.units.every((unit) => alwaysAttributed.has(unit.family))) {
    return refused;
  }
  const unattributed = entries.some(
    (entry) =>
      entry.capability === capability &&
      entry.owns.some((own) => !attributed(entry, own, capability, installRoot)),
  );
  return unattributed ? { ...refused, whole: true } : refused;
}

/**
 * Whether `own`, a region of `entry`, names the component it is output of, or is output of the
 * whole capability (its MCP data directory placeholder).
 */
function attributed(
  entry: ManagedEntry,
  own: AcfOwnership,
  capability: string,
  installRoot: string,
): boolean {
  if (entry.facet !== undefined) return true;
  switch (own.kind) {
    case "marker":
      return own.name.startsWith("mcp_servers.") || own.name.startsWith(`${capability}.`);
    case "json-pointer":
      return /^\/(mcpServers|mcp)\/[^/]+$/.test(own.pointer);
    case "file":
      return (
        path.resolve(installRoot, entry.path) ===
        path.join(capabilityDataDir(installRoot, capability), ".keep")
      );
    default:
      return false;
  }
}

/** The refused unit whose output `own`, a region of `entry`, is, if any. */
export function refusedUnitOf(
  entry: ManagedEntry,
  own: AcfOwnership,
  units: readonly RefusedUnit[],
): RefusedUnit | undefined {
  return units.find((unit) => {
    if (entry.facet !== undefined) {
      return entry.facet.family === unit.family && entry.facet.name === unit.component;
    }
    if (own.kind === "marker") {
      if (unit.family === "mcp") return own.name === `mcp_servers.${unit.component}`;
      if (unit.family === "instruction")
        return own.name === instructionMarkerName(entry.capability, unit.component);
      return false;
    }
    return (
      unit.family === "mcp" &&
      own.kind === "json-pointer" &&
      own.pointer === mcpServerPointer(unit.target, unit.component)
    );
  });
}

/**
 * What the sweep removes of refused output, collected across roots so a component removed from a
 * target's own root and from the shared root is reported once. {@link diagnostics} reports the
 * plan and tags each removal with what it removes, for apply to report once it applied
 * ({@link appliedRemovalDiagnostics}).
 */
export class RefusalRemovals {
  private readonly units = new Map<
    string,
    { capability: string; unit: RefusedUnit; lostBy: Set<TargetId>; removals: EmittedDiff[] }
  >();
  private readonly wholes = new Map<
    string,
    {
      capability: string;
      target: TargetId;
      units: RefusedUnit[];
      kept: boolean;
      removals: EmittedDiff[];
    }
  >();

  /** `removal` removes `unit` of `capability` at a root that `refused.sharedWith` also reads. */
  removed(
    capability: string,
    unit: RefusedUnit,
    refused: RefusedOutput,
    removal: EmittedDiff,
  ): void {
    const key = `${capability}\u0000${unit.target}\u0000${unit.family}\u0000${unit.component}`;
    const item = this.units.get(key) ?? {
      capability,
      unit,
      lostBy: new Set<TargetId>(),
      removals: [],
    };
    for (const target of refused.sharedWith) item.lostBy.add(target);
    item.removals.push(removal);
    this.units.set(key, item);
  }

  /**
   * `removal` removes output of `capability` refused as a whole; without one, a file stays
   * because the user edited it.
   */
  wholeRemoval(capability: string, refused: RefusedOutput, removal: EmittedDiff | undefined): void {
    for (const target of new Set(refused.units.map((unit) => unit.target))) {
      const key = `${capability}\u0000${target}`;
      const item = this.wholes.get(key) ?? {
        capability,
        target,
        units: refused.units.filter((unit) => unit.target === target),
        kept: false,
        removals: [],
      };
      if (removal === undefined) item.kept = true;
      else item.removals.push(removal);
      this.wholes.set(key, item);
    }
  }

  diagnostics(): Diagnostic[] {
    const out: Diagnostic[] = [];
    const report = (removal: SupportRemoval, removals: readonly EmittedDiff[]) => {
      if (removals.length === 0) return;
      for (const item of removals) item.refusals = [...(item.refusals ?? []), removal];
      out.push(supportRemovedDiagnostic({ ...removal, applied: false }));
    };
    for (const { capability, target, units, kept, removals } of this.wholes.values()) {
      const removed = kept
        ? `capability ${capability}, except the files you edited,`
        : `capability ${capability}`;
      report({ capability, target, removed, ...describeRefusal(units) }, removals);
    }
    for (const { capability, unit, lostBy, removals } of this.units.values()) {
      const hosts = [...lostBy].sort();
      const shared = hosts.length === 0 ? undefined : hosts.join(", ");
      const recovery =
        shared === undefined
          ? unit.recovery
          : `run \`caplet apply\` without --target so ${shared} ${hosts.length === 1 ? "gets its" : "get their"} own copy; ${unit.recovery}`;
      const note =
        shared === undefined
          ? undefined
          : `${shared} also ${hosts.length === 1 ? "loses" : "lose"} the shared .agents copy.`;
      report(
        {
          capability,
          target: unit.target,
          removed: componentLabel(unit),
          refused: "it",
          recovery,
          note,
        },
        removals,
      );
    }
    return out;
  }
}

/**
 * `acf.support.removed` for each refusal removal of `items` that `applied` says happened, once per
 * removed component.
 */
export function appliedRemovalDiagnostics(
  items: readonly EmittedDiff[],
  applied: (item: EmittedDiff) => boolean,
): Diagnostic[] {
  const reported = new Map<SupportRemoval, boolean>();
  for (const item of items) {
    for (const removal of item.refusals ?? []) {
      reported.set(removal, (reported.get(removal) ?? false) || applied(item));
    }
  }
  return [...reported]
    .filter(([, done]) => done)
    .map(([removal]) => supportRemovedDiagnostic({ ...removal, applied: true }));
}

/**
 * The `acf.apply.drift` warning for a refused component kept because the user edited the file's
 * regions caplet recorded with it, which the sidecar hashes together.
 */
export function refusedDriftDiagnostic(
  removal: { path: string; targetId: TargetId },
  entry: ManagedEntry,
  units: readonly RefusedUnit[],
  file: string,
): Diagnostic {
  const labels = units.map((unit) => componentLabel(unit)).join(", ");
  const regions = entry.owns.flatMap((own) =>
    own.kind === "json-pointer" ? [own.pointer] : own.kind === "marker" ? [own.name] : [],
  );
  const recorded = regions.length < 2 ? "" : ` (${regions.join(", ")}, checked together)`;
  return {
    severity: "warn",
    code: "acf.apply.drift",
    message: `kept ${labels} in ${file} although ${removal.targetId} refuses it: ${entry.capability}'s content there${recorded} was edited since caplet wrote it. Remove it by hand, or undo the edit, to finish the removal`,
    path: removal.path,
    capability: { name: entry.capability },
    targetId: removal.targetId,
  };
}
