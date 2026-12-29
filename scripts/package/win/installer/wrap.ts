import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { createBuildLog } from "../../../build/buildLogging.js";

export async function wrapWindowsInstaller(root: string, payload: string, destination: string, log: ReturnType<typeof createBuildLog>) {
  const windows = process.env.WINDIR ?? "C:\\Windows";
  const compiler = ["Framework64", "Framework"].map(folder =>
    join(windows, "Microsoft.NET", folder, "v4.0.30319", "csc.exe")).find(existsSync);
  if (!compiler) throw new Error("Windows .NET Framework 4.x C# compiler is required to build the installer launcher.");
  const directory = join(root, "build", "package-resources", "windows-installer");
  await mkdir(directory, { recursive: true });
  const stub = join(directory, "bootstrap.exe");
  await log.run("Compile installer launcher", compiler, [
    "/nologo", "/target:winexe", "/platform:anycpu", `/out:${stub}`,
    "/reference:System.Windows.Forms.dll", `/win32icon:${join(root, "resources", "icons", "vibeharness.ico")}`,
    join(root, "scripts", "package", "win", "installer", "bootstrap.cs"),
  ], { cwd: root });
  const temporary = destination + ".building";
  await mkdir(join(destination, ".."), { recursive: true });
  try {
    const output = await open(temporary, "w");
    const hash = createHash("sha256");
    let length = 0n;
    try {
      for (const [path, isPayload] of [[stub, false], [payload, true]] as const) {
        const input = await open(path, "r");
        try {
          const buffer = Buffer.allocUnsafe(1024 * 1024);
          for (;;) {
            const { bytesRead } = await input.read(buffer);
            if (!bytesRead) break;
            const chunk = buffer.subarray(0, bytesRead);
            await output.writeFile(chunk);
            if (isPayload) { hash.update(chunk); length += BigInt(bytesRead); }
          }
        } finally { await input.close(); }
      }
      const footer = Buffer.alloc(48);
      hash.digest().copy(footer);
      footer.writeBigInt64LE(length, 32);
      footer.write("VHBIN001", 40, "ascii");
      await output.writeFile(footer);
    } finally { await output.close(); }
    await rename(temporary, destination);
  } finally {
    // A failed build must not retain a second, potentially large installer.
    await rm(temporary, { force: true }).catch(() => undefined);
  }
  const signCommand = process.env.VIBEHARNESS_INNO_SIGN_COMMAND;
  if (signCommand) {
    const command = signCommand.replaceAll("$f", `"${destination}"`);
    await log.run("Sign installer launcher", "cmd.exe", ["/d", "/s", "/c", command], { cwd: root });
  }
}
