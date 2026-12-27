import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolCatalogToken, createRuntime, createToolCatalog } from "@vibeharness/sdk";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import { grep } from "./grepTool.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function startRuntime() {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-grep-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "agent");
  await mkdir(join(workspaceRoot, "src"), { recursive: true });
  await mkdir(join(workspaceRoot, "node_modules"));
  await mkdir(protectedRoot);
  await writeFile(join(workspaceRoot, "src", "a.ts"), "before\nNeedle value 42\nafter\n", "utf8");
  await writeFile(join(workspaceRoot, "src", "b.ts"), "another NEEDLE value 84\n", "utf8");
  await writeFile(join(workspaceRoot, "node_modules", "hidden.ts"), "Needle hidden\n", "utf8");
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "grep-test.catalog", version: "1" }) },
      { plugin: grep, config: { workspaceRoot, protectedRoot } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });
  return runtime;
}

test("searches literal text case-insensitively and includes bounded context", async () => {
  const runtime = await startRuntime();
  try {
    const result = await runtime.get(ToolCatalogToken).execute("grep", {
      pattern: "needle",
      fixed: true,
      caseSensitive: false,
      contextLines: 1,
    }, { sessionId: "grep-session", runId: "grep-run" });

    expect(result.isError).not.toBe(true);
    expect(result.content).toContain("src/a.ts:1: before");
    expect(result.content).toContain("src/a.ts:2: Needle value 42");
    expect(result.content).toContain("src/a.ts:3: after");
    expect(result.content).toContain("src/b.ts:1: another NEEDLE value 84");
    expect(result.content).not.toContain("node_modules");
  } finally {
    await runtime.dispose();
  }
});

test("searches individual files and batches file paths without scanning siblings", async () => {
  const runtime = await startRuntime();
  const execution = { sessionId: "grep-files", runId: "grep-files" };
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const single = await catalog.execute("grep", {
      pattern: "Needle", path: "src/a.ts",
    }, execution);
    expect(single.isError).not.toBe(true);
    expect(single.content).toContain("src/a.ts:2:");
    expect(single.content).not.toContain("src/b.ts");
    const batch = await catalog.execute("grep", {
      pattern: "needle", paths: ["src/a.ts", "src/b.ts"], caseSensitive: false,
    }, execution);
    expect(batch.isError).not.toBe(true);
    expect(batch.content).toContain("src/a.ts:2:");
    expect(batch.content).toContain("src/b.ts:1:");
    const escaped = await catalog.execute("grep", {
      pattern: "needle", paths: ["../agent/private.txt"],
    }, execution);
    expect(escaped.isError).toBe(true);
  } finally {
    await runtime.dispose();
  }
});

test("supports regular expressions, result limits, and workspace containment", async () => {
  const runtime = await startRuntime();
  try {
    const limited = await runtime.get(ToolCatalogToken).execute("grep", {
      pattern: "value \\d+",
      maxResults: 1,
    }, { sessionId: "grep-session", runId: "grep-limit" });
    const escaped = await runtime.get(ToolCatalogToken).execute("grep", {
      pattern: "Needle",
      path: "../agent",
    }, { sessionId: "grep-session", runId: "grep-escape" });

    expect(limited.content).toContain("src/a.ts:2: Needle value 42");
    expect(limited.content).toContain("results limited to 1");
    expect(escaped.isError).toBe(true);
    expect(escaped.content).toContain("escapes");
  } finally {
    await runtime.dispose();
  }
});

test("EnhanceTool changes the validated result ceiling used by grep", async () => {
  const runtime = await startRuntime();
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const enhanced = await catalog.execute("enhance", {
      tool: "grep",
      change: { operation: "set_result_limit", value: 1 },
    }, { sessionId: "grep-session", runId: "grep-enhance" }, "meta");
    const result = await catalog.execute("grep", {
      pattern: "value",
      fixed: true,
      maxResults: 500,
    }, { sessionId: "grep-session", runId: "grep-after-enhance" });

    expect(enhanced.isError).not.toBe(true);
    expect(result.content).toContain("results limited to 1");
    expect(result.content.match(/^src\/.*$/gm)?.length).toBe(1);

    const specResult = await catalog.execute("spec", { tool: "grep" }, {
      sessionId: "grep-session",
      runId: "grep-spec",
    }, "meta");
    expect(JSON.parse(specResult.content)).toMatchObject({
      programmable: true,
      state: { maxResults: 1 },
    });
  } finally {
    await runtime.dispose();
  }
});
