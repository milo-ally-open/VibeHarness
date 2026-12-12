import { createToolCatalog } from "@vibeharness/sdk";

export * from "./CalculateTool/calculateTool.js";
export * from "./EditTool/editTool.js";
export * from "./EnhanceTool/enhanceTool.js";
export * from "./ExecTool/execTool.js";
export * from "./GitTool/gitTool.js";
export * from "./ReadTool/readTool.js";
export * from "./SpecTool/specTool.js";
export * from "./TaskTool/taskTool.js";
export * from "./WriteTool/writeTool.js";

export const toolCatalog = createToolCatalog({
  name: "@vibeharness/agent.tool-catalog",
  version: "0.1.0",
});
