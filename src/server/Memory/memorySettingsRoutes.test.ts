import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntime } from "@vibeharness/sdk";
import {
  MemorySettingsServiceToken,
  memorySettings,
} from "../../kernel/context/Memory/memorySettings.js";
import { handleMemorySettingsRoutes, readMemorySettings } from "./memorySettingsRoutes.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

function createRequest(method: string, body?: unknown): IncomingMessage {
  const request = Readable.from(body === undefined ? [] : [JSON.stringify(body)]) as IncomingMessage;
  request.method = method;
  return request;
}

async function callRoute(input: {
  runtime: Awaited<ReturnType<typeof createRuntime>>;
  settingsPath: string;
  method: string;
  body?: unknown;
}) {
  let status = 0;
  let responseBody = "";
  const response = {
    writeHead(statusCode: number) { status = statusCode; return this; },
    end(body?: string) { responseBody = body ?? ""; return this; },
  } as unknown as ServerResponse;
  const handled = await handleMemorySettingsRoutes({
    request: createRequest(input.method, input.body),
    response,
    pathname: "/api/memory/settings",
    runtime: input.runtime,
    settingsPath: input.settingsPath,
  });
  return { handled, status, body: responseBody ? JSON.parse(responseBody) as unknown : undefined };
}

test("memory settings routes validate, persist, and restore host settings", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-memory-settings-api-"));
  temporaryDirectories.push(root);
  const settingsPath = join(root, "config", "VibeHarness", "memory.json");
  const runtime = await createRuntime({
    plugins: [{ plugin: memorySettings, config: {} }],
  });

  try {
    expect(await readMemorySettings(settingsPath)).toEqual({ enabled: true, autoExtract: true });
    const initial = await callRoute({ runtime, settingsPath, method: "GET" });
    expect(initial).toEqual({
      handled: true,
      status: 200,
      body: { enabled: true, autoExtract: true },
    });

    const invalid = await callRoute({
      runtime,
      settingsPath,
      method: "POST",
      body: { enabled: false, autoExtract: "no" },
    });
    expect(invalid.status).toBe(400);
    expect(runtime.get(MemorySettingsServiceToken).getSettings()).toEqual({
      enabled: true,
      autoExtract: true,
    });

    const saved = await callRoute({
      runtime,
      settingsPath,
      method: "POST",
      body: { enabled: false, autoExtract: false },
    });
    expect(saved).toEqual({
      handled: true,
      status: 200,
      body: { enabled: false, autoExtract: false },
    });
    expect(runtime.get(MemorySettingsServiceToken).getSettings()).toEqual({
      enabled: false,
      autoExtract: false,
    });
    expect(JSON.parse(await readFile(settingsPath, "utf8"))).toEqual({
      enabled: false,
      autoExtract: false,
    });
    expect(await readMemorySettings(settingsPath)).toEqual({
      enabled: false,
      autoExtract: false,
    });
  } finally {
    await runtime.dispose();
  }
});

test("unreadable or malformed settings do not re-enable saved context", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-memory-settings-invalid-"));
  temporaryDirectories.push(root);
  const settingsPath = join(root, "memory.json");
  expect(await readMemorySettings(settingsPath)).toEqual({ enabled: true, autoExtract: true });
  await writeFile(settingsPath, "{ incomplete");
  expect(await readMemorySettings(settingsPath)).toEqual({ enabled: false, autoExtract: false });
  await writeFile(settingsPath, JSON.stringify({ enabled: false, autoExtract: "true" }));
  expect(await readMemorySettings(settingsPath)).toEqual({ enabled: false, autoExtract: false });
  expect(await readMemorySettings(root)).toEqual({ enabled: false, autoExtract: false });
});

test("memory setting changes are visible to every runtime sharing the settings file", async () => {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-memory-settings-shared-"));
  temporaryDirectories.push(root);
  const settingsPath = join(root, "memory.json");
  const initialSettings = await readMemorySettings(settingsPath);
  const runtimeA = await createRuntime({
    plugins: [{ plugin: memorySettings, config: initialSettings }],
  });
  const runtimeB = await createRuntime({
    plugins: [{ plugin: memorySettings, config: initialSettings }],
  });

  try {
    const saved = await callRoute({
      runtime: runtimeB,
      settingsPath,
      method: "POST",
      body: { enabled: false, autoExtract: false },
    });
    expect(saved.body).toEqual({ enabled: false, autoExtract: false });

    const readFromOtherRuntime = await callRoute({ runtime: runtimeA, settingsPath, method: "GET" });
    expect(readFromOtherRuntime.body).toEqual({ enabled: false, autoExtract: false });
  } finally {
    await runtimeA.dispose();
    await runtimeB.dispose();
  }
});
