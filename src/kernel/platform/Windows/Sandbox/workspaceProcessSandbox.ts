import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  definePlugin,
  WorkspaceProcessSandboxToken,
  type WorkspaceProcessSandbox,
} from "@vibeharness/sdk";
import {
  WorkspaceFolderRegistryToken,
} from "../../../workspace/Folders/workspaceFolders.js";
import { childProcessEnvironment } from "../../childEnvironment.js";
import { buildShellCommandArgs, resolveHostShellProfile } from "../../shellEnvironment.js";
import { onAbort } from "./abortSignal.js";
import { buildRunnerArgv } from "./runner-args.js";
import { cleanupOldSandboxTempDirsOnce } from "./sandboxTemp.js";

const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;
const RUNNER_RELATIVE_PATH = "src/kernel/platform/Windows/Sandbox/Native/runner.ts";

function projectRoot(): string {
  if (process.env.VIBEHARNESS_PROJECT_ROOT) return resolve(process.env.VIBEHARNESS_PROJECT_ROOT);
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../../../..");
}

function runnerPath(): string {
  return join(projectRoot(), RUNNER_RELATIVE_PATH);
}

function sandboxTempRoot(): string {
  return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "VibeHarness", "sandbox-temp");
}

function appendBounded(chunks: Buffer[], currentBytes: number, chunk: Buffer): number {
  if (currentBytes >= MAX_CAPTURE_BYTES) return currentBytes;
  const remaining = MAX_CAPTURE_BYTES - currentBytes;
  chunks.push(chunk.length <= remaining ? chunk : chunk.subarray(0, remaining));
  return currentBytes + Math.min(chunk.length, remaining);
}

function capturedText(chunks: readonly Buffer[], bytes: number): string {
  const text = Buffer.concat(chunks).toString("utf8");
  return bytes >= MAX_CAPTURE_BYTES ? `${text}\n[Output capture limit reached.]` : text;
}

/** Windows workspace-write provider. The child command is only ever launched by the ACL runner. */
export function windowsWorkspaceProcessSandboxPlugin() {
  return definePlugin({
    name: "@vibeharness/agent.workspace-sandbox",
    version: "0.1.0",
    optionalInject: [WorkspaceFolderRegistryToken],
    provides: [WorkspaceProcessSandboxToken],
  }, (context) => {
    const folderRegistry = context.has(WorkspaceFolderRegistryToken)
      ? context.get(WorkspaceFolderRegistryToken)
      : undefined;
    const sandbox: WorkspaceProcessSandbox = {
      isolation: "os-enforced",
      async run(request) {
        if (process.platform !== "win32") {
          throw new Error("OS-enforced command isolation is currently available only on Windows.");
        }
        if (request.signal?.aborted) {
          throw new DOMException("The sandboxed command was cancelled.", "AbortError");
        }
        const workspaceRoot = await realpath(request.workspaceRoot);
        const cwd = await realpath(request.cwd);
        if (workspaceRoot.toLocaleLowerCase() !== cwd.toLocaleLowerCase()) {
          throw new Error("Sandboxed commands must run at the selected workspace root.");
        }
        const registeredWritableRoots: string[] = [];
        if (folderRegistry) {
          const registeredFolders = folderRegistry.list();
          if (registeredFolders.length > 0) {
            const canonicalWritable = await Promise.all(
              registeredFolders
                .map((entry) => realpath(entry.path)),
            );
            const targetKey = workspaceRoot.toLocaleLowerCase();
            if (!canonicalWritable.some((entry) => entry.toLocaleLowerCase() === targetKey)) {
              throw new Error("Sandboxed command target folder is not registered.");
            }
            for (const entry of canonicalWritable) {
              if (entry.toLocaleLowerCase() !== targetKey) {
                registeredWritableRoots.push(entry);
              }
            }
          }
        }
        const runner = runnerPath();
        if (!existsSync(runner)) throw new Error(`Windows sandbox runner is missing: ${runner}`);
        const bun = process.env.VIBEHARNESS_BUN_EXECUTABLE || process.execPath;
        if (!existsSync(bun)) throw new Error(`Bun runtime for the Windows sandbox is missing: ${bun}`);
        const pwshProfile = resolveHostShellProfile("pwsh", { platform: "win32" });
        const psProfile = pwshProfile.ok
          ? pwshProfile
          : resolveHostShellProfile("powershell", { platform: "win32" });
        if (!psProfile.ok) {
          throw new Error("PowerShell could not be located for the sandboxed command.");
        }
        const protectedRoots = await Promise.all(request.protectedRoots.map((root) => realpath(root)));
        const tempRoot = sandboxTempRoot();
        await mkdir(tempRoot, { recursive: true });
        await cleanupOldSandboxTempDirsOnce(tempRoot);
        const privateTemp = join(tempRoot, `mb-${randomUUID()}`);
        let runnerOwnsPrivateTemp = false;
        try {
          await mkdir(privateTemp);
          const cancelFile = join(privateTemp, "cancel");
          await writeFile(cancelFile, "");
          const argv = buildRunnerArgv({
            action: "run",
            workspace: workspaceRoot,
            writableRoots: registeredWritableRoots,
            protectedRoots,
            tempRoot,
            privateTemp,
            cancelFile,
            mode: "workspace-write",
            executable: psProfile.profile.executable,
            args: [...buildShellCommandArgs(psProfile.profile, request.command)],
          });
          const environment = childProcessEnvironment(process.env);
          if (request.signal?.aborted) {
            throw new DOMException("The sandboxed command was cancelled.", "AbortError");
          }
          const child = spawn(bun, [runner, ...argv], {
            cwd: workspaceRoot,
            env: environment,
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
          });
          runnerOwnsPrivateTemp = true;
          const stdout: Buffer[] = [];
          const stderr: Buffer[] = [];
          let stdoutBytes = 0;
          let stderrBytes = 0;
          child.stdout.on("data", (chunk: Buffer | string) => {
            const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            stdoutBytes = appendBounded(stdout, stdoutBytes, data);
            request.onOutput?.("stdout", data);
          });
          child.stderr.on("data", (chunk: Buffer | string) => {
            const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            stderrBytes = appendBounded(stderr, stderrBytes, data);
            request.onOutput?.("stderr", data);
          });
          return await new Promise((resolveResult, reject) => {
            const cancelRunner = () => {
              void writeFile(cancelFile, "cancel").catch(() => undefined);
            };
            const removeAbortListener = onAbort(request.signal, cancelRunner);
            child.once("error", reject);
            child.once("close", (code) => {
              removeAbortListener();
              void rm(privateTemp, { recursive: true, force: true }).catch(() => undefined);
              resolveResult({
                exitCode: code ?? 1,
                stdout: capturedText(stdout, stdoutBytes),
                stderr: capturedText(stderr, stderrBytes),
              });
            });
          });
        } finally {
          // Failures before spawn leave no runner to revoke/delete its private temp.
          if (!runnerOwnsPrivateTemp) {
            await rm(privateTemp, { recursive: true, force: true }).catch(() => undefined);
          }
        }
      },
    };
    context.provide(WorkspaceProcessSandboxToken, sandbox);
  });
}

export const workspaceProcessSandbox = windowsWorkspaceProcessSandboxPlugin();
