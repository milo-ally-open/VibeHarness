import { openDetached } from "../process/openDetached.js";

export function openExternalOnWindows(url: string): Promise<void> {
  return openDetached("rundll32.exe", ["url.dll,FileProtocolHandler", url]);
}