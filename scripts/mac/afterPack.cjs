const { chmodSync, copyFileSync, existsSync, mkdirSync, statSync } = require("node:fs");
const { dirname, join } = require("node:path");

// node-pty locates spawn-helper beside the first native module it can load.
// Ensure the helper survives packaging with executable permissions before signing.
function ensurePtyHelper(appDirectory, arch, sourceDirectory) {
  const pty = join(appDirectory, "node_modules", "node-pty");
  const candidates = ["build/Release", "build/Debug", `prebuilds/darwin-${arch}`];
  const modules = candidates.filter((candidate) => existsSync(join(pty, candidate, "pty.node")));
  if (!modules.length) throw new Error("Packaged macOS node-pty native module is missing.");
  for (const candidate of modules) {
    const helper = join(pty, candidate, "spawn-helper");
    if (!existsSync(helper)) {
      const source = [join(pty, `prebuilds/darwin-${arch}`, "spawn-helper"),
        join(sourceDirectory, `prebuilds/darwin-${arch}`, "spawn-helper")].find(existsSync);
      if (!source) throw new Error("macOS node-pty spawn-helper is missing.");
      mkdirSync(dirname(helper), { recursive: true });
      copyFileSync(source, helper);
    }
    chmodSync(helper, statSync(helper).mode | 0o111);
  }
}

async function afterPack(context) {
  if (context.electronPlatformName !== "darwin") return;
  const arch = { 1: "x64", 3: "arm64" }[context.arch];
  if (!arch) throw new Error(`Unsupported macOS package architecture: ${context.arch}`);
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources", "app");
  ensurePtyHelper(app, arch, dirname(require.resolve("node-pty/package.json")));
}

module.exports = afterPack;
module.exports.ensurePtyHelper = ensurePtyHelper;
