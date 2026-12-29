import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { buildPackageConfig, electronBuilderArguments, resolveCurrentPackagePlatform } from "../../scripts/package/packageConfig.js";

test("packaging never attempts to publish from CI", () => {
  expect(electronBuilderArguments("builder", "--linux", "x64", "config.json"))
    .toEqual(["builder", "--linux", "--x64", "--config", "config.json", "--publish", "never"]);
});

test("Windows builds the application directory for the offline installer", () => {
  const config = buildPackageConfig({
    projectRoot: "/repo",
    platform: "win",
  }) as Record<string, unknown>;

  expect(config.productName).toBe("VibeHarness");
  expect(config.asar).toBe(false);
  expect(config.win).toMatchObject({ target: ["dir"] });
});

test("release signing can be required and unsigned builds skip signing", () => {
  const unsigned = buildPackageConfig({ projectRoot: "/repo", platform: "win" });
  expect(unsigned.win).toMatchObject({ signExecutable: false });
  const signed = buildPackageConfig({ projectRoot: "/repo", platform: "win", signedRelease: true });
  expect(signed.forceCodeSigning).toBe(true);
  expect(signed.win).not.toHaveProperty("signExecutable");
});

test("buildPackageConfig supports optional MSI, Linux, and macOS targets", () => {
  const winMsi = buildPackageConfig({
    projectRoot: "/repo",
    platform: "win",
    includeMsi: true,
  }) as Record<string, unknown>;
  expect(winMsi.win).toMatchObject({ target: ["dir", "msi"] });

  const linux = buildPackageConfig({
    projectRoot: "/repo",
    platform: "linux",
  }) as Record<string, unknown>;
  expect(linux.linux).toMatchObject({ target: ["AppImage", "deb"] });
  expect(linux.deb).toMatchObject({ compression: "gz" });

  const mac = buildPackageConfig({
    projectRoot: "/repo",
    platform: "mac",
  }) as Record<string, unknown>;
  expect(mac.mac).toMatchObject({ target: ["dmg", "zip"] });
  expect(String(mac.afterPack)).toContain("afterPack.cjs");
  expect(resolveCurrentPackagePlatform("darwin")).toBe("mac");
  expect(resolveCurrentPackagePlatform("linux")).toBe("linux");
  expect(resolveCurrentPackagePlatform("win32")).toBe("win");
});

test("packages the selected architecture's private tool runtimes on every platform", () => {
  for (const [platform, os] of [["win", "win32"], ["linux", "linux"], ["mac", "darwin"]] as const) {
    for (const arch of ["x64", "arm64"]) {
      const config = buildPackageConfig({ projectRoot: "/repo", platform, arch });
      expect(config.extraResources).toContainEqual({
        from: `build/tool-runtimes/${os}-${arch}`, to: "tool-runtimes",
      });
    }
  }
});

test("Linux package metadata includes a project homepage for Debian builds", async () => {
  const metadata = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as { homepage?: string };
  expect(new URL(metadata.homepage ?? "").protocol).toBe("https:");
});
