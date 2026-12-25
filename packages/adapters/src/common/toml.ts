/**
 * Minimal TOML rendering for the tables caplet writes into host config files (Codex
 * `config.toml`). Values are strings, finite numbers, booleans, arrays and string-keyed
 * records; records nest as inline tables. TOML has no null, so null and undefined values are
 * omitted from tables and arrays. Reading (`tomlItems`) finds the headers and entries of a document
 * without evaluating it, and refuses text that is not TOML instead of skipping it.
 */
import { lineAndColumn } from "./position.js";

/** Renders `[<path>]` followed by one `key = value` line per entry, in insertion order. */
export function renderTomlTable(
  tablePath: readonly string[],
  entries: Record<string, unknown>,
): string {
  const lines = [`[${tablePath.map(tomlKey).join(".")}]`];
  for (const [key, value] of presentEntries(entries))
    lines.push(`${tomlKey(key)} = ${tomlValue(value)}`);
  return `${lines.join("\n")}\n`;
}

function tomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key);
}

function tomlString(value: string): string {
  // JSON string escapes are valid TOML basic-string escapes; TOML also forbids a raw DEL.
  return JSON.stringify(value).replaceAll("\u007f", "\\u007F");
}

function tomlValue(value: unknown): string {
  if (typeof value === "string") return tomlString(value);
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "nan";
    if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";
    return String(value);
  }
  if (Array.isArray(value)) {
    const items = value.filter((item) => item !== null && item !== undefined).map(tomlValue);
    return `[${items.join(", ")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const pairs = presentEntries(value as Record<string, unknown>).map(
      ([key, item]) => `${tomlKey(key)} = ${tomlValue(item)}`,
    );
    return pairs.length === 0 ? "{}" : `{ ${pairs.join(", ")} }`;
  }
  throw new TypeError(`TOML cannot represent a ${typeof value} value`);
}

function presentEntries(record: Record<string, unknown>): [string, unknown][] {
  return Object.entries(record).filter(([, value]) => value !== null && value !== undefined);
}

/**
 * Whether TOML `text` already defines the table `tablePath`: a `[tablePath]` header or one below
 * it, a dotted key that lands inside it, or a value at `tablePath` or one of its ancestors (an
 * inline table such as `mcp_servers = { ... }` cannot be extended by a later header). Appending
 * a `[tablePath]` table to such a document would make it invalid TOML. Throws like
 * {@link tomlItems}.
 */
export function tomlDefinesTable(text: string, tablePath: readonly string[]): boolean {
  let current: readonly string[] = [];
  for (const item of tomlItems(text)) {
    if (item.kind === "comment") continue;
    if (item.kind === "table") {
      current = item.path;
      if (startsWithPath(item.path, tablePath)) return true;
      if (item.array && startsWithPath(tablePath, item.path)) return true;
      continue;
    }
    const full = [...current, ...item.path];
    if (startsWithPath(full, tablePath) || startsWithPath(tablePath, full)) return true;
  }
  return false;
}

/**
 * One comment line, table header or `key = value` entry of a TOML document, from the start of its
 * first line through the line break of its last. `path` is the header's or entry's decoded key.
 */
export type TomlItem = { start: number; end: number } & (
  | { kind: "comment" }
  | { kind: "entry"; path: readonly string[] }
  /** `array` marks an `[[array.of.tables]]` header. */
  | { kind: "table"; path: readonly string[]; array: boolean }
);

/** Text that is not TOML 1.1, the version Codex reads; `offset` is where reading it stopped. */
class TomlSyntaxError extends Error {
  constructor(text: string, offset: number) {
    super(
      `it is not valid TOML at ${lineAndColumn(text, offset)} (an unknown escape, an unfinished value or other text caplet cannot read)`,
    );
  }
}

/** Why caplet cannot edit TOML `text`, or null when it can read every line of it. */
export function tomlEditProblem(text: string): string | null {
  try {
    tomlItems(text);
    return null;
  } catch (error) {
    if (error instanceof TomlSyntaxError) return error.message;
    throw error;
  }
}

/** Control characters and lone carriage returns, or U+FFFD from bytes that were not UTF-8. */
const FORBIDDEN = /[^\t\n\r -~\u0080-\uffff]|\r(?!\n)|\ufffd/;

/**
 * The items of TOML `text` in order; only blank lines lie between them. Throws at the first line
 * that is not TOML, whose key or extent would be a guess ({@link tomlEditProblem}).
 */
export function tomlItems(text: string): TomlItem[] {
  const forbidden = text.search(FORBIDDEN);
  if (forbidden !== -1) throw new TomlSyntaxError(text, forbidden);
  const items: TomlItem[] = [];
  let start = text.startsWith("\ufeff") ? 1 : 0;
  while (start < text.length) {
    const first = skipSpaces(text, start);
    const item = readItem(text, first);
    const end = endOfLine(text, item?.end ?? first);
    if (item !== null) items.push({ ...item, start, end });
    else if (text[first] === "#") items.push({ kind: "comment", start, end });
    start = end;
  }
  return items;
}

/** The table header or entry at `start`, `end` excluding what follows it; null at neither. */
function readItem(
  text: string,
  start: number,
):
  | { kind: "table"; path: string[]; array: boolean; end: number }
  | { kind: "entry"; path: string[]; end: number }
  | null {
  const char = text[start];
  if (char === undefined || "#\r\n".includes(char)) return null;
  if (char === "[") {
    const array = text[start + 1] === "[";
    const key = readKey(text, start + (array ? 2 : 1));
    const end = expectToken(text, key.end, array ? "]]" : "]");
    return { kind: "table", path: key.path, array, end };
  }
  const { path, end } = readEntry(text, start);
  return { kind: "entry", path, end };
}

function readEntry(text: string, start: number): { path: string[]; end: number } {
  const key = readKey(text, start);
  const equals = expectToken(text, key.end, "=");
  return { path: key.path, end: readValue(text, skipSpaces(text, equals)) };
}

/** A bare, quoted or dotted key and the index after it and its spaces. */
function readKey(text: string, start: number): { path: string[]; end: number } {
  const path: string[] = [];
  let index = start;
  for (;;) {
    index = skipSpaces(text, index);
    const bare = matchAt(/[A-Za-z0-9_-]+/y, text, index);
    const string =
      bare === null ? readString(text, index) : { value: bare, end: index + bare.length };
    path.push(string.value);
    index = skipSpaces(text, string.end);
    if (text[index] !== ".") return { path, end: index };
    index += 1;
  }
}

const SCALAR = new RegExp(
  [
    String.raw`\d{4}-\d\d-\d\d(?:[Tt ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:[Zz]|[+-]\d\d:\d\d)?)?`,
    String.raw`\d\d:\d\d(?::\d\d(?:\.\d+)?)?`,
    "0x[0-9A-Fa-f]+(?:_[0-9A-Fa-f]+)*|0o[0-7]+(?:_[0-7]+)*|0b[01]+(?:_[01]+)*",
    String.raw`[+-]?(?:0|[1-9]\d*(?:_\d+)*)(?:\.\d+(?:_\d+)*)?(?:[eE][+-]?\d+(?:_\d+)*)?`,
    "[+-]?(?:inf|nan)|true|false",
  ]
    .map((form) => `(?:${form})(?![\\w.:+-])`)
    .join("|"),
  "y",
);

/** The index after the value at `start`. */
function readValue(text: string, start: number): number {
  const char = text[start];
  if (char === "[") return readMembers(text, start, "]", readValue);
  if (char === "{") return readMembers(text, start, "}", (_, at) => readEntry(text, at).end);
  if (char === '"' || char === "'") {
    const quotes = char.repeat(3);
    return text.startsWith(quotes, start)
      ? readMultilineString(text, start, quotes)
      : readString(text, start).end;
  }
  const scalar = matchAt(SCALAR, text, start);
  if (scalar === null) throw new TomlSyntaxError(text, start);
  return start + scalar.length;
}

/** The index after the array or inline table at `start`, whose members `read` reads. */
function readMembers(
  text: string,
  start: number,
  close: "]" | "}",
  read: (text: string, start: number) => number,
): number {
  let index = skipBlank(text, start + 1);
  while (text[index] !== close) {
    index = skipBlank(text, read(text, index));
    if (text[index] === ",") index = skipBlank(text, index + 1);
    else if (text[index] !== close) throw new TomlSyntaxError(text, index);
  }
  return index + 1;
}

/** The one-line basic or literal string at `start`. */
function readString(text: string, start: number): { value: string; end: number } {
  const source = matchAt(/"(?:\\[^\r\n]|[^"\\\r\n])*"|'[^'\r\n]*'/y, text, start);
  if (source === null) throw new TomlSyntaxError(text, start);
  const body = source.slice(1, -1);
  const value = source.startsWith("'") ? body : decodeEscapes(body);
  if (value === null) throw new TomlSyntaxError(text, start);
  return { value, end: start + source.length };
}

/** The index after the multi-line string at `start`. */
function readMultilineString(text: string, start: number, quotes: string): number {
  const basic = quotes.startsWith('"');
  let index = start + 3;
  while (!text.startsWith(quotes, index)) {
    if (index >= text.length) throw new TomlSyntaxError(text, start);
    index += basic && text[index] === "\\" ? 2 : 1;
  }
  const body = text.slice(start + 3, index).replace(/(\\\\)|\\[ \t]*\r?\n/g, "$1");
  if (basic && decodeEscapes(body) === null) throw new TomlSyntaxError(text, start);
  // The string may end with up to two quotes of its own before the closing three.
  for (let extra = 0; extra < 2 && text[index + 3] === quotes[0]; extra += 1) index += 1;
  return index + 3;
}

const ESCAPES: Readonly<Record<string, string>> = {
  b: "\b",
  t: "\t",
  n: "\n",
  f: "\f",
  r: "\r",
  e: "\u001b",
  '"': '"',
  "\\": "\\",
};

/** `body` with its TOML escapes decoded, or null when one is not a TOML escape. */
function decodeEscapes(body: string): string | null {
  let valid = true;
  const value = body.replace(
    /\\(?:x([0-9A-Fa-f]{2})|u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8})|([\s\S]?))/g,
    (_, x?: string, u?: string, U?: string, char?: string) => {
      const hex = x ?? u ?? U;
      if (hex === undefined) {
        const plain = ESCAPES[char ?? ""];
        if (plain === undefined) valid = false;
        return plain ?? "";
      }
      const code = Number.parseInt(hex, 16);
      const scalar = code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
      if (!scalar) valid = false;
      return scalar ? String.fromCodePoint(code) : "";
    },
  );
  return valid ? value : null;
}

/** The index after `token`, which must follow `index` and its spaces. */
function expectToken(text: string, index: number, token: string): number {
  const at = skipSpaces(text, index);
  if (!text.startsWith(token, at)) throw new TomlSyntaxError(text, at);
  return at + token.length;
}

/** The index after the line break; only spaces and a comment may stand between it and `index`. */
function endOfLine(text: string, index: number): number {
  const rest = matchAt(/[ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)/y, text, index);
  if (rest === null) throw new TomlSyntaxError(text, skipSpaces(text, index));
  return index + rest.length;
}

function skipSpaces(text: string, index: number): number {
  return index + (matchAt(/[ \t]*/y, text, index) ?? "").length;
}

/** The index after spaces, line breaks and comments. */
function skipBlank(text: string, index: number): number {
  return index + (matchAt(/(?:[ \t\r\n]|#[^\r\n]*)*/y, text, index) ?? "").length;
}

/** What the sticky `pattern` matches at `index`, or null. */
function matchAt(pattern: RegExp, text: string, index: number): string | null {
  pattern.lastIndex = index;
  return pattern.exec(text)?.[0] ?? null;
}

export function startsWithPath(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((segment, index) => path[index] === segment);
}
