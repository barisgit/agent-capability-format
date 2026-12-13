import { expect, test } from "bun:test";
import { codexAdapter } from "../src";
import { byPath, emitFixture, refusedSources } from "./util/capability";

test("codex emits skills and MCP but refuses agents, commands, instructions and hooks", async () => {
  const result = await emitFixture(codexAdapter, ".codex");
  expect(byPath(result.diffs, ".agents/skills/research/SKILL.md").after).toContain(
    "Research skill",
  );
  expect(result.diffs.some((diff) => diff.path.endsWith(".codex/skills/research/SKILL.md"))).toBe(
    false,
  );
  expect(result.diffs.some((diff) => /\.codex\/(agents|commands|\.acf)\//.test(diff.path))).toBe(
    false,
  );
  expect(refusedSources(result)).toEqual([
    "agent.definition",
    "command.definition",
    "instruction.activation=always",
    "instruction.when.operation_result",
    "instruction.when.file_context",
    "hook.run",
  ]);
  expect(result.diffs.some((diff) => diff.path.endsWith("settings.json"))).toBe(false);
  const config = Bun.TOML.parse(String(byPath(result.diffs, ".codex/config.toml").after)) as {
    mcp_servers: Record<string, { args: string[] }>;
  };
  expect(config.mcp_servers.fs?.args[0]).toEndWith("server.js");
});
