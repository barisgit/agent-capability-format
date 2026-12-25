/**
 * The loose writer for agents, commands and instructions, plus the ACF hook refusal gate. Each
 * component is written only where its support cell is native; a refused cell writes nothing
 * and reports `acf.support.refused`. Skills (`skills.ts`) and MCP servers (`mcp.ts`) have their
 * own writers; `emitTarget` (`target.ts`) runs all three.
 */
import path from "node:path";
import {
  type AcfCapability,
  type AcfOwnership,
  type AgentFacet,
  type CanonicalTriggerName,
  type CommandFacet,
  type Diagnostic,
  type EmitInput,
  type FacetFamily,
  type FamilySupportFamily,
  type FileDiff,
  hookEntries,
  type InstructionFacet,
  type ReadOnlyFs,
  type Scope,
  supportDiagnostic,
  type TargetId,
  targetMap,
} from "@caplet/core";
import { assetsForFacet, readAssets, relativeAssetPathFromBase } from "./assets.js";
import { pushLossy } from "./diagnostics.js";
import { makeFileDiff } from "./diff.js";
import { refuseHooks } from "./hooks.js";
import { replaceMarkedBlock } from "./markers.js";
import { mcpPathFor } from "./mcp.js";
import { renderMarkdownFile } from "./text.js";
import { regionEditProblem, uneditableFile } from "./uneditable.js";

/**
 * Where one target's loose files go. The support cells decide which families are written; a
 * native cell whose destination is undefined here is a writer bug.
 */
export type AdapterLayout = {
  targetId: TargetId;
  agentDir: string;
  commandDir: string;
  /** The file holding `always` instructions as marked blocks (Claude's `CLAUDE.md`). */
  alwaysInstructionFile?: string | undefined;
  /** The directory of `file_context` instructions as Cursor rules. */
  cursorRulesDir?: string | undefined;
  /** Undefined when the target has no MCP file caplet may write at the scope. */
  mcpFile: string | undefined;
};

/** Per-target variations of the shared loose writer. */
export type AdapterOptions = {
  /** Families whose `partial` support is reported lossy (`changed-behavior`). */
  lossyPartialFamilies?: readonly FamilySupportFamily[] | undefined;
  /** The target's spelling of an agent's canonical frontmatter; unchanged by default. */
  agentFrontmatter?:
    | ((frontmatter: AgentFacet["frontmatter"]) => AgentFacet["frontmatter"])
    | undefined;
};

/**
 * The loose layout of `targetId` under `installRoot`. Every target gets the same agent and
 * command directory names; only Claude has an always-on instruction file (`CLAUDE.md`), only
 * Cursor a rules directory, and `mcpFile` comes from `mcpPathFor`.
 */
export function layoutFor(targetId: TargetId, installRoot: string, scope: Scope): AdapterLayout {
  return {
    targetId,
    agentDir: path.join(installRoot, "agents"),
    commandDir: path.join(installRoot, "commands"),
    alwaysInstructionFile: targetId === "claude" ? path.join(installRoot, "CLAUDE.md") : undefined,
    cursorRulesDir: targetId === "cursor" ? path.join(installRoot, "rules") : undefined,
    mcpFile: mcpPathFor(targetId, installRoot, scope),
  };
}

/**
 * Writes agents, commands and instructions for `layout.targetId`, refuses ACF hooks, and
 * pushes support diagnostics to `diagnostics`. Returns the diffs sorted by path.
 */
