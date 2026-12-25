/** Lock and manifest writers keep a symbolic link and update the file it points to. */
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readlink, rename, rm, symlink } from "node:fs/promises";
import path from "node:path";
import { cleanup, makeScope, readText, runCaplet, type TestScope, writeText } from "../helpers";

const scopes: TestScope[] = [];

afterEach(async () => {
  await Promise.all(scopes.splice(0).map(cleanup));
});

async function linkedScope(): Promise<{ scope: TestScope; dotfiles: string; args: string[] }> {
  const scope = await makeScope();
  scopes.push(scope);
  const dotfiles = path.join(scope.dir, "dotfiles");
  await mkdir(dotfiles);
  const args = ["--cwd", scope.cwd, "--scope", "project"];
  const manifest = path.join(scope.agentsDir, "capabilities.yml");
  await writeText(
    manifest,
    `acf: 1\ncapabilities:\n  - source: path:${path.join(scope.sourceRoot, "alpha")}\n`,
  );
  expect((await runCaplet(scope, ["update", ...args])).exitCode).toBe(0);
  for (const name of ["capabilities.yml", "capabilities.lock"]) {
    await rename(path.join(scope.agentsDir, name), path.join(dotfiles, name));
    await symlink(path.join("..", "..", "dotfiles", name), path.join(scope.agentsDir, name));
  }
  return { scope, dotfiles, args };
}

async function expectLinks(scope: TestScope): Promise<void> {
  for (const name of ["capabilities.yml", "capabilities.lock"]) {
    expect(await readlink(path.join(scope.agentsDir, name))).toBe(
      path.join("..", "..", "dotfiles", name),
    );
  }
}

test("add and remove write the lock and manifest through their links", async () => {
  const { scope, dotfiles, args } = await linkedScope();
  const lock = path.join(dotfiles, "capabilities.lock");
  const beta = `path:${path.join(scope.sourceRoot, "beta")}`;
  expect((await runCaplet(scope, ["add", beta, "--yes", ...args])).exitCode).toBe(0);
  await expectLinks(scope);
  expect(await readText(lock)).toContain("beta-cap");
  expect((await runCaplet(scope, ["remove", "beta-cap", ...args])).exitCode).toBe(0);
  await expectLinks(scope);
  expect(await readText(lock)).not.toContain("beta-cap");
  expect(await readText(path.join(dotfiles, "capabilities.yml"))).not.toContain("beta");
});

test("a failed add restores the linked lock and manifest in place", async () => {
  const { scope, dotfiles, args } = await linkedScope();
  const before = await Promise.all(
    ["capabilities.yml", "capabilities.lock"].map((name) => readText(path.join(dotfiles, name))),
  );
  // The plan passes and the write then fails, so the add rolls back a committed lock.
  const config = path.join(scope.cwd, ".codex", "config.toml");
  await chmod(config, 0o444);
  const beta = `path:${path.join(scope.sourceRoot, "beta")}`;
  const result = await runCaplet(scope, ["add", beta, "--yes", ...args]);
  expect(result.exitCode).not.toBe(0);
  await expectLinks(scope);
  expect(
    await Promise.all(
      ["capabilities.yml", "capabilities.lock"].map((name) => readText(path.join(dotfiles, name))),
    ),
  ).toEqual(before);
});

for (const fails of [true, false]) {
  test(`${fails ? "a failed" : "an"} add through dangling links keeps the links`, async () => {
    const scope = await makeScope();
    scopes.push(scope);
    const dotfiles = path.join(scope.dir, "dotfiles");
    for (const name of ["capabilities.yml", "capabilities.lock"]) {
      await rm(path.join(scope.agentsDir, name), { force: true });
      await symlink(path.join("..", "..", "dotfiles", name), path.join(scope.agentsDir, name));
    }
    // A dangling manifest is refused until `init` creates the file it points to.
    expect((await runCaplet(scope, ["init", "--cwd", scope.cwd])).exitCode).toBe(0);
    const empty = await readText(path.join(dotfiles, "capabilities.yml"));
    const config = path.join(scope.cwd, ".codex", "config.toml");
    await writeText(config, "# mine\n");
    if (fails) await chmod(config, 0o444);
    const alpha = `path:${path.join(scope.sourceRoot, "alpha")}`;
    const args = ["add", alpha, "--yes", "--cwd", scope.cwd, "--scope", "project"];
    expect((await runCaplet(scope, args)).exitCode === 0).toBe(!fails);
    await expectLinks(scope);
    expect((await readText(path.join(dotfiles, "capabilities.yml"))) === empty).toBe(fails);
    expect(existsSync(path.join(dotfiles, "capabilities.lock"))).toBe(!fails);
  });
}
