import { afterEach, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { createTrustedAgentEnvironment, ensureCredentialsKey } = require("./credentialKey.cjs") as {
  createTrustedAgentEnvironment(
    hostEnvironment: Record<string, string | undefined>,
    serverOverrides: Record<string, string | undefined>,
  ): Record<string, string | undefined>;
  ensureCredentialsKey(options: {
    safeStorage: {
      isAsyncEncryptionAvailable(): Promise<boolean>;
      encryptStringAsync(value: string): Promise<Buffer>;
      decryptStringAsync(value: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
      getSelectedStorageBackend?(): string;
    };
    keyPath: string;
    platform?: string;
    environment?: Record<string, string | undefined>;
    retryDelays?: number[];
    wait?: (milliseconds: number) => Promise<void>;
  }): Promise<string>;
};

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

test("creates and reuses a system-protected credential key for the desktop host", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-credential-key-"));
  directories.push(directory);
  const keyPath = join(directory, "credential-key.enc");
  const environment: Record<string, string | undefined> = {};
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (value: string) => Buffer.from(
      Buffer.from(`protected:${value}`).toString("base64"),
    ),
    decryptStringAsync: async (value: Buffer) => ({
      result: Buffer.from(value.toString("utf8"), "base64").toString("utf8")
        .replace(/^protected:/, ""),
      shouldReEncrypt: false,
    }),
  };

  const firstKey = await ensureCredentialsKey({ safeStorage, keyPath, environment });
  const storedValue = await readFile(keyPath, "utf8");
  const secondEnvironment: Record<string, string | undefined> = {};
  const secondKey = await ensureCredentialsKey({
    safeStorage,
    keyPath,
    environment: secondEnvironment,
  });

  expect(firstKey).toMatch(/^[\da-f]{64}$/i);
  expect(secondKey).toBe(firstKey);
  expect(environment.VIBEHARNESS_CREDENTIALS_KEY).toBe(firstKey);
  expect(secondEnvironment.VIBEHARNESS_CREDENTIALS_KEY).toBe(firstKey);
  expect(storedValue).not.toContain(firstKey);
});

test("honors a host-provided key and fails clearly when secure storage is unavailable", async () => {
  const hostEnvironment = { VIBEHARNESS_CREDENTIALS_KEY: "a".repeat(64) };
  const key = await ensureCredentialsKey({
    safeStorage: {
      isAsyncEncryptionAvailable: async () => false,
      encryptStringAsync: async () => Buffer.alloc(0),
      decryptStringAsync: async () => ({ result: "", shouldReEncrypt: false }),
    },
    keyPath: "unused",
    environment: hostEnvironment,
  });
  expect(key).toBe(hostEnvironment.VIBEHARNESS_CREDENTIALS_KEY);

  await expect(ensureCredentialsKey({
    safeStorage: {
      isAsyncEncryptionAvailable: async () => false,
      encryptStringAsync: async () => Buffer.alloc(0),
      decryptStringAsync: async () => ({ result: "", shouldReEncrypt: false }),
    },
    keyPath: "unused",
    environment: {},
  })).rejects.toThrow("Secure credential storage is unavailable.");
});

test("retries a temporarily unavailable system credential store before creating the key", async () => {
  let availabilityChecks = 0;
  let waited = 0;
  const environment: Record<string, string | undefined> = {};
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => ++availabilityChecks >= 3,
    encryptStringAsync: async (value: string) => Buffer.from(`protected:${value}`),
    decryptStringAsync: async (value: Buffer) => ({
      result: value.toString("utf8").replace(/^protected:/, ""),
      shouldReEncrypt: false,
    }),
  };
  const directory = await mkdtemp(join(tmpdir(), "vibeharness-credential-key-retry-"));
  directories.push(directory);

  const key = await ensureCredentialsKey({
    safeStorage,
    keyPath: join(directory, "credential-key.enc"),
    environment,
    retryDelays: [10, 20, 30],
    wait: async (milliseconds) => { waited += milliseconds; },
  });

  expect(key).toMatch(/^[\da-f]{64}$/i);
  expect(availabilityChecks).toBe(3);
  expect(waited).toBe(30);
  expect(environment.VIBEHARNESS_CREDENTIALS_KEY).toBe(key);
});

test("refuses Electron's unprotected Linux fallback backend", async () => {
  await expect(ensureCredentialsKey({
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (value) => Buffer.from(value),
      decryptStringAsync: async (value) => ({ result: value.toString(), shouldReEncrypt: false }),
      getSelectedStorageBackend: () => "basic_text",
    },
    keyPath: "unused",
    platform: "linux",
    environment: {},
  })).rejects.toThrow("A secure Linux keyring is unavailable.");
});

test("trusted Agent environment keeps the host credential key after server setup", () => {
  const hostKey = "a".repeat(64);
  const environment = createTrustedAgentEnvironment({
    VIBEHARNESS_CREDENTIALS_KEY: hostKey,
    HOST: "inherited-host",
  }, {
    HOST: "127.0.0.1",
    VIBEHARNESS_CREDENTIALS_KEY: "wrong-override",
  });

  expect(environment).toEqual({
    VIBEHARNESS_CREDENTIALS_KEY: hostKey,
    HOST: "127.0.0.1",
  });
});
