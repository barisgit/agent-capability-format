/** `caplet remove` never claims success while a host file still holds what it was to remove. */
import { afterEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import path from "node:path";
import { cleanup, makeScope, readText, runCaplet, type TestScope, writeText } from "../helpers";

const scopes: TestScope[] = [];

afterEach(async () => {
  await Promise.all(scopes.splice(0).map(cleanup));
});

/** A scope whose defaults are `defaults`, with Claude on its loose carrier, applied to `applied`. */
async function installed(defaults: string, applied: string) {
  const scope = await makeScope();
  scopes.push(scope);
  await writeText(
    path.join(scope.agentsDir, "caplet.yml"),
    `emit:\n  defaultTargets: [${defaults}]\ntargets:\n  claude:\n    carrier: loose\n`,
  );
  const run = async (command: string, ...args: string[]) =>
    await runCaplet(scope, [command, ...args, "--cwd", scope.cwd, "--scope", "project"]);
  expect((await run("apply", "-t", applied)).exitCode).toBe(0);
  const manifest = path.join(scope.agentsDir, "capabilities.yml");
  return { scope, run, manifest };
}

test("remove refuses while a marked region has no record, and apply lets it finish", async () => {
  const { scope, run, manifest } = await installed("claude", "codex");
  const config = path.join(scope.cwd, ".codex", "config.toml");
  await rm(path.join(scope.cwd, ".codex", ".acf-managed.json"));
  const before = [await readText(manifest), await readText(config)];

  // A narrowed removal drops the manifest entry too, so it is refused as well.
  for (const flags of [[], ["-t", "claude"]]) {
    const refused = await run("remove", "alpha-cap", ...flags);
    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain("mcp_servers.alpha-server");
    expect(refused.stderr).toContain("caplet apply --scope project -t codex");
    expect([await readText(manifest), await readText(config)]).toEqual(before);
  }

  expect((await run("apply", "-t", "codex")).exitCode).toBe(0);
  expect((await run("remove", "alpha-cap")).exitCode).toBe(0);
  expect(await readText(config)).not.toContain("alpha-server");
});

test("remove refuses for an unrecorded instruction block", async () => {
  const { scope, run } = await installed("claude", "claude");
  await rm(path.join(scope.cwd, ".claude", ".acf-managed.json"));
  const refused = await run("remove", "alpha-cap");
  expect(refused.exitCode).toBe(2);
  expect(refused.stderr).toContain("alpha-cap.always");
  expect(refused.stderr).toContain("caplet apply --scope project -t claude");
});

test("remove only warns about an unrecorded region apply would not record", async () => {
  const { scope, run } = await installed("codex", "codex");
  const config = path.join(scope.cwd, ".codex", "config.toml");
  await writeText(
    path.join(scope.agentsDir, "capabilities.yml"),
    `acf: 1\ncapabilities:\n  - source: path:${path.join(scope.sourceRoot, "alpha")}\n    except: [codex]\n`,
  );
  expect((await run("update", "--no-apply")).exitCode).toBe(0);
  await rm(path.join(scope.cwd, ".codex", ".acf-managed.json"));
  const removed = await run("remove", "alpha-cap");
  expect(removed.exitCode).toBe(0);
  expect(removed.stderr).toContain("mcp_servers.alpha-server");
  expect(removed.stderr).toContain("config.toml");
});

test("remove names the file where a JSON server of that name stays without a record", async () => {
  const { scope, run, manifest } = await installed("cursor", "cursor");
  const config = path.join(scope.cwd, ".cursor", "mcp.json");
  await rm(path.join(scope.cwd, ".cursor", ".acf-managed.json"));
  const removed = await run("remove", "alpha-cap", "--json");
  expect(removed.exitCode).toBe(0);
  expect(JSON.parse(removed.stdout).diagnostics).toContainEqual(
    expect.objectContaining({
      severity: "warn",
      code: "acf.apply.unrecorded",
      targetId: "cursor",
      path: config,
      message: expect.stringContaining("alpha-server"),
    }),
  );
  expect(await readText(config)).toContain("alpha-server");
  expect(await readText(manifest)).not.toContain("alpha");
});

test("a removal held back on a target outside the defaults names the command that finishes it", async () => {
  const { scope, run } = await installed("claude", "cursor");
  const config = path.join(scope.cwd, ".cursor", "mcp.json");
  const written = await readText(config);
  await writeText(config, `${written.trimEnd().slice(0, -1)}`);
  const removed = await run("remove", "alpha-cap");
  expect(removed.exitCode).toBe(2);
  expect(removed.stderr).toContain("caplet apply -t cursor");
  expect(removed.stdout + removed.stderr).not.toContain("Removed alpha-cap (");
  expect(removed.stdout).toContain(
    "Removed alpha-cap from capabilities.yml (project scope), but output of alpha-cap is still in place in .cursor/mcp.json",
  );

  await writeText(config, written);
  expect((await run("apply", "-t", "cursor", "--yes")).exitCode).toBe(0);
  expect(await readText(config)).not.toContain("alpha-server");
});

test("an edited file kept on a target outside the defaults names the command too", async () => {
  const { scope, run } = await installed("claude", "cursor");
  const config = path.join(scope.cwd, ".cursor", "mcp.json");
  await writeText(config, (await readText(config)).replace("server.js", "mine.js"));
  const removed = await run("remove", "alpha-cap");
  expect(removed.stderr).toContain("acf.apply.drift");
  expect(removed.stderr).toContain("caplet apply -t cursor");
});

test("remove --json lists the files a held back removal leaves in place", async () => {
  const { scope, run } = await installed("claude", "cursor");
  const config = path.join(scope.cwd, ".cursor", "mcp.json");
  await writeText(config, "{ bad");
  const removed = JSON.parse((await run("remove", "alpha-cap", "--json")).stdout);
  expect(removed).toMatchObject({ ok: false, removed: ["alpha-cap"], remaining: [config] });
  const complete = JSON.parse((await run("remove", "beta-cap", "-t", "claude", "--json")).stdout);
  expect(complete).toMatchObject({ ok: true, removed: ["beta-cap"], remaining: [] });
});

test("remove says that applying replaces an edited region without a record", async () => {
  const { scope, run } = await installed("codex", "codex");
  const config = path.join(scope.cwd, ".codex", "config.toml");
  const edited = (await readText(config)).replace("server.js", "mine.js");
  expect(edited).toContain("mine.js");
  await writeText(config, edited);
  await rm(path.join(scope.cwd, ".codex", ".acf-managed.json"));
  const refused = await run("remove", "alpha-cap");
  expect(refused.exitCode).toBe(2);
  expect(refused.stderr).toContain("it was edited");
  expect(refused.stderr).toContain("replaces the edits");
  expect(refused.stderr).toContain("by hand");
  expect(await readText(config)).toBe(edited);

  const block =
    /# acf:begin mcp_servers\.alpha-server\n[\s\S]*?# acf:end mcp_servers\.alpha-server\n/;
  await writeText(config, edited.replace(block, ""));
  expect((await run("remove", "alpha-cap")).exitCode).toBe(0);
});

test("remove warns about a marked region of no current capability", async () => {
  const { scope, run } = await installed("codex", "codex");
  const config = path.join(scope.cwd, ".codex", "config.toml");
  await rm(path.join(scope.cwd, ".codex", ".acf-managed.json"));
  const mcp = path.join(scope.sourceRoot, "alpha", "mcp", "mcp.yml");
  await writeText(mcp, (await readText(mcp)).replace("alpha-server", "renamed"));
  expect((await run("update", "--no-apply")).exitCode).toBe(0);
  const removed = await run("remove", "alpha-cap", "--json");
  expect(removed.exitCode).toBe(0);
  const warnings = JSON.parse(removed.stdout).diagnostics;
  // beta-server lost its record too, but its capability is installed and apply records it.
  expect(warnings).toEqual([
    expect.objectContaining({
      severity: "warn",
      code: "acf.apply.unrecorded",
      targetId: "codex",
      path: config,
      message: expect.stringContaining("mcp_servers.alpha-server"),
    }),
  ]);
  expect(await readText(config)).toContain("alpha-server");
});

test("text that only mentions a region does not stop remove", async () => {
  const { scope, run } = await installed("cursor", "cursor");
  await writeText(
    path.join(scope.cwd, ".codex", "config.toml"),
    "# mcp_servers.alpha-server \ufffd\n",
  );
  await writeText(
    path.join(scope.cwd, ".claude", "CLAUDE.md"),
    "About alpha-cap.always\n<!-- acf:begin other.block -->\n",
  );
  const removed = await run("remove", "alpha-cap");
  expect(removed.stderr).not.toContain("alpha-cap.always");
  expect(removed.stderr).not.toContain("mcp_servers.alpha-server");
  expect(removed.exitCode).toBe(0);
});

test("remove ignores a regular file where a target's directory would be", async () => {
  const { scope, run } = await installed("cursor", "cursor");
  await writeText(path.join(scope.cwd, ".codex"), "not a directory\n");
  const removed = await run("remove", "alpha-cap");
  expect(removed.stderr).toBe("");
  expect(removed.exitCode).toBe(0);
});

test("remove ignores a directory where a target's config file would be", async () => {
  const { scope, run } = await installed("cursor", "cursor");
  await writeText(path.join(scope.cwd, ".codex/config.toml/note"), "not a config file\n");
  const removed = await run("remove", "alpha-cap");
  expect(removed.stderr).toBe("");
  expect(removed.exitCode).toBe(0);
});
