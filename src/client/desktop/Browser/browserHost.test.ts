import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, expect, test } from "bun:test";

type BrowserResult = {
  readonly ok: boolean;
  readonly error?: string;
  readonly url?: string;
  readonly snapshot?: string;
  readonly screenshotBase64?: string;
  readonly transport?: string;
};

type BrowserHostController = {
  start(): Promise<{ baseUrl: string; token: string }>;
  stop(): void;
  handleCommand(command: Record<string, unknown>): Promise<BrowserResult>;
};

type BrowserHostModule = {
  createBrowserHostController(options: Record<string, unknown>): BrowserHostController;
};

const require = createRequire(import.meta.url);
const browserHost = require("./browserHost.cjs") as BrowserHostModule;
const hosts: BrowserHostController[] = [];
const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) host.stop();
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true }),
  ));
});

class FakeGuest extends EventEmitter {
  url = "";
  loading = false;
  title = "VibeHarness test page";

  isDestroyed(): boolean {
    return false;
  }

  getURL(): string {
    return this.url;
  }

  getTitle(): string {
    return this.title;
  }

  isLoading(): boolean {
    return this.loading;
  }

  executeJavaScript(script: string): Promise<unknown> {
    if (script.includes("Math.round(rect.left + rect.width / 2)")) {
      return Promise.resolve({ x: 10, y: 20 });
    }
    if (script.includes("el.focus()")) return Promise.resolve({ ok: true });
    return Promise.resolve({
      url: this.url,
      title: this.title,
      nodes: [{ ref: "e0", tag: "button", name: "Continue", box: { x: 1, y: 2, width: 3, height: 4 } }],
      viewportWidth: 1280,
      viewportHeight: 900,
    });
  }

  sendInputEvent(): boolean {
    return true;
  }

  capturePage(): Promise<{ getSize(): { width: number; height: number }; toPNG(): Buffer }> {
    return Promise.resolve({
      getSize: () => ({ width: 1280, height: 900 }),
      toPNG: () => Buffer.from("png"),
    });
  }

  goBack(): void {
    this.url = "about:blank";
  }

  reload(): void {}

  loadURL(url: string): Promise<void> {
    this.url = url;
    this.loading = true;
    queueMicrotask(() => {
      this.loading = false;
      this.emit("did-finish-load");
    });
    return Promise.resolve();
  }
}

class FakeBrowserWindow extends EventEmitter {
  static latest: FakeBrowserWindow | undefined;

  readonly webContents = new FakeGuest();
  destroyed = false;

  constructor(_options: unknown) {
    super();
    FakeBrowserWindow.latest = this;
  }

  setContentSize(): void {}

  isDestroyed(): boolean {
    return this.destroyed;
  }

  destroy(): void {
    this.destroyed = true;
  }
}

function createHost(
  workspaceRoot: string,
  scratchRoot: string,
  openExternal?: (url: string) => Promise<void>,
): BrowserHostController {
  const host = browserHost.createBrowserHostController({
    getWorkspaceRoot: () => workspaceRoot,
    BrowserWindow: FakeBrowserWindow,
    scratchRoot,
    requireAuth: true,
    ...(openExternal ? { openExternal } : {}),
  });
  hosts.push(host);
  return host;
}

test("browser host opens external OAuth URLs through the desktop shell", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-browser-test-"));
  temporaryDirectories.push(directory);
  const opened: string[] = [];
  const host = createHost(directory, join(directory, "previews"), async (url) => { opened.push(url); });
  const { baseUrl, token } = await host.start();
  const response = await fetch(new URL("/open-external", baseUrl), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-vibeharness-browser-token": token,
    },
    body: JSON.stringify({ url: "https://auth.openai.com/" }),
  });
  expect(response.status).toBe(200);
  expect(opened).toEqual(["https://auth.openai.com/"]);

  const rejected = await fetch(new URL("/open-external", baseUrl), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-vibeharness-browser-token": token,
    },
    body: JSON.stringify({ url: "javascript:alert(1)" }),
  });
  expect(rejected.status).toBe(400);
});

