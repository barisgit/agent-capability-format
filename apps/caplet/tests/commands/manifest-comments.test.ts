/** `add` and `remove` rewrite only what they change in capabilities.yml. */
import { afterEach, expect, test } from "bun:test";
import path from "node:path";
import { cleanup, makeScope, readText, runCaplet, type TestScope, writeText } from "../helpers";

const scopes: TestScope[] = [];

afterEach(async () => {
  await Promise.all(scopes.splice(0).map(cleanup));
});

async function setup(): Promise<TestScope> {
  const scope = await makeScope();
  scopes.push(scope);
  return scope;
}

async function run(scope: TestScope, command: string, ...args: string[]): Promise<void> {
  const flags = ["--cwd", scope.cwd, "--scope", "project"];
  const result = await runCaplet(scope, [command, ...args, ...flags]);
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
}

test("add and remove keep comments, blank lines, key order and quoting", async () => {
  const scope = await setup();
  const manifest = path.join(scope.agentsDir, "capabilities.yml");
  const alpha = path.join(scope.sourceRoot, "alpha");
  const beta = path.join(scope.sourceRoot, "beta");
  const gamma = path.join(scope.sourceRoot, "gamma");
  await writeText(path.join(gamma, "acf.yml"), "acf: 1\nname: gamma\nversion: 1.0.0\n");
  const head = `# My capabilities

defaults: {fetch: {shallow: false}}
acf: 1 # version

capabilities:
  # Everyday tools
  - only: [claude, "codex"] # not on Pi
    source: 'path:${alpha}'

  # Kept for ${"a very long reason ".repeat(6).trim()}
  - source: "path:${gamma}"
`;
  const tail = "\n  # - source: path:/disabled\n";
  await writeText(manifest, head + tail);

  await run(scope, "add", `path:${beta}`, "--yes", "--no-apply");
  expect(await readText(manifest)).toBe(`${head}  - source: path:${beta}\n${tail}`);
  await run(scope, "update");
  await run(scope, "remove", "beta-cap");
  expect(await readText(manifest)).toBe(head + tail);
});

test("removing an entry keeps a comment block a blank line separates from it", async () => {
  const scope = await setup();
  const manifest = path.join(scope.agentsDir, "capabilities.yml");
  const source = (name: string) => `path:${path.join(scope.sourceRoot, name)}`;
  await writeText(
    manifest,
    `acf: 1\r\ncapabilities:\r\n- source: ${source("alpha")}\r\n\r\n# Section\r\n\r\n# about beta\r\n- source: ${source("beta")}\r\n`,
  );
  await run(scope, "update");
  await run(scope, "remove", "beta-cap");
  expect(await readText(manifest)).toBe(
    `acf: 1\r\ncapabilities:\r\n- source: ${source("alpha")}\r\n\r\n# Section\r\n`,
  );
});

test("narrowing an entry leaves its other keys as written", async () => {
  const scope = await setup();
  const manifest = path.join(scope.agentsDir, "capabilities.yml");
  const source = path.join(scope.sourceRoot, "collection");
  for (const name of ["one", "two", "three"]) {
    await writeText(
      path.join(source, "acf", name, "acf.yml"),
      `acf: 1\nname: ${name}\nversion: 1.0.0\n`,
    );
  }
  const text = (selectors: string, rename: string) => `acf: 1
capabilities:
  - capabilities:
${selectors}    source: "path:${source}" # shared
    # names
    rename:
${rename}`;
  await writeText(
    manifest,
    text(
      `      - "one" # first\n      - two\n      - 'three' # third\n`,
      `      one: uno # italian\n      two: due\n`,
    ),
  );
  await run(scope, "update");
  await run(scope, "remove", "due");
  expect(await readText(manifest)).toBe(
    text(`      - "one" # first\n      - 'three' # third\n`, `      one: uno # italian\n`),
  );
});

test("remove refuses to drop an entry another one refers to, changing nothing", async () => {
  const scope = await setup();
  const manifest = path.join(scope.agentsDir, "capabilities.yml");
  const source = (name: string) => `path:${path.join(scope.sourceRoot, name)}`;
  const text = `acf: 1\ncapabilities:\n  - source: ${source("alpha")}\n    only: &hosts [claude]\n  - source: ${source("beta")}\n    only: *hosts\n`;
  await writeText(manifest, text);
  await run(scope, "update", "--no-apply");
  const flags = ["--cwd", scope.cwd, "--scope", "project"];
  const result = await runCaplet(scope, ["remove", "alpha-cap", ...flags]);
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain("Unresolved alias");
  expect(await readText(manifest)).toBe(text);
});

test("removing an entry keeps the comments a blank line separates from it", async () => {
  const scope = await setup();
  const manifest = path.join(scope.agentsDir, "capabilities.yml");
  await writeText(
    path.join(scope.sourceRoot, "gamma", "acf.yml"),
    "acf: 1\nname: gamma\nversion: 1.0.0\n",
  );
  const entry = (name: string) => `  - source: path:${path.join(scope.sourceRoot, name)}\n`;
  const head = "acf: 1\ncapabilities:\n";
  const heading = "\n  # == work tools ==\n";
  const cases: Array<{ text: string; removed: string; left: string }> = [
    {
      text: `${head}${entry("alpha")}${heading}\n${entry("beta")}${entry("gamma")}`,
      removed: "beta-cap",
      left: `${head}${entry("alpha")}${heading}\n${entry("gamma")}`,
    },
    {
      text: `${head}${entry("alpha")}${heading}\n  # about beta\n${entry("beta")}${entry("gamma")}`,
      removed: "beta-cap",
      left: `${head}${entry("alpha")}${heading}\n${entry("gamma")}`,
    },
    {
      text: `${head}${entry("alpha")}${heading}\n${entry("beta")}`,
      removed: "beta-cap",
      left: `${head}${entry("alpha")}${heading}`,
    },
    {
      text: `${head}${entry("alpha")}${heading}\n${entry("beta")}\n  # the end\n`,
      removed: "beta-cap",
      left: `${head}${entry("alpha")}${heading}\n  # the end\n`,
    },
    {
      text: `${head}${entry("alpha")}${heading}\n${entry("beta")}`,
      removed: "alpha-cap",
      left: `${head}  # == work tools ==\n\n${entry("beta")}`,
    },
    {
      text: `${head}${entry("alpha")}\n    # indented\n\n${entry("beta")}`,
      removed: "alpha-cap",
      left: `${head}  # indented\n\n${entry("beta")}`,
    },
    {
      text: `${head}${entry("alpha")}\n    # indented\n\n${entry("beta")}${entry("gamma")}`,
      removed: "gamma",
      left: `${head}${entry("alpha")}\n    # indented\n\n${entry("beta")}`,
    },
    {
      text: `${head}${entry("alpha")}${entry("beta")}\n    # indented\n`,
      removed: "beta-cap",
      left: `${head}${entry("alpha")}\n  # indented\n`,
    },
  ];
  for (const { text, removed, left } of cases) {
    await writeText(manifest, text);
    await run(scope, "update", "--no-apply");
    await run(scope, "remove", removed);
    expect(await readText(manifest)).toBe(left);
  }
});
