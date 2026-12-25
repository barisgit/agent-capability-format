/**
 * Native MCP server serialization (canonical-mcp, per-target MCP support table).
 *
 * Each server is rendered for one target and carrier in that host's own config spelling,
 * from its canonical fields plus the target's own native extras. Support cells decide whether
 * each present field and placeholder is written, translated or refuses the server; extras of
 * every other dialect are reported as dropped (or refuse the server when they restrict).
 */
import path from "node:path";
import {
  type AcfCapability,
  type AcfOwnership,
  acfPathPlaceholders,
  applicableTargets,
  type Carrier,
  carriersOf,
  componentOmitted,
  type Diagnostic,
  type EmitInput,
  type FileDiff,
  type McpServer,
  nativeExtras,
  nativeKeyInfo,
  type ReadOnlyFs,
  recoveryFor,
  type Scope,
  type SupportSubject,
  type TargetId,
} from "@caplet/core";
import { makeFileDiff } from "./diff.js";
import { jsonPointerEscape, mergeJson } from "./json-merge.js";
import { removeMarkedBlock, replaceMarkedBlock } from "./markers.js";
import { substitutePlaceholders } from "./placeholders.js";
import { setOwn } from "./records.js";
import {
  type ComponentReport,
  considerField,
  type EmitReport,
  emptyReport,
  reportForeignExtras,
} from "./support-report.js";
import { renderTomlTable, tomlDefinesTable } from "./toml.js";
import { regionEditProblem, uneditableFile } from "./uneditable.js";

// Built from parts so the source holds no `${...}` string literal (biome noTemplateCurlyInString).
const PLACEHOLDER_OPEN = "$";
const DATA_DIR = `${PLACEHOLDER_OPEN}{ACF_DATA_DIR}`;

/** Values the server's path placeholders become in the written config. */
export type McpPlaceholderValues = {
  /**
   * Replaces `${ACF_CAPABILITY_DIR}` and `${ACF_PACKAGE_DIR}`; `./` cwd values resolve against it.
   */
  capabilityDir: string;
  /** Replaces `${ACF_HOOK_DIR}` (the directory of the capability's MCP file). */
  hookDir: string;
  /** Replaces `${ACF_DATA_DIR}`. */
  dataDir: string;
};

/** An MCP server rendered for one target and carrier. */
export type NativeMcpServer = ComponentReport & {
  /**
   * The server entry in the target's spelling; null when the server is refused, or disabled on a
   * target without a native disable switch, where omitting it keeps it from starting.
   */
  entry: Record<string, unknown> | null;
  /** True when the written entry references the capability data directory. */
  usesDataDir: boolean;
};

/** Every placeholder a stdio value may hold; a command starting with one is translated. */
const STDIO_PLACEHOLDERS = [...acfPathPlaceholders, DATA_DIR];

/**
 * Placeholders that have their own support row per field (`mcp.<field>=<placeholder>`). The
 * reader rejects `${ACF_DATA_DIR}` in url and headers, so those fields list path placeholders only.
 */
const placeholderRows = {
  args: STDIO_PLACEHOLDERS,
  env: STDIO_PLACEHOLDERS,
  cwd: STDIO_PLACEHOLDERS,
  url: acfPathPlaceholders,
  headers: acfPathPlaceholders,
} as const;

/** Text Pi's built-in MCP support runs (a leading `!`) or rewrites in `env` and header values. */
const SHELL_SYNTAX = /^!|\$(?:[$!]|[A-Za-z_]|\{[A-Za-z_]\w*\})/;

/**
 * Renders `server` for `target` on `carrier` (default `loose`), substituting placeholders with
 * `values`. Reusable by every MCP writer, including the Claude plugin carrier, which passes its
 * own plugin variables as `values`.
 */
