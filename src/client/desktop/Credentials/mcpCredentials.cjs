const { createCipheriv, createDecipheriv, randomBytes } = require("node:crypto");
const { mkdir, readFile, rename, rm, unlink, writeFile } = require("node:fs/promises");
const { dirname } = require("node:path");

const RESERVED_MCP_ENV_NAMES = new Set([
  "PATH", "PATHEXT", "HOME", "USERPROFILE", "SYSTEMROOT", "WINDIR", "COMSPEC",
  "TMP", "TEMP", "APPDATA", "LOCALAPPDATA", "NODE_OPTIONS", "ELECTRON_RUN_AS_NODE",
  "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "BASH_ENV", "ENV",
]);

async function readMcpCredentials(filePath, keyValue) {
  let envelope;
  try {
    envelope = await readFile(filePath, "utf8");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return {};
    throw error;
  }
  const value = JSON.parse(decrypt(envelope, keyValue));
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([name, secret]) =>
    isMcpCredentialName(name) && typeof secret === "string" && secret.length > 0,
  ));
}

async function readMcpCredentialsForStartup(filePath, keyValue, logger = console) {
  try {
    return await readMcpCredentials(filePath, keyValue);
  } catch (error) {
    logger.warn(
      "Saved MCP credentials could not be unlocked. Starting VibeHarness without those credentials and preserving the encrypted file.",
      error,
    );
    return {};
  }
}

async function updateMcpCredentials(filePath, updates, keyValue) {
  if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
    throw new TypeError("MCP credentials must be an object.");
  }
  for (const [name, value] of Object.entries(updates)) {
    if (!isMcpCredentialName(name)) throw new TypeError(`Unsupported MCP credential '${name}'.`);
    if (value !== null && (typeof value !== "string" || !value.trim() || value.length > 10_000)) {
      throw new TypeError(`Invalid MCP credential '${name}'.`);
    }
  }

  const credentials = await readMcpCredentials(filePath, keyValue);
  for (const [name, value] of Object.entries(updates)) {
    if (value === null) delete credentials[name];
    else credentials[name] = value.trim();
  }
  if (Object.keys(credentials).length === 0) {
    await unlink(filePath).catch((error) => {
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
    });
    return;
  }

  const temporaryPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await mkdir(dirname(filePath), { recursive: true });
  try {
    await writeFile(temporaryPath, encrypt(JSON.stringify(credentials), keyValue), {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporaryPath, filePath);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

function isMcpCredentialName(name) {
  return /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)
    && !RESERVED_MCP_ENV_NAMES.has(name.toUpperCase())
    && !name.toUpperCase().startsWith("VIBEHARNESS_");
}

function encrypt(value, keyValue) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", credentialsKey(keyValue), nonce);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

function decrypt(envelope, keyValue) {
  const [version, nonce, tag, encrypted] = envelope.split(".");
  if (version !== "v1" || !nonce || !tag || !encrypted) {
    throw new Error("Saved MCP credentials contain an invalid encrypted envelope.");
  }
  const decipher = createDecipheriv("aes-256-gcm", credentialsKey(keyValue), Buffer.from(nonce, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]).toString("utf8");
}

function credentialsKey(value) {
  if (typeof value !== "string" || !/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error("Secure credential storage is unavailable. Restart VibeHarness after unlocking system credential storage.");
  }
  return Buffer.from(value, "hex");
}

module.exports = { isMcpCredentialName, readMcpCredentials, readMcpCredentialsForStartup, updateMcpCredentials };
