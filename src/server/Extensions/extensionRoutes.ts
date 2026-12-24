import type { IncomingMessage, ServerResponse } from "node:http";
import type { ExtensionHost } from "@vibeharness/agent";
import { readJson, sendJson } from "../Http/module.js";
import {
  importManualPlugin,
  listManualPlugins,
  ManualPluginStoreError,
  uninstallManualPlugin,
} from "./Marketplace/module.js";

export async function handleExtensionRoutes(input: {
  readonly method: string | undefined;
  readonly pathname: string;
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly host: ExtensionHost;
  readonly extensionRoot: string;
  readonly markerRoot: string;
  readonly onPluginsChanged?: () => Promise<void>;
}): Promise<boolean> {
  const { method, pathname, request, response, host, extensionRoot, markerRoot } = input;
  if (method === "GET" && pathname === "/api/extensions") {
    await sendSnapshot(response, host, markerRoot);
    return true;
  }
  if (method === "POST" && pathname === "/api/extensions/refresh") {
    await host.discover();
    await sendSnapshot(response, host, markerRoot);
    return true;
  }

  if (method === "POST" && pathname === "/api/extensions/import") {
    const body = await readJson(request);
    if (typeof body.sourcePath !== "string" || body.sourcePath.length > 4_096) {
      sendJson(response, 400, { error: "sourcePath must be a local path shorter than 4096 characters." });
      return true;
    }
    try {
      const extension = await importManualPlugin({
        sourcePath: body.sourcePath,
        extensionRoot,
        markerRoot,
        reservedIds: host.list().extensions.map((item) => item.id),
      });
      await host.discover();
      const activated = await host.setEnabled(extension.id, true);
      await input.onPluginsChanged?.();
      sendJson(response, 201, { extension: activated });
    } catch (error) {
      sendJson(response, error instanceof ManualPluginStoreError ? error.statusCode : 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }

  const toggleMatch = /^\/api\/extensions\/([^/]+)\/enabled$/.exec(pathname);
  const removeMatch = /^\/api\/extensions\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && removeMatch) {
    const id = decodeURIComponent(removeMatch[1]!);
    const isManaged = (await listManualPlugins(markerRoot)).some((plugin) => plugin.id === id);
    if (!isManaged) {
      sendJson(response, 404, { error: `Extension '${id}' is not managed by the marketplace.` });
      return true;
    }
    try {
      const isLoaded = host.list().extensions.some((extension) => extension.id === id);
      if (isLoaded) await host.setEnabled(id, false);
      await uninstallManualPlugin({ id, extensionRoot, markerRoot });
      await host.discover();
      await input.onPluginsChanged?.();
      sendJson(response, 200, { removed: true });
    } catch (error) {
      sendJson(response, error instanceof ManualPluginStoreError ? error.statusCode : 404, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }
  if (method !== "POST" || !toggleMatch) return false;

  const body = await readJson(request);
  if (typeof body.enabled !== "boolean") {
    sendJson(response, 400, { error: "enabled must be a boolean." });
    return true;
  }

  const id = decodeURIComponent(toggleMatch[1]!);
  try {
    const extension = await host.setEnabled(id, body.enabled);
    await input.onPluginsChanged?.();
    sendJson(response, extension.state === "failed" ? 422 : 200, { extension });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendJson(response, message.includes("was not found") ? 404 : 500, { error: message });
  }
  return true;
}

async function sendSnapshot(
  response: ServerResponse,
  host: ExtensionHost,
  markerRoot: string,
): Promise<void> {
  const snapshot = host.list();
  const managedIds = new Set((await listManualPlugins(markerRoot)).map((item) => item.id));
  sendJson(response, 200, {
    extensions: snapshot.extensions.map((extension) => {
      const { path: _path, ...publicExtension } = extension;
      return { ...publicExtension, managed: managedIds.has(extension.id) };
    }),
    errors: snapshot.errors,
  });
}
