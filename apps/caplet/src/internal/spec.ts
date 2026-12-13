import { targetIds } from "@caplet/core";
import { type ArgsDef, parseArgs } from "citty";
import { readJson } from "./json.js";

export type FlagSpec = {
  name: string;
  short?: string;
  arg?: string;
  type: "boolean" | "string";
  default?: boolean | string;
  description: string;
  negativeDescription?: string;
};

export type PositionalSpec = {
  name: string;
  description: string;
  required: boolean;
};

export type CommandGroup = "MANAGE" | "SYNC" | "INSPECT" | "SETUP";

export type CommandSpec = {
  name: string;
  group: CommandGroup;
  summary: string;
  usage: string;
  positionals?: PositionalSpec[];
  flags?: FlagSpec[];
  globals: boolean;
  target: boolean;
  examples?: string[];
};

export const GLOBAL_FLAGS: FlagSpec[] = [
  {
    name: "scope",
    short: "s",
    arg: "<project|user>",
    type: "string",
    description: "limit to one scope (default: both; mutations infer)",
  },
  {
    name: "cwd",
    short: "C",
    arg: "<dir>",
    type: "string",
    default: ".",
    description: "run as if caplet were started in <dir>",
  },
  { name: "quiet", short: "q", type: "boolean", default: false, description: "errors only" },
  {
    name: "verbose",
    short: "v",
    type: "boolean",
    default: false,
    description: "expand file lists and show info diagnostics",
  },
  {
    name: "yes",
    short: "y",
    type: "boolean",
    default: false,
    description: "skip confirmation prompts",
  },
  {
    name: "json",
    type: "boolean",
    default: false,
    description: "machine-readable output on stdout",
  },
  {
    name: "strict",
    type: "boolean",
    default: false,
    description: "treat lossy adapter warnings as failures",
  },
];

export const TARGET_FLAG: FlagSpec = {
  name: "target",
  short: "t",
  arg: "<id>",
  type: "string",
  description: `limit targets: ${targetIds.join(", ")} (repeatable or comma-separated)`,
};

export const SCOPE_VALUES = ["user", "project"] as const;

export const COMMAND_SPECS: CommandSpec[] = [
  {
    name: "init",
    group: "MANAGE",
    summary: "create .agents/capabilities.yml for this project",
    usage: "caplet init",
    globals: true,
    target: false,
    examples: ["caplet init"],
  },
  {
    name: "add",
    group: "MANAGE",
    summary: "add capabilities from a source and apply them",
    usage: "caplet add <source> [flags]",
    positionals: [
      {
        name: "source",
        description: "github:owner/repo, git:<url>, or a local path",
        required: true,
      },
    ],
    flags: [
      {
        name: "pin",
        arg: "<ref>",
        type: "string",
        description: "pin a git ref (branch, tag, or commit)",
      },
      {
        name: "path",
        arg: "<subdir>",
        type: "string",
        description: "capability directory inside the source",
      },
      {
        name: "as",
        arg: "<name>",
        type: "string",
        description: "install under a different capability name",
      },
      {
        name: "apply",
        type: "boolean",
        default: true,
        description: "apply after updating the manifest",
        negativeDescription: "edit the manifest only; skip resolve and apply",
      },
    ],
    globals: true,
    target: true,
    examples: [
      "caplet add github:vercel-labs/skills@find-skills --pin main",
      "caplet add github:acme/design-caps --pin main",
      "caplet add ../local-caps --scope user",
      "caplet add github:acme/caps --pin v2.1.0 --no-apply",
    ],
  },
  {
    name: "remove",
    group: "MANAGE",
    summary: "remove a capability and its managed output",
    usage: "caplet remove <name>... [flags]",
    positionals: [{ name: "name", description: "capability name", required: true }],
    globals: true,
    target: true,
    examples: ["caplet remove design-caps"],
  },
  {
    name: "update",
    group: "MANAGE",
    summary: "re-resolve sources to their latest refs and apply",
    usage: "caplet update [name] [flags]",
    positionals: [{ name: "name", description: "optional capability name", required: false }],
    flags: [
      {
        name: "apply",
        type: "boolean",
        default: true,
        description: "apply after updating the manifest",
        negativeDescription: "refresh the lockfile only",
      },
    ],
    globals: true,
    target: true,
    examples: ["caplet update", "caplet update design-caps --no-apply"],
  },
  {
    name: "apply",
    group: "SYNC",
    summary: "reconcile emitted files with your capability manifests",
    usage: "caplet apply [flags]",
    flags: [
      {
        name: "dry-run",
        short: "n",
        type: "boolean",
        default: false,
        description: "show the change plan without writing anything",
      },
      {
        name: "offline",
        type: "boolean",
        default: false,
        description: "never fetch; use the lockfile as-is",
      },
      {
        name: "frozen",
        type: "boolean",
        default: false,
        description: "fail (exit 3) if the lockfile is stale",
      },
    ],
    globals: true,
    target: true,
    examples: ["caplet apply", "caplet apply -n", "caplet apply -s user -t claude"],
  },
  {
    name: "status",
    group: "INSPECT",
    summary: "summarize scopes, capabilities, and pending changes",
    usage: "caplet status",
    globals: true,
    target: false,
    examples: ["caplet", "caplet status"],
  },
  {
    name: "list",
    group: "INSPECT",
    summary: "list installed capabilities (alias: ls)",
    usage: "caplet list",
    globals: true,
    target: false,
    examples: ["caplet list", "caplet list -s user"],
  },
  {
    name: "show",
    group: "INSPECT",
    summary: "show a capability's contents and target support",
    usage: "caplet show <name>",
    positionals: [{ name: "name", description: "capability name", required: true }],
    globals: true,
    target: false,
    examples: ["caplet show design-caps"],
  },
  {
    name: "check",
    group: "INSPECT",
    summary: "validate manifests and detect stale outputs (CI-friendly)",
    usage: "caplet check [flags]",
    flags: [
      {
        name: "frozen",
        type: "boolean",
        default: false,
        description: "also fail (exit 3) if the lockfile is stale",
      },
    ],
    globals: true,
    target: true,
    examples: ["caplet check --frozen --strict"],
  },
  {
    name: "doctor",
    group: "INSPECT",
    summary: "check caplet environment and setup",
    usage: "caplet doctor",
    globals: true,
    target: false,
    examples: ["caplet doctor"],
  },
  {
    name: "completion",
    group: "SETUP",
    summary: "print shell completions (bash, zsh, fish)",
    usage: "caplet completion <shell>",
    positionals: [{ name: "shell", description: "bash, zsh, or fish", required: true }],
    globals: false,
    target: false,
    examples: ["caplet completion zsh > ~/.zsh/completions/_caplet"],
  },
];

