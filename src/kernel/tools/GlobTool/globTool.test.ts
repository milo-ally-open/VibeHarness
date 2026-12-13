import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolCatalogToken, createRuntime, createToolCatalog } from "@vibeharness/sdk";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import { glob } from "./globTool.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function startRuntime() {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-glob-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "agent");
  await mkdir(join(workspaceRoot, "src"), { recursive: true });
  await mkdir(join(workspaceRoot, "node_modules"));
  await mkdir(protectedRoot);
  await writeFile(join(workspaceRoot, "src", "a.ts"), "a", "utf8");
  await writeFile(join(workspaceRoot, "src", "b.ts"), "b", "utf8");
  await writeFile(join(workspaceRoot, "src", "readme.md"), "readme", "utf8");
  await writeFile(join(workspaceRoot, "node_modules", "hidden.ts"), "hidden", "utf8");
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "glob-test.catalog", version: "1" }) },
      { plugin: glob, config: { workspaceRoot, protectedRoot } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });
  return { runtime, workspaceRoot };
}

test("finds sorted workspace paths and ignores build and dependency folders", async () => {
  const { runtime } = await startRuntime();
  try {
    const result = await runtime.get(ToolCatalogToken).execute("glob", {
      pattern: "**/*.ts",
    }, { sessionId: "glob-session", runId: "glob-run" });

    expect(result.isError).not.toBe(true);
    expect(result.content).toBe("src/a.ts\nsrc/b.ts");
    expect(result.content).not.toContain("node_modules");
  } finally {
    await runtime.dispose();
  }
});

test("bounds result counts and rejects paths that leave the workspace", async () => {
  const { runtime } = await startRuntime();
  try {
    const limited = await runtime.get(ToolCatalogToken).execute("glob", {
      pattern: "**/*.ts",
      maxResults: 1,
    }, { sessionId: "glob-session", runId: "glob-limit" });
    const escaped = await runtime.get(ToolCatalogToken).execute("glob", {
      pattern: "**/*",
      path: "../agent",
    }, { sessionId: "glob-session", runId: "glob-escape" });

    expect(limited.content).toContain("src/a.ts");
    expect(limited.content).toContain("results limited to 1");
    expect(escaped.isError).toBe(true);
    expect(escaped.content).toContain("escapes");
  } finally {
    await runtime.dispose();
  }
});

test("EnhanceTool changes the validated result ceiling used by glob", async () => {
  const { runtime } = await startRuntime();
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const enhanced = await catalog.execute("enhance", {
      tool: "glob",
      change: { operation: "set_result_limit", value: 1 },
    }, { sessionId: "glob-session", runId: "glob-enhance" }, "meta");
    const result = await catalog.execute("glob", {
      pattern: "**/*.ts",
      maxResults: 500,
    }, { sessionId: "glob-session", runId: "glob-after-enhance" });

    expect(enhanced.isError).not.toBe(true);
    expect(result.content).toContain("results limited to 1");
    expect(result.content.split("\n").filter((line) => line.startsWith("src/")).length).toBe(1);

    const rejected = await catalog.execute("enhance", {
      tool: "glob",
      change: { operation: "set_result_limit", value: 501 },
    }, { sessionId: "glob-session", runId: "glob-enhance-rejected" }, "meta");
    expect(rejected.isError).toBe(true);

    const spec = await catalog.execute("spec", { tool: "glob" }, {
      sessionId: "glob-session",
      runId: "glob-spec",
    }, "meta");
    expect(JSON.parse(spec.content)).toMatchObject({
      programmable: true,
      state: { maxResults: 1 },
    });
  } finally {
    await runtime.dispose();
  }
});
