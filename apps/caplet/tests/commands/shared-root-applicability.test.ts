/** Which skills the shared `.agents/skills` root keeps when no writer of a run plans them. */
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { cleanup, makeScope, readText, runCaplet, type TestScope, writeText } from "../helpers";

const scopes: TestScope[] = [];

afterEach(async () => {
  await Promise.all(scopes.splice(0).map(cleanup));
});

/** Installs a capability whose skill reaches every target and returns how to narrow and check it. */
async function installed() {
  const scope = await makeScope();
  scopes.push(scope);
  const source = path.join(scope.sourceRoot, "tools");
  await writeText(path.join(source, "acf.yml"), "acf: 1\nname: tools\nversion: 1.0.0\n");
  await writeText(
    path.join(source, "skills", "probe", "SKILL.md"),
    "---\nname: probe\ndescription: Probe\n---\nBody\n",
  );
  const select = async (selection: string) =>
    await writeText(
      path.join(scope.agentsDir, "capabilities.yml"),
      `acf: 1\ncapabilities:\n  - source: path:${source}\n${selection}`,
    );
  const run = async (command: string, ...args: string[]) =>
    await runCaplet(scope, [command, "--cwd", scope.cwd, "--scope", "project", ...args]);
  const skill = path.join(scope.agentsDir, "skills", "probe", "SKILL.md");
  await select("");
  expect((await run("apply")).exitCode).toBe(0);
  expect(existsSync(skill)).toBe(true);
  return { scope, select, run, skill, source };
}

test("a skill narrowed to Claude leaves the shared skills root", async () => {
  const { select, run, skill } = await installed();
  await select("    only: [claude]\n");
  expect((await run("update", "--no-apply")).exitCode).toBe(0);
  expect((await run("check")).exitCode).toBe(1);
  expect((await run("apply", "--yes")).exitCode).toBe(0);
  expect(existsSync(skill)).toBe(false);
  expect((await run("check")).exitCode).toBe(0);
});

test("a skill narrowed in its own frontmatter leaves the shared skills root", async () => {
  const { run, skill, source } = await installed();
  await writeText(
    path.join(source, "skills", "probe", "SKILL.md"),
    "---\nname: probe\ndescription: Probe\nonly: [claude]\n---\nBody\n",
  );
  expect((await run("update")).exitCode).toBe(0);
  expect(existsSync(skill)).toBe(false);
});

test("a narrowed run keeps a shared skill while another reader still gets it", async () => {
  const { scope, select, run, skill } = await installed();
  expect((await run("apply", "-t", "claude")).exitCode).toBe(0);
  expect(existsSync(skill)).toBe(true);

  await writeText(path.join(scope.agentsDir, "caplet.yml"), "emit:\n  defaultTargets: [claude]\n");
  expect((await run("apply")).exitCode).toBe(0);
  expect(existsSync(skill)).toBe(true);

  await writeText(
    path.join(scope.agentsDir, "caplet.yml"),
    "emit:\n  defaultTargets: [claude, codex, pi]\n",
  );
  await select("    only: [claude, pi]\n");
  expect((await run("apply", "-t", "claude,codex")).exitCode).toBe(0);
  expect(existsSync(skill)).toBe(true);

  await select("    only: [claude]\n");
  expect((await run("apply")).exitCode).toBe(0);
  expect(existsSync(skill)).toBe(false);
});

test("an edited skill no reader gets any more is kept and reported as drift", async () => {
  const { select, run, skill } = await installed();
  await writeText(skill, "my edits\n");
  await select("    only: [claude]\n");
  const result = await run("apply", "--yes");
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toContain("acf.apply.drift");
  expect(await readText(skill)).toBe("my edits\n");
});

test("excluding a planned reader removes its shared skill although an unconfigured host could read it", async () => {
  const { scope, select, run, skill } = await installed();
  await writeText(
    path.join(scope.agentsDir, "caplet.yml"),
    "emit:\n  defaultTargets: [claude, codex]\n",
  );
  expect((await run("apply")).exitCode).toBe(0);
  expect(existsSync(skill)).toBe(true);

  await select("    except: [codex]\n");
  expect((await run("update", "--no-apply")).exitCode).toBe(0);
  expect((await run("check")).exitCode).toBe(1);
  // A run without any shared-root reader leaves the copy to the runs that plan one.
  expect((await run("apply", "-t", "claude")).exitCode).toBe(0);
  expect(existsSync(skill)).toBe(true);
  expect((await run("apply")).exitCode).toBe(0);
  expect(existsSync(skill)).toBe(false);
  expect((await run("check")).exitCode).toBe(0);
});
