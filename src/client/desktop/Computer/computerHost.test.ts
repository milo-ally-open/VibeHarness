import { createRequire } from "node:module";
import { expect, test } from "bun:test";

const require = createRequire(import.meta.url);
const { createComputerHostController } = require("./computerHost.cjs") as {
  createComputerHostController(options: Record<string, unknown>): {
    handleCommand(command: Record<string, unknown>): Promise<Record<string, unknown>>;
    stop(): void;
  };
};

test("computerHost captures scaled screen PNG and maps logical coordinates with DPI scaling", async () => {
  const nativeCalls: Array<Record<string, unknown>> = [];
  const fakeImage = {
    isEmpty: () => false,
    getSize: () => ({ width: 1568, height: 882 }),
    toPNG: () => Buffer.from("desktop-png"),
    crop: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 200, height: 100 }),
      toPNG: () => Buffer.from("cropped-png"),
    }),
  };

  const controller = createComputerHostController({
    disableOverlay: true,
    platform: "win32",
    screen: {
      getPrimaryDisplay: () => ({
        size: { width: 1920, height: 1080 },
        scaleFactor: 1.5,
      }),
    },
    desktopCapturer: {
      getSources: async () => [{ id: "screen:0", name: "Entire Screen", thumbnail: fakeImage }],
    },
    executeNative: async (payload: Record<string, unknown>) => {
      nativeCalls.push(payload);
      if (payload.op === "windows") {
        return {
          ok: true,
          windows: [{ title: "Calculator", x: 150, y: 300, width: 600, height: 900 }],
        };
      }
      return { ok: true };
    },
  });

  try {
    const shot = await controller.handleCommand({ op: "screenshot" });
    expect(shot.ok).toBe(true);
    expect(shot.logicalWidth).toBe(1920);
    expect(shot.logicalHeight).toBe(1080);
    expect(shot.imageWidth).toBe(1568);
    expect(shot.mimeType).toBe("image/png");

    const click = await controller.handleCommand({
      op: "mouse",
      action: "left_click",
      x: 100,
      y: 200,
    });
    expect(click.ok).toBe(true);
    expect(nativeCalls.at(-1)).toMatchObject({
      op: "mouse",
      action: "left_click",
      x: 150,
      y: 300,
    });

    const typed = await controller.handleCommand({
      op: "keyboard",
      action: "type",
      text: "你好 VibeHarness",
    });
    expect(typed.ok).toBe(true);
    expect(nativeCalls.at(-1)).toMatchObject({
      op: "keyboard",
      action: "type",
      text: "你好 VibeHarness",
    });

    const wins = await controller.handleCommand({ op: "windows", action: "list" });
    expect(wins.ok).toBe(true);
    expect(wins.windows).toEqual([
      { title: "Calculator", x: 100, y: 200, width: 400, height: 600 },
    ]);
  } finally {
    controller.stop();
  }
});

test("computerHost uses logical coordinates on macOS and Linux drivers", async () => {
  const macCalls: Array<Record<string, unknown>> = [];
  const macController = createComputerHostController({
    disableOverlay: true,
    platform: "darwin",
    screen: {
      getPrimaryDisplay: () => ({
        size: { width: 1512, height: 982 },
        scaleFactor: 2,
      }),
    },
    executeNative: async (payload: Record<string, unknown>) => {
      macCalls.push(payload);
      return { ok: true };
    },
  });
  try {
    const click = await macController.handleCommand({
      op: "mouse",
      action: "left_click",
      x: 100,
      y: 200,
    });
    expect(click.ok).toBe(true);
    expect(macCalls.at(-1)).toMatchObject({ op: "mouse", action: "left_click", x: 100, y: 200 });
  } finally {
    macController.stop();
  }
});

test("computerHost defers getTempDir evaluation until the platform driver runs", () => {
  let calls = 0;
  let activeTempDir = "C:\\before-ready\\tmp\\computer-use";
  const controller = createComputerHostController({
    disableOverlay: true,
    platform: "win32",
    getTempDir: () => {
      calls += 1;
      return activeTempDir;
    },
  });
  try {
    expect(calls).toBe(0);
    activeTempDir = "E:\\workspace\\VibeHarness\\.vibeharness\\home\\tmp\\computer-use";
  } finally {
    controller.stop();
  }
});

