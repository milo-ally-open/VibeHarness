import { expect, test } from "bun:test";
import { ToolCatalogToken } from "@vibeharness/sdk";
import { createAgentHarness } from "../../harness.js";

test("spec exposes programmable task-tool state on the meta surface only", async () => {
  const harness = await createAgentHarness({ watch: false });
  try {
    const catalog = harness.runtime.get(ToolCatalogToken);
    const taskTools = catalog.list("task").map((tool) => tool.definition.name);
    const metaTools = catalog.list("meta").map((tool) => tool.definition.name);
    const context = { runId: "spec-test", sessionId: "spec-test" };

    expect(taskTools).toContain("calculate");
    expect(taskTools).not.toContain("spec");
    expect(taskTools).not.toContain("enhance");
    expect(metaTools).toContain("spec");
    expect(metaTools).toContain("enhance");
    expect(metaTools).toContain("update_plan");

    await catalog.execute("calculate", { expression: "2 + 2" }, context, "task");
    const result = await catalog.execute(
      "spec",
      { tool: "calculate" },
      context,
      "meta",
    );
    const report = JSON.parse(result.content) as {
      program: { toolId: string; capabilities: string[]; constraints: string[] };
      state: { maxExpressionLength: number };
      observations: { toolId: string; succeeded: boolean }[];
    };

    expect(report.program.toolId).toBe("calculate");
    expect(report.program.capabilities).toContain("set_max_expression_length");
    expect(report.program.constraints.join(" ")).toContain("Structured numeric setting");
    expect(report.program.constraints.join(" ")).not.toContain("calculateTool.ts");
    expect(report.state.maxExpressionLength).toBeGreaterThan(0);
    expect(report.observations.some((entry) =>
      entry.toolId === "calculate" && entry.succeeded,
    )).toBe(true);

    const registry = await catalog.execute("spec", {}, context, "meta");
    const overview = JSON.parse(registry.content) as {
      tools: {
        id: string;
        name: string;
        surface: "task" | "meta";
        programmable: boolean;
        program: { toolId: string; capabilities: string[] };
        state: unknown;
      }[];
    };
    expect(overview.tools.map((tool) => tool.name).sort()).toEqual(
      [...taskTools, ...metaTools].sort(),
    );
    expect(overview.tools.find((tool) => tool.name === "calculate")).toMatchObject({
      programmable: true,
      program: { toolId: "calculate", capabilities: ["set_max_expression_length"] },
    });
    const programmableTools = new Set(
      overview.tools.filter((tool) => tool.programmable).map((tool) => tool.name),
    );
    expect(programmableTools).toEqual(new Set([
      "calculate",
      "git",
      "glob",
      "grep",
      "diagnostics",
      "list_dir",
      "read",
      "read_many",
      "read_video",
      "web_fetch",
      "web_search",
      "write",
      "edit",
      "multi_edit",
      "patch",
      "delete_file",
      "move_file",
      "memory_read",
      "memory_write",
      "memory_delete",
      "distill_skill",
      "exec",
      "background_jobs",
      "python_repl",
      "nodejs_repl",
      "task",
      "ask_user",
    ]));
    expect(programmableTools).toEqual(new Set(taskTools));
    expect(overview.tools.filter((tool) => !tool.programmable)).toHaveLength(metaTools.length);
    expect(overview.tools.filter((tool) => tool.surface === "meta" && tool.programmable)).toHaveLength(0);
    expect(metaTools).toEqual(expect.arrayContaining(["spec", "enhance"]));
    for (const metaTool of metaTools) {
      const registered = catalog.list("meta").find((tool) =>
        tool.definition.name === metaTool,
      );
      expect(registered?.program.describe().capabilities).toEqual([]);
      expect(registered?.program.inspect()).toEqual({ programmable: false });
    }

    for (const taskTool of taskTools) {
      const inspected = await catalog.execute(
        "spec",
        { tool: taskTool },
        context,
        "meta",
      );
      const report = JSON.parse(inspected.content) as {
        tool: { name: string; inputSchema: unknown };
        program: { toolId: string; capabilities: string[] };
        programmable: boolean;
        state: unknown;
      };
      expect(report.tool.name).toBe(taskTool);
      expect(report.tool.inputSchema).toBeDefined();
      expect(report.program.toolId).toBe(taskTool);
      expect(report.programmable).toBe(report.program.capabilities.length > 0);
      expect(report.state).toBeDefined();
    }

    for (const metaTool of metaTools) {
      const inspected = await catalog.execute(
        "spec",
        { tool: metaTool },
        context,
        "meta",
      );
      const report = JSON.parse(inspected.content) as {
        tool: { name: string; inputSchema: unknown };
        surface: string;
        programmable: boolean;
        state: unknown;
      };
      expect(report.tool.name).toBe(metaTool);
      expect(report.tool.inputSchema).toBeDefined();
      expect(report.surface).toBe("meta");
      expect(report.programmable).toBe(false);
      expect(report.state).toBeDefined();
    }

    const providerWrapper = await catalog.execute(
      "spec",
      { tool: "multi_tool_use.parallel" },
      context,
      "meta",
    );
    expect(providerWrapper.isError).toBeUndefined();
    expect(JSON.parse(providerWrapper.content)).toMatchObject({
      available: false,
      requestedTool: "multi_tool_use.parallel",
      message: expect.stringContaining("Provider-managed wrappers"),
    });

    const unsupported = await catalog.execute(
      "enhance",
      { tool: "spec", change: { operation: "unknown" } },
      context,
      "meta",
    );
    expect(unsupported.isError).toBe(true);
    expect(unsupported.content).toContain("does not expose an evolution interface");
  } finally {
    await harness.dispose();
  }
});
