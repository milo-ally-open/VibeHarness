import type { IncomingMessage, ServerResponse } from "node:http";
import { realpath } from "node:fs/promises";
import type { ModelProvider } from "@vibeharness/model";
import {
  buildWorkspaceFolderEntries,
  findWorkspaceFolder,
  type WorkspaceFolderEntry,
} from "../../kernel/workspace/Folders/workspaceFolders.js";
import { sameWorkspacePath } from "../../kernel/workspace/Files/workspacePath.js";
import {
  commitGitChanges,
  amendGitCommit,
  applyGitStash,
  createGitBranch,
  deleteGitBranch,
  dropGitStash,
  fetchGitChanges,
  listGitStashes,
  renameGitBranch,
  saveGitStash,
  discardGitPaths,
  generateCommitMessage,
  getCommitMessageContext,
  getGitDiff,
  getGitCommitDetail,
  getGitStatus,
  getStagedCommitContext,
  GitUnavailableError,
  listGitBranches,
  listGitCommits,
  pullGitChanges,
  pushGitChanges,
  resolveGitRoot,
  stageAllGitChanges,
  stageGitPaths,
  switchGitBranch,
  unstageGitPaths,
} from "@vibeharness/agent";
import { coalesceServerWork, readJson, sendJson } from "../Http/module.js";

const repositoryReads = new Set(["stashes", "status", "log", "branches", "diff", "commit-detail"]);
const repositoryWrites = new Set(["manage", "stage", "unstage", "stage-all", "discard", "pull", "push", "commit", "commit-message", "branch"]);
const activeRepositoryWrites = new Set<string>();

async function isRepositoryRoot(folder: WorkspaceFolderEntry): Promise<boolean> {
  try {
    const [root, selected] = await Promise.all([resolveGitRoot(folder.path), realpath(folder.path)]);
    return sameWorkspacePath(await realpath(root), selected);
  } catch (error) {
    if (error instanceof GitUnavailableError || (error instanceof Error && "code" in error)) return false;
    throw error;
  }
}

type GitRouteInput = {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly workspaceRoot: string;
  readonly workspaceFolders?: () => readonly WorkspaceFolderEntry[];
  readonly getModelProvider: () => ModelProvider;
  readonly readSessionModel: (sessionId: string) => Promise<string | undefined>;
  readonly commitMessageGenerator?: typeof generateCommitMessage;
};

export async function handleGitRoutes(input: GitRouteInput): Promise<boolean> {
  const route = input.pathname.startsWith("/api/git/") ? input.pathname.slice("/api/git/".length) : "";
  if (input.request.method !== "POST" || !repositoryWrites.has(route) || route === "commit-message") {
    return handleGitRoutesUnlocked(input);
  }
  const body = await readJson(input.request);
  const folders = input.workspaceFolders?.();
  const activeFolders = folders && folders.length > 0 ? folders : buildWorkspaceFolderEntries([input.workspaceRoot]);
  const folderParam = typeof body.folder === "string" ? body.folder : input.searchParams.get("folder");
  const folder = folderParam?.trim() ? findWorkspaceFolder(activeFolders, folderParam.trim()) : activeFolders[0];
  const root = folder ? await realpath(folder.path).catch(() => undefined) : undefined;
  const scopedInput = { ...input, workspaceFolders: () => activeFolders };
  if (!root) return handleGitRoutesUnlocked(scopedInput, body);
  const key = process.platform === "win32" ? root.toLowerCase() : root;
  if (activeRepositoryWrites.has(key)) {
    sendJson(input.response, 409, {
      code: "git_repository_busy",
      error: "Another Git operation is running in this repository. Wait for it to finish and try again.",
    });
    return true;
  }
  activeRepositoryWrites.add(key);
  try {
    return await handleGitRoutesUnlocked(scopedInput, body);
  } finally {
    activeRepositoryWrites.delete(key);
  }
}

