import { resolveCurrentPackagePlatform, type PackagePlatform } from "./packageConfig.js";
import { runPlatformPackage } from "./packageRunner.js";

function parsePlatforms(argv: readonly string[]): PackagePlatform[] {
  const flagIndex = argv.indexOf("--platform");
  const raw = flagIndex >= 0 ? argv[flagIndex + 1] : undefined;
  if (!raw) return [resolveCurrentPackagePlatform()];
  if (raw === "all") return ["win", "linux", "mac"];
  if (raw === "win" || raw === "linux" || raw === "mac") return [raw];
  throw new Error(`Unsupported --platform value: '${raw}'. Use win, linux, mac, or all.`);
}

const argv = process.argv.slice(2);
for (const platform of parsePlatforms(argv)) {
  await runPlatformPackage(platform, argv);
}
