import type { IncomingMessage, ServerResponse } from "node:http";
import type { ExtensionHost } from "@vibeharness/agent";
import { readJson, sendJson } from "../Http/module.js";

export async function handleExtensionRoutes(input: {
  readonly method: string | undefined;
  readonly pathname: string;
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly host: ExtensionHost;
}): Promise<boolean> {
  const { method, pathname, request, response, host } = input;
  if (method === "GET" && pathname === "/api/extensions") {
    sendSnapshot(response, host);
    return true;
  }
  if (method === "POST" && pathname === "/api/extensions/refresh") {
    await host.discover();
    sendSnapshot(response, host);
    return true;
  }

  const toggleMatch = /^\/api\/extensions\/([^/]+)\/enabled$/.exec(pathname);
  if (method !== "POST" || !toggleMatch) return false;

  const body = await readJson(request);
  if (typeof body.enabled !== "boolean") {
    sendJson(response, 400, { error: "enabled must be a boolean." });
    return true;
  }

  const id = decodeURIComponent(toggleMatch[1]!);
  try {
    const extension = await host.setEnabled(id, body.enabled);
    sendJson(response, extension.state === "failed" ? 422 : 200, { extension });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendJson(response, message.includes("was not found") ? 404 : 500, { error: message });
  }
  return true;
}

function sendSnapshot(response: ServerResponse, host: ExtensionHost): void {
  const snapshot = host.list();
  sendJson(response, 200, {
    extensions: snapshot.extensions.map((extension) => {
      const { path: _path, ...publicExtension } = extension;
      return publicExtension;
    }),
    errors: snapshot.errors,
  });
}
