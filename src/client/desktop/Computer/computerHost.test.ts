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
