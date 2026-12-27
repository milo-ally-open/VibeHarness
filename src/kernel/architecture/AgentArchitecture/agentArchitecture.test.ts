import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  architectureFilePath,
  DEFAULT_AGENT_ARCHITECTURE,
  readAgentArchitecture,
  saveAgentArchitecture,
} from "./agentArchitecture.js";

const temporaryDirectories: string[] = [];
const previousConfigDir = process.env.VIBEHARNESS_CONFIG_DIR;

beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), "vibeharness-arch-test-"));
  temporaryDirectories.push(dir);
  process.env.VIBEHARNESS_CONFIG_DIR = dir;
});

afterEach(async () => {
  if (previousConfigDir === undefined) delete process.env.VIBEHARNESS_CONFIG_DIR;
  else process.env.VIBEHARNESS_CONFIG_DIR = previousConfigDir;
  await Promise.all(
    temporaryDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

test("persists agent architecture globally across different workspaces", async () => {
  const workspaceA = join(temporaryDirectories[0]!, "ws-a");
  const workspaceB = join(temporaryDirectories[0]!, "ws-b");
  const customized = {
    ...DEFAULT_AGENT_ARCHITECTURE,
    maxDepth: 4,
    maxChildrenPerRun: 9,
  };

  await saveAgentArchitecture(customized, workspaceA);
  expect(architectureFilePath(workspaceA)).toBe(architectureFilePath(workspaceB));
  expect(await readAgentArchitecture(workspaceB)).toEqual(customized);
});

test("falls back to legacy per-workspace architecture file when global file is absent", async () => {
  const workspace = join(temporaryDirectories[0]!, "ws-legacy");
  const legacyKey = createHash("sha256").update(resolve(workspace)).digest("hex");
  const legacyDir = join(process.env.VIBEHARNESS_CONFIG_DIR!, "VibeHarness", "agents", legacyKey);
  await mkdir(legacyDir, { recursive: true });
  const legacyArch = {
    ...DEFAULT_AGENT_ARCHITECTURE,
    maxDepth: 3,
  };
  await writeFile(join(legacyDir, "architecture.json"), JSON.stringify(legacyArch), "utf8");

  expect(await readAgentArchitecture(workspace)).toEqual(legacyArch);
});
