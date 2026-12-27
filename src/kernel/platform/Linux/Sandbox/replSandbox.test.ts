import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import type { ToolCatalog, ToolExecutionContext } from "@vibeharness/tool";
import { toolRuntimeRoot } from "../../../runtimes/toolRuntime.js";
import { backgroundJobs } from "../../../runtimes/backgroundJobs.js";
import { ReplSessions } from "../../../tools/ReplTool/replSessions.js";
import { linuxWorkspaceSandbox } from "./workspaceProcessSandbox.js";

const runtime = toolRuntimeRoot();
test.skipIf(process.platform !== "linux" || !runtime || !existsSync(join(runtime, "sandbox", "bwrap")))(
  "bundled REPLs work through the Linux workspace sandbox", async () => {
    const temp = await mkdtemp(join(tmpdir(), "vh-repl-sandbox-"));
    const root = join(temp, "workspace"), protectedRoot = join(temp, "protected");
    await Promise.all([mkdir(root), mkdir(protectedRoot)]);
    const context: ToolExecutionContext = { sessionId: "linux-repl-test", runId: "run" };
    const sandbox = linuxWorkspaceSandbox(() => [root]);
    const catalog = {
      async execute(_name: string, args: { command: string }) {
        const id = backgroundJobs.start(context.sessionId, args.command, async (signal) => {
          const result = await sandbox.run({ command: args.command, cwd: root, workspaceRoot: root, protectedRoots: [protectedRoot], signal });
          return { content: JSON.stringify(result), ...(result.exitCode ? { isError: true } : {}) };
        });
        backgroundJobs.detach(context.sessionId, id);
        return { content: JSON.stringify({ id }) };
      },
    } as unknown as ToolCatalog;
    const sessions = new ReplSessions(catalog, backgroundJobs);
    try {
      for (const language of ["python", "node"] as const) {
        const setup = language === "python" ? "x = 41" : "let x = 41";
        expect((await sessions.execute(language, setup, root, "test", false, context)).failed).toBe(false);
        expect((await sessions.execute(language, "x + 1", root, "test", false, context)).stdout.trim()).toBe("42");
        expect((await sessions.execute(language, "missing_variable", root, "test", false, context)).failed).toBe(true);
        const asyncCell = language === "python"
          ? "import asyncio\nawait asyncio.sleep(0, result=x + 2)"
          : "await Promise.resolve(x + 2)";
        expect((await sessions.execute(language, asyncCell, root, "test", false, context)).stdout.trim()).toBe("43");
      }
    } finally {
      await sessions.dispose();
      await backgroundJobs.dispose();
      await rm(temp, { recursive: true, force: true });
    }
  }, 45000,
);
