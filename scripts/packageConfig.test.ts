import { expect, test } from "bun:test";
import { buildPackageConfig, resolveCurrentPackagePlatform } from "./packageConfig.js";

test("buildPackageConfig configures Windows NSIS with selectable installation directory", () => {
  const config = buildPackageConfig({
    projectRoot: "/repo",
    platform: "win",
  }) as Record<string, unknown>;

  expect(config.productName).toBe("VibeHarness");
  expect(config.asar).toBe(false);
  expect(config.win).toMatchObject({ target: ["nsis"] });
  expect(config.nsis).toMatchObject({
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
  });
});

test("buildPackageConfig supports optional MSI, Linux, and macOS targets", () => {
  const winMsi = buildPackageConfig({
    projectRoot: "/repo",
    platform: "win",
    includeMsi: true,
  }) as Record<string, unknown>;
  expect(winMsi.win).toMatchObject({ target: ["nsis", "msi"] });

  const linux = buildPackageConfig({
    projectRoot: "/repo",
    platform: "linux",
  }) as Record<string, unknown>;
  expect(linux.linux).toMatchObject({ target: ["AppImage", "deb"] });

  const mac = buildPackageConfig({
    projectRoot: "/repo",
    platform: "mac",
  }) as Record<string, unknown>;
  expect(mac.mac).toMatchObject({ target: ["dmg", "zip"] });
  expect(resolveCurrentPackagePlatform("darwin")).toBe("mac");
  expect(resolveCurrentPackagePlatform("linux")).toBe("linux");
  expect(resolveCurrentPackagePlatform("win32")).toBe("win");
});
