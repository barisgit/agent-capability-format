import { afterEach, beforeEach, expect, test } from "bun:test";
import path from "node:path";
import { cleanup, makeScope, readText, runCaplet, type TestScope, writeText } from "../helpers";

const user = '\n# mine\n[mcp_servers.mine]\ncommand = "m"\n\n[features]\nweb = true\n';

let scope: TestScope;
beforeEach(async () => {
  scope = await makeScope();
});
afterEach(async () => await cleanup(scope));

/** Selects the default targets of the scope, with Claude on its loose carrier. */
async function setTargets(...targets: string[]): Promise<void> {
  await writeText(
    path.join(scope.agentsDir, "caplet.yml"),
    `emit:\n  defaultTargets: [${targets.join(", ")}]\ntargets:\n  claude:\n    carrier: loose\n`,
  );
}

const run = (command: string, ...args: string[]) =>
  runCaplet(scope, [command, ...args, "--cwd", scope.cwd, "--scope", "project"]);

async function setSources(...names: string[]): Promise<void> {
  const sources = names.map((name) => `  - source: path:${path.join(scope.sourceRoot, name)}\n`);
  await writeText(
    path.join(scope.agentsDir, "capabilities.yml"),
    `acf: 1\ncapabilities:${names.length === 0 ? " []" : `\n${sources.join("")}`}\n`,
  );
}

test("Codex tables inside a caplet block survive update, unchanged apply, sweep and remove", async () => {
  const config = path.join(scope.cwd, ".codex", "config.toml");
  await setTargets("codex");
  await setSources("alpha");
  expect((await run("apply")).exitCode).toBe(0);
  // Codex writes new tables before the end marker, which it takes for the document's last comment.
  const end = "# acf:end mcp_servers.alpha-server\n";
  const edited = (await readText(config)).replace(end, `${user}${end}`);
  await writeText(config, edited);

  const status = await run("status", "--verbose");
  expect(status.stdout).toContain("Everything up to date");
  expect(status.stdout).not.toContain("acf.emit.drift");
  expect((await run("apply")).exitCode).toBe(0);
  expect(await readText(config)).toBe(edited);

  await setSources("alpha", "beta");
  expect((await run("apply")).exitCode).toBe(0);
  expect(await readText(config)).toContain(user);
  expect(await readText(config)).toContain("[mcp_servers.beta-server]");

  const mcp = path.join(scope.sourceRoot, "alpha", "mcp", "mcp.yml");
  await writeText(mcp, (await readText(mcp)).replace("server.js", "new.js"));
  expect((await run("update")).exitCode).toBe(0);
  expect(await readText(config)).toContain("new.js");
  expect(await readText(config)).toContain(user);

  await writeText(config, edited.replace("server.js", "new.js"));
  await setSources("beta");
  expect((await run("apply", "--yes")).exitCode).toBe(0);
  expect(await readText(config)).toContain(user.slice(1));
  expect(await readText(config)).not.toContain("alpha-server");

  await writeText(config, (await readText(config)).replace(/(# acf:end .*)/, `[late]\nk = 1\n$1`));
  const removed = await run("remove", "beta-cap");
  expect(removed.stderr).not.toContain("acf.apply.drift");
  expect(await readText(config)).toBe(`${user.slice(1)}[late]\nk = 1\n`);
});

test("a refused Codex server leaves the tables Codex put into its block", async () => {
  const config = path.join(scope.cwd, ".codex", "config.toml");
  await setTargets("codex");
  await setSources("alpha");
  expect((await run("apply")).exitCode).toBe(0);
  const end = "# acf:end mcp_servers.alpha-server\n";
  await writeText(config, (await readText(config)).replace(end, `${user}${end}`));
  await writeText(
    path.join(scope.sourceRoot, "alpha", "mcp", "mcp.yml"),
    "servers:\n  - name: alpha-server\n    transport: sse\n    url: https://example.com\n",
  );

  const result = await run("update");

  expect(result.stderr).toContain("acf.support.refused");
  expect(await readText(config)).toBe(user.slice(1));
});

test("a lost Codex end marker is restored and a user table in a caplet block still conflicts", async () => {
  const config = path.join(scope.cwd, ".codex", "config.toml");
  await setTargets("codex");
  await setSources("alpha");
  expect((await run("apply")).exitCode).toBe(0);
  const end = "# acf:end mcp_servers.alpha-server\n";
  const written = await readText(config);
  await writeText(config, written.replace(end, user));

  expect((await run("apply")).exitCode).toBe(0);
  expect(await readText(config)).toBe(`${written}${user}`);

  const beta = '\n[mcp_servers.beta-server]\ncommand = "mine"\n';
  const clash = written.replace(end, `${beta}${end}`);
  await writeText(config, clash);
  await setSources("alpha", "beta");
  const result = await run("apply");
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain("already defines MCP server beta-server (user-defined)");
  expect(await readText(config)).toBe(clash);
});
