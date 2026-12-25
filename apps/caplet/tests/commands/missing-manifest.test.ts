/** A missing capabilities.yml is not an empty one while caplet still has something installed. */
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { lstat, readdir, readFile, rename, rm, symlink } from "node:fs/promises";
import path from "node:path";
import {
  cleanup,
  makeScope,
  type RunResult,
  readText,
  runCaplet,
  type TestScope,
  writeText,
} from "../helpers";

const scopes: TestScope[] = [];

afterEach(async () => {
  await Promise.all(scopes.splice(0).map(cleanup));
});

async function setup(): Promise<TestScope> {
  const scope = await makeScope();
  scopes.push(scope);
  return scope;
}

/** Every file under `dir` with its content, links by their own type. */
async function tree(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (file.includes(`${path.sep}.bun${path.sep}`)) continue;
    if (entry.isFile()) files[path.relative(dir, file)] = await readFile(file, "base64");
    else if (entry.isSymbolicLink()) files[path.relative(dir, file)] = "link";
  }
  return files;
}

const project = (scope: TestScope) => ["--cwd", scope.cwd, "--scope", "project"];
const user = (scope: TestScope) => ["--cwd", scope.cwd, "--scope", "user"];

function expectRefused(result: RunResult, manifest: string): void {
  expect(result.exitCode).toBe(2);
  const envelope = JSON.parse(result.stdout) as {
    ok: boolean;
    diagnostics: Array<{ severity: string; code: string; message: string }>;
  };
  expect(envelope.ok).toBe(false);
  const errors = envelope.diagnostics.filter((item) => item.severity === "error");
  expect(errors.map((item) => item.code)).toEqual(["acf.capabilities-yml.missing"]);
  expect(errors[0]?.message).toContain(manifest);
}

for (const dangling of [false, true]) {
  test(`a ${dangling ? "dangling" : "missing"} capabilities.yml refuses every command and changes nothing`, async () => {
    const scope = await setup();
    const manifest = path.join(scope.agentsDir, "capabilities.yml");
    const args = [...project(scope), "--target", "codex"];
    expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
    const content = await readText(manifest);
    await rm(manifest);
    if (dangling) await symlink(path.join(scope.dir, "dotfiles", "capabilities.yml"), manifest);
    const before = await tree(scope.cwd);

    for (const command of [
      ["apply"],
      ["apply", "--dry-run"],
      ["apply", "--offline"],
      ["update"],
      ["update", "--no-apply"],
      ["add", `path:${path.join(scope.sourceRoot, "alpha")}`],
      ["remove", "alpha-cap"],
      ["check"],
      ["status"],
    ]) {
      const flags = command[0] === "status" || command[0] === "add" ? project(scope) : args;
      expectRefused(await runCaplet(scope, [...command, ...flags, "--json"]), manifest);
      expect(await tree(scope.cwd)).toEqual(before);
    }

    // The two ways out: restore the file, or start an empty one and apply it.
    const human = await runCaplet(scope, ["apply", ...project(scope)]);
    expect(human.stderr).toContain("caplet init");
    if (!dangling) {
      await writeText(manifest, content);
      expect((await runCaplet(scope, ["check", ...args])).exitCode).toBe(0);
      await rm(manifest);
    }
    const init = await runCaplet(scope, ["init", "--cwd", scope.cwd, "--json"]);
    expect(JSON.parse(init.stdout)).toMatchObject({ ok: true, manifest, created: true });
    expect((await lstat(manifest)).isSymbolicLink()).toBe(dangling);
    expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
    expect(await readText(path.join(scope.cwd, ".codex", "config.toml"))).not.toContain("alpha");
    expect(existsSync(path.join(scope.agentsDir, "capabilities", "alpha-cap"))).toBe(false);
  });
}

test("a refused user scope leaves the project scope as it was", async () => {
  const scope = await setup();
  const manifest = path.join(scope.home, ".agents", "capabilities.yml");
  await writeText(
    manifest,
    `acf: 1\ncapabilities:\n  - source: path:${path.join(scope.sourceRoot, "alpha")}\n`,
  );
  const args = ["--cwd", scope.cwd, "--target", "codex", "--json"];
  expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
  await rm(manifest);
  expectRefused(await runCaplet(scope, ["check", ...args]), manifest);
  // Pending work in the other scope waits too, instead of half applying.
  await writeText(path.join(scope.agentsDir, "capabilities.yml"), "acf: 1\ncapabilities: []\n");
  const before = await tree(scope.dir);

  for (const command of ["apply", "update", "status"]) {
    const flags = command === "status" ? ["--cwd", scope.cwd, "--json"] : args;
    expectRefused(await runCaplet(scope, [command, ...flags]), manifest);
    expect(await tree(scope.dir)).toEqual(before);
  }
  expect((await runCaplet(scope, ["apply", ...project(scope), "--target", "codex"])).exitCode).toBe(
    0,
  );
});

