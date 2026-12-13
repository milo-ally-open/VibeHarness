import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addApprovalRule,
  clearApprovalRules,
  commandPrefix,
  matchApprovalRule,
  readApprovalRules,
  removeApprovalRule,
  toRulePath,
} from "./approvalRules.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

async function makeWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-approval-rules-"));
  directories.push(root);
  return root;
}

test("persists, replaces, removes, and clears workspace approval rules", async () => {
  const workspace = await makeWorkspace();
  const first = await addApprovalRule(workspace, {
    tool: "exec",
    kind: "command-exact",
    value: "bun run test",
  });
  const replacement = await addApprovalRule(workspace, {
    tool: "exec",
    kind: "command-exact",
    value: "bun run test",
  });

  expect(await readApprovalRules(workspace)).toEqual([replacement]);
  expect(await removeApprovalRule(workspace, first.id)).toBe(false);
  expect(await removeApprovalRule(workspace, replacement.id)).toBe(true);
  await addApprovalRule(workspace, {
    tool: "exec",
    kind: "command-prefix",
    value: "bun run test",
  });
  expect(await clearApprovalRules(workspace)).toBe(1);
  expect(await readApprovalRules(workspace)).toEqual([]);
});

test("matches exact and safe command-prefix rules and rejects shell injection", async () => {
  const workspace = await makeWorkspace();
  const rule = await addApprovalRule(workspace, {
    tool: "exec",
    kind: "command-prefix",
    value: "bun run test",
  });

  expect(matchApprovalRule([rule], { tool: "exec", command: "bun run test:unit" }))
    .toEqual(rule);
  expect(matchApprovalRule([rule], { tool: "exec", command: "bun run test; rm -rf ." }))
    .toBeUndefined();
  expect(matchApprovalRule([rule], { tool: "write", command: "bun run test" }))
    .toBeUndefined();
});

test("requires every file target to match its approved version", () => {
  const rules = [{
    id: "path-rule",
    tool: "write",
    match: { kind: "path" as const, value: "src/a.ts", fileSha: "v1" },
    createdAt: "",
  }];

  expect(matchApprovalRule(rules, {
    tool: "write",
    targets: [{ path: "src/a.ts", version: "v1" }],
  })).toEqual(rules[0]);
  expect(matchApprovalRule(rules, {
    tool: "write",
    targets: [
      { path: "src/a.ts", version: "v1" },
      { path: "src/b.ts", version: "v1" },
    ],
  })).toBeUndefined();
  expect(matchApprovalRule([{ ...rules[0]!, match: { kind: "tool", value: "write" } }], {
    tool: "write",
    targets: [{ path: "src/a.ts", version: "v1" }],
  })).toBeUndefined();
});

test("suggests narrow command prefixes and uses workspace-relative rule paths", async () => {
  expect(commandPrefix("bun run test:unit --filter agent")).toBe("bun run test:unit");
  expect(commandPrefix("bun exec node script.js")).toBeUndefined();
  expect(commandPrefix("bun run test && rm -rf .")).toBeUndefined();

  const workspace = await makeWorkspace();
  expect(toRulePath(workspace, join(workspace, "src", "agent.ts")))
    .toBe("src/agent.ts");
});

test("refuses to follow a symlinked approval rules directory", async () => {
  const workspace = await makeWorkspace();
  const outside = await makeWorkspace();
  await symlink(outside, join(workspace, ".vibeharness"), "junction");

  await expect(addApprovalRule(workspace, {
    tool: "exec",
    kind: "command-exact",
    value: "bun run test",
  })).rejects.toThrow("cannot be a symbolic link");
});
