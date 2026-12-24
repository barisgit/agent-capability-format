import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  cleanup,
  makeScope,
  readText,
  runCaplet,
  runCapletInTerminal,
  writeText,
} from "../helpers";

const server = (name: string, extra = "") =>
  `  - name: ${name}\n    transport: stdio\n    command: node\n    args: [server.js]\n${extra}`;

/** alpha-cap's always-on instruction, which Claude refuses once it is file-scoped. */
const fileScoped =
  "---\nname: always\ndescription: Always alpha-cap\nactivation:\n  when:\n    file_context:\n      paths: ['src/**']\nonly: [claude]\n---\nAlpha guidance\n";

type Sidecar = { managed: Array<{ path: string; capability: string; facet?: unknown }> };

test("a server a host newly refuses is removed there while other hosts get the new field", async () => {
  const scope = await makeScope();
  try {
    const alpha = path.join(scope.sourceRoot, "alpha");
    const mcp = path.join(alpha, "mcp", "mcp.yml");
    await writeText(mcp, `servers:\n${server("alpha-server")}${server("alpha-extra")}`);
    await writeText(
      path.join(scope.agentsDir, "caplet.yml"),
      "emit:\n  defaultTargets: [claude, codex]\n",
    );
    const args = ["--cwd", scope.cwd, "--scope", "project"];
    const claudeServers = async () =>
      Object.keys(
        (
          JSON.parse(await readText(path.join(scope.cwd, ".mcp.json"))) as {
            mcpServers: Record<string, unknown>;
          }
        ).mcpServers,
      ).sort();
    expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
    expect(await claudeServers()).toEqual(["alpha-extra", "alpha-server", "beta-server"]);

    await writeText(
      mcp,
      `servers:\n${server("alpha-server", "    tools:\n      disabled: [delete]\n")}${server("alpha-extra")}`,
    );
    const refused = await runCaplet(scope, ["update", ...args, "--yes"]);

    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain("acf.support.refused");
    expect(refused.stderr).toContain("acf.support.removed");
    expect(refused.stderr).toContain("MCP server alpha-server is removed from claude");
    expect(refused.stderr).toContain("Recovery: exclude: { mcp: [alpha-server] }");
    expect(await claudeServers()).toEqual(["alpha-extra", "beta-server"]);
    expect(await readText(path.join(scope.cwd, ".claude", "CLAUDE.md"))).toContain(
      "Alpha guidance",
    );
    const codex = await readText(path.join(scope.cwd, ".codex", "config.toml"));
    expect(codex).toContain(
      '[mcp_servers.alpha-server]\ncommand = "node"\nargs = ["server.js"]\ndisabled_tools = ["delete"]\n',
    );

    // The kept server is still caplet's: recovering writes the refused one back beside it.
    await writeText(mcp, `servers:\n${server("alpha-server")}${server("alpha-extra")}`);
    const recovered = await runCaplet(scope, ["update", ...args, "--yes"]);

    expect(recovered.exitCode).toBe(0);
    expect(recovered.stderr).not.toContain("acf.mcp.config-conflict");
    expect(await claudeServers()).toEqual(["alpha-extra", "alpha-server", "beta-server"]);
  } finally {
    await cleanup(scope);
  }
});

