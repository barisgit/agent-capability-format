## ADDED Requirements

### Requirement: Server enablement
The canonical MCP server SHALL accept `enabled` (boolean, default `true`). `enabled: false` splits into a `restricting` part (the server does not start) and a `descriptive` part (the definition stays installed). A target with a per-server disable switch SHALL emit it; elsewhere the writer SHALL omit the server and report the lost definition as `acf.support.degraded` (`lossy`). Writers SHALL NOT write consumer-owned enablement state outside the server entry.

#### Scenario: Disabled server for Claude and Codex
- **WHEN** a server with `enabled: false` is planned for Claude and Codex
- **THEN** the Codex entry contains `enabled = false`, the Claude output has no entry for the server, and the plan shows a `lossy` degradation for Claude naming the server and that enabling it takes a changed declaration

#### Scenario: Disabled server for OpenCode
- **WHEN** a server with `enabled: false` is planned for OpenCode
- **THEN** the `opencode.json` entry contains `"enabled": false` and no diagnostic is reported

#### Scenario: Consumer-owned state untouched
- **WHEN** a server with `enabled: false` is planned for Claude
- **THEN** caplet writes no `disabledMcpServers` or `disabledMcpjsonServers` entry

### Requirement: Tool filters
The canonical MCP server SHALL accept `tools.enabled` (non-empty allowlist of exact tool names) and `tools.disabled` (denylist of exact tool names that wins over the allowlist), both `restricting`. A writer SHALL emit a filter only into the server entry; where the host can express it only in consumer-owned settings (Claude `permissions`, OpenCode `permission`/`tools`) or not at all, it SHALL refuse the server.

#### Scenario: Allowlist to Codex and Claude
- **WHEN** a server with `tools.enabled: [search]` is planned for Codex and Claude
- **THEN** the Codex entry contains `enabled_tools = ["search"]` and the server is refused for Claude with `acf.support.refused` on `mcp.tools.enabled`

#### Scenario: Denylist to Pi
- **WHEN** a server with `tools.disabled: [delete_index]` is planned for Pi
- **THEN** the Pi entry contains `"toolExposure": { "delete_index": "hidden" }` for Pi's built-in MCP support and `"excludeTools": ["delete_index"]` for pi-mcp-adapter

#### Scenario: Empty allowlist
- **WHEN** a server declares `tools: { enabled: [] }`
- **THEN** validation fails and the server is not read; "no tools" is `enabled: false`

### Requirement: Server timeouts
The canonical MCP server SHALL accept `timeouts.startupMs` and `timeouts.toolMs` (positive integer milliseconds), both `descriptive`. Each native cell SHALL state its unit and value domain. A value a host cannot carry SHALL be dropped with a `lossy` diagnostic, never clamped, and writers SHALL NOT set process-wide timeouts (Claude `MCP_TIMEOUT`) or a host timeout that also bounds another phase (OpenCode per-server `timeout`).

#### Scenario: Claude tool timeout above the minimum
- **WHEN** a server with `timeouts.toolMs: 30000` is written for Claude
- **THEN** the Claude entry contains `"timeout": 30000`

#### Scenario: Claude tool timeout below the minimum
- **WHEN** a server with `timeouts.toolMs: 500` is written for Claude
- **THEN** the Claude entry has no `timeout` key and the plan reports the drop naming the 1000 ms minimum

#### Scenario: Codex units
- **WHEN** a server with `timeouts: { startupMs: 15000, toolMs: 500 }` is written for Codex
- **THEN** the Codex entry contains `startup_timeout_ms = 15000` and `tool_timeout_sec = 0.5`

### Requirement: Promoted tools
The canonical MCP server SHALL accept `tools.promoted` (exact tool names), `descriptive`: expose these tools to the model directly instead of behind the host's tool search or gateway. It SHALL carry no size limit; host budgets stay with the host. Hosts whose only equivalent applies to a whole server (Claude `alwaysLoad`, OpenCode `codemode`) SHALL drop it with a `lossy` diagnostic rather than translate it.

#### Scenario: Promoted tools to Pi and Claude
- **WHEN** a server with `tools.promoted: [search]` is planned for Pi and Claude
- **THEN** the Pi entry contains `"toolExposure": { "search": "direct" }` and `"promotedTools": ["search"]`, and the Claude entry has no `alwaysLoad` key, with a `lossy` diagnostic

#### Scenario: Direct consumer
- **WHEN** a direct consumer reads the server through `getMcpServers`
- **THEN** the view carries `enabled`, `tools` (with `tools.promoted`) and `timeouts` as declared