/** Looks up a canonical command; aliases are rewritten before this lookup. */
export function commandSpec(name: string): CommandSpec | undefined {
  return COMMAND_SPECS.find((spec) => spec.name === name);
}

/** Canonical command names in help order, excluding aliases. */
export function commandNames(): string[] {
  return COMMAND_SPECS.map((spec) => spec.name);
}

/** Builds citty arguments from the same command definition used by help and completions. */
export function specToCittyArgs(name: string): Record<string, unknown> {
  const spec = commandSpec(name);
  if (spec === undefined) throw new Error(`no command spec: ${name}`);
  const args: Record<string, unknown> = {};
  for (const positional of spec.positionals ?? []) {
    args[positional.name] = {
      type: "positional",
      required: positional.required,
      description: positional.description,
    };
  }
  return { ...args, ...cittyFlags(spec) };
}

/** citty definitions of every flag `spec` accepts, global and target flags included. */
function cittyFlags(spec: CommandSpec): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const flags = [
    ...(spec.globals ? GLOBAL_FLAGS : []),
    ...(spec.target ? [TARGET_FLAG] : []),
    ...(spec.flags ?? []),
  ];
  for (const flag of flags) {
    const def: Record<string, unknown> = { type: flag.type, description: flag.description };
    if (flag.short !== undefined) def.alias = flag.short;
    if (flag.default !== undefined) def.default = flag.default;
    if (flag.negativeDescription !== undefined) def.negativeDescription = flag.negativeDescription;
    args[flag.name] = def;
  }
  return args;
}

/**
 * Whether `argv`, the tokens after the command name, selects JSON output the way `command`
 * reads `--json` (`readJson` over citty's parse, so `--json=true`, `--no-json` and the last
 * of repeated forms count as they do there). Positionals are left out of the parse, so a
 * command line missing a required one still answers; an unknown or absent command reads
 * `--json` alone.
 */
