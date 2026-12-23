import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";

const modelSchema = z.object({
  id: z.string().trim().min(1).max(200),
  displayName: z.string().trim().min(1).max(200).optional(),
  contextWindow: z.number().int().positive().max(10_000_000).default(128_000),
  maxOutputTokens: z.number().int().positive().max(10_000_000).optional(),
  vision: z.boolean().optional(),
  reasoningEffort: z.string().trim().min(1).max(50).optional(),
  reasoningEfforts: z.array(z.object({
    value: z.string().trim().min(1).max(50),
    label: z.string().trim().min(1).max(80).optional(),
  }).strict()).min(1).max(32).optional(),
  recommendedReasoningEffort: z.string().trim().min(1).max(50).optional(),
  reasoningSummary: z.enum(["none", "auto", "concise", "detailed"]).optional(),
  enabled: z.boolean().default(true),
});

const httpUrlSchema = z.string()
  .trim()
  .url()
  .refine((value) => value.startsWith("http://") || value.startsWith("https://"), {
    message: "Only HTTP and HTTPS model endpoints are supported.",
  });

const profileSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  name: z.string().trim().min(1).max(100),
  baseUrl: httpUrlSchema,
  apiFormat: z.enum(["openai-responses", "anthropic-messages"]).default("openai-responses"),
  apiKey: z.string().max(4_000).optional(),
  reasoningEffort: z.string().trim().min(1).max(50).optional(),
  reasoningSummary: z.enum(["none", "auto", "concise", "detailed"]).optional(),
  models: z.array(modelSchema).min(1).max(200),
});

const profilesSchema = z.array(profileSchema).max(100);

export type ConfiguredProviderModel = z.infer<typeof modelSchema>;
export type ConfiguredProvider = z.infer<typeof profileSchema>;
export type ConfiguredProviderInput = z.input<typeof profileSchema>;

export function parseConfiguredProvider(value: unknown): ConfiguredProviderInput {
  return profileSchema.parse(value);
}

function settingsPath(): string {
  const configRoot = process.env.VIBEHARNESS_CONFIG_DIR
    ?? process.env.XDG_CONFIG_HOME
    ?? process.env.LOCALAPPDATA
    ?? join(homedir(), ".config");
  return join(resolve(configRoot), "VibeHarness", "providers.json");
}

export async function readProviderSettings(): Promise<ConfiguredProvider[]> {
  let content: string;
  try {
    content = await readFile(settingsPath(), "utf8");
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }
  return profilesSchema.parse(JSON.parse(decrypt(content)));
}

export async function saveProviderSettings(input: ConfiguredProviderInput): Promise<ConfiguredProvider> {
  const current = await readProviderSettings();
  const previous = current.find((provider) => provider.id === input.id);
  const candidate = profileSchema.parse({
    ...input,
    ...(input.apiKey ? {} : previous?.apiKey ? { apiKey: previous.apiKey } : {}),
  });
  const next = current.filter((provider) => provider.id !== candidate.id);
  next.push(candidate);
  await writeProviderSettings(next);
  return candidate;
}

export async function deleteProviderSettings(id: string): Promise<boolean> {
  const current = await readProviderSettings();
  const next = current.filter((provider) => provider.id !== id);
  if (next.length === current.length) return false;
  await writeProviderSettings(next);
  return true;
}

export function createProviderId(): string {
  return `custom-${randomUUID()}`;
}

async function writeProviderSettings(providers: ConfiguredProvider[]): Promise<void> {
  const target = settingsPath();
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const encrypted = encrypt(JSON.stringify(profilesSchema.parse(providers), null, 2));
    await writeFile(temporary, encrypted, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

function encrypt(plaintext: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", credentialsKey(), nonce);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    nonce.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

function decrypt(envelope: string): string {
  const [version, nonce, tag, ciphertext] = envelope.split(".");
  if (version !== "v1" || !nonce || !tag || !ciphertext) {
    throw new Error("Provider settings contain an invalid encrypted envelope.");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    credentialsKey(),
    Buffer.from(nonce, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

function credentialsKey(): Buffer {
  const value = process.env.VIBEHARNESS_CREDENTIALS_KEY;
  if (!value || !/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(
      "Set VIBEHARNESS_CREDENTIALS_KEY to a 32-byte hex key to encrypt provider settings.",
    );
  }
  return Buffer.from(value, "hex");
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
