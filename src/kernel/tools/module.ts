import { createToolCatalog } from "@vibeharness/sdk";

export * from "./CalculateTool/calculateTool.js";
export * from "./UpdatePlanTool/updatePlanTool.js";
export * from "./UpdateGoalTool/updateGoalTool.js";
export * from "./AskUserTool/askUserTool.js";
export * from "../platform/computerHost.js";
export * from "./DeleteFileTool/deleteFileTool.js";
export * from "./EditTool/editTool.js";
export * from "./EnhanceTool/enhanceTool.js";
export * from "./ExecTool/execTool.js";
export * from "./ReplTool/replTool.js";
export * from "./BackgroundTool/backgroundTool.js";
export * from "../runtimes/backgroundJobs.js";
export * from "../runtimes/toolRuntime.js";
export * from "./GitTool/gitTool.js";
export * from "./GlobTool/globTool.js";
export * from "./GrepTool/grepTool.js";
export * from "./ListDirectoryTool/listDirectoryTool.js";
export * from "./MemoryDeleteTool/memoryDeleteTool.js";
export * from "./MemoryReadTool/memoryReadTool.js";
export * from "./MemoryWriteTool/memoryWriteTool.js";
export * from "./DistillSkillTool/distillSkillTool.js";
export * from "./MultiEditTool/multiEditTool.js";
export * from "./MoveFileTool/moveFileTool.js";
export * from "./PatchTool/patchTool.js";
export { read } from "./ReadTool/readTool.js";
export * from "./ReadManyTool/readManyTool.js";
export * from "./SpecTool/specTool.js";
export * from "./TaskTool/taskTool.js";
export * from "./WriteTool/writeTool.js";
export * from "../platform/browserHost.js";
export * from "./WebFetchTool/webFetchTool.js";
export * from "./WebSearchTool/webSearchTool.js";
export * from "./VideoTool/videoTool.js";
export * from "./VideoTool/video.js";
export * from "./MCPTool/mcpTool.js";
export { diagnostics } from "./DiagnosticsTool/diagnosticsTool.js";

export const toolCatalog = createToolCatalog({
  name: "@vibeharness/agent.tool-catalog",
  version: "0.1.0",
});