export function renderNativeMcpServer(
  capability: AcfCapability,
  server: McpServer,
  target: TargetId,
  values: McpPlaceholderValues,
  carrier: Carrier = "loose",
): NativeMcpServer {
  const subject: SupportSubject & { family: "mcp" } = {
    capability: capability.manifest.name,
    target,
    carrier,
    family: "mcp",
    component: server.name,
  };
  const report = emptyReport();
  const considered = (field: string) => considerField(report, subject, field)?.kind;
  const carried = (field: string): boolean => {
    const kind = considered(field);
    return kind === "native" || kind === "translated";
  };
  // Where disabling means not writing the server, none of its other fields is consulted.
  if (server.enabled === false) {
    const kind = considered("mcp.enabled=false");
    considered("mcp.enabled=false.definition");
    if (kind === "translated") return { ...report, entry: null, usesDataDir: false };
  }
  const substitute = (value: string): string =>
    substitutePlaceholders(value, values).replaceAll(DATA_DIR, values.dataDir);
  // Placeholder rows refine a carried field; a refused placeholder refuses the whole server.
  const placeholders = (field: keyof typeof placeholderRows, present: readonly string[]): void => {
    for (const placeholder of placeholderRows[field]) {
      if (present.some((value) => value.includes(placeholder)))
        carried(`mcp.${field}=${placeholder}`);
    }
  };
  // Checked as written: a substituted path can hold such text as well as the declared value.
  const shellSyntax = (field: "env" | "headers", written: Record<string, string>): void => {
    if (Object.values(written).some((value) => SHELL_SYNTAX.test(value)))
      carried(`mcp.${field}=shell-syntax`);
  };

  carried(`mcp.transport=${server.transport}`);
  const fields: Fields = {};
  if (server.transport === "stdio") {
    if (carried(commandField(server.command))) fields.command = substitute(server.command);
    if (server.args !== undefined && carried("mcp.args")) {
      placeholders("args", server.args);
      fields.args = server.args.map(substitute);
    }
    if (server.env !== undefined && carried("mcp.env")) {
      placeholders("env", Object.values(server.env));
      fields.env = mapValues(server.env, substitute);
      shellSyntax("env", fields.env);
    }
    if (server.cwd !== undefined && carried("mcp.cwd")) {
      placeholders("cwd", [server.cwd]);
      fields.cwd = resolveCwd(server.cwd, values.capabilityDir, substitute);
    }
  } else {
    if (carried("mcp.url")) {
      placeholders("url", [server.url]);
      fields.url = substitute(server.url);
    }
    if (server.headers !== undefined && carried("mcp.headers")) {
      placeholders("headers", Object.values(server.headers));
      fields.headers = mapValues(server.headers, substitute);
      shellSyntax("headers", fields.headers);
    }
  }

  const policy = serverPolicy(server, carried);

  const extras: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(nativeExtras(server.targets, target))) {
    // Core fields own their generated keys; validation reports an extra that repeats one.
    if (nativeKeyInfo(target, "mcp", key)?.generatedFrom !== undefined) continue;
    setOwn(extras, key, value);
  }
  reportForeignExtras(report, subject, server.targets);

  const usesDataDir = [
    fields.command,
    fields.cwd,
    ...(fields.args ?? []),
    ...Object.values(fields.env ?? {}),
  ].some((value) => value?.includes(values.dataDir) === true);
  const entry = report.refused
    ? null
    : {
        ...dialectEntry(target, server.transport, fields),
        ...policyEntry(target, policy),
        ...extras,
      };
  return { ...report, entry, usesDataDir: entry !== null && usesDataDir };
}

/**
 * Writes the capability's MCP servers into `target`'s own config file for `input.scope` and
 * accumulates support decisions in `report`. Creates the capability data directory
 * (`<install-root>/.acf/data/<capability>/`) when a written server uses `${ACF_DATA_DIR}`.
 */
