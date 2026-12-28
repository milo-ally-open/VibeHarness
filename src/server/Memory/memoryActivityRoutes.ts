import type { IncomingMessage, ServerResponse } from "node:http";
import {
  WorkspaceFolderRegistryToken,
  readMemoryActivity,
} from "@vibeharness/agent";
import type { AgentRuntime } from "@vibeharness/sdk";
import { sendJson } from "../Http/module.js";

export async function handleMemoryActivityRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly runtime: AgentRuntime;
}): Promise<boolean> {
  if (input.request.method !== "GET" || input.pathname !== "/api/memory/activity") {
    return false;
  }

  const folders = input.runtime.get(WorkspaceFolderRegistryToken).list();
  const entries = (await Promise.all(folders.map(async (folder) => {
    const items = await readMemoryActivity(folder.path);
    return items.map((item) => ({ ...item, workspace: folder.alias }));
  }))).flat();

  entries.sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
  sendJson(input.response, 200, { entries: entries.slice(0, 20) });
  return true;
}