test("browser host opens OAuth URLs in the embedded browser when enabled", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-browser-test-"));
  temporaryDirectories.push(directory);
  const embedded: string[] = [];
  const external: string[] = [];
  const host = browserHost.createBrowserHostController({
    getWorkspaceRoot: () => directory,
    BrowserWindow: FakeBrowserWindow,
    scratchRoot: join(directory, "previews"),
    openExternal: async (url: string) => { external.push(url); },
    openOAuthInEmbedded: async (url: string) => {
      embedded.push(url);
      return true;
    },
  });
  hosts.push(host);
  const { baseUrl, token } = await host.start();
  const response = await fetch(new URL("/open-external", baseUrl), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-vibeharness-browser-token": token,
    },
    body: JSON.stringify({ url: "https://auth.openai.com/authorize" }),
  });

  expect(response.status).toBe(200);
  expect(embedded).toEqual(["https://auth.openai.com/authorize"]);
  expect(external).toEqual([]);
});

test("desktop requires a private token for browser host control routes", async () => {
  const mainSource = await readFile(new URL("../main.cjs", import.meta.url), "utf8");
  const browserHostOptions = mainSource.match(
    /const browserHost = createBrowserHostController\(\{([\s\S]*?)\n\}\);/,
  )?.[1];

  expect(browserHostOptions).toBeDefined();
  expect(browserHostOptions).toMatch(/\brequireAuth\s*:\s*true\b/);
});

test("authenticated browser host rejects missing tokens before browser or computer actions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-browser-auth-test-"));
  temporaryDirectories.push(directory);
  let computerCalls = 0;
  const host = browserHost.createBrowserHostController({
    getWorkspaceRoot: () => directory,
    BrowserWindow: FakeBrowserWindow,
    scratchRoot: join(directory, "previews"),
    requireAuth: true,
    onComputerCommand: () => {
      computerCalls += 1;
      return { ok: true };
    },
  });
  hosts.push(host);
  const { baseUrl, token } = await host.start();

  const unauthenticatedBrowser = await fetch(new URL("/browser/command", baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ op: "reload" }),
  });
  const unauthenticatedComputer = await fetch(new URL("/computer/command", baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ op: "click", x: 10, y: 20 }),
  });

  expect(unauthenticatedBrowser.status).toBe(401);
  expect(unauthenticatedComputer.status).toBe(401);
  expect(computerCalls).toBe(0);

  const authorizedComputer = await fetch(new URL("/computer/command", baseUrl), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-vibeharness-browser-token": token,
    },
    body: JSON.stringify({ op: "click", x: 10, y: 20 }),
  });
  expect(authorizedComputer.status).toBe(200);
  expect(computerCalls).toBe(1);
});

test("browser host serves only canonical files inside the workspace", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-browser-test-"));
  temporaryDirectories.push(directory);
  const workspace = join(directory, "workspace");
  await mkdir(workspace);
  await writeFile(join(workspace, "index.html"), "<h1>workspace page</h1>", "utf8");
  await writeFile(join(directory, "outside.html"), "<h1>outside page</h1>", "utf8");

  const host = createHost(workspace, join(directory, "previews"));
  const { baseUrl, token } = await host.start();
  const health = await fetch(new URL("/health", baseUrl));
  expect(health.status).toBe(200);

  const loopbackNoToken = await fetch(new URL("/browser/command", baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ op: "reload" }),
  });
  expect(loopbackNoToken.status).toBe(401);

  const authorized = await fetch(new URL("/browser/command", baseUrl), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-vibeharness-browser-token": token,
    },
    body: JSON.stringify({ op: "unsupported" }),
  });
  expect(authorized.status).toBe(200);
  expect(((await authorized.json()) as BrowserResult).ok).toBe(false);

  const preview = await host.handleCommand({ op: "preview", path: "index.html" });
  expect(preview.ok).toBe(true);
  const pageUrl = FakeBrowserWindow.latest?.webContents.url;
  expect(pageUrl).toContain("/preview/");
  const previewResponse = await fetch(pageUrl!);
  expect(previewResponse.status).toBe(200);
  expect(await previewResponse.text()).toContain("workspace page");

  const htmlPreview = await host.handleCommand({
    op: "preview",
    html: "<h1>temporary preview</h1>",
    name: "test page",
  });
  expect(htmlPreview.ok).toBe(true);
  const scratchUrl = FakeBrowserWindow.latest?.webContents.url;
  expect(scratchUrl).toContain("/scratch/");
  const scratchResponse = await fetch(scratchUrl!);
  expect(scratchResponse.status).toBe(200);
  expect(await scratchResponse.text()).toContain("temporary preview");

  const outsidePreview = await host.handleCommand({ op: "preview", path: "../outside.html" });
  expect(outsidePreview.ok).toBe(false);
  expect(outsidePreview.error).toContain("工作区");

  const symlinkPath = join(workspace, "outside-link.html");
  try {
    await symlink(join(directory, "outside.html"), symlinkPath);
    const previewPath = new URL(pageUrl!).pathname;
    const previewRoot = previewPath.slice(0, previewPath.lastIndexOf("/") + 1);
    const symlinkResponse = await fetch(new URL(`${previewRoot}outside-link.html`, baseUrl));
    expect(symlinkResponse.status).toBe(403);

    const symlinkPreview = await host.handleCommand({ op: "preview", path: "outside-link.html" });
    expect(symlinkPreview.ok).toBe(false);
    expect(symlinkPreview.error).toContain("工作区");
  } catch (error) {
    if (!(error instanceof Error) || !["EPERM", "EACCES", "ENOTSUP"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      throw error;
    }
  }

  expect(token.length).toBeGreaterThan(20);
});

