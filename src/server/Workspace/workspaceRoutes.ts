import type { ServerResponse } from "node:http";
import {
  listWorkspaceFilePaths,
  listWorkspaceFiles,
  readWorkspaceFile,
} from "@vibeharness/agent";
import { sendJson } from "../Http/module.js";

export async function handleWorkspaceRoutes(input: {
  readonly method: string | undefined;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly response: ServerResponse;
  readonly workspaceRoot: string;
  readonly displayedWorkspacePath: string;
}): Promise<boolean> {
  const {
    method,
    pathname,
    searchParams,
    response,
    workspaceRoot,
    displayedWorkspacePath,
  } = input;

  if (method === "GET" && pathname === "/api/workspace") {
    sendJson(response, 200, { path: displayedWorkspacePath });
    return true;
  }
  if (method === "GET" && pathname === "/api/workspace/files") {
    if (searchParams.get("recursive") === "true") {
      const files = await listWorkspaceFilePaths(workspaceRoot);
      sendJson(response, 200, { files });
      return true;
    }
    const directory = searchParams.get("path") ?? "";
    const entries = await listWorkspaceFiles(workspaceRoot, directory);
    sendJson(response, 200, { entries });
    return true;
  }
  if (method === "GET" && pathname === "/api/workspace/file") {
    const path = searchParams.get("path") ?? "";
    const file = await readWorkspaceFile(workspaceRoot, path);
    sendJson(response, 200, file);
    return true;
  }

  return false;
}
