import { openDetached } from "../process/openDetached.js";

export function openExternalOnMacOS(url: string): Promise<void> {
  return openDetached("open", [url]);
}