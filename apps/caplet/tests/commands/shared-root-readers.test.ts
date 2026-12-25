/** Whose configuration decides if a run keeps a skill in a scope's shared `.agents/skills`. */
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { cleanup, makeScope, runCaplet, type TestScope, writeText } from "../helpers";

const scopes: TestScope[] = [];

afterEach(async () => {
  await Promise.all(scopes.splice(0).map(cleanup));
});

/** `none`: no `caplet.yml`. */
type Defaults = "none" | `[${string}]`;
type Row = [
  scope: "user" | "project",
  home: Defaults,
  project: Defaults,
  applies: string,
  flags: string,
  outcome: "kept" | "removed",
];

// Claude does not read the shared root; Codex, Cursor, OpenCode and Pi do.
const rows: Row[] = [
  // One configuration, or none: every target is a default without a caplet.yml, and an exclusion
  // for a reader the run plans wins over the readers that could still use the copy.
  ["user", "none", "none", "everywhere", "", "kept"],
  ["user", "none", "none", "except: [codex]", "", "removed"],
  ["user", "none", "none", "only: [claude]", "", "removed"],
  ["user", "none", "none", "except: [codex]", "-t claude", "kept"],
  ["user", "none", "none", "only: [claude]", "-t claude", "removed"],
  ["user", "none", "none", "only: [cursor]", "-t codex", "kept"],
  ["user", "[claude]", "none", "everywhere", "", "kept"],
  ["user", "[claude]", "none", "only: [cursor]", "", "kept"],
  ["user", "[claude]", "none", "only: [claude]", "", "removed"],
  ["user", "[claude]", "none", "except: [codex]", "-t codex", "removed"],
  ["user", "[claude, codex]", "none", "everywhere", "", "kept"],
  ["user", "[claude, codex]", "none", "except: [codex]", "", "removed"],
  ["user", "[claude, codex]", "none", "except: [codex]", "-t claude", "kept"],
  ["user", "[claude, codex]", "none", "only: [claude]", "", "removed"],
  // A skill for a target outside the defaults only.
  ["user", "[codex]", "none", "only: [cursor]", "", "removed"],
  ["user", "[codex]", "none", "only: [cursor]", "-t claude", "kept"],
  ["user", "[codex]", "none", "only: [cursor]", "-t cursor", "kept"],
  ["user", "[codex, cursor]", "none", "only: [cursor]", "-t codex", "kept"],
  // The home defaults alone say which hosts outside the run the user's skills still serve.
  ["user", "[cursor]", "[codex]", "only: [cursor]", "", "kept"],
  ["user", "[cursor]", "[codex]", "only: [cursor]", "-s user", "kept"],
  ["user", "[cursor]", "[codex]", "only: [cursor]", "-s user -t codex", "kept"],
  ["user", "[cursor]", "[codex]", "only: [claude]", "", "removed"],
  ["user", "none", "[codex]", "only: [cursor]", "", "kept"],
  ["user", "[claude, codex]", "[codex]", "except: [codex]", "", "removed"],
  ["user", "[claude]", "[codex]", "only: [cursor]", "", "removed"],
  ["user", "[claude]", "[claude, codex]", "except: [codex]", "", "removed"],
  ["user", "[cursor]", "[codex]", "only: [pi]", "", "removed"],
  // The effective configuration decides about project skills.
  ["project", "none", "none", "only: [claude]", "", "removed"],
  ["project", "[cursor]", "none", "only: [cursor]", "", "kept"],
  ["project", "[cursor]", "[codex]", "only: [cursor]", "", "removed"],
  ["project", "[cursor]", "[claude]", "only: [cursor]", "", "kept"],
  ["project", "none", "[claude, codex]", "except: [codex]", "", "removed"],
  ["project", "none", "[claude, codex]", "except: [codex]", "-t claude", "kept"],
  ["project", "[codex]", "[codex, cursor]", "only: [cursor]", "-t codex", "kept"],
];

test.each(rows)(
  "%s skill, home %s, project %s, %s, apply %s: %s",
  async (at, home, project, applies, flags, outcome) => {
    const scope = await makeScope();
    scopes.push(scope);
    const source = path.join(scope.sourceRoot, "tools");
    await writeText(path.join(source, "acf.yml"), "acf: 1\nname: tools\nversion: 1.0.0\n");
    await writeText(
      path.join(source, "skills", "probe", "SKILL.md"),
      "---\nname: probe\ndescription: Probe\n---\nBody\n",
    );
    const homeAgents = path.join(scope.home, ".agents");
    const agents = at === "user" ? homeAgents : scope.agentsDir;
    const select = async (selection: string) =>
      await writeText(
        path.join(agents, "capabilities.yml"),
        `acf: 1\ncapabilities:\n  - source: path:${source}\n${selection}`,
      );
    const apply = async (...args: string[]) => {
      const result = await runCaplet(scope, ["apply", "--yes", "--cwd", scope.cwd, ...args]);
      expect(result.exitCode).toBe(0);
    };
    await writeText(path.join(scope.agentsDir, "capabilities.yml"), "acf: 1\ncapabilities: []\n");
    await select("");
    await apply();
    const skill = path.join(agents, "skills", "probe", "SKILL.md");
    expect(existsSync(skill)).toBe(true);

    for (const [dir, defaults] of [
      [homeAgents, home],
      [scope.agentsDir, project],
    ] as const) {
      if (defaults === "none") continue;
      await writeText(path.join(dir, "caplet.yml"), `emit:\n  defaultTargets: ${defaults}\n`);
    }
    if (applies !== "everywhere") await select(`    ${applies}\n`);
    await apply(...flags.split(" ").filter(Boolean));
    expect(existsSync(skill) ? "kept" : "removed").toBe(outcome);
  },
);
