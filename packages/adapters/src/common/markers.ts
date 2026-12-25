/**
 * Named, caplet-owned text regions inside files shared with the user, between begin and end marker
 * comments. A marker is a whole line; the same text inside a longer line is not one. A region
 * named `mcp_servers.<server>` lives in Codex `config.toml` (`toml-region.ts`); any other name is
 * a region of a Markdown file between HTML comments, which is all caplet's from marker to marker.
 *
 * A Markdown begin marker pairs only with the next end marker of its name, with no other begin
 * marker of that name between them. The functions below throw when a marker of the region has no
 * partner, because its extent is then unknown; callers check {@link markerProblem} first.
 */
import {
  extractTomlRegion,
  isTomlRegionName,
  removeTomlRegion,
  replaceTomlRegion,
} from "./toml-region.js";

/**
 * Body of the region `name` in `text`, without its markers, or null when absent. In TOML only the
 * server's own tables.
 */
export function extractMarkedBlock(text: string, name: string): string | null {
  if (isTomlRegionName(name)) return extractTomlRegion(text, name);
  const found = locate(text, name);
  if (found === null) return null;
  const body = text.slice(found.bodyStart, found.bodyEnd);
  return body.replace(/^\n/, "").replace(/\n$/, "");
}

/** Replaces the region `name` in `text` with `body`, appending the region when absent. */
export function replaceMarkedBlock(text: string, name: string, body: string): string {
  if (isTomlRegionName(name)) return replaceTomlRegion(text, name, body);
  const found = locate(text, name);
  const block = `${markerLine("begin", name)}\n${body.trimEnd()}\n${markerLine("end", name)}`;
  if (found === null) return appendBlock(text, block);
  return `${text.slice(0, found.start)}${block}${text.slice(found.end)}`;
}

/**
 * Removes the region `name` with the line break after it and the blank line that separates it
 * from earlier text, as `appendBlock` wrote it; a leading region takes the blank line after it
 * instead. Returns `text` when the region is absent.
 */
export function removeMarkedBlock(text: string, name: string): string {
  if (isTomlRegionName(name)) return removeTomlRegion(text, name);
  const found = locate(text, name);
  if (found === null) return text;
  let { start, end } = found;
  end += lineBreakAt(text, end);
  const before = text.slice(0, start);
  if (before.endsWith("\r\n\r\n")) start -= 2;
  else if (before.endsWith("\n\n")) start -= 1;
  else if (start === 0) end += lineBreakAt(text, end);
  return `${text.slice(0, start)}${text.slice(end)}`;
}

/**
 * The first Markdown marker in `text` without its partner, of any region, with its line and the
 * marker line to restore; null when every marker is paired.
 */
export function markerProblem(text: string): string | null {
  const markers = markersIn(text);
  const unpaired = markers.find((marker) => partnerOf(marker, markers) === undefined);
  if (unpaired === undefined) return null;
  const line = text.slice(0, unpaired.start).split("\n").length;
  const { kind, name } = unpaired;
  const [missing, where] =
    kind === "begin" ? (["end", "after"] as const) : (["begin", "before"] as const);
  return `line ${line}, \`${markerLine(kind, name)}\`, has no matching ${missing} marker; restore the line \`${markerLine(missing, name)}\` ${where} the block`;
}

/**
 * The names of the regions with a marker line in `text`, each once, in the syntax of Codex
 * `config.toml` or of Markdown. It also reads text caplet cannot edit, so a named region may lack
 * a partner marker or its table.
 */
export function markedRegionNames(text: string, syntax: "toml" | "markdown"): string[] {
  const names =
    syntax === "markdown"
      ? markersIn(text).map((marker) => marker.name)
      : [...text.matchAll(/^# acf:(?:begin|end) (.+)(?=\r?$)/gm)].map(
          (match) => match[1] as string,
        );
  return [...new Set(names)].filter((name) => isTomlRegionName(name) === (syntax === "toml"));
}

function lineBreakAt(text: string, index: number): number {
  if (text.startsWith("\r\n", index)) return 2;
  return text.startsWith("\n", index) ? 1 : 0;
}

/** A Markdown marker line; `end` excludes its line break. */
type Marker = { kind: "begin" | "end"; name: string; start: number; end: number };

function markersIn(text: string): Marker[] {
  return [...text.matchAll(/^<!-- acf:(begin|end) (.+) -->(?=\r?$)/gm)].map((match) => ({
    kind: match[1] as Marker["kind"],
    name: match[2] as string,
    start: match.index,
    end: match.index + match[0].length,
  }));
}

/** The marker of the other kind that is `marker`'s direct neighbour among those of its name. */
function partnerOf(marker: Marker, markers: readonly Marker[]): Marker | undefined {
  const named = markers.filter((candidate) => candidate.name === marker.name);
  const neighbour = named[named.indexOf(marker) + (marker.kind === "begin" ? 1 : -1)];
  return neighbour?.kind === marker.kind ? undefined : neighbour;
}

/** The first region `name`; `start` and `end` span its markers. */
type Located = { start: number; bodyStart: number; bodyEnd: number; end: number };

function locate(text: string, name: string): Located | null {
  const markers = markersIn(text).filter((marker) => marker.name === name);
  if (markers.some((marker) => partnerOf(marker, markers) === undefined)) {
    throw new Error(`unpaired marker of region ${name}`);
  }
  const [begin, end] = markers;
  if (begin === undefined || end === undefined) return null;
  return { start: begin.start, bodyStart: begin.end, bodyEnd: end.start, end: end.end };
}

function markerLine(kind: Marker["kind"], name: string): string {
  return `<!-- acf:${kind} ${name} -->`;
}

function appendBlock(text: string, block: string): string {
  if (text.length === 0) return `${block}\n`;
  const separator = text.endsWith("\n") ? "\n" : "\n\n";
  return `${text}${separator}${block}\n`;
}
