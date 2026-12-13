import { expect } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathWithoutClaude } from "./support/claude-path.js";

export type TestScope = {
  dir: string;
  home: string;
  cwd: string;
  agentsDir: string;
  sourceRoot: string;
  bin: string;
};

export type RunResult = { exitCode: number; stdout: string; stderr: string };

export async function makeScope(): Promise<TestScope> {
  const dir = await mkdtemp(path.join(tmpdir(), "caplet-test-"));
  const home = path.join(dir, "home");
  const cwd = path.join(dir, "project");
  const agentsDir = path.join(cwd, ".agents");
  const sourceRoot = path.join(dir, "sources");
  await mkdir(agentsDir, { recursive: true });
  await mkdir(path.join(home, ".agents"), { recursive: true });
  await writeCapability(
    path.join(sourceRoot, "alpha"),
    "alpha-cap",
    "Alpha guidance",
    "alpha-server",
  );
  await writeCapability(path.join(sourceRoot, "beta"), "beta-cap", "Beta guidance", "beta-server");
  await writeFile(
    path.join(agentsDir, "capabilities.yml"),
    `acf: 1\ncapabilities:\n  - source: path:${path.join(sourceRoot, "alpha")}\n  - source: path:${path.join(sourceRoot, "beta")}\n`,
    "utf8",
  );
  return { dir, home, cwd, agentsDir, sourceRoot, bin: path.resolve("src/bin.ts") };
}

export async function cleanup(scope: TestScope): Promise<void> {
  await rm(scope.dir, { recursive: true, force: true });
}

/**
 * Runs caplet as a subprocess with `HOME` and Claude's configuration directory in the scope's
 * home. `claude` is missing from `PATH` unless `env` supplies one (see `claudeShim`), so no
 * test reaches the real Claude Code or reads its settings.
 */
export async function runCaplet(
  scope: TestScope,
  args: string[],
  env: Record<string, string> = {},
  cwd: string = path.resolve("../.."),
): Promise<RunResult> {
  const proc = Bun.spawn([process.execPath, scope.bin, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: capletEnv(scope, env),
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

/**
 * Runs caplet like {@link runCaplet} but on a pseudo-terminal, typing `answer` and Enter at the
 * first `[y/N]` prompt. `output` is everything the terminal showed, stdout and stderr together.
 */
export async function runCapletInTerminal(
  scope: TestScope,
  args: string[],
  answer: string,
): Promise<{ exitCode: number; output: string }> {
  let output = "";
  let answered = false;
  const decoder = new TextDecoder();
  const proc = Bun.spawn([process.execPath, scope.bin, ...args], {
    cwd: path.resolve("../.."),
    env: capletEnv(scope, {}),
    terminal: {
      data(terminal, data) {
        output += decoder.decode(data);
        if (!answered && output.includes("[y/N]")) {
          answered = true;
          terminal.write(`${answer}\r`);
        }
      },
    },
  });
  const exitCode = await proc.exited;
  proc.terminal?.close();
  return { exitCode, output };
}

function capletEnv(
  scope: TestScope,
  env: Record<string, string>,
): Record<string, string | undefined> {
  return {
    ...process.env,
    HOME: scope.home,
    USERPROFILE: scope.home,
    CLAUDE_CONFIG_DIR: path.join(scope.home, ".claude"),
    // Git and the hosts read XDG locations; keep them inside the test home too. The cache
    // stays where Bun expects it, so tests that scan the home skip only `.bun/`.
    XDG_CONFIG_HOME: path.join(scope.home, ".config"),
    XDG_DATA_HOME: path.join(scope.home, ".local", "share"),
    XDG_STATE_HOME: path.join(scope.home, ".local", "state"),
    PATH: pathWithoutClaude(),
    ...env,
  };
}

export async function fetchProject(scope: TestScope): Promise<void> {
  const result = await runCaplet(scope, [
    "update",
    "--no-apply",
    "--cwd",
    scope.cwd,
    "--scope",
    "project",
  ]);
  expect(result.exitCode).toBe(0);
}

export async function applyProject(
  scope: TestScope,
  env: Record<string, string> = {},
): Promise<RunResult> {
  return await runCaplet(
    scope,
    ["apply", "--cwd", scope.cwd, "--scope", "project", "--target", "claude"],
    env,
  );
}

/**
 * Opts Claude into the shared `.agents/skills` root, which a Claude-only selection does not
 * write by default, for tests about shared-root bookkeeping. The shared root belongs to loose
 * output: a Claude plugin carries its skills inside its package.
 */
export async function forceCanonicalSkills(scope: TestScope): Promise<void> {
  await writeText(
    path.join(scope.agentsDir, "caplet.yml"),
    "targets:\n  claude:\n    carrier: loose\n    skills:\n      canonical: true\n",
  );
}

export async function readText(filePath: string): Promise<string> {
  return await readFile(filePath, "utf8");
}

export async function writeText(filePath: string, text: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, text, "utf8");
}

/**
 * Writes a capability whose agent and instruction are limited to the targets that read them
 * (SPEC.md §22.4), so it installs on every target without a refusal.
 */
async function writeCapability(
  root: string,
  name: string,
  instruction: string,
  serverName: string,
): Promise<void> {
  await mkdir(path.join(root, "instructions"), { recursive: true });
  await mkdir(path.join(root, "mcp"), { recursive: true });
  await mkdir(path.join(root, "agents"), { recursive: true });
  await writeFile(
    path.join(root, "acf.yml"),
    `acf: 1\nname: ${name}\nversion: 1.0.0\ndescription: ${name}\n`,
    "utf8",
  );
  const instructionName = name === "alpha-cap" ? "always" : `${name}-always`;
  await writeFile(
    path.join(root, "instructions", `${instructionName}.md`),
    `---\nname: ${instructionName}\ndescription: Always ${name}\nactivation: always\nonly: [claude]\n---\n${instruction}\n`,
    "utf8",
  );
  await writeFile(
    path.join(root, "mcp", "mcp.yml"),
    `servers:\n  - name: ${serverName}\n    transport: stdio\n    command: node\n    args: [server.js]\n`,
    "utf8",
  );
  const helperName = `${name.replaceAll("-cap", "")}-helper`;
  await writeFile(
    path.join(root, "agents", `${helperName}.md`),
    `---\nname: ${helperName}\ndescription: Helper ${name}\nonly: [claude, opencode]\n---\nHelp for ${name}.\n`,
    "utf8",
  );
}
