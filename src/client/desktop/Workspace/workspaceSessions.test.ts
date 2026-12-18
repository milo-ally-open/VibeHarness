import { expect, test } from "bun:test";
import { listWorkspaceSessionsForPath } from "./workspaceSessions.js";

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
