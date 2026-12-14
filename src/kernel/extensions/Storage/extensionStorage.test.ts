import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createExtensionStorage } from "./extensionStorage.js";

test("extension storage persists values and isolates extension namespaces", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-extension-storage-"));
  try {
    const first = createExtensionStorage(root, "first-plugin");
    const second = createExtensionStorage(root, "second-plugin");
    await first.set("settings", { enabled: true, count: 2 });

    expect(await first.get("settings")).toEqual({ enabled: true, count: 2 });
    expect(await createExtensionStorage(root, "first-plugin").get("settings"))
      .toEqual({ enabled: true, count: 2 });
    expect(await second.get("settings")).toBeUndefined();

    await first.delete("settings");
    expect(await first.get("settings")).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("serializes concurrent writes and validates keys and JSON values", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-extension-storage-"));
  try {
    const storage = createExtensionStorage(root, "counter-plugin");
    await Promise.all(Array.from({ length: 12 }, (_, index) =>
      storage.set(`key-${index}`, index)));
    expect(await Promise.all(Array.from({ length: 12 }, (_, index) =>
      storage.get(`key-${index}`)))).toEqual(Array.from({ length: 12 }, (_, index) => index));

    await expect(storage.get(" ")).rejects.toThrow("non-empty strings");
    await expect(storage.set("value", undefined)).rejects.toThrow("JSON serializable");
    await expect(storage.set("value", "x".repeat(1_000_001)))
      .rejects.toThrow("cannot exceed 1 MB");
    expect(() => createExtensionStorage(root, "../outside"))
      .toThrow("valid extension id");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
