/** A region between caplet's own markers proves ownership when the sidecar lost its record. */
import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import path from "node:path";
import { cleanup, makeScope, readText, runCaplet, writeText } from "../helpers";

test("apply records an unchanged marked region again, so remove deletes it", async () => {
  const scope = await makeScope();
  try {
    const codex = path.join(scope.cwd, ".codex");
    const config = path.join(codex, "config.toml");
    const project = ["--cwd", scope.cwd, "--scope", "project"];
    const args = [...project, "--target", "codex"];
    await writeText(config, 'model = "mine"\n');
    expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
    const before = await readText(config);
    // Without the sidecar the block is the only trace of ownership.
    await rm(path.join(codex, ".acf-managed.json"));
    await rm(path.join(codex, "ACF-MANAGED.md"));

    const check = await runCaplet(scope, ["check", ...args]);
    expect(check.exitCode).toBe(1);
    expect(check.stderr).toContain("acf.apply.unrecorded");
    expect(check.stderr).toContain("caplet apply");
    const status = await runCaplet(scope, ["status", ...project]);
    expect(status.stderr).toContain("acf.apply.unrecorded");
    expect(status.stdout).toContain("pending");

    expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
    expect(await readText(config)).toBe(before);
    const settled = await runCaplet(scope, ["check", ...args]);
    expect(settled.stderr).toBe("");
    expect(settled.exitCode).toBe(0);

    expect((await runCaplet(scope, ["remove", "alpha-cap", ...args])).exitCode).toBe(0);
    const after = await readText(config);
    expect(after).not.toContain("alpha-server");
    expect(after).toContain("beta-server");
    expect(after).toContain('model = "mine"');
  } finally {
    await cleanup(scope);
  }
});
