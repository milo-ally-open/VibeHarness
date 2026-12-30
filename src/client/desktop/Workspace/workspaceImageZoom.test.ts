import { describe, expect, test } from "bun:test";
import {
  clampWorkspaceImageScale,
  workspaceImageAnchorScrollDelta,
  WORKSPACE_IMAGE_MAX_SCALE,
  WORKSPACE_IMAGE_MIN_SCALE,
  workspaceImageWheelFactor,
} from "./workspaceImageZoom.js";

describe("workspace image zoom", () => {
  test("clamps scale to finite supported bounds", () => {
    expect(clampWorkspaceImageScale(-1)).toBe(WORKSPACE_IMAGE_MIN_SCALE);
    expect(clampWorkspaceImageScale(Number.POSITIVE_INFINITY)).toBe(1);
    expect(clampWorkspaceImageScale(100)).toBe(WORKSPACE_IMAGE_MAX_SCALE);
    expect(clampWorkspaceImageScale(1.25)).toBe(1.25);
  });

  test("normalizes wheel units and maps upward motion to zoom in", () => {
    expect(workspaceImageWheelFactor(0, 0, 500)).toBe(1);
    expect(workspaceImageWheelFactor(-100, 0, 500)).toBeGreaterThan(1);
    expect(workspaceImageWheelFactor(100, 0, 500)).toBeLessThan(1);
    expect(workspaceImageWheelFactor(1, 1, 500)).toBeCloseTo(workspaceImageWheelFactor(16, 0, 500));
    expect(workspaceImageWheelFactor(-100_000, 0, 500)).toBeLessThanOrEqual(Math.exp(1.2));
  });

  test("keeps the pointer's image point in place after zoom changes the image bounds", () => {
    const anchor = { x: 320, y: 180, u: 0.4, v: 0.25 };
    const resizedImage = { left: 120, top: 60, width: 1_000, height: 600 };
    const scrollDelta = workspaceImageAnchorScrollDelta(anchor, resizedImage);

    expect(resizedImage.left + anchor.u * resizedImage.width - scrollDelta.left).toBeCloseTo(anchor.x);
    expect(resizedImage.top + anchor.v * resizedImage.height - scrollDelta.top).toBeCloseTo(anchor.y);
  });
});
