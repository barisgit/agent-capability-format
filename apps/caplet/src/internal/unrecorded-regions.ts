/**
 * The check `caplet remove` makes before it changes anything: a removal deletes what the sidecars
 * record, so a region whose record was lost would stay live behind a successful removal.
 */
import {
  extractMarkedBlock,
  instructionMarkerName,
  layoutFor,
  markedRegionNames,
  mcpPathFor,
  mcpServerOwnership,
  regionEditProblem,
} from "@caplet/adapters/common";
import {
  type AcfCapability,
  type AcfOwnership,
  type CapletConfig,
  capabilityCarrier,
  type Diagnostic,
  resolveScopeCapabilities,
  type ScopeRoot,
  type TargetId,
  targetIds,
} from "@caplet/core";
import { resolveDiffPath } from "../apply/apply-diffs.js";
import { hasJsonPointer } from "../apply/json-pointer.js";
import {
  ownershipKey,
  readSidecar,
  relativeSidecarPath,
  SIDECAR_FILENAME,
  sidecarPath,
} from "../apply/sidecar.js";
import { validationError } from "./args.js";
import { buildEmitPlan } from "./emit-plan.js";
import { nullOn, readTextIfExists } from "./fs.js";
import { displayPath } from "./plan-view.js";
import { scopeOutputRoots } from "./workflow.js";

/** A region of a shared host file caplet marked, or named as a removed capability's, unrecorded. */
type UnrecordedRegion = {
  /** The removed capability it belongs to; absent when no current capability has it. */
  capability?: string;
  targetId: TargetId;
  file: string;
  own: RegionOwnership;
  /** Its content; null when caplet cannot read the file's regions or it is a JSON entry. */
  block: string | null;
  /** Why caplet cannot read the file's regions; null when it can. */
  problem: string | null;
};

type RegionOwnership = Extract<AcfOwnership, { kind: "marker" | "json-pointer" }>;

/**
 * Refuses removing `names` while a marked region of theirs has no sidecar entry and `caplet apply`
 * would record it. Returns an `acf.apply.unrecorded` warning for each region the removal leaves
 * behind instead: a JSON entry, whose owner caplet cannot tell, a marked region apply no longer
 * plans, or one of no current capability, such as a server renamed since. Every target counts,
 * whatever `--target` says, because the manifest entry goes for all. The plan is built only for a
 * target where a marked region was found.
 */
export async function checkUnrecordedRegions(
  root: ScopeRoot,
  names: readonly string[],
  config: CapletConfig,
  cwd: string,
): Promise<Diagnostic[]> {
  const { capabilities } = await resolveScopeCapabilities(root);
  const left: Diagnostic[] = [];
  const refused: RefusedRegion[] = [];
  for (const { installRoot, context } of scopeOutputRoots(root, targetIds, config, cwd)) {
    if (context.destination !== "native") continue;
    const { targetId } = context;
    const regions = await unrecordedRegions(
      capabilities,
      names,
      targetId,
      installRoot,
      root,
      config,
    );
    const planned = regions.some((region) => region.block !== null && region.capability)
      ? await plannedBlocks(targetId, root, cwd)
      : new Map<string, string | null>();
    for (const region of regions) {
      const block = planned.get(regionKey(region.file, region.own));
      const recovers = region.problem !== null || block !== undefined;
      if (region.capability !== undefined && region.own.kind === "marker" && recovers) {
        refused.push({ ...region, edited: region.problem === null && block !== region.block });
      } else left.push(leftBehind(region));
    }
  }
  if (refused.length > 0) {
    throw validationError(
      `refusing to remove ${names.join(", ")}: caplet lost its ownership record (${SIDECAR_FILENAME}) of ${regionList(refused)}, so the removal would leave it active. ${recovery(refused, root)}`,
      "acf.apply.unrecorded",
    );
  }
  return left;
}

/** A region that stops the removal; `edited` when it is not what apply would write. */
type RefusedRegion = UnrecordedRegion & { edited: boolean };

/** What the user does before retrying; a file caplet cannot read hides the state of its regions. */
function recovery(refused: readonly RefusedRegion[], root: ScopeRoot): string {
  const unreadable = refused.find((region) => region.problem !== null);
  if (unreadable !== undefined) {
    return `caplet cannot edit ${displayPath(unreadable.file)}: ${unreadable.problem}. Fix the file, then retry`;
  }
  const targets = [...new Set(refused.map((region) => region.targetId))].join(",");
  const command = `\`caplet apply --scope ${root.scope} -t ${targets}\``;
  const edited = refused.filter((region) => region.edited);
  if (edited.length === 0) return `Run ${command} to record it again, then retry`;
  return `${regionList(edited)} differs from what caplet would write: it was edited, or an update is not applied yet. Either run ${command}, which replaces the edits, or delete the block and its markers by hand, then retry`;
}

function regionList(regions: readonly UnrecordedRegion[]): string {
  return regions.map((item) => `${regionName(item.own)} in ${displayPath(item.file)}`).join(", ");
}

