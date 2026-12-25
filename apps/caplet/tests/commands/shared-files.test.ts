import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, symlink } from "node:fs/promises";
import path from "node:path";
import { cleanup, makeScope, readText, runCaplet, type TestScope, writeText } from "../helpers";

const CODE = "acf.apply.uneditable";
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

/** The capabilities the sidecar of `dir` records regions of `file` for. */
async function recorded(dir: string, file: string): Promise<string[]> {
  const sidecar = JSON.parse(await readText(path.join(scope.cwd, dir, ".acf-managed.json")));
  return sidecar.managed
    .filter((entry: { path: string }) => entry.path === file)
    .map((entry: { capability: string }) => entry.capability)
    .sort();
}

/** Runs `command`, expecting exit 2 without a crash and one report of `file`. */
async function expectUneditable(file: string, reason: string, command: string, ...args: string[]) {
  const result = await run(command, ...args, "--json");
  expect(result.stderr).toBe("");
  const diagnostics = (
    JSON.parse(result.stdout).diagnostics as { code: string; path: string; message: string }[]
  ).filter((item) => item.code === CODE);
  expect(diagnostics.map((item) => item.path)).toEqual([file]);
  expect(diagnostics[0]?.message).toContain(file);
  expect(diagnostics[0]?.message).toContain(reason);
  expect(result.exitCode).toBe(2);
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

test("an unpaired CLAUDE.md marker freezes the file until it is restored", async () => {
  const file = path.join(scope.cwd, ".claude", "CLAUDE.md");
  const agent = path.join(scope.cwd, ".claude", "agents", "beta-helper.md");
  await setTargets("claude");
  await setSources("alpha");
  expect((await run("apply")).exitCode).toBe(0);
  const written = await readText(file);
  const end = "<!-- acf:end alpha-cap.always -->\n";
  const broken = `${written.replace(end, "")}\nmy notes\n`;
  await writeText(file, broken);
  await setSources("alpha", "beta");
  const reason = `line 1, \`<!-- acf:begin alpha-cap.always -->\`, has no matching end marker; restore the line \`${end.trim()}\``;

  for (let round = 0; round < 3; round += 1) {
    await expectUneditable(file, reason, "apply");
    expect(await readText(file)).toBe(broken);
    // The rest of the plan applied.
    expect(await Bun.file(agent).exists()).toBe(true);
  }
  for (const command of ["status", "check", "update"]) {
    await expectUneditable(file, reason, command);
  }
  await expectUneditable(file, reason, "remove", "alpha-cap");
  await expectUneditable(file, reason, "apply");
  expect(await readText(file)).toBe(broken);
  expect(await recorded(".claude", "CLAUDE.md")).toEqual(["alpha-cap"]);

  await writeText(file, broken.replace("Alpha guidance\n", `Alpha guidance\n${end}`));
  expect((await run("apply")).exitCode).toBe(0);
  const repaired = await readText(file);
  expect(repaired).toContain("my notes\n");
  expect(repaired).not.toContain("Alpha guidance");
  expect(repaired).toContain("Beta guidance");
});

for (const [name, text, reason] of [
  ["a comment", '{\n  // mine\n  "mcp": {}\n}\n', "not valid JSON at line 2, column 3 (comments"],
  ["a string at mcp", '{ "mcp": "see other file" }\n', 'the value of "mcp" is not an object'],
  ["a repeated mcp key", '{ "mcp": {}, "mcp": {} }\n', 'the key "mcp" appears twice'],
  ["an array root", "[]\n", "its root is not an object"],
] as const) {
  test(`opencode.json with ${name} is left alone while other hosts continue`, async () => {
    const file = path.join(scope.cwd, "opencode.json");
    const cursor = path.join(scope.cwd, ".cursor", "mcp.json");
    await setTargets("opencode", "cursor");
    await setSources("alpha");
    expect((await run("apply")).exitCode).toBe(0);
    await writeText(file, text);

    // add installs the source everywhere else and keeps it.
    const beta = `path:${path.join(scope.sourceRoot, "beta")}`;
    await expectUneditable(file, reason, "add", beta);
    expect(await readText(cursor)).toContain("beta-server");
    expect(await readText(path.join(scope.agentsDir, "capabilities.yml"))).toContain("beta");
    expect(await recorded(".cursor", "mcp.json")).toEqual(["alpha-cap", "beta-cap"]);

    for (const command of ["status", "check", "update", "apply"]) {
      await expectUneditable(file, reason, command);
    }
    expect((await run("apply")).stdout).not.toContain("up to date");
    const show = await run("show", "alpha-cap");
    expect(show.exitCode).toBe(0);
    expect(show.stderr).toBe("");
    await expectUneditable(file, reason, "remove", "alpha-cap");
    expect(await readText(cursor)).not.toContain("alpha-server");
    expect(await readText(file)).toBe(text);
    expect(await recorded(".opencode", "../opencode.json")).toEqual(["alpha-cap"]);

    await writeText(file, '{ "mcp": {} }\n');
    expect((await run("apply", "--yes")).exitCode).toBe(0);
    const repaired = JSON.parse(await readText(file));
    expect(Object.keys(repaired.mcp)).toEqual(["beta-server"]);
    expect(await recorded(".opencode", "../opencode.json")).toEqual(["beta-cap"]);
  });
}

test("a repeated key of one capability's server keeps every capability off the file", async () => {
  const file = path.join(scope.cwd, ".cursor", "mcp.json");
  await setTargets("cursor");
  await setSources("alpha");
  expect((await run("apply")).exitCode).toBe(0);
  const text = '{ "mcpServers": { "alpha-server": {}, "alpha-server": {} } }\n';
  await writeText(file, text);
  await setSources("alpha", "beta");

  await expectUneditable(file, 'the key "alpha-server" appears twice', "apply");

  expect(await readText(file)).toBe(text);
  expect(await recorded(".cursor", "mcp.json")).toEqual(["alpha-cap"]);
});

for (const [state, field] of [
  ["disabled", "enabled: false"],
  ["refused", "cwd: ./"],
] as const) {
  test(`a repeated key of a ${state} server freezes the file for every other server`, async () => {
    const file = path.join(scope.cwd, ".cursor", "mcp.json");
    await setTargets("cursor");
    await setSources("alpha");
    const server = (name: string) => `  - name: ${name}\n    transport: stdio\n    command: node\n`;
    await writeText(
      path.join(scope.sourceRoot, "alpha", "mcp", "mcp.yml"),
      `servers:\n${server("a")}    ${field}\n${server("b")}`,
    );
    const text =
      '{"mcpServers":{"a":{"command":"false"},"a":{"command":"true"},"b":{"command":"mine","args":["user data"]}}}';
    await writeText(file, text);

    for (const command of ["apply", "check"]) {
      await expectUneditable(file, 'the key "a" appears twice', command);
      expect(await readText(file)).toBe(text);
    }
  });
}

test("a link to a file caplet cannot edit is left alone too", async () => {
  const file = path.join(scope.home, ".cursor", "mcp.json");
  const link = path.join(scope.cwd, ".cursor", "mcp.json");
  await setTargets("cursor");
  await setSources("beta");
  const alpha = `path:${path.join(scope.sourceRoot, "alpha")}`;
  await writeText(
    path.join(scope.home, ".agents", "capabilities.yml"),
    `acf: 1\ncapabilities:\n  - source: ${alpha}\n`,
  );
  const both = (...args: string[]) => runCaplet(scope, [...args, "--cwd", scope.cwd]);
  await writeText(file, "{}\n");
  await mkdir(path.dirname(link), { recursive: true });
  await symlink(file, link);
  expect((await both("apply", "--yes")).exitCode).toBe(0);
  const text = (await readText(file)).replace('"alpha-server"', '"alpha-server": {}, $&');
  await writeText(file, text);

  // Beta's own entry is fine; only the user scope's record names the repeated key.
  const mcp = path.join(scope.sourceRoot, "beta", "mcp", "mcp.yml");
  await writeText(mcp, (await readText(mcp)).replace("server.js", "new.js"));
  for (const source of ["beta", undefined]) {
    await setSources(...(source === undefined ? [] : [source]));
    const result = await both("update", "--yes");
    expect(result.stderr.match(/acf\.apply\.uneditable/g)).toHaveLength(1);
    expect(result.exitCode).toBe(2);
    expect(await readText(file)).toBe(text);
    expect(await recorded(".cursor", "mcp.json")).toEqual(["beta-cap"]);
  }
});

test("a Codex table is caplet's own however its header spells the name", async () => {
  const config = path.join(scope.cwd, ".codex", "config.toml");
  await setTargets("codex");
  await setSources("alpha");
  expect((await run("apply")).exitCode).toBe(0);
  const written = await readText(config);
  const spelled = (header: string) => written.replace("[mcp_servers.alpha-server]", header);
  await writeText(config, spelled('[mcp_servers."\\U00000061lpha-server"]'));

  expect((await run("check")).exitCode).toBe(1);
  expect((await run("apply")).exitCode).toBe(0);
  expect(await readText(config)).toBe(written);

  const unreadable = spelled('[mcp_servers."\\qlpha-server"]');
  await writeText(config, unreadable);
  for (const command of ["apply", "check", "status", "update"]) {
    await expectUneditable(config, "not valid TOML at line 2, column 14", command);
  }
  await expectUneditable(config, "not valid TOML", "remove", "alpha-cap");
  expect(await readText(config)).toBe(unreadable);
  expect(await recorded(".codex", "config.toml")).toEqual(["alpha-cap"]);
});

test("remove leaves a file alone that another target's record shows is uneditable", async () => {
  const file = path.join(scope.cwd, ".cursor", "mcp.json");
  const link = path.join(scope.cwd, ".pi", "mcp.json");
  await setTargets("cursor", "pi");
  await setSources("alpha", "beta");
  for (const [source, target] of [
    ["alpha", "cursor"],
    ["beta", "pi"],
  ] as const) {
    const mcp = path.join(scope.sourceRoot, source, "mcp", "mcp.yml");
    await writeText(mcp, `${await readText(mcp)}    only: [${target}]\n`);
  }
  await writeText(file, "{}\n");
  await mkdir(path.dirname(link), { recursive: true });
  await symlink(file, link);
  expect((await run("apply")).exitCode).toBe(0);
  const text = (await readText(file)).replace('"alpha-server"', '"alpha-server": {}, $&');
  expect(text).toContain("beta-server");
  await writeText(file, text);

  await expectUneditable(file, 'the key "alpha-server" appears twice', "remove", "beta-cap");

  expect(await readText(file)).toBe(text);
  expect(await recorded(".pi", "mcp.json")).toEqual(["beta-cap"]);
});
