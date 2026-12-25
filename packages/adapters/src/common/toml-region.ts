/**
 * The marked regions of Codex `config.toml`. Caplet owns only the table `[mcp_servers.<name>]`
 * between `# acf:begin mcp_servers.<name>` and its end marker, with that table's own sub-tables.
 * Codex attaches comments to the table after them, so its edits put other tables before the end
 * marker or delete the marker with a table; the region is therefore read from the TOML structure
 * and everything else in it is kept. The functions throw on text that is not TOML; callers check
 * `tomlEditProblem` first.
 */
import { startsWithPath, type TomlItem, tomlItems } from "./toml.js";

const PREFIX = "mcp_servers.";

/** Whether `name` names a region of Codex `config.toml` rather than of a Markdown file. */
export function isTomlRegionName(name: string): boolean {
  return name.startsWith(PREFIX);
}

/** The own content of region `name` in `text`, or null when it has no begin marker. */
export function extractTomlRegion(text: string, name: string): string | null {
  const region = locate(text, name);
  if (region === null) return null;
  return [...region.own, ...region.detached]
    .map((span) => text.slice(span.start, span.end).trimEnd())
    .join("\n\n");
}

/**
 * `text` with region `name` holding `body` between its markers; appended when absent. Content of
 * others found inside the region moves out next to it; a well-formed region that already holds
 * exactly `body` stays as it is.
 */
export function replaceTomlRegion(text: string, name: string, body: string): string {
  const markers = markerLines(name);
  const block = `${markers.begin}\n${body.trimEnd()}\n${markers.end}\n`;
  const region = locate(text, name);
  if (region === null) {
    const rest = dropMarkers(text, name);
    if (rest === "") return block;
    return `${rest}${rest.endsWith("\n") ? "\n" : "\n\n"}${block}`;
  }
  if (region.wellFormed && extractTomlRegion(text, name) === body.trimEnd()) return text;
  const { before, after } = surroundings(text, name, region);
  return `${before}${block}${after}`;
}

/**
 * `text` without region `name`: its own table, its markers and the blank line that separated it.
 * Content of others inside the region stays.
 */
export function removeTomlRegion(text: string, name: string): string {
  const region = locate(text, name);
  if (region === null) return dropMarkers(text, name);
  const { before, after } = surroundings(text, name, region);
  if (before === "") return after.replace(/^\r?\n/, "");
  return `${before.replace(/(\r?\n)\r?\n$/, "$1")}${after}`;
}

type Span = { start: number; end: number };

type Region = Span & {
  /** Runs of the server's table and sub-tables inside the region. */
  own: Span[];
  /** Sub-tables of the server outside the region, which cannot outlive its table. */
  detached: Span[];
  /** Whether the file holds exactly one begin and one end marker for the region, in order. */
  wellFormed: boolean;
};

/**
 * The region of the first begin marker followed by the server's table, else of the first begin
 * marker. It reaches to its end marker, or without one to the end of the server's table directly
 * after the begin marker. An end marker alone claims nothing: the table before it may be the
 * user's own.
 */
function locate(text: string, name: string): Region | null {
  const items = tomlItems(text);
  const { begin, end } = markerLines(name);
  const table = ["mcp_servers", name.slice(PREFIX.length)];
  const marks = items.flatMap((item, index) => {
    const line = markerText(text, item);
    return line === begin || line === end ? [{ index, begin: line === begin }] : [];
  });
  let first: Region | null = null;
  for (const [position, mark] of marks.entries()) {
    if (!mark.begin) continue;
    const next = marks[position + 1];
    const paired = next !== undefined && !next.begin;
    const inside = items.slice(mark.index + 1, paired ? next.index : items.length);
    const own = ownRuns(inside, table, !paired);
    const opening = items[mark.index] as TomlItem;
    const last = paired ? (items[next.index] as TomlItem) : (own.at(-1) ?? opening);
    const span = { start: opening.start, end: last.end };
    const outside = items.filter((item) => item.end <= span.start || item.start >= span.end);
    const region: Region = {
      ...span,
      own,
      detached: own.length === 0 ? [] : ownRuns(outside, table, false, true),
      wellFormed: paired && marks.length === 2,
    };
    if (own.length > 0) return region;
    first ??= region;
  }
  return first;
}

/**
 * The runs of `items` that belong to `table`: its first header and its sub-tables (only those with
 * `subTablesOnly`) with their entries and the comments between them. With `leadingOnly` just the
 * run whose header is the first table of `items`.
 */
function ownRuns(
  items: readonly TomlItem[],
  table: readonly string[],
  leadingOnly: boolean,
  subTablesOnly = false,
): Span[] {
  const runs: Span[] = [];
  let run: Span | undefined;
  let found = subTablesOnly;
  for (const item of items) {
    if (item.kind === "comment") continue;
    if (item.kind === "table") {
      const { path } = item;
      const exact = path.length === table.length && !found && !item.array;
      const own = startsWithPath(path, table) && (path.length > table.length || exact);
      if (exact && own) found = true;
      if (!own) {
        if (leadingOnly) break;
        run = undefined;
        continue;
      }
    } else if (run === undefined) {
      if (leadingOnly) break;
      continue;
    }
    if (run === undefined) {
      run = { start: item.start, end: item.end };
      runs.push(run);
    } else run.end = item.end;
  }
  return runs;
}

/**
 * The text around the region without its own content or any of its markers. What others put before
 * the server's table stays before it, so an entry there keeps belonging to the table above.
 */
function surroundings(
  text: string,
  name: string,
  region: Region,
): { before: string; after: string } {
  const [first, ...others] = region.own;
  const split = first ?? { start: region.end, end: region.end };
  let after = "";
  let cursor = split.end;
  for (const run of others) {
    after += text.slice(cursor, run.start);
    cursor = run.end;
  }
  after += text.slice(cursor, region.end);
  const inner = dropMarkers(after, name);
  const lead = dropMarkers(text.slice(region.start, split.start), name);
  return {
    before: dropMarkers(text.slice(0, region.start), name) + (lead.trim() === "" ? "" : lead),
    after: (inner.trim() === "" ? "" : inner) + dropMarkers(text.slice(region.end), name),
  };
}

/** `text` without the marker lines of region `name`. */
function dropMarkers(text: string, name: string): string {
  const { begin, end } = markerLines(name);
  let kept = "";
  let cursor = 0;
  for (const item of tomlItems(text)) {
    const line = markerText(text, item);
    if (line !== begin && line !== end) continue;
    kept += text.slice(cursor, item.start);
    cursor = item.end;
  }
  return kept + text.slice(cursor);
}

function markerText(text: string, item: TomlItem): string | undefined {
  if (item.kind !== "comment") return undefined;
  return text.slice(item.start, item.end).replace(/\r?\n$/, "");
}

function markerLines(name: string): { begin: string; end: string } {
  return { begin: `# acf:begin ${name}`, end: `# acf:end ${name}` };
}
