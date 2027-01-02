const { randomBytes } = require("node:crypto");
const { mkdir, readFile, rename, rm, writeFile } = require("node:fs/promises");
const { dirname } = require("node:path");

async function ensureCredentialsKey(options) {
  const environment = options.environment || process.env;
  if (environment.VIBEHARNESS_CREDENTIALS_KEY) {
    return environment.VIBEHARNESS_CREDENTIALS_KEY;
  }

  const { safeStorage, keyPath } = options;
  const wait = options.wait || ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const retryDelays = options.retryDelays || [100, 250, 500];
  let available = false;
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    try {
      if (await safeStorage.isAsyncEncryptionAvailable()) {
        available = true;
        break;
      }
    } catch (error) {
      if (attempt === retryDelays.length) throw error;
    }
    if (attempt < retryDelays.length) await wait(retryDelays[attempt]);
  }
  if (!available) {
    throw new Error(
      "Secure credential storage is unavailable. Unlock the system keychain or set VIBEHARNESS_CREDENTIALS_KEY.",
    );
  }
  if ((options.platform || process.platform) === "linux"
    && safeStorage.getSelectedStorageBackend?.() === "basic_text") {
    throw new Error(
      "A secure Linux keyring is unavailable. Configure a system keyring or set VIBEHARNESS_CREDENTIALS_KEY.",
    );
  }

  let key;
  try {
    const encrypted = await readFile(keyPath);
    key = (await safeStorage.decryptStringAsync(encrypted)).result;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      key = randomBytes(32).toString("hex");
      await mkdir(dirname(keyPath), { recursive: true });
      const temporaryPath = `${keyPath}.${process.pid}.tmp`;
      try {
        const encrypted = await safeStorage.encryptStringAsync(key);
        await writeFile(temporaryPath, encrypted, { mode: 0o600 });
        await rename(temporaryPath, keyPath);
      } finally {
        await rm(temporaryPath, { force: true });
      }
    } else {
      throw new Error("Could not unlock the saved VibeHarness credential key.", { cause: error });
    }
  }

  if (!/^[\da-f]{64}$/i.test(key)) {
    throw new Error("The saved VibeHarness credential key is invalid.");
  }
  environment.VIBEHARNESS_CREDENTIALS_KEY = key;
  return key;
}

function createTrustedAgentEnvironment(hostEnvironment, serverOverrides) {
  const environment = { ...hostEnvironment, ...serverOverrides };
  if (hostEnvironment.VIBEHARNESS_CREDENTIALS_KEY) {
    environment.VIBEHARNESS_CREDENTIALS_KEY = hostEnvironment.VIBEHARNESS_CREDENTIALS_KEY;
  } else {
    delete environment.VIBEHARNESS_CREDENTIALS_KEY;
  }
  return environment;
}

module.exports = { createTrustedAgentEnvironment, ensureCredentialsKey };
