import {
  definePlugin,
  defineTool,
  ToolCatalogToken,
  type ToolCatalog,
  type ToolDefinition,
  type ToolResult,
} from "@vibeharness/sdk";
import { z } from "zod";
import {
  ComputerHostToken,
  createComputerHostFromEnv,
  type ComputerHostClient,
  type ComputerHostCommand,
  unavailableComputerHost,
} from "./computerHost.js";

const screenshotSchema = z.object({
  region: z.object({
    x: z.number().nonnegative(),
    y: z.number().nonnegative(),
    width: z.number().positive(),
    height: z.number().positive(),
  }).optional(),
}).strict();

const mouseSchema = z.object({
  action: z.enum([
    "move",
    "left_click",
    "right_click",
    "double_click",
    "middle_click",
    "drag",
    "scroll",
  ]),
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
  toX: z.number().nonnegative().optional(),
  toY: z.number().nonnegative().optional(),
  deltaX: z.number().int().optional(),
  deltaY: z.number().int().optional(),
}).strict();

const keyboardSchema = z.object({
  action: z.enum(["type", "key", "hotkey"]),
  text: z.string().max(10_000).optional(),
  keys: z.array(z.string().trim().min(1).max(24)).min(1).max(6).optional(),
}).strict();

const windowsSchema = z.object({
  action: z.enum(["list", "focus"]),
  title: z.string().trim().min(1).max(200).optional(),
}).strict();

type ComputerOperation = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: ToolDefinition["inputSchema"];
  readonly readOnly: boolean;
  readonly permissions: readonly string[];
};

const operations: readonly ComputerOperation[] = [
  {
    name: "computer_screenshot",
    description: "Capture the desktop screen (or an optional region) and attach the image along with logical screen coordinates.",
    inputSchema: screenshotSchema,
    readOnly: true,
    permissions: ["desktop:computer_use"],
  },
  {
    name: "computer_mouse",
    description: "Perform a desktop mouse action (move, left_click, right_click, double_click, middle_click, drag, scroll) using logical screen coordinates.",
    inputSchema: mouseSchema,
    readOnly: false,
    permissions: ["desktop:computer_use"],
  },
  {
    name: "computer_keyboard",
    description: "Type Unicode text or press a key / hotkey combination (e.g. ['ctrl', 'c'], ['enter']) on the active desktop window.",
    inputSchema: keyboardSchema,
    readOnly: false,
    permissions: ["desktop:computer_use"],
  },
  {
    name: "computer_windows",
    description: "List visible desktop windows with their bounds or focus a window by title substring.",
    inputSchema: windowsSchema,
    readOnly: false,
    permissions: ["desktop:computer_use"],
  },
];

export const computerTool = definePlugin({
  name: "@vibeharness/agent.computer-tools",
  version: "0.1.0",
  inject: [ToolCatalogToken],
  provides: [ComputerHostToken],
}, (context) => {
  const host = createComputerHostFromEnv();
  context.provide(ComputerHostToken, host ?? unavailableComputerHost);
  if (!host) return;

  const catalog: ToolCatalog = context.get(ToolCatalogToken);
  const registrations = operations.map((operation) => catalog.register(
    defineTool({
      definition: {
        name: operation.name,
        description: operation.description,
        inputSchema: operation.inputSchema,
        readOnly: operation.readOnly,
        parallelSafe: false,
        permissions: [...operation.permissions],
        maxOutputBytes: 16_000,
      },
      execute: (args, execution) => executeComputerOperation(
        operation.name,
        args as Record<string, unknown>,
        host,
        execution.signal,
      ),
    }),
    {
      pluginName: context.plugin.name,
      instanceId: context.plugin.instanceId,
      isActive: () => context.isActive,
    },
  ));

  return () => {
    for (const registration of registrations) registration.dispose();
  };
});

export async function executeComputerOperation(
  name: string,
  args: Record<string, unknown>,
  host: ComputerHostClient,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const command = toComputerCommand(name, args);
  if (!command) {
    return { content: `Invalid arguments for computer tool '${name}'.`, isError: true };
  }
  const result = await host.execute(command, signal);
  if (!result.ok) {
    return { content: `ComputerUse error: ${result.error || "unknown error"}`, isError: true };
  }

  switch (name) {
    case "computer_screenshot": {
      const data = result.screenshotBase64;
      const mimeType = result.mimeType;
      if (!data || (mimeType !== "image/png" && mimeType !== "image/jpeg" && mimeType !== "image/webp")) {
        return { content: "ComputerUse host did not return a valid screenshot.", isError: true };
      }
      return {
        content: `Desktop screenshot captured. Logical screen: ${result.logicalWidth ?? "?"}x${result.logicalHeight ?? "?"}, image: ${result.imageWidth ?? "?"}x${result.imageHeight ?? "?"} (use logical screen coordinates for computer_mouse).`,
        images: [{ data, mimeType }],
      };
    }
    case "computer_mouse":
      return { content: `Mouse ${result.action ?? args.action} completed at (${result.x ?? args.x}, ${result.y ?? args.y}).` };
    case "computer_keyboard":
      return { content: `Keyboard ${result.action ?? args.action} completed.` };
    case "computer_windows":
      if (result.focused) {
        return {
          content: `Focused window: ${result.focused.title} (${result.focused.x},${result.focused.y} ${result.focused.width}x${result.focused.height})`,
        };
      }
      return {
        content: JSON.stringify(result.windows ?? [], null, 2),
      };
    default:
      return { content: "ComputerUse action completed." };
  }
}

function toComputerCommand(
  name: string,
  args: Record<string, unknown>,
): ComputerHostCommand | undefined {
  switch (name) {
    case "computer_screenshot":
      return {
        op: "screenshot",
        ...(args.region && typeof args.region === "object"
          ? { region: args.region as NonNullable<Extract<ComputerHostCommand, { op: "screenshot" }>["region"]> }
          : {}),
      };
    case "computer_mouse":
      return {
        op: "mouse",
        action: args.action as Extract<ComputerHostCommand, { op: "mouse" }>["action"],
        x: Number(args.x),
        y: Number(args.y),
        ...(args.toX !== undefined ? { toX: Number(args.toX) } : {}),
        ...(args.toY !== undefined ? { toY: Number(args.toY) } : {}),
        ...(args.deltaX !== undefined ? { deltaX: Number(args.deltaX) } : {}),
        ...(args.deltaY !== undefined ? { deltaY: Number(args.deltaY) } : {}),
      };
    case "computer_keyboard":
      if (args.action === "type" && typeof args.text !== "string") return undefined;
      if ((args.action === "key" || args.action === "hotkey") && !Array.isArray(args.keys)) return undefined;
      return {
        op: "keyboard",
        action: args.action as "type" | "key" | "hotkey",
        ...(typeof args.text === "string" ? { text: args.text } : {}),
        ...(Array.isArray(args.keys) ? { keys: args.keys.map(String) } : {}),
      };
    case "computer_windows":
      if (args.action === "focus" && (typeof args.title !== "string" || !args.title.trim())) return undefined;
      return {
        op: "windows",
        action: args.action as "list" | "focus",
        ...(typeof args.title === "string" ? { title: args.title.trim() } : {}),
      };
    default:
      return undefined;
  }
}
