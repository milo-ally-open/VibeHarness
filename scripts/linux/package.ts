import { runPlatformPackage } from "../packageRunner.js";

await runPlatformPackage("linux", process.argv.slice(2));
