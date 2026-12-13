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
  BrowserHostToken,
  createBrowserHostFromEnv,
  type BrowserHostClient,
  unavailableBrowserHost,
} from "./browserHost.js";

const navigateSchema = z.object({
  url: z.string().trim().min(1).max(4_000),
}).strict();
const clickSchema = z.object({ ref: z.string().trim().min(1).max(32) }).strict();
const typeSchema = z.object({
  text: z.string().max(20_000),
  ref: z.string().trim().min(1).max(32).optional(),
  submit: z.boolean().optional(),
}).strict();
const previewSchema = z.object({
  html: z.string().max(1_000_000).optional(),
  path: z.string().trim().min(1).max(2_000).optional(),
  name: z.string().trim().max(100).optional(),
}).strict().refine((input) => Boolean(input.html?.trim()) !== Boolean(input.path), {
  message: "Provide exactly one of html or path.",
});

type BrowserArguments = Record<string, unknown>;
type BrowserOperation = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: ToolDefinition["inputSchema"];
  readonly readOnly: boolean;
};

const operations: readonly BrowserOperation[] = [
  {
    name: "browser_navigate",
    description: "Open an HTTP or HTTPS URL in the Agent browser and wait for the page to load.",
    inputSchema: navigateSchema,
    readOnly: false,
  },
  {
    name: "browser_snapshot",
    description: "Read the current page URL, title, and visible interactive elements with their refs.",
    inputSchema: z.object({}).strict(),
    readOnly: true,
  },
  {
    name: "browser_click",
    description: "Click an element by a ref returned from browser_snapshot.",
    inputSchema: clickSchema,
    readOnly: false,
  },
  {
    name: "browser_type",
    description: "Type into an input identified by a snapshot ref or the currently focused element.",
    inputSchema: typeSchema,
    readOnly: false,
  },
  {
    name: "browser_screenshot",
    description: "Capture the current page and attach the image to the tool result.",
    inputSchema: z.object({}).strict(),
    readOnly: true,
  },
  {
    name: "browser_back",
    description: "Navigate back in the Agent browser history.",
    inputSchema: z.object({}).strict(),
    readOnly: false,
  },
  {
    name: "browser_reload",
    description: "Reload the current page in the Agent browser.",
    inputSchema: z.object({}).strict(),
    readOnly: false,
  },
  {
    name: "browser_preview",
    description: "Preview supplied HTML or an existing workspace HTML file in the Agent browser.",
    inputSchema: previewSchema,
    readOnly: false,
  },
];

export const browserTool = definePlugin({
  name: "@vibeharness/agent.browser-tools",
  version: "0.1.0",
  inject: [ToolCatalogToken],
  provides: [BrowserHostToken],
}, (context) => {
  const host = createBrowserHostFromEnv();
  context.provide(BrowserHostToken, host ?? unavailableBrowserHost);
  if (!host) return;

  const catalog = context.get(ToolCatalogToken);
  const registrations = operations.map((operation) => catalog.register(
    defineTool({
      definition: {
        name: operation.name,
        description: operation.description,
        inputSchema: operation.inputSchema,
        readOnly: operation.readOnly,
        parallelSafe: false,
        maxOutputBytes: operation.name === "browser_snapshot" ? 48_000 : 8_000,
      },
      execute: (args, execution) => executeBrowserOperation(
        operation.name,
        args as BrowserArguments,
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

export async function executeBrowserOperation(
  name: string,
  args: BrowserArguments,
  host: BrowserHostClient,
  signal?: AbortSignal,
): Promise<ToolResult> {
  if (name === "browser_navigate" && !isAllowedBrowserUrl(String(args.url ?? ""))) {
    return {
      content: "Browser navigation supports only absolute HTTP, HTTPS, or about:blank URLs.",
      isError: true,
    };
  }
  const command = toBrowserCommand(name, args);
  if (!command) {
    return { content: `Invalid arguments for browser tool '${name}'.`, isError: true };
  }

  const result = await host.execute(command, signal);
  if (!result.ok) {
    return { content: `Browser error: ${result.error || "unknown error"}`, isError: true };
  }

  switch (name) {
    case "browser_navigate":
      return { content: pageSummary("Opened page.", result) };
    case "browser_preview":
      return {
        content: pageSummary(
          `Opened preview${result.preview ? `: ${result.preview}` : ""}. Take a screenshot to inspect it.`,
          result,
        ),
      };
    case "browser_snapshot":
      return { content: result.snapshot?.slice(0, 48_000) || "(empty browser snapshot)" };
    case "browser_click":
      return {
        content: pageSummary(
          `Clicked ${result.clicked ?? String(args.ref ?? "element")}`
            + (result.trusted === false ? " using a fallback input method." : "."),
          result,
        ),
      };
    case "browser_type":
      return {
        content: pageSummary(
          `Typed ${JSON.stringify(result.typed ?? String(args.text ?? ""))}`
            + (result.submitted ? " and pressed Enter." : "."),
          result,
        ),
      };
    case "browser_screenshot": {
      const image = validScreenshot(result.screenshotBase64, result.mimeType);
      if (!image) return { content: "Browser host did not return a valid screenshot.", isError: true };
      return {
        content: pageSummary(
          `Screenshot captured (${result.viewportWidth ?? "?"}x${result.viewportHeight ?? "?"}).`,
          result,
        ),
        images: [image],
      };
    }
    default:
      return { content: pageSummary("Browser action completed.", result) };
  }
}

function isAllowedBrowserUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    if (url.href === "about:blank") return true;
    return (url.protocol === "http:" || url.protocol === "https:")
      && !url.username
      && !url.password;
  } catch {
    return false;
  }
}

function toBrowserCommand(
  name: string,
  args: BrowserArguments,
): import("./browserHost.js").BrowserHostCommand | undefined {
  switch (name) {
    case "browser_navigate":
      return { op: "navigate", url: String(args.url ?? "").trim() };
    case "browser_preview": {
      const html = typeof args.html === "string" ? args.html.trim() : "";
      const filePath = typeof args.path === "string" ? args.path.trim() : "";
      if (Boolean(html) === Boolean(filePath)) return undefined;
      return {
        op: "preview",
        ...(html ? { html } : { path: filePath }),
        ...(typeof args.name === "string" && args.name.trim()
          ? { name: args.name.trim() }
          : {}),
      };
    }
    case "browser_snapshot": return { op: "snapshot" };
    case "browser_click": return { op: "click", ref: String(args.ref ?? "").trim() };
    case "browser_type":
      return {
        op: "type",
        text: String(args.text ?? ""),
        ...(typeof args.ref === "string" && args.ref.trim() ? { ref: args.ref.trim() } : {}),
        ...(args.submit === true ? { submit: true } : {}),
      };
    case "browser_screenshot": return { op: "screenshot" };
    case "browser_back": return { op: "back" };
    case "browser_reload": return { op: "reload" };
    default: return undefined;
  }
}

function validScreenshot(
  data: string | undefined,
  mimeType: string | undefined,
): { readonly data: string; readonly mimeType: string } | undefined {
  if (!data || data.length > 8_000_000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return undefined;
  if (mimeType !== "image/png" && mimeType !== "image/jpeg" && mimeType !== "image/webp") {
    return undefined;
  }
  return { data, mimeType };
}

function pageSummary(
  message: string,
  result: { readonly url?: string; readonly title?: string },
): string {
  const details = [
    result.url ? `url: ${result.url}` : "",
    result.title ? `title: ${result.title}` : "",
  ].filter(Boolean);
  return [message, ...details].join("\n");
}
