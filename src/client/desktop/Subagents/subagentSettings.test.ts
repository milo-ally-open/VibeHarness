import { expect, test } from "bun:test";
import { resolveSubagentPermissionMode } from "./subagentSettings.js";

test("child permission defaults to the current parent permission", () => {
  for (const mode of ["read-only", "ask", "auto", "full"] as const) {
    expect(resolveSubagentPermissionMode(undefined, mode)).toBe(mode);
  }
});

test("an explicit child permission overrides the parent", () => {
  expect(resolveSubagentPermissionMode("read-only", "full")).toBe("read-only");
  expect(resolveSubagentPermissionMode("full", "ask")).toBe("full");
});
