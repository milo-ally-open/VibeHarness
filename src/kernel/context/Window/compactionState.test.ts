import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deleteCompactionSnapshot,
  digestMessages,
  projectCompactedMessages,
  readCompactionSnapshot,
  writeCompactionSnapshot,
} from "./compactionState.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

test("persists an atomic summary projection and appends only new session messages", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-compaction-state-"));
  directories.push(directory);
  const source = [
    { role: "user" as const, content: "Start a task." },
    { role: "assistant" as const, content: "I inspected the project." },
  ];
  const compacted = [{ role: "user" as const, content: "Earlier conversation summary: task started." }];

  await writeCompactionSnapshot(directory, "session-a", {
    sourceMessageCount: source.length,
    sourceDigest: digestMessages(source),
    providerId: "provider-a",
    providerBound: false,
    messages: compacted,
  });

  const snapshot = await readCompactionSnapshot(directory, "session-a");
  expect(snapshot).toMatchObject({ sourceMessageCount: 2, providerBound: false });
  expect(projectCompactedMessages(snapshot!, [...source, {
    role: "user",
    content: "Continue the task.",
  }], "provider-b", "model-b")).toEqual([
    ...compacted,
    { role: "user", content: "Continue the task." },
  ]);
  expect(await readdir(directory)).toHaveLength(1);
});

test("rejects stale source prefixes and provider-bound snapshots from another model or endpoint", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-compaction-state-"));
  directories.push(directory);
  const source = [{ role: "user" as const, content: "Original." }];
  const snapshot = {
    sourceMessageCount: 1,
    sourceDigest: digestMessages(source),
    providerId: "provider-a",
    model: "model-a",
    providerBound: true,
    providerReplayIdentity: "provider-a\u0000https://api.example.test/v1/responses\u0000model-a",
    messages: [{ role: "assistant" as const, content: "Opaque state." }],
    updatedAt: new Date().toISOString(),
  };

  expect(projectCompactedMessages(snapshot, source, "provider-a", "model-b")).toBeUndefined();
  expect(projectCompactedMessages(snapshot, source, "provider-a", "model-a", "provider-a\u0000https://other.example.test/v1/responses\u0000model-a"))
    .toBeUndefined();
  expect(projectCompactedMessages(snapshot, source, "provider-a", "model-a", snapshot.providerReplayIdentity))
    .toEqual(snapshot.messages);
  const { providerReplayIdentity: _identity, ...withoutIdentity } = snapshot;
  expect(projectCompactedMessages(withoutIdentity, source, "provider-a", "model-a"))
    .toBeUndefined();
  expect(projectCompactedMessages(snapshot, [
    { role: "user", content: "Changed." },
  ], "provider-a", "model-a")).toBeUndefined();
});

test("ignores malformed files and deletes a saved projection", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-compaction-state-"));
  directories.push(directory);
  await writeCompactionSnapshot(directory, "session-a", {
    sourceMessageCount: 1,
    sourceDigest: digestMessages([{ role: "user", content: "Hello." }]),
    providerId: "provider-a",
    providerBound: false,
    messages: [{ role: "user", content: "Summary." }],
  });
  const [path] = await readdir(directory);
  expect(path).toBeDefined();
  const checkpointPath = join(directory, path!);
  await writeFile(checkpointPath, "{bad json");
  expect(await readCompactionSnapshot(directory, "session-a")).toBeUndefined();
  await writeFile(checkpointPath, JSON.stringify({
    version: 1,
    sourceMessageCount: 1,
    sourceDigest: "a".repeat(64),
    providerId: "provider-a",
    providerBound: false,
    messages: [{ role: "untrusted", content: "not a message" }],
    updatedAt: new Date().toISOString(),
  }));
  expect(await readCompactionSnapshot(directory, "session-a")).toBeUndefined();

  await deleteCompactionSnapshot(directory, "session-a");
  expect(await readdir(directory)).toEqual([]);
});
