/**
 * Shared host files caplet cannot edit safely. Every writer and reader of the regions caplet owns
 * in such a file asks {@link regionEditProblem} first and leaves the whole file alone when there
 * is a problem, instead of guessing what the user meant.
 */
import type { AcfOwnership, Diagnostic, TargetId } from "@caplet/core";
import { jsonEditProblem } from "./json-merge.js";
import { markerProblem } from "./markers.js";
import { tomlEditProblem } from "./toml.js";
import { isTomlRegionName } from "./toml-region.js";

/** The diagnostic code of a file caplet changes nothing in; the rest of the plan still applies. */
export const UNEDITABLE_FILE_CODE = "acf.apply.uneditable";

/** Why caplet cannot edit the regions `owns` in `text`, or null when it can or there is no file. */
export function regionEditProblem(
  text: string | null,
  owns: readonly AcfOwnership[],
): string | null {
  if (text === null) return null;
  const pointers = owns.flatMap((own) => (own.kind === "json-pointer" ? [own.pointer] : []));
  if (pointers.length > 0) return jsonEditProblem(text, pointers);
  const marker = owns.find((own) => own.kind === "marker");
  if (marker === undefined) return null;
  return isTomlRegionName(marker.name) ? tomlEditProblem(text) : markerProblem(text);
}

/**
 * `acf.apply.uneditable` (error): caplet writes nothing to `file` and keeps what it recorded. The
 * recovery names the target, which a plain apply skips when it is not a default one.
 */
export function uneditableFile(file: string, problem: string, targetId?: TargetId): Diagnostic {
  return {
    severity: "error",
    code: UNEDITABLE_FILE_CODE,
    message: `caplet changes nothing in ${file}: ${problem}. Fix the file, then run caplet apply${targetId === undefined ? "" : ` -t ${targetId}`}`,
    path: file,
    ...(targetId === undefined ? {} : { targetId }),
  };
}
