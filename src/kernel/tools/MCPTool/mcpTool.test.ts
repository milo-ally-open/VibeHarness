import { expect, test } from "bun:test";
import { createMcpTool, mcpToolName, sanitizeMcpSchema } from "./mcpTool.js";

test("MCPTool adapts remote JSON Schema, result content, and a bounded ToolProgram", async () => {
  const calls: Array<{ server: string; tool: string; args: Record<string, unknown>; timeout: number }> = [];
  const tool = createMcpTool({
    serverName: "calendar",
    tool: {
      name: "create_event",
      description: "Create an event.",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", minLength: 1, description: "Event title" },
        },
        required: ["title"],
      },
      annotations: { readOnlyHint: false },
    },
    timeoutMs: 20_000,
    call: async (server, name, args, options) => {
      calls.push({ server, tool: name, args, timeout: options.timeout });
      return { content: [{ type: "text", text: "Created" }] };
    },
  });

  expect(tool.definition.name).toBe(mcpToolName("calendar", "create_event"));
  expect(tool.definition.inputJsonSchema).toEqual({
    type: "object",
    properties: { title: { type: "string", minLength: 1, description: "Event title" } },
    required: ["title"],
  });
  expect(sanitizeMcpSchema({ $schema: "ignored", type: "object" })).toEqual({ type: "object" });
  expect(tool.definition.readOnly).toBeUndefined();
  expect(tool.program.describe().capabilities).toEqual(["set_timeout_ms"]);
  const candidate = await tool.program.propose({ timeoutMs: 75_000 });
  expect((await tool.program.validate(candidate)).valid).toBe(true);
  await tool.commitCandidate?.(candidate);

  const result = await tool.execute(
    { title: "Planning" },
    { runId: "run", sessionId: "session" },
  );
  expect(result.content).toBe("Created");
  expect(calls).toEqual([{
    server: "calendar",
    tool: "create_event",
    args: { title: "Planning" },
    timeout: 75_000,
  }]);

  const structuredTool = createMcpTool({
    serverName: "shop",
    tool: { name: "queryShopList" },
    timeoutMs: 10_000,
    call: async () => ({
      content: [],
      structuredContent: { shops: [{ name: "Zhuhai Store" }] },
    }),
  });
  const structuredResult = await structuredTool.execute({}, { runId: "run", sessionId: "session" });
  expect(structuredResult.content).toContain("Zhuhai Store");
});
