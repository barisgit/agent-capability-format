/**
 * Claude retention planning: what becomes of the earlier Claude plugin of a capability the scope
 * still selects for Claude when its writer gives it no plugin.
 */
import type { AcfCapability, Diagnostic, EmitResult, Scope } from "@caplet/core";
import { describeRefusal, refusedOutput } from "./refused-output.js";
import type { HeldClaudePlugin, PluginlessClaudeCapability } from "./workflow.js";

/** What the plan collects about Claude plugins it keeps or retires for selected capabilities. */
export type ClaudeRetention = {
  /** Selected capabilities whose installed Claude plugin stays as it is. */
  heldClaude: HeldClaudePlugin[];
  /** Selected capabilities that get no Claude plugin; their earlier plugin keeps Claude's data. */
  pluginlessClaude: PluginlessClaudeCapability[];
  /**
   * `<install root>\0<capability>` pairs whose sidecar entries a held capability keeps.
   */
  keptOutput: Set<string>;
};

/**
 * Records in `retention` what becomes of the earlier Claude plugin of `capability`, which `scope`
 * still selects for Claude, when the writer's `result` gives it none. It stays as it is when the
 * capability's reader left out an invalid component (design D27.4) and nothing else of it reaches
 * Claude, because an invalid value is no deselection; otherwise it is retired keeping what Claude
 * saved for it. A capability that gets a plugin records nothing.
 */
export function planClaudeRetention(
  retention: ClaudeRetention,
  scope: Scope,
  installRoot: string,
  capability: AcfCapability,
  result: EmitResult,
): void {
  if ((result.plugins ?? []).length > 0) return;
  const name = capability.manifest.name;
  if (result.diffs.length === 0 && readerLeftOutComponent(capability)) {
    retention.heldClaude.push({ scope, capability: name });
    retention.keptOutput.add(`${installRoot}\u0000${name}`);
    return;
  }
  const output = result.diffs.length === 0 ? "empty" : "loose";
  retention.pluginlessClaude.push({ scope, capability: name, output });
}

/** Whether a reader left out a component of `capability` (`acf.source.component-invalid`). */
function readerLeftOutComponent(capability: AcfCapability): boolean {
  return (
    capability.source?.projected?.incomplete === true ||
    capability.diagnostics.some((item) => item.code === "acf.source.component-invalid")
  );
}

/**
 * Records that a refusal on Claude blocks `capability`, whose carrier is the plugin: its earlier
 * plugin is retired like one the capability no longer gets, keeping Claude's data, and the Claude
 * host step reports the uninstall with the refusal (fail closed).
 */
export function planRefusedClaudePlugin(
  retention: ClaudeRetention,
  scope: Scope,
  capability: string,
  diagnostics: readonly Diagnostic[],
): void {
  const refusal = describeRefusal(refusedOutput(diagnostics, "claude", []).units);
  retention.pluginlessClaude.push({ scope, capability, output: "empty", refusal });
}
