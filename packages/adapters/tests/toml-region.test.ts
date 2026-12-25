import { expect, test } from "bun:test";
import { extractMarkedBlock, removeMarkedBlock, replaceMarkedBlock } from "../src/common/markers";
import { regionEditProblem } from "../src/common/uneditable";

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

const owns = [{ kind: "marker", name } as const];

test("a header names its table by value however it is written", () => {
  for (const header of [
    '[mcp_servers."\\U00000061"]',
    '[mcp_servers."\\u0061"]',
    '["mcp\\x5fservers".a]',
    "[ mcp_servers . 'a' ] # [mcp_servers.b]",
  ]) {
    const text = `${begin}\n${header}\ncommand = "old"\n${end}\n`;
    expect(regionEditProblem(text, owns)).toBeNull();
    expect(replaceMarkedBlock(text, name, next)).toBe(`${begin}\n${next}\n${end}\n`);
    expect(removeMarkedBlock(text, name)).toBe("");
  }
  const other = `${begin}\n${own}\n\n[mcp_servers."\\e\\"\\U0001F600"]\ncommand = "m"\n${end}\n`;
  expect(extractMarkedBlock(other, name)).toBe(own);
});

test("a line that is not TOML makes the file uneditable, inside and outside the region", () => {
  for (const [broken, column] of [
    ['[mcp_servers."\\q"]', 14],
    ['[mcp_servers."\\uD800"]', 14],
    ['[mcp_servers."\\U00110000"]', 14],
    ["[mcp_servers.é]", 14],
    ["[mcp_servers.a", 15],
    ["[mcp_servers.a] x", 17],
    ["[[mcp_servers.a]", 16],
    ['"\\z" = 1', 1],
    ["k", 2],
    ["k = ", 5],
    ["k = 1 2", 7],
    ["k = maybe", 5],
    ['k = "\\z"', 5],
    ['k = "x', 5],
    ["k = '''x", 5],
    ['k = ["x"', undefined],
    ["k = { a = 1", undefined],
    ["k = 1\u00a0", 6],
    ["# \u0000", 3],
    ["k = 1\rj = 2", 6],
  ] as const) {
    for (const text of [
      `${begin}\n${broken}\n${own}\n${end}\n`,
      `${begin}\n${own}\n${end}\n\n${broken}\n`,
    ]) {
      const line = text.slice(0, text.indexOf(`\n${broken}\n`) + 1).split("\n").length;
      const at = column === undefined ? "" : `line ${line}, column ${column}`;
      expect(regionEditProblem(text, owns)).toContain(`it is not valid TOML at ${at}`);
      expect(() => extractMarkedBlock(text, name)).toThrow("not valid TOML");
      expect(() => replaceMarkedBlock(text, name, next)).toThrow("not valid TOML");
      expect(() => removeMarkedBlock(text, name)).toThrow("not valid TOML");
    }
  }
});

test("every kind of TOML value is read to its end", () => {
  const values = [
    "0",
    "-1_000",
    "0xdead_BEEF",
    "0o17",
    "0b1_0",
    "3.14",
    "-2.5e-3",
    "1e+21",
    "+inf",
    "nan",
    "true",
    "1979-05-27",
    "1979-05-27 07:32:00.5Z",
    "1979-05-27T07:32-07:00",
    "07:32:00",
    "''",
    "'C:\\q'",
    '"\\b\\t\\n\\f\\r\\e\\"\\\\\\x00\\u00E9 # ]"',
    '""',
    '""""a""""',
    '"""\n[mcp_servers.a]\n\\\n  x ""\\" """',
    "''''[x]'''''",
    "[]",
    '[ 1, [ "]", ], # ]\n  { "a.b" = 1, c.d = [2] },\n]',
    "{}",
    '{ a = "}", b = { c = 1 } }',
    "{\n  a = 1, # }\n}",
  ];
  const lines = values.map((value, index) => `k${index} = ${value} # note`).join("\r\n");
  const text = `\ufeff${lines}\r\n${begin}\n${own}\n${end}`;

  expect(regionEditProblem(text, owns)).toBeNull();
  expect(extractMarkedBlock(text, name)).toBe(own);
  expect(removeMarkedBlock(text, name)).toBe(`\ufeff${lines}\r\n`);
});