export function wantsJson(command: string | undefined, argv: string[]): boolean {
  const spec = command === undefined ? undefined : commandSpec(command);
  const flags = spec === undefined ? { json: { type: "boolean" } } : cittyFlags(spec);
  return readJson(parseArgs(argv, flags as ArgsDef));
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost,
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

function closest(input: string, candidates: string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const distance = editDistance(input, candidate);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return bestDistance <= 2 ? best : undefined;
}

/** Spellings of the flags that take a value and may come before the command name. */
const LEADING_VALUE_FLAGS = new Set(
  [...GLOBAL_FLAGS, TARGET_FLAG]
    .filter((flag) => flag.type === "string")
    .flatMap((flag) => [`--${flag.name}`, ...(flag.short === undefined ? [] : [`-${flag.short}`])]),
);

/**
 * `argv` with its command name first, as citty expects: the name is the first token that is
 * neither a flag nor the value of a flag before it (`.` in `-C . init`). Without one, `argv`.
 */
export function commandFirst(argv: readonly string[]): string[] {
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? "";
    if (token === "--") break;
    if (!token.startsWith("-")) {
      return [token, ...argv.slice(0, index), ...argv.slice(index + 1)];
    }
    if (LEADING_VALUE_FLAGS.has(token)) index += 1;
  }
  return [...argv];
}

/**
 * The first flag in `argv` that takes a value but was given none (`--target`, `--target=` or
 * `-t` followed by nothing or by another flag), which citty would read as an empty string and
 * commands as absent.
 */
export function missingValueError(command: string | undefined, argv: string[]): string | undefined {
  const spec = command === undefined ? undefined : commandSpec(command);
  const flags = [
    ...GLOBAL_FLAGS,
    ...(spec?.target === true ? [TARGET_FLAG] : []),
    ...(spec?.flags ?? []),
  ].filter((flag) => flag.type === "string");
  for (const [index, token] of argv.entries()) {
    if (token === "--") break;
    const [name, value] = token.includes("=")
      ? [token.slice(0, token.indexOf("=")), token.slice(token.indexOf("=") + 1)]
      : [token, argv[index + 1]];
    const flag = flags.find(
      (item) =>
        name === `--${item.name}` || (item.short !== undefined && name === `-${item.short}`),
    );
    if (flag === undefined) continue;
    if (value === undefined || value === "" || (!token.includes("=") && value.startsWith("-"))) {
      return `--${flag.name} needs a value`;
    }
  }
  return undefined;
}

/** Validate flag tokens against a command's spec. Returns an error message for the first unknown flag. */
export function unknownFlagError(command: string | undefined, argv: string[]): string | undefined {
  const spec = command === undefined ? undefined : commandSpec(command);
  const flags = [
    ...GLOBAL_FLAGS,
    ...(spec?.target === true ? [TARGET_FLAG] : []),
    ...(spec?.flags ?? []),
  ];
  const { known, booleanShorts } = flagTokens(flags);
  for (const token of argv) {
    if (token === "--") break;
    if (!token.startsWith("-") || token === "-") continue;
    const name = token.includes("=") ? token.slice(0, token.indexOf("=")) : token;
    if (known.has(name)) continue;
    if (isBooleanBundle(name, booleanShorts)) continue;
    return unknownFlagMessage(name, known);
  }
  return undefined;
}

/** Accepted spellings and boolean aliases for validating unknown tokens before citty parses them. */
function flagTokens(flags: readonly FlagSpec[]): {
  known: Set<string>;
  booleanShorts: Set<string>;
} {
  const known = new Set<string>(["--help", "--version"]);
  const booleanShorts = new Set<string>(["h", "V"]);
  for (const flag of flags) {
    known.add(`--${flag.name}`);
    if (flag.type === "boolean") known.add(`--no-${flag.name}`);
    if (flag.short !== undefined) {
      known.add(`-${flag.short}`);
      if (flag.type === "boolean") booleanShorts.add(flag.short);
    }
  }
  known.add("-h");
  known.add("-V");
  return { known, booleanShorts };
}

/** Bundled shorts accept only known boolean flags, never flags that consume a value. */
function isBooleanBundle(name: string, booleanShorts: ReadonlySet<string>): boolean {
  return (
    !name.startsWith("--") &&
    name.length > 2 &&
    name
      .slice(1)
      .split("")
      .every((letter) => booleanShorts.has(letter))
  );
}

function unknownFlagMessage(name: string, known: ReadonlySet<string>): string {
  const replacements: Readonly<Record<string, string>> = {
    "--ref": "--pin",
    "--rename": "--as",
    "--fail-on-lossy": "--strict",
  };
  const replacement = replacements[name];
  if (replacement !== undefined) return `unknown flag: ${name} — use ${replacement} instead`;
  const suggestion = closest(name, [...known]);
  const hint = suggestion === undefined ? "" : ` — did you mean ${suggestion}?`;
  return `unknown flag: ${name}${hint}`;
}
