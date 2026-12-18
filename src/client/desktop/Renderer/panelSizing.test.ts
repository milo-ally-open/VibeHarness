import { expect, test } from "bun:test";
import { clampPanelWidth, resizedPanelWidth } from "./panelSizing.js";

test("panel widths stay within responsive bounds", () => {
  expect(clampPanelWidth(220, 260, 600)).toBe(260);
  expect(clampPanelWidth(640, 260, 600)).toBe(600);
  expect(clampPanelWidth(421.4, 260, 600)).toBe(421);
});

test("dragging the left and right separators changes their own widths", () => {
  expect(resizedPanelWidth({
    side: "list", startWidth: 400, deltaX: 50, minimum: 260, maximum: 700,
  })).toBe(450);
  expect(resizedPanelWidth({
    side: "inspector", startWidth: 380, deltaX: 50, minimum: 260, maximum: 700,
  })).toBe(330);
  expect(resizedPanelWidth({
    side: "list", startWidth: 400, deltaX: -500, minimum: 260, maximum: 700,
  })).toBe(260);
});
