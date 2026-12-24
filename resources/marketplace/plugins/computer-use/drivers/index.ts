import { createDarwinDriver } from "./darwin.ts";
import { createLinuxDriver } from "./linux.ts";
import type { DesktopDriver } from "./types.ts";
import { createWin32Driver } from "./win32.ts";

let cachedDriver: DesktopDriver | undefined;

export function getDesktopDriver(): DesktopDriver {
  if (cachedDriver) return cachedDriver;
  if (process.platform === "win32") cachedDriver = createWin32Driver();
  else if (process.platform === "darwin") cachedDriver = createDarwinDriver();
  else cachedDriver = createLinuxDriver();
  return cachedDriver;
}
