import { resolveCurrentPackagePlatform } from "../package/packageConfig.js";
import { prepareToolRuntimes } from "./toolRuntimeProvision.js";

const directory = await prepareToolRuntimes(process.cwd(), resolveCurrentPackagePlatform());
console.log(`Tool runtimes prepared at ${directory}`);
