import { definePlugin, type PluginContext, type PluginDefinition, type ServiceToken } from "@vibeharness/system";
import type { Tool, ToolDefinition, ToolExecutionContext } from "@vibeharness/tool";
import type { ToolProgram, ToolProgramCandidate } from "@vibeharness/tool";
import { ToolCatalogToken } from "@vibeharness/tool";

export interface DefineToolOptions<Args> {
  readonly id?: string;
  readonly definition: ToolDefinition<Args>;
  readonly execute: Tool<Args>["execute"];
  readonly program?: ToolProgram;
  readonly commitCandidate?: (candidate: ToolProgramCandidate) => Promise<void> | void;
}

export function defineTool<Args>(options: DefineToolOptions<Args>): Tool<unknown> {
  const inputSchema = options.definition.inputSchema;
  const tool: Tool<unknown> = Object.freeze({
    id: options.id ?? options.definition.name,
    definition: Object.freeze({
      ...options.definition,
      inputSchema: inputSchema as unknown as ToolDefinition<unknown>["inputSchema"],
    }),
    program: options.program ?? Object.freeze({
      describe: () => ({ toolId: options.id ?? options.definition.name, version: "1", capabilities: [], constraints: ["This tool is inspectable but does not accept changes."] }),
      inspect: () => ({ programmable: false }),
      propose: () => { throw new Error("This tool does not accept program changes."); },
      validate: () => ({ valid: false, issues: ["This tool does not accept program changes."] }),
    }),
    ...(options.commitCandidate === undefined ? {} : { commitCandidate: options.commitCandidate }),
    execute: async (args: unknown, context: ToolExecutionContext) => {
      const parsed = inputSchema.safeParse(args);
      if (!parsed.success) throw new TypeError(parsed.error.message);
      return options.execute(parsed.data, context);
    },
  });
  return tool;
}

export interface DefineToolPluginOptions<Config> {
  readonly name: string;
  readonly version: string;
  readonly configSchema?: PluginDefinition<Config>["configSchema"];
  readonly tools: readonly Tool<unknown>[];
  readonly inject?: readonly ServiceToken<unknown>[];
  readonly setup?: (context: PluginContext<Config>) => void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)>;
}

export function defineToolPlugin<Config = undefined>(options: DefineToolPluginOptions<Config>): PluginDefinition<Config> {
  return definePlugin<Config>({
    name: options.name,
    version: options.version,
    ...(options.configSchema === undefined ? {} : { configSchema: options.configSchema }),
  inject: [ToolCatalogToken, ...(options.inject ?? [])],
  }, async (context) => {
    const catalog = context.get(ToolCatalogToken);
    const registrations: { dispose(): void }[] = [];
    let setupCleanup: void | (() => void | Promise<void>);
    try {
      for (const tool of options.tools) {
        const trackedTool: Tool<unknown> = {
          id: tool.id,
          definition: tool.definition,
          program: tool.program,
          ...(tool.commitCandidate === undefined ? {} : { commitCandidate: tool.commitCandidate }),
          execute: async (args, executionContext) => {
            const release = context.acquireOperation();
            try {
              return await tool.execute(args, executionContext);
            } finally {
              release();
            }
          },
        };
        registrations.push(catalog.register(trackedTool, {
          pluginName: context.plugin.name,
          instanceId: context.plugin.instanceId,
          isActive: () => context.isActive,
        }));
      }
      setupCleanup = await options.setup?.(context);
    } catch (error) {
      for (const registration of registrations.reverse()) registration.dispose();
      throw error;
    }
    return async () => {
      try {
        await setupCleanup?.();
      } finally {
        for (const registration of registrations.reverse()) registration.dispose();
      }
    };
  });
}
