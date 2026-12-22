import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../server.js";

const temporaryDirectories: string[] = [];
const environmentKeys = [
  "VIBEHARNESS_WORKSPACE_ROOT",
  "VIBEHARNESS_CONFIG_DIR",
  "XDG_DATA_HOME",
] as const;
const previousEnvironment = new Map(
  environmentKeys.map((key) => [key, process.env[key]]),
);

afterEach(async () => {
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

test("keeps the SSE subscriber after the bodyless GET request completes", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-workspace-events-"));
  temporaryDirectories.push(root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  process.env.VIBEHARNESS_WORKSPACE_ROOT = workspace;
  process.env.VIBEHARNESS_CONFIG_DIR = join(root, "config");
  process.env.XDG_DATA_HOME = join(root, "data");

  const server = await startServer({ port: 0 });
  const controller = new AbortController();
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/events`, {
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const reading = (async () => {
      const decoder = new TextDecoder();
      let buffer = "";
      while (!buffer.includes("event: workspace-changed")) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
      }
      return buffer;
    })();

    // The /api/events request has no body. Its IncomingMessage closes as soon
    // as the request is parsed, while the ServerResponse must stay subscribed.
    // Leave an idle gap so this exercises the old premature-unsubscribe bug.
    await Bun.sleep(50);
    await writeFile(join(workspace, "outside-edit.txt"), "changed externally");
    const event = await Promise.race([
      reading,
      new Promise<string>((_, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for workspace SSE.")), 3_000);
        timer.unref?.();
      }),
    ]);
    expect(event).toContain('"paths":["outside-edit.txt"]');
    await reader.cancel();
  } finally {
    controller.abort();
    await server.close();
  }
}, 15_000);
