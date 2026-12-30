import { describe, expect, test } from "bun:test";
import {
  attachWorkspaceImageWheelZoom,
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

  test("prevents native scrolling and forwards pointer-anchored zoom through a non-passive listener", () => {
    let listener: EventListener | undefined;
    let listenerOptions: AddEventListenerOptions | boolean | undefined;
    let removed = false;
    const target = {
      clientHeight: 500,
      addEventListener: (_type: string, next: EventListener, options?: AddEventListenerOptions | boolean) => {
        listener = next;
        listenerOptions = options;
      },
      removeEventListener: (_type: string, next: EventListener) => {
        removed = listener === next;
      },
    } as Pick<HTMLElement, "clientHeight" | "addEventListener" | "removeEventListener">;
    const zoomCalls: Array<{ factor: number; x: number; y: number }> = [];
    const detach = attachWorkspaceImageWheelZoom(target, (factor, x, y) => zoomCalls.push({ factor, x, y }));
    let defaultPrevented = false;
    listener?.({
      deltaY: -100,
      deltaMode: 0,
      clientX: 120,
      clientY: 240,
      preventDefault: () => { defaultPrevented = true; },
    } as unknown as Event);

    expect(listenerOptions).toEqual({ passive: false });
    expect(defaultPrevented).toBe(true);
    expect(zoomCalls).toEqual([{ factor: workspaceImageWheelFactor(-100, 0, 500), x: 120, y: 240 }]);
    detach();
    expect(removed).toBe(true);
  });

  test("keeps the pointer's image point in place after zoom changes the image bounds", () => {
    const anchor = { x: 320, y: 180, u: 0.4, v: 0.25 };
    const resizedImage = { left: 120, top: 60, width: 1_000, height: 600 };
    const scrollDelta = workspaceImageAnchorScrollDelta(anchor, resizedImage);

    expect(resizedImage.left + anchor.u * resizedImage.width - scrollDelta.left).toBeCloseTo(anchor.x);
    expect(resizedImage.top + anchor.v * resizedImage.height - scrollDelta.top).toBeCloseTo(anchor.y);
  });
});
