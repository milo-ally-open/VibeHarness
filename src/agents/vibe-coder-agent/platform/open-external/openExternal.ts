import { openExternalOnLinux } from "../linux/openExternal.js";
import { openExternalOnMacOS } from "../mac/openExternal.js";
import { openExternalOnWindows } from "../win/openExternal.js";

export async function openExternal(url: string): Promise<void> {
  switch (process.platform) {
    case "win32":
      return openExternalOnWindows(url);
    case "darwin":
      return openExternalOnMacOS(url);
    default:
      return openExternalOnLinux(url);
  }
}