/**
 * The regions at one install root without a record: those of the capabilities named `removing`,
 * and the marked ones that belong to none of `capabilities`.
 */
async function unrecordedRegions(
  capabilities: readonly AcfCapability[],
  removing: readonly string[],
  targetId: TargetId,
  installRoot: string,
  root: ScopeRoot,
  config: CapletConfig,
): Promise<UnrecordedRegion[]> {
  const carrier = config.targets?.[targetId]?.carrier;
  const { managed } = await readSidecar(sidecarPath(installRoot));
  const found: UnrecordedRegion[] = [];
  const files: Array<[string | undefined, (capability: AcfCapability) => RegionOwnership[]]> = [
    [
      layoutFor(targetId, installRoot, root.scope).alwaysInstructionFile,
      ({ manifest, instructions }) =>
        instructions.map((item) => ({
          kind: "marker",
          name: instructionMarkerName(manifest.name, item.name),
        })),
    ],
    [
      mcpPathFor(targetId, installRoot, root.scope),
      ({ mcp }) => (mcp?.servers ?? []).map((server) => mcpServerOwnership(targetId, server.name)),
    ],
  ];
  for (const [file, ownsOf] of files) {
    if (file === undefined) continue;
    // A directory in the file's place holds no region of caplet's.
    const text = await nullOn(readTextIfExists(file), "EISDIR");
    if (text === null || text.trim() === "") continue;
    const relative = relativeSidecarPath(installRoot, file);
    const recorded = new Set(
      managed
        .filter((entry) => entry.path === relative)
        .flatMap((entry) => entry.owns.map(ownershipKey)),
    );
    const marked = markedRegionNames(text, file.endsWith(".toml") ? "toml" : "markdown");
    const collect = (owns: readonly RegionOwnership[], capability?: string) => {
      const unrecorded = owns.filter((own) => !recorded.has(ownershipKey(own)));
      const problem = regionEditProblem(text, unrecorded);
      for (const own of unrecorded) {
        const block =
          own.kind === "marker" && problem === null ? extractMarkedBlock(text, own.name) : null;
        const present =
          own.kind === "marker"
            ? block !== null || (problem !== null && marked.includes(own.name))
            : problem === null
              ? hasJsonPointer(JSON.parse(text), own.pointer)
              : text.includes(regionName(own));
        if (!present) continue;
        const owner = capability === undefined ? {} : { capability };
        found.push({ ...owner, targetId, file, own, block, problem });
      }
    };
    for (const capability of capabilities) {
      const { name } = capability.manifest;
      if (!removing.includes(name)) continue;
      if (capabilityCarrier(capability, targetId, carrier) !== "loose") continue;
      collect(ownsOf(capability), name);
    }
    const current = new Set(capabilities.flatMap(ownsOf).map(ownershipKey));
    collect(
      marked
        .map((name): RegionOwnership => ({ kind: "marker", name }))
        .filter((own) => !current.has(ownershipKey(own))),
    );
  }
  return found;
}

/** The blocks an apply of `targetId` alone would write and record, by {@link regionKey}. */
async function plannedBlocks(
  targetId: TargetId,
  root: ScopeRoot,
  cwd: string,
): Promise<ReadonlyMap<string, string | null>> {
  const plan = await buildEmitPlan({ cwd, scope: root.scope, target: targetId });
  const blocks = new Map<string, string | null>();
  for (const { conflict, diff, installRoot } of plan.diffs) {
    if (conflict === true || typeof diff.after !== "string") continue;
    for (const own of diff.owns) {
      if (own.kind !== "marker") continue;
      const key = regionKey(resolveDiffPath(installRoot, diff.path), own);
      blocks.set(key, extractMarkedBlock(diff.after, own.name));
    }
  }
  return blocks;
}

function regionKey(file: string, own: AcfOwnership): string {
  return `${file}\u0000${ownershipKey(own)}`;
}

/** The marker name, or the server name at the end of a JSON pointer. */
function regionName(own: RegionOwnership): string {
  if (own.kind === "marker") return own.name;
  const name = own.pointer.slice(own.pointer.lastIndexOf("/") + 1);
  return name.replaceAll("~1", "/").replaceAll("~0", "~");
}

function leftBehind({ capability, targetId, file, own }: UnrecordedRegion): Diagnostic {
  const why =
    capability === undefined
      ? `it is between caplet's markers, but caplet has no record (${SIDECAR_FILENAME}) of it and no installed capability has it. Delete the block there if you no longer want it`
      : `caplet has no record (${SIDECAR_FILENAME}) of writing it for ${capability}. Delete it there if it is not yours`;
  return {
    severity: "warn",
    code: "acf.apply.unrecorded",
    message: `left ${regionName(own)} in ${displayPath(file)}: ${why}`,
    path: file,
    ...(capability === undefined ? {} : { capability: { name: capability } }),
    targetId,
  };
}
