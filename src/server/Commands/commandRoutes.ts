import type { ServerResponse } from "node:http";
import type { CommandCatalog } from "./commandCatalog.js";
import { sendJson } from "../Http/module.js";

export async function handleCommandRoutes(input: {
  readonly method: string | undefined;
  readonly pathname: string;
  readonly response: ServerResponse;
  readonly catalog: CommandCatalog;
}): Promise<boolean> {
  if (input.method !== "GET" || input.pathname !== "/api/commands") return false;
  sendJson(input.response, 200, { commands: await input.catalog.list() });
  return true;
}
