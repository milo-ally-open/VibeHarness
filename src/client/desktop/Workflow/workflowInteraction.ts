export type WorkflowPoint = { x: number; y: number };

export const WORKFLOW_DRAG_THRESHOLD = 3;

export function nextNodeSelection(
  selected: readonly string[],
  nodeId: string,
  multi: boolean,
): string[] {
  if (!multi) return [nodeId];
  return selected.includes(nodeId)
    ? selected.filter((item) => item !== nodeId)
    : [...selected, nodeId];
}

export function canBeginCanvasPan(
  target: { closest?(selector: string): unknown } | null | undefined,
): boolean {
  return !target?.closest?.(".mc-workflow-node, .mc-workflow-edge");
}

export function hasExceededDragThreshold(
  start: WorkflowPoint,
  currentClient: WorkflowPoint,
): boolean {
  return Math.abs(currentClient.x - start.x) + Math.abs(currentClient.y - start.y) >= WORKFLOW_DRAG_THRESHOLD;
}

export function resolveDraggedNodePosition(
  origin: WorkflowPoint,
  start: WorkflowPoint,
  currentClient: WorkflowPoint,
  zoom: number,
): WorkflowPoint {
  return {
    x: Math.round(origin.x + (currentClient.x - start.x) / zoom),
    y: Math.round(origin.y + (currentClient.y - start.y) / zoom),
  };
}
