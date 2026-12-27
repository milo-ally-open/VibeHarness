import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolCatalog, ToolExecutionContext } from "@vibeharness/tool";
import { backgroundJobs } from "../../../runtimes/backgroundJobs.js";
import { bundledToolExecutable } from "../../../runtimes/toolRuntime.js";
import { ReplSessions } from "../../../tools/ReplTool/replSessions.js";
import { macOSWorkspaceSandbox } from "./workspaceProcessSandbox.js";

test.skipIf(process.platform !== "darwin" || !bundledToolExecutable("python") || !bundledToolExecutable("node"))(
  "bundled REPLs work through the macOS Seatbelt sandbox", async () => {
    const temp = await mkdtemp(join(tmpdir(), "vh-repl-sandbox-"));
    const root = join(temp, "workspace"), protectedRoot = join(temp, "protected");
    await Promise.all([mkdir(root), mkdir(protectedRoot)]);
    const sandbox = macOSWorkspaceSandbox(() => [root]);
    const context: ToolExecutionContext = { sessionId: "macos-repl-test", runId: "run" };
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
      }
    } finally {
      await sessions.dispose();
      await backgroundJobs.dispose();
      await rm(temp, { recursive: true, force: true });
    }
  }, 60_000,
);
