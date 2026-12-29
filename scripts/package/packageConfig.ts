import { resolve } from "node:path";

export type PackagePlatform = "win" | "linux" | "mac";

export interface PackageConfigOptions {
  readonly projectRoot: string;
  readonly platform: PackagePlatform;
  readonly includeMsi?: boolean;
  readonly dirOnly?: boolean;
  readonly outputDir?: string;
  readonly toolRuntimesDirectory?: string;
  readonly arch?: string;
  readonly signedRelease?: boolean;
  readonly windowsSigning?: boolean;
}

/** Packaging creates local artifacts. Publishing is a separate release step. */
export function electronBuilderArguments(
  builder: string, platformFlag: string, arch: string, configPath: string,
): string[] {
  return [builder, platformFlag, `--${arch}`, "--config", configPath, "--publish", "never"];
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
    ...(options.signedRelease ? { forceCodeSigning: true } : {}),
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
        from: options.toolRuntimesDirectory ?? `build/tool-runtimes/${options.platform === "win" ? "win32" : options.platform === "mac" ? "darwin" : "linux"}-${options.arch ?? process.arch}`,
        to: "tool-runtimes",
      },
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
        ? ["dir", "msi"]
        : ["dir"];
    return {
      ...base,
      win: {
        target: targets,
        icon: resolve(root, "resources/icons/vibeharness.ico"),
        // Avoid attempting to sign thousands of bundled runtime executables when
        // no certificate is configured. Keep icon and version resource editing.
        ...(!options.windowsSigning && !options.signedRelease ? { signExecutable: false } : {}),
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
      // node-pty does not ship Linux prebuilds. Rebuild it for Electron on
      // the native Linux build host before collecting application files.
      npmRebuild: true,
      linux: {
        target: options.dirOnly ? ["dir"] : ["AppImage", "deb"],
        category: "Development",
        maintainer: "VibeHarness",
        icon: resolve(root, "src/client/desktop/Renderer/logo-vibe.png"),
      },
      // Gzip keeps native Debian builds and installation fast.
      deb: { compression: "gz" },
    };
  }

  return {
    ...base,
    afterPack: resolve(root, "scripts/package/mac/afterPack.cjs"),
    mac: {
      target: options.dirOnly ? ["dir"] : ["dmg", "zip"],
      category: "public.app-category.developer-tools",
      icon: resolve(root, "resources/icons/vibeharness.icns"),
    },
  };
}
