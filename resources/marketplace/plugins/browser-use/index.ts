/**
 * Browser Use 官方插件（VibeHarness Marketplace）
 *
 * 注册 browser_navigate / browser_snapshot / browser_click / browser_type /
 * browser_screenshot / browser_back / browser_reload / browser_preview 工具，
 * 通过 api.browserHost 驱动内置浏览器与 Agent 专属鼠标。
 */

type BrowserHostCommand =
  | { readonly op: "navigate"; readonly url: string }
  | { readonly op: "snapshot" }
  | { readonly op: "click"; readonly ref?: string; readonly x?: number; readonly y?: number }
  | { readonly op: "type"; readonly ref?: string; readonly text: string; readonly submit?: boolean }
  | { readonly op: "screenshot"; readonly fullPage?: boolean }
  | { readonly op: "back" }
  | { readonly op: "reload" }
  | { readonly op: "preview"; readonly html?: string; readonly path?: string; readonly title?: string };

type BrowserHostResult = {
  readonly ok: boolean;
  readonly error?: string;
  readonly url?: string;
  readonly title?: string;
  readonly nodes?: ReadonlyArray<{
    readonly ref: string;
    readonly tag: string;
    readonly role?: string;
    readonly type?: string;
    readonly name?: string;
    readonly value?: string;
    readonly href?: string;
    readonly box?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  }>;
  readonly screenshotBase64?: string;
  readonly mimeType?: string;
  readonly clicked?: string;
  readonly typed?: string;
};

type BrowserHostClient = {
  execute(command: BrowserHostCommand, signal?: AbortSignal): Promise<BrowserHostResult>;
};

type ExtensionApi = {
  registerTool(tool: unknown): void;
  readonly browserHost?: BrowserHostClient;
};

type ValidationResult<T> = { success: true; data: T } | { success: false; error: Error };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isAllowedBrowserUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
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

function formatNodes(nodes: NonNullable<BrowserHostResult["nodes"]>): string {
  if (nodes.length === 0) return "(no visible interactive elements found)";
  return nodes.map((node) => {
    const label = node.name ? ` "${node.name}"` : "";
    const role = node.role ? ` role=${node.role}` : "";
    const value = node.value ? ` value="${node.value}"` : "";
    const box = node.box ? ` (${node.box.x},${node.box.y} ${node.box.width}x${node.box.height})` : "";
    const href = node.href ? ` -> ${node.href}` : "";
    return `[${node.ref}] <${node.tag}>${role}${label}${value}${box}${href}`;
  }).join("\n");
}

