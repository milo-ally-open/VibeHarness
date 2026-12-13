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
import { patchTool } from "./patchTool.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("applies an approved multi-file patch and restores it from the run checkpoint", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-patch-tool-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "protected");
  const sessionsDirectory = join(root, "sessions");
  await Promise.all([
    mkdir(workspaceRoot),
    mkdir(protectedRoot),
    mkdir(sessionsDirectory),
  ]);
  const updatePath = join(workspaceRoot, "update.txt");
  const deletePath = join(workspaceRoot, "delete.txt");
  await writeFile(updatePath, "before\r\n");
  await writeFile(deletePath, "remove\n");
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "patch-tool.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: patchTool, config: { workspaceRoot, protectedRoot } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });

  try {
    const result = await runtime.get(ToolCatalogToken).execute("patch", {
      patch: `*** Begin Patch
*** Add File: nested/add.txt
+created
*** Update File: update.txt
@@
-before
+after
*** Delete File: delete.txt
*** End Patch
`,
    }, { sessionId: "patch-session", runId: "patch-run" });

    expect(result.isError).toBeUndefined();
    expect(result.fileChanges).toEqual([
      { path: "nested/add.txt", operation: "write_file", added: 1, removed: 0 },
      { path: "update.txt", operation: "edit_file", added: 1, removed: 1 },
      { path: "delete.txt", operation: "delete_file", added: 0, removed: 1 },
    ]);
    expect(result.content).toContain("Patch applied.");
    expect(await readFile(updatePath, "utf8")).toBe("after\r\n");
    expect(await readFile(join(workspaceRoot, "nested", "add.txt"), "utf8")).toBe("created\n");
    await expect(readFile(deletePath, "utf8")).rejects.toThrow();

    await restoreWorkspaceCheckpoint({
      sessionsDirectory,
      sessionId: "patch-session",
      checkpointId: "patch-run",
      workspaceRoot,
    });
    expect(await readFile(updatePath, "utf8")).toBe("before\r\n");
    expect(await readFile(deletePath, "utf8")).toBe("remove\n");
    await expect(readFile(join(workspaceRoot, "nested", "add.txt"), "utf8")).rejects.toThrow();
  } finally {
    await runtime.dispose();
  }
});

test("EnhanceTool limits patch file count before any workspace mutation", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-patch-program-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "protected");
  const sessionsDirectory = join(root, "sessions");
  await Promise.all([mkdir(workspaceRoot), mkdir(protectedRoot), mkdir(sessionsDirectory)]);
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "patch-program.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: patchTool, config: { workspaceRoot, protectedRoot } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });

  try {
    const catalog = runtime.get(ToolCatalogToken);
    const enhanced = await catalog.execute("enhance", {
      tool: "patch",
      change: { operation: "set_max_files_per_call", value: 1 },
    }, { sessionId: "patch-program", runId: "patch-enhance" }, "meta");
    const inspected = await catalog.execute("spec", { tool: "patch" }, {
      sessionId: "patch-program",
      runId: "patch-spec",
    }, "meta");
    const result = await catalog.execute("patch", {
      patch: "*** Begin Patch\n*** Add File: first.txt\n+one\n*** Add File: second.txt\n+two\n*** End Patch\n",
    }, { sessionId: "patch-program", runId: "patch-call" });

    expect(enhanced.isError).not.toBe(true);
    expect(JSON.parse(inspected.content)).toMatchObject({
      programmable: true,
      state: { maxFilesPerCall: 1 },
    });
    expect(result.isError).toBe(true);
    expect(result.content).toContain("configured 1-file limit");
    await expect(readFile(join(workspaceRoot, "first.txt"), "utf8")).rejects.toThrow();
  } finally {
    await runtime.dispose();
  }
});

test("rejects a late hunk mismatch without leaving an earlier added file", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-patch-reject-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "protected");
  const sessionsDirectory = join(root, "sessions");
  await Promise.all([
    mkdir(workspaceRoot),
    mkdir(protectedRoot),
    mkdir(sessionsDirectory),
  ]);
  await writeFile(join(workspaceRoot, "source.txt"), "actual\n");
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "patch-reject.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: patchTool, config: { workspaceRoot, protectedRoot } },
    ],
  });

  try {
    const result = await runtime.get(ToolCatalogToken).execute("patch", {
      patch: `*** Begin Patch
*** Add File: new.txt
+created
*** Update File: source.txt
@@
-missing
+replacement
*** End Patch
`,
    }, { sessionId: "patch-session", runId: "patch-reject" });

    expect(result.isError).toBe(true);
    expect(result.content).toContain("no files were changed");
    expect(await readFile(join(workspaceRoot, "source.txt"), "utf8")).toBe("actual\n");
    await expect(readFile(join(workspaceRoot, "new.txt"), "utf8")).rejects.toThrow();
  } finally {
    await runtime.dispose();
  }
});
