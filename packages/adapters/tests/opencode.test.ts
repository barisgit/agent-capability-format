import { expect, test } from "bun:test";
import { opencodeAdapter } from "../src";
import { byPath, codes, emitFixture, emitInput, readFixtureCapability } from "./util/capability";
import { makeInMemoryFs } from "./util/in-memory-fs";

test("opencode refuses hooks that require an executable plugin writer", async () => {
  const result = await emitFixture(opencodeAdapter, ".opencode");
  expect(
    result.diffs.some((diff) => diff.path.endsWith(".opencode/skills/research/SKILL.md")),
  ).toBe(false);
  expect(result.diffs.some((diff) => diff.path.endsWith("settings.json"))).toBe(false);
  expect(codes(result)).toContain("acf.support.refused");
});

test("opencode agents carry an explicit mode and never the model inherit", async () => {
  // OpenCode has no inherit model: v2 skips such an agent and v1 looks up a provider named
  // inherit. An agent without a mode is primary in v2, where ACF means all.
  const capability = await readFixtureCapability();
  const [agent] = capability.agents;
  if (agent === undefined) throw new Error("the fixture needs an agent");
  const frontmatter = async (fields: Partial<typeof agent.frontmatter>) => {
    const agents = [{ ...agent, frontmatter: { ...agent.frontmatter, ...fields } }];
    const result = await opencodeAdapter.emit(
      emitInput({ ...capability, agents }, ".opencode"),
      makeInMemoryFs(),
    );
    return String(byPath(result.diffs, ".opencode/agents/reviewer.md").after).split("---")[1];
  };
  const inherited = await frontmatter({ model: "inherit" });
  expect(inherited).not.toContain("model:");
  expect(inherited).toContain("mode: all\n");
  expect(await frontmatter({ mode: "subagent" })).toContain("mode: subagent\n");
});
