/**
 * Computer Use 官方插件（VibeHarness Marketplace）
 *
 * 注册 computer_screenshot / computer_mouse / computer_keyboard / computer_windows 工具，
 * 通过 api.computerHost 驱动跨平台桌面控制桥与 Agent 专属桌面鼠标。
 */

type ComputerHostCommand =
  | {
      readonly op: "screenshot";
      readonly region?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
    }
  | {
      readonly op: "mouse";
      readonly action: "move" | "left_click" | "right_click" | "double_click" | "middle_click" | "drag" | "scroll";
      readonly x: number;
      readonly y: number;
      readonly toX?: number;
      readonly toY?: number;
      readonly deltaX?: number;
      readonly deltaY?: number;
    }
  | {
      readonly op: "keyboard";
      readonly action: "type" | "key" | "hotkey";
      readonly text?: string;
      readonly keys?: readonly string[];
    }
  | {
      readonly op: "windows";
      readonly action: "list" | "focus";
      readonly title?: string;
    };

type ComputerHostResult = {
  readonly ok: boolean;
  readonly error?: string;
  readonly screenshotBase64?: string;
  readonly mimeType?: string;
  readonly logicalWidth?: number;
  readonly logicalHeight?: number;
  readonly imageWidth?: number;
  readonly imageHeight?: number;
  readonly scaleFactor?: number;
  readonly x?: number;
  readonly y?: number;
  readonly action?: string;
  readonly windows?: ReadonlyArray<{ readonly title: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number }>;
  readonly focused?: { readonly title: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number };
};

type ComputerHostClient = {
  execute(command: ComputerHostCommand, signal?: AbortSignal): Promise<ComputerHostResult>;
};

type ExtensionApi = {
  registerTool(tool: unknown): void;
  readonly computerHost?: ComputerHostClient;
};

type ValidationResult<T> = { success: true; data: T } | { success: false; error: Error };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function objectValidator<T extends Record<string, unknown>>(
  validate: (obj: Record<string, unknown>) => T | string,
) {
  return {
    safeParse(value: unknown): ValidationResult<T> {
      if (!isRecord(value)) return { success: false, error: new Error("Expected an object argument.") };
      const result = validate(value);
      if (typeof result === "string") return { success: false, error: new Error(result) };
      return { success: true, data: result };
    },
  };
}

const MOUSE_ACTIONS = new Set([
  "move",
  "left_click",
  "right_click",
  "double_click",
  "middle_click",
  "drag",
  "scroll",
]);

