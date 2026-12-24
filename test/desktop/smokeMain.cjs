// Start the production desktop with an isolated profile for Electron smoke tests.
const { app, shell } = require("electron");
const { mkdirSync } = require("node:fs");
const path = require("node:path");

const root = process.env.VIBEHARNESS_SMOKE_ROOT;
if (!root) throw new Error("VIBEHARNESS_SMOKE_ROOT is required.");
if (path.resolve(process.env.VIBEHARNESS_HOME || "") !== path.join(root, "data")) {
  throw new Error("Desktop smoke requires an isolated VIBEHARNESS_HOME.");
}
// Never import real legacy data into a test profile. Keep this override in the
// test entry point so production migration behavior remains unchanged.
const migration = require("../../src/client/desktop/Workspace/dataMigration.cjs");
migration.migrateLegacyDataOnce = async () => ({ migrated: false, reason: "already-migrated" });
migration.copyDirectoryWithoutOverwriting = async () => true;
// A smoke test must never launch the user's external browser.
shell.openExternal = async () => undefined;
for (const name of ["appData", "userData"]) {
  mkdirSync(path.join(root, name), { recursive: true });
  app.setPath(name, path.join(root, name));
}
app.commandLine.appendSwitch("remote-debugging-port", process.env.VIBEHARNESS_SMOKE_PORT);
if (process.env.VIBEHARNESS_SMOKE_OAUTH_URL) {
  // Keep the production desktop bridge and server routes, substituting only the
  // external browser and provider endpoints in this isolated smoke process.
  const browserHost = require("../../src/client/desktop/Browser/browserHost.cjs");
  const createBrowserHost = browserHost.createBrowserHostController;
  browserHost.createBrowserHostController = (options) => createBrowserHost({
    ...options,
    openExternal: async (url) => {
      const response = await fetch(new URL("/handoff", process.env.VIBEHARNESS_SMOKE_OAUTH_URL), {
        method: "POST", body: JSON.stringify({ url }),
      });
      if (!response.ok) throw new Error("Smoke browser handoff failed.");
    },
  });
  const childProcess = require("node:child_process");
  const spawn = childProcess.spawn;
  childProcess.spawn = (command, args, options) => {
    if (args?.length === 1 && /[\\/]src[\\/]server[\\/]server\.ts$/.test(args[0])) {
      return spawn(command, ["--preload", path.join(__dirname, "oauthSmokePreload.ts"), ...args], options);
    }
    return spawn(command, args, options);
  };
}
require("../../src/client/desktop/main.cjs");
