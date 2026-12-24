import { expect, test } from "bun:test";
import { sessionToolPermissionMode, type HostPermissionMode } from "./permissionMode.js";

const parent = (id: string) => ({ child: "parent", grandchild: "child" })[id as "child" | "grandchild"];

test("children inherit the current parent permission through nested sessions", () => {
  const modes = new Map<string, HostPermissionMode>();
  expect(sessionToolPermissionMode("child", modes, parent)).toBe("ask");
  for (const mode of ["full", "auto", "read-only", "ask"] as const) {
    modes.set("parent", mode);
    expect(sessionToolPermissionMode("child", modes, parent)).toBe(mode);
    expect(sessionToolPermissionMode("grandchild", modes, parent)).toBe(mode);
  }
});

test("explicit overrides win and clearing one restores inheritance", () => {
  const modes = new Map<string, HostPermissionMode>([["parent", "full"], ["child", "auto"]]);
  expect(sessionToolPermissionMode("grandchild", modes, parent)).toBe("auto");
  modes.delete("child");
  expect(sessionToolPermissionMode("grandchild", modes, parent)).toBe("full");
});

test("invalid parent cycles safely fall back to ask", () => {
  expect(sessionToolPermissionMode("a", new Map(), (id) => id === "a" ? "b" : "a")).toBe("ask");
});
