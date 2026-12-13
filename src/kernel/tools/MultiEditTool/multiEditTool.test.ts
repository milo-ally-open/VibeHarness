import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ToolCatalogToken,
  createRuntime,
  createToolCatalog,
} from "@vibeharness/sdk";
import { persistentSessions } from "../../context/Sessions/sessions.js";
import { restoreWorkspaceCheckpoint } from "../../context/Checkpoints/checkpoints.js";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import { multiEdit } from "./multiEditTool.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function startRuntime() {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-multi-edit-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "agent");
  const sessionsDirectory = join(root, "sessions");
  await Promise.all([
    mkdir(workspaceRoot),
    mkdir(protectedRoot),
    mkdir(sessionsDirectory),
  ]);
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "multi-edit-test.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: multiEdit, config: { workspaceRoot, protectedRoot } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });
  return { runtime, workspaceRoot, protectedRoot, sessionsDirectory };
}

test("EnhanceTool changes the multi_edit call limit without weakening atomic validation", async () => {
  const { runtime, workspaceRoot } = await startRuntime();
  const target = join(workspaceRoot, "safe.txt");
  await writeFile(target, "one two\n", "utf8");

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const enhanced = await catalog.execute("enhance", {
      tool: "multi_edit",
      change: { operation: "set_max_edits_per_call", value: 1 },
    }, { sessionId: "multi-edit-program", runId: "multi-edit-enhance" }, "meta");
    const inspected = await catalog.execute("spec", { tool: "multi_edit" }, {
      sessionId: "multi-edit-program",
      runId: "multi-edit-spec",
    }, "meta");
    const rejected = await catalog.execute("multi_edit", {
      path: "safe.txt",
      edits: [
        { oldText: "one", newText: "ONE" },
        { oldText: "two", newText: "TWO" },
      ],
    }, { sessionId: "multi-edit-program", runId: "multi-edit-call" });

    expect(enhanced.isError).not.toBe(true);
    expect(JSON.parse(inspected.content)).toMatchObject({
      programmable: true,
      state: { maxEditsPerCall: 1 },
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content).toContain("at most 1 edits per call");
    expect(await readFile(target, "utf8")).toBe("one two\n");
  } finally {
    await runtime.dispose();
  }
});

test("applies ordered same-file and cross-file edits with preserved CRLF and BOM", async () => {
  const { runtime, workspaceRoot, sessionsDirectory } = await startRuntime();
  const firstPath = join(workspaceRoot, "first.ts");
  const secondPath = join(workspaceRoot, "second.ts");
  await writeFile(firstPath, Buffer.from("\uFEFFone\r\ntwo\r\n", "utf8"));
  await writeFile(secondPath, "const value = 1;\n", "utf8");

  try {
    const result = await runtime.get(ToolCatalogToken).execute("multi_edit", {
      path: "first.ts",
      edits: [
        { oldText: "1: one\n2: two", newText: "ONE\nTWO" },
        { path: "second.ts", oldText: "const value = 1;", newText: "const value = 2;" },
        { oldText: "TWO", newText: "TWO!" },
      ],
    }, { sessionId: "multi-edit-session", runId: "multi-edit-run" });

    expect(result.isError).toBeUndefined();
    expect(result.fileChanges).toEqual([
      { path: "first.ts", operation: "edit_file", added: 2, removed: 2 },
      { path: "second.ts", operation: "edit_file", added: 1, removed: 1 },
    ]);
    expect(result.content).toContain("multi_edit: 2 files updated");
    expect(result.content).toContain("- first.ts (2 replacements)");
    expect(result.content).toContain("line-number-prefix tolerance");
    expect(result.content).toContain("no need to re-read");
    expect(await readFile(firstPath, "utf8")).toBe("\uFEFFONE\r\nTWO!\r\n");
    expect(await readFile(secondPath, "utf8")).toBe("const value = 2;\n");

    await restoreWorkspaceCheckpoint({
      sessionsDirectory,
      sessionId: "multi-edit-session",
      checkpointId: "multi-edit-run",
      workspaceRoot,
    });
    expect(await readFile(firstPath, "utf8")).toBe("\uFEFFone\r\ntwo\r\n");
    expect(await readFile(secondPath, "utf8")).toBe("const value = 1;\n");
  } finally {
    await runtime.dispose();
  }
});

test("prevalidates every file and writes nothing if any requested edit fails", async () => {
  const { runtime, workspaceRoot } = await startRuntime();
  const firstPath = join(workspaceRoot, "first.ts");
  const secondPath = join(workspaceRoot, "second.ts");
  await writeFile(firstPath, "const first = 1;\n", "utf8");
  await writeFile(secondPath, "const second = 2;\n", "utf8");

  try {
    const result = await runtime.get(ToolCatalogToken).execute("multi_edit", {
      edits: [
        { path: "first.ts", oldText: "const first = 1;", newText: "const first = 10;" },
        { path: "second.ts", oldText: "does not exist", newText: "changed" },
      ],
    }, { sessionId: "multi-edit-session", runId: "multi-edit-invalid" });

    expect(result.isError).toBe(true);
    expect(result.content).toContain("nothing was written");
    expect(result.content).toContain("second.ts");
    expect(await readFile(firstPath, "utf8")).toBe("const first = 1;\n");
    expect(await readFile(secondPath, "utf8")).toBe("const second = 2;\n");
  } finally {
    await runtime.dispose();
  }
});

test("rejects missing paths, protected files, and cross-workspace edits", async () => {
  const { runtime, workspaceRoot, protectedRoot } = await startRuntime();
  await writeFile(join(workspaceRoot, "safe.ts"), "safe();\n", "utf8");
  await writeFile(join(protectedRoot, "loop.ts"), "protected();\n", "utf8");

  try {
    const missing = await runtime.get(ToolCatalogToken).execute("multi_edit", {
      edits: [{ oldText: "a", newText: "b" }],
    }, { sessionId: "multi-edit-session", runId: "multi-edit-missing" });
    const escaped = await runtime.get(ToolCatalogToken).execute("multi_edit", {
      edits: [
        { path: "safe.ts", oldText: "safe();", newText: "changed();" },
        { path: "../agent/loop.ts", oldText: "protected();", newText: "exposed();" },
      ],
    }, { sessionId: "multi-edit-session", runId: "multi-edit-escape" });

    expect(missing.isError).toBe(true);
    expect(missing.content).toContain("missing a path");
    expect(escaped.isError).toBe(true);
    expect(escaped.content).toContain("stay inside");
    expect(await readFile(join(workspaceRoot, "safe.ts"), "utf8")).toBe("safe();\n");
    expect(await readFile(join(protectedRoot, "loop.ts"), "utf8")).toBe("protected();\n");
  } finally {
    await runtime.dispose();
  }
});
