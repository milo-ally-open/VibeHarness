import type { IncomingMessage, ServerResponse } from "node:http";
import type { ModelProvider } from "@vibeharness/model";
import {
  commitGitChanges,
  createGitBranch,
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
  stageAllGitChanges,
  stageGitPaths,
  switchGitBranch,
  unstageGitPaths,
} from "@vibeharness/agent";
import { readJson, sendJson } from "../Http/module.js";

export async function handleGitRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly workspaceRoot: string;
  readonly getModelProvider: () => ModelProvider;
  readonly readSessionModel: (sessionId: string) => Promise<string | undefined>;
  readonly commitMessageGenerator?: typeof generateCommitMessage;
}): Promise<boolean> {
  const {
    request,
    response,
    pathname,
    searchParams,
    workspaceRoot,
  } = input;

  if (request.method === "GET" && pathname === "/api/git/status") {
    sendJson(response, 200, await getGitStatus(workspaceRoot));
    return true;
  }
  if (request.method === "GET" && pathname === "/api/git/log") {
    const requestedLimit = Number(searchParams.get("limit") ?? 30);
    sendJson(response, 200, {
      commits: await listGitCommits(workspaceRoot, requestedLimit),
    });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/git/branches") {
    sendJson(response, 200, {
      branches: await listGitBranches(workspaceRoot),
    });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/git/diff") {
    const filePath = searchParams.get("path") ?? "";
    const staged = searchParams.get("staged") === "true";
    sendJson(response, 200, {
      diff: await getGitDiff(workspaceRoot, filePath, staged),
    });
    return true;
  }
  if (request.method === "GET" && pathname === "/api/git/commit-detail") {
    const hash = searchParams.get("hash") ?? "";
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(hash)) {
      sendJson(response, 400, { error: "A full Git commit ID is required." });
      return true;
    }
    sendJson(response, 200, await getGitCommitDetail(workspaceRoot, hash));
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/stage") {
    const body = await readJson(request);
    await stageGitPaths(workspaceRoot, body.paths);
    sendJson(response, 200, { staged: true });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/unstage") {
    const body = await readJson(request);
    await unstageGitPaths(workspaceRoot, body.paths);
    sendJson(response, 200, { unstaged: true });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/stage-all") {
    await stageAllGitChanges(workspaceRoot);
    sendJson(response, 200, { staged: true });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/discard") {
    const body = await readJson(request);
    await discardGitPaths(workspaceRoot, body.paths);
    sendJson(response, 200, { discarded: true });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/pull") {
    const summary = await pullGitChanges(workspaceRoot);
    sendJson(response, 200, { summary });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/push") {
    const body = await readJson(request);
    const summary = await pushGitChanges(workspaceRoot, {
      force: body.force === true,
    });
    sendJson(response, 200, { summary });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/commit") {
    const body = await readJson(request);
    if (typeof body.message !== "string") {
      sendJson(response, 400, { error: "Commit message is required." });
      return true;
    }
    const commit = await commitGitChanges(workspaceRoot, body.message);
    sendJson(response, 200, { commit });
    return true;
  }
  if (request.method === "POST" && pathname === "/api/git/commit-message") {
    const body = await readJson(request);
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
      context = await getCommitMessageContext(workspaceRoot);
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
    const body = await readJson(request);
    if (typeof body.name !== "string" || typeof body.action !== "string") {
      sendJson(response, 400, {
        error: "Branch action and name are required.",
      });
      return true;
    }
    if (body.action === "create") {
      await createGitBranch(workspaceRoot, body.name);
    } else if (body.action === "switch") {
      await switchGitBranch(workspaceRoot, body.name);
    } else {
      sendJson(response, 400, {
        error: "Branch action must be 'create' or 'switch'.",
      });
      return true;
    }
    sendJson(response, 200, { switched: true });
    return true;
  }

  return false;
}