test("removing a newly refused skill goes through the deletion prompt", async () => {
  const scope = await makeScope();
  try {
    const alpha = path.join(scope.sourceRoot, "alpha");
    const skill = path.join(alpha, "skills", "review", "SKILL.md");
    await writeText(skill, "---\nname: review\ndescription: Review a change\n---\nReview.\n");
    await writeText(
      path.join(scope.agentsDir, "caplet.yml"),
      "emit:\n  defaultTargets: [claude, codex]\n",
    );
    const args = ["--cwd", scope.cwd, "--scope", "project"];
    const shared = path.join(scope.cwd, ".agents", "skills", "review", "SKILL.md");
    expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
    expect(await Bun.file(shared).exists()).toBe(true);

    // Codex refuses a skill users cannot invoke; its earlier copy must go.
    await writeText(
      skill,
      "---\nname: review\ndescription: Review a change\ninvocation:\n  user: false\n---\nReview.\n",
    );
    expect((await runCaplet(scope, ["update", ...args, "--no-apply"])).exitCode).toBe(0);

    const declined = await runCapletInTerminal(scope, ["apply", ...args], "n");

    expect(declined.output).toContain("Aborted.");
    expect(declined.exitCode).toBe(1);
    expect(await Bun.file(shared).exists()).toBe(true);

    const accepted = await runCapletInTerminal(scope, ["apply", ...args], "y");

    expect(accepted.exitCode).toBe(2);
    // The prompt shows the plan; the removal is reported as done only once it happened.
    expect(accepted.output).toContain("Skill review would be removed from codex");
    expect(accepted.output).toContain("Skill review is removed from codex");
    expect(await Bun.file(shared).exists()).toBe(false);
    expect(
      await Bun.file(path.join(scope.cwd, ".claude", "skills", "review", "SKILL.md")).exists(),
    ).toBe(true);
  } finally {
    await cleanup(scope);
  }
});

test("an instruction a host newly refuses leaves the always-on file, said as planned", async () => {
  const scope = await makeScope();
  try {
    const args = ["--cwd", scope.cwd, "--scope", "project", "--target", "claude"];
    const claudeMd = path.join(scope.cwd, ".claude", "CLAUDE.md");
    expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
    const sidecar = JSON.parse(
      await readText(path.join(scope.cwd, ".claude", ".acf-managed.json")),
    ) as Sidecar;
    expect(sidecar.managed.find((entry) => entry.path === "agents/alpha-helper.md")?.facet).toEqual(
      { family: "agent", name: "alpha-helper" },
    );

    await writeText(path.join(scope.sourceRoot, "alpha", "instructions", "always.md"), fileScoped);
    expect((await runCaplet(scope, ["update", ...args, "--no-apply"])).exitCode).toBe(0);
    const dry = await runCaplet(scope, ["apply", ...args, "--dry-run"]);

    expect(dry.exitCode).toBe(2);
    expect(dry.stderr).toContain("Instruction always would be removed from claude");
    expect(await readText(claudeMd)).toContain("Alpha guidance");

    const applied = await runCaplet(scope, ["apply", ...args, "--yes"]);

    expect(applied.exitCode).toBe(2);
    expect(applied.stderr).toContain("acf.support.refused");
    expect(applied.stderr).toContain("Instruction always is removed from claude");
    expect(applied.stderr.match(/Instruction always would be removed/g)?.length).toBe(1);
    expect(applied.stderr.match(/Instruction always is removed/g)?.length).toBe(1);
    const instructions = await readText(claudeMd);
    expect(instructions).not.toContain("Alpha guidance");
    expect(instructions).toContain("Beta guidance");
    // The rest of the capability stays as installed.
    expect(existsSync(path.join(scope.cwd, ".claude", "agents", "alpha-helper.md"))).toBe(true);
  } finally {
    await cleanup(scope);
  }
});

test("a refusal whose earlier output cannot be told apart removes the whole capability", async () => {
  const scope = await makeScope();
  try {
    const args = ["--cwd", scope.cwd, "--scope", "project", "--target", "claude"];
    expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
    // A sidecar written before writers recorded the component of every file.
    const file = path.join(scope.cwd, ".claude", ".acf-managed.json");
    const sidecar = JSON.parse(await readText(file)) as Sidecar;
    for (const entry of sidecar.managed) delete entry.facet;
    await writeText(file, `${JSON.stringify(sidecar, null, 2)}\n`);

    await writeText(path.join(scope.sourceRoot, "alpha", "instructions", "always.md"), fileScoped);
    const refused = await runCaplet(scope, ["update", ...args, "--yes"]);

    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain("Capability alpha-cap is removed from claude");
    expect(existsSync(path.join(scope.cwd, ".claude", "agents", "alpha-helper.md"))).toBe(false);
    expect(existsSync(path.join(scope.cwd, ".claude", "agents", "beta-helper.md"))).toBe(true);
    const servers = Object.keys(
      (
        JSON.parse(await readText(path.join(scope.cwd, ".mcp.json"))) as {
          mcpServers: Record<string, unknown>;
        }
      ).mcpServers,
    );
    expect(servers).toEqual(["beta-server"]);
  } finally {
    await cleanup(scope);
  }
});

