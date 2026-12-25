import { resolve } from "node:path";

export type PackagePlatform = "win" | "linux" | "mac";

export interface PackageConfigOptions {
  readonly projectRoot: string;
  readonly platform: PackagePlatform;
  readonly includeMsi?: boolean;
  readonly dirOnly?: boolean;
  readonly outputDir?: string;
}

export function resolveCurrentPackagePlatform(
  nodePlatform: NodeJS.Platform = process.platform,
): PackagePlatform {
  switch (nodePlatform) {
    case "win32":
      return "win";
    case "darwin":
      return "mac";
    case "linux":
    default:
      return "linux";
  }
}

export function buildPackageConfig(options: PackageConfigOptions): Record<string, unknown> {
  const root = resolve(options.projectRoot);
  const outputDir = options.outputDir ?? "dist/installers";
  const bunBinaryName = options.platform === "win" ? "bun.exe" : "bun";

  const base: Record<string, unknown> = {
    appId: "com.vibeharness.desktop",
    productName: "VibeHarness",
    asar: false,
    npmRebuild: false,
    directories: {
      output: outputDir,
      buildResources: "build/package-resources",
    },
    files: [
      "package.json",
      "build/gui/**/*",
      "src/**/*",
      "!src/**/node_modules/**",
      "!src/**/__tests__/**",
      "!src/**/*.test.*",
      "!src/**/*.spec.*",
      "!**/node_modules/*/{README.md,readme.md,CHANGELOG.md,changelog.md,*.md}",
      "!**/*.tsbuildinfo",
    ],
    extraResources: [
      {
        from: "resources",
        to: "resources",
      },
      {
        from: `build/package-resources/bin/${bunBinaryName}`,
        to: `bin/${bunBinaryName}`,
      },
    ],
    icon: resolve(root, "src/client/desktop/Renderer/logo-vibe.png"),
  };

  if (options.platform === "win") {
    const targets = options.dirOnly
      ? ["dir"]
      : options.includeMsi
        ? ["nsis", "msi"]
        : ["nsis"];
    return {
      ...base,
      win: {
        target: targets,
        icon: resolve(root, "src/client/desktop/Renderer/logo-vibe.png"),
      },
      nsis: {
        oneClick: false,
        perMachine: false,
        allowElevation: true,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        shortcutName: "VibeHarness",
      },
      msi: {
        oneClick: false,
        perMachine: false,
      },
    };
  }

  if (options.platform === "linux") {
    return {
      ...base,
      linux: {
        target: options.dirOnly ? ["dir"] : ["AppImage", "deb"],
        category: "Development",
        maintainer: "VibeHarness",
        icon: resolve(root, "src/client/desktop/Renderer/logo-vibe.png"),
      },
    };
  }

  return {
    ...base,
    mac: {
      target: options.dirOnly ? ["dir"] : ["dmg", "zip"],
      category: "public.app-category.developer-tools",
      icon: resolve(root, "src/client/desktop/Renderer/logo-vibe.png"),
    },
  };
}
