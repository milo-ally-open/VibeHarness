import { execFileSync } from "node:child_process";
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolCatalogToken, createRuntime, createToolCatalog } from "@vibeharness/sdk";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import { git } from "./gitTool.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { recursive: true, force: true })));
});

test("EnhanceTool changes the default Git log size without overriding explicit limits", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-git-tool-"));
  roots.push(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: root });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
  for (let index = 1; index <= 3; index += 1) {
    await writeFile(join(root, "note.txt"), `revision ${index}`, "utf8");
    execFileSync("git", ["add", "note.txt"], { cwd: root });
    execFileSync("git", ["commit", "-m", `revision ${index}`], { cwd: root });
  }

  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "git-tool-test.catalog", version: "1" }) },
      { plugin: git, config: { workspaceRoot: root } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const before = await catalog.execute("git", { action: "log" }, {
      sessionId: "git-session",
      runId: "git-before-enhance",
    });
    const enhanced = await catalog.execute("enhance", {
      tool: "git",
      change: { operation: "set_default_log_limit", value: 1 },
    }, { sessionId: "git-session", runId: "git-enhance" }, "meta");
    const after = await catalog.execute("git", { action: "log" }, {
      sessionId: "git-session",
      runId: "git-after-enhance",
    });
    const explicit = await catalog.execute("git", {
      action: "log",
      limit: 3,
    }, { sessionId: "git-session", runId: "git-explicit-limit" });

    expect(before.content.split("\n")).toHaveLength(3);
    expect(enhanced.isError).not.toBe(true);
    expect(after.content.split("\n")).toHaveLength(1);
    expect(explicit.content.split("\n")).toHaveLength(3);

    await writeFile(join(root, "note.txt"), "working change", "utf8");
    const diff = await catalog.execute("git", { action: "diff" }, {
      sessionId: "git-session", runId: "git-diff",
    });
    expect(diff.isError).not.toBe(true);
    expect(diff.content).toContain("+working change");
    const summary = await catalog.execute("git", { action: "diff", summary: true }, {
      sessionId: "git-session", runId: "git-summary",
    });
    expect(summary.content).toContain("note.txt");
    expect(summary.content).not.toContain("+working change");
    execFileSync("git", ["add", "note.txt"], { cwd: root });
    const staged = await catalog.execute("git", { action: "diff", staged: true }, {
      sessionId: "git-session", runId: "git-staged",
    });
    expect(staged.content).toContain("+working change");
    const clean = await catalog.execute("git", { action: "diff" }, {
      sessionId: "git-session", runId: "git-clean",
    });
    expect(clean.content).toBe("(no changes)");

    const specResult = await catalog.execute("spec", { tool: "git" }, {
      sessionId: "git-session",
      runId: "git-spec",
    }, "meta");
    expect(JSON.parse(specResult.content)).toMatchObject({
      programmable: true,
      state: { defaultLogEntries: 1 },
    });
  } finally {
    await runtime.dispose();
  }
});
