import { expect, test } from "bun:test";
import { createSubagentToolPolicy } from "./toolPolicy.js";

test("read-only child roles receive and enforce a restricted tool surface", () => {
  const policy = createSubagentToolPolicy();
  policy.begin("review-session", "reviewer");

  const reviewTools = policy.allowedTools("review-session", [
    "read",
    "read_many",
    "list_dir",
    "glob",
    "grep",
    "web_fetch",
    "web_search",
    "write",
    "exec",
    "git",
    "calculate",
    "spec",
    "memory_read",
    "multi_edit",
    "patch",
    "delete_file",
    "move_file",
  ]);

  expect([...reviewTools ?? []].sort()).toEqual([
    "calculate",
    "git",
    "glob",
    "grep",
    "list_dir",
    "memory_read",
    "read",
    "read_many",
    "spec",
    "web_fetch",
    "web_search",
  ]);
  expect(policy.blockReason("review-session", "write", {})).toContain("read-only");
  expect(policy.blockReason("review-session", "multi_edit", {})).toContain("read-only");
  expect(policy.blockReason("review-session", "patch", {})).toContain("read-only");
  expect(policy.blockReason("review-session", "delete_file", {})).toContain("read-only");
  expect(policy.blockReason("review-session", "move_file", {})).toContain("read-only");
  expect(policy.blockReason("review-session", "exec", {})).toContain("read-only");
  expect(policy.blockReason("review-session", "git", { action: "commit" })).toContain("only for");
  expect(policy.blockReason("review-session", "git", { action: "diff" })).toBeUndefined();
});

test("verifiers can execute assigned checks but cannot edit or delegate", () => {
  const policy = createSubagentToolPolicy();
  policy.begin("verify-session", "verifier");

  expect(policy.allowedTools("verify-session", ["read", "exec", "write"])?.has("exec")).toBe(true);
  expect(policy.blockReason("verify-session", "exec", { command: "bun test" })).toBeUndefined();
  expect(policy.blockReason("verify-session", "edit", {})).toContain("read-only");
  expect(policy.blockReason("verify-session", "task", {})).toContain("read-only");
});

test("implementation roles cannot recursively create child Agents", () => {
  const policy = createSubagentToolPolicy();
  policy.begin("implement-session", "implementer");
  expect(policy.allowedTools("implement-session", ["read", "task", "write"]))
    .toEqual(new Set(["read", "write"]));
  expect(policy.blockReason("implement-session", "task", {})).toContain("cannot spawn");
  expect(policy.blockReason("implement-session", "write", {})).toBeUndefined();
  policy.finish("implement-session");
  expect(policy.blockReason("implement-session", "task", {})).toBeUndefined();
});

test("workflow tool overrides narrow role access without weakening built-in restrictions", () => {
  const policy = createSubagentToolPolicy();
  policy.begin("review-policy", "reviewer", ["read", "write"]);
  policy.begin("implement-policy", "implementer", ["read", "exec"]);

  expect(policy.allowedTools("review-policy", ["read", "write", "exec"]))
    .toEqual(new Set(["read"]));
  expect(policy.blockReason("review-policy", "write", {})).toContain("read-only");
  expect(policy.allowedTools("implement-policy", ["read", "write", "exec"]))
    .toEqual(new Set(["read", "exec"]));
  expect(policy.blockReason("implement-policy", "write", {})).toContain("workflow role tool policy");
});
