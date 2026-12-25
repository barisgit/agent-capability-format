# Agent Capability Format

Agent Capability Format (ACF) is a portable source format for declaring agent
capabilities once and emitting native artifacts for multiple agent hosts
(Claude Code, Codex, Cursor, OpenCode, Pi, …).

ACF coexists with:

- MCP for runtime tool protocols.
- Agent Skills for skill directories.
- Native host plugin / config systems.

ACF is **not** a universal plugin runtime, an MCP replacement, or an Agent
Skills replacement. It is a source format plus adapter model that emits
native artifacts and reports diagnostics whenever semantics do not map
cleanly.

## Install

The `caplet` CLI needs Node.js 20 or later (and `git` for remote sources).
macOS and Linux are supported; Windows is untested.

```bash
npm install --global @caplet/cli
caplet init
caplet add github:owner/repo --pin main
```

## Terminology in one minute

- **Capability** — the bag with an `acf.yml` manifest. The unit of
  distribution and the unit of import. (Other ecosystems sometimes call this
  a "skill pack" or "plugin bundle".)
- **Facet** — one entry inside a capability: a skill, agent, command,
  instruction, hook entry, or MCP server.
- **Facet family** — `skill`, `agent`, `command`, `instruction`, `hook`,
  `mcp`.
- **Target** — a supported host such as `claude`, `codex`, `cursor`,
  `opencode`, `pi`.
- **Adapter** — code that emits one capability into one target's native
  artifacts.
- **Instruction** — ambient guidance (other ecosystems often call this a
  "rule" or "ambient context").

## Capability files and directories

| File                   | Where it lives                                                                  | What it does                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `acf.yml`              | Inside one capability directory, at its root.                                   | The **capability manifest**. Declares one capability's identity, version, and applicability.  |
| `capabilities/`        | `~/.agents/capabilities/` (user) and `./.agents/capabilities/` (project).       | A **directory**, not a file. Every subdirectory containing `acf.yml` is autoloaded.           |
| `capabilities.yml`     | `~/.agents/capabilities.yml` and/or `./.agents/capabilities.yml`. Optional.     | A **scope-level import list**. Declares what `caplet update` / `caplet apply` resolve into `capabilities/`. |

## Capability layout

```txt
my-capability/
  acf.yml          # required manifest
  ACF.md           # optional capability-level Markdown
  assets/          # optional non-facet support files
  skills/
  agents/
  commands/
  instructions/
  hooks/           # hooks/hooks.yml (one file)
  mcp/             # mcp/mcp.yml (one file)
```

Only `acf.yml` is required. `acf.yaml` is accepted as an alias. `ACF.md` is
optional capability-level Markdown with optional YAML frontmatter.
`README.md` is allowed for distribution but is **not** consumed by ACF
semantics.

## Facet families

