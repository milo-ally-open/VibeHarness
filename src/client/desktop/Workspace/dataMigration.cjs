const { cp, mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const path = require("node:path");

const SKIPPED_CACHE_PATTERN = /(?:^|[\\/])(?:Cache|Code Cache|GPUCache|DawnGraphiteCache|DawnWebGPUCache|Service Worker|Shared Dictionary|VideoDecodeStats|Crashpad|blob_storage|IndexedDB|Local Storage|Session Storage|Partitions)(?:[\\/]|$)/i;

async function copyDirectoryWithoutOverwriting(source, destination, options = {}) {
  try {
    await cp(source, destination, {
      recursive: true,
      force: false,
      errorOnExist: false,
      filter: (sourcePath) => !SKIPPED_CACHE_PATTERN.test(sourcePath),
      ...options,
    });
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return true;
    console.warn(`Could not copy existing VibeHarness data from '${source}': ${error.message}`);
    return false;
  }
}

async function migrateLegacyDataOnce(source, destination, markerPath) {
  try {
    await readFile(markerPath, "utf8");
    return { migrated: false, reason: "already-migrated" };
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  let sourceStat;
  try {
    sourceStat = await stat(source);
  } catch (error) {
    if (error?.code === "ENOENT") return { migrated: false, reason: "source-missing" };
    throw error;
  }
  if (!sourceStat.isDirectory()) return { migrated: false, reason: "source-not-directory" };

  await mkdir(path.dirname(destination), { recursive: true });
  let destinationHasData = false;
  try {
    destinationHasData = (await readdir(destination)).length > 0;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  // The writable store may already be authoritative. Copying old source data
  // into it on every launch resurrects sessions that the user deleted.
  if (!destinationHasData) {
    const staging = `${destination}.migration-${randomUUID()}`;
    try {
      await cp(source, staging, {
        recursive: true,
        force: false,
        errorOnExist: true,
        filter: (sourcePath) => !/(?:^|[\\/])(?:Cache|Code Cache|GPUCache|DawnGraphiteCache)(?:[\\/]|$)/i.test(sourcePath),
      });
      try {
        // On Windows rename cannot replace an existing empty directory. The
        // destination is known empty from the check above, so remove only that
        // empty shell before the atomic rename. If another instance has since
        // populated it, rmdir fails and the populated store remains untouched.
        try { await rmdir(destination); }
        catch (error) {
          if (error?.code !== "ENOENT" && error?.code !== "ENOTEMPTY" && error?.code !== "EEXIST") throw error;
        }
        await rename(staging, destination);
      } catch (error) {
        // Another app instance may have completed a migration after our initial
        // empty-store check. Never replace its now-authoritative destination.
        let appeared = false;
        try { appeared = (await readdir(destination)).length > 0; }
        catch (readError) {
          if (readError?.code !== "ENOENT") throw readError;
        }
        if (!appeared) throw error;
        destinationHasData = true;
      }
    } catch (error) {
      console.warn(`Could not copy existing VibeHarness data from '${source}': ${error.message}`);
      return { migrated: false, reason: "copy-failed" };
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  try {
    await writeFile(markerPath, JSON.stringify({
      completedAt: new Date().toISOString(),
      action: destinationHasData ? "kept-existing-destination" : "copied-legacy-data",
    }), { flag: "wx" });
  } catch (error) {
    // Multiple desktop instances can race the first migration. The marker is
    // create-only, so EEXIST means another instance committed the same one-time
    // decision; it must not turn a successful launch into an unhandled error.
    if (error?.code === "EEXIST") return { migrated: false, reason: "already-migrated" };
    throw error;
  }
  return { migrated: !destinationHasData, reason: destinationHasData ? "destination-already-populated" : "copied" };
}

function shouldImportLegacyCache(options) {
  if (options.cacheMigrationDecided || !options.legacyCacheExists) return false;
  return ["source-missing", "source-not-directory"].includes(options.primaryMigrationReason)
    && !options.destinationHasData;
}

module.exports = { copyDirectoryWithoutOverwriting, migrateLegacyDataOnce, shouldImportLegacyCache };
