import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import type { ToolCatalog, ToolExecutionContext } from "@vibeharness/tool";
import { bundledToolExecutable, toolProcessEnvironment } from "../../runtimes/toolRuntime.js";
import { backgroundJobs } from "../../runtimes/backgroundJobs.js";
import { ReplSessions } from "./replSessions.js";
import { workerCommand } from "./replWorkers.js";

test("worker commands fit the exec transport limit", () => {
  for (const language of ["python", "node"] as const) {
    expect(workerCommand(language, 12345, "token").length).toBeLessThan(4000);
  }
});

test.skipIf(!bundledToolExecutable("python") || !bundledToolExecutable("node"))(
  "bundled REPL workers retain variables and recover from errors",
  async () => {
    const context: ToolExecutionContext = { sessionId: "test-repl", runId: "run" };
    const catalog = {
      async execute(_name: string, args: { command: string }) {
        const id = backgroundJobs.start(context.sessionId, args.command, (signal) => new Promise((resolve) => {
          const shell = process.platform === "win32" ? "powershell.exe" : "/bin/sh";
          const flags = process.platform === "win32" ? ["-NoProfile", "-Command"] : ["-c"];
          const child = spawn(shell, [...flags, args.command], {
            env: toolProcessEnvironment(process.env), signal, stdio: "ignore", windowsHide: true,
          });
          child.on("error", () => resolve({ content: "worker stopped", isError: true }));
          child.on("close", (code) => resolve({ content: String(code), ...(code ? { isError: true } : {}) }));
        }));
        backgroundJobs.detach(context.sessionId, id);
        return { content: JSON.stringify({ id, status: "running" }) };
      },
    } as unknown as ToolCatalog;
    const sessions = new ReplSessions(catalog, backgroundJobs);
    try {
      for (const language of ["python", "node"] as const) {
        const first = language === "python" ? "x = 41" : "let x = 41";
        const second = await sessions.execute(language, "x + 1", undefined, "default", false, context);
        // The first cell establishes the namespace before the expression.
        expect(second.failed).toBe(true);
        expect((await sessions.execute(language, first, undefined, "default", false, context)).failed).toBe(false);
        expect((await sessions.execute(language, "x + 1", undefined, "default", false, context)).stdout.trim()).toBe("42");
        const asynchronous = language === "python"
          ? "import asyncio\nawait asyncio.sleep(0, result=x + 2)"
          : "await Promise.resolve(x + 2)";
        expect((await sessions.execute(language, asynchronous, undefined, "default", false, context)).stdout.trim()).toBe("43");
        const outputCell = language === "python"
          ? "import sys\nprint('hello')\nprint('problem', file=sys.stderr)"
          : "console.log('hello'); console.error('problem')";
        const output = await sessions.execute(language, outputCell, undefined, "default", false, context);
        expect(output.stdout).toContain("hello");
        expect(output.stderr).toContain("problem");
        const bounded = language === "python"
          ? "print('x' * 1000100)"
          : "console.log('x'.repeat(1000100))";
        expect((await sessions.execute(language, bounded, undefined, "default", false, context)).stdout.length).toBe(1_000_000);
        const imported = language === "python"
          ? "import math\nmath.sqrt(81)"
          : "require('node:path').basename('/a/b')";
        expect((await sessions.execute(language, imported, undefined, "default", false, context)).stdout.trim())
          .toBe(language === "python" ? "9.0" : "'b'");
        expect((await sessions.execute(language, "x + 1", undefined, "isolated", false, context)).failed).toBe(true);
        expect((await sessions.execute(language, "x + 1", undefined, "default", true, context)).failed).toBe(true);
      }
    } finally {
      await sessions.dispose();
      await backgroundJobs.dispose();
    }
  },
  45000,
);