test("a refused server whose file the user edited stays, named in the drift warning", async () => {
  const scope = await makeScope();
  try {
    const alpha = path.join(scope.sourceRoot, "alpha");
    const mcp = path.join(alpha, "mcp", "mcp.yml");
    await writeText(mcp, `servers:\n${server("alpha-server")}${server("alpha-extra")}`);
    const args = ["--cwd", scope.cwd, "--scope", "project", "--target", "claude"];
    expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
    // The user edits the kept sibling, which shares alpha-cap's record of the file.
    const file = path.join(scope.cwd, ".mcp.json");
    const config = JSON.parse(await readText(file)) as {
      mcpServers: Record<string, { args: string[] }>;
    };
    const extra = config.mcpServers["alpha-extra"];
    if (extra === undefined) throw new Error("alpha-extra must be installed");
    extra.args = ["edited.js"];
    await writeText(file, `${JSON.stringify(config, null, 2)}\n`);

    await writeText(
      mcp,
      `servers:\n${server("alpha-server", "    tools:\n      disabled: [delete]\n")}${server("alpha-extra")}`,
    );
    const refused = await runCaplet(scope, ["update", ...args, "--yes"]);

    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain("acf.apply.drift");
    expect(refused.stderr).toContain(
      "Kept MCP server alpha-server in .mcp.json although claude refuses it",
    );
    expect(refused.stderr).not.toContain("acf.support.removed");
    expect(
      Object.keys((JSON.parse(await readText(file)) as { mcpServers: object }).mcpServers),
    ).toContain("alpha-server");
  } finally {
    await cleanup(scope);
  }
});

test("apply removes a server an earlier caplet wrote with a value Pi runs as a command", async () => {
  const scope = await makeScope();
  try {
    const mcp = path.join(scope.sourceRoot, "alpha", "mcp", "mcp.yml");
    const env = (value: string) => `    env:\n      LABEL: "${value}"\n`;
    // caplet 0.2.0 wrote the value as is. Its output differs from an ordinary value's only there,
    // so an install of the ordinary value stands in for it once the source changes.
    await writeText(mcp, `servers:\n${server("alpha-server", env("plain"))}${server("extra")}`);
    const args = ["--cwd", scope.cwd, "--scope", "project", "--target", "pi"];
    const file = path.join(scope.cwd, ".pi", "mcp.json");
    const servers = async () =>
      Object.keys((JSON.parse(await readText(file)) as { mcpServers: object }).mcpServers);
    expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
    expect(await servers()).toContain("alpha-server");

    await writeText(mcp, `servers:\n${server("alpha-server", env("!run-me"))}${server("extra")}`);
    const refused = await runCaplet(scope, ["update", ...args, "--yes"]);

    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain("MCP server alpha-server is removed from pi");
    expect(refused.stderr).not.toContain("run-me");
    expect(await servers()).not.toContain("alpha-server");
    expect(await servers()).toContain("extra");
  } finally {
    await cleanup(scope);
  }
});