| Family      | Source                                                           | Notes                                                  | Written for (caplet 0.2)                    |
| ----------- | ---------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------- |
| Skill       | `skills/<name>/SKILL.md`                                         | Directory form only.                                   | All targets                                   |
| Agent       | `agents/<name>.md` or `agents/<name>/AGENT.md`                   | `mode: primary \| subagent \| all`, `model: inherit`. | Claude, OpenCode                              |
| Command     | `commands/<name>.md` or `commands/<name>/COMMAND.md`             | Ordered `arguments: []`, symbolic `agent`.             | Claude, OpenCode                              |
| Instruction | `instructions/<name>.md` or `instructions/<name>/INSTRUCTION.md` | `activation: always` or `activation.when.<triggerName>`. | Claude (`always`), Cursor (`file_context`) |
| Hook        | `hooks/hooks.yml`                                                | Keyed by canonical hook type.                          | None ([refused](#hooks-in-one-paragraph))     |
| MCP         | `mcp/mcp.yml`                                                    | `transport: stdio \| http \| sse`.                     | All targets                                   |

On any other target the component is refused with `acf.support.refused`,
like a hook: caplet writes no file the host would not read, and the
capability is blocked there until you exclude the component or the target
(SPEC.md §22.4).

All Markdown-backed facets require frontmatter `name` and `description`.
`name` matches the discovered file/directory basename and is a slug
(`^[a-z0-9]+(-[a-z0-9]+)*$`).

`-C <directory>` / `--cwd <directory>` selects the working directory for the
entire command. Relative paths are resolved once, from the invocation directory;
source paths and generated outputs then use that selected directory.

## Resolution scopes

Capabilities are autoloaded from two scopes:

- **User** — `~/.agents/capabilities/`.
- **Project** — `./.agents/capabilities/` in the selected working directory.
  Ancestors are never searched; run from the project root or select it with `-C`.

Explicit `--scope project` requires a local `.agents/` directory; run `caplet
init` first if it is absent. It never falls back to user scope, and the user
home (including symlink aliases) cannot be a project scope. A project `.agents`
symlink must stay inside the selected project. With `--scope all`
(the default for emission), an absent project scope means user scope only.
`add` and `remove` infer project only from the selected directory's own
`.agents/`; otherwise they select user scope. A manifest is optional when
loading an existing capability tree. Once caplet has installed something from a
manifest, a missing `capabilities.yml` stops every command for that scope with
an error instead of uninstalling: restore the file, or create an empty one
(`caplet init` in a project) and run `caplet apply` to uninstall. A dangling
`capabilities.yml` link is refused the same way even when nothing is installed.

Each scope may have a `capabilities.yml` declaring remote and local sources
to fetch into that scope's `capabilities/` directory:

```yaml
acf: 1
capabilities:
  - source: github:vercel-labs/agent-skills
    ref: v1.5.6
    include:
      skills: [react-best-practices, next-app-router]
  - source: path:../my-private
    capabilities: engineering-workflows
  - source: github:myorg/capability-pack
    ref: main
    capabilities: [software/*, hardware/**]
```

A multi-capability repository uses `acf/<capability-path>/acf.yml`.
`capabilities` selects exact or globbed paths relative to that `acf/` directory;
a scalar selects one, a list selects several, and omission selects all. `*`
stays within one segment, `?` matches one character, and a `**` segment is
recursive. Use `path` first when the collection lives in a monorepo subtree.
Pointing directly at its `acf/` directory also works; selectors remain relative
to that directory.

Native `acf.yml` rejects unknown top-level keys and requires strict SemVer 2.0.0
versions. Unknown `only`/`except` target ids in manifests or source entries are
errors, with suggestions for nearby registry ids. Markdown frontmatter remains
permissive for non-core fields.

Sources are `github:owner/repo`, `git:<url>`, or `path:<location>`. The
resolver writes one copy into `capabilities/<name>/`. Per-host fan-out
happens at emit time, not resolve time. Project shadows user on name
collision with an info diagnostic; same-scope collisions are an error unless
resolved by `rename:` or `exclude:`. `caplet add --as <slug>` validates the
name before writing and requires exactly one selected capability; a failed add
leaves `capabilities.yml` unchanged. `rename` changes capability identity, not
facet names. Use a `rename: {old-name: new-name}` mapping for a collection,
and `exclude: {skills: [duplicate-name]}` to resolve a skill collision.
After target filtering, same-scope `(family, name)` collisions fail emission
with `acf.facet.name-collision`; project facets shadow user facets with
`acf.facet.shadowed` (info) in the project-merged effective view only.
Each scope still emits its own selection: a project never removes global user
files, ownership, or plugin registration by shadowing them. Claude can load both
scope plugins and reports `acf.claude.duplicate-scope` rather than hiding the user
plugin for one project.

Repositories do not need to adopt ACF before caplet can consume them. Caplet
reads four source formats and takes the first it finds: ACF (`acf.yml` or an
`acf/` collection), an Agent Plugins 1.0 package (`plugin.json`), a Claude
plugin (`.claude-plugin/plugin.json`), then bare skills (a root `SKILL.md`,
`skills/<name>/SKILL.md`, or one-level-deep `<name>/SKILL.md`). Set
`format: acf | agent-plugins | claude-plugin | skills` on the entry to choose
another. A plugin becomes one capability named after it; what ACF cannot
express (agents, commands, hooks, LSP servers, ...) is kept and copied to
the same host unchanged. Each bare skill becomes one synthesized capability,
and its portable references and scripts are included automatically.

A source that has bare skills and a `.claude-plugin/plugin.json` used to be
read as skills; it is now read as a Claude plugin. Add `format: skills` to
keep the old result.

An imported skill whose frontmatter gives a host-native key a value that
host rejects (for example `effort: extreme`) used to load as written; it is
now left out for every target with the warning
`acf.source.component-invalid`, and the rest of the source still loads.

Select one capability directly from GitHub with the add-only `@name`
shorthand:

```bash
caplet add github:vercel-labs/skills@find-skills --pin main
```

The persisted source remains `github:vercel-labs/skills` with
`capabilities: [find-skills]`. On an interactive terminal, adding an
unqualified source with multiple capabilities opens a numbered multi-select;
non-interactive use and `--yes` keep the deterministic install-all behavior.

For a monorepo source, set `path:` to the subtree containing either an
`acf/` collection or one direct capability. The equivalent CLI for a direct
capability subtree is:

```bash
caplet add github:owner/monorepo --pin main --path packages/my-capability
```

Referenced assets are emitted byte-for-byte; executable permission bits are
preserved in resolved and emitted trees.

## Resolve vs. emit

ACF has two distinct phases:

1. **Resolve** — capabilities land in `capabilities/<name>/` per scope. One
   copy, host-agnostic.
2. **Emit** — adapters render each capability into native artifacts in each
   target's install location (`~/.claude/`, `./.cursor/`, …). Re-targeting is
   a re-emit, not a re-install.

The reference CLI `caplet` (`caplet --help` is authoritative):

| Group   | Command                     | What it does                                                                 |
| ------- | --------------------------- | ---------------------------------------------------------------------------- |
| Manage  | `caplet init`               | Create `.agents/capabilities.yml` for this project.                          |
| Manage  | `caplet add <source>`       | Add one source to `capabilities.yml`, resolve, and apply (`--no-apply` to skip). |
| Manage  | `caplet remove <name>...`   | Remove a capability and its managed output.                                  |
| Manage  | `caplet update [name]`      | Re-resolve sources to their latest refs and apply (`--no-apply`: lock only). |
| Sync    | `caplet apply`              | Resolve (fetching as needed) and reconcile native artifacts.                 |
| Inspect | `caplet status`             | Summarize scopes, capabilities, and pending changes. Bare `caplet` runs it.  |
| Inspect | `caplet list`               | List installed capabilities. `caplet ls` is a supported alias.               |
| Inspect | `caplet show <name>`        | Show a capability's contents and target support.                             |
| Inspect | `caplet check`              | Validate and detect stale outputs without writing (CI-friendly).             |
| Inspect | `caplet doctor`             | Check git, `.agents/` access, targets, and lockfiles.                        |
| Setup   | `caplet completion <shell>` | Print bash, zsh, or fish completions.                                        |

The plan starts with a compatibility report listing, per target, each
component that is translated, changed in behavior, omitted or blocked, with a
recovery action. Results stay separate by scope: multi-scope reports label
non-native components with their scope, JSON `outcomes` records include `scope`,
and `show` derives each capability's support from that scope's results.
Useful `apply` flags: `-n`/`--dry-run` previews the plan; `--offline` never
fetches and uses the lockfile as-is (missing snapshots fail without removing
output); `--frozen` fails with exit 3 when the lockfile is stale.
`caplet check --frozen --strict` is the CI form.
`check` exits 0 with no errors, 1 for stale outputs or Claude plugins that
`caplet apply` still has to register or update, 2 for invalid input
(including lock errors), or 3 for a stale lock under `--frozen`. Edited stale
artifacts preserved for manual cleanup keep exit 0 but are not reported as clean.
For Claude plugins `check` reads the state of the Claude installation on this
machine; where the `claude` CLI is missing, such as in CI, it checks only files.

Every command accepts `--json` and writes one envelope with `caplet`, `command`,
`ok` and `diagnostics`. `init` adds `manifest` and `created`; `completion`
adds `shell` and `script` instead of printing raw shell code.

`add` validates the full plan before committing installer state. On failure it
restores the prior manifest, lock, snapshots and ownership sidecars, relinquishing
any files it adopted. Native writes and host operations are not a cross-root
transaction.
Run only one caplet mutation at a time per scope.

Caplet refuses to replace or delete unowned files or capability directories.
Identical content can be adopted; a conflict names the path to move or delete.
If a sidecar or lock record was lost, restoring it from backup also restores ownership.

Piping output to an early-closing reader (for example, `caplet check | head -1`)
quietly drops further writes to that stream on `EPIPE`, for text and `--json`
output on either stdout or stderr. The command continues through mutations,
rollback and cleanup, and exits with its real status; closing a reader does not
turn a failure into success. The other stream remains available. Other output
errors remain failures.

Emitted destinations contain visible `ACF-MANAGED.md` notices: one aggregate
inventory at each install root and one local marker inside each fully-owned
loose skill directory. Generated Claude plugins carry none, so their content
and version stay stable. Generated outputs and fetched snapshots in
`capabilities/` are replaced on update/apply; edit the declared capability
source instead, then run `caplet update` for source changes or `caplet apply`
for output reconciliation. The machine-readable
`.acf-managed.json` sidecar remains the authority used for drift detection
and safe cleanup.

`add`, `update`, and `apply` (including `--dry-run`) list every added,
changed, or removed executable: MCP stdio commands, hooks, LSP servers, monitors, files
with the executable bit, and Claude `bin/` entries (`executables` in
`--json`). Running `add` or `update` is your approval; caplet never prompts,
so read that list when a source changes.

## What each host receives

Every field has a recorded meaning per host. Display fields a host lacks are
dropped with a `lossy` diagnostic. A field that limits behavior (who may
invoke a skill, which paths it applies to) or that a server needs to run is
never dropped: caplet refuses the capability on that host. A refusal fails
closed: caplet removes what it installed there earlier for the refused
component (one MCP server entry, one skill, one instruction block), or for the
whole capability when the refusal concerns the capability itself, its Claude
plugin, or output an older caplet recorded without its component, and reports
each removal as `acf.support.removed` with the recovery. File deletions ask for
confirmation like any other; content you edited stays, with `acf.apply.drift`.
A `--target` run that removes a shared `.agents/skills` copy names the other
hosts that lose it until you apply for all targets.
The rest of the capability stays as installed on that host, the rest of the
plan still applies, and the command exits 2. To recover, exclude the
refused component (`exclude: { skills: [<name>] }`) or skip the host
(`except: [<target>]`) on the `capabilities.yml` entry. With the default
targets, a capability that ships agents or commands is refused on hosts that do
not read them, so `add` exits 2 until it names its hosts with `only:` or
`except:`. Because the rest of a blocked capability keeps its previous
`.agents/skills` copies, Pi can list a skill twice until the refusal is
resolved.

The shared `.agents/skills` root is written only when a selected host reads
it (Codex, Cursor, OpenCode, Pi). Claude never reads it.

### Claude: plugin or loose files

Claude defaults to generated plugins for the content they can carry.
Caplet writes it under `<claude-root>/.acf/marketplace/` (`~/.claude/` for
user scope, `./.claude/` for project scope) and registers it through the
`claude` CLI. Skills are then invoked as `/<capability>:<skill>`; the apply
that moves a capability's loose skills into its plugin prints each rename
(`/review` becomes `/review-kit:review`). Project scope registers at Claude's `local` scope, and
Claude adds `**/.claude/settings.local.json` to your global git ignore the
first time it writes there.

Only capabilities made of skills, MCP servers, Claude-native components, and
`native/claude/` files fit in a plugin. An ACF capability that also selects
agents, commands, hooks, or instructions for Claude stays loose as a whole
(`acf.claude.legacy-carrier`). Set `targets.claude.carrier: loose` in
`caplet.yml` to use loose files for everything; caplet then retires its
Claude plugins subject to the data-preservation rules below.

Deselecting a capability or `caplet remove` uninstalls its plugin and, like
`claude plugin uninstall`, deletes what Claude saved for it: its data
directory and the options and secrets you entered. A capability that stays
selected but no longer needs a plugin (it switched to loose files, or
nothing of it is left for Claude) keeps that data, even if its ownership
sidecar records were lost. When Claude would still
delete saved options, caplet keeps the plugin installed and warns
(`acf.claude.uninstall-held`); Claude keeps loading the plugin, so a
capability now in loose files loads twice, until you run
`claude plugin uninstall <id> --scope <scope> --keep-data`. A capability
whose only Claude content is a component left out as invalid keeps its
installed plugin unchanged (`acf.claude.plugin-kept`), as does a refused
one: neither is installed or updated, even if Claude has no copy or a different
version. This also holds when its generated plugin manifest is missing or damaged
(`acf.claude.manifest-unreadable`).

`caplet status` reports each plugin's host state (`registered`, `disabled by
user`, `not installed`, `registration required`, `blocked by host policy`,
or `unknown`) and whether its files are `current`, `drifted`, or `missing`.
Without the `claude` CLI, caplet writes the plugin, reports `registration
required` with the exact commands to run, and exits 0. Any other failed
`claude` command is the error `acf.claude.command-failed`, and apply exits
2. A plugin you disable
in Claude stays disabled across updates. A host policy block is reported,
not worked around with loose files.

Upgrading moves existing loose Claude skills and MCP servers into the
plugin. Caplet removes the old loose files only after Claude lists the
plugin, enabled or disabled, and leaves any you edited in place with an
`acf.migration.drifted` warning naming the duplicate.

### Known limits

- MCP servers that need a Claude-only feature (`headersHelper`, OAuth, or a
  host environment reference such as `${API_KEY}`) can only be written as
  Claude config, under `targets.claude.native.mcpServers` in `acf.yml`.
- Every hook in a Claude plugin counts as restricting on other hosts until
  hook events are classified, so a Claude plugin with hooks is refused on
  Codex, Cursor, OpenCode, and Pi. Exclude the hooks or the host to install
  the rest.
- [ACF hooks are refused on every target in 0.2](#hooks-in-one-paragraph).
- Agents, commands, and instructions are refused where no host reads what
  caplet would write: Codex and Pi refuse all three, Cursor refuses all but
  `file_context` instructions, OpenCode refuses instructions, and Claude
  refuses triggered instructions ([facet families](#facet-families)).

## Project status

ACF and `caplet` are a draft specification plus a working reference
implementation (`caplet` 0.2, published to npm as `@caplet/*`).
It supports bare skill imports, Claude plugin and Agent Plugins sources,
Claude plugin output, source capability selection, and
managed-artifact notices. Planned work lives in [backlog.md](./backlog.md);
completed change records live in [openspec/changes/archive/](./openspec/changes/archive/).
Run `bun run ci` for current health.

## Packages

The reference implementation ships as one app plus five libraries, published
to npm in lockstep versions:

| Directory | npm package | Role |
| --- | --- | --- |
| `apps/caplet` | `@caplet/cli` | CLI binary `caplet`. |
| `packages/core` | `@caplet/core` | Pure SPEC logic: types, schemas, reader, validator, applicability, hash, diagnostics, emission helpers (applicability, outcomes, executables). No network, no git, no logger, browser-safe modulo a filesystem port. |
| `packages/adapters` | `@caplet/adapters` | Per-target emit functions (claude, codex, cursor, opencode, pi). Shared file utilities live under `src/common/`. |
| `packages/installer` | `@caplet/installer` | Git + network fetch of remote capability sources. Resolves `capabilities.yml`. Writes the lockfile. |
| `packages/sdk` | `@caplet/sdk` | Re-exports core + adapters + installer plus convenience helpers for direct ACF consumers. |
| `packages/runtime-taxonomy` | `@caplet/runtime-taxonomy` | Provisional operations, canonical hook types, and trigger names; broader taxonomy deferred. |

`packages/golden` (`@caplet/golden`) is private and never published: it is the
golden-tree test harness. A case lives at `tests/golden/<case>/` with `input/`
and `expected/` trees, compared by path, bytes and executable bit; run the
tests with `UPDATE_GOLDEN=1` to rewrite `expected/`.

CI linters and browser validators import `@caplet/core` only. Caplet and
direct consumers import `@caplet/sdk` for the ergonomic API.

## SDK in 20 lines

Direct ACF consumers (e.g. a future Pi extension) skip emit entirely and
read the canonical capability tree at runtime via `@caplet/sdk`:

```ts
import { getSkills, getInstructions, getMcpServers } from '@caplet/sdk';

const skills = await getSkills({
  target: 'pi',          // required
  scope: 'all',          // 'all' | 'user' | 'project' (default 'all')
  cwd: process.cwd(),    // for project-scope discovery
  fetch: 'auto',         // 'auto' | 'never' | 'force'
});

// Each entry: { family, name, capability:{name,scope,root},
//               frontmatter, body, assets, ... }
```

Helpers are stateless; every call re-reads disk. Capture diagnostics
either with `{facets, diagnostics} = await getSkills({includeDiagnostics:
true})` or a global `onDiagnostic((d)=>{ ... })`. `error` diagnostics
still throw `AcfError`.

## Instructions in one paragraph

An instruction is either always-on (`activation: always`, system-surface
context fixed at session start) or triggered (`activation.when.<triggerName>`,
zero-token until fired). v1 triggers are `assistant_output`,
`operation_input`, `operation_result`, and `file_context`. Regex matchers go
in `conditions: [...]`; path matchers go in `paths: [...]`. Optional `scope`
narrows to registry-defined operations and globs. `interrupt: never | always`
controls whether activation aborts the current generation/operation;
`repeat: once | always` controls firing frequency, with optional `debounce`
in turns when `repeat: always`. Triggered injection drops the Markdown body
verbatim; `description` stays metadata.

## Hooks in one paragraph

> **Refused in caplet 0.2.** No target has a working native writer for
> ACF hooks yet, including ACF entries under `targets.<target>.hooks`.
> Caplet writes no hook files and reports `acf.support.refused` with a
> blocked outcome, consequence, and recovery; `caplet show` reports `no`
> support for the capability on that target. Apply keeps the rest of that
> capability's existing output there as installed and exits non-zero. Exclude the hook or
> target to install the rest. Restricting effects are never downgraded to
> `observe`. Foreign Claude-plugin hooks remain unchanged inside Claude
> plugins. Native writer work remains in `claude-loose-hooks-repair` and
> the Codex hooks backlog item.

Hooks live in a single `hooks/hooks.yml` keyed by canonical type:
`session_start`, `user_prompt_submit`, `pre_tool`, `permission_request`,
`post_tool`, `stop`, `pre_compact`. Each entry has `name`, optional
`description`, optional `only`/`except`, an event filter `match`
(`operation`, `paths`, `conditions`) required for tool and permission types,
a handler `run` that uses Claude-style exec/shell duality (`command` plus
`args` xor `shell: bash | powershell`), and an `effect` declaring intent
(`observe`, `block`, `add_context`, `continue`, `block_result`, `decide`).
Target-native event names live only under `targets.<target>.hooks`. The
default wire protocol is stdin JSON event in, stdout JSON decision out, exit
0 continue / exit 2 block / other non-zero non-blocking error; adapters MAY
override.

## MCP in one paragraph

MCP servers are declared in `mcp/mcp.yml` under `servers: [...]`. Each server
has `name`, `transport: stdio | http | sse`, the transport-specific fields
(`command`/`args`/`env`/`cwd` for stdio; `url`/`headers` for http/sse), and
optional `only`/`except`/`targets`. Every server may also set `enabled`,
`tools.enabled`/`tools.disabled`/`tools.promoted` (exact tool names),
`timeouts.startupMs`/`timeouts.toolMs`; each target writes what its host
can express, omits a disabled server where the host has no disable switch,
drops timeouts and promotion it cannot carry, and refuses a server whose tool
filter it cannot carry (SPEC.md §13a.4.3). A `url` must be `https`, or `http` on
localhost, and must not carry credentials; put tokens in `headers`.
`${ACF_CAPABILITY_DIR}` is the capability root and `${ACF_DATA_DIR}` a
writable directory per capability that survives updates. Caplet writes
servers into each host's own config: the plugin's `.mcp.json` for Claude
(the project `.mcp.json` with `carrier: loose`, which omits user-scope
servers), `.codex/config.toml`, `.cursor/mcp.json`, `opencode.json`, and
`.pi/mcp.json` (user-scope paths in SPEC.md §22.5). Cross-capability server
names follow the facet-collision rules above. A conflicting server in shared
native configuration is withheld with `acf.mcp.config-conflict`; user-defined
entries are never overwritten, and tables Codex or you add inside caplet's
`config.toml` block are kept. A JSON config caplet cannot edit safely
(comments, trailing commas, a repeated or non-object key), a `config.toml`
line that is not TOML or a `CLAUDE.md` with an unpaired `acf:` marker is left as it is with `acf.apply.uneditable`,
which names the place to fix; other files still apply and the command exits 2.
ACF declares servers; MCP itself owns runtime
protocol semantics.

## Runtime taxonomy boundary

Portable runtime-facing fields (instruction trigger scopes, hook event
operations, future agent permission/access fields) reference
**registry-defined identifiers**, not target-native tool names. `SPEC.md`
§24 pins a provisional operation set for `acf: 1` (`shell`, `file_read`,
`file_write`, `file_edit`, `web_fetch`, `web_search`, `code_search`,
`doc_search`, `agent_delegate`, `task_management`, `mcp`, `context`, `any`).
The full versioned runtime taxonomy is intentionally separable from ACF and
may later become a sibling specification.

## Out of scope

- canonical facet `title` / `displayName`;
- canonical agent `tools`, `access`, or `permissions`;
- canonical command `model`, `subtask`, `argumentHint`;
- top-level `tools/` facet family;
- a generic hook runner binary (default wire protocol only);
- watch-mode for `path:` sources.

## Development and releases

Development runs from source under Bun: `bun install`, then `bun run ci`
(lint, types, tests, build) and `bun run caplet <args>`. `bun run
caplet:link` builds the CLI and links `caplet` globally. Every package
builds Node-compatible ESM and `.d.ts` into `dist/`, which is all a tarball
ships besides `package.json`, `README.md`, and `LICENSE`.

`bun run smoke:packages` builds, packs and smoke-installs the six tarballs under
Node; CI uses Node 20. Shared version bumps on `main` release automatically;
0.x versions are stable. The initial `0.1.0` publication and trusted-publisher
setup were verified complete on 2026-10-24. See [npm releases](docs/release/npm.md)
for the release process and first-publication setup required for new packages.

## License

[Apache-2.0](./LICENSE)

## See also

- [CONTEXT.md](./CONTEXT.md) — domain language, axioms, naming aliases,
  glossary.
- [SPEC.md](./SPEC.md) — full normative specification.
- [IMPLEMENTATION.md](./IMPLEMENTATION.md) — TypeScript reference
  implementation notes: registry, schemas, resolver, caplet config, emission
  pipeline, diagnostics.
