export type PanelResizeSide = "list" | "inspector";

export function clampPanelWidth(width: number, minimum: number, maximum: number): number {
  const safeMaximum = Math.max(minimum, maximum);
  return Math.round(Math.min(safeMaximum, Math.max(minimum, width)));
}

export function resizedPanelWidth(input: {
  readonly side: PanelResizeSide;
  readonly startWidth: number;
  readonly deltaX: number;
  readonly minimum: number;
  readonly maximum: number;
}): number {
  const direction = input.side === "list" ? 1 : -1;
  return clampPanelWidth(
    input.startWidth + direction * input.deltaX,
    input.minimum,
    input.maximum,
  );
}