export default function activate(api: ExtensionApi) {
  const host = api.browserHost;
  if (!host) return;

  const emptyValidator = objectValidator(() => ({}));
  const navigateValidator = objectValidator((obj) => {
    if (typeof obj.url !== "string" || !isAllowedBrowserUrl(obj.url)) {
      return "url must be an http:// or https:// URL.";
    }
    return { url: obj.url };
  });
  const clickValidator = objectValidator((obj) => {
    const hasRef = typeof obj.ref === "string" && obj.ref.trim().length > 0;
    const hasCoords = typeof obj.x === "number" && typeof obj.y === "number";
    if (!hasRef && !hasCoords) return "Provide either ref or both x and y coordinates.";
    return {
      ...(hasRef ? { ref: String(obj.ref).trim() } : {}),
      ...(hasCoords ? { x: Number(obj.x), y: Number(obj.y) } : {}),
    };
  });
  const typeValidator = objectValidator((obj) => {
    if (typeof obj.text !== "string") return "text must be a string.";
    return {
      ...(typeof obj.ref === "string" && obj.ref.trim() ? { ref: obj.ref.trim() } : {}),
      text: obj.text,
      ...(typeof obj.submit === "boolean" ? { submit: obj.submit } : {}),
    };
  });
  const screenshotValidator = objectValidator((obj) => ({
    ...(typeof obj.fullPage === "boolean" ? { fullPage: obj.fullPage } : {}),
  }));
  const previewValidator = objectValidator((obj) => {
    const hasHtml = typeof obj.html === "string" && obj.html.length > 0;
    const hasPath = typeof obj.path === "string" && obj.path.trim().length > 0;
    if (!hasHtml && !hasPath) return "Provide either html or path to preview.";
    return {
      ...(hasHtml ? { html: String(obj.html) } : {}),
      ...(hasPath ? { path: String(obj.path).trim() } : {}),
      ...(typeof obj.title === "string" && obj.title.trim() ? { title: obj.title.trim() } : {}),
    };
  });

  const specs = [
    {
      name: "browser_navigate",
      description: "Navigate the Agent browser to an HTTP/HTTPS URL and wait for the page to load.",
      inputSchema: navigateValidator,
      inputJsonSchema: {
        type: "object",
        properties: { url: { type: "string", description: "HTTP or HTTPS URL to open." } },
        required: ["url"],
        additionalProperties: false,
      },
      readOnly: false,
      maxOutputBytes: 8_000,
    },
    {
      name: "browser_snapshot",
      description: "Inspect visible interactive elements (links, buttons, inputs) with ref IDs and bounding boxes.",
      inputSchema: emptyValidator,
      inputJsonSchema: { type: "object", properties: {}, additionalProperties: false },
      readOnly: true,
      maxOutputBytes: 48_000,
    },
    {
      name: "browser_click",
      description: "Click a page element by ref ID (from browser_snapshot) or viewport coordinates (x, y).",
      inputSchema: clickValidator,
      inputJsonSchema: {
        type: "object",
        properties: {
          ref: { type: "string", description: "Element ref ID from browser_snapshot." },
          x: { type: "number", description: "Viewport X coordinate." },
          y: { type: "number", description: "Viewport Y coordinate." },
        },
        additionalProperties: false,
      },
      readOnly: false,
      maxOutputBytes: 8_000,
    },
    {
      name: "browser_type",
      description: "Type text into a focused or ref-targeted input element, optionally submitting with Enter.",
      inputSchema: typeValidator,
      inputJsonSchema: {
        type: "object",
        properties: {
          ref: { type: "string", description: "Optional element ref ID to focus before typing." },
          text: { type: "string", description: "Text to type." },
          submit: { type: "boolean", description: "Press Enter after typing." },
        },
        required: ["text"],
        additionalProperties: false,
      },
      readOnly: false,
      maxOutputBytes: 8_000,
    },
    {
      name: "browser_screenshot",
      description: "Capture a screenshot of the current Agent browser page for visual inspection.",
      inputSchema: screenshotValidator,
      inputJsonSchema: {
        type: "object",
        properties: { fullPage: { type: "boolean", description: "Capture full scrollable page if supported." } },
        additionalProperties: false,
      },
      readOnly: true,
      maxOutputBytes: 8_000,
    },
    {
      name: "browser_back",
      description: "Navigate back one step in the Agent browser history.",
      inputSchema: emptyValidator,
      inputJsonSchema: { type: "object", properties: {}, additionalProperties: false },
      readOnly: false,
      maxOutputBytes: 8_000,
    },
    {
      name: "browser_reload",
      description: "Reload the current page in the Agent browser.",
      inputSchema: emptyValidator,
      inputJsonSchema: { type: "object", properties: {}, additionalProperties: false },
      readOnly: false,
      maxOutputBytes: 8_000,
    },
    {
      name: "browser_preview",
      description: "Preview supplied HTML or an existing workspace HTML file in the Agent browser.",
      inputSchema: previewValidator,
      inputJsonSchema: {
        type: "object",
        properties: {
          html: { type: "string", description: "Inline HTML source to preview." },
          path: { type: "string", description: "Relative workspace path to an HTML file." },
          title: { type: "string", description: "Optional preview title." },
        },
        additionalProperties: false,
      },
      readOnly: false,
      maxOutputBytes: 8_000,
    },
  ] as const;

  let version = 1;
  for (const spec of specs) {
    api.registerTool({
      id: `extension.browser-use.${spec.name}`,
      definition: {
        name: spec.name,
        description: spec.description,
        inputSchema: spec.inputSchema,
        inputJsonSchema: spec.inputJsonSchema,
        readOnly: spec.readOnly,
        parallelSafe: false,
        maxOutputBytes: spec.maxOutputBytes,
      },
      program: {
        describe: () => ({
          toolId: `extension.browser-use.${spec.name}`,
          version: String(version),
          capabilities: [spec.name],
          constraints: ["Executes through the desktop embedded browser host bridge."],
        }),
        inspect: () => ({ version }),
        propose: async (change: unknown) => ({
          toolId: `extension.browser-use.${spec.name}`,
          baseVersion: String(version),
          candidateVersion: String(version + 1),
          state: { version: version + 1, change },
        }),
        validate: async () => ({ valid: true, issues: [] }),
      },
      execute: async (args: Record<string, unknown>, execution?: { signal?: AbortSignal }) => {
        const op = spec.name.replace(/^browser_/, "") as BrowserHostCommand["op"];
        const result = await host.execute({ op, ...args } as BrowserHostCommand, execution?.signal);
        if (!result.ok) {
          return { content: `Browser error: ${result.error ?? "unknown error"}`, isError: true };
        }
        if (spec.name === "browser_snapshot") {
          const header = `URL: ${result.url ?? ""}\nTitle: ${result.title ?? ""}`;
          return { content: `${header}\n\n${formatNodes(result.nodes ?? [])}` };
        }
        if (spec.name === "browser_screenshot" && result.screenshotBase64) {
          return {
            content: `Captured browser screenshot of ${result.url ?? "page"} (${result.title ?? "untitled"}).`,
            images: [{ data: result.screenshotBase64, mimeType: result.mimeType ?? "image/png" }],
          };
        }
        return {
          content: JSON.stringify({
            url: result.url,
            title: result.title,
            ...(result.clicked ? { clicked: result.clicked } : {}),
            ...(result.typed ? { typed: result.typed } : {}),
          }),
        };
      },
    });
  }
}
