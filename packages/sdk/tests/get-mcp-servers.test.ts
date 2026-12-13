import { afterEach, expect, test } from "bun:test";
import { getMcpServers } from "../src";
import { cleanupFixtureScope, type FixtureScope, makeFixtureScope } from "./helpers";

let scopes: FixtureScope[] = [];
afterEach(async () => {
  await Promise.all(scopes.map((scope) => cleanupFixtureScope(scope)));
  scopes = [];
});

test("getMcpServers exposes enablement, tool filters, timeouts and promoted tools", async () => {
  const scope = await makeFixtureScope({ project: ["cap-a"] });
  scopes.push(scope);

  const servers = await getMcpServers({ target: "pi", cwd: scope.cwd, home: scope.home });
  expect(servers.find((server) => server.name === "cap-a-search")).toEqual({
    name: "cap-a-search",
    capability: "cap-a",
    scope: "project",
    transport: "http",
    url: "https://mcp.example.com/search",
    enabled: false,
    tools: { enabled: ["search", "fetch"], disabled: ["fetch"], promoted: ["search"] },
    timeouts: { startupMs: 15000, toolMs: 30000 },
  });
});
