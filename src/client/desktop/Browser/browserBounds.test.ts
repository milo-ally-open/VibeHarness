import { createRequire } from "node:module";
import { expect, test } from "bun:test";

const require = createRequire(import.meta.url);
const {
  clampBrowserPageZoom,
  computeEmbeddedBrowserViewBounds,
} = require("./browserBounds.cjs") as {
  clampBrowserPageZoom(raw: unknown): number;
  computeEmbeddedBrowserViewBounds(
    bounds: { x: number; y: number; width: number; height: number } | null | undefined,
    zoomFactor?: number,
    contentSize?: [number, number] | null,
  ): { x: number; y: number; width: number; height: number } | null;
};

test("converts CSS viewport bounds by host zoomFactor and clamps within content size", () => {
  // Reproduces zoomed-out host window (zoomFactor 0.8): CSS rect values are 1.25x DIPs.
  expect(
    computeEmbeddedBrowserViewBounds(
      { x: 1000, y: 120, width: 600, height: 800 },
      0.8,
      [1300, 800],
    ),
  ).toEqual({
    x: 800,
    y: 96,
    width: 480,
    height: 640,
  });

  // Overflowing right/bottom edge must be clipped tightly inside mainWindow content area.
  expect(
    computeEmbeddedBrowserViewBounds(
      { x: 900, y: 100, width: 500, height: 900 },
      1,
      [1200, 800],
    ),
  ).toEqual({
    x: 900,
    y: 100,
    width: 300,
    height: 700,
  });

  expect(computeEmbeddedBrowserViewBounds({ x: 0, y: 0, width: 5, height: 100 }, 1, [1200, 800])).toBeNull();
});

test("clamps embedded browser page zoom between 0.5 and 1.5", () => {
  expect(clampBrowserPageZoom(undefined)).toBe(1);
  expect(clampBrowserPageZoom(0.1)).toBe(0.5);
  expect(clampBrowserPageZoom(0.85)).toBe(0.85);
  expect(clampBrowserPageZoom(3)).toBe(1.5);
});