test("computerHost maps image coordinates to logical/physical coordinates and waits for windows", async () => {
  const nativeCalls: Array<Record<string, unknown>> = [];
  let winPoll = 0;
  const fakeImage = {
    isEmpty: () => false,
    getSize: () => ({ width: 1568, height: 980 }),
    toPNG: () => Buffer.from("desktop-png"),
  };
  const controller = createComputerHostController({
    disableOverlay: true,
    platform: "win32",
    screen: {
      getPrimaryDisplay: () => ({
        size: { width: 1707, height: 1067 },
        scaleFactor: 1.5,
      }),
    },
    desktopCapturer: {
      getSources: async () => [{ id: "screen:0", name: "Entire Screen", thumbnail: fakeImage }],
    },
    executeNative: async (payload: Record<string, unknown>) => {
      nativeCalls.push(payload);
      if (payload.op === "windows" && payload.action === "list") {
        winPoll += 1;
        return {
          ok: true,
          foregroundWindow: { handle: "1", title: "WeChat", className: "WeChatMainWndForPC" },
          windows: winPoll >= 2
            ? [{ zOrder: 0, isForeground: true, handle: "1", title: "WeChat", className: "WeChatMainWndForPC", x: 150, y: 150, width: 900, height: 600 }]
            : [],
        };
      }
      return {
        ok: true,
        feedback: {
          foregroundWindow: { handle: "2", title: "Program Manager", className: "Progman" },
          windowUnderCursor: { handle: "2", title: "Program Manager", className: "Progman" },
          cursorPos: { x: 1280, y: 800 },
          doubleClickTimeMs: 500,
        },
      };
    },
  });
  try {
    await controller.handleCommand({ op: "screenshot" });
    const dbl = await controller.handleCommand({
      op: "mouse",
      action: "double_click",
      x: 784,
      y: 490,
      coordinateSpace: "image",
    });
    expect(dbl.ok).toBe(true);
    expect(dbl.x).toBe(854);
    expect(dbl.y).toBe(534);
    expect(dbl.feedback).toBeDefined();

    const waited = await controller.handleCommand({
      op: "wait",
      windowTitle: "wechat",
      timeoutMs: 3000,
    });
    expect(waited.ok).toBe(true);
    expect((waited.matchedWindow as Record<string, unknown>).title).toBe("WeChat");
  } finally {
    controller.stop();
  }
});

test("computerHost manages session_enter, Esc takeover exit without lockout, re-entry, and session_exit", async () => {
  const registered = new Map<string, () => void>();
  const controller = createComputerHostController({
    disableOverlay: true,
    platform: "win32",
    executeNative: async () => ({ ok: true }),
    globalShortcut: {
      register: (accel: string, cb: () => void) => {
        registered.set(accel, cb);
        return true;
      },
      unregister: (accel: string) => {
        registered.delete(accel);
      },
    },
  });
  try {
    const enter = await controller.handleCommand({ op: "session_enter" });
    expect(enter).toEqual({ ok: true, active: true, takeoverExited: false, interrupted: false });
    expect(registered.has("Escape")).toBe(true);

    // User presses Esc between actions -> exits takeover and notifies the next implicit action once.
    registered.get("Escape")!();
    const afterEsc = await controller.handleCommand({ op: "session_status" });
    expect(afterEsc).toEqual({ ok: true, active: false, takeoverExited: true, interrupted: false });

    const implicitNotice = await controller.handleCommand({ op: "mouse", action: "left_click", x: 10, y: 10 });
    expect(implicitNotice.ok).toBe(false);
    expect(implicitNotice.takeoverExited).toBe(true);
    expect(implicitNotice.interrupted).toBe(false);

    // Agent is NOT permanently blocked and can re-enter Computer Use cleanly afterwards.
    const reenter = await controller.handleCommand({ op: "session_enter" });
    expect(reenter).toEqual({ ok: true, active: true, takeoverExited: false, interrupted: false });

    const exit = await controller.handleCommand({ op: "session_exit" });
    expect(exit).toEqual({ ok: true, active: false, takeoverExited: false, interrupted: false });
  } finally {
    controller.stop();
  }
});

