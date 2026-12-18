import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  isPlanDocumentWriter,
  isPlanModeToolAllowed,
  planDocumentPaths,
  validatePlanDocumentPaths,
} from "./planDocumentMode.js";

test("plan mode can maintain an existing checklist without creating one", () => {
  const checklist = { id: "meta:update_plan", definition: { name: "update_plan", readOnly: false } };
  const read = { id: "read", definition: { name: "read", readOnly: true } };
  const mcpRead = { id: "mcp:read", definition: { name: "mcp_read", readOnly: true } };
  const planWrite = { id: "write", definition: { name: "write", readOnly: false } };
  const command = { id: "exec", definition: { name: "exec", readOnly: false } };

  expect(isPlanModeToolAllowed(checklist, false)).toBe(false);
  expect(isPlanModeToolAllowed(checklist, true)).toBe(true);
  expect(isPlanModeToolAllowed(read, false)).toBe(true);
  expect(isPlanModeToolAllowed(mcpRead, true)).toBe(false);
  expect(isPlanModeToolAllowed(planWrite, false)).toBe(true);
  expect(isPlanModeToolAllowed(command, true)).toBe(false);
});

test("recognizes the supported plan document writers and validates their paths", () => {
  expect(isPlanDocumentWriter("write")).toBe(true);
  expect(isPlanDocumentWriter("edit")).toBe(true);
  expect(isPlanDocumentWriter("multi_edit")).toBe(true);
  expect(isPlanDocumentWriter("exec")).toBe(false);

  expect(planDocumentPaths("write", { path: "plans/implementation.md" }))
    .toEqual(["plans/implementation.md"]);
  expect(planDocumentPaths("multi_edit", {
    path: "plans/implementation.md",
    edits: [{ oldText: "a", newText: "b" }],
  })).toEqual(["plans/implementation.md"]);
  expect(planDocumentPaths("write", { path: "src/app.ts" })).toBeNull();
  expect(planDocumentPaths("write", { path: "plans/../src/app.ts" })).toBeNull();
  expect(planDocumentPaths("multi_edit", {
    path: "plans/implementation.md",
    edits: [{ path: "src/app.ts", oldText: "a", newText: "b" }],
  })).toBeNull();
});

test("plan document path validation supports new files and rejects symlink escapes", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "vibeharness-plan-mode-"));
  const outside = await mkdtemp(join(tmpdir(), "vibeharness-plan-outside-"));
  try {
    await mkdir(join(workspace, "plans"));
    expect(await validatePlanDocumentPaths(workspace, ["plans/plan.md"])).toBe(true);
    expect(await validatePlanDocumentPaths(workspace, ["notes.md"])).toBe(false);
    await symlink(outside, join(workspace, "plans", "external"), "junction");
    expect(await validatePlanDocumentPaths(workspace, ["plans/external/plan.md"])).toBe(false);
  } finally {
    await rm(workspace, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
