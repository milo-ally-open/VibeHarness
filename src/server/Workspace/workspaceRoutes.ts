import { randomUUID } from "node:crypto";
import { lstat, realpath, rename, unlink, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  listWorkspaceFilePaths,
  listWorkspaceFiles,
  readWorkspaceFile,
} from "@vibeharness/agent";
import { readJson, sendJson } from "../Http/module.js";

const MAX_EDITABLE_FILE_BYTES = 1_048_576;
const MAX_WORKSPACE_WRITE_REQUEST_BYTES = 5 * 1_048_576;

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

export async function handleWorkspaceRoutes(input: {
  readonly request: IncomingMessage;
  readonly method: string | undefined;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly response: ServerResponse;
  readonly workspaceRoot: string;
  readonly displayedWorkspacePath: string;
}): Promise<boolean> {
  const {
    request,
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
  if (method === "PUT" && pathname === "/api/workspace/file") {
    const body = await readJson(request, MAX_WORKSPACE_WRITE_REQUEST_BYTES);
    const path = typeof body.path === "string" ? body.path : "";
    const content = typeof body.content === "string" ? body.content : undefined;
    const expectedContent = typeof body.expectedContent === "string" ? body.expectedContent : undefined;
    if (!path.trim() || content === undefined || expectedContent === undefined) {
      sendJson(response, 400, { error: "File path, content and expectedContent are required." });
      return true;
    }
    if (Buffer.byteLength(content, "utf8") > MAX_EDITABLE_FILE_BYTES) {
      sendJson(response, 413, { error: "Workspace editor files are limited to 1 MiB." });
      return true;
    }

    const root = await realpath(resolve(workspaceRoot));
    const target = resolve(root, path);
    if (isAbsolute(path) || !within(root, target)) {
      sendJson(response, 400, { error: "Workspace path escapes the workspace root." });
      return true;
    }
    const parent = await realpath(dirname(target));
    if (!within(root, parent)) {
      sendJson(response, 400, { error: "Resolved workspace path escapes the workspace root." });
      return true;
    }
    const metadata = await lstat(target);
    if (metadata.isSymbolicLink() || !metadata.isFile()) {
      sendJson(response, 400, { error: "Only existing regular workspace files can be edited." });
      return true;
    }
    const current = await readWorkspaceFile(root, path);
    if (current.content !== expectedContent) {
      sendJson(response, 409, { error: "File changed outside the editor. Reload it before saving." });
      return true;
    }

    const temporary = resolve(parent, `.${basename(target)}.vibeharness-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, content, { encoding: "utf8", mode: metadata.mode });
      await rename(temporary, target);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
    sendJson(response, 200, { path, content, size: Buffer.byteLength(content, "utf8") });
    return true;
  }

  return false;
}