test("computerHost detects native Esc poll, aborts in-flight wait, releases modifiers, restores cursor, ignores Agent esc, and lets Agent re-enter", async () => {
  let escDown = false;
  let latchResetCalls = 0;
  let cursorEntered = 0;
  let cursorExited = 0;
  let modifiersReleased = 0;
  let takeoverExitHookCalls = 0;
  const controller = (createComputerHostController as (opts: Record<string, unknown>) => {
    handleCommand(command: Record<string, unknown>): Promise<Record<string, unknown>>;
    clearInterrupt(): void;
    stop(): void;
  })({
    disableOverlay: true,
    platform: "win32",
    screen: {
      getPrimaryDisplay: () => ({ size: { width: 1920, height: 1080 }, scaleFactor: 1 }),
    },
    executeNative: async (payload: Record<string, unknown>) => {
      if (payload.op === "keyboard" && Array.isArray(payload.keys) && payload.keys.includes("esc")) {
        escDown = true; // Simulate OS seeing Agent's injected Esc briefly.
      }
      return { ok: true };
    },
    resetEscLatch: () => {
      latchResetCalls += 1;
      escDown = false;
    },
    pollEscPressed: () => escDown,
    enterTakeoverCursor: () => { cursorEntered += 1; },
    exitTakeoverCursor: () => { cursorExited += 1; },
    releaseAllModifiers: () => { modifiersReleased += 1; },
    onTakeoverExit: () => { takeoverExitHookCalls += 1; },
  });

  try {
    const entered = await controller.handleCommand({ op: "session_enter" });
    expect(entered).toEqual({ ok: true, active: true, takeoverExited: false, interrupted: false });
    expect(latchResetCalls).toBe(1);
    expect(cursorEntered).toBe(1);

    // Agent-sent esc suppresses user-exit detection briefly.
    const agentEsc = await controller.handleCommand({ op: "keyboard", action: "key", keys: ["esc"] });
    expect(agentEsc.ok).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(takeoverExitHookCalls).toBe(0);

    // Wait past suppression window, then start an in-flight wait and trigger physical Esc mid-action.
    await new Promise((resolve) => setTimeout(resolve, 240));
    const inFlightWait = controller.handleCommand({ op: "wait", ms: 2000 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    escDown = true;
    const waitResult = await inFlightWait;
    expect(waitResult.ok).toBe(false);
    expect(waitResult.takeoverExited).toBe(true);
    expect(waitResult.interrupted).toBe(false);
    expect(takeoverExitHookCalls).toBe(1);
    expect(cursorExited).toBeGreaterThanOrEqual(1);
    expect(modifiersReleased).toBeGreaterThanOrEqual(1);

    // Agent can immediately choose to re-enter Computer Use on the next step.
    escDown = false;
    const resumed = await controller.handleCommand({ op: "session_enter" });
    expect(resumed).toEqual({ ok: true, active: true, takeoverExited: false, interrupted: false });
  } finally {
    controller.stop();
  }
});

test("computerHost forwards suppressEsc and abortWorker hooks cleanly", async () => {
  const suppressCalls: number[] = [];
  let abortCalls = 0;
  let releaseCalls = 0;
  let exitCursorCalls = 0;
  let interruptCount = 0;
  const controller = (createComputerHostController as (opts: Record<string, unknown>) => {
    handleCommand(command: Record<string, unknown>): Promise<Record<string, unknown>>;
    interrupt(source?: string): Record<string, unknown>;
    stop(): void;
  })({
    disableOverlay: true,
    platform: "win32",
    executeNative: async () => ({ ok: true }),
    suppressEsc: async (ms: number) => { suppressCalls.push(ms); },
    abortWorker: async () => { abortCalls += 1; },
    releaseAllModifiers: async () => { releaseCalls += 1; },
    exitTakeoverCursor: async () => { exitCursorCalls += 1; },
    onInterrupt: () => { interruptCount += 1; },
  });

  try {
    await controller.handleCommand({ op: "session_enter" });
    await controller.handleCommand({ op: "keyboard", action: "key", keys: ["esc"] });
    expect(suppressCalls).toEqual([260]);

    controller.interrupt("stop-button");
    expect(abortCalls).toBe(1);
    expect(releaseCalls).toBe(1);
    expect(exitCursorCalls).toBe(1);
    expect(interruptCount).toBe(1);

    // Repeating session_exit after already exited should be an idempotent no-op.
    const redundantExit = await controller.handleCommand({ op: "session_exit" });
    expect(redundantExit).toEqual({ ok: true, active: false, takeoverExited: false, interrupted: false });
    expect(abortCalls).toBe(1);
    expect(releaseCalls).toBe(1);
    expect(exitCursorCalls).toBe(1);
  } finally {
    controller.stop();
  }
});

test.if(process.platform === "win32")(
  "createWindowsDriver forceWorker spawns persistent Bun win32Worker and handles IPC + modifier cleanup",
  async () => {
    const { createWindowsDriver } = require("./drivers/windowsDriver.cjs") as {
      createWindowsDriver: (opts?: Record<string, unknown>) => {
        execute(cmd: Record<string, unknown>): Promise<Record<string, unknown>>;
        suppressEsc(ms?: number): Promise<void>;
        releaseAllModifiers(): Promise<void>;
        abortWorker(): Promise<void>;
        dispose(): void;
      };
    };
    const { createWin32Core } = require("./drivers/win32Core.cjs") as {
      createWin32Core: () => {
        execute(cmd: Record<string, unknown>): Promise<Record<string, unknown>>;
        releaseAllModifiers(): void;
        dispose(): void;
      };
    };

    const driver = createWindowsDriver({ forceWorker: true });
    const verifier = createWin32Core();
    try {
      const listed = await driver.execute({ op: "windows", action: "list" });
      expect(listed.ok).toBe(true);
      expect(Array.isArray(listed.windows)).toBe(true);

      await driver.suppressEsc(260);
      const down = await driver.execute({ op: "keyboard", action: "key_down", keys: ["ctrl"] });
      expect(down.ok).toBe(true);

      await driver.releaseAllModifiers();
      const postCleanupList = await driver.execute({ op: "windows", action: "list" });
      expect(postCleanupList.ok).toBe(true);

      await driver.abortWorker();
    } finally {
      try { await driver.releaseAllModifiers(); } catch {}
      verifier.releaseAllModifiers();
      verifier.dispose();
      driver.dispose();
    }
  },
);

test("computerHost filters overlay window handles and forwards UIPI/cursor feedback on failure", async () => {
  let nextHandle = 90001;
  const nativeCalls: Array<Record<string, unknown>> = [];
  class FakeBrowserWindow {
    private destroyed = false;
    private readonly nativeHandle: Buffer;
    public readonly webContents = {
      on: () => {},
      executeJavaScript: async () => undefined,
    };
    constructor() {
      const buf = Buffer.alloc(8);
      buf.writeBigUInt64LE(BigInt(nextHandle++), 0);
      this.nativeHandle = buf;
    }
    getNativeWindowHandle() {
      return this.nativeHandle;
    }
    isDestroyed() {
      return this.destroyed;
    }
    setIgnoreMouseEvents() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    once() {}
    loadURL() {
      return Promise.resolve();
    }
    showInactive() {}
    hide() {}
    setBounds() {}
    close() {
      this.destroyed = true;
    }
  }

  const controller = createComputerHostController({
    platform: "win32",
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getPrimaryDisplay: () => ({
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
        size: { width: 1920, height: 1080 },
        scaleFactor: 1,
      }),
    },
    executeNative: async (payload: Record<string, unknown>) => {
      nativeCalls.push(payload);
      if (payload.op === "windows") {
        return {
          ok: true,
          foregroundWindow: { handle: "555", title: "Target App", className: "Chrome_WidgetWin_1" },
          windows: [
            { zOrder: 0, handle: "90001", title: "VibeHarness", x: 0, y: 0, width: 1920, height: 12 },
            { zOrder: 1, handle: "90005", title: "VibeHarness", x: 800, y: 8, width: 320, height: 40 },
            { zOrder: 2, handle: "555", title: "Target App", x: 100, y: 100, width: 800, height: 600 },
          ],
        };
      }
      if (payload.op === "mouse") {
        return {
          ok: false,
          error: "Win32 UIPI blocked input to target window",
          feedback: {
            uipiBlocked: true,
            callerIntegrity: "Low (0x1000)",
            cursorPos: { x: 107, y: 1540 },
          },
        };
      }
      return {
        ok: false,
        error: "Win32 UIPI blocked keyboard input",
        feedback: { uipiBlocked: true, callerIntegrity: "Low (0x1000)" },
      };
    },
  });

  try {
    await controller.handleCommand({ op: "session_enter" });
    const listed = await controller.handleCommand({ op: "windows", action: "list" });
    expect(listed.ok).toBe(true);
    expect(listed.windows).toEqual([
      { zOrder: 0, handle: "555", title: "Target App", x: 100, y: 100, width: 800, height: 600 },
    ]);
    const winCall = nativeCalls.find((c) => c.op === "windows");
    expect(Array.isArray(winCall?.excludeHandles)).toBe(true);
    expect((winCall?.excludeHandles as string[]).length).toBe(6);

    const clickErr = await controller.handleCommand({ op: "mouse", action: "left_click", x: 300, y: 300 });
    expect(clickErr.ok).toBe(false);
    expect(clickErr.error).toContain("UIPI");
    expect(clickErr.feedback).toMatchObject({ uipiBlocked: true, callerIntegrity: "Low (0x1000)" });

    const keyErr = await controller.handleCommand({ op: "keyboard", action: "type", text: "abc" });
    expect(keyErr.ok).toBe(false);
    expect(keyErr.error).toContain("UIPI");
    expect(keyErr.feedback).toMatchObject({ uipiBlocked: true });
  } finally {
    controller.stop();
  }
});

test("computerHost renders virtual Agent cursor overlay, animates to target, pulses on actions, and hides on exit", async () => {
  const createdWindows: Array<{
    boundsHistory: Array<{ x: number; y: number; width: number; height: number }>;
    scripts: string[];
    visible: boolean;
    ignoreMouse: boolean[];
  }> = [];

  class MockBrowserWindow {
    public readonly boundsHistory: Array<{ x: number; y: number; width: number; height: number }> = [];
    public readonly scripts: string[] = [];
    public visible = false;
    public readonly ignoreMouse: boolean[] = [];
    private destroyed = false;
    public readonly webContents = {
      on: () => {},
      executeJavaScript: async (script: string) => {
        this.scripts.push(script);
      },
    };
    constructor(opts: { x: number; y: number; width: number; height: number }) {
      this.boundsHistory.push({ x: opts.x, y: opts.y, width: opts.width, height: opts.height });
      createdWindows.push(this);
    }
    isDestroyed() {
      return this.destroyed;
    }
    setIgnoreMouseEvents(ignore: boolean) {
      this.ignoreMouse.push(ignore);
    }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    once() {}
    loadURL() {
      return Promise.resolve();
    }
    showInactive() {
      this.visible = true;
    }
    hide() {
      this.visible = false;
    }
    setBounds(b: { x: number; y: number; width: number; height: number }) {
      this.boundsHistory.push(b);
    }
    close() {
      this.destroyed = true;
      this.visible = false;
    }
  }

  const controller = createComputerHostController({
    platform: "win32",
    cursorAnimationMs: 0,
    BrowserWindow: MockBrowserWindow,
    screen: {
      getPrimaryDisplay: () => ({
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
        size: { width: 1920, height: 1080 },
        scaleFactor: 1,
      }),
    },
    executeNative: async () => ({ ok: true }),
  });

  try {
    await controller.handleCommand({ op: "session_enter" });
    // Border windows (4) + virtual Agent cursor window (1) + status pill (1) = 6 windows.
    expect(createdWindows.length).toBe(6);
    const cursorWin = createdWindows.find((w) => w.boundsHistory[0]?.width === 96 && w.boundsHistory[0]?.height === 96)!;
    expect(cursorWin).toBeDefined();
    expect(cursorWin.ignoreMouse.every((v) => v === true)).toBe(true);

    const clickRes = await controller.handleCommand({ op: "mouse", action: "left_click", x: 400, y: 300 });
    expect(clickRes.ok).toBe(true);
    expect(cursorWin.boundsHistory.at(-1)).toEqual({ x: 400 - 28, y: 300 - 28, width: 96, height: 96 });
    expect(cursorWin.scripts.some((s) => s.includes('"left_click"'))).toBe(true);

    const dragRes = await controller.handleCommand({ op: "mouse", action: "drag", x: 400, y: 300, toX: 620, toY: 450 });
    expect(dragRes.ok).toBe(true);
    expect(cursorWin.boundsHistory.at(-1)).toEqual({ x: 620 - 28, y: 450 - 28, width: 96, height: 96 });
    expect(cursorWin.scripts.some((s) => s.includes('"drag_start"'))).toBe(true);
    expect(cursorWin.scripts.some((s) => s.includes('"release"'))).toBe(true);

    await controller.handleCommand({ op: "session_exit" });
    expect(cursorWin.visible).toBe(false);
  } finally {
    controller.stop();
  }
});