export async function emitMcp(
  input: EmitInput,
  fs: ReadOnlyFs,
  target: TargetId,
  report: EmitReport,
): Promise<FileDiff[]> {
  const capability = input.capability;
  const mcp = capability.mcp;
  if (mcp === undefined || mcp.servers.length === 0) return [];
  const values: McpPlaceholderValues = {
    capabilityDir: capability.root,
    hookDir: path.dirname(mcp.path),
    dataDir: capabilityDataDir(input.installRoot, capability.manifest.name),
  };
  const file = mcpPathFor(target, input.installRoot, input.scope);
  if (file === undefined) {
    for (const server of mcp.servers)
      report.diagnostics.push(unwritableServer(input, target, server));
    return [];
  }
  const entries: { name: string; entry: Record<string, unknown> }[] = [];
  let usesDataDir = false;
  for (const server of [...mcp.servers].sort((a, b) => a.name.localeCompare(b.name))) {
    const rendered = renderNativeMcpServer(capability, server, target, values);
    report.diagnostics.push(...rendered.diagnostics);
    report.outcomes.push(...rendered.outcomes);
    if (rendered.entry === null) continue;
    usesDataDir ||= rendered.usesDataDir;
    entries.push({ name: server.name, entry: rendered.entry });
  }
  if (entries.length === 0) return [];
  const keep = path.join(values.dataDir, ".keep");
  const keepBefore = usesDataDir ? await fs.readText(keep) : null;
  const keepDiff = makeFileDiff(keep, keepBefore, "", [{ kind: "file" }]);
  const before = await fs.readText(file);
  const problem = regionEditProblem(
    before,
    entries.map(({ name }) => mcpServerOwnership(target, name)),
  );
  if (problem !== null) {
    report.diagnostics.push(uneditableFile(file, problem, target));
    // The servers written earlier stay, and so does the data directory they use.
    return keepBefore === null ? [] : [keepDiff];
  }
  let after = before ?? "";
  const owns: AcfOwnership[] = [];
  for (const { name, entry } of entries) {
    const own = mcpServerOwnership(target, name);
    if (own.kind === "marker") {
      // A second [mcp_servers.<name>] table, or one inside an inline mcp_servers value, makes
      // config.toml invalid; the user's own definition wins and the server is not written.
      if (tomlDefinesTable(removeMarkedBlock(after, own.name), ["mcp_servers", name])) {
        report.diagnostics.push(
          mcpConfigConflict({ file, server: name, target, capability, owners: "user-defined" }),
        );
        continue;
      }
      after = replaceMarkedBlock(after, own.name, renderTomlTable(["mcp_servers", name], entry));
    } else after = mergeJson(after, own.pointer, entry);
    owns.push(own);
  }
  if (owns.length === 0) return [];
  const diffs = [makeFileDiff(file, before, after, owns)];
  if (usesDataDir) diffs.push(keepDiff);
  return diffs;
}

/** The region of the target's MCP file that holds server `name`. */
export function mcpServerOwnership(
  target: TargetId,
  name: string,
): Extract<AcfOwnership, { kind: "marker" | "json-pointer" }> {
  return target === "codex"
    ? { kind: "marker", name: `mcp_servers.${name}` }
    : { kind: "json-pointer", pointer: mcpServerPointer(target, name) };
}

/**
 * The support diagnostics of every `capability` MCP server that applies to `target` on the loose
 * carrier, without writing anything. Placeholder values do not affect support, so none are
 * resolved against an install root.
 */
export function mcpSupport(capability: AcfCapability, target: TargetId): Diagnostic[] {
  const mcp = capability.mcp;
  if (mcp === undefined) return [];
  const values: McpPlaceholderValues = {
    capabilityDir: capability.root,
    hookDir: path.dirname(mcp.path),
    dataDir: capability.root,
  };
  return mcp.servers
    .filter((server) => applicableTargets(capability, server).includes(target))
    .flatMap((server) => renderNativeMcpServer(capability, server, target, values).diagnostics);
}

/** The JSON pointer of MCP server `name` in a JSON-config target's MCP file. */
export function mcpServerPointer(target: TargetId, name: string): string {
  return `/${target === "opencode" ? "mcp" : "mcpServers"}/${jsonPointerEscape(name)}`;
}

/** Who else claims an MCP server name in one target's MCP file. */
export type McpConflict = {
  file: string;
  server: string;
  target: TargetId;
  capability: AcfCapability;
  /** The user's own definition, or the other capabilities declaring the same name. */
  owners: "user-defined" | readonly string[];
};

/**
 * `acf.mcp.config-conflict` (error): writing `capability`'s server would overwrite one caplet
 * does not own for it, so caplet writes nothing for that server on that target.
 */
