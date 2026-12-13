import { expect, test } from "bun:test";
import type { AcfCapability, InstructionFacet, TargetAdapter } from "@caplet/core";
import { claudeAdapter, codexAdapter, cursorAdapter, opencodeAdapter, piAdapter } from "../src";
import {
  byPath,
  emitFixture,
  emitInput,
  readFixtureCapability,
  refusedSources,
} from "./util/capability";
import { makeInMemoryFs } from "./util/in-memory-fs";

type Only = "agent" | "always" | "command" | "triggered";

/** The fixture capability reduced to one agent, command or instruction. */
async function capabilityWith(only: Only): Promise<AcfCapability> {
  const cap = await readFixtureCapability();
  const instruction = only === "always" || only === "triggered" ? only : undefined;
  return {
    ...cap,
    skills: [],
    agents: only === "agent" ? cap.agents : [],
    commands: only === "command" ? cap.commands : [],
    instructions: cap.instructions.filter((item) => item.name === instruction),
    hooks: undefined,
    mcp: undefined,
  };
}

const refusedCells: Array<[TargetAdapter<string>, string, Only, string[]]> = [
  [codexAdapter, ".codex", "agent", ["agent.definition"]],
  [codexAdapter, ".codex", "command", ["command.definition"]],
  [codexAdapter, ".codex", "always", ["instruction.activation=always"]],
  [piAdapter, ".pi", "agent", ["agent.definition"]],
  [piAdapter, ".pi", "command", ["command.definition"]],
  [piAdapter, ".pi", "always", ["instruction.activation=always"]],
  [opencodeAdapter, ".opencode", "always", ["instruction.activation=always"]],
  [cursorAdapter, ".cursor", "agent", ["agent.definition"]],
  [cursorAdapter, ".cursor", "always", ["instruction.activation=always"]],
  [
    claudeAdapter,
    ".claude",
    "triggered",
    ["instruction.when.operation_result", "instruction.when.file_context"],
  ],
];

for (const [adapter, root, only, sources] of refusedCells) {
  test(`${adapter.id} refuses a lone ${only} component and writes nothing`, async () => {
    const result = await adapter.emit(
      emitInput(await capabilityWith(only), root, { carrier: "loose" }),
      makeInMemoryFs(),
    );
    expect(result.diffs).toEqual([]);
    expect(refusedSources(result)).toEqual(sources);
    for (const diagnostic of result.diagnostics) {
      expect(diagnostic).toMatchObject({ severity: "error", data: { outcome: "blocked" } });
    }
  });
}

test("opencode writes agents and commands where OpenCode reads them", async () => {
  const result = await emitFixture(opencodeAdapter, ".opencode");
  expect(byPath(result.diffs, ".opencode/agents/reviewer.md").after).toContain("Review code");
  expect(byPath(result.diffs, ".opencode/commands/fix.md").after).toContain("Fix an issue");
  expect(result.diffs.some((diff) => diff.path.includes(".acf/instructions"))).toBe(false);
  expect(refusedSources(result)).toEqual([
    "instruction.activation=always",
    "instruction.when.operation_result",
    "instruction.when.file_context",
    "hook.run",
  ]);
});

test("cursor writes a file_context-only instruction as a rule with globs", async () => {
  const cap = await capabilityWith("triggered");
  const [triggered] = cap.instructions as [InstructionFacet];
  const activation = triggered.frontmatter.activation;
  const fileContext = activation === "always" ? undefined : activation.when.file_context;
  if (fileContext === undefined) throw new Error("fixture instruction must have file_context");
  const fileContextOnly: InstructionFacet = {
    ...triggered,
    frontmatter: {
      ...triggered.frontmatter,
      activation: { when: { file_context: fileContext } },
    },
  };
  const result = await cursorAdapter.emit(
    emitInput({ ...cap, instructions: [fileContextOnly] }, ".cursor"),
    makeInMemoryFs(),
  );
  expect(refusedSources(result)).toEqual([]);
  const rule = byPath(result.diffs, ".cursor/rules/test-cap__triggered.mdc");
  expect(rule.after).toContain("globs:");
  expect(rule.after).toContain("**/*.ts");
});
