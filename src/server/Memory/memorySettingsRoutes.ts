import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname } from "node:path";
import {
  DEFAULT_MEMORY_SETTINGS,
  MemorySettingsServiceToken,
  type MemorySettings,
} from "@vibeharness/agent";
import type { AgentRuntime } from "@vibeharness/sdk";
import { readJson, sendJson } from "../Http/module.js";

const UNREADABLE_MEMORY_SETTINGS: MemorySettings = Object.freeze({
  enabled: false,
  autoExtract: false,
});

export async function readMemorySettings(settingsPath: string): Promise<MemorySettings> {
  try {
    const parsed: unknown = JSON.parse(await readFile(settingsPath, "utf8"));
    if (isMemorySettings(parsed)) return { enabled: parsed.enabled, autoExtract: parsed.autoExtract };
  } catch (error) {
    // A new installation has no settings yet. An unreadable existing file
    // must not silently re-enable saved context after the user disabled it.
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return DEFAULT_MEMORY_SETTINGS;
    }
  }
  return UNREADABLE_MEMORY_SETTINGS;
}

export async function handleMemorySettingsRoutes(input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly pathname: string;
  readonly runtime: AgentRuntime;
  readonly settingsPath: string;
}): Promise<boolean> {
  const { request, response, pathname, runtime, settingsPath } = input;
  if (pathname !== "/api/memory/settings") return false;

  const service = runtime.get(MemorySettingsServiceToken);
  if (request.method === "GET") {
    const settings = await readMemorySettings(settingsPath);
    service.setSettings(settings);
    sendJson(response, 200, settings);
    return true;
  }
  if (request.method !== "POST") return false;

  const body = await readJson(request);
  if (typeof body.enabled !== "boolean" || typeof body.autoExtract !== "boolean") {
    sendJson(response, 400, { error: "enabled and autoExtract must be booleans." });
    return true;
  }

  const settings: MemorySettings = {
    enabled: body.enabled,
    autoExtract: body.autoExtract,
  };
  await mkdir(dirname(settingsPath), { recursive: true });
  const temporaryPath = `${settingsPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, JSON.stringify(settings, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporaryPath, settingsPath);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
  service.setSettings(settings);
  sendJson(response, 200, settings);
  return true;
}

function isMemorySettings(value: unknown): value is MemorySettings {
  return typeof value === "object"
    && value !== null
    && typeof (value as Record<string, unknown>).enabled === "boolean"
    && typeof (value as Record<string, unknown>).autoExtract === "boolean";
}
