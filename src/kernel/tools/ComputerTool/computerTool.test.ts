import { expect, test } from "bun:test";
import {
  createRuntime,
  createToolCatalog,
  ToolCatalogToken,
} from "@vibeharness/sdk";
import { browserTool } from "../BrowserTool/browserTool.js";
import { configureDesktopBrowserHost } from "../../platform/module.js";
import { computerTool, executeComputerOperation } from "./computerTool.js";
import type { ComputerHostClient, ComputerHostCommand } from "./computerHost.js";

test("computerTool retains host token even after browserTool consumes env token", async () => {
  const { createServer } = await import("node:http");
  let seenToken: string | undefined;
  const server = createServer((req, res) => {
    seenToken = req.headers["x-vibeharness-browser-token"] as string | undefined;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, windows: [] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address() as { port: number };
  const previousHost = process.env.VIBEHARNESS_BROWSER_HOST;
  const previousToken = process.env.VIBEHARNESS_BROWSER_HOST_TOKEN;
  process.env.VIBEHARNESS_BROWSER_HOST = `http://127.0.0.1:${address.port}`;
  process.env.VIBEHARNESS_BROWSER_HOST_TOKEN = "shared-secret-token";

  const runtime = await createRuntime({
    plugins: [
      { plugin: createToolCatalog({ name: "computer-token-test.catalog", version: "1" }) },
      { plugin: browserTool },
      { plugin: computerTool },
    ],
  });
  try {
    expect(process.env.VIBEHARNESS_BROWSER_HOST_TOKEN).toBeUndefined();
    const catalog = runtime.get(ToolCatalogToken);
    const result = await catalog.execute("computer_windows", { action: "list" }, {
      runId: "r1",
      sessionId: "s1",
    });
    expect(result.isError).toBeUndefined();
    expect(seenToken).toBe("shared-secret-token");
  } finally {
    await runtime.dispose();
    server.close();
    configureDesktopBrowserHost(undefined);
    if (previousHost === undefined) delete process.env.VIBEHARNESS_BROWSER_HOST;
    else process.env.VIBEHARNESS_BROWSER_HOST = previousHost;
    if (previousToken === undefined) delete process.env.VIBEHARNESS_BROWSER_HOST_TOKEN;
    else process.env.VIBEHARNESS_BROWSER_HOST_TOKEN = previousToken;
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
