import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clearPartialResponse,
  readPartialResponse,
  writePartialResponse,
} from "./partialResponse.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

test("writes an atomic, bounded checkpoint keyed to its run and iteration", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-partial-response-"));
  directories.push(directory);
  await writePartialResponse(directory, "session-a", {
    runId: "run-a",
    iteration: 2,
    content: "x".repeat(65_000),
    reasoning: "reasoning survives interruption",
  });

  const checkpoint = await readPartialResponse(directory, "session-a");
  expect(checkpoint).toMatchObject({ runId: "run-a", iteration: 2 });
  expect(checkpoint?.content).toHaveLength(64_000);
  expect(checkpoint?.reasoning).toBe("reasoning survives interruption");
  expect(await readdir(directory)).toHaveLength(1);
});

test("ignores malformed checkpoints and clears a recovered checkpoint", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-partial-response-"));
  directories.push(directory);
  await writePartialResponse(directory, "session-a", {
    runId: "run-a",
    iteration: 1,
    content: "half an answer",
  });
  const [path] = await readdir(directory);
  expect(path).toBeDefined();
  await writeFile(join(directory, path!), "{broken json");

  expect(await readPartialResponse(directory, "session-a")).toBeUndefined();
  await writePartialResponse(directory, "session-a", {
    runId: "run-a",
    iteration: 1,
    content: "recovered answer",
  });
  const validPath = join(directory, path!);
  expect(JSON.parse(await readFile(validPath, "utf8"))).toMatchObject({
    content: "recovered answer",
  });
  await clearPartialResponse(directory, "session-a");
  expect(await readPartialResponse(directory, "session-a")).toBeUndefined();
  expect(await readdir(directory)).toEqual([]);
});

test("rejects invalid run and iteration metadata", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-partial-response-"));
  directories.push(directory);

  await expect(writePartialResponse(directory, "session-a", {
    runId: " ",
    iteration: 1,
    content: "text",
  })).rejects.toThrow("run id");
  await expect(writePartialResponse(directory, "session-a", {
    runId: "run-a",
    iteration: Number.POSITIVE_INFINITY,
    content: "text",
  })).rejects.toThrow("iteration");
  expect(await readdir(directory)).toEqual([]);
});
