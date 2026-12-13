import { expect, test } from "bun:test";
import { cursorAdapter } from "../src";
import { byPath, emitFixture, parseJsonDiff, refusedSources } from "./util/capability";

test("cursor emits skills and MCP but refuses what no Cursor surface reads", async () => {
  const result = await emitFixture(cursorAdapter, ".cursor");
  // The fixture's triggered instruction also fires on operation_result, which no rule carries.
  expect(refusedSources(result)).toEqual([
    "agent.definition",
    "command.definition",
    "instruction.activation=always",
    "instruction.when.operation_result",
    "hook.run",
  ]);
  expect(byPath(result.diffs, ".agents/skills/research/SKILL.md").after).toContain(
    "Research skill",
  );
  expect(result.diffs.some((diff) => diff.path.includes(".cursor/skills"))).toBe(false);
  expect(result.diffs.some((diff) => diff.path.includes(".cursor/rules/"))).toBe(false);
  expect(
    JSON.stringify(parseJsonDiff(byPath(result.diffs, ".cursor/mcp.json")).mcpServers),
  ).toContain("https://mcp.example.com/docs");
});