async function handleGitRoutesUnlocked(input: GitRouteInput, parsedBody?: Record<string, unknown>): Promise<boolean> {
  const {
    request,
    response,
    pathname,
    searchParams,
    workspaceRoot,
    workspaceFolders,
  } = input;
  const folders = workspaceFolders?.();
  const activeFolders = folders && folders.length > 0
    ? folders
    : buildWorkspaceFolderEntries([workspaceRoot]);

  const resolveRepoFolder = (folderParam?: string | null): WorkspaceFolderEntry | undefined => {
    const trimmed = folderParam?.trim();
    if (!trimmed) return activeFolders[0];
    return findWorkspaceFolder(activeFolders, trimmed);
  };
  let bodyPromise: Promise<Record<string, unknown>> | undefined = parsedBody === undefined ? undefined : Promise.resolve(parsedBody);
  const readBody = () => bodyPromise ??= readJson(request);

  // Every repository operation must target the selected root. Git otherwise walks
  // up to a parent repository and can modify files outside the selected folder.
  const route = pathname.startsWith("/api/git/") ? pathname.slice("/api/git/".length) : "";
  if ((request.method === "GET" && repositoryReads.has(route))
    || (request.method === "POST" && repositoryWrites.has(route))) {
    const body = request.method === "POST" ? await readBody() : undefined;
    const folder = resolveRepoFolder(typeof body?.folder === "string" ? body.folder : searchParams.get("folder"));
    if (!folder) { sendJson(response, 404, { error: "Unknown workspace folder." }); return true; }
    if (!await isRepositoryRoot(folder)) {
      sendJson(response, 409, { code: "git_root_required", error: "The selected folder is not a Git repository root." });
      return true;
    }
  }

  if (request.method === "GET" && pathname === "/api/git/stashes") {
    const folder = resolveRepoFolder(searchParams.get("folder"));
    if (!folder) { sendJson(response, 404, { error: "Unknown workspace folder." }); return true; }
    sendJson(response, 200, { stashes: await listGitStashes(folder.path) });
    return true;
  }

  if (request.method === "POST" && pathname === "/api/git/manage") {
    const body = await readBody();
    const folder = typeof body.folder === "string" && body.folder.trim() ? resolveRepoFolder(body.folder) : undefined;
    if (!folder) { sendJson(response, 404, { error: "Unknown workspace folder." }); return true; }
    switch (body.action) {
      case "fetch": await fetchGitChanges(folder.path); break;
      case "amend":
        if (typeof body.message !== "string" || typeof body.head !== "string") break;
        await amendGitCommit(folder.path, body.message, body.head);
        sendJson(response, 200, { ok: true }); return true;
      case "stash-save":
        if (typeof body.message !== "string" || typeof body.includeUntracked !== "boolean") break;
        await saveGitStash(folder.path, body.message, body.includeUntracked);
        sendJson(response, 200, { ok: true }); return true;
      case "stash-apply":
      case "stash-drop":
        if (typeof body.hash !== "string") break;
        if (body.action === "stash-apply") await applyGitStash(folder.path, body.hash);
        else await dropGitStash(folder.path, body.hash);
        sendJson(response, 200, { ok: true }); return true;
      case "branch-rename":
        if (typeof body.name !== "string" || typeof body.newName !== "string") break;
        await renameGitBranch(folder.path, body.name, body.newName);
        sendJson(response, 200, { ok: true }); return true;
      case "branch-delete":
        if (typeof body.name !== "string") break;
        await deleteGitBranch(folder.path, body.name);
        sendJson(response, 200, { ok: true }); return true;
      default: sendJson(response, 400, { error: "Unknown Git management action." }); return true;
    }
    if (body.action === "fetch") sendJson(response, 200, { ok: true });
    else sendJson(response, 400, { error: "Invalid Git management parameters." });
    return true;
  }

  if (request.method === "GET" && pathname === "/api/git/repos") {
    const key = `git:repos:${activeFolders.map((f) => `${f.id}:${f.path}`).join("|")}`;
    const repos = await coalesceServerWork(request, key, () => Promise.all(activeFolders.map(async (folder) => {
      try {
        const status = await getGitStatus(folder.path);
        if (!sameWorkspacePath(await realpath(status.root), await realpath(folder.path))) throw new Error("Folder is inside another repository.");
        return {
          folderId: folder.id,
          alias: folder.alias,
          path: folder.path,
          isRepo: true,
          branch: status.branch,
          ahead: status.ahead,
          behind: status.behind,
          changedCount: status.files.length,
        };
      } catch {
        return {
          folderId: folder.id,
          alias: folder.alias,
          path: folder.path,
          isRepo: false,
          branch: "",
          ahead: 0,
          behind: 0,
          changedCount: 0,
        };
      }
    })));
    sendJson(response, 200, { repos });
    return true;
  }

  if (request.method === "GET" && pathname === "/api/git/status") {
    const folder = resolveRepoFolder(searchParams.get("folder"));
    if (!folder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    const status = await coalesceServerWork(
      request,
      `git:status:${folder.id}:${folder.path}`,
      () => getGitStatus(folder.path),
    );
    sendJson(response, 200, status);
    return true;
  }
  if (request.method === "GET" && pathname === "/api/git/log") {
    const folder = resolveRepoFolder(searchParams.get("folder"));
    if (!folder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    const requestedLimit = Number(searchParams.get("limit") ?? 30);
    const skip = Number(searchParams.get("skip") ?? 0);
    if (!Number.isSafeInteger(skip) || skip < 0 || skip > 1_000_000 || !Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
      sendJson(response, 400, { error: "Invalid Git history limit or offset." });
      return true;
    }
    const commits = await coalesceServerWork(
      request,
      `git:log:${folder.id}:${folder.path}:${requestedLimit}:${skip}`,
      () => listGitCommits(folder.path, requestedLimit, skip),
    );
    sendJson(response, 200, { commits });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/git/branches") {
    const folder = resolveRepoFolder(searchParams.get("folder"));
    if (!folder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    const branches = await coalesceServerWork(
      request,
      `git:branches:${folder.id}:${folder.path}`,
      () => listGitBranches(folder.path),
    );
    sendJson(response, 200, { branches });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/git/diff") {
    const folder = resolveRepoFolder(searchParams.get("folder"));
    if (!folder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    const filePath = searchParams.get("path") ?? "";
    const staged = searchParams.get("staged") === "true";
    sendJson(response, 200, {
      diff: await getGitDiff(folder.path, filePath, staged),
    });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/git/commit-detail") {
    const folder = resolveRepoFolder(searchParams.get("folder"));
    if (!folder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    const hash = searchParams.get("hash") ?? "";
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(hash)) {
      sendJson(response, 400, { error: "A full Git commit ID is required." });
      return true;
    }
    sendJson(response, 200, await getGitCommitDetail(folder.path, hash));
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/stage") {
    const body = await readBody();
    const folder = resolveRepoFolder(typeof body.folder === "string" ? body.folder : searchParams.get("folder"));
    if (!folder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    await stageGitPaths(folder.path, body.paths);
    sendJson(response, 200, { staged: true });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/unstage") {
    const body = await readBody();
    const folder = resolveRepoFolder(typeof body.folder === "string" ? body.folder : searchParams.get("folder"));
    if (!folder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    await unstageGitPaths(folder.path, body.paths);
    sendJson(response, 200, { unstaged: true });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/stage-all") {
    const body = await readBody().catch(() => ({} as Record<string, unknown>));
    const folder = resolveRepoFolder(typeof body.folder === "string" ? body.folder : searchParams.get("folder"));
    if (!folder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    await stageAllGitChanges(folder.path);
    sendJson(response, 200, { staged: true });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/discard") {
    const body = await readBody();
    const folder = resolveRepoFolder(typeof body.folder === "string" ? body.folder : searchParams.get("folder"));
    if (!folder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    await discardGitPaths(folder.path, body.paths);
    sendJson(response, 200, { discarded: true });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/pull") {
    const body = await readBody().catch(() => ({} as Record<string, unknown>));
    const folder = resolveRepoFolder(typeof body.folder === "string" ? body.folder : searchParams.get("folder"));
    if (!folder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    const summary = await pullGitChanges(folder.path);
    sendJson(response, 200, { summary });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/push") {
    const body = await readBody();
    const folder = resolveRepoFolder(typeof body.folder === "string" ? body.folder : searchParams.get("folder"));
    if (!folder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    const summary = await pushGitChanges(folder.path, {
      force: body.force === true,
    });
    sendJson(response, 200, { summary });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/commit") {
    const body = await readBody();
    const folder = resolveRepoFolder(typeof body.folder === "string" ? body.folder : searchParams.get("folder"));
    if (!folder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    if (typeof body.message !== "string") {
      sendJson(response, 400, { error: "Commit message is required." });
      return true;
    }
    const commit = await commitGitChanges(folder.path, body.message);
    sendJson(response, 200, { commit });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/commit-message") {
    const body = await readBody();
    const folder = resolveRepoFolder(typeof body.folder === "string" ? body.folder : searchParams.get("folder"));
    if (!folder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    if (body.sessionId !== undefined
      && (typeof body.sessionId !== "string" || body.sessionId.length > 200)) {
      sendJson(response, 400, {
        error: "sessionId must be a string no longer than 200 characters.",
      });
      return true;
    }
    if (body.model !== undefined
      && (typeof body.model !== "string" || body.model.length > 200)) {
      sendJson(response, 400, {
        error: "model must be a string no longer than 200 characters.",
      });
      return true;
    }

    let context: Awaited<ReturnType<typeof getCommitMessageContext>>;
    try {
      context = await getCommitMessageContext(folder.path);
    } catch (error) {
      if (error instanceof GitUnavailableError) {
        sendJson(response, 409, { error: error.message });
        return true;
      }
      throw error;
    }

    const sessionModel = typeof body.sessionId === "string"
      ? await input.readSessionModel(body.sessionId)
      : undefined;
    const message = await (input.commitMessageGenerator ?? generateCommitMessage)({
      provider: input.getModelProvider(),
      ...(sessionModel || typeof body.model === "string"
        ? { model: sessionModel ?? body.model as string }
        : {}),
      context,
    });
    sendJson(response, 200, { message });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/branch") {
    const body = await readBody();
    const folder = resolveRepoFolder(typeof body.folder === "string" ? body.folder : searchParams.get("folder"));
    if (!folder) {
      sendJson(response, 404, { error: "Unknown workspace folder." });
      return true;
    }
    if (typeof body.name !== "string" || typeof body.action !== "string") {
      sendJson(response, 400, {
        error: "Branch action and name are required.",
      });
      return true;
    }
    if (body.action !== "create" && body.action !== "switch") {
      sendJson(response, 400, {
        error: "Branch action must be 'create' or 'switch'.",
      });
      return true;
    }
    try {
      if (body.action === "create") await createGitBranch(folder.path, body.name);
      else await switchGitBranch(folder.path, body.name);
    } catch (error) {
      if (!(error instanceof GitUnavailableError)) throw error;
      const checkoutConflict = body.action === "switch"
        && /(?:would be overwritten by (?:checkout|switch)|please commit your changes or stash them before you switch branches)/i.test(error.message);
      sendJson(response, 409, {
        code: checkoutConflict ? "git_checkout_conflict" : "git_branch_operation_failed",
        error: error.message,
      });
      return true;
    }
    sendJson(response, 200, { switched: true });
    return true;
  }

  return false;
}
