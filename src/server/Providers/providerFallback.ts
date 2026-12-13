import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import type { ModelFallbackPolicy } from "@vibeharness/model";
import { readJson, sendJson } from "../Http/module.js";

export async function handleProviderFallbackRoute(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly settingsPath: string;
  readonly policy: ModelFallbackPolicy;
}): Promise<boolean> {
  const { request, response, pathname, settingsPath, policy } = input;
  if (pathname !== "/api/provider-fallback") return false;

  if (request.method === "GET") {
    sendJson(response, 200, { enabled: policy.enabled() });
    return true;
  }
  if (request.method !== "PUT") return false;

  const body = await readJson(request);
  if (typeof body.enabled !== "boolean") {
    sendJson(response, 400, { error: "enabled must be a boolean." });
    return true;
  }
  if (!policy.setEnabled) {
    sendJson(response, 503, { error: "Provider fallback cannot be changed at runtime." });
    return true;
  }

  await writeProviderFallbackSetting(settingsPath, body.enabled);
  policy.setEnabled(body.enabled);
  sendJson(response, 200, { enabled: policy.enabled() });
  return true;
}

export async function readProviderFallbackSetting(
  path: string,
  defaultValue: boolean,
): Promise<boolean> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    if (typeof value === "object" && value !== null && "enabled" in value
      && typeof value.enabled === "boolean") {
      return value.enabled;
    }
  } catch (error) {
    if (!isMissingFile(error)) return defaultValue;
  }
  return defaultValue;
}

export async function writeProviderFallbackSetting(
  path: string,
  enabled: boolean,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, JSON.stringify({ enabled }, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporaryPath, path);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
