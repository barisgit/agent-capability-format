/**
 * Edits capabilities.yml as a YAML document, so an edit keeps the comments, blank lines, key order
 * and quoting of everything it does not change. Runs of blank lines and the space before a
 * trailing comment are the YAML library's to normalize.
 */
import type { CapabilityEntry, SourceSpec } from "@caplet/core";
import { sourceString } from "@caplet/installer";
import {
  type Document,
  isMap,
  isScalar,
  isSeq,
  type Node,
  parseDocument,
  type YAMLSeq,
} from "yaml";
import { validationError } from "./args.js";

const EMPTY_MANIFEST = "acf: 1\ncapabilities: []\n";

/** One capabilities.yml being edited; `text` is the file's content, `null` when there is none. */
export class ManifestDocument {
  readonly #document: Document;
  readonly #entries: YAMLSeq;
  readonly #layout: Layout;

  constructor(text: string | null) {
    const source = text ?? EMPTY_MANIFEST;
    this.#document = parseDocument(source, { prettyErrors: false });
    const entries = this.#document.get("capabilities");
    if (!isSeq(entries)) throw validationError("capabilities.yml has no capabilities list to edit");
    this.#entries = entries;
    this.#layout = layoutOf(source, entries);
    // The parser drops the blank line between an entry and the comments after it.
    const last = entries.items.at(-1) as Node | undefined;
    if (last !== undefined) keepBlankLine(source, last, entries);
    for (const item of entries.items as Node[]) keepBlankLine(source, item, item);
  }

  /** Appends an entry. */
  add(entry: CapabilityEntry): void {
    // `capabilities: []` opens into a block list, the style of every manifest caplet writes.
    if (this.#entries.items.length === 0) this.#entries.flow = false;
    this.#entries.add(this.#document.createNode(entryValue(entry)));
  }

  /**
   * Removes the entry at `index` with the comments attached to it. Comments a blank line separates
   * from it, such as a section heading, stay.
   */
  remove(index: number): void {
    const items = this.#entries.items as Node[];
    const [removed] = items.splice(index, 1);
    if (removed === undefined) return;
    // A final line break in `commentBefore` is a blank line before the entry, and a leading one in
    // `comment` a blank line after it (see `keepBlankLine`).
    const before = `${removed.commentBefore ?? ""}\n`;
    const attached = [...before.matchAll(/\n[ \t\r]*\n/g)].at(-1);
    const kept = attached === undefined ? [] : [before.slice(0, attached.index)];
    if (removed.comment?.startsWith("\n")) kept.push(removed.comment.replace(/^\n|\n$/g, ""));
    const next = items[index];
    if (next !== undefined) {
      if (kept.length > 0) {
        next.commentBefore = [...kept, next.commentBefore ?? ""]
          .join("\n\n")
          .replace(/\n\n$/, "\n");
        next.spaceBefore = true;
      }
      if (index === 0) next.spaceBefore = false;
      return;
    }
    if (kept.length === 0) return;
    const after = this.#entries.comment;
    const parts = [...kept, ...(after ? [after.replace(/^\n/, "")] : [])];
    this.#entries.comment = `\n${parts.join("\n\n")}`;
  }

  /** Narrows the entry at `index` to `entry`'s capability selectors and renames. */
  narrow(index: number, entry: CapabilityEntry): void {
    const node = this.#entries.items[index];
    if (!isMap(node)) {
      this.#entries.items[index] = this.#document.createNode(entryValue(entry));
      return;
    }
    const selectors = entry.capabilities ?? [];
    const listed = node.get("capabilities", true);
    const written: unknown[] = isSeq(listed) ? listed.items : [];
    const nodes = [
      ...written.filter((item) => isScalar(item) && selectors.includes(String(item.value))),
      ...selectors
        .filter((name) => !written.some((item) => isScalar(item) && item.value === name))
        .map((name) => this.#document.createNode(name)),
    ];
    if (isSeq(listed) && nodes.length > 1) listed.items = nodes;
    else node.set("capabilities", nodes.length === 1 ? nodes[0] : this.#document.createNode(nodes));
    if (typeof entry.rename === "string") return;
    const rename = node.get("rename", true);
    if (entry.rename === undefined) node.delete("rename");
    else if (isMap(rename)) {
      const names = entry.rename;
      rename.items = rename.items.filter(
        ({ key }) => (isScalar(key) ? String(key.value) : String(key)) in names,
      );
    } else node.set("rename", this.#document.createNode(entry.rename));
  }

  /** The manifest's value, for validation. */
  value(): unknown {
    return this.#document.toJS();
  }

  toString(): string {
    const { eol, ...options } = this.#layout;
    const text = this.#document.toString({ ...options, lineWidth: 0 });
    return eol === "\n" ? text : text.replace(/\r?\n/g, eol);
  }
}

/** Marks the blank line `source` has between `entry` and the comment `holder` keeps after it. */
function keepBlankLine(source: string, entry: Node, holder: Node): void {
  const end = entry.range?.[1];
  if (end === undefined || !holder.comment) return;
  const before = source.slice(0, source.indexOf("#", end));
  if (/\n[ \t\r]*\n[ \t]*$/.test(before)) holder.comment = `\n${holder.comment}`;
}

/** The formatting choices of a manifest that the YAML library takes as options, not from nodes. */
type Layout = {
  eol: "\n" | "\r\n";
  indent: number;
  indentSeq: boolean;
  flowCollectionPadding: boolean;
};

function layoutOf(text: string, entries: YAMLSeq): Layout {
  const start = entries.range?.[0] ?? 0;
  const column =
    entries.flow === true || entries.items.length === 0
      ? 2
      : start - (text.lastIndexOf("\n", start - 1) + 1);
  return {
    eol: text.includes("\r\n") ? "\r\n" : "\n",
    indent: column === 0 ? 2 : column,
    indentSeq: column > 0,
    flowCollectionPadding: /[[{] /.test(text),
  };
}

/** The entry as capabilities.yml spells it: source shorthand first, one selector as a scalar. */
function entryValue({ source, capabilities, ...entry }: CapabilityEntry): Record<string, unknown> {
  return {
    source: manifestSourceString(source),
    ...(capabilities === undefined
      ? {}
      : { capabilities: capabilities.length === 1 ? capabilities[0] : capabilities }),
    ...entry,
  };
}

// Path locations are written exactly as stored: relative ones stay relative to the manifest
// directory (SPEC 18.3). New CLI inputs are made absolute against the caller's cwd before they
// reach the manifest (see anchorPathSource).
function manifestSourceString(source: SourceSpec): string {
  if (source.kind === "path") return `path:${source.location}`;
  return sourceString(source);
}