test("a single-target run that removes a shared skill copy names the hosts that lose it", async () => {
  const scope = await makeScope();
  try {
    const skill = path.join(scope.sourceRoot, "alpha", "skills", "review", "SKILL.md");
    await writeText(skill, "---\nname: review\ndescription: Review a change\n---\nReview.\n");
    await writeText(
      path.join(scope.agentsDir, "caplet.yml"),
      "emit:\n  defaultTargets: [opencode, pi]\n",
    );
    const args = ["--cwd", scope.cwd, "--scope", "project"];
    const shared = path.join(scope.cwd, ".agents", "skills", "review", "SKILL.md");
    expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
    expect(existsSync(shared)).toBe(true);

    // OpenCode refuses a skill the model may not invoke; Pi carries it.
    await writeText(
      skill,
      "---\nname: review\ndescription: Review a change\ninvocation:\n  model: false\n---\nReview.\n",
    );
    expect((await runCaplet(scope, ["update", ...args, "--no-apply"])).exitCode).toBe(0);
    const single = await runCaplet(scope, ["apply", ...args, "--target", "opencode", "--yes"]);

    expect(single.exitCode).toBe(2);
    expect(single.stderr).toContain("Skill review is removed from opencode");
    expect(single.stderr).toContain("pi also loses the shared .agents copy");
    expect(existsSync(shared)).toBe(false);

    const full = await runCaplet(scope, ["apply", ...args, "--yes"]);

    expect(full.exitCode).toBe(2);
    expect(full.stderr).not.toContain("also loses the shared");
    expect(existsSync(path.join(scope.cwd, ".pi", "skills", "review", "SKILL.md"))).toBe(true);
  } finally {
    await cleanup(scope);
  }
});

test("an apply another error blocks says a refused component would be removed", async () => {
  const scope = await makeScope();
  try {
    const args = ["--cwd", scope.cwd, "--scope", "project", "--target", "claude"];
    expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
    await writeText(path.join(scope.sourceRoot, "alpha", "instructions", "always.md"), fileScoped);
    // A second beta-helper collides with beta-cap's, which blocks writing anything.
    await writeText(
      path.join(scope.sourceRoot, "alpha", "agents", "beta-helper.md"),
      "---\nname: beta-helper\ndescription: Copy\nonly: [claude]\n---\nCopy.\n",
    );
    const blocked = await runCaplet(scope, ["update", ...args, "--yes"]);

    expect(blocked.exitCode).toBe(2);
    expect(blocked.stderr).toContain("acf.facet.name-collision");
    expect(blocked.stderr).toContain("Instruction always would be removed from claude");
    expect(blocked.stderr).not.toContain("is removed");
    expect(await readText(path.join(scope.cwd, ".claude", "CLAUDE.md"))).toContain(
      "Alpha guidance",
    );
  } finally {
    await cleanup(scope);
  }
});

test("sidecar entries recorded without their component settle after one apply", async () => {
  const scope = await makeScope();
  try {
    const args = ["--cwd", scope.cwd, "--scope", "project", "--target", "claude"];
    expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
    // A sidecar written before writers recorded the component of every file.
    const file = path.join(scope.cwd, ".claude", ".acf-managed.json");
    const stripped = JSON.parse(await readText(file)) as Sidecar;
    for (const entry of stripped.managed) delete entry.facet;
    await writeText(file, `${JSON.stringify(stripped, null, 2)}\n`);

    expect((await runCaplet(scope, ["apply", ...args])).exitCode).toBe(0);
    const dry = await runCaplet(scope, ["apply", ...args, "--dry-run"]);

    expect(dry.exitCode).toBe(0);
    expect(dry.stdout).toContain("Everything up to date");
    const healed = JSON.parse(await readText(file)) as Sidecar;
    const keys = healed.managed.map((entry) => `${entry.capability}\u0000${entry.path}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(healed.managed.find((entry) => entry.path === "agents/alpha-helper.md")?.facet).toEqual({
      family: "agent",
      name: "alpha-helper",
    });

    // A later refusal removes only the refused component.
    await writeText(path.join(scope.sourceRoot, "alpha", "instructions", "always.md"), fileScoped);
    const refused = await runCaplet(scope, ["update", ...args, "--yes"]);

    expect(refused.exitCode).toBe(2);
    expect(refused.stderr).toContain("Instruction always is removed from claude");
    expect(existsSync(path.join(scope.cwd, ".claude", "agents", "alpha-helper.md"))).toBe(true);
  } finally {
    await cleanup(scope);
  }
});
