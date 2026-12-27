import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const {
  clampWindowBounds,
  createDesktopStateStore,
  resolveStartupWorkspace,
  sanitizeEmbeddedBrowserUrl,
} = require("./desktopStateStore.cjs") as {
  clampWindowBounds(
    saved: unknown,
    displays: Array<{ workArea: { x: number; y: number; width: number; height: number } }>,
  ): { width: number; height: number; x?: number; y?: number; maximized: boolean };
  createDesktopStateStore(options: { getFilePath: () => string }): {
    getState(): {
      activeWorkspace: string | null;
      windowBounds: { width: number; height: number; x?: number; y?: number; maximized: boolean };
      embeddedBrowserUrl: string;
      sessionBrowserUrls: Record<string, string>;
      rendererState: Record<string, string>;
    };
    setActiveWorkspace(workspacePath: string | null): unknown;
    updateState(patch: Record<string, unknown>): unknown;
    setWindowBounds(bounds: Record<string, unknown>): unknown;
    setEmbeddedBrowserUrl(url: string): unknown;
    setRendererState(next: Record<string, string>): unknown;
  };
  resolveStartupWorkspace(input: {
    explicitWorkspace?: string;
    projectRoot?: string;
    savedWorkspace?: string;
    registeredWorkspaces?: string[];
  }): string;
  sanitizeEmbeddedBrowserUrl(raw: unknown): string;
};

const tempDirs: string[] = [];

function createTempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "vh-desktop-state-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("desktopStateStore", () => {
  test("persists and reloads activeWorkspace, windowBounds, and embeddedBrowserUrl", () => {
    const dir = createTempDir();
    const filePath = path.join(dir, "desktop-state.json");
    const store = createDesktopStateStore({ getFilePath: () => filePath });

    expect(store.getState()).toEqual({
      activeWorkspace: null,
      windowBounds: { width: 1440, height: 920, maximized: false },
      embeddedBrowserUrl: "",
      sessionBrowserUrls: {},
      rendererState: {},
    });

    const workspaceDir = path.join(dir, "repo");
    mkdirSync(workspaceDir, { recursive: true });

    store.setActiveWorkspace(workspaceDir);
    store.setWindowBounds({ width: 1280, height: 800, x: -300, y: 120, maximized: true });
    store.setEmbeddedBrowserUrl("https://example.com/docs?q=1");
    store.setRendererState({
      "vibeharness.model": "deepseek/deepseek-chat",
      "vibeharness.uiState": "{\"inspectorTab\":\"browser\"}",
    });

    const reloaded = createDesktopStateStore({ getFilePath: () => filePath }).getState();
    expect(reloaded.activeWorkspace).toBe(path.resolve(workspaceDir));
    expect(reloaded.windowBounds).toEqual({
      width: 1280,
      height: 800,
      x: -300,
      y: 120,
      maximized: true,
    });
    expect(reloaded.embeddedBrowserUrl).toBe("https://example.com/docs?q=1");
    expect(reloaded.rendererState).toEqual({
      "vibeharness.model": "deepseek/deepseek-chat",
      "vibeharness.uiState": "{\"inspectorTab\":\"browser\"}",
    });
  });

  test("persists sanitized browser URLs per session", () => {
    const dir = createTempDir();
    const filePath = path.join(dir, "desktop-state.json");
    const store = createDesktopStateStore({ getFilePath: () => filePath });
    store.updateState({ sessionBrowserUrls: {
      one: "https://example.com/one", two: "https://example.com/two", invalid: "javascript:alert(1)",
    } });
    expect(createDesktopStateStore({ getFilePath: () => filePath }).getState()).toMatchObject({
      sessionBrowserUrls: { one: "https://example.com/one", two: "https://example.com/two" },
    });
  });

  test("sanitizes unsafe embedded browser URLs", () => {
    expect(sanitizeEmbeddedBrowserUrl("javascript:alert(1)")).toBe("");
    expect(sanitizeEmbeddedBrowserUrl("file:///C:/secret.txt")).toBe("");
    expect(sanitizeEmbeddedBrowserUrl("not a url")).toBe("");
    expect(sanitizeEmbeddedBrowserUrl("https://OpenAI.com/docs")).toBe("https://openai.com/docs");
  });

  test("resolveStartupWorkspace prioritizes explicit override, then existing saved workspace, then projectRoot", () => {
    const dir = createTempDir();
    const projectRoot = path.join(dir, "project-root");
    const saved = path.join(dir, "saved-ws");
    const registered = path.join(dir, "registered-ws");
    const explicit = path.join(dir, "explicit-ws");
    mkdirSync(projectRoot);
    mkdirSync(saved);
    mkdirSync(registered);

    expect(resolveStartupWorkspace({
      explicitWorkspace: explicit,
      projectRoot,
      savedWorkspace: saved,
      registeredWorkspaces: [registered],
    })).toBe(path.resolve(explicit));

    expect(resolveStartupWorkspace({
      explicitWorkspace: "",
      projectRoot,
      savedWorkspace: saved,
      registeredWorkspaces: [registered],
    })).toBe(path.resolve(saved));

    expect(resolveStartupWorkspace({
      explicitWorkspace: "",
      projectRoot,
      savedWorkspace: path.join(dir, "deleted-ws"),
      registeredWorkspaces: [registered],
    })).toBe(path.resolve(projectRoot));

    expect(resolveStartupWorkspace({
      explicitWorkspace: "",
      projectRoot: path.join(dir, "missing-root"),
      savedWorkspace: path.join(dir, "deleted-ws"),
      registeredWorkspaces: [registered],
    })).toBe(path.resolve(registered));
  });

  test("clampWindowBounds preserves multi-monitor negative coordinates and drops completely offscreen bounds", () => {
    const displays = [
      { workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
      { workArea: { x: -1920, y: 0, width: 1920, height: 1040 } },
    ];

    expect(clampWindowBounds(
      { width: 1200, height: 800, x: -1500, y: 100, maximized: false },
      displays,
    )).toEqual({
      width: 1200,
      height: 800,
      x: -1500,
      y: 100,
      maximized: false,
    });

    expect(clampWindowBounds(
      { width: 1200, height: 800, x: 5000, y: 5000, maximized: false },
      displays,
    )).toEqual({
      width: 1200,
      height: 800,
      maximized: false,
    });

    expect(clampWindowBounds(
      { width: 300, height: 200, maximized: true },
      displays,
    )).toEqual({
      width: 940,
      height: 640,
      maximized: true,
    });
  });

  test("recovers cleanly when desktop-state.json is corrupt", () => {
    const dir = createTempDir();
    const filePath = path.join(dir, "desktop-state.json");
    writeFileSync(filePath, "{bad json", "utf8");
    const store = createDesktopStateStore({ getFilePath: () => filePath });
    expect(store.getState()).toEqual({
      activeWorkspace: null,
      windowBounds: { width: 1440, height: 920, maximized: false },
      embeddedBrowserUrl: "",
      sessionBrowserUrls: {},
      rendererState: {},
    });
  });
});
