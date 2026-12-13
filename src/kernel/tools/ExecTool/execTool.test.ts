import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ToolCatalogToken,
  WorkspaceProcessSandboxToken,
  createRuntime,
  createToolCatalog,
  definePlugin,
  type WorkspaceProcessSandbox,
} from "@vibeharness/sdk";
import { persistentSessions } from "../../context/Sessions/sessions.js";
import {
  listWorkspaceCheckpoints,
  restoreWorkspaceCheckpoint,
} from "../../context/Checkpoints/checkpoints.js";
import { exec } from "./execTool.js";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("exec tool captures its sandboxed file changes, including a failed command", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-exec-checkpoint-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "protected");
  const sessionsDirectory = join(root, "sessions");
  await Promise.all([
    mkdir(workspaceRoot),
    mkdir(protectedRoot),
    mkdir(sessionsDirectory),
  ]);
  const changedFile = join(workspaceRoot, "changed.txt");
  const createdFile = join(workspaceRoot, "created.txt");
  let sandboxCalls = 0;
  await writeFile(changedFile, "before", "utf8");

  const sandbox = definePlugin({
    name: "exec-checkpoint-test.sandbox",
    version: "1",
    provides: [WorkspaceProcessSandboxToken],
  }, (context) => {
    const processSandbox: WorkspaceProcessSandbox = {
      isolation: "os-enforced",
      async run({ command }) {
        sandboxCalls += 1;
        await writeFile(changedFile, `changed by ${command}`, "utf8");
        await writeFile(createdFile, "created by sandbox", "utf8");
        return {
          exitCode: 7,
          stdout: `partial command output\n${"x".repeat(20_000)}`,
          stderr: "command failed",
        };
      },
    };
    context.provide(WorkspaceProcessSandboxToken, processSandbox);
  });
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "exec-checkpoint-test.catalog", version: "1" }) },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: sandbox },
      { plugin: exec, config: { workspaceRoot, protectedRoot } },
      { plugin: spec },
      { plugin: enhance },
    ],
  });

  try {
    const result = await runtime.get(ToolCatalogToken).execute("exec", {
      command: "failing build",
    }, { sessionId: "session-1", runId: "run-1" });
    expect(result.isError).toBe(true);
    expect(result.fileChanges).toEqual([
      { path: "changed.txt", operation: "edit_file", added: 1, removed: 1 },
      { path: "created.txt", operation: "write_file", added: 1, removed: 0 },
    ]);
    expect(result.content).toContain("partial command output");
    const output = JSON.parse(result.content) as {
      fullOutputSavedTo: string;
    };
    expect(output.fullOutputSavedTo).toContain(".vibeharness/tool-output/exec-");
    expect(await readFile(join(workspaceRoot, output.fullOutputSavedTo), "utf8"))
      .toContain("command failed");
    expect(await readFile(changedFile, "utf8")).toBe("changed by failing build");
    expect(await listWorkspaceCheckpoints(sessionsDirectory, "session-1")).toHaveLength(1);

    await restoreWorkspaceCheckpoint({
      sessionsDirectory,
      sessionId: "session-1",
      checkpointId: "run-1",
      workspaceRoot,
    });
    expect(await readFile(changedFile, "utf8")).toBe("before");
    await expect(readFile(createdFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    const catalog = runtime.get(ToolCatalogToken);
    const enhanced = await catalog.execute("enhance", {
      tool: "exec",
      change: { operation: "set_max_command_characters", value: 3 },
    }, { sessionId: "session-1", runId: "exec-enhance" }, "meta");
    const inspected = await catalog.execute("spec", { tool: "exec" }, {
      sessionId: "session-1",
      runId: "exec-spec",
    }, "meta");
    const rejected = await catalog.execute("exec", { command: "longer" }, {
      sessionId: "session-1",
      runId: "exec-limited",
    });

    expect(enhanced.isError).not.toBe(true);
    expect(JSON.parse(inspected.content)).toMatchObject({
      programmable: true,
      state: { maxCommandCharacters: 3 },
    });
    expect(rejected.isError).toBe(true);
    expect(rejected.content).toContain("3-character limit");
    expect(sandboxCalls).toBe(1);
  } finally {
    await runtime.dispose();
  }
});
