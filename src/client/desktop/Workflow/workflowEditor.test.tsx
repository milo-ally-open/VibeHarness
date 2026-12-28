import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkflowEditor } from "./workflowEditor.js";

test("renders workflow editor canvas container without stale grabbing state on initial render", () => {
  const markup = renderToStaticMarkup(<WorkflowEditor profile="standard" />);

  expect(markup).toContain("mc-workflow-canvas");
  expect(markup).not.toContain('data-interaction="pan"');
  expect(markup).not.toContain('data-interaction="drag"');
});

test("workflow editor wires pointerdown selection on both nodes and widened edge hit paths", () => {
  const source = readFileSync(join(import.meta.dir, "workflowEditor.tsx"), "utf8");

  expect(source).toContain("suppressNodeClickRef.current = true;");
  expect(source).toContain("toggleSelected(node.id, event.shiftKey);");
  expect(source).toContain('className="mc-workflow-edge__hit"');
  expect(source).toContain("canBeginCanvasPan");
});

test("workflow editor and canvas fill the available vertical space", () => {
  const css = readFileSync(join(import.meta.dir, "..", "styles.css"), "utf8");
  expect(css).toContain(".mc-workflow-editor { display: flex; height: 100%; min-width: 0; min-height: 0; flex: 1;");
  expect(css).toContain(".mc-workflow-editor__body {");
  expect(css).toContain("flex: 1 1 auto;");
  expect(css).toContain(".mc-workflow-canvas { position: relative; width: 100%; height: 100%;");
  expect(css).toContain(".mc-architecture-view { display: flex; width: 100%; height: 100%; min-height: 0;");
});
