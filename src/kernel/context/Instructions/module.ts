import { createServiceToken, definePlugin, type ServiceToken } from "@vibeharness/sdk";
import { homedir } from "node:os";
import { z } from "zod";
import { createWorkspaceInstructionLoader } from "./instructions.js";
import { ExtensionSkillRootsToken } from "../../extensions/Runtime/extensionHost.js";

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
  optionalInject: [ExtensionSkillRootsToken],
  provides: [WorkspaceInstructionProviderToken],
}, (context) => {
  const workspace = context.config.workspaceRoot
    ?? process.env.VIBEHARNESS_WORKSPACE_ROOT
    ?? process.cwd();
  const extensionSkillRoots = context.has(ExtensionSkillRootsToken)
    ? context.get(ExtensionSkillRootsToken)
    : undefined;
  const load = createWorkspaceInstructionLoader(
    workspace,
    context.config.homeDirectory ?? (process.env.VIBEHARNESS_HOME?.trim() || homedir()),
    context.config.builtinSkillsDirectory,
    extensionSkillRoots,
  );
  context.provide(WorkspaceInstructionProviderToken, {
    workspaceRoot: workspace,
    load,
  });
});

export * from "./instructions.js";
