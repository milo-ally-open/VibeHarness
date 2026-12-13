import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deleteRule,
  isValidRuleName,
  listRules,
  loadRulesForInstructions,
  parseRuleFrontmatter,
  readRule,
  stripRuleFrontmatter,
  writeRule,
} from "./rules.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function makeWorkspace(): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-rules-"));
  temporaryDirectories.push(workspace);
  return workspace;
}

test("project rules can be created, listed, read, and deleted", async () => {
  const workspace = await makeWorkspace();
  await writeRule(workspace, "code-style", "# Style\n\nUse tabs.");

  expect(await listRules(workspace)).toEqual([
    expect.objectContaining({ name: "code-style", title: "Style", size: expect.any(Number) }),
  ]);
  expect(await readRule(workspace, "code-style")).toMatchObject({
    name: "code-style",
    content: "# Style\n\nUse tabs.\n",
  });
  expect(await deleteRule(workspace, "code-style")).toBe(true);
  expect(await deleteRule(workspace, "code-style")).toBe(false);
  expect(await listRules(workspace)).toEqual([]);
});

test("rule names and file sizes are constrained", async () => {
  const workspace = await makeWorkspace();
  expect(isValidRuleName("code-style")).toBe(true);
  expect(isValidRuleName("../escape")).toBe(false);
  expect(isValidRuleName("Code Style")).toBe(false);
  await expect(writeRule(workspace, "../escape", "unsafe")).rejects.toThrow();
  await expect(writeRule(workspace, "too-large", "x".repeat(65_537))).rejects.toThrow(
    "limited to 64 KB",
  );
});

test("rule frontmatter defaults safely and strips only the leading header", () => {
  expect(parseRuleFrontmatter("No header")).toEqual({
    priority: 0,
    enabled: true,
    budget: null,
  });
  expect(parseRuleFrontmatter("---\npriority: 5\nenabled: false\nbudget: 80\n---\nBody")).toEqual({
    priority: 5,
    enabled: false,
    budget: 80,
  });
  expect(stripRuleFrontmatter("---\npriority: 5\n---\nBody\n---\nTail")).toBe(
    "Body\n---\nTail",
  );
});

test("instructions order rules by priority and omit disabled rules", async () => {
  const workspace = await makeWorkspace();
  await writeRule(workspace, "alpha", "---\npriority: 1\n---\nAlpha rule.");
  await writeRule(workspace, "beta", "---\npriority: 9\n---\nBeta rule.");
  await writeRule(workspace, "disabled", "---\nenabled: false\n---\nHidden rule.");

  const prompt = await loadRulesForInstructions(workspace);
  expect(prompt).toContain("Project rules");
  expect(prompt!.indexOf("### beta")).toBeLessThan(prompt!.indexOf("### alpha"));
  expect(prompt).not.toContain("Hidden rule");
});

test("per-rule budgets count CJK conservatively and aggregate rules stay bounded", async () => {
  const workspace = await makeWorkspace();
  await writeRule(workspace, "short", "---\nbudget: 3\n---\n你好世界");
  const prompt = await loadRulesForInstructions(workspace);
  expect(prompt).toContain("你好世\n... [rule truncated]");

  await Promise.all(Array.from({ length: 4 }, (_, index) => writeRule(
    workspace,
    `large-${index}`,
    `${"rule text ".repeat(500)}-${index}`,
  )));
  const bounded = await loadRulesForInstructions(workspace);
  expect(bounded).toContain("more project rules omitted");
});

test("rule discovery and reads reject a directory symlink that escapes the workspace", async () => {
  const workspace = await makeWorkspace();
  const outside = await mkdtemp(join(tmpdir(), "vibeharness-rules-outside-"));
  temporaryDirectories.push(outside);
  await writeFile(join(outside, "private.md"), "private");
  await mkdir(join(workspace, ".vibeharness"));
  try {
    await symlink(outside, join(workspace, ".vibeharness", "rules"), "junction");
  } catch {
    return;
  }

  expect(await listRules(workspace)).toEqual([]);
  await expect(writeRule(workspace, "unsafe", "content")).rejects.toThrow(
    "escapes the workspace",
  );
});
