function createPlatformDriver(platform = process.platform, options = {}) {
  switch (platform) {
    case "win32": {
      const { createWindowsDriver } = require("./windowsDriver.cjs");
      return createWindowsDriver(options);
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
