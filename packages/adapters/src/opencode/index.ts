import {
  type AgentFacet,
  type ReadOnlyFs,
  registerAdapter,
  type TargetAdapter,
  targetMap,
} from "@caplet/core";
import { emitTarget } from "../common/target.js";

const target = targetMap.opencode;
if (target === undefined) throw new Error("missing target definition for opencode");

/**
 * OpenCode inherits a model by leaving `model` out: it has no `inherit` value, so v2 skips such
 * an agent and v1 looks for a provider of that name. `mode` is always written, because an agent
 * without one is primary-only in v2 while ACF's default is `all`.
 */
function agentFrontmatter(frontmatter: AgentFacet["frontmatter"]): AgentFacet["frontmatter"] {
  const { model: _inherit, mode = "all", ...rest } = frontmatter;
  return { ...rest, mode };
}

/** OpenCode: loose files only; its partial command support is reported lossy. */
export const opencodeAdapter: TargetAdapter<"opencode"> = {
  id: "opencode",
  emit: (input, fs: ReadOnlyFs) =>
    emitTarget(input, fs, target, { lossyPartialFamilies: ["command"], agentFrontmatter }),
};

registerAdapter("opencode", opencodeAdapter);
