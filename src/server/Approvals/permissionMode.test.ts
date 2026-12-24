import { expect, test } from "bun:test";
import { sessionToolPermissionMode } from "./permissionMode.js";

test("defaults a child session to ask even when the parent has full access", () => {
  const modes = new Map([ ["parent-session", "full" as const] ]);
  expect(sessionToolPermissionMode("child-session", modes)).toBe("ask");
});

test("uses an explicit child permission mode and preserves the parent's own mode", () => {
  const modes = new Map([
    ["parent-session", "full" as const],
    ["child-session", "auto" as const],
  ]);
  expect(sessionToolPermissionMode("child-session", modes)).toBe("auto");
  expect(sessionToolPermissionMode("parent-session", modes)).toBe("full");
});
