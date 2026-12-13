import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ToolCatalogToken,
  createRuntime,
  createToolCatalog,
} from "@vibeharness/sdk";
import { estimateTextTokens } from "../../context/Window/tokenBudget.js";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import { readMany } from "./readManyTool.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function startRuntime() {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-read-many-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "agent");
  await mkdir(workspaceRoot);
  await mkdir(protectedRoot);
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "read-many-test.catalog", version: "1" }) },
      { plugin: readMany, config: { workspaceRoot, protectedRoot } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });
  return { runtime, workspaceRoot, protectedRoot };
}

test("reads a deduplicated batch with shared line formatting and per-file errors", async () => {
  const { runtime, workspaceRoot } = await startRuntime();
  await writeFile(join(workspaceRoot, "a.ts"), "alpha\nbeta", "utf8");
  await writeFile(join(workspaceRoot, "b.ts"), "gamma", "utf8");

  try {
    const result = await runtime.get(ToolCatalogToken).execute("read_many", {
      paths: ["./a.ts", "a.ts", "b.ts", "missing.ts"],
    }, { sessionId: "read-many-session", runId: "read-many-run" });

    expect(result.isError).not.toBe(true);
    expect(result.content).toContain("Read 3 files:");
    expect(result.content.match(/=== \.\/a\.ts ===/g)).toHaveLength(1);
    expect(result.content).toContain("1: alpha\n2: beta");
    expect(result.content).toContain("=== b.ts ===\n1: gamma");
    expect(result.content).toContain("=== missing.ts ===");
    expect(result.content).toContain("File not found: missing.ts.");
  } finally {
    await runtime.dispose();
  }
});

test("divides its estimated token budget fairly across CJK-heavy files", async () => {
  const { runtime, workspaceRoot } = await startRuntime();
  await writeFile(join(workspaceRoot, "one.txt"), "中文内容".repeat(20_000), "utf8");
  await writeFile(join(workspaceRoot, "two.txt"), "另一份内容".repeat(20_000), "utf8");

  try {
    const result = await runtime.get(ToolCatalogToken).execute("read_many", {
      paths: ["one.txt", "two.txt"],
    }, { sessionId: "read-many-cjk-session", runId: "read-many-cjk-run" });

    expect(estimateTextTokens(result.content)).toBeLessThanOrEqual(4_000);
    expect(result.content).toContain("=== one.txt ===");
    expect(result.content).toContain("=== two.txt ===");
    expect(result.content.match(/line truncated/g)).toHaveLength(2);
  } finally {
    await runtime.dispose();
  }
});

test("reuses ReadTool protections for symlinks and protected Agent files", async () => {
  const { runtime, workspaceRoot, protectedRoot } = await startRuntime();
  await writeFile(join(protectedRoot, "react.ts"), "protected", "utf8");
  await symlink(join(protectedRoot, "react.ts"), join(workspaceRoot, "agent.ts"));

  try {
    const result = await runtime.get(ToolCatalogToken).execute("read_many", {
      paths: ["agent.ts"],
    }, { sessionId: "read-many-security-session", runId: "read-many-security-run" });

    expect(result.isError).not.toBe(true);
    expect(result.content).toContain("Resolved path escapes the task workspace.");
    expect(result.content).not.toContain("protected\n");
  } finally {
    await runtime.dispose();
  }
});

test("rejects an empty or over-limit path batch before reading", async () => {
  const { runtime } = await startRuntime();

  try {
    const empty = await runtime.get(ToolCatalogToken).execute("read_many", {
      paths: [],
    }, { sessionId: "read-many-invalid-session", runId: "read-many-empty" });
    const tooMany = await runtime.get(ToolCatalogToken).execute("read_many", {
      paths: Array.from({ length: 13 }, (_, index) => `${index}.txt`),
    }, { sessionId: "read-many-invalid-session", runId: "read-many-limit" });

    expect(empty.isError).toBe(true);
    expect(empty.content).toContain("Invalid arguments");
    expect(tooMany.isError).toBe(true);
    expect(tooMany.content).toContain("Invalid arguments");
  } finally {
    await runtime.dispose();
  }
});

test("EnhanceTool changes the validated per-file line ceiling used by read_many", async () => {
  const { runtime, workspaceRoot } = await startRuntime();
  await writeFile(
    join(workspaceRoot, "long.txt"),
    Array.from({ length: 600 }, (_, index) => `line ${index + 1}`).join("\n"),
    "utf8",
  );

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const enhanced = await catalog.execute("enhance", {
      tool: "read_many",
      change: { operation: "set_line_limit", value: 600 },
    }, { sessionId: "read-many-session", runId: "read-many-enhance" }, "meta");
    const result = await catalog.execute("read_many", { paths: ["long.txt"] }, {
      sessionId: "read-many-session",
      runId: "read-many-after-enhance",
    });

    expect(enhanced.isError).not.toBe(true);
    expect(result.content).toContain("600: line 600");

    const specResult = await catalog.execute("spec", { tool: "read_many" }, {
      sessionId: "read-many-session",
      runId: "read-many-spec",
    }, "meta");
    expect(JSON.parse(specResult.content)).toMatchObject({
      programmable: true,
      state: { maxLinesPerFile: 600 },
    });
  } finally {
    await runtime.dispose();
  }
});
