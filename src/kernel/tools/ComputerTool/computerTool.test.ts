import { expect, test } from "bun:test";
import {
  createRuntime,
  createToolCatalog,
  ToolCatalogToken,
} from "@vibeharness/sdk";
import { computerTool, executeComputerOperation } from "./computerTool.js";
import type { ComputerHostClient, ComputerHostCommand } from "./computerHost.js";

test("computerTool registers desktop tools when VIBEHARNESS_BROWSER_HOST is set", async () => {
  const previousHost = process.env.VIBEHARNESS_BROWSER_HOST;
  process.env.VIBEHARNESS_BROWSER_HOST = "http://127.0.0.1:49999";
  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "computer-tool-test.catalog", version: "1" }) },
      { plugin: computerTool },
    ],
  });
  try {
    const catalog = runtime.get(ToolCatalogToken);
    const names = catalog.list().map((tool) => tool.definition.name);
    expect(names).toContain("computer_screenshot");
    expect(names).toContain("computer_mouse");
    expect(names).toContain("computer_keyboard");
    expect(names).toContain("computer_windows");
  } finally {
    await runtime.dispose();
    if (previousHost === undefined) delete process.env.VIBEHARNESS_BROWSER_HOST;
    else process.env.VIBEHARNESS_BROWSER_HOST = previousHost;
  }
});

test("executeComputerOperation handles screenshot, mouse, keyboard, and windows", async () => {
  const commands: ComputerHostCommand[] = [];
  const host: ComputerHostClient = {
    async execute(command) {
      commands.push(command);
      if (command.op === "screenshot") {
        return {
          ok: true,
          screenshotBase64: "AAAA",
          mimeType: "image/png",
          logicalWidth: 1920,
          logicalHeight: 1080,
          imageWidth: 1568,
          imageHeight: 882,
        };
      }
      if (command.op === "windows" && command.action === "list") {
        return {
          ok: true,
          windows: [{ title: "Notepad", x: 10, y: 20, width: 500, height: 400 }],
        };
      }
      return { ok: true, x: 50, y: 80, action: "left_click" };
    },
  };

  const shot = await executeComputerOperation("computer_screenshot", {}, host);
  expect(shot.isError).toBeUndefined();
  expect(shot.images).toEqual([{ data: "AAAA", mimeType: "image/png" }]);
  expect(shot.content).toContain("1920x1080");

  const click = await executeComputerOperation(
    "computer_mouse",
    { action: "left_click", x: 50, y: 80 },
    host,
  );
  expect(click.isError).toBeUndefined();
  expect(click.content).toContain("(50, 80)");

  const invalidKey = await executeComputerOperation(
    "computer_keyboard",
    { action: "hotkey" },
    host,
  );
  expect(invalidKey.isError).toBe(true);

  const wins = await executeComputerOperation("computer_windows", { action: "list" }, host);
  expect(wins.isError).toBeUndefined();
  expect(wins.content).toContain("Notepad");
  expect(commands).toHaveLength(3);
});
