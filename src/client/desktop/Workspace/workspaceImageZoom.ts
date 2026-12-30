export const WORKSPACE_IMAGE_MIN_SCALE = 0.01;
export const WORKSPACE_IMAGE_MAX_SCALE = 16;

export interface WorkspaceImageZoomAnchor {
  readonly x: number;
  readonly y: number;
  readonly u: number;
  readonly v: number;
}

export interface WorkspaceImageRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function clampWorkspaceImageScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.max(WORKSPACE_IMAGE_MIN_SCALE, Math.min(WORKSPACE_IMAGE_MAX_SCALE, scale));
}

export function workspaceImageWheelFactor(deltaY: number, deltaMode: number, viewportHeight: number): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 1;
  const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? Math.max(1, viewportHeight) : 1;
  const normalizedDelta = Math.max(-600, Math.min(600, deltaY * unit));
  return Math.exp(-normalizedDelta * 0.002);
}

export function attachWorkspaceImageWheelZoom(
  target: Pick<HTMLElement, "clientHeight" | "addEventListener" | "removeEventListener">,
  onZoom: (factor: number, x: number, y: number) => void,
): () => void {
  const listener: EventListener = (event) => {
    const wheel = event as WheelEvent;
    wheel.preventDefault();
    onZoom(workspaceImageWheelFactor(wheel.deltaY, wheel.deltaMode, target.clientHeight), wheel.clientX, wheel.clientY);
  };
  target.addEventListener("wheel", listener, { passive: false });
  return () => target.removeEventListener("wheel", listener);
}

/** Scroll adjustment that keeps the same image point under the pointer after a resize. */
export function workspaceImageAnchorScrollDelta(
  anchor: WorkspaceImageZoomAnchor,
  imageRect: WorkspaceImageRect,
): { readonly left: number; readonly top: number } {
  return {
    left: imageRect.left + anchor.u * imageRect.width - anchor.x,
    top: imageRect.top + anchor.v * imageRect.height - anchor.y,
  };
}