export function mcpConfigConflict(conflict: McpConflict): Diagnostic {
  const { file, server, target, capability, owners } = conflict;
  const name = capability.manifest.name;
  const recovery = `exclude: { mcp: [${server}] }`;
  const message =
    owners === "user-defined"
      ? `${file} already defines MCP server ${server} (user-defined), so caplet does not write ${name}'s server over it; rename or remove that definition, or use ${recovery}`
      : `MCP server ${server} of ${name} is also declared by ${owners.join(", ")} for ${target}, so caplet writes it for none of them; keep it in one capability with ${recovery} on the others`;
  return {
    severity: "error",
    code: "acf.mcp.config-conflict",
    message,
    targetId: target,
    family: "mcp",
    capability: { name, version: capability.manifest.version },
    path: file,
    data: { server, owners: owners === "user-defined" ? [owners] : [...owners] },
  };
}

/** The capability's persistent data directory on loose carriers (`${ACF_DATA_DIR}`). */
export function capabilityDataDir(installRoot: string, capabilityName: string): string {
  return path.resolve(installRoot, ".acf", "data", capabilityName);
}

/**
 * The config file a target reads MCP servers from at `scope`: Claude's project `.mcp.json`,
 * Codex `config.toml`, OpenCode's `opencode.json` (project root or user config directory), and
 * `mcp.json` in the install root otherwise. Undefined when no file caplet may write carries
 * servers for that scope ({@link HOST_OWNED_MCP_FILES}).
 */
export function mcpPathFor(
  targetId: TargetId,
  installRoot: string,
  scope: Scope,
): string | undefined {
  if (HOST_OWNED_MCP_FILES[targetId]?.[scope] !== undefined) return undefined;
  const projectRoot = path.dirname(installRoot);
  switch (targetId) {
    case "claude":
      return path.join(projectRoot, ".mcp.json");
    case "codex":
      return path.join(installRoot, "config.toml");
    case "opencode":
      return path.join(scope === "project" ? projectRoot : installRoot, "opencode.json");
    default:
      return path.join(installRoot, "mcp.json");
  }
}

/**
 * The only file a target reads MCP servers from at a scope, where that file belongs to the host
 * and caplet must not edit it: Claude reads user servers only from `~/.claude.json`, a state
 * file Claude itself rewrites, so the loose carrier has no safe place for them.
 */
const HOST_OWNED_MCP_FILES: Partial<Record<TargetId, Partial<Record<Scope, string>>>> = {
  claude: { user: "~/.claude.json" },
};

/**
 * `acf.support.component-omitted` for a server whose target has no writable MCP file at the
 * scope. A target with a plugin carrier, such as Claude, installs the servers through the plugin
 * instead.
 */
function unwritableServer(input: EmitInput, target: TargetId, server: McpServer): Diagnostic {
  const subject = {
    capability: input.capability.manifest.name,
    target,
    carrier: "loose" as const,
    family: "mcp" as const,
    component: server.name,
  };
  const file = HOST_OWNED_MCP_FILES[target]?.[input.scope];
  const recovery = recoveryFor(subject);
  return componentOmitted(
    subject,
    file === undefined
      ? `${target} has no ${input.scope}-scope MCP config file caplet may edit`
      : `${target} reads ${input.scope}-scope MCP servers only from ${file}, which caplet does not edit`,
    {
      recovery: carriersOf(target).available.includes("plugin")
        ? `targets.${target}.carrier: plugin or ${recovery}`
        : recovery,
    },
  );
}

type Fields = {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
};

/** The support-row field of a stdio command: its leading placeholder, else absolute or bare. */
function commandField(command: string): string {
  const base = STDIO_PLACEHOLDERS.find((placeholder) => command.startsWith(placeholder));
  if (base !== undefined) return `mcp.command=${base}`;
  return path.isAbsolute(command) ? "mcp.command=absolute" : "mcp.command=bare";
}

/** A relative `cwd` resolves against the capability directory; others get placeholders filled. */
function resolveCwd(
  cwd: string,
  capabilityDir: string,
  substitute: (value: string) => string,
): string {
  return cwd === "." || cwd.startsWith("./") ? path.join(capabilityDir, cwd) : substitute(cwd);
}

/**
 * The entry in each target's spelling (claude-code.md, codex.md, cursor.md, opencode.md,
 * facets/mcp.md).
 */
