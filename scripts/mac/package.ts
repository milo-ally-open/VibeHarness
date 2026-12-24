import { runPlatformPackage } from "../packageRunner.js";

await runPlatformPackage("mac", process.argv.slice(2));
