import { openDetached } from "../process/openDetached.js";

export function openExternalOnLinux(url: string): Promise<void> {
  return openDetached("xdg-open", [url]);
}