function dialectEntry(
  target: TargetId,
  transport: McpServer["transport"],
  fields: Fields,
): Record<string, unknown> {
  const { command, args, env, cwd, url, headers } = fields;
  if (transport === "stdio") {
    switch (target) {
      case "claude":
        return defined({ command, args, env });
      case "cursor":
        return defined({ type: "stdio", command, args, env });
      case "opencode":
        return defined({
          type: "local",
          command: command === undefined ? undefined : [command, ...(args ?? [])],
          environment: env,
          cwd,
        });
      default:
        return defined({ command, args, env, cwd });
    }
  }
  switch (target) {
    case "claude":
      return defined({ type: transport, url, headers });
    case "codex":
      return defined({ url, http_headers: headers });
    case "opencode":
      return defined({ type: "remote", url, headers });
    default:
      return defined({ url, headers });
  }
}

/** Server policy values a target's cells carry. */
type Policy = {
  enabled?: false;
  toolsEnabled?: string[];
  toolsDisabled?: string[];
  startupMs?: number;
  toolMs?: number;
  toolsPromoted?: string[];
};

/**
 * Consults the support cell of every policy field `server` sets and keeps the values the target
 * carries. A disabled server reaches here only where the target has a disable switch.
 */
function serverPolicy(server: McpServer, carried: (field: string) => boolean): Policy {
  const policy: Policy = {};
  if (server.enabled === false) policy.enabled = false;
  const { tools, timeouts } = server;
  if (tools?.enabled !== undefined && carried("mcp.tools.enabled"))
    policy.toolsEnabled = tools.enabled;
  if (tools?.disabled !== undefined && carried(toolNamesField("disabled", tools.disabled)))
    policy.toolsDisabled = tools.disabled;
  if (timeouts?.startupMs !== undefined && carried("mcp.timeouts.startupMs"))
    policy.startupMs = timeouts.startupMs;
  const toolMs = timeouts?.toolMs;
  if (toolMs !== undefined) {
    const field = toolMs < 1000 ? "mcp.timeouts.toolMs=below-1000" : "mcp.timeouts.toolMs";
    if (carried(field)) policy.toolMs = toolMs;
  }
  if (tools?.promoted !== undefined && carried(toolNamesField("promoted", tools.promoted)))
    policy.toolsPromoted = tools.promoted;
  return policy;
}

/** The support row for a tool list; a name holding `*` has its own, since a host may read it as a pattern. */
function toolNamesField(list: "disabled" | "promoted", names: readonly string[]): string {
  const field = `mcp.tools.${list}`;
  return names.some((name) => name.includes("*")) ? `${field}=wildcard` : field;
}

/** The carried policy values in each target's spelling (field-support server policy rows). */
function policyEntry(target: TargetId, policy: Policy): Record<string, unknown> {
  const { enabled, toolsEnabled, toolsDisabled, startupMs, toolMs, toolsPromoted } = policy;
  switch (target) {
    case "claude":
      return defined({ timeout: toolMs });
    case "codex":
      return defined({
        enabled,
        enabled_tools: toolsEnabled,
        disabled_tools: toolsDisabled,
        startup_timeout_ms: startupMs,
        tool_timeout_sec: toolMs === undefined ? undefined : toolMs / 1000,
      });
    case "opencode":
      return defined({ enabled });
    case "pi":
      return defined({
        excludeTools: toolsDisabled,
        promotedTools: toolsPromoted,
        toolExposure: piToolExposure(toolsDisabled, toolsPromoted),
      });
    default:
      return {};
  }
}

/**
 * The same filters for Pi's built-in MCP support, which reads only `toolExposure`. The
 * pi-mcp-adapter extension replaces that support and reads only the other two keys of the same
 * file, so an entry carries both spellings. A tool both denied and promoted stays hidden.
 */
function piToolExposure(
  disabled: readonly string[] = [],
  promoted: readonly string[] = [],
): Record<string, "direct" | "hidden"> | undefined {
  if (disabled.length === 0 && promoted.length === 0) return undefined;
  return Object.fromEntries([
    ...promoted.map((tool) => [tool, "direct"] as const),
    ...disabled.map((tool) => [tool, "hidden"] as const),
  ]);
}

/** `record` without its undefined fields. */
function defined(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

function mapValues(
  record: Record<string, string>,
  map: (value: string) => string,
): Record<string, string> {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, map(value)]));
}
