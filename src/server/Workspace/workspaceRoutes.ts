import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  listWorkspaceFilePaths,
  listWorkspaceFiles,
  readWorkspaceFile,
  buildWorkspaceFolderEntries,
  findWorkspaceFolder,
  type WorkspaceFolderEntry,
} from "@vibeharness/agent";
import { coalesceServerWork, readJson, sendJson } from "../Http/module.js";
import { searchWorkspaceSnapshot } from "./workspaceSearch.js";
import { MAX_ATTACHMENT_REQUEST_BYTES, saveWorkspaceAttachment, streamWorkspaceAttachment } from "./workspaceAttachments.js";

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
    avif: "image/avif", bmp: "image/bmp", csv: "text/csv", gif: "image/gif", ico: "image/x-icon", jpeg: "image/jpeg",
    jpg: "image/jpeg", md: "text/markdown", pdf: "application/pdf", png: "image/png", svg: "image/svg+xml",
    tif: "image/tiff", tiff: "image/tiff",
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
  readonly workspaceId?: string;
  readonly workspaceName?: string;
  readonly workspaceFolders?: () => readonly WorkspaceFolderEntry[];
  readonly displayedWorkspacePath: string;
}): Promise<boolean> {
  const {
    request,
    method,
    pathname,
    searchParams,
    response,
    workspaceRoot,
    workspaceId,
    workspaceName,
    workspaceFolders,
    displayedWorkspacePath,
  } = input;
  const folders = workspaceFolders?.();
  const activeFolders = folders && folders.length > 0
    ? folders
    : buildWorkspaceFolderEntries([workspaceRoot]);

  const selectFolder = (folderParam?: string | null): WorkspaceFolderEntry | undefined => {
    const trimmed = folderParam?.trim();
    if (!trimmed) return activeFolders[0];
    return findWorkspaceFolder(activeFolders, trimmed);
  };

  if (method === "GET" && pathname === "/api/workspace") {
    sendJson(response, 200, { path: displayedWorkspacePath });
    return true;
  }
  if (method === "GET" && pathname === "/api/workspace/folders") {
    sendJson(response, 200, {
      ...(workspaceId ? { id: workspaceId } : {}),
      ...(workspaceName ? { name: workspaceName } : {}),
      folders: activeFolders,
    });
    return true;
  }
  if (method === "GET" && pathname === "/api/workspace/search") {
    const folderParam = searchParams.get("folder");
    const selected = folderParam ? selectFolder(folderParam) : undefined;
    if (folderParam && !selected) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    const query = (searchParams.get("query") ?? "").slice(0, 200);
    const controller = new AbortController();
    const onClose = () => {
      if (!response.writableEnded) controller.abort(new DOMException("Workspace search client disconnected.", "AbortError"));
    };
    response.once("close", onClose);
    try {
      const result = await searchWorkspaceSnapshot(selected ? [selected] : activeFolders, query, { signal: controller.signal });
      if (!controller.signal.aborted && !response.destroyed) sendJson(response, 200, result);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      response.off("close", onClose);
    }
    return true;
  }
  if (method === "POST" && pathname === "/api/attachments/binary") {
    const targetFolder = selectFolder(searchParams.get("folder"));
    if (!targetFolder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    try {
      const attachment = await streamWorkspaceAttachment(targetFolder.path, searchParams.get("name") ?? "", request);
      const path = activeFolders.length > 1 ? `${targetFolder.alias}/${attachment.path}` : attachment.path;
      sendJson(response, 201, { path, name: attachment.name });
    } catch (error) {
      if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
      sendJson(response, error instanceof RangeError ? 413 : 400, { error: error.message });
    }
    return true;
  }
  if (method === "POST" && pathname === "/api/attachments") {
    const body = await readJson(request, MAX_ATTACHMENT_REQUEST_BYTES);
    const targetFolder = selectFolder(typeof body.folderId === "string" ? body.folderId : undefined);
    if (!targetFolder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    if (typeof body.name !== "string" || typeof body.data !== "string") {
      sendJson(response, 400, { error: "Attachment name and base64 data are required." });
      return true;
    }
    try {
      const attachment = await saveWorkspaceAttachment(targetFolder.path, body.name, body.data);
      const path = activeFolders.length > 1 ? `${targetFolder.alias}/${attachment.path}` : attachment.path;
      sendJson(response, 201, { path, name: attachment.name });
    } catch (error) {
      if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
      sendJson(response, error instanceof RangeError ? 413 : 400, { error: error.message });
    }
    return true;
  }
  if (method === "GET" && pathname === "/api/workspace/files") {
    const requestedFolder = searchParams.get("folder");
    if (searchParams.get("recursive") === "true") {
      if (requestedFolder) {
        const targetFolder = selectFolder(requestedFolder);
        if (!targetFolder) {
          sendJson(response, 404, { error: "Unknown workspace folder." });
          return true;
        }
        const files = await coalesceServerWork(
          request,
          `files:recursive:${targetFolder.id}:${targetFolder.path}`,
          () => listWorkspaceFilePaths(targetFolder.path),
        );
        sendJson(response, 200, { files });
        return true;
      }
      if (activeFolders.length <= 1) {
        const singlePath = activeFolders[0]?.path ?? workspaceRoot;
        const files = await coalesceServerWork(
          request,
          `files:recursive:single:${singlePath}`,
          () => listWorkspaceFilePaths(singlePath),
        );
        sendJson(response, 200, { files });
        return true;
      }
      const key = `files:recursive:multi:${activeFolders.map((f) => `${f.id}:${f.path}`).join("|")}`;
      const payload = await coalesceServerWork(request, key, async () => {
        const perFolder = await Promise.all(activeFolders.map(async (folder) => ({
          folder,
          files: await listWorkspaceFilePaths(folder.path).catch(() => [] as readonly string[]),
        })));
        const items: Array<{ folderId: string; alias: string; path: string; displayPath: string }> = [];
        const files: string[] = [];
        for (const { folder, files: folderFiles } of perFolder) {
          for (const relPath of folderFiles) {
            const displayPath = `${folder.alias}/${relPath}`;
            files.push(displayPath);
            items.push({ folderId: folder.id, alias: folder.alias, path: relPath, displayPath });
          }
        }
        return { files, items };
      });
      sendJson(response, 200, payload);
      return true;
    }
    const targetFolder = selectFolder(requestedFolder);
    if (!targetFolder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    const directory = searchParams.get("path") ?? "";
    const entries = await coalesceServerWork(
      request,
      `files:dir:${targetFolder.id}:${targetFolder.path}:${directory}`,
      () => listWorkspaceFiles(targetFolder.path, directory),
    );
    sendJson(response, 200, { entries });
    return true;
  }
  if (method === "GET" && pathname === "/api/workspace/file") {
    const targetFolder = selectFolder(searchParams.get("folder"));
    if (!targetFolder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    const path = searchParams.get("path") ?? "";
    const file = await readWorkspaceFile(targetFolder.path, path);
    sendJson(response, 200, file);
    return true;
  }
  if (method === "GET" && pathname === "/api/workspace/raw") {
    const targetFolder = selectFolder(searchParams.get("folder"));
    if (!targetFolder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    const path = searchParams.get("path") ?? "";
    const { target, metadata } = await editableTarget(targetFolder.path, path);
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
    const folderParam = typeof body.folder === "string" ? body.folder : searchParams.get("folder");
    const targetFolder = selectFolder(folderParam);
    if (!targetFolder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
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
    const { target, parent, metadata } = await editableTarget(targetFolder.path, path);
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
    const folderParam = typeof body.folder === "string" ? body.folder : searchParams.get("folder");
    const targetFolder = selectFolder(folderParam);
    if (!targetFolder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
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
    const root = await realpath(resolve(targetFolder.path));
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
    const folderParam = typeof body.folder === "string" ? body.folder : searchParams.get("folder");
    const targetFolder = selectFolder(folderParam);
    if (!targetFolder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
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

    const root = await realpath(resolve(targetFolder.path));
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
