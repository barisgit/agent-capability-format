/** `caplet check` reads Claude's registration, so files alone never pass for an installed plugin. */
import { afterEach, expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import path from "node:path";
import { runCaplet, type TestScope, writeText } from "../helpers.js";
import {
  applyWithoutCli,
  cleanupReviewScopes,
  INSTALL,
  NAME,
  READ,
  reviewScope,
  userArgs,
  userHost,
} from "../support/claude-review.js";
import { atVersion } from "../support/claude-scenario.js";

afterEach(cleanupReviewScopes);

const check = async (scope: TestScope, env: Record<string, string> = {}, ...extra: string[]) =>
  await runCaplet(scope, ["check", ...userArgs(scope), ...extra], env);

test("check is stale while Claude has not registered a plugin", async () => {
  const scope = await reviewScope("user");
  await applyWithoutCli(scope);
  const host = await userHost(scope, ["list-json-empty", "marketplace-list-json-empty"]);
  const human = await check(scope, host.env);
  expect(human.exitCode).toBe(1);
  expect(human.stdout).toContain(INSTALL);
  expect(human.stderr).toContain("2 Claude commands pending");
  expect(human.stderr).toContain("caplet apply");
  expect(await host.calls()).toEqual(READ);
});

test("check is stale while Claude serves another plugin version, and says so in --json", async () => {
  const scope = await reviewScope("user");
  await applyWithoutCli(scope);
  const host = await userHost(scope, ["list-json-installed", "marketplace-list-json"]);
  const result = await check(scope, host.env, "--json");
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({
    ok: false,
    result: "stale",
    pending: 0,
    claude: [
      {
        plugins: [{ name: NAME, action: "update" }],
        commands: expect.arrayContaining([
          expect.objectContaining({
            command: `claude plugin update ${NAME}@acf-user --scope user`,
            status: "not run",
          }),
        ]),
      },
    ],
  });
});

test("check passes when Claude has the generated version", async () => {
  const scope = await reviewScope("user");
  const version = await applyWithoutCli(scope);
  const host = await userHost(scope, [
    atVersion("list-json-installed", version),
    "marketplace-list-json",
  ]);
  const result = await check(scope, host.env);
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
});

test("check without the Claude CLI judges only the files", async () => {
  const scope = await reviewScope("user");
  await applyWithoutCli(scope);
  const result = await check(scope);
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
});

test("check does not start Claude when no plugin is involved", async () => {
  const scope = await reviewScope("user");
  const host = await userHost(scope, []);
  await runCaplet(scope, ["apply", ...userArgs(scope).slice(0, 4), "--target", "codex"]);
  const args = [...userArgs(scope).slice(0, 4), "--target", "codex"];
  expect((await runCaplet(scope, ["check", ...args], host.env)).exitCode).toBe(0);
  expect(await host.calls()).toEqual([]);
});

test("check, status and apply agree that unreadable Claude state is not pending work", async () => {
  const scope = await reviewScope("user");
  await writeText(
    path.join(scope.home, ".agents", "caplet.yml"),
    "emit:\n  defaultTargets: [claude]\ntargets:\n  claude:\n    carrier: plugin\n",
  );
  await applyWithoutCli(scope);
  const claude = path.join(scope.dir, "garbled", "claude");
  await writeText(claude, "#!/bin/sh\necho 'Update available'\n");
  await chmod(claude, 0o755);
  const env = { PATH: `${path.dirname(claude)}:/usr/bin:/bin` };
  const message = "Files are up to date, but Claude's plugin state could not be read";
  const commands = [["check"], ["status"], ["apply"], ["apply", "--dry-run"]];
  for (const command of commands) {
    const flags = command[0] === "status" ? userArgs(scope).slice(0, 4) : userArgs(scope);
    const human = await runCaplet(scope, [...command, ...flags], env);
    expect(human.exitCode).toBe(0);
    const text = human.stdout + human.stderr;
    expect(text).toContain("acf.claude.state-unreadable");
    expect(text).toContain(message);
    expect(text).not.toContain("pending");
    expect(text).not.toContain("would run");
    expect(text).not.toContain("Everything up to date");
    expect(text).not.toContain("Validation passed");
    const json = JSON.parse((await runCaplet(scope, [...command, ...flags, "--json"], env)).stdout);
    expect(json.claude).toMatchObject([{ stateRead: false, commands: [] }]);
    if (command[0] === "check") expect(json.result).toBe("host-unreadable");
  }
});
