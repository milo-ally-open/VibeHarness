import {
  createNumericToolProgram,
  definePlugin,
  defineTool,
  ToolCatalogToken,
  WorkspaceProcessSandboxToken,
  type ToolCatalog,
  type WorkspaceProcessSandbox,
} from "@vibeharness/sdk";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import type { ToolFileChange } from "@vibeharness/tool";
import { SessionDirectoryToken } from "../../context/Sessions/sessions.js";
import { captureWorkspaceProcess } from "../../context/Checkpoints/checkpoints.js";
import { boundToolOutput } from "../../context/ToolOutput/toolOutput.js";

const configSchema = z.object({
  workspaceRoot: z.string().min(1),
  protectedRoot: z.string().min(1),
});

export const exec = definePlugin({
  name: "@vibeharness/agent.exec",
  version: "0.1.0",
  configSchema,
  inject: [ToolCatalogToken, SessionDirectoryToken],
  optionalInject: [WorkspaceProcessSandboxToken],
}, async (context) => {
  const root = await realpath(resolve(context.config.workspaceRoot));
  const protectedRoot = await realpath(resolve(context.config.protectedRoot));
  const sandbox = context.has(WorkspaceProcessSandboxToken)
    ? context.get(WorkspaceProcessSandboxToken) as WorkspaceProcessSandbox
    : undefined;
  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const sessionsDirectory = context.get(SessionDirectoryToken);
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
      description: "Run a command only through a host configured OS-enforced workspace sandbox.",
      inputSchema: z.object({ command: z.string().min(1).max(4000) }),
      timeoutMs: 120_000,
      permissions: ["workspace:exec"],
      taskWorkspace: true,
    },
    execute: async ({ command }, execution) => {
      if (command.length > commandProgram.value()) {
        return {
          content: `Command exceeds the configured ${commandProgram.value()}-character limit.`,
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
      let fileChanges: readonly ToolFileChange[] = [];
      const result = await captureWorkspaceProcess({
        sessionsDirectory,
        sessionId: execution.sessionId,
        runId: execution.runId,
        workspaceRoot: root,
        onFilesChanged: (changes) => { fileChanges = [...changes]; },
        mutate: () => sandbox.run({
          command,
          cwd: root,
          workspaceRoot: root,
          protectedRoots: [protectedRoot],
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
    },
    program: commandProgram.program,
    commitCandidate: commandProgram.commitCandidate,
  });
  const registration = catalog.register(tool, {
    pluginName: context.plugin.name,
    instanceId: context.plugin.instanceId,
    isActive: () => context.isActive,
  });
  return () => registration.dispose();
});