test("browser host supports navigation, snapshots, input, screenshots, history, and reload", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-browser-actions-"));
  temporaryDirectories.push(directory);
  const host = createHost(directory, join(directory, "previews"));
  await host.start();

  const navigation = await host.handleCommand({ op: "navigate", url: "https://example.com" });
  expect(navigation.ok).toBe(true);
  expect(navigation.url).toBe("https://example.com");

  const snapshot = await host.handleCommand({ op: "snapshot" });
  expect(snapshot.ok).toBe(true);
  expect(snapshot).toHaveProperty("snapshot");

  const click = await host.handleCommand({ op: "click", ref: "e0" });
  expect(click.ok).toBe(true);
  const typed = await host.handleCommand({ op: "type", text: "hello", ref: "e0" });
  expect(typed.ok).toBe(true);

  const screenshot = await host.handleCommand({ op: "screenshot" });
  expect(screenshot.ok).toBe(true);
  expect(screenshot).toHaveProperty("screenshotBase64", Buffer.from("png").toString("base64"));

  expect((await host.handleCommand({ op: "back" })).ok).toBe(true);
  expect((await host.handleCommand({ op: "reload" })).ok).toBe(true);
});

test("browser host uses CDP debugger Input.dispatch* when available and detaches on destroy", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-browser-cdp-"));
  temporaryDirectories.push(directory);
  const cdpCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let attached = false;
  let detached = false;
  const host = createHost(directory, join(directory, "previews"));
  await host.start();
  await host.handleCommand({ op: "navigate", url: "https://example.com" });

  const guest = FakeBrowserWindow.latest!.webContents as unknown as Record<string, unknown>;
  guest.debugger = {
    isAttached: () => attached,
    attach: () => { attached = true; },
    detach: () => { attached = false; detached = true; },
    sendCommand: async (method: string, params: Record<string, unknown>) => {
      cdpCalls.push({ method, params });
      return {};
    },
  };

  const dblClick = await host.handleCommand({ op: "click", ref: "e0", clickCount: 2 });
  expect(dblClick.ok).toBe(true);
  expect(dblClick.transport).toBe("cdp");
  expect(cdpCalls.some((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mousePressed" && c.params.clickCount === 2)).toBe(true);

  const press = await host.handleCommand({ op: "press", keys: ["ctrl", "a"] });
  expect(press.ok).toBe(true);
  expect(press.transport).toBe("cdp");
  expect(cdpCalls.some((c) => c.method === "Input.dispatchKeyEvent" && c.params.type === "keyDown" && c.params.modifiers === 2)).toBe(true);

  FakeBrowserWindow.latest!.emit("closed");
  guest.emit && (guest.emit as (e: string) => void)("destroyed");
  expect(detached || !attached).toBe(true);
});
