import { expect, test } from "bun:test";
import { resolveSubagentPermissionMode } from "./subagentSettings.js";

test("child continuation defaults to ask instead of inheriting parent full access", () => {
  expect(resolveSubagentPermissionMode(undefined)).toBe("ask");
});

test("an explicit child permission choice is preserved", () => {
  expect(resolveSubagentPermissionMode("read-only")).toBe("read-only");
  expect(resolveSubagentPermissionMode("full")).toBe("full");
});
