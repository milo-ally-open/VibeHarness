import { stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import {
  defineTool,
  definePlugin,
  BeforeToolCallHookRegistryToken,
  ToolCatalogToken,
  ToolExecutionMiddlewareRegistryToken,
  type PluginDefinition,
  type PluginContext,
  type Tool,
  type BeforeToolCallHookRegistry,
  type ToolExecutionMiddlewareRegistry,
  type AgentRunEndEvent,
} from "@vibeharness/sdk";
import type {
  DiscoveredExtension,
  ExtensionCommand,
  ExtensionPermission,
  ExtensionFactory,
  ExtensionHookHandler,
  ExtensionToolApi,
  ExtensionTurnEndEvent,
  ExtensionTurnStartEvent,
} from "../Manifest/extensionTypes.js";
import {
  createExtensionStorage,
  type ExtensionStorage,
} from "../Storage/extensionStorage.js";
import { createBrowserHostFromEnv } from "../../platform/browserHost.js";
import { createComputerHostFromEnv } from "../../platform/computerHost.js";

export async function createExtensionPlugin(
  extension: DiscoveredExtension,
  options: {
    readonly storageRoot?: string;
    readonly onError?: (message: string) => void;
    readonly onToolsRegistered?: (tools: readonly string[]) => void;
    readonly onHooksRegistered?: (hooks: readonly string[]) => void;
    readonly onCommandsRegistered?: (commands: readonly string[]) => void;
    readonly onCommandRegistered?: (command: ExtensionCommand) => { dispose(): void };
    readonly onTurnEndRegistered?: (
      handler: ExtensionHookHandler<ExtensionTurnEndEvent>,
    ) => { dispose(): void };
    readonly onTurnStartRegistered?: (
      handler: ExtensionHookHandler<ExtensionTurnStartEvent>,
    ) => { dispose(): void };
  } = {},
): Promise<PluginDefinition> {
  const pluginName = extensionPluginName(extension.manifest.id);
  if (!extension.entry) {
    return definePlugin({
      name: pluginName,
      version: extension.manifest.version,
    }, async () => {
      options.onToolsRegistered?.([]);
      options.onHooksRegistered?.([]);
      options.onCommandsRegistered?.([]);
    });
  }
  const fileInfo = await stat(extension.entry);
  const moduleUrl = `${pathToFileURL(extension.entry).href}`
    + `?extension=${fileInfo.mtimeMs}-${fileInfo.size}-${randomUUID()}`;
  const loaded: unknown = await import(moduleUrl);
  const factory = getFactory(loaded);
  const storage = options.storageRoot
    ? createExtensionStorage(options.storageRoot, extension.manifest.id)
    : undefined;

  return definePlugin({
    name: pluginName,
    version: extension.manifest.version,
    inject: [ToolCatalogToken, BeforeToolCallHookRegistryToken],
  }, async (context) => {
    const catalog = context.get(ToolCatalogToken);
    const beforeCallHooks: BeforeToolCallHookRegistry = context.get(
      BeforeToolCallHookRegistryToken,
    );
    const middlewares: ToolExecutionMiddlewareRegistry = context.get(
      ToolExecutionMiddlewareRegistryToken,
    );
    const registrations: Array<{ dispose(): void }> = [];
    const tools: string[] = [];
    const hooks: string[] = [];
    const commands: string[] = [];
    const owner = {
      pluginName: context.plugin.name,
      instanceId: context.plugin.instanceId,
      isActive: () => context.isActive,
    };
    const api: ExtensionToolApi = {
      logger: {
        info: (...values) => console.info(`[extension:${extension.manifest.id}]`, ...values),
        warn: (...values) => console.warn(`[extension:${extension.manifest.id}]`, ...values),
        error: (...values) => console.error(`[extension:${extension.manifest.id}]`, ...values),
      },
      registerTool(tool) {
        requirePermission(extension, "tools");
        const registeredTool = tool.program === undefined
          ? defineTool(tool)
          : tool as Tool<unknown>;
        validateExtensionTool(registeredTool, extension.manifest.id);
        const ownedTool = wrapTool(registeredTool, context);
        const registration = catalog.register(ownedTool, owner);
        registrations.push(registration);
        tools.push(registeredTool.definition.name);
      },
      beforeToolCall(hook) {
        requirePermission(extension, "tool-hooks");
        if (typeof hook !== "function") {
          throw new TypeError(`Extension '${extension.manifest.id}' registered an invalid beforeToolCall hook.`);
        }
        registrations.push(beforeCallHooks.register(hook, owner));
        hooks.push("beforeToolCall");
      },
      afterToolCall(hook) {
        requirePermission(extension, "tool-hooks");
        if (typeof hook !== "function") {
          throw new TypeError(`Extension '${extension.manifest.id}' registered an invalid afterToolCall hook.`);
        }
        registrations.push(middlewares.register(async (call, next) => {
          const result = await next();
          return hook(call, result);
        }, owner));
        hooks.push("afterToolCall");
      },
      on(event, handler) {
        requirePermission(extension, "lifecycle-hooks");
        if ((event !== "turn_start" && event !== "turn_end")
          || typeof handler !== "function") {
          throw new TypeError(`Extension '${extension.manifest.id}' registered an invalid lifecycle hook.`);
        }
        if (event === "turn_start") {
          if (!options.onTurnStartRegistered) {
            throw new Error("The host does not provide an extension lifecycle hook registry.");
          }
          const typedHandler = handler as ExtensionHookHandler<ExtensionTurnStartEvent>;
          registrations.push(options.onTurnStartRegistered(async (event) => {
            const release = context.acquireOperation();
            try {
              await typedHandler(event);
            } finally {
              release();
            }
          }));
        } else {
          if (!options.onTurnEndRegistered) {
            throw new Error("The host does not provide an extension lifecycle hook registry.");
          }
          const typedHandler = handler as ExtensionHookHandler<ExtensionTurnEndEvent>;
          registrations.push(options.onTurnEndRegistered(async (event) => {
            const release = context.acquireOperation();
            try {
              await typedHandler(event);
            } finally {
              release();
            }
          }));
        }
        hooks.push(event);
      },
      registerCommand(command) {
        requirePermission(extension, "commands");
        validateExtensionCommand(command, extension.manifest.id);
        if (!options.onCommandRegistered) {
          throw new Error("The host does not provide an extension command registry.");
        }
        registrations.push(options.onCommandRegistered({
          ...command,
          run: async (argumentsText) => {
            const release = context.acquireOperation();
            try {
              return await command.run(argumentsText);
            } finally {
              release();
            }
          },
        }));
        commands.push(command.name);
      },
      storage: {
        get: (key) => requireExtensionStorage(storage, extension).get(key),
        set: (key, value) => requireExtensionStorage(storage, extension).set(key, value),
        delete: (key) => requireExtensionStorage(storage, extension).delete(key),
      },
      get browserHost() {
        requirePermission(extension, "browser");
        return createBrowserHostFromEnv();
      },
      get computerHost() {
        requirePermission(extension, "computer-use");
        return createComputerHostFromEnv();
      },
    };

    let factoryCleanup: void | (() => void | Promise<void>);
    try {
      factoryCleanup = await factory(api);
      options.onToolsRegistered?.([...tools]);
      options.onHooksRegistered?.([...hooks]);
      options.onCommandsRegistered?.([...commands]);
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

function requireExtensionStorage(
  storage: ExtensionStorage | undefined,
  extension: DiscoveredExtension,
): ExtensionStorage {
  requirePermission(extension, "storage");
  if (!storage) {
    throw new Error("The host has not configured persistent extension storage.");
  }
  return storage;
}

function requirePermission(
  extension: DiscoveredExtension,
  permission: ExtensionPermission,
): void {
  if (!extension.manifest.permissions.includes(permission)) {
    throw new TypeError(
      `Extension '${extension.manifest.id}' must declare the '${permission}' permission to use this capability.`,
    );
  }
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

function validateExtensionCommand(
  command: ExtensionCommand,
  extensionId: string,
): void {
  if (!command || typeof command !== "object"
    || typeof command.name !== "string"
    || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(command.name)
    || typeof command.run !== "function"
    || (command.description !== undefined && typeof command.description !== "string")) {
    throw new TypeError(`Extension '${extensionId}' registered an invalid command.`);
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
