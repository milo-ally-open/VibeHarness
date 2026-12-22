import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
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
const MAX_EDITABLE_BINARY_BYTES = 20 * 1_048_576;
const MAX_BINARY_WRITE_REQUEST_BYTES = 28 * 1_048_576;

function revisionOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function mimeForPath(path: string): string {
  const extension = path.split(".").at(-1)?.toLowerCase();
  const known: Record<string, string> = {
    avif: "image/avif", bmp: "image/bmp", csv: "text/csv", gif: "image/gif", jpeg: "image/jpeg",
    jpg: "image/jpeg", md: "text/markdown", pdf: "application/pdf", png: "image/png", svg: "image/svg+xml",
    ods: "application/vnd.oasis.opendocument.spreadsheet", fods: "application/vnd.oasis.opendocument.spreadsheet-flat-xml",
    webp: "image/webp", xls: "application/vnd.ms-excel", xlsb: "application/vnd.ms-excel.sheet.binary.macroEnabled.12",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12", doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ppt: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
  return (extension && known[extension]) || "application/octet-stream";
}

async function editableTarget(workspaceRoot: string, path: string) {
  if (!path.trim() || isAbsolute(path)) throw new TypeError("A relative workspace file path is required.");
  const root = await realpath(resolve(workspaceRoot));
  const target = resolve(root, path);
  if (!within(root, target)) throw new TypeError("Workspace path escapes the workspace root.");
  const parent = await realpath(dirname(target));
  if (!within(root, parent)) throw new TypeError("Resolved workspace path escapes the workspace root.");
  const metadata = await lstat(target);
  if (metadata.isSymbolicLink() || !metadata.isFile()) {
    throw new TypeError("Only existing regular workspace files can be edited.");
  }
  return { root, target, parent, metadata };
}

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
  if (method === "GET" && pathname === "/api/workspace/raw") {
    const path = searchParams.get("path") ?? "";
    const { target, metadata } = await editableTarget(workspaceRoot, path);
    if (metadata.size > MAX_EDITABLE_BINARY_BYTES) {
      sendJson(response, 413, { error: `Binary workspace files are limited to ${MAX_EDITABLE_BINARY_BYTES} bytes.` });
      return true;
    }
    const bytes = await readFile(target);
    sendJson(response, 200, {
      path,
      mime: mimeForPath(path),
      contentBase64: bytes.toString("base64"),
      revision: revisionOf(bytes),
      size: bytes.byteLength,
    });
    return true;
  }
  if (method === "PUT" && pathname === "/api/workspace/raw") {
    const body = await readJson(request, MAX_BINARY_WRITE_REQUEST_BYTES);
    const path = typeof body.path === "string" ? body.path : "";
    const contentBase64 = typeof body.contentBase64 === "string" ? body.contentBase64 : undefined;
    const expectedRevision = typeof body.expectedRevision === "string" ? body.expectedRevision : undefined;
    if (!path.trim() || contentBase64 === undefined || !expectedRevision) {
      sendJson(response, 400, { error: "File path, contentBase64 and expectedRevision are required." });
      return true;
    }
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(contentBase64)) {
      sendJson(response, 400, { error: "Binary file content must be valid base64." });
      return true;
    }
    const bytes = Buffer.from(contentBase64, "base64");
    if (bytes.byteLength > MAX_EDITABLE_BINARY_BYTES) {
      sendJson(response, 413, { error: `Binary workspace files are limited to ${MAX_EDITABLE_BINARY_BYTES} bytes.` });
      return true;
    }
    const { target, parent, metadata } = await editableTarget(workspaceRoot, path);
    const current = await readFile(target);
    if (revisionOf(current) !== expectedRevision) {
      sendJson(response, 409, { error: "File changed outside the editor. Reload it before saving." });
      return true;
    }
    const temporary = resolve(parent, `.${basename(target)}.vibeharness-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, bytes, { mode: metadata.mode });
      await rename(temporary, target);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
    sendJson(response, 200, { path, revision: revisionOf(bytes), size: bytes.byteLength });
    return true;
  }
  if (method === "POST" && pathname === "/api/workspace/raw") {
    const body = await readJson(request, MAX_BINARY_WRITE_REQUEST_BYTES);
    const path = typeof body.path === "string" ? body.path : "";
    const contentBase64 = typeof body.contentBase64 === "string" ? body.contentBase64 : undefined;
    if (!path.trim() || contentBase64 === undefined) {
      sendJson(response, 400, { error: "File path and contentBase64 are required." });
      return true;
    }
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(contentBase64)) {
      sendJson(response, 400, { error: "Binary file content must be valid base64." });
      return true;
    }
    const bytes = Buffer.from(contentBase64, "base64");
    if (bytes.byteLength > MAX_EDITABLE_BINARY_BYTES) {
      sendJson(response, 413, { error: `Binary workspace files are limited to ${MAX_EDITABLE_BINARY_BYTES} bytes.` });
      return true;
    }
    if (isAbsolute(path)) {
      sendJson(response, 400, { error: "Workspace paths must be relative." });
      return true;
    }
    const root = await realpath(resolve(workspaceRoot));
    const target = resolve(root, path);
    if (!within(root, target)) {
      sendJson(response, 400, { error: "Workspace path escapes the workspace root." });
      return true;
    }
    const parent = await realpath(dirname(target));
    if (!within(root, parent)) {
      sendJson(response, 400, { error: "Resolved workspace path escapes the workspace root." });
      return true;
    }
    try {
      await writeFile(target, bytes, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        sendJson(response, 409, { error: "A file already exists at the converted workspace path." });
        return true;
      }
      throw error;
    }
    sendJson(response, 201, { path, revision: revisionOf(bytes), size: bytes.byteLength });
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