test("a missing ~/.agents is refused while a host sidecar still records caplet output", async () => {
  const scope = await setup();
  const agents = path.join(scope.home, ".agents");
  const manifest = path.join(agents, "capabilities.yml");
  await writeText(
    manifest,
    `acf: 1\ncapabilities:\n  - source: path:${path.join(scope.sourceRoot, "alpha")}\n`,
  );
  const args = [...user(scope), "--target", "codex"];
  expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
  await rename(agents, path.join(scope.dir, "unmounted"));
  const before = await tree(scope.home);

  for (const command of ["apply", "update", "check"]) {
    expectRefused(await runCaplet(scope, [command, ...args, "--json"]), manifest);
  }
  expect(await tree(scope.home)).toEqual(before);
  expect(existsSync(agents)).toBe(false);
  // `caplet init` is project-only, so the user scope names the file to write.
  const human = await runCaplet(scope, ["status", ...user(scope)]);
  expect(human.stderr).toContain(`{ acf: 1, capabilities: [] }`);
  expect(human.stderr).not.toContain("caplet init");
});

test("a hand-written tree needs no manifest until a capability it installed is gone", async () => {
  const scope = await setup();
  const agents = path.join(scope.home, ".agents");
  for (const name of ["one", "two"]) {
    const root = path.join(agents, "capabilities", name);
    await writeText(path.join(root, "acf.yml"), `acf: 1\nname: ${name}\nversion: 1.0.0\n`);
    await writeText(
      path.join(root, "skills", `${name}-skill`, "SKILL.md"),
      `---\nname: ${name}-skill\ndescription: Skill ${name}\n---\nBody\n`,
    );
  }
  const args = [...user(scope), "--target", "codex"];
  for (const command of ["apply", "apply", "check"]) {
    expect((await runCaplet(scope, [command, ...args])).exitCode).toBe(0);
  }
  await rm(path.join(agents, "capabilities", "one"), { recursive: true });
  const manifest = path.join(agents, "capabilities.yml");
  const before = await tree(scope.home);
  expectRefused(await runCaplet(scope, ["apply", ...args, "--json"]), manifest);
  expect(await tree(scope.home)).toEqual(before);

  await writeText(manifest, "{ acf: 1, capabilities: [] }\n");
  expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
  expect(existsSync(path.join(agents, "skills", "one-skill"))).toBe(false);
  expect(existsSync(path.join(agents, "skills", "two-skill", "SKILL.md"))).toBe(true);
  expect(existsSync(path.join(agents, "capabilities", "two", "acf.yml"))).toBe(true);
});

test("a scope with neither a manifest nor anything installed stays silent", async () => {
  const scope = await setup();
  await rm(path.join(scope.agentsDir, "capabilities.yml"));
  for (const command of ["apply", "update", "check", "status"]) {
    const result = await runCaplet(scope, [command, "--cwd", scope.cwd, "--json"]);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, diagnostics: [] });
  }
});

test("a dangling capabilities.yml is refused even without a lock while the snapshots remain", async () => {
  const scope = await setup();
  const manifest = path.join(scope.agentsDir, "capabilities.yml");
  const args = [...project(scope), "--target", "codex"];
  await writeText(
    manifest,
    `acf: 1\ncapabilities:\n  - source: path:${path.join(scope.sourceRoot, "alpha")}\n    exclude: { mcp: [alpha-server] }\n`,
  );
  expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
  for (const name of ["capabilities.yml", "capabilities.lock"]) {
    await rm(path.join(scope.agentsDir, name));
    await symlink(path.join(scope.dir, "dotfiles", name), path.join(scope.agentsDir, name));
  }
  const before = await tree(scope.cwd);
  for (const command of ["apply", "update", "check"]) {
    expectRefused(await runCaplet(scope, [command, ...args, "--json"]), manifest);
  }
  const human = await runCaplet(scope, ["apply", ...args]);
  expect(human.stderr).toContain(path.join(scope.agentsDir, "capabilities"));
  expect(await tree(scope.cwd)).toEqual(before);
});

test("a dangling capabilities.yml is refused where nothing was installed", async () => {
  const scope = await setup();
  const manifest = path.join(scope.agentsDir, "capabilities.yml");
  await rm(manifest);
  await symlink(path.join(scope.dir, "dotfiles", "capabilities.yml"), manifest);
  for (const command of ["apply", "check", "status"]) {
    expectRefused(await runCaplet(scope, [command, ...project(scope), "--json"]), manifest);
  }
});
