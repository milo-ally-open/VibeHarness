import { expect, test } from "bun:test";
import {
  createWorkspaceSessionSnapshotGate,
  listWorkspaceSessionsForPath,
  workspaceSessionList,
  mergeWorkspaceSessionSnapshot,
} from "./workspaceSessions.js";

test("does not forward an empty workspace path to Electron", async () => {
  let calls = 0;
  const list = async (path: string) => {
    calls += 1;
    return [path];
  };

  expect(await listWorkspaceSessionsForPath("  ", list)).toEqual([]);
  expect(await listWorkspaceSessionsForPath(undefined, list)).toEqual([]);
  expect(calls).toBe(0);
});

test("trims and forwards a valid workspace path", async () => {
  const received: string[] = [];
  const result = await listWorkspaceSessionsForPath(" E:\\workspace ", async (path) => {
    received.push(path);
    return [{ path }];
  });

  expect(received).toEqual(["E:\\workspace"]);
  expect(result).toEqual([{ path: "E:\\workspace" }]);
});

test("rejects an older workspace session snapshot after a newer refresh starts", () => {
  const gate = createWorkspaceSessionSnapshotGate();
  const oldRead = gate.begin("E:\\workspace");
  const newRead = gate.begin("E:\\workspace");

  expect(gate.isCurrent("E:\\workspace", oldRead)).toBe(false);
  expect(gate.isCurrent("E:\\workspace", newRead)).toBe(true);
  expect(gate.isCurrent("E:\\other", newRead)).toBe(false);
});

test("does not show stale cached sessions for an active workspace while its list is empty", () => {
  const cached = [{ id: "old-workspace-session", title: "Old session" }];
  expect(workspaceSessionList(true, [], cached)).toEqual([]);
  expect(workspaceSessionList(false, [], cached)).toEqual(cached);
});

test("keeps the clicked branch session visible when a stale workspace snapshot omits it", () => {
  const clicked = { id: "branch-session", title: "branch" };
  expect(mergeWorkspaceSessionSnapshot([{ id: "older", title: "Older" }], clicked)).toEqual([
    clicked,
    { id: "older", title: "Older" },
  ]);
  expect(mergeWorkspaceSessionSnapshot([clicked], clicked)).toEqual([clicked]);
});