### Requirement: Pending MCP server meanings
The following MCP meanings SHALL be pending core in this change: `envFile`, Unix-socket transport, `headersHelper`, OAuth settings, tool auto-approval, deferred-loading hints, per-tool description overrides, watch-restart, and references to host environment variables, files or user options inside values. Native ACF SHALL author them through `targets.<target>.native` on the server, in the target's native spelling; a reader SHALL read them on an otherwise canonical server as that format's extras.

#### Scenario: Claude deferred-loading hint
- **WHEN** a native ACF server declares `targets.claude.native.alwaysLoad: true`
- **THEN** it is kept as a Claude extra and validation reports `acf.core.pending` naming the deferred-loading meaning

### Requirement: Inexpressible MCP servers on read
Readers SHALL keep a server whose meaning depends on a reference or authentication mechanism the canonical schema cannot express (host environment references, `headersHelper`, `${user_config.*}`, OAuth) as native remainder of the source format (whole server, not partially projected), emit it unchanged to that format, and report it as untranslated elsewhere.

#### Scenario: OAuth server in a Claude plugin
- **WHEN** a Claude plugin server declares `oauth.clientId`
- **THEN** the server is emitted unchanged for Claude and listed as untranslated for Codex

### Requirement: Host references in canonical MCP values
A `${...}` reference other than the ACF path and data placeholders in a canonical `command`, `args`, `env`, `cwd`, `url` or `headers` value SHALL be an error (`acf.mcp.placeholder.pending`) naming the field and the native authoring route, as SHALL `{env:NAME}`, `{file:PATH}` (OpenCode) and `$env:NAME` (pi-mcp-adapter). A reader SHALL keep a source server whose values hold such text as native remainder.

#### Scenario: OpenCode reference in a canonical field
- **WHEN** a native ACF server declares `args: ["--key={env:API_KEY}"]`
- **THEN** validation fails with `acf.mcp.placeholder.pending` on `args[0]`, so OpenCode never receives a value it would expand

#### Scenario: Header value Pi would run
- **WHEN** a native ACF server declares `headers: { X-Demo: "!touch /tmp/x" }`
- **THEN** Pi refuses the server with `acf.support.refused` by `mcp.headers=shell-syntax` without echoing the value, an earlier caplet-owned entry is removed from Pi's `mcp.json`, and every other target receives the literal value

#### Scenario: Denied tool name holding a star
- **WHEN** a server declares `tools.disabled: ["search*"]`
- **THEN** Pi refuses the server by `mcp.tools.disabled=wildcard`, because Pi would hide every tool the pattern matches, and Codex receives the exact name

#### Scenario: Host environment reference in a canonical field
- **WHEN** a native ACF server declares `env: { API_KEY: "${API_KEY}" }`
- **THEN** validation fails with `acf.mcp.placeholder.pending` on `env.API_KEY`, naming `targets.<target>.native` and package-level `targets.claude.native.mcpServers`, and nothing is written

### Requirement: Native keys of promoted MCP fields
A native key that a canonical server field generates (Claude `timeout`, Codex `enabled`, `enabled_tools`, `disabled_tools`, `startup_timeout_ms`, `startup_timeout_sec`, `tool_timeout_sec`, OpenCode `enabled`, Pi `toolExposure`, pi-mcp-adapter `excludeTools`, `promotedTools`) SHALL be `acf.extras.conflict` when authored as an extra, and readers SHALL project it into the canonical field.

#### Scenario: Claude tool timeout read as the canonical field
- **WHEN** a Claude plugin server declares `"timeout": 30000` and the capability is installed for Claude and Codex
- **THEN** the reader projects it to `timeouts.toolMs: 30000`, the Claude plugin `.mcp.json` keeps `"timeout": 30000` and the Codex entry contains `tool_timeout_sec = 30`

#### Scenario: Native spelling of a promoted field
- **WHEN** a native ACF server declares `targets.codex.native.enabled_tools: [search]`
- **THEN** validation fails with `acf.extras.conflict` naming `tools.enabled`

## MODIFIED Requirements

### Requirement: Per-target MCP support
MCP writers SHALL apply this table. Columns as in the skill table; Pi refers to the `mcp.json` that caplet's Pi target writes, which Pi's built-in MCP support reads unless the `pi-mcp-adapter` extension replaces it; a cell is N or T only where both honor the value.

