import {
  createNumericToolProgram,
  definePlugin,
  defineTool,
  ToolCatalogToken,
  WorkspaceProcessSandboxToken,
  type ToolCatalog,
  type WorkspaceProcessSandbox,
} from "@vibeharness/sdk";
import { spawn } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import type { ToolExecutionContext, ToolFileChange } from "@vibeharness/tool";
import {
  BackgroundJobsToken,
  type BackgroundJobs,
  type JobOutput,
} from "../../runtimes/backgroundJobs.js";
import { SessionDirectoryToken } from "../../context/Sessions/sessions.js";
import { captureWorkspaceProcess } from "../../context/Checkpoints/checkpoints.js";
import { boundToolOutput } from "../../context/ToolOutput/toolOutput.js";
import { childProcessEnvironment } from "../../platform/childEnvironment.js";
import {
  buildShellCommandArgs,
  describeHostExecutionEnvironment,
  detectHostShellProfile,
  resolveHostShellProfile,
  type HostShellProfile,
  type RequestedShell,
} from "../../platform/shellEnvironment.js";
import {
  findWorkspaceFolder,
  resolvePluginWorkspaceFolders,
  SessionAccessPolicyToken,
  sessionHasFullAccess,
  WorkspaceFolderRegistryToken,
} from "../../workspace/Folders/workspaceFolders.js";

const MAX_UNRESTRICTED_CAPTURE_BYTES = 2 * 1024 * 1024;

function appendBounded(chunks: Buffer[], currentBytes: number, chunk: Buffer): number {
  if (currentBytes >= MAX_UNRESTRICTED_CAPTURE_BYTES) return currentBytes;
  const remaining = MAX_UNRESTRICTED_CAPTURE_BYTES - currentBytes;
  chunks.push(chunk.length <= remaining ? chunk : chunk.subarray(0, remaining));
  return currentBytes + Math.min(chunk.length, remaining);
}

function capturedText(chunks: readonly Buffer[], bytes: number): string {
  const text = Buffer.concat(chunks).toString("utf8");
  return bytes >= MAX_UNRESTRICTED_CAPTURE_BYTES ? `${text}\n[Output capture limit reached.]` : text;
}

function resolveRequestedShellChoice(
  command: string,
  requestedShell: RequestedShell | undefined,
  defaultProfile: HostShellProfile,
): RequestedShell {
  if (requestedShell && requestedShell !== "auto") return requestedShell;
  // On Windows, if the caller explicitly invokes `cmd /c ...`, honor cmd directly (~45ms) instead of nesting inside PowerShell.
  if (
    defaultProfile.platform === "win32"
    && /^(?:cmd(?:\.exe)?)\s+(?:\/[ds]\s+)*\/c\s+/i.test(command.trim())
    && defaultProfile.availableShells.includes("cmd")
  ) {
    return "cmd";
  }
  return "auto";
}

async function runHostCommandUnrestricted(input: {
  readonly command: string;
  readonly cwd: string;
  readonly profile: HostShellProfile;
  readonly signal?: AbortSignal;
  readonly onOutput?: JobOutput;
}): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  if (input.signal?.aborted) {
    throw input.signal.reason ?? new DOMException("The command was cancelled.", "AbortError");
  }
  const executable = input.profile.executable;
  const args = [...buildShellCommandArgs(input.profile, input.command)];

  return await new Promise((resolveResult, reject) => {
    const child = spawn(executable, args, {
      cwd: input.cwd,
      env: childProcessEnvironment(process.env),
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    const cancel = () => {
      if (!child.pid) return;
      if (process.platform === "win32") {
        const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        killer.on("error", () => child.kill());
      } else {
        try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill(); }
      }
    };
    if (input.signal?.aborted) cancel();
    else input.signal?.addEventListener("abort", cancel, { once: true });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    child.stdout.on("data", (chunk: Buffer | string) => {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutBytes = appendBounded(stdout, stdoutBytes, data);
      input.onOutput?.("stdout", data);
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stderrBytes = appendBounded(stderr, stderrBytes, data);
      input.onOutput?.("stderr", data);
    });
    child.once("error", (error) => { input.signal?.removeEventListener("abort", cancel); reject(error); });
    child.once("close", (code) => {
      input.signal?.removeEventListener("abort", cancel);
      resolveResult({
        exitCode: code ?? 1,
        stdout: capturedText(stdout, stdoutBytes),
        stderr: capturedText(stderr, stderrBytes),
      });
    });
  });
}

function isWithinDirectory(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  protectedRoot: z.string().min(1),
});

