import { expect, test } from "bun:test";
import { extractMarkedBlock, removeMarkedBlock, replaceMarkedBlock } from "../src/common/markers";

const name = "mcp_servers.a";
const begin = `# acf:begin ${name}`;
const end = `# acf:end ${name}`;
const own = '[mcp_servers.a]\ncommand = "a"';
const next = '[mcp_servers.a]\ncommand = "new"';
/** Tables and comments others put into caplet's region, as Codex and an editor write them. */
const foreign =
  '\n# my server\n[mcp_servers.mine]\ncommand = "m" # why\nargs = [\n  "x", # one\n  "[y]",\n]\n\n[features]\nnotes = """\n# acf:end mcp_servers.a\n[mcp_servers.a]\n"""\n\n# trailing note\n';

test("content of others inside a region survives every edit byte for byte", () => {
  const text = `model = "x"\n\n${begin}\n${own}\n${foreign}${end}\n\n[last]\nk = 1\n`;

  expect(extractMarkedBlock(text, name)).toBe(own);
  expect(replaceMarkedBlock(text, name, own)).toBe(text);
  const updated = replaceMarkedBlock(text, name, next);
  expect(updated).toBe(`model = "x"\n\n${begin}\n${next}\n${end}\n${foreign}\n[last]\nk = 1\n`);
  expect(replaceMarkedBlock(updated, name, next)).toBe(updated);
  expect(removeMarkedBlock(text, name)).toBe(`model = "x"\n${foreign}\n[last]\nk = 1\n`);
});

test("content of others before the server's table stays before it", () => {
  const text = `[top]\n${begin}\nk = 1\n# note\n[x]\nk = 2\n${own}\n${end}\n`;

  expect(replaceMarkedBlock(text, name, next)).toBe(
    `[top]\nk = 1\n# note\n[x]\nk = 2\n${begin}\n${next}\n${end}\n`,
  );
  expect(removeMarkedBlock(text, name)).toBe("[top]\nk = 1\n# note\n[x]\nk = 2\n");
});

test("a region without its end marker ends with the server's own tables", () => {
  const text = `${begin}\n${own}\n${foreign}`;

  expect(extractMarkedBlock(text, name)).toBe(own);
  expect(replaceMarkedBlock(text, name, own)).toBe(`${begin}\n${own}\n${end}\n${foreign}`);
  expect(removeMarkedBlock(text, name)).toBe(foreign.slice(1));
});

test("an end marker alone claims no table", () => {
  const text = `[mcp_servers.a]\ncommand = "user"\n${end}\n\n[x]\n`;

  expect(extractMarkedBlock(text, name)).toBeNull();
  expect(removeMarkedBlock(text, name)).toBe('[mcp_servers.a]\ncommand = "user"\n\n[x]\n');
});

test("a begin marker does not claim a table further down", () => {
  const user = '\n[x]\nk = 1\n\n[mcp_servers.a]\ncommand = "user"\n';

  expect(extractMarkedBlock(`${begin}\n${user}`, name)).toBe("");
  expect(removeMarkedBlock(`${begin}\n${user}`, name)).toBe(user.slice(1));
});

test("the server's sub-tables count as its content wherever they are", () => {
  const tools = '[mcp_servers.a.tools.t]\napproval_mode = "approve"';
  const inside = `${begin}\n${own}\n\n# asked\n${tools}\n${end}\n`;
  const outside = `${begin}\n${own}\n${end}\n\n[x]\n\n${tools}\n`;

  expect(extractMarkedBlock(inside, name)).toBe(`${own}\n\n# asked\n${tools}`);
  expect(removeMarkedBlock(inside, name)).toBe("");
  expect(extractMarkedBlock(outside, name)).toBe(`${own}\n\n${tools}`);
});

test("an unterminated value does not extend the region over the rest of the file", () => {
  for (const broken of ['args = ["x"', "notes = '''x", 'command = "x']) {
    const text = `${begin}\n[mcp_servers.a]\n${broken}\n\n[mine]\nk = 1\n`;
    expect(removeMarkedBlock(text, name)).toBe("[mine]\nk = 1\n");
  }
});
