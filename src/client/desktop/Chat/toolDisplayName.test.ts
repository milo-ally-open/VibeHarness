import { expect, test } from "bun:test";
import { toolDisplayName } from "./toolDisplayName.js";

test("hides MCP identity hashes in user-facing tool names", () => {
  expect(toolDisplayName("mcp__browser_use__screenshot_4ddde1bb4a")).toBe("Browser Use · Screenshot");
  expect(toolDisplayName("mcp__my-coffee__queryProductDetail_123456789a")).toBe("My Coffee · Query Product Detail");
  expect(toolDisplayName("custom_tool_123456789a")).toBe("custom_tool_123456789a");
  expect(toolDisplayName("read")).toBe("读取文件");
});