| Canonical | Class | CC/p | CC/l | CX | CU | OC | PI |
|---|---|---|---|---|---|---|---|
| `transport: stdio` | functional | N `command` | N `command` | N | N | T `type: local`, command array | N |
| `transport: http` | functional | N `type: http` | N `type: http` | N `url` | N `url` | N `type: remote` | N |
| `transport: sse` | functional | N `type: sse` | N `type: sse` | R | R | R | R |
| `command` (bare executable) | functional | N | N | N | N | N | N |
| `command` under `${ACF_CAPABILITY_DIR}` | functional | T `${CLAUDE_PLUGIN_ROOT}/x` | T absolute | T absolute | T absolute | T absolute | T absolute |
| `command` under `${ACF_DATA_DIR}` | functional | T `${CLAUDE_PLUGIN_DATA}/x` | T caplet dir | T caplet dir | T caplet dir | T caplet dir | T caplet dir |
| `command` (absolute path) | functional | N | N | N | N | N | N |
| `args`, `env` | functional | N | N | N | N | T `environment` | N |
| `cwd` | functional | R | R | N | R | N | N |
| `url`, literal `headers` | functional | N | N | N `url`, `http_headers` | N | N | N |
| `env` or `headers` value written with a leading `!`, `$NAME`, `${NAME}`, `$$` or `$!` | functional | N | N | N | N | N | R |
| `${ACF_CAPABILITY_DIR}` in `args`, `env`, `cwd` | functional | T `${CLAUDE_PLUGIN_ROOT}` | T absolute | T absolute | T absolute | T absolute | T absolute |
| `${ACF_CAPABILITY_DIR}` in `url`, `headers` | functional | R | R | R | R | R | R |
| `${ACF_DATA_DIR}` in `args`, `env`, `cwd` | functional | T `${CLAUDE_PLUGIN_DATA}` | T caplet dir | T caplet dir | T caplet dir | T caplet dir | T caplet dir |
| `enabled: false`, server does not start | restricting | T omitted | T omitted | N `enabled = false` | T omitted | N `enabled: false` | T omitted |
| `enabled: false`, definition stays installed | descriptive | D | D | N | D | N | D |
| `tools.enabled` | restricting | R | R | N `enabled_tools` | R | R | R |
| `tools.disabled` | restricting | R | R | N `disabled_tools` | R | R | N `toolExposure` + `excludeTools` |
| `tools.disabled` with a name holding `*` | restricting | R | R | N `disabled_tools` | R | R | R |
| `timeouts.startupMs` | descriptive | D | D | N `startup_timeout_ms` | D | D | D |
| `timeouts.toolMs` at least 1000 | descriptive | N `timeout` | N `timeout` | T `tool_timeout_sec` = ms / 1000 | D | D | D |
| `timeouts.toolMs` below 1000 | descriptive | D | D | T `tool_timeout_sec` = ms / 1000 | D | D | D |
| `tools.promoted` | descriptive | D | D | D | D | D | N `toolExposure` + `promotedTools` |
| `tools.promoted` with a name holding `*` | descriptive | D | D | D | D | D | D |

Every D cell reports `acf.support.degraded` with severity `lossy`. The Pi cells are limited by the pi-mcp-adapter fork, which has `excludeTools` and `promotedTools` but no allowlist, disable switch or per-server timeouts; its `excludeTools` also hides `-`/`_` variants and prefixed names, so it never hides fewer tools than declared. The Claude `cwd` cells are refusals with `verified` evidence: Claude ignores a server `cwd` key (both `${CLAUDE_PLUGIN_ROOT}` and absolute values) and starts plugin stdio servers in the directory `claude` was launched from, not the plugin root (Claude 2.1.97). This includes the plugin-root `cwd` that the Agent Plugins reader materializes; a POSIX `cd` wrapper is not used because it changes the executed command and fails on Windows. Placeholders inside `cwd` follow the `cwd` row: where `cwd` is refused, so is every placeholder in it. The Cursor `cwd` cell is a refusal because Cursor documents `cwd` only for plugin MCP servers and its behavior for the loose `.cursor/mcp.json` is unknown. Path placeholders in `url` and `headers` are refused everywhere because no tool shares a meaning for a filesystem path in a URL. Every `${ACF_CAPABILITY_DIR}` row applies to each path placeholder, as its own registry row: `${ACF_PACKAGE_DIR}` translates the same way, and `${ACF_HOOK_DIR}`, which in an MCP value names the directory of the capability's MCP file, becomes `${CLAUDE_PLUGIN_ROOT}/<that directory>` in a Claude plugin and its absolute path on loose carriers.

#### Scenario: Agent Plugins server with cwd to Claude
- **WHEN** an Agent Plugins server with `"cwd": "./server"` is planned for Claude
- **THEN** the server is refused for Claude with `acf.support.refused`, and no command wrapper is emitted

## REMOVED Requirements

### Requirement: Pending MCP meanings
**Reason**: Server enablement, tool filters, timeouts and promoted tools became canonical fields, so the Claude `timeout` scenario no longer holds.
**Migration**: Replaced by the ADDED "Pending MCP server meanings", "Inexpressible MCP servers on read", "Host references in canonical MCP values" and "Native keys of promoted MCP fields"; author `enabled`, `tools.*` and `timeouts.*` instead of their native spellings.
