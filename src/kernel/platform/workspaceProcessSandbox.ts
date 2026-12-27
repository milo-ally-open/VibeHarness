import { definePlugin, WorkspaceProcessSandboxToken } from "@vibeharness/sdk";
import { WorkspaceFolderRegistryToken } from "../workspace/Folders/workspaceFolders.js";
import { linuxWorkspaceSandbox } from "./Linux/Sandbox/workspaceProcessSandbox.js";
import { macOSWorkspaceSandbox } from "./MacOS/Sandbox/workspaceProcessSandbox.js";
import { windowsWorkspaceProcessSandboxPlugin } from "./Windows/Sandbox/workspaceProcessSandbox.js";

function posixWorkspaceProcessSandboxPlugin() {
  return definePlugin({
    name: "@vibeharness/agent.workspace-sandbox",
    version: "0.1.0",
    optionalInject: [WorkspaceFolderRegistryToken],
    provides: [WorkspaceProcessSandboxToken],
  }, (context) => {
    const registry = context.has(WorkspaceFolderRegistryToken) ? context.get(WorkspaceFolderRegistryToken) : undefined;
    const registered = () => registry?.list().map((entry) => entry.path) ?? [];
    const sandbox = process.platform === "linux" ? linuxWorkspaceSandbox(registered)
      : process.platform === "darwin" ? macOSWorkspaceSandbox(registered)
        : { isolation: "os-enforced" as const, async run(): Promise<never> {
          throw new Error(`Workspace sandbox is unavailable on ${process.platform}.`);
        } };
    context.provide(WorkspaceProcessSandboxToken, sandbox);
  });
}

export const workspaceProcessSandbox = process.platform === "win32"
  ? windowsWorkspaceProcessSandboxPlugin()
  : posixWorkspaceProcessSandboxPlugin();
