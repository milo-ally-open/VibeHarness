import { expect, test } from "bun:test";
import { createNumericToolProgram } from "./numeric-tool-program.js";

test("numeric ToolProgram validates bounds and commits one owned setting", async () => {
  const target = createNumericToolProgram({
    toolId: "glob",
    operation: "set_result_limit",
    setting: "maxResults",
    initialValue: 100,
    minimum: 1,
    maximum: 500,
    constraints: ["The cap is bounded."],
  });
  const candidate = await Promise.resolve(target.program.propose({
    operation: "set_result_limit",
    value: 25,
  }));

  expect(target.program.describe()).toMatchObject({
    toolId: "glob",
    version: "1",
    capabilities: ["set_result_limit"],
  });
  expect(await target.program.validate(candidate)).toEqual({ valid: true, issues: [] });
  target.commitCandidate(candidate);
  expect(target.value()).toBe(25);
  expect(target.program.inspect()).toEqual({ version: "2", maxResults: 25 });
  expect((await target.program.validate(candidate)).valid).toBe(false);
});

test("numeric ToolProgram rejects malformed operations and unsafe bounds", () => {
  const target = createNumericToolProgram({
    toolId: "grep",
    operation: "set_match_limit",
    setting: "maxMatches",
    initialValue: 50,
    minimum: 1,
    maximum: 500,
    constraints: [],
  });

  expect(() => target.program.propose({ operation: "other", value: 10 })).toThrow();
  expect(() => target.program.propose({ operation: "set_match_limit", value: 501 })).toThrow();
  expect(() => createNumericToolProgram({
    toolId: "bad",
    operation: "set_limit",
    setting: "limit",
    initialValue: 0,
    minimum: 1,
    maximum: 10,
    constraints: [],
  })).toThrow(RangeError);
});
