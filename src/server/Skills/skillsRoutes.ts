import type { IncomingMessage, ServerResponse } from "node:http";
import type { listSkills, WorkspaceFolderEntry } from "@vibeharness/agent";
import { sendJson } from "../Http/module.js";

type SkillEntry = Awaited<ReturnType<typeof listSkills>>[number];

export async function handleSkillsRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly workspaceRoot: string;
  readonly workspaceFolders?: () => readonly WorkspaceFolderEntry[];
  readonly homeDirectory: string;
  readonly builtinSkillsDirectory: string;
  readonly extensionDirectories?: () => readonly string[];
  readonly discover: typeof listSkills;
}): Promise<boolean> {
  const { request, response, pathname, searchParams } = input;
  if (request.method !== "GET" || pathname !== "/api/skills") return false;

  const folders = input.workspaceFolders?.();
  const entries = await input.discover(
    folders && folders.length > 0 ? folders : input.workspaceRoot,
    input.homeDirectory,
    input.builtinSkillsDirectory,
    input.extensionDirectories?.() ?? [],
  );
  const name = searchParams.get("name");
  if (name) {
    const entry = entries.find((candidate) => candidate.name === name);
    if (!entry) {
      sendJson(response, 404, { error: "The requested skill is not available." });
      return true;
    }
    sendJson(response, 200, { skill: toSkillResponse(entry, true) });
    return true;
  }

  sendJson(response, 200, { skills: entries.map((entry) => toSkillResponse(entry, false)) });
  return true;
}

function toSkillResponse(entry: SkillEntry, includeBody: boolean) {
  const maxBodyCharacters = 24_000;
  return {
    name: entry.name,
    description: entry.description,
    path: entry.path,
    absolutePath: entry.absolutePath ?? entry.path,
    source: entry.source,
    origin: entry.origin,
    always: entry.always,
    ...(includeBody ? {
      body: entry.body.slice(0, maxBodyCharacters),
      bodyTruncated: entry.body.length > maxBodyCharacters,
    } : {}),
  };
}
