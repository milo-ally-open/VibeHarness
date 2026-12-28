import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true }),
  ));
});

async function createFixture() {
  const root = await mkdtemp(join(tmpdir(), "vibeharness-data-migration-"));
  temporaryDirectories.push(root);
  return {
    source: join(root, "legacy"),
    destination: join(root, "current"),
    marker: join(root, "migration.json"),
  };
}

test("does not restore deleted legacy sessions into an already populated writable store", async () => {
  const { source, destination, marker } = await createFixture();
  await mkdir(source, { recursive: true });
  await mkdir(destination, { recursive: true });
  await writeFile(join(source, "deleted-session.json"), "old");
  await writeFile(join(destination, "kept-session.json"), "current");

  const { migrateLegacyDataOnce } = require("./dataMigration.cjs") as {
    migrateLegacyDataOnce: (source: string, destination: string, marker: string) => Promise<{ reason: string }>;
  };
  const first = await migrateLegacyDataOnce(source, destination, marker);
  const second = await migrateLegacyDataOnce(source, destination, marker);

  expect(first.reason).toBe("destination-already-populated");
  expect(second.reason).toBe("already-migrated");
  await expect(readFile(join(destination, "deleted-session.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(join(destination, "kept-session.json"), "utf8")).toBe("current");
});

test("copies legacy data once when the writable store is empty", async () => {
  const { source, destination, marker } = await createFixture();
  await mkdir(source, { recursive: true });
  await writeFile(join(source, "legacy-session.json"), "legacy");

  const { migrateLegacyDataOnce } = require("./dataMigration.cjs") as {
    migrateLegacyDataOnce: (source: string, destination: string, marker: string) => Promise<{ reason: string }>;
  };
  const first = await migrateLegacyDataOnce(source, destination, marker);
  await writeFile(join(source, "later-session.json"), "must-not-copy-again");
  const second = await migrateLegacyDataOnce(source, destination, marker);

  expect(first.reason).toBe("copied");
  expect(second.reason).toBe("already-migrated");
  expect(await readFile(join(destination, "legacy-session.json"), "utf8")).toBe("legacy");
  await expect(readFile(join(destination, "later-session.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
});

test("atomically copies legacy data when the writable destination already exists but is empty", async () => {
  const { source, destination, marker } = await createFixture();
  await mkdir(source, { recursive: true });
  await mkdir(destination, { recursive: true });
  await writeFile(join(source, "legacy-session.json"), "legacy");

  const { migrateLegacyDataOnce } = require("./dataMigration.cjs") as {
    migrateLegacyDataOnce: (source: string, destination: string, marker: string) => Promise<{ reason: string }>;
  };
  const result = await migrateLegacyDataOnce(source, destination, marker);

  expect(result.reason).toBe("copied");
  expect(await readFile(join(destination, "legacy-session.json"), "utf8")).toBe("legacy");
});

test("does not mark a missing legacy store migrated, so a later available source can be copied", async () => {
  const { source, destination, marker } = await createFixture();
  const { migrateLegacyDataOnce } = require("./dataMigration.cjs") as {
    migrateLegacyDataOnce: (source: string, destination: string, marker: string) => Promise<{ reason: string }>;
  };

  const first = await migrateLegacyDataOnce(source, destination, marker);
  await mkdir(source, { recursive: true });
  await writeFile(join(source, "legacy-session.json"), "legacy");
  const second = await migrateLegacyDataOnce(source, destination, marker);

  expect(first.reason).toBe("source-missing");
  expect(second.reason).toBe("copied");
  expect(await readFile(join(destination, "legacy-session.json"), "utf8")).toBe("legacy");
});

test("concurrent first launches do not fail when they race the migration marker", async () => {
  const { source, destination, marker } = await createFixture();
  await mkdir(source, { recursive: true });
  await writeFile(join(source, "legacy-session.json"), "legacy");

  const { migrateLegacyDataOnce } = require("./dataMigration.cjs") as {
    migrateLegacyDataOnce: (source: string, destination: string, marker: string) => Promise<{ reason: string }>;
  };
  const results = await Promise.all([
    migrateLegacyDataOnce(source, destination, marker),
    migrateLegacyDataOnce(source, destination, marker),
  ]);

  expect(results.every((result) => ["copied", "destination-already-populated", "already-migrated"].includes(result.reason))).toBe(true);
  expect(await readFile(join(destination, "legacy-session.json"), "utf8")).toBe("legacy");
  expect(JSON.parse(await readFile(marker, "utf8"))).toHaveProperty("action");
});

test("does not import legacy cache after primary data was copied", () => {
  const { shouldImportLegacyCache } = require("./dataMigration.cjs") as {
    shouldImportLegacyCache(options: {
      primaryMigrationReason: string;
      destinationHasData: boolean;
      legacyCacheExists: boolean;
      cacheMigrationDecided: boolean;
    }): boolean;
  };

  expect(shouldImportLegacyCache({
    primaryMigrationReason: "copied",
    destinationHasData: true,
    legacyCacheExists: true,
    cacheMigrationDecided: false,
  })).toBe(false);
  expect(shouldImportLegacyCache({
    primaryMigrationReason: "source-missing",
    destinationHasData: false,
    legacyCacheExists: true,
    cacheMigrationDecided: false,
  })).toBe(true);
});
