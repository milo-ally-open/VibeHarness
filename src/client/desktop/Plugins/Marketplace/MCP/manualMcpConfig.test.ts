import { expect, test } from "bun:test";
import { parseManualMcpJson } from "./manualMcpConfig.js";

test("parses wrapped MCP JSON for local and remote servers", () => {
  const result = parseManualMcpJson(JSON.stringify({
    mcpServers: {
      docs: { command: "bunx", args: ["docs-mcp"] },
      search: { url: "https://example.test/mcp", headers: { Authorization: "Bearer x" } },
    },
  }), "fallback");

  expect(result).toEqual([
    { name: "docs", server: { command: "bunx", args: ["docs-mcp"], transport: "stdio" } },
    {
      name: "search",
      server: {
        url: "https://example.test/mcp",
        headers: { Authorization: "Bearer x" },
        transport: "http",
      },
    },
  ]);
});

test("accepts one bare server config using the supplied name", () => {
  expect(parseManualMcpJson('{"command":"bunx","args":["docs-mcp"]}', "docs"))
    .toEqual([{ name: "docs", server: { command: "bunx", args: ["docs-mcp"], transport: "stdio" } }]);
});

test("rejects invalid JSON, ids, empty maps, and ambiguous transports before saving", () => {
  expect(() => parseManualMcpJson("{", "docs")).toThrow("格式无效");
  expect(() => parseManualMcpJson('{"command":"bunx"}', "")).toThrow("名称无效");
  expect(() => parseManualMcpJson('{"mcpServers":{}}', "docs")).toThrow("至少需要配置一个");
  expect(() => parseManualMcpJson('{"mcpServers":{"bad id":{"command":"bunx"}}}', "docs"))
    .toThrow("名称无效");
  expect(() => parseManualMcpJson('{"command":"bunx","url":"https://example.test/mcp"}', "docs"))
    .toThrow("只能配置");
});
