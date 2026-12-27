import { expect, test } from "bun:test";
import { ToolCatalogToken } from "@vibeharness/sdk";
import { WORKFLOW_ADMISSION_TOOLS } from "../architecture/Workflow/workflowRuntime.js";
import { createAgentHarness } from "../harness.js";

test("assembled tool surfaces stay synchronized with workflow admission", async () => {
  const harness = await createAgentHarness({ watch: false });
  try {
    const catalog = harness.runtime.get(ToolCatalogToken);
    const taskTools = catalog.list("task");
    const taskNames = new Set(taskTools.map((tool) => tool.definition.name));
    const metaNames = new Set(
      catalog.list("meta").map((tool) => tool.definition.name),
    );

    for (const name of WORKFLOW_ADMISSION_TOOLS) {
      expect(taskNames.has(name), `Workflow admission references missing task tool '${name}'.`)
        .toBe(true);
    }

    for (const name of [
      "background_jobs",
      "python_repl",
      "nodejs_repl",
      "write",
      "edit",
      "multi_edit",
      "patch",
      "delete_file",
      "move_file",
    ]) {
      expect(WORKFLOW_ADMISSION_TOOLS.has(name), `Workflow admission omits '${name}'.`)
        .toBe(true);
    }

    expect(taskNames.has("spec")).toBe(false);
    expect(taskNames.has("enhance")).toBe(false);
    expect(metaNames.has("spec")).toBe(true);
    expect(metaNames.has("enhance")).toBe(true);
    expect(metaNames.has("update_plan")).toBe(true);

    const programmableNames = new Set(
      taskTools
        .filter((tool) => tool.program.describe().capabilities.length > 0)
        .map((tool) => tool.definition.name),
    );
    expect(programmableNames).toEqual(taskNames);
  } finally {
    await harness.dispose();
  }
}, 30_000);
