import { expect, test } from "bun:test";
import { jsonEditProblem, mergeJson } from "../src/common/json-merge";

test("a pointer segment naming __proto__ addresses an own entry", () => {
  const merged = mergeJson(null, "/hooks/__proto__/0", "x");
  expect(Object.hasOwn(Object.prototype, "0")).toBe(false);
  expect(JSON.parse(merged)).toEqual(JSON.parse('{"hooks":{"__proto__":["x"]}}'));
});

test("an uneditable JSON file is named with the reason and position", () => {
  const problem = (text: string) => jsonEditProblem(text, ["/mcpServers/a"]);
  const invalid = (at: string) =>
    `it is not valid JSON at ${at} (comments and trailing commas are not supported yet)`;

  expect(problem('{\n  // x\n  "mcpServers": {}\n}')).toBe(invalid("line 2, column 3"));
  expect(problem('{\n  "mcpServers": {},\n}')).toBe(invalid("line 3, column 1"));
  expect(problem('{ "a": [1, 2,] }')).toBe(invalid("line 1, column 14"));
  expect(problem('{ "a": "b')).toBe(invalid("line 1, column 8"));
  expect(problem('{ "a": 1 } x')).toBe(invalid("line 1, column 12"));
  expect(problem('{ "a" 1 }')).toBe(invalid("line 1, column 7"));
  expect(problem('{ "a": tru }')).toBe(invalid("line 1, column 8"));
  expect(problem('{ "a": 1')).toBe(invalid("line 1, column 9"));
  expect(problem("[]")).toBe("its root is not an object (line 1, column 1)");
  for (const value of ['"text"', "null", "[]", "3"]) {
    expect(problem(`{"mcpServers": ${value}}`)).toBe(
      'the value of "mcpServers" is not an object (line 1, column 16)',
    );
  }
  expect(problem('{"mcpServers": {},\n "x": 1,\n "mcp\\u0053ervers": {}}')).toBe(
    'the key "mcpServers" appears twice (again at line 3, column 2)',
  );
  expect(problem('{"mcpServers": {"a": {}, "a": {}}}')).toBe(
    'the key "a" appears twice (again at line 1, column 26)',
  );
});

test("a JSON file whose way to the entry is clear is editable", () => {
  for (const text of [
    "",
    "{}",
    '{"mcpServers": {"a": 1, "b": {}, "b": {}}, "é\\n": [{}, [-1.5e3, true]]}',
    '{"x": {"mcpServers": 1}, "x": 2}',
  ]) {
    expect(jsonEditProblem(text, ["/mcpServers/a"])).toBeNull();
  }
  expect(jsonEditProblem('{"hooks": {"Stop": [1]}}', ["/hooks/Stop/0"])).toBeNull();
});
