import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionPermissionStore } from "./sessionPermissionStore.js";
import { sessionToolPermissionMode, type HostPermissionMode } from "./permissionMode.js";

test("parent permissions and child inheritance survive a server restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-permissions-"));
  try {
    const first = new SessionPermissionStore(directory, new Map());
    await first.set("parent", "full");
    await first.set("child", "ask");
    await first.set("child", "inherit");
    const modes = new Map<string, HostPermissionMode>();
    const restarted = new SessionPermissionStore(directory, modes);
    await restarted.load("parent");
    await restarted.load("child");
    const parent = (id: string) => id === "child" ? "parent" : undefined;
    expect(sessionToolPermissionMode("child", modes, parent)).toBe("full");
    await restarted.set("parent", "auto");
    expect(sessionToolPermissionMode("child", modes, parent)).toBe("auto");
    await restarted.set("child", "read-only");
    expect(sessionToolPermissionMode("child", modes, parent)).toBe("read-only");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("concurrent permission changes retain the last requested choice", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-permissions-"));
  try {
    const modes = new Map<string, HostPermissionMode>();
    const store = new SessionPermissionStore(directory, modes);
    await Promise.all([store.set("child", "full"), store.set("child", "inherit"), store.set("child", "ask")]);
    expect(modes.get("child")).toBe("ask");
    const restored = new Map<string, HostPermissionMode>();
    await new SessionPermissionStore(directory, restored).load("child");
    expect(restored.get("child")).toBe("ask");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