export async function emitStandardAdapter(
  input: EmitInput,
  fs: ReadOnlyFs,
  layout: AdapterLayout,
  diagnostics: Diagnostic[],
  options: AdapterOptions = {},
): Promise<FileDiff[]> {
  const cap = input.capability;
  const carried = carriedBy(cap, layout.targetId, diagnostics);
  const agentFrontmatter = options.agentFrontmatter ?? ((frontmatter) => frontmatter);
  const agents = cap.agents
    .filter((agent) => carried("agent", agent.name, "agent.definition"))
    .map((agent) => ({ ...agent, frontmatter: agentFrontmatter(agent.frontmatter) }));
  const commands = cap.commands.filter((command) =>
    carried("command", command.name, "command.definition"),
  );
  diagnosePartialSupport(
    { ...cap, agents, commands },
    layout.targetId,
    diagnostics,
    options.lossyPartialFamilies ?? [],
  );
  const diffs: FileDiff[] = [
    ...(await emitProseFiles(cap, agents, layout.agentDir, fs)),
    ...(await emitProseFiles(cap, commands, layout.commandDir, fs)),
    ...(await emitInstructions(input, fs, layout, diagnostics, carried)),
  ];
  refuseHooks(input, layout.targetId, diagnostics);
  return diffs.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Whether the target carries a component's `field`, pushing the cell's diagnostic; false for a
 * refused cell, whose component is then not written.
 */
type Carried = (
  family: "agent" | "command" | "instruction",
  name: string,
  field: string,
) => boolean;

function carriedBy(cap: AcfCapability, target: TargetId, diagnostics: Diagnostic[]): Carried {
  return (family, component, field) => {
    const diagnostic = supportDiagnostic(
      { capability: cap.manifest.name, target, carrier: "loose", family, component },
      field,
    );
    if (diagnostic === undefined) return true;
    diagnostics.push(diagnostic);
    return diagnostic.code !== "acf.support.refused";
  };
}

/** Writes each agent or command as `<dir>/<name>.md` with its assets beside it. */
export async function emitProseFiles(
  cap: AcfCapability,
  facets: readonly (AgentFacet | CommandFacet)[],
  dir: string,
  fs: ReadOnlyFs,
): Promise<FileDiff[]> {
  const diffs: FileDiff[] = [];
  for (const facet of [...facets].sort((a, b) => a.name.localeCompare(b.name))) {
    const component = { family: facet.family, name: facet.name };
    const outPath = path.join(dir, `${facet.name}.md`);
    const before = await fs.readText(outPath);
    diffs.push({
      ...makeFileDiff(outPath, before, renderMarkdownFile(facet.frontmatter, facet.body), [
        { kind: "file" },
      ]),
      facet: component,
    });
    const assets = await readProseAssets(cap, facet, fs);
    for (const asset of assets) {
      const assetPath = path.join(dir, asset.relativePath);
      const [assetBefore, beforeMode] = await Promise.all([
        fs.readBytes(assetPath),
        fs.readMode(assetPath),
      ]);
      diffs.push({
        ...makeFileDiff(assetPath, assetBefore, asset.bytes, [{ kind: "file" }], {
          before: beforeMode,
          after: asset.mode,
        }),
        facet: component,
      });
    }
  }
  return diffs;
}

/**
 * Writes the instructions the target carries: `always` ones as marked blocks of the always-on
 * file, `file_context` ones as Cursor rules. An instruction any of whose activations is refused
 * is not written. A carried trigger the target only partially honors is reported lossy.
 */
async function emitInstructions(
  input: EmitInput,
  fs: ReadOnlyFs,
  layout: AdapterLayout,
  diagnostics: Diagnostic[],
  carried: Carried,
): Promise<FileDiff[]> {
  const diffs: FileDiff[] = [];
  const blocks: MarkedBlock[] = [];
  const sorted = [...input.capability.instructions].sort((a, b) => a.name.localeCompare(b.name));
  for (const instruction of sorted) {
    const activation = instruction.frontmatter.activation;
    if (activation === "always") {
      if (!carried("instruction", instruction.name, "instruction.activation=always")) continue;
      const file = destination(layout.alwaysInstructionFile, layout.targetId, "always");
      blocks.push({
        name: instructionMarkerName(input.capability.manifest.name, instruction.name),
        body: instruction.body.trimEnd(),
      });
      diffs.push(
        ...(await instructionAssetDiffs(input.capability, instruction, fs, path.dirname(file))),
      );
      continue;
    }
    const triggers = Object.keys(activation.when) as CanonicalTriggerName[];
    const refused = triggers.filter(
      (trigger) => !carried("instruction", instruction.name, `instruction.when.${trigger}`),
    );
    if (refused.length > 0) continue;
    diagnoseTriggers(instruction, layout.targetId, diagnostics);
    const rulesDir = destination(layout.cursorRulesDir, layout.targetId, "file_context");
    const outPath = path.join(
      rulesDir,
      `${input.capability.manifest.name}__${instruction.name}.mdc`,
    );
    const before = await fs.readText(outPath);
    diffs.push({
      ...makeFileDiff(outPath, before, renderCursorRule(instruction), [{ kind: "file" }]),
      facet: { family: "instruction", name: instruction.name },
    });
    diffs.push(...(await instructionAssetDiffs(input.capability, instruction, fs, rulesDir)));
  }
  if (blocks.length > 0) diffs.push(...(await markedBlocksDiff(fs, layout, blocks, diagnostics)));
  return diffs;
}

/** The layout destination of a native instruction cell; a missing one is a writer bug. */
function destination(dir: string | undefined, target: TargetId, activation: string): string {
  if (dir === undefined)
    throw new Error(`${target} carries ${activation} instructions but has no destination`);
  return dir;
}

/** One caplet-owned region of a shared text file. */
type MarkedBlock = { name: string; body: string };

/**
 * Writes `blocks` into the target's always-on file as marked regions, keeping the rest of the
 * file; nothing but a diagnostic when caplet cannot edit the file safely.
 */
async function markedBlocksDiff(
  fs: ReadOnlyFs,
  layout: AdapterLayout,
  blocks: readonly MarkedBlock[],
  diagnostics: Diagnostic[],
): Promise<FileDiff[]> {
  const file = destination(layout.alwaysInstructionFile, layout.targetId, "always");
  const before = await fs.readText(file);
  const owns = blocks.map(({ name }) => ({ kind: "marker", name }) satisfies AcfOwnership);
  const problem = regionEditProblem(before, owns);
  if (problem !== null) {
    diagnostics.push(uneditableFile(file, problem, layout.targetId));
    return [];
  }
  let after = before ?? "";
  for (const { name, body } of blocks) after = replaceMarkedBlock(after, name, body);
  return [makeFileDiff(file, before, after, owns)];
}

async function readProseAssets(
  cap: AcfCapability,
  facet: AgentFacet | CommandFacet | InstructionFacet,
  fs: ReadOnlyFs,
) {
  const baseDir =
    facet.source.kind === "directory" ? facet.source.path : path.dirname(facet.source.primary);
  return await readAssets(cap, assetsForFacet(cap, facet.family, facet.name), fs, (assetPath) =>
    relativeAssetPathFromBase(cap, baseDir, assetPath),
  );
}

async function instructionAssetDiffs(
  cap: AcfCapability,
  instruction: InstructionFacet,
  fs: ReadOnlyFs,
  outDir: string,
): Promise<FileDiff[]> {
  const diffs: FileDiff[] = [];
  const assets = await readProseAssets(cap, instruction, fs);
  for (const asset of assets) {
    const outPath = path.join(outDir, asset.relativePath);
    const [before, beforeMode] = await Promise.all([fs.readBytes(outPath), fs.readMode(outPath)]);
    diffs.push({
      ...makeFileDiff(outPath, before, asset.bytes, [{ kind: "file" }], {
        before: beforeMode,
        after: asset.mode,
      }),
      facet: { family: "instruction", name: instruction.name },
    });
  }
  return diffs;
}

/**
 * `acf.adapter.facet-unsupported` (`changed-behavior`) for a written family whose support is
 * `partial` and listed in `lossyPartialFamilies`. Families the target does not carry are refused
 * per component by their support cells instead.
 */
function diagnosePartialSupport(
  cap: AcfCapability,
  targetId: TargetId,
  diagnostics: Diagnostic[],
  lossyPartialFamilies: readonly FamilySupportFamily[],
): void {
  const support = targetMap[targetId]?.support ?? {};
  for (const family of lossyPartialFamilies) {
    if (support[family] !== "partial" || !familyHasItems(cap, family)) continue;
    pushLossy(diagnostics, {
      code: "acf.adapter.facet-unsupported",
      message: `${targetId} only partially supports ${family} facets; emitted a degraded artifact`,
      targetId,
      family,
      data: { outcome: "changed-behavior" },
    });
  }
}

function familyHasItems(cap: AcfCapability, family: FacetFamily): boolean {
  switch (family) {
    case "skill":
      return cap.skills.length > 0;
    case "agent":
      return cap.agents.length > 0;
    case "command":
      return cap.commands.length > 0;
    case "instruction":
      return cap.instructions.length > 0;
    case "hook":
      return hookEntries(cap.hooks).length > 0;
    case "mcp":
      return (cap.mcp?.servers.length ?? 0) > 0;
  }
}

function diagnoseTriggers(
  instruction: InstructionFacet,
  targetId: TargetId,
  diagnostics: Diagnostic[],
): void {
  const activation = instruction.frontmatter.activation;
  if (activation === "always") return;
  for (const trigger of Object.keys(activation.when) as CanonicalTriggerName[]) {
    const support = targetMap[targetId]?.mappings.instructionTriggers[trigger];
    if (support === "full") continue;
    pushLossy(diagnostics, {
      code: "acf.adapter.trigger-unsupported",
      message: `${targetId} has ${support ?? "no"} support for instruction trigger ${trigger}`,
      targetId,
      family: "instruction",
      data: { instruction: instruction.name, trigger, support },
    });
  }
}

function renderCursorRule(instruction: InstructionFacet): string {
  const activation = instruction.frontmatter.activation;
  const globs = activation === "always" ? [] : fileContextPaths(activation.when.file_context);
  const frontmatter: Record<string, unknown> = { description: instruction.frontmatter.description };
  if (globs.length > 0) frontmatter.globs = globs;
  return renderMarkdownFile(frontmatter, instruction.body);
}

/** The marker of `capability`'s always-on `instruction` block in the always-on file. */
export function instructionMarkerName(capability: string, instruction: string): string {
  return `${capability}.${instruction}`;
}

function fileContextPaths(trigger: unknown): string[] {
  if (typeof trigger !== "object" || trigger === null || !("paths" in trigger)) return [];
  const paths = trigger.paths;
  return Array.isArray(paths)
    ? paths.filter((value): value is string => typeof value === "string")
    : [];
}
