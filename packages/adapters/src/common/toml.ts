/**
 * Minimal TOML rendering for the tables caplet writes into host config files (Codex
 * `config.toml`). Values are strings, finite numbers, booleans, arrays and string-keyed
 * records; records nest as inline tables. TOML has no null, so null and undefined values are
 * omitted from tables and arrays.
 */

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
 * a `[tablePath]` table to such a document would make it invalid TOML. A malformed line is
 * ignored, so a definition counts only when one is spelled out.
 */
export function tomlDefinesTable(text: string, tablePath: readonly string[]): boolean {
  let current: readonly string[] = [];
  for (const item of tomlItems(text)) {
    if (item.path === undefined) continue;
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
 * first line through the line break of its last. `path` is the header's or entry's key as written,
 * undefined for a comment or a malformed line.
 */
export type TomlItem = {
  kind: "comment" | "table" | "entry";
  start: number;
  end: number;
  path?: readonly string[] | undefined;
  /** Set on an `[[array.of.tables]]` header. */
  array?: boolean;
};

/** The items of TOML `text` in order; only blank lines lie between them. */
export function tomlItems(text: string): TomlItem[] {
  const items: TomlItem[] = [];
  let start = 0;
  while (start < text.length) {
    const lineEnd = endOfLine(text, start);
    const line = text.slice(start, lineEnd);
    const trimmed = line.trim();
    let end = lineEnd;
    if (trimmed.startsWith("#")) items.push({ kind: "comment", start, end });
    else if (trimmed.startsWith("[")) {
      items.push({ kind: "table", start, end, ...parseHeader(trimmed) });
    } else if (trimmed !== "") {
      const equals = indexOutsideQuotes(line, "=");
      if (equals !== -1) end = endOfLine(text, endOfValue(text, start + equals + 1));
      const path = equals === -1 ? undefined : parseKeyPath(line.slice(0, equals));
      items.push({ kind: "entry", start, end, path });
    }
    start = end;
  }
  return items;
}

/** The index after the line break that ends the line holding `index`. */
function endOfLine(text: string, index: number): number {
  const lineBreak = text.indexOf("\n", index);
  return lineBreak === -1 ? text.length : lineBreak + 1;
}

/**
 * An index on the last line of the value starting at `from`, which spans lines inside brackets and
 * multi-line strings. An unterminated value ends on its first line, so it never swallows the rest
 * of the document.
 */
function endOfValue(text: string, from: number): number {
  let depth = 0;
  let index = from;
  while (index < text.length) {
    const char = text[index] as string;
    if (char === "\n" && depth === 0) return index;
    if (char === "#") {
      index = endOfLine(text, index) - 1;
      if (text[index] !== "\n") break;
      continue;
    }
    if (char === '"' || char === "'") {
      const close = endOfString(text, index, char);
      if (close === -1) return from;
      index = close;
      continue;
    }
    if (char === "[" || char === "{") depth += 1;
    if (char === "]" || char === "}") depth -= 1;
    index += 1;
  }
  return depth > 0 ? from : index;
}

/** The index after the string opening at `start`, or -1 when it does not end. */
function endOfString(text: string, start: number, quote: string): number {
  const multiline = text.startsWith(quote.repeat(3), start);
  const close = multiline ? quote.repeat(3) : quote;
  for (let index = start + close.length; index < text.length; index += 1) {
    if (quote === '"' && text[index] === "\\") index += 1;
    else if (!multiline && text[index] === "\n") return -1;
    else if (text.startsWith(close, index)) {
      let end = index + close.length;
      // A multi-line string may end with up to two quotes of its own before the closing three.
      for (let extra = 0; multiline && extra < 2 && text[end] === quote; extra += 1) end += 1;
      return end;
    }
  }
  return -1;
}

export function startsWithPath(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((segment, index) => path[index] === segment);
}

function parseHeader(line: string): { path: string[]; array: boolean } | undefined {
  const array = line.startsWith("[[");
  const open = array ? 2 : 1;
  const close = indexOutsideQuotes(line.slice(open), array ? "]]" : "]");
  if (close === -1) return undefined;
  const path = parseKeyPath(line.slice(open, open + close));
  return path === undefined ? undefined : { path, array };
}

/** Segments of a bare, quoted or dotted key, or undefined when `source` is not a key. */
function parseKeyPath(source: string): string[] | undefined {
  const segments: string[] = [];
  let rest = source.trim();
  while (rest.length > 0) {
    let segment: string | undefined;
    if (rest.startsWith('"') || rest.startsWith("'")) {
      const end = indexOutsideQuotes(rest, rest[0] as string, 1);
      if (end === -1) return undefined;
      segment = unquote(rest.slice(0, end + 1));
      rest = rest.slice(end + 1).trim();
    } else {
      const match = /^[A-Za-z0-9_-]+/.exec(rest);
      if (match === null) return undefined;
      segment = match[0];
      rest = rest.slice(segment.length).trim();
    }
    if (segment === undefined) return undefined;
    segments.push(segment);
    if (rest.length === 0) break;
    if (!rest.startsWith(".")) return undefined;
    rest = rest.slice(1).trim();
  }
  return segments.length === 0 ? undefined : segments;
}

function unquote(quoted: string): string | undefined {
  if (quoted.startsWith("'")) return quoted.slice(1, -1);
  try {
    return JSON.parse(quoted) as string;
  } catch {
    return undefined;
  }
}

/**
 * Index of `needle` in `text` at or after `from`, skipping basic and literal strings, or -1.
 * Starting inside a string (`from` past its opening quote) finds that string's closing quote.
 */
function indexOutsideQuotes(text: string, needle: string, from = 0): number {
  let quote: string | undefined = from > 0 ? text[from - 1] : undefined;
  for (let index = from; index < text.length; index += 1) {
    const char = text[index];
    if (quote !== undefined) {
      if (quote === '"' && char === "\\") index += 1;
      else if (char === quote) {
        if (needle === quote) return index;
        quote = undefined;
      }
      continue;
    }
    if (text.startsWith(needle, index)) return index;
    if (char === '"' || char === "'") quote = char;
    else if (char === "#") return -1;
  }
  return -1;
}
