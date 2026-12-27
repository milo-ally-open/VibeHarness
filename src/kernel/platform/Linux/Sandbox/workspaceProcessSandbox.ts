import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childProcessEnvironment } from "../../childEnvironment.js";
import { buildShellCommandArgs, resolveHostShellProfile } from "../../shellEnvironment.js";
import { toolRuntimeRoot } from "../../../runtimes/toolRuntime.js";
import { isWithinDirectory, resolveSandboxRoots, runSandboxProcess } from "../../../process/sandboxProcess.js";
import type { WorkspaceProcessSandbox } from "@vibeharness/sdk";

export function linuxWorkspaceSandbox(registered: () => readonly string[]): WorkspaceProcessSandbox {
  return {
    isolation: "os-enforced",
    async run(request) {
      const roots = await resolveSandboxRoots(request.cwd, request.workspaceRoot, registered(), request.protectedRoots);
      const runtime = toolRuntimeRoot();
      const bundled = runtime ? join(runtime, "sandbox", "bwrap") : undefined;
      const executable = bundled && existsSync(bundled) ? bundled : ["/usr/bin/bwrap", "/bin/bwrap"].find(existsSync);
      if (!executable) throw new Error("Linux workspace sandbox is missing. Prepare the bundled tool runtimes or install bubblewrap.");
      const shell = resolveHostShellProfile("auto", { platform: "linux" });
      if (!shell.ok) throw new Error(shell.error);
      const temp = await mkdtemp(join(tmpdir(), "vibeharness-sandbox-"));
      try {
        const args = [
          "--die-with-parent", "--new-session", "--unshare-user", "--unshare-pid",
          "--unshare-ipc", "--unshare-uts", "--cap-drop", "ALL",
          "--ro-bind", "/", "/", "--proc", "/proc", "--dev", "/dev",
        ];
        for (const root of roots.writable) args.push("--bind", root, root);
        args.push("--bind", temp, temp);
        for (const path of roots.protectedPaths) {
          if (roots.writable.some((root) => isWithinDirectory(root, path))) args.push("--ro-bind", path, path);
        }
        args.push("--setenv", "TMPDIR", temp, "--chdir", roots.root, "--", shell.profile.executable,
          ...buildShellCommandArgs(shell.profile, request.command));
        return await runSandboxProcess(executable, args, roots.root, childProcessEnvironment(), request.signal, request.onOutput);
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    },
  };
}
