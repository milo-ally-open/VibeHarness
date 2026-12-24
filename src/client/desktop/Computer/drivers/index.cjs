function createPlatformDriver(platform = process.platform) {
  switch (platform) {
    case "win32": {
      const { createWindowsDriver } = require("./windowsDriver.cjs");
      return createWindowsDriver();
    }
    case "darwin": {
      const { createMacosDriver } = require("./macosDriver.cjs");
      return createMacosDriver();
    }
    case "linux": {
      const { createLinuxDriver } = require("./linuxDriver.cjs");
      return createLinuxDriver();
    }
    default:
      return {
        usesPhysicalCoords: false,
        async execute() {
          return { ok: false, error: `Unsupported platform for ComputerUse: ${platform}` };
        },
        dispose() {},
      };
  }
}

module.exports = { createPlatformDriver };
