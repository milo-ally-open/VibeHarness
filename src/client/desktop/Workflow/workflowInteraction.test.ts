import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  canBeginCanvasPan,
  hasExceededDragThreshold,
  nextNodeSelection,
  resolveDraggedNodePosition,
  WORKFLOW_DRAG_THRESHOLD,
} from "./workflowInteraction.js";

test("single click selects a node while shift-click toggles multi-selection", () => {
  expect(nextNodeSelection([], "T0", false)).toEqual(["T0"]);
  expect(nextNodeSelection(["T0"], "G4", false)).toEqual(["G4"]);
  expect(nextNodeSelection(["T0"], "G4", true)).toEqual(["T0", "G4"]);
  expect(nextNodeSelection(["T0", "G4"], "T0", true)).toEqual(["G4"]);
});

test("canvas pan excludes both workflow nodes and workflow edges", () => {
  expect(canBeginCanvasPan({ closest: (selector) => selector.includes(".mc-workflow-node") ? {} : null }))
    .toBe(false);
  expect(canBeginCanvasPan({ closest: (selector) => selector.includes(".mc-workflow-edge") ? {} : null }))
    .toBe(false);
  expect(canBeginCanvasPan({ closest: () => null })).toBe(true);
  expect(canBeginCanvasPan(null)).toBe(true);
});

test("drag threshold distinguishes clicks from node/canvas drags and scales coordinates by zoom", () => {
  expect(hasExceededDragThreshold({ x: 100, y: 100 }, { x: 101, y: 101 })).toBe(false);
  expect(hasExceededDragThreshold({ x: 100, y: 100 }, { x: 100 + WORKFLOW_DRAG_THRESHOLD, y: 100 }))
    .toBe(true);

  expect(resolveDraggedNodePosition({ x: 40, y: 480 }, { x: 100, y: 200 }, { x: 150, y: 170 }, 0.5))
    .toEqual({ x: 140, y: 420 });
});

test("workflow editor CSS sets default cursor on idle canvas, pointer on nodes/edges, and grabbing only while interacting", () => {
  const css = readFileSync(join(import.meta.dir, "..", "styles.css"), "utf8");

  expect(css).toMatch(/\.mc-workflow-canvas\s*\{[^}]*cursor:\s*default;/);
  expect(css).not.toMatch(/\.mc-workflow-canvas\s*\{[^}]*cursor:\s*grab;/);
  expect(css).not.toContain(".mc-workflow-canvas:active");
  expect(css).toContain('.mc-workflow-canvas[data-interaction="pan"]');
  expect(css).toContain('.mc-workflow-canvas[data-interaction="drag"]');
  expect(css).toMatch(/\.mc-workflow-node\s*\{[^}]*cursor:\s*pointer;/);
  expect(css).toContain('.mc-workflow-node[data-dragging="true"] { cursor: grabbing; }');
  expect(css).toContain(".mc-workflow-edge path.mc-workflow-edge__hit");
  expect(css).toContain(".mc-workflow-editor__actions .btn-primary { border-color: var(--border); background: var(--surface); color: var(--fg); }");
  expect(css).toContain('.mc-workflow-editor__actions .btn-primary[data-dirty="true"] { border-color: var(--success-strong); background: var(--success-surface); color: var(--success-strong); }');
});
