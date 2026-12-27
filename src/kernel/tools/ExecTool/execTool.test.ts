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
import { backgroundJobsPlugin, BackgroundJobsToken } from "../../runtimes/backgroundJobs.js";
import { persistentSessions } from "../../context/Sessions/sessions.js";
import {
  listWorkspaceCheckpoints,
  restoreWorkspaceCheckpoint,
} from "../../context/Checkpoints/checkpoints.js";
import { exec } from "./execTool.js";
import { backgroundTool } from "../BackgroundTool/backgroundTool.js";
import { enhance } from "../EnhanceTool/enhanceTool.js";
import { spec } from "../SpecTool/specTool.js";
import { SessionAccessPolicyToken } from "../../workspace/Folders/workspaceFolders.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("background exec exposes live output and cancellation to the owning session", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-exec-background-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace"), protectedRoot = join(root, "protected");
  const sessionsDirectory = join(root, "sessions");
  await Promise.all([mkdir(workspaceRoot), mkdir(protectedRoot), mkdir(sessionsDirectory)]);
  const sandbox = definePlugin({
    name: "exec-background-test.sandbox", version: "1", provides: [WorkspaceProcessSandboxToken],
  }, (context) => {
    context.provide(WorkspaceProcessSandboxToken, {
      isolation: "os-enforced",
      async run(request) {
        request.onOutput?.("stdout", Buffer.from("working\n"));
        await new Promise<void>((resolve) => {
          if (request.signal?.aborted) resolve();
          else request.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return { exitCode: 1, stdout: "working\n", stderr: "" };
      },
    });
  });
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "exec-background-test.catalog", version: "1" }) },
      { plugin: backgroundJobsPlugin },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: sandbox },
      { plugin: exec, config: { workspaceRoot, protectedRoot } },
      { plugin: backgroundTool },
    ],
  });
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const context = { sessionId: "background-owner", runId: "background-run" };
    const started = await catalog.execute("exec", { command: "long task", background: true }, context);
    const { id } = JSON.parse(started.content) as { id: string };
    let status = await catalog.execute("background_jobs", { action: "status", id }, context);
    for (let i = 0; i < 100 && !status.content.includes("working"); i++) {
      await Bun.sleep(20);
      status = await catalog.execute("background_jobs", { action: "status", id }, context);
    }
    expect(JSON.parse(status.content)).toMatchObject({ status: "running", output: "working\n" });
    expect(JSON.parse((await catalog.execute("background_jobs", { action: "list" }, context)).content))
      .toEqual([expect.objectContaining({ id, command: "long task", status: "running", isDetached: true })]);
    expect(runtime.get(BackgroundJobsToken).list(context.sessionId))
      .toEqual([expect.objectContaining({ id, command: "long task", status: "running", isDetached: true })]);
    const denied = await catalog.execute("background_jobs", { action: "status", id }, { ...context, sessionId: "other" });
    expect(denied.isError).toBe(true);
    await catalog.execute("background_jobs", { action: "cancel", id }, context);
    const finished = await catalog.execute("background_jobs", { action: "wait", id, timeout_ms: 1000 }, context);
    expect(JSON.parse(finished.content)).toMatchObject({ status: "cancelled" });
  } finally { await runtime.dispose(); }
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
      { plugin: backgroundJobsPlugin },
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

test("exec tool allows unrestricted host execution with external cwd in Full Access mode", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-exec-full-"));
  roots.push(root);
  const workspaceRoot = join(root, "workspace");
  const protectedRoot = join(root, "protected");
  const sessionsDirectory = join(root, "sessions");
  const externalDir = join(root, "external-dir");
  await Promise.all([
    mkdir(workspaceRoot),
    mkdir(protectedRoot),
    mkdir(sessionsDirectory),
    mkdir(externalDir),
  ]);

  let sandboxCalls = 0;
  const sandbox = definePlugin({
    name: "exec-full-test.sandbox",
    version: "1",
    provides: [WorkspaceProcessSandboxToken],
  }, (context) => {
    const provider: WorkspaceProcessSandbox = {
      isolation: "os-enforced",
      async run() {
        sandboxCalls += 1;
        return { exitCode: 0, stdout: "sandbox", stderr: "" };
      },
    };
    context.provide(WorkspaceProcessSandboxToken, provider);
  });

  const accessPolicy = definePlugin({
    name: "exec-full-test.access",
    version: "1",
    provides: [SessionAccessPolicyToken],
  }, (context) => {
    context.provide(SessionAccessPolicyToken, {
      isFullAccess: (sessionId) => sessionId === "full-session" || sessionId === "full-child",
    });
  });

  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "exec-full-test.catalog", version: "1" }) },
      { plugin: backgroundJobsPlugin },
      { plugin: persistentSessions, config: { directory: sessionsDirectory } },
      { plugin: sandbox },
      { plugin: accessPolicy },
      { plugin: exec, config: { workspaceRoot, protectedRoot } },
    ],
  });
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const blockedOutside = await catalog.execute("exec", {
      command: "echo hi",
      cwd: externalDir,
    }, { sessionId: "ask-session", runId: "r-ask" });
    expect(blockedOutside.isError).toBe(true);
    expect(blockedOutside.content).toContain("Full Access mode");
    expect(sandboxCalls).toBe(0);

    const externalFile = join(externalDir, "host-created.txt");
    const command = process.platform === "win32"
      ? `Set-Content -LiteralPath '${externalFile}' -Value 'host-ok'`
      : `printf 'host-ok' > '${externalFile}'`;
    const fullResult = await catalog.execute("exec", {
      command,
      cwd: externalDir,
    }, { sessionId: "full-child", runId: "r-full" });
    expect(fullResult.isError).not.toBe(true);
    expect(sandboxCalls).toBe(0);
    expect(await readFile(externalFile, "utf8")).toContain("host-ok");

    // Nested shell wrapper + UTF-8 non-ASCII path handling + explicit shell override
    const utf8File = join(externalDir, "下载测试.txt");
    const wrappedCommand = process.platform === "win32"
      ? `powershell -NoProfile -Command "Set-Content -LiteralPath '${utf8File}' -Value '你好UTF8'; Write-Output '输出UTF8'"`
      : `sh -c "printf '你好UTF8' > '${utf8File}'; printf '输出UTF8'"`;
    const wrappedResult = await catalog.execute("exec", {
      command: wrappedCommand,
      cwd: externalDir,
    }, { sessionId: "full-session", runId: "r-wrapped" });
    expect(wrappedResult.isError).not.toBe(true);
    expect((await readFile(utf8File, "utf8")).replace(/^\uFEFF/, "").trim()).toBe("你好UTF8");
    expect(JSON.parse(wrappedResult.content).stdout).toContain("输出UTF8");

    if (process.platform === "win32") {
      const cmdResult = await catalog.execute("exec", {
        command: "echo fast-cmd-ok",
        cwd: externalDir,
        shell: "cmd",
      }, { sessionId: "full-session", runId: "r-cmd" });
      expect(cmdResult.isError).not.toBe(true);
      expect(JSON.parse(cmdResult.content).stdout).toContain("fast-cmd-ok");

      const restrictedCmd = await catalog.execute("exec", {
        command: "echo nope",
        shell: "cmd",
      }, { sessionId: "ask-session", runId: "r-restricted-cmd" });
      expect(restrictedCmd.isError).toBe(true);
      expect(restrictedCmd.content).toContain("Full Access mode");
    }

    const execDef = catalog.list().find((entry) => entry.definition.name === "exec");
    expect(execDef?.definition.description).toContain("Host environment: OS=");
  } finally {
    await runtime.dispose();
  }
});
