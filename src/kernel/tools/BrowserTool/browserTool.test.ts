import { afterEach, expect, test } from "bun:test";
import {
  ToolCatalogToken,
  createRuntime,
  createToolCatalog,
} from "@vibeharness/sdk";
import {
  browserTool,
  executeBrowserOperation,
} from "./browserTool.js";
import { configureDesktopBrowserHost } from "../../platform/module.js";
import type {
  BrowserHostClient,
  BrowserHostCommand,
  BrowserHostResult,
} from "./browserHost.js";

const originalHost = process.env.VIBEHARNESS_BROWSER_HOST;
const originalToken = process.env.VIBEHARNESS_BROWSER_HOST_TOKEN;

afterEach(() => {
  configureDesktopBrowserHost(undefined);
  if (originalHost === undefined) delete process.env.VIBEHARNESS_BROWSER_HOST;
  else process.env.VIBEHARNESS_BROWSER_HOST = originalHost;
  if (originalToken === undefined) delete process.env.VIBEHARNESS_BROWSER_HOST_TOKEN;
  else process.env.VIBEHARNESS_BROWSER_HOST_TOKEN = originalToken;
});

function fakeHost(result: BrowserHostResult = { ok: true }) {
  const commands: BrowserHostCommand[] = [];
  const host: BrowserHostClient = {
    async execute(command) {
      commands.push(command);
      return result;
    },
  };
  return { host, commands };
}

test("registers browser tools only when the local desktop host is configured", async () => {
  delete process.env.VIBEHARNESS_BROWSER_HOST;
  delete process.env.VIBEHARNESS_BROWSER_HOST_TOKEN;
  const unavailable = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "browser-tools.no-host.catalog", version: "1" }) },
      { plugin: browserTool },
    ],
  });

  try {
    expect(unavailable.get(ToolCatalogToken).list().map((tool) => tool.definition.name))
      .not.toContain("browser_screenshot");
  } finally {
    await unavailable.dispose();
  }

  process.env.VIBEHARNESS_BROWSER_HOST = "http://127.0.0.1:9";
  process.env.VIBEHARNESS_BROWSER_HOST_TOKEN = "one-time-secret";
  const available = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "browser-tools.host.catalog", version: "1" }) },
      { plugin: browserTool },
    ],
  });

  try {
    expect(available.get(ToolCatalogToken).list().map((tool) => tool.definition.name))
      .toEqual([
        "browser_navigate",
        "browser_snapshot",
        "browser_click",
        "browser_type",
        "browser_screenshot",
        "browser_back",
        "browser_reload",
        "browser_preview",
      ]);
    expect(process.env.VIBEHARNESS_BROWSER_HOST_TOKEN).toBeUndefined();
  } finally {
    await available.dispose();
  }
});

test("maps browser calls to host operations and keeps external navigation safe", async () => {
  const { host, commands } = fakeHost({
    ok: true,
    url: "http://localhost:4173/",
    title: "Preview",
  });

  const invalid = await executeBrowserOperation(
    "browser_navigate",
    { url: "javascript:alert(1)" },
    host,
  );
  const navigated = await executeBrowserOperation(
    "browser_navigate",
    { url: " http://localhost:4173/ " },
    host,
  );
  await executeBrowserOperation("browser_click", { ref: "e4" }, host);
  await executeBrowserOperation("browser_type", {
    text: "hello",
    ref: "e5",
    submit: true,
  }, host);
  const preview = await executeBrowserOperation("browser_preview", {
    html: "<h1>Preview</h1>",
    name: "demo",
  }, host);

  expect(invalid.isError).toBe(true);
  expect(commands).toEqual([
    { op: "navigate", url: "http://localhost:4173/" },
    { op: "click", ref: "e4" },
    { op: "type", text: "hello", ref: "e5", submit: true },
    { op: "preview", html: "<h1>Preview</h1>", name: "demo" },
  ]);
  expect(navigated.content).toContain("title: Preview");
  expect(preview.content).toContain("Take a screenshot");
});

test("returns validated screenshot attachments and rejects oversized or invalid images", async () => {
  const validHost = fakeHost({
    ok: true,
    screenshotBase64: "aGVsbG8=",
    mimeType: "image/png",
    viewportWidth: 1280,
    viewportHeight: 900,
  });
  const screenshot = await executeBrowserOperation(
    "browser_screenshot",
    {},
    validHost.host,
  );
  expect(screenshot.images).toEqual([{ mimeType: "image/png", data: "aGVsbG8=" }]);

  const invalidHost = fakeHost({ ok: true, screenshotBase64: "data:image/svg+xml;base64,PHN2Zz4=", mimeType: "image/svg+xml" });
  const invalid = await executeBrowserOperation("browser_screenshot", {}, invalidHost.host);
  expect(invalid.isError).toBe(true);

  const oversizedHost = fakeHost({ ok: true, screenshotBase64: "A".repeat(8_000_001), mimeType: "image/png" });
  const oversized = await executeBrowserOperation("browser_screenshot", {}, oversizedHost.host);
  expect(oversized.isError).toBe(true);
});
