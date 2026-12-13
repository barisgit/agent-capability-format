import { expect, test } from "bun:test";
import path from "node:path";
import { piAdapter } from "../src";
import {
  byPath,
  emitFixture,
  emitInput,
  fixtureRoot,
  parseJsonDiff,
  readFixtureCapability,
  refusedSources,
} from "./util/capability";
import { makeInMemoryFs } from "./util/in-memory-fs";

test("pi emits skills and MCP but refuses agents, commands, instructions and hooks", async () => {
  const result = await emitFixture(piAdapter, ".pi", {
    [path.join(fixtureRoot, "skills/review/checklist.md")]: "# Review checklist\n",
  });
  expect(byPath(result.diffs, ".agents/skills/research/SKILL.md")).toBeDefined();
  expect(byPath(result.diffs, ".agents/skills/review/checklist.md")).toBeDefined();
  expect(
    result.diffs.some((diff) =>
      diff.path.endsWith(".agents/skills/research/skills/review/checklist.md"),
    ),
  ).toBe(false);
  expect(result.diffs.some((diff) => diff.path.endsWith(".pi/skills/research/SKILL.md"))).toBe(
    false,
  );
  expect(result.diffs.some((diff) => /\.pi\/(agents|commands|\.acf)\//.test(diff.path))).toBe(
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
  expect(parseJsonDiff(byPath(result.diffs, ".pi/mcp.json")).mcpServers).toBeDefined();
});

test("pi emits native skills only when explicitly enabled", async () => {
  const capability = await readFixtureCapability();
  const result = await piAdapter.emit(
    emitInput(capability, ".pi", { skills: { native: true } }),
    makeInMemoryFs(),
  );

  expect(byPath(result.diffs, ".pi/skills/research/SKILL.md")).toBeDefined();
});
