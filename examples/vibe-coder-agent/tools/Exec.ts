import { definePlugin, WorkspaceProcessSandboxToken, type WorkspaceProcessSandbox } from "@vibeharness/system";
import { ToolCatalogToken, type ToolCatalog } from "@vibeharness/tool";
import { defineTool } from "@vibeharness/sdk";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";

const configSchema = z.object({ workspaceRoot: z.string().min(1), protectedRoot: z.string().min(1) });

export const execPlugin = definePlugin({
  name: "@vibeharness/vibe-coder-agent.exec",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken],
  optionalInject: [WorkspaceProcessSandboxToken],
}, async (context) => {
  const root = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const sandbox = context.has(WorkspaceProcessSandboxToken)
    ? context.get(WorkspaceProcessSandboxToken) as WorkspaceProcessSandbox
    : undefined;
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const tool = defineTool({
    definition: {
      name: "exec",
      description: "Run a command only through a host configured OS-enforced workspace sandbox.",
      inputSchema: z.object({ command: z.string().min(1).max(4000) }),
      timeoutMs: 120_000,
      permissions: ["workspace:exec"],
      taskWorkspace: true,
    },
    execute: async ({ command }, execution) => {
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
      const result = await sandbox.run({
        command,
        cwd: root,
        workspaceRoot: root,
        protectedRoots: [protectedRoot],
        ...(execution.signal === undefined ? {} : { signal: execution.signal }),
      });
      return {
        content: JSON.stringify(result),
        ...(result.exitCode === 0 ? {} : { isError: true }),
      };
    },
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
