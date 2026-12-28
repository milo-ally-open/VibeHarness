import { createServiceToken, definePlugin, type ServiceToken } from "@vibeharness/sdk";
import { homedir } from "node:os";
import { z } from "zod";
import { createWorkspaceInstructionLoader } from "./instructions.js";
import { ExtensionSkillRootsToken } from "../../extensions/Runtime/extensionHost.js";
import { MemorySettingsServiceToken, memoryIsEnabled } from "../Memory/memorySettings.js";
import {
  buildWorkspaceFolderEntries,
  WorkspaceFolderRegistryToken,
} from "../../workspace/Folders/workspaceFolders.js";

export interface WorkspaceInstructionProvider {
  readonly workspaceRoot?: string;
  load(): Promise<string | undefined>;
}

export const WorkspaceInstructionProviderToken: ServiceToken<WorkspaceInstructionProvider> =
  createServiceToken("vibeharness.agent.workspace-instructions");

const configSchema = z.object({
  workspaceRoot: z.string().min(1).optional(),
  homeDirectory: z.string().min(1).optional(),
  builtinSkillsDirectory: z.string().min(1).optional(),
});
type InstructionsConfig = z.infer<typeof configSchema>;

export const workspaceInstructions = definePlugin<InstructionsConfig>({
  name: "@vibeharness/agent.workspace-instructions",
  version: "0.1.0",
  configSchema,
  optionalInject: [
    ExtensionSkillRootsToken,
    WorkspaceFolderRegistryToken,
    MemorySettingsServiceToken,
  ],
  provides: [WorkspaceInstructionProviderToken],
}, (context) => {
  const workspace = context.config.workspaceRoot
    ?? process.env.VIBEHARNESS_WORKSPACE_ROOT
    ?? process.cwd();
  const extensionSkillRoots = context.has(ExtensionSkillRootsToken)
    ? context.get(ExtensionSkillRootsToken)
    : undefined;
  const folderRegistry = context.has(WorkspaceFolderRegistryToken)
    ? context.get(WorkspaceFolderRegistryToken)
    : undefined;
  const load = createWorkspaceInstructionLoader(
    () => {
      const listed = folderRegistry?.list();
      return listed && listed.length > 0 ? listed : buildWorkspaceFolderEntries([workspace]);
    },
    context.config.homeDirectory ?? (process.env.VIBEHARNESS_HOME?.trim() || homedir()),
    context.config.builtinSkillsDirectory,
    extensionSkillRoots,
    () => memoryIsEnabled(context.has(MemorySettingsServiceToken)
      ? context.get(MemorySettingsServiceToken)
      : undefined),
  );
  context.provide(WorkspaceInstructionProviderToken, {
    workspaceRoot: workspace,
    load,
  });
});

export * from "./instructions.js";
