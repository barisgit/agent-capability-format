Depends on `plugin-interop-foundation`; Agent Plugins cells depend on `agent-plugins-output`.

## 1. Display names

- [ ] 1.1 Add package and skill `display-name`, release the SPEC.md §15 reservation, map to Claude `displayName` and Codex `interface.display_name`; verify with validation tests and goldens.

## 2. MCP enablement, filters and timeouts

- [x] 2.1 Add `enabled` with native cells and the declared omission loss; verify with goldens for Codex and OpenCode native disable and a `lossy` omission diagnostic for Claude.
- [x] 2.2 Add `tools.enabled` and `tools.disabled`, native on Codex (and `excludeTools` on Pi) and refused where the server entry cannot carry them; verify with Codex goldens and negative fixtures for Claude and loose targets.
- [x] 2.3 Add `timeouts.startupMs` and `timeouts.toolMs` with unit conversion and value-domain conditions; verify with Claude goldens for 30000 and 500 ms and Codex second conversion.
- [x] 2.4 Add `tools.promoted`, native on Pi and degraded elsewhere, and expose the new server fields in the SDK `McpServerView`; verify with goldens and SDK tests.
- [ ] 2.5 Add the Copilot cells (loose `tools` allowlist, plugin-carrier refusal) and the Agent Plugins refusals for the server policy fields once `agent-plugins-output` lands; verify with a Copilot plugin-carrier negative fixture and a Copilot loose golden.

## 3. Path-scoped activation

- [ ] 3.1 Add `verified` tests against Claude and Cursor for the glob constructs `*`, `**`, `?`, `{a,b}` and for when each host activates a path-scoped skill; record evidence. Promote `paths` only if both agree; otherwise record the result and keep the extras.

## 4. Migration, documentation and verification

- [ ] 4.1 Report per-target extras that duplicate a newly promoted field with a migration warning and an automatic fix in `caplet check --fix`; verify with fixtures.
- [ ] 4.2 Update SPEC.md and README tables; run `bun run ci`, `openspec validate canonical-skill-mcp-extensions --strict` and `git diff --check`.
