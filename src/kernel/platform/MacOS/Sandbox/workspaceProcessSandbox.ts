import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childProcessEnvironment } from "../../childEnvironment.js";
import { buildShellCommandArgs, resolveHostShellProfile } from "../../shellEnvironment.js";
import { resolveSandboxRoots, runSandboxProcess } from "../../../process/sandboxProcess.js";
import type { WorkspaceProcessSandbox } from "@vibeharness/sdk";

/** Seatbelt restricts filesystem writes to registered folders and a private temp directory. */
export function macOSWorkspaceSandbox(registered: () => readonly string[]): WorkspaceProcessSandbox {
  return {
    isolation: "os-enforced",
    async run(request) {
      const executable = "/usr/bin/sandbox-exec";
      if (!existsSync(executable)) throw new Error("macOS sandbox-exec is unavailable. Restricted execution is disabled.");
      const roots = await resolveSandboxRoots(request.cwd, request.workspaceRoot, registered(), request.protectedRoots);
      const shell = resolveHostShellProfile("auto", { platform: "darwin" });
      if (!shell.ok) throw new Error(shell.error);
      const temp = await realpath(await mkdtemp(join(tmpdir(), "vibeharness-sandbox-")));
      try {
        const quote = (path: string) => JSON.stringify(path);
        const policy = [
          "(version 1)", "(allow default)", "(deny file-write*)",
          "(allow file-write* (literal \"/dev/null\"))",
          ...[...roots.writable, temp].map((path) => `(allow file-write* (subpath ${quote(path)}))`),
          ...roots.protectedPaths.map((path) => `(deny file-write* (subpath ${quote(path)}))`),
        ].join("\n");
        return await runSandboxProcess(executable, ["-p", policy, shell.profile.executable,
          ...buildShellCommandArgs(shell.profile, request.command)], roots.root,
          childProcessEnvironment(process.env, { TMPDIR: temp }), request.signal, request.onOutput);
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    },
  };
}
