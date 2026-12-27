import { spawn } from "node:child_process";
import { openExternalOnLinux } from "./Linux/openExternal.js";
import { openExternalOnMacOS } from "./MacOS/openExternal.js";
import { openExternalOnWindows } from "./Windows/openExternal.js";
import { childProcessEnvironment } from "./childEnvironment.js";

let desktopBrowserHost: { readonly baseUrl: string; readonly token: string } | undefined;
const DESKTOP_BROWSER_HOST_GLOBAL = "__vibeharnessDesktopBrowserHost" as const;
type BrowserHostGlobal = typeof globalThis & {
  [DESKTOP_BROWSER_HOST_GLOBAL]?: { readonly baseUrl: string; readonly token: string };
};

export function configureDesktopBrowserHost(
  host?: { readonly baseUrl: string; readonly token: string },
): void {
  desktopBrowserHost = host;
  const sharedGlobal = globalThis as BrowserHostGlobal;
  if (host) sharedGlobal[DESKTOP_BROWSER_HOST_GLOBAL] = host;
  else delete sharedGlobal[DESKTOP_BROWSER_HOST_GLOBAL];
}

export function getDesktopBrowserHostConfig():
  | { readonly baseUrl: string; readonly token: string }
  | undefined {
  return desktopBrowserHost ?? (globalThis as BrowserHostGlobal)[DESKTOP_BROWSER_HOST_GLOBAL];
}

export async function openExternal(url: string): Promise<void> {
  const configuredHost = desktopBrowserHost
    ?? (globalThis as BrowserHostGlobal)[DESKTOP_BROWSER_HOST_GLOBAL];
  const hostUrl = configuredHost?.baseUrl ?? process.env.VIBEHARNESS_BROWSER_HOST;
  const hostToken = configuredHost?.token ?? process.env.VIBEHARNESS_BROWSER_HOST_TOKEN;
  if (hostUrl && hostToken) {
    console.info("OAuth browser bridge is configured in the Agent service.");
    try {
      const response = await fetch(new URL("/open-external", hostUrl), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vibeharness-browser-token": hostToken,
        },
        body: JSON.stringify({ url }),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(`Desktop browser host returned ${response.status}: ${detail.slice(0, 300)}`);
      }
      console.info("OAuth browser handoff accepted by the desktop host.");
      return;
    } catch (error) {
      console.warn(`Desktop browser host handoff failed; trying the Windows system browser: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    console.warn("OAuth browser bridge is not configured in the Agent service; trying the Windows system browser.");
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
