import { runPlatformPackage } from "../packageRunner.js";

await runPlatformPackage("win", process.argv.slice(2));
