import { spawn } from "node:child_process";
import { openExternalOnLinux } from "./Linux/openExternal.js";
import { openExternalOnMacOS } from "./Mac/openExternal.js";
import { openExternalOnWindows } from "./Win/openExternal.js";
import { childProcessEnvironment } from "./childEnvironment.js";

export async function openExternal(url: string): Promise<void> {
  const hostUrl = process.env.VIBEHARNESS_BROWSER_HOST;
  const hostToken = process.env.VIBEHARNESS_BROWSER_HOST_TOKEN;
  if (hostUrl && hostToken) {
    const response = await fetch(new URL("/open-external", hostUrl), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vibeharness-browser-token": hostToken,
      },
      body: JSON.stringify({ url }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`Desktop could not open the OAuth browser (${response.status}): ${detail.slice(0, 500)}`);
    }
    return;
  }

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