export default function activate(api: ExtensionApi) {
  const host = api.computerHost;
  if (!host) return;

  const screenshotValidator = objectValidator((obj) => {
    if (obj.region === undefined) return {};
    if (!isRecord(obj.region)) return "region must be an object.";
    const { x, y, width, height } = obj.region;
    if ([x, y, width, height].some((n) => typeof n !== "number" || !Number.isFinite(n))) {
      return "region x, y, width, height must be numbers.";
    }
    return {
      region: {
        x: Math.max(0, Math.round(Number(x))),
        y: Math.max(0, Math.round(Number(y))),
        width: Math.max(1, Math.round(Number(width))),
        height: Math.max(1, Math.round(Number(height))),
      },
    };
  });

  const mouseValidator = objectValidator((obj) => {
    if (typeof obj.action !== "string" || !MOUSE_ACTIONS.has(obj.action)) {
      return "action must be one of move, left_click, right_click, double_click, middle_click, drag, scroll.";
    }
    if (typeof obj.x !== "number" || typeof obj.y !== "number") {
      return "x and y must be numbers.";
    }
    return {
      action: obj.action,
      x: Number(obj.x),
      y: Number(obj.y),
      ...(typeof obj.toX === "number" ? { toX: obj.toX } : {}),
      ...(typeof obj.toY === "number" ? { toY: obj.toY } : {}),
      ...(typeof obj.deltaX === "number" ? { deltaX: obj.deltaX } : {}),
      ...(typeof obj.deltaY === "number" ? { deltaY: obj.deltaY } : {}),
    };
  });

  const keyboardValidator = objectValidator((obj) => {
    if (obj.action !== "type" && obj.action !== "key" && obj.action !== "hotkey") {
      return "action must be one of type, key, hotkey.";
    }
    if (obj.action === "type" && typeof obj.text !== "string") {
      return "text is required when action is type.";
    }
    if ((obj.action === "key" || obj.action === "hotkey") && (!Array.isArray(obj.keys) || obj.keys.length === 0)) {
      return "keys array is required for key/hotkey.";
    }
    return {
      action: obj.action,
      ...(typeof obj.text === "string" ? { text: obj.text } : {}),
      ...(Array.isArray(obj.keys) ? { keys: obj.keys.map((k) => String(k)) } : {}),
    };
  });

  const windowsValidator = objectValidator((obj) => {
    if (obj.action !== "list" && obj.action !== "focus") {
      return "action must be list or focus.";
    }
    if (obj.action === "focus" && (typeof obj.title !== "string" || !obj.title.trim())) {
      return "title is required when action is focus.";
    }
    return {
      action: obj.action,
      ...(typeof obj.title === "string" ? { title: obj.title.trim() } : {}),
    };
  });

  const specs = [
    {
      name: "computer_screenshot",
      description: "Capture the desktop screen (optionally cropped to a region) and return logical screen dimensions.",
      inputSchema: screenshotValidator,
      inputJsonSchema: {
        type: "object",
        properties: {
          region: {
            type: "object",
            properties: {
              x: { type: "number" },
              y: { type: "number" },
              width: { type: "number" },
              height: { type: "number" },
            },
            required: ["x", "y", "width", "height"],
          },
        },
        additionalProperties: false,
      },
      readOnly: true,
    },
    {
      name: "computer_mouse",
      description: "Move, click, double-click, right-click, drag, or scroll the desktop mouse using logical screen coordinates.",
      inputSchema: mouseValidator,
      inputJsonSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["move", "left_click", "right_click", "double_click", "middle_click", "drag", "scroll"] },
          x: { type: "number" },
          y: { type: "number" },
          toX: { type: "number" },
          toY: { type: "number" },
          deltaX: { type: "number" },
          deltaY: { type: "number" },
        },
        required: ["action", "x", "y"],
        additionalProperties: false,
      },
      readOnly: false,
    },
    {
      name: "computer_keyboard",
      description: "Type Unicode text or press a key / hotkey combination (e.g. ['ctrl', 'c'], ['esc']) on the active desktop window.",
      inputSchema: keyboardValidator,
      inputJsonSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["type", "key", "hotkey"] },
          text: { type: "string" },
          keys: { type: "array", items: { type: "string" } },
        },
        required: ["action"],
        additionalProperties: false,
      },
      readOnly: false,
    },
    {
      name: "computer_windows",
      description: "List visible desktop windows with their bounds or focus a window by title substring.",
      inputSchema: windowsValidator,
      inputJsonSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "focus"] },
          title: { type: "string" },
        },
        required: ["action"],
        additionalProperties: false,
      },
      readOnly: false,
    },
  ] as const;

  let version = 1;
  for (const spec of specs) {
    api.registerTool({
      id: `extension.computer-use.${spec.name}`,
      definition: {
        name: spec.name,
        description: spec.description,
        inputSchema: spec.inputSchema,
        inputJsonSchema: spec.inputJsonSchema,
        readOnly: spec.readOnly,
        parallelSafe: false,
        permissions: ["desktop:computer_use"],
        maxOutputBytes: 16_000,
      },
      program: {
        describe: () => ({
          toolId: `extension.computer-use.${spec.name}`,
          version: String(version),
          capabilities: [spec.name],
          constraints: ["Executes through the cross-platform desktop ComputerUse host bridge."],
        }),
        inspect: () => ({ version }),
        propose: async (change: unknown) => ({
          toolId: `extension.computer-use.${spec.name}`,
          baseVersion: String(version),
          candidateVersion: String(version + 1),
          state: { version: version + 1, change },
        }),
        validate: async () => ({ valid: true, issues: [] }),
      },
      execute: async (args: Record<string, unknown>, execution?: { signal?: AbortSignal }) => {
        const op = spec.name.replace(/^computer_/, "") as ComputerHostCommand["op"];
        const result = await host.execute({ op, ...args } as ComputerHostCommand, execution?.signal);
        if (!result.ok) {
          return { content: `ComputerUse error: ${result.error ?? "unknown error"}`, isError: true };
        }
        if (spec.name === "computer_screenshot" && result.screenshotBase64) {
          return {
            content: `Desktop screenshot captured. Logical screen: ${result.logicalWidth ?? "?"}x${result.logicalHeight ?? "?"}, image: ${result.imageWidth ?? "?"}x${result.imageHeight ?? "?"} (use logical screen coordinates for computer_mouse).`,
            images: [{ data: result.screenshotBase64, mimeType: result.mimeType ?? "image/png" }],
          };
        }
        if (spec.name === "computer_windows") {
          return {
            content: JSON.stringify({
              ...(result.windows ? { windows: result.windows } : {}),
              ...(result.focused ? { focused: result.focused } : {}),
            }),
          };
        }
        return { content: JSON.stringify({ ok: true, action: result.action ?? args.action, x: result.x, y: result.y }) };
      },
    });
  }
}
