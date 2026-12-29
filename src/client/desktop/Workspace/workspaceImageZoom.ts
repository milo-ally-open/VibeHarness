export const WORKSPACE_IMAGE_MIN_SCALE = 0.01;
export const WORKSPACE_IMAGE_MAX_SCALE = 16;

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
