import { expect, test } from "bun:test";
import { isPlanModeToolAllowed } from "./planDocumentMode.js";

test("plan mode allows local read-only research and blocks mutations and MCP tools", () => {
  const read = { id: "read", definition: { name: "read", readOnly: true } };
  const mcpRead = { id: "mcp:read", definition: { name: "mcp_read", readOnly: true } };
  const write = { id: "write", definition: { name: "write", readOnly: false } };
  const updateChecklist = { id: "meta:update_plan", definition: { name: "update_plan", readOnly: false } };
  const command = { id: "exec", definition: { name: "exec", readOnly: false } };

  expect(isPlanModeToolAllowed(read)).toBe(true);
  expect(isPlanModeToolAllowed(mcpRead)).toBe(false);
  expect(isPlanModeToolAllowed(write)).toBe(false);
  expect(isPlanModeToolAllowed(updateChecklist)).toBe(false);
  expect(isPlanModeToolAllowed(command)).toBe(false);
});
