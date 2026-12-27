import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { readWorkspaceFile } from "../../tools/ReadTool/readTool.js";
import { estimateTextTokens } from "../Window/tokenBudget.js";
import {
  boundToolOutput,
  MAX_INLINE_TOOL_OUTPUT_TOKENS,
  TOOL_OUTPUT_DIRECTORY,
  TOOL_OUTPUT_RETENTION_MS,
  toolOutputReadRoots,
  truncateToTokens,
} from "./toolOutput.js";

const roots: string[] = [];
const previousTempDir = process.env.VIBEHARNESS_RUNTIME_TEMP_DIR;

beforeEach(async () => {
  const globalTemp = await mkdtemp(join(tmpdir(), "vibeharness-tool-output-global-"));
  roots.push(globalTemp);
  process.env.VIBEHARNESS_RUNTIME_TEMP_DIR = globalTemp;
});

afterEach(async () => {
  if (previousTempDir === undefined) delete process.env.VIBEHARNESS_RUNTIME_TEMP_DIR;
  else process.env.VIBEHARNESS_RUNTIME_TEMP_DIR = previousTempDir;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("keeps small output inline", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-tool-output-"));
  roots.push(root);

  const result = await boundToolOutput(root, "exec", "short result");

  expect(result).toEqual({ content: "short result", truncated: false });
  await expect(stat(join(root, ".vibeharness"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("truncates by estimated tokens and retains the original size in the notice", () => {
  const source = `START-${"中".repeat(1_000)}-${"x".repeat(4_000)}-END`;
  const result = truncateToTokens(source, 100);

  expect(result.truncated).toBe(true);
  expect(result.text.startsWith("START-")).toBe(true);
  expect(result.text).toContain("truncated");
  expect(result.text).toContain("-END");
  expect(result.originalTokens).toBe(2_003);
  expect(result.omittedTokens).toBeGreaterThan(0);
  expect(estimateTextTokens(result.text)).toBeLessThanOrEqual(110);
});

test("does not split UTF-16 surrogate pairs when keeping output head and tail", () => {
  const source = `HEAD${"🙂".repeat(1_000)}TAIL`;
  const result = truncateToTokens(source, 100);

  expect(result.text.startsWith("HEAD")).toBe(true);
  expect(result.text).toContain("TAIL");
  expect(result.text).not.toContain("\uFFFD");
});

test("spills full output into a workspace-owned, pageable artifact", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-tool-output-"));
  roots.push(root);
  const body = Array.from({ length: 3_000 }, (_, index) => `line ${index + 1}`).join("\n");

  const result = await boundToolOutput(root, "../../exec command", body, 200);

  expect(result.truncated).toBe(true);
  expect(result.content).toContain("read (offset/limit)");
  expect(result.artifactPath).toMatch(/^\.vibeharness\/tool-output\/exec-command-/);
  expect(await readFile(join(root, result.artifactPath!), "utf8")).toBe(body);
});

test("still caps output when no workspace is available for an artifact", async () => {
  const body = "large output ".repeat(1_000);

  const result = await boundToolOutput(undefined, "plugin-tool", body, 200);

  expect(result.truncated).toBe(true);
  expect(result.content.length).toBeLessThan(body.length);
  expect(result.content).toContain("narrow the result");
  expect(result.artifactPath).toBeUndefined();
});

test("keeps CJK tool output within its token budget when it cannot be spilled", async () => {
  const output = "中文工具输出".repeat(20_000);

  const result = await boundToolOutput(undefined, "plugin-tool", output);

  expect(result.truncated).toBe(true);
  expect(estimateTextTokens(result.content)).toBeLessThanOrEqual(MAX_INLINE_TOOL_OUTPUT_TOKENS);
  expect(result.content).toContain("narrow the result");
});

test("removes expired artifacts when a new output is spilled", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-tool-output-retention-"));
  roots.push(root);
  const outputDirectory = join(root, TOOL_OUTPUT_DIRECTORY);
  await mkdir(outputDirectory, { recursive: true });
  const expiredFile = join(outputDirectory, "expired.log");
  await writeFile(expiredFile, "expired", "utf8");
  const expiredAt = new Date(Date.now() - TOOL_OUTPUT_RETENTION_MS - 1_000);
  await utimes(expiredFile, expiredAt, expiredAt);

  const result = await boundToolOutput(root, "read", "large output ".repeat(100), 100);

  expect(result.truncated).toBe(true);
  await expect(stat(expiredFile)).rejects.toMatchObject({ code: "ENOENT" });
});

test("falls back to the global tool-output directory and stays readable when workspace is unavailable", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-tool-output-fallback-"));
  roots.push(root);
  const missingWorkspace = join(root, "unwritable-or-missing");
  const body = Array.from({ length: 400 }, (_, index) => `fallback line ${index + 1}`).join("\n");

  const result = await boundToolOutput(missingWorkspace, "exec", body, 100);

  expect(result.truncated).toBe(true);
  expect(result.artifactPath).toBeDefined();
  expect(isAbsolute(result.artifactPath!)).toBe(true);
  expect(await readFile(result.artifactPath!, "utf8")).toBe(body);

  const readRoots = await toolOutputReadRoots();
  expect(readRoots.length).toBe(1);
  const protectedDir = join(root, "protected");
  await mkdir(protectedDir, { recursive: true });
  const readBack = await readWorkspaceFile(root, protectedDir, result.artifactPath!, {
    additionalReadRoots: readRoots,
    offset: 1,
    limit: 5,
  });
  expect(readBack.content).toContain("fallback line 1");
});
