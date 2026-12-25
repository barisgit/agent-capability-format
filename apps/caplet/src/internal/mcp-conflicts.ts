import {
  mcpConfigConflict,
  mcpPathFor,
  mcpServerOwnership,
  mcpServerPointer,
  readJsonObject,
  regionEditProblem,
  uneditableFile,
} from "@caplet/adapters/common";
import {
  type AcfCapability,
  type Carrier,
  capabilityCarrier,
  type Diagnostic,
  type ReadOnlyFs,
  type Scope,
  type TargetId,
} from "@caplet/core";
import { hasJsonPointer } from "../apply/json-pointer.js";
import { readSidecar, relativeSidecarPath, sidecarPath } from "../apply/sidecar.js";

/** The scope and target whose MCP servers are checked, and how their files are read. */
export type McpConflictContext = {
  target: TargetId;
  scope: Scope;
  installRoot: string;
  /** The configured `targets.<target>.carrier`, if any. */
  carrier?: Carrier | undefined;
  fs: ReadOnlyFs;
};

/**
 * Withholds the MCP servers caplet must not write for one scope and target, each reported as
 * `acf.mcp.config-conflict` (error).
 *
 * A server name two or more capabilities declare for the target is withheld from all of them:
 * one MCP file holds one server per name and ACF picks no winner (SPEC.md 17.6). On JSON-config
 * targets a server the MCP file already defines without a sidecar entry owning it is the user's
 * and is withheld too; the Codex adapter detects that case itself from its markers.
 * Only capabilities written into the target's shared MCP file take part: a Claude plugin keeps
 * its servers in its own `.mcp.json` under a plugin-scoped name, and a target with no MCP file
 * at the scope writes none.
 *
 * Whether caplet can edit the file is decided here for all their servers, before a conflict, a
 * refusal or `enabled: false` leaves one out: `acf.apply.uneditable` keeps every planned change
 * off the file. `capabilities` are already narrowed to `target`.
 */
export async function withholdConflictingMcpServers(
  capabilities: readonly AcfCapability[],
  context: McpConflictContext,
): Promise<{ capabilities: AcfCapability[]; diagnostics: Diagnostic[] }> {
  const { target } = context;
  const file = mcpPathFor(target, context.installRoot, context.scope);
  if (file === undefined) return { capabilities: [...capabilities], diagnostics: [] };
  const shared = capabilities.filter(
    (capability) => capabilityCarrier(capability, target, context.carrier) === "loose",
  );
  const declaredBy = new Map<string, string[]>();
  for (const capability of shared) {
    for (const server of capability.mcp?.servers ?? []) {
      const owners = declaredBy.get(server.name) ?? [];
      owners.push(capability.manifest.name);
      declaredBy.set(server.name, owners);
    }
  }
  if (declaredBy.size === 0) return { capabilities: [...capabilities], diagnostics: [] };
  const diagnostics: Diagnostic[] = [];
  const text = await context.fs.readText(file);
  const problem = regionEditProblem(
    text,
    [...declaredBy.keys()].map((name) => mcpServerOwnership(target, name)),
  );
  if (problem !== null) diagnostics.push(uneditableFile(file, problem, target));
  const userDefined =
    target === "codex" || problem !== null
      ? () => false
      : await userDefinedServers(file, text, context);
  const kept = capabilities.map((capability) => {
    const mcp = capability.mcp;
    if (mcp === undefined || !shared.includes(capability)) return capability;
    const servers = mcp.servers.filter((server) => {
      const others = (declaredBy.get(server.name) ?? []).filter(
        (owner) => owner !== capability.manifest.name,
      );
      const owners = others.length > 0 ? others : userDefined(server.name) ? "user-defined" : null;
      if (owners === null) return true;
      diagnostics.push(
        mcpConfigConflict({ file, server: server.name, target, capability, owners }),
      );
      return false;
    });
    return servers.length === mcp.servers.length
      ? capability
      : { ...capability, mcp: { ...mcp, servers } };
  });
  return { capabilities: kept, diagnostics };
}

/** Whether the JSON MCP file holds a server without a sidecar entry of the install root owning it. */
async function userDefinedServers(
  file: string,
  text: string | null,
  context: McpConflictContext,
): Promise<(name: string) => boolean> {
  const config = readJsonObject(text);
  const relative = relativeSidecarPath(context.installRoot, file);
  const owns = (await readSidecar(sidecarPath(context.installRoot))).managed
    .filter((entry) => entry.path === relative)
    .flatMap((entry) => entry.owns);
  if (owns.some((own) => own.kind === "file")) return () => false;
  const owned = new Set(owns.flatMap((own) => (own.kind === "json-pointer" ? [own.pointer] : [])));
  return (name) => {
    const pointer = mcpServerPointer(context.target, name);
    return hasJsonPointer(config, pointer) && !owned.has(pointer);
  };
}
