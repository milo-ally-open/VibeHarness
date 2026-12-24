import { createRequire } from "node:module";
import { expect, test } from "bun:test";

const require = createRequire(import.meta.url);
const { buildAgentCursorScript, AGENT_CURSOR_ATTR } = require("./agentCursor.cjs") as {
  buildAgentCursorScript(options?: Record<string, unknown>): string;
  AGENT_CURSOR_ATTR: string;
};

test("buildAgentCursorScript embeds non-interactive shadow-dom cursor and action coordinates", () => {
  const clickScript = buildAgentCursorScript({
    action: "click",
    x: 320.4,
    y: 180.7,
    label: "Clicking",
  });

  expect(clickScript).toContain(AGENT_CURSOR_ATTR);
  expect(clickScript).toContain("pointer-events:none");
  expect(clickScript).toContain("attachShadow");
  expect(clickScript).toContain('"action":"click"');
  expect(clickScript).toContain('"x":320');
  expect(clickScript).toContain('"y":181');
  expect(clickScript).toContain('"label":"Clicking"');
  expect(clickScript).toContain("vh-ripple");
});

test("buildAgentCursorScript supports hide action for clean screenshots", () => {
  const hideScript = buildAgentCursorScript({ action: "hide" });

  expect(hideScript).toContain('"action":"hide"');
  expect(hideScript).toContain('cursor.style.opacity = "0"');
});
