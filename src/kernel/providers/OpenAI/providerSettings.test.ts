import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deleteProviderSettings,
  parseConfiguredProvider,
  readProviderSettings,
  saveProviderSettings,
} from "./providerSettings.js";

const previousConfigDirectory = process.env.VIBEHARNESS_CONFIG_DIR;
const previousCredentialsKey = process.env.VIBEHARNESS_CREDENTIALS_KEY;
let configDirectory = "";

beforeAll(async () => {
  configDirectory = await mkdtemp(join(tmpdir(), "vibeharness-provider-settings-"));
  process.env.VIBEHARNESS_CONFIG_DIR = configDirectory;
  process.env.VIBEHARNESS_CREDENTIALS_KEY = "a".repeat(64);
});

afterAll(async () => {
  if (previousConfigDirectory === undefined) delete process.env.VIBEHARNESS_CONFIG_DIR;
  else process.env.VIBEHARNESS_CONFIG_DIR = previousConfigDirectory;
  if (previousCredentialsKey === undefined) delete process.env.VIBEHARNESS_CREDENTIALS_KEY;
  else process.env.VIBEHARNESS_CREDENTIALS_KEY = previousCredentialsKey;
  if (configDirectory) await rm(configDirectory, { recursive: true, force: true });
});

test("provider profiles encrypt saved credentials and preserve them when metadata is edited", async () => {
  const candidate = parseConfiguredProvider({
    id: "custom-test-provider",
    name: "Example API",
    baseUrl: "https://api.example.invalid/v1",
    apiKey: "first-secret",
    models: [{ id: "model-a", displayName: "Model A", maxOutputTokens: 16_384 }],
  });
  const saved = await saveProviderSettings(candidate);

  expect(saved.apiKey).toBe("first-secret");
  expect(saved.models[0]).toMatchObject({
    id: "model-a",
    enabled: true,
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
  });
  expect(saved.apiFormat).toBe("openai-responses");
  const persisted = await readFile(join(configDirectory, "VibeHarness", "providers.json"), "utf8");
  expect(persisted.startsWith("v1.")).toBe(true);
  expect(persisted).not.toContain("first-secret");

  const edited = parseConfiguredProvider({
    ...candidate,
    name: "Renamed API",
    apiKey: "",
  });
  await saveProviderSettings(edited);
  const profiles = await readProviderSettings();
  expect(profiles).toHaveLength(1);
  expect(profiles[0]).toMatchObject({
    id: "custom-test-provider",
    name: "Renamed API",
    apiKey: "first-secret",
  });
  expect(await deleteProviderSettings("custom-test-provider")).toBe(true);
  expect(await readProviderSettings()).toEqual([]);
});

test("provider profile validation rejects non-HTTP URLs and empty model lists", () => {
  expect(() => parseConfiguredProvider({
    id: "custom-invalid",
    name: "Invalid",
    baseUrl: "file:///tmp/api",
    models: [{ id: "model-a" }],
  })).toThrow();
  expect(() => parseConfiguredProvider({
    id: "custom-invalid",
    name: "Invalid",
    baseUrl: "https://api.example.invalid/v1",
    models: [],
  })).toThrow();
});

test("provider model profiles retain their explicit vision capability", () => {
  const provider = parseConfiguredProvider({
    id: "vision-provider",
    name: "Vision API",
    baseUrl: "https://api.example.invalid/v1",
    models: [{ id: "vision-model", vision: true }],
  });

  expect(provider.models[0]?.vision).toBe(true);
});

test("provider profiles preserve reasoning effort and summary settings", () => {
  const provider = parseConfiguredProvider({
    id: "reasoning-provider",
    name: "Reasoning API",
    baseUrl: "https://api.example.invalid/v1",
    reasoningEffort: "high",
    reasoningSummary: "concise",
    models: [{ id: "reasoning-model", reasoningEffort: "medium" }],
  });

  expect(provider.reasoningEffort).toBe("high");
  expect(provider.reasoningSummary).toBe("concise");
  expect(provider.models[0]?.reasoningEffort).toBe("medium");
});

test("provider profiles retain the selected API format", () => {
  const provider = parseConfiguredProvider({
    id: "anthropic-provider",
    name: "Anthropic-compatible API",
    apiFormat: "anthropic-messages",
    baseUrl: "https://api.example.invalid",
    models: [{ id: "model-a" }],
  });

  expect(provider.apiFormat).toBe("anthropic-messages");
});
