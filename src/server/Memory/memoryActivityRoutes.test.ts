import { afterEach, expect, test } from "bun:test";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WorkspaceFolderRegistryToken,
  appendMemoryActivity,
  type WorkspaceFolderEntry,
} from "@vibeharness/agent";
import type { AgentRuntime } from "@vibeharness/sdk";
import { handleMemoryActivityRoutes } from "./memoryActivityRoutes.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

async function makeWorkspace(name: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), `vibeharness-memory-activity-${name}-`));
  temporaryDirectories.push(path);
  return path;
}

test("activity route reports only active workspace folders without memory contents", async () => {
  const firstPath = await makeWorkspace("first");
  const secondPath = await makeWorkspace("second");
  const outsidePath = await makeWorkspace("outside");
  await appendMemoryActivity(firstPath, {
    at: "2026-12-28T10:00:00.000Z",
    scope: "project",
    name: "build-checks",
    action: "written",
  });
  await appendMemoryActivity(secondPath, {
    at: "2026-12-28T11:00:00.000Z",
    scope: "user",
    name: "reply-style",
    action: "updated",
  });
  await appendMemoryActivity(outsidePath, {
    at: "2026-12-28T12:00:00.000Z",
    scope: "project",
    name: "private-project-fact",
    action: "written",
  });

  const folders: WorkspaceFolderEntry[] = [
    { id: "first", alias: "First", path: firstPath },
    { id: "second", alias: "Second", path: secondPath },
  ];
  const runtime = {
    get(token: unknown) {
      if (token !== WorkspaceFolderRegistryToken) throw new Error("Unexpected runtime token.");
      return { list: () => folders };
    },
  } as unknown as AgentRuntime;
  const server = createServer((request, response) => {
    void handleMemoryActivityRoutes({
      request,
      response,
      pathname: new URL(request.url ?? "/", "http://localhost").pathname,
      runtime,
    }).then((handled) => {
      if (!handled) {
        response.writeHead(404);
        response.end();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind a port.");
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/memory/activity`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ entries: [
      {
        at: "2026-12-28T11:00:00.000Z",
        scope: "user",
        name: "reply-style",
        action: "updated",
        workspace: "Second",
      },
      {
        at: "2026-12-28T10:00:00.000Z",
        scope: "project",
        name: "build-checks",
        action: "written",
        workspace: "First",
      },
    ] });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) =>
      error ? reject(error) : resolve()));
  }
});
