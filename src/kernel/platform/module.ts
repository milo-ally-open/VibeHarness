import { spawn } from "node:child_process";
import { openExternalOnLinux } from "./Linux/openExternal.js";
import { openExternalOnMacOS } from "./Mac/openExternal.js";
import { openExternalOnWindows } from "./Win/openExternal.js";
import { childProcessEnvironment } from "./childEnvironment.js";

export async function openExternal(url: string): Promise<void> {
  let command: string;
  let args: string[];

  switch (process.platform) {
    case "win32":
      ({ command, args } = openExternalOnWindows(url));
      break;
    case "darwin":
      ({ command, args } = openExternalOnMacOS(url));
      break;
    default:
      ({ command, args } = openExternalOnLinux(url));
  }

  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      env: childProcessEnvironment(),
      stdio: "ignore",
      windowsHide: true,
    });

    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
