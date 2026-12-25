/**
 * The check `caplet remove` makes before it changes anything: a removal deletes what the sidecars
 * record, so a region whose record was lost would stay live behind a successful removal.
 */
import {
  extractMarkedBlock,
  instructionMarkerName,
  layoutFor,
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
import { readTextIfExists } from "./fs.js";
import { displayPath } from "./plan-view.js";
import { scopeOutputRoots } from "./workflow.js";

/** A region of a shared host file named as a removed capability's, without a sidecar entry. */
type UnrecordedRegion = {
  capability: string;
  targetId: TargetId;
  file: string;
  own: RegionOwnership;
  /** Whether caplet can read the file's regions; its text only mentions the name otherwise. */
  editable: boolean;
};

type RegionOwnership = Extract<AcfOwnership, { kind: "marker" | "json-pointer" }>;

/**
 * Refuses removing `names` while a marked region of theirs has no sidecar entry and `caplet apply`
 * would record it. Returns an `acf.apply.unrecorded` warning for each region the removal leaves
 * behind instead: a JSON entry, whose owner caplet cannot tell, or a marked region apply no longer
 * plans. Every target counts, whatever `--target` says, because the manifest entry goes for all.
 * The plan is built only for a target where a marked region was found.
 */
export async function checkUnrecordedRegions(
  root: ScopeRoot,
  names: readonly string[],
  config: CapletConfig,
  cwd: string,
): Promise<Diagnostic[]> {
  const { capabilities } = await resolveScopeCapabilities(root);
  const removing = capabilities.filter((item) => names.includes(item.manifest.name));
  const left: Diagnostic[] = [];
  const refused: UnrecordedRegion[] = [];
  for (const { installRoot, context } of scopeOutputRoots(root, targetIds, config, cwd)) {
    if (context.destination !== "native") continue;
    const { targetId } = context;
    const regions = await unrecordedRegions(removing, targetId, installRoot, root, config);
    const recordable = regions.some((region) => region.own.kind === "marker" && region.editable)
      ? await plannedRegions(targetId, root, cwd)
      : new Set<string>();
    for (const region of regions) {
      const recovers = !region.editable || recordable.has(regionKey(region.file, region.own));
      if (region.own.kind === "marker" && recovers) refused.push(region);
      else left.push(leftBehind(region));
    }
  }
  if (refused.length > 0) {
    const regions = refused.map((item) => `${regionName(item.own)} in ${displayPath(item.file)}`);
    const targets = [...new Set(refused.map((item) => item.targetId))].join(",");
    throw validationError(
      `refusing to remove ${names.join(", ")}: caplet lost its ownership record (${SIDECAR_FILENAME}) of ${regions.join(", ")}, so the removal would leave it active. Run \`caplet apply --scope ${root.scope} -t ${targets}\` to record it again, then retry`,
      "acf.apply.unrecorded",
    );
  }
  return left;
}

/** The regions `capabilities` could have at one install root that exist without a record. */
async function unrecordedRegions(
  capabilities: readonly AcfCapability[],
  targetId: TargetId,
  installRoot: string,
  root: ScopeRoot,
  config: CapletConfig,
): Promise<UnrecordedRegion[]> {
  const carrier = config.targets?.[targetId]?.carrier;
  const instructionFile = layoutFor(targetId, installRoot, root.scope).alwaysInstructionFile;
  const mcpFile = mcpPathFor(targetId, installRoot, root.scope);
  const { managed } = await readSidecar(sidecarPath(installRoot));
  const found: UnrecordedRegion[] = [];
  for (const capability of capabilities) {
    if (capabilityCarrier(capability, targetId, carrier) !== "loose") continue;
    const name = capability.manifest.name;
    const candidates: Array<[string | undefined, RegionOwnership[]]> = [
      [
        instructionFile,
        capability.instructions.map((item) => ({
          kind: "marker",
          name: instructionMarkerName(name, item.name),
        })),
      ],
      [
        mcpFile,
        (capability.mcp?.servers ?? []).map((server) => mcpServerOwnership(targetId, server.name)),
      ],
    ];
    for (const [file, owns] of candidates) {
      if (file === undefined || owns.length === 0) continue;
      const text = await readTextIfExists(file);
      if (text === null || text.trim() === "") continue;
      const relative = relativeSidecarPath(installRoot, file);
      const recorded = new Set(
        managed
          .filter((entry) => entry.path === relative)
          .flatMap((entry) => entry.owns.map(ownershipKey)),
      );
      const editable = regionEditProblem(text, owns) === null;
      for (const own of owns) {
        if (recorded.has(ownershipKey(own))) continue;
        const present = editable ? holdsRegion(text, own) : text.includes(regionName(own));
        if (present) found.push({ capability: name, targetId, file, own, editable });
      }
    }
  }
  return found;
}

function holdsRegion(text: string, own: RegionOwnership): boolean {
  return own.kind === "marker"
    ? extractMarkedBlock(text, own.name) !== null
    : hasJsonPointer(JSON.parse(text), own.pointer);
}

/** The {@link regionKey}s an apply of `targetId` alone would write and record. */
async function plannedRegions(
  targetId: TargetId,
  root: ScopeRoot,
  cwd: string,
): Promise<ReadonlySet<string>> {
  const plan = await buildEmitPlan({ cwd, scope: root.scope, target: targetId });
  return new Set(
    plan.diffs
      .filter((item) => item.conflict !== true && item.diff.after !== null)
      .flatMap((item) =>
        item.diff.owns.map((own) =>
          regionKey(resolveDiffPath(item.installRoot, item.diff.path), own),
        ),
      ),
  );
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
  return {
    severity: "warn",
    code: "acf.apply.unrecorded",
    message: `left ${regionName(own)} in ${displayPath(file)}: caplet has no record (${SIDECAR_FILENAME}) of writing it for ${capability}. Delete it there if it is not yours`,
    path: file,
    capability: { name: capability },
    targetId,
  };
}
