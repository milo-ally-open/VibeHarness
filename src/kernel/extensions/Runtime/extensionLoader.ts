import { stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import {
  definePlugin,
  ToolCatalogToken,
  type PluginDefinition,
  type PluginContext,
  type Tool,
} from "@vibeharness/sdk";
import type {
  DiscoveredExtension,
  ExtensionFactory,
  ExtensionToolApi,
} from "../Manifest/extensionTypes.js";

export async function createExtensionPlugin(
  extension: DiscoveredExtension,
  options: {
    readonly onError?: (message: string) => void;
    readonly onToolsRegistered?: (tools: readonly string[]) => void;
  } = {},
): Promise<PluginDefinition> {
  const fileInfo = await stat(extension.entry);
  const moduleUrl = `${pathToFileURL(extension.entry).href}`
    + `?extension=${fileInfo.mtimeMs}-${fileInfo.size}-${randomUUID()}`;
  const loaded: unknown = await import(moduleUrl);
  const factory = getFactory(loaded);
  const pluginName = extensionPluginName(extension.manifest.id);

  return definePlugin({
    name: pluginName,
    version: extension.manifest.version,
    inject: [ToolCatalogToken],
  }, async (context) => {
    const catalog = context.get(ToolCatalogToken);
    const registrations: Array<{ dispose(): void }> = [];
    const tools: string[] = [];
    const api: ExtensionToolApi = {
      logger: {
        info: (...values) => console.info(`[extension:${extension.manifest.id}]`, ...values),
        warn: (...values) => console.warn(`[extension:${extension.manifest.id}]`, ...values),
        error: (...values) => console.error(`[extension:${extension.manifest.id}]`, ...values),
      },
      registerTool(tool) {
        validateExtensionTool(tool, extension.manifest.id);
        const ownedTool = wrapTool(tool, context);
        const registration = catalog.register(ownedTool, {
          pluginName: context.plugin.name,
          instanceId: context.plugin.instanceId,
          isActive: () => context.isActive,
        });
        registrations.push(registration);
        tools.push(tool.definition.name);
      },
    };

    let factoryCleanup: void | (() => void | Promise<void>);
    try {
      factoryCleanup = await factory(api);
      options.onToolsRegistered?.([...tools]);
    } catch (error) {
      for (const registration of registrations.reverse()) registration.dispose();
      throw error;
    }

    return async () => {
      try {
        await factoryCleanup?.();
      } catch (error) {
          (options.onError ?? console.error)(
            `[extension:${extension.manifest.id}] cleanup failed: ${errorMessage(error)}`,
          );
      } finally {
        for (const registration of registrations.reverse()) registration.dispose();
      }
    };
  });
}

export function extensionPluginName(id: string): string {
  return `vibeharness.extension.${id}`;
}

function getFactory(moduleValue: unknown): ExtensionFactory {
  const factory = typeof moduleValue === "function"
    ? moduleValue
    : typeof moduleValue === "object" && moduleValue !== null
      ? (moduleValue as { default?: unknown }).default
      : undefined;
  if (typeof factory !== "function") {
    throw new TypeError("extension entry must default-export a factory function.");
  }
  return factory as ExtensionFactory;
}

function validateExtensionTool(tool: Tool<unknown>, extensionId: string): void {
  if (!tool || typeof tool !== "object" || !tool.definition || typeof tool.execute !== "function") {
    throw new TypeError(`Extension '${extensionId}' tried to register an invalid tool.`);
  }
  if (tool.definition.surface === "meta") {
    throw new TypeError(`Extension '${extensionId}' cannot register tools on the meta surface.`);
  }
  if (!tool.program || typeof tool.program.describe !== "function"
    || typeof tool.program.inspect !== "function"
    || typeof tool.program.propose !== "function"
    || typeof tool.program.validate !== "function") {
    throw new TypeError(`Extension tool '${tool.definition.name}' must implement ToolProgram.`);
  }
}

function wrapTool(tool: Tool<unknown>, context: PluginContext<unknown>): Tool<unknown> {
  return {
    id: tool.id,
    definition: { ...tool.definition, surface: "task" },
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
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