export const exec = definePlugin({
  name: "@vibeharness/agent.exec",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken, SessionDirectoryToken, BackgroundJobsToken],
  optionalInject: [WorkspaceProcessSandboxToken, WorkspaceFolderRegistryToken, SessionAccessPolicyToken],
}, async (context) => {
  const root = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const sandbox = context.has(WorkspaceProcessSandboxToken)
    ? context.get(WorkspaceProcessSandboxToken) as WorkspaceProcessSandbox
    : undefined;
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const sessionsDirectory = context.get(SessionDirectoryToken);
  const jobs: BackgroundJobs = context.get(BackgroundJobsToken);
  const defaultShellProfile = detectHostShellProfile();
  const hostEnvironmentDescription = describeHostExecutionEnvironment(defaultShellProfile);
  const commandProgram = createNumericToolProgram({
    toolId: "exec",
    operation: "set_max_command_characters",
    setting: "maxCommandCharacters",
    initialValue: 4_000,
    minimum: 1,
    maximum: 4_000,
    constraints: [
      "A command is limited to 1 through 4000 characters.",
      "The OS-enforced sandbox, workspace scope, protected roots, and host approval requirements cannot be changed.",
    ],
  });
  const tool = defineTool({
    definition: {
      name: "exec",
      description: [
        "Run a shell command on the host machine.",
        "Set background=true for long-running commands. Use background_jobs to inspect, wait for, or cancel the returned job ID.",
        hostEnvironmentDescription,
        "Optional `shell` overrides the auto-selected shell (`auto`, `pwsh`, `powershell`, `cmd`, `bash`, `zsh`, `sh`) in Full Access mode.",
        "In restricted modes it runs through a host configured OS-enforced workspace sandbox; in full access mode it can run across the host machine and accept any working directory via cwd (pass outside paths via cwd when operating outside the workspace).",
      ].join(" "),
      inputSchema: z.object({
        command: z.string().min(1).max(4000),
        background: z.boolean().optional(),
        folder: z.string().trim().min(1).optional(),
        cwd: z.string().trim().min(1).optional(),
        shell: z.enum(["auto", "pwsh", "powershell", "cmd", "bash", "zsh", "sh"]).optional(),
      }),
      timeoutMs: 120_000,
      permissions: ["workspace:exec"],
      taskWorkspace: true,
    },
    execute: async ({ command, folder, cwd, shell, background }, execution) => {
      const run = async (execution: ToolExecutionContext, onOutput: JobOutput) => {
      if (command.length > commandProgram.value()) {
        return {
          content: `Command exceeds the configured ${commandProgram.value()}-character limit.`,
          isError: true,
        };
      }
      const fullAccess = await sessionHasFullAccess(context, execution.sessionId);
      const workspaceFolders = resolvePluginWorkspaceFolders(context, root);
      const targetFolder = folder
        ? findWorkspaceFolder(workspaceFolders, folder)
        : workspaceFolders[0];
      if (!targetFolder && !fullAccess) {
        return {
          content: `Unknown workspace folder "${folder}". Available folders: ${workspaceFolders.map((entry) => entry.alias).join(", ")}.`,
          isError: true,
        };
      }

      if (fullAccess) {
        const effectiveShellChoice = resolveRequestedShellChoice(command, shell, defaultShellProfile);
        const shellResolution = resolveHostShellProfile(effectiveShellChoice);
        if (!shellResolution.ok) {
          return {
            content: shellResolution.error,
            isError: true,
          };
        }
        if (folder && !targetFolder && !isAbsolute(folder.trim())) {
          return {
            content: `Unknown workspace folder "${folder}". Available folders: ${workspaceFolders.map((entry) => entry.alias).join(", ")}.`,
            isError: true,
          };
        }
        const baseRoot = targetFolder
          ? await realpath(targetFolder.path).catch(() => resolve(targetFolder.path))
          : folder && isAbsolute(folder.trim())
            ? await realpath(resolve(folder.trim())).catch(() => resolve(folder.trim()))
            : root;
        const resolvedCwd = cwd
          ? await realpath(resolve(baseRoot, cwd)).catch(() => resolve(baseRoot, cwd))
          : baseRoot;
        const cwdStat = await stat(resolvedCwd).catch(() => undefined);
        if (!cwdStat?.isDirectory()) {
          return {
            content: `Working directory does not exist or is not a directory: ${resolvedCwd}`,
            isError: true,
          };
        }

        const writableScopes = await Promise.all(
          workspaceFolders
            .map(async (entry) => ({
              root: await realpath(entry.path),
              alias: entry.alias,
            })),
        );
        const insideWorkspace = writableScopes.some((scope) => isWithinDirectory(scope.root, resolvedCwd));
        let fileChanges: readonly ToolFileChange[] = [];
        const result = insideWorkspace
          ? await captureWorkspaceProcess({
              sessionsDirectory,
              sessionId: execution.sessionId,
              runId: execution.runId,
              workspaceRoot: baseRoot,
              ...(workspaceFolders.length > 1 ? { folderScopes: writableScopes } : {}),
              onFilesChanged: (changes) => { fileChanges = [...changes]; },
              mutate: () => runHostCommandUnrestricted({
                command,
                cwd: resolvedCwd,
                profile: shellResolution.profile,
                onOutput,
                ...(execution.signal === undefined ? {} : { signal: execution.signal }),
              }),
            })
          : await runHostCommandUnrestricted({
              command,
              cwd: resolvedCwd,
              profile: shellResolution.profile,
              onOutput,
              ...(execution.signal === undefined ? {} : { signal: execution.signal }),
            });

        const fullOutput = `STDOUT:\n${result.stdout}\n\nSTDERR:\n${result.stderr}`;
        const output = await boundToolOutput(root, "exec", fullOutput);
        const content = output.truncated
          ? JSON.stringify({
              exitCode: result.exitCode,
              output: output.content,
              fullOutputSavedTo: output.artifactPath,
            })
          : JSON.stringify(result);
        return {
          content,
          ...(result.exitCode === 0 ? {} : { isError: true }),
          ...(fileChanges.length === 0 ? {} : { fileChanges }),
        };
      }

      if (shell && shell !== "auto" && shell !== defaultShellProfile.shellKind) {
        return {
          content: `Selecting custom shell "${shell}" requires Full Access mode; restricted sandbox uses ${defaultShellProfile.displayName}.`,
          isError: true,
        };
      }
      if (!sandbox) {
        return {
          content: "Execution is disabled: no OS-enforced workspace sandbox is configured by the host.",
          isError: true,
        };
      }
      if (sandbox.isolation !== "os-enforced") {
        return {
          content: "Execution rejected: the host sandbox does not attest OS-enforced isolation.",
          isError: true,
        };
      }
      if (!targetFolder) {
        return {
          content: `Unknown workspace folder "${folder}". Available folders: ${workspaceFolders.map((entry) => entry.alias).join(", ")}.`,
          isError: true,
        };
      }
      const targetRoot = await realpath(targetFolder.path);
      if (cwd) {
        const requestedCwd = await realpath(resolve(targetRoot, cwd)).catch(() => resolve(targetRoot, cwd));
        if (requestedCwd.toLowerCase() !== targetRoot.toLowerCase()) {
          return {
            content: "Execution outside the workspace working directory requires Full Access mode.",
            isError: true,
          };
        }
      }
      const writableScopes = await Promise.all(
        workspaceFolders
          .map(async (entry) => ({
            root: await realpath(entry.path),
            alias: entry.alias,
          })),
      );
      let fileChanges: readonly ToolFileChange[] = [];
      const result = await captureWorkspaceProcess({
        sessionsDirectory,
        sessionId: execution.sessionId,
        runId: execution.runId,
        workspaceRoot: targetRoot,
        ...(workspaceFolders.length > 1 ? { folderScopes: writableScopes } : {}),
        onFilesChanged: (changes) => { fileChanges = [...changes]; },
        mutate: () => sandbox.run({
          command,
          cwd: targetRoot,
          workspaceRoot: targetRoot,
          protectedRoots: [protectedRoot],
          onOutput,
          ...(execution.signal === undefined ? {} : { signal: execution.signal }),
        }),
      });
      const fullOutput = `STDOUT:\n${result.stdout}\n\nSTDERR:\n${result.stderr}`;
      const output = await boundToolOutput(root, "exec", fullOutput);
      const content = output.truncated
        ? JSON.stringify({
            exitCode: result.exitCode,
            output: output.content,
            fullOutputSavedTo: output.artifactPath,
          })
        : JSON.stringify(result);
      return {
        content,
        ...(result.exitCode === 0 ? {} : { isError: true }),
        ...(fileChanges.length === 0 ? {} : { fileChanges }),
      };
      };
      if (execution.signal?.aborted) throw execution.signal.reason;
      const id = jobs.start(execution.sessionId, command, (signal, output) => run({ ...execution, signal }, output), execution.toolCallId);
      if (background) {
        jobs.detach(execution.sessionId, id);
        return { content: JSON.stringify({ id, status: "running" }) };
      }
      return jobs.foreground(execution.sessionId, id, execution.signal);
    },
    program: commandProgram.program,
    commitCandidate: commandProgram.commitCandidate,
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => { registration.dispose(); };
});
