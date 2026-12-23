import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ModelProvider } from "@vibeharness/sdk";

export type BuiltInAuthMode = "oauth" | "api_key" | "env" | "none";
export type ReasoningSummaryMode = "none" | "auto" | "concise" | "detailed";

export interface BuiltInAccountProfile {
  readonly connected: boolean;
  readonly authMode: BuiltInAuthMode;
  readonly hasApiKey: boolean;
  readonly supportsOAuth: boolean;
  readonly email?: string;
  readonly reasoningEffort?: string;
  readonly reasoningSummary?: ReasoningSummaryMode;
}

export interface BuiltInManagedProvider extends ModelProvider {
  getProfile(): Promise<BuiltInAccountProfile | undefined>;
  setApiKey(apiKey: string): Promise<BuiltInAccountProfile>;
  clearApiKey(): Promise<BuiltInAccountProfile | undefined>;
  updateReasoningSettings(settings: {
    reasoningEffort: string;
    reasoningSummary?: ReasoningSummaryMode;
  }): Promise<BuiltInAccountProfile>;
  signIn?(): Promise<BuiltInAccountProfile>;
  signOut?(): Promise<void>;
}

/** AES-256-GCM encrypted JSON store shared by all built-in provider adapters. */
export class EncryptedJsonStore<T> {
  constructor(
    readonly filePath: string,
    private readonly providerLabel: string,
    private readonly versioned = true,
  ) {}

  async read(): Promise<T | undefined> {
    try {
      const encrypted = await readFile(this.filePath, "utf8");
      const parts = encrypted.split(".");
      const [encodedNonce, encodedTag, encodedCiphertext] = this.versioned && parts.length === 4 && parts[0] === "v1"
        ? [parts[1], parts[2], parts[3]]
        : parts.length === 3
          ? [parts[0], parts[1], parts[2]]
          : [undefined, undefined, undefined];
      if (!encodedNonce || !encodedTag || !encodedCiphertext) {
        throw new Error(`${this.providerLabel} credential file has an invalid encrypted envelope.`);
      }
      const decipher = createDecipheriv("aes-256-gcm", this.#key(), Buffer.from(encodedNonce, "base64url"));
      decipher.setAuthTag(Buffer.from(encodedTag, "base64url"));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(encodedCiphertext, "base64url")),
        decipher.final(),
      ]).toString("utf8");
      return JSON.parse(plaintext) as T;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
  }

  async write(value: T): Promise<void> {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key(), nonce);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    const prefix = this.versioned ? ["v1"] : [];
    const envelope = [...prefix, nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
    await mkdir(dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tempPath, envelope, { encoding: "utf8", mode: 0o600 });
    await rename(tempPath, this.filePath);
  }

  async clear(): Promise<void> {
    try {
      await unlink(this.filePath);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  }

  #key(): Buffer {
    const value = process.env.VIBEHARNESS_CREDENTIALS_KEY;
    if (!value || !/^[0-9a-fA-F]{64}$/.test(value)) {
      throw new Error(`Set VIBEHARNESS_CREDENTIALS_KEY to a 32-byte hex key to encrypt ${this.providerLabel} credentials.`);
    }
    return Buffer.from(value, "hex");
  }
}
