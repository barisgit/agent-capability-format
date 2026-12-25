/** `caplet check` reads Claude's registration, so files alone never pass for an installed plugin. */
import { afterEach, expect, test } from "bun:test";
import { runCaplet, type TestScope } from "../helpers.js";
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
