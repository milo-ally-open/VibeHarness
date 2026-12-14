import { expect, test } from "bun:test";
import { parseCompleteToolArguments } from "./toolArguments.js";

test("parses complete object arguments and preserves structured values", () => {
  expect(parseCompleteToolArguments('{"path":"文件.ts","offset":3}')).toEqual({
    path: "文件.ts",
    offset: 3,
  });
});

test("does not treat partial JSON, arrays, or primitives as complete tool input", () => {
  expect(parseCompleteToolArguments('{"path":"src/')).toBeUndefined();
  expect(parseCompleteToolArguments("[1,2,3]")).toBeUndefined();
  expect(parseCompleteToolArguments("null")).toBeUndefined();
  expect(parseCompleteToolArguments('"text"')).toBeUndefined();
});
