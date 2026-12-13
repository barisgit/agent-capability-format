import { expect, test } from "bun:test";
import { baseManifest, cleanup, codes, readTempCapability } from "./helpers";

test("MCP stdio requires command", async () => {
  const { cap, dir } = await readTempCapability({
    "acf.yml": baseManifest,
    "mcp/mcp.yml": "servers:\n  - name: fs\n    transport: stdio\n",
  });
  try {
    expect(codes(cap)).toContain("acf.mcp.transport.missing-command");
  } finally {
    await cleanup(dir);
  }
});

test("MCP http and sse require url", async () => {
  const { cap, dir } = await readTempCapability({
    "acf.yml": baseManifest,
    "mcp/mcp.yml":
      "servers:\n  - name: http-server\n    transport: http\n  - name: sse-server\n    transport: sse\n",
  });
  try {
    expect(codes(cap).filter((code) => code === "acf.mcp.transport.missing-url").length).toBe(2);
  } finally {
    await cleanup(dir);
  }
});

test("an unknown target id in a family-level server block names the target", async () => {
  for (const [block, id] of [
    ["  nope:\n    servers: []\n", "nope"],
    [
      "  codex:\n    servers:\n      - name: one\n        transport: stdio\n        command: node\n        only: [ghost]\n",
      "ghost",
    ],
  ]) {
    const { cap, dir } = await readTempCapability({
      "acf.yml": baseManifest,
      "mcp/mcp.yml": `servers: []\ntargets:\n${block}`,
    });
    try {
      expect(
        cap.diagnostics
          .filter((d) => d.code === "acf.target.unknown-id")
          .map((d) => [d.family, d.targetId]),
      ).toEqual([["mcp", id]]);
    } finally {
      await cleanup(dir);
    }
  }
});

test("an MCP file under another name is reported, not silently ignored", async () => {
  const { cap, dir } = await readTempCapability({
    "acf.yml": baseManifest,
    "mcp/executor.yml":
      "servers:\n  - name: executor\n    transport: http\n    url: https://x.test/mcp\n",
  });
  try {
    expect(cap.mcp).toBeUndefined();
    expect(cap.diagnostics).toMatchObject([
      {
        severity: "warn",
        code: "acf.mcp.unknown-file",
        message: "mcp/executor.yml is not read; MCP servers belong in mcp/mcp.yml",
      },
    ]);
  } finally {
    await cleanup(dir);
  }
});

test("other files beside mcp/mcp.yml, such as server scripts, are not reported", async () => {
  const { cap, dir } = await readTempCapability({
    "acf.yml": baseManifest,
    "mcp/mcp.yml": "servers:\n  - name: fs\n    transport: stdio\n    command: node\n",
    "mcp/server.js": "",
  });
  try {
    expect(codes(cap)).toEqual([]);
  } finally {
    await cleanup(dir);
  }
});

test("server policy fields are read; an empty allowlist and a non-integer timeout are not", async () => {
  const server = "servers:\n  - name: search\n    transport: stdio\n    command: search-server\n";
  const valid = await readTempCapability({
    "acf.yml": baseManifest,
    "mcp/mcp.yml": `${server}    enabled: false\n    tools: { enabled: [search], disabled: [delete], promoted: [search] }\n    timeouts: { startupMs: 15000, toolMs: 500 }\n`,
  });
  try {
    expect(codes(valid.cap)).toEqual([]);
    expect(valid.cap.mcp?.servers[0]).toMatchObject({
      enabled: false,
      tools: { enabled: ["search"], disabled: ["delete"], promoted: ["search"] },
      timeouts: { startupMs: 15000, toolMs: 500 },
    });
  } finally {
    await cleanup(valid.dir);
  }
  for (const policy of [
    "    tools: { enabled: [] }\n",
    "    timeouts: { toolMs: 1.5 }\n",
    "    timeouts: { startupMs: 0 }\n",
    "    tools: { include: [search] }\n",
  ]) {
    const { cap, dir } = await readTempCapability({
      "acf.yml": baseManifest,
      "mcp/mcp.yml": `${server}${policy}`,
    });
    try {
      expect({ policy, servers: cap.mcp?.servers.length ?? 0 }).toEqual({ policy, servers: 0 });
      expect(codes(cap).length).toBeGreaterThan(0);
    } finally {
      await cleanup(dir);
    }
  }
});
