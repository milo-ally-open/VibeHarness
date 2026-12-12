import { spawn } from "node:child_process";

/** Open a URL with the operating system's registered browser. Platform branching stays here. */
export async function openExternal(url: string): Promise<void> {
  const target = process.platform === "win32"
    ? { command: "rundll32.exe", args: ["url.dll,FileProtocolHandler", url] }
    : process.platform === "darwin"
      ? { command: "open", args: [url] }
      : { command: "xdg-open", args: [url] };

  await new Promise<void>((resolve, reject) => {
    const child = spawn(target.command, target.args, {
      detached: true,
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
