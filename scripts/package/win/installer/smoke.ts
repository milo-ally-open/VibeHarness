import { spawn } from "node:child_process";
import { access, copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const output = resolve(process.argv[2] ?? "dist/installers");
const installer = resolve(process.argv[3] ?? "");
if (process.platform !== "win32" || !process.argv[3]) throw new Error("Windows installer path required.");
// Keep the path short enough for deeply nested third-party skill references.
const root = resolve("build");
await mkdir(root, { recursive: true });
const scratch = await mkdtemp(join(root, "i-"));
const destination = join(scratch, "w");
const isolated = join(scratch, "s");
const lockedDir = join(scratch, "l");
const standalone = join(isolated, "setup.exe");
async function install(target: string, logName: string) {
  const started = performance.now();
  const child = spawn(standalone, [
    "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/CURRENTUSER", "/NOICONS", "/NOCLOSEAPPLICATIONS",
    "/TASKS=portable", `/DIR=${target}`, `/LOG=${join(scratch, logName)}`,
  ], { cwd: isolated, windowsHide: true, env: {
    ...process.env, TEMP: join(scratch, "missing-temp"), TMP: join(scratch, "missing-temp"),
    HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", ALL_PROXY: "http://127.0.0.1:9",
    VIBEHARNESS_INSTALLER_TEMP_DIR: scratch,
    VIBEHARNESS_BOOTSTRAP_LOG: join(scratch, "bootstrap-error.log"),
  } });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  console.log(`Setup ${logName}: ${((performance.now() - started) / 1000).toFixed(1)}s (exit ${code})`);
  return code;
}
try {
  await mkdir(isolated);
  await copyFile(installer, standalone);
  const longTarget = join(scratch, "x".repeat(80));
  const rejected = await install(longTarget, "long-path.log");
  const guardLog = await readFile(join(scratch, "long-path.log"), "utf8").catch(() => "");
  if (!rejected || !guardLog.includes("selected folder is too long") ||
    await access(longTarget).then(() => true, () => false)) {
    throw new Error("Installer did not reject an excessively long destination.");
  }
  // Simulate an existing installation whose file cannot be replaced.
  await mkdir(lockedDir);
  const lockedFile = join(lockedDir, "chrome_100_percent.pak");
  await writeFile(lockedFile, "existing file");
  const script = `$f = [IO.File]::Open('${lockedFile.replaceAll("'", "''")}', 'Open', 'Read', 'None'); [Console]::WriteLine('READY'); [Console]::ReadLine() | Out-Null; $f.Dispose()`;
  const locker = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand",
    Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const closed = new Promise<number | null>((resolve, reject) => {
    locker.once("error", reject);
    locker.once("close", resolve);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      locker.stdout.once("data", () => resolve());
      closed.then(code => reject(new Error(`File lock helper exited early: ${code}`)), reject);
    });
    const denied = await install(lockedDir, "locked-path.log");
    const lockLog = await readFile(join(scratch, "locked-path.log"), "utf8").catch(() => "");
    if (!denied || !(lockLog.includes("cannot write to or replace files") || lockLog.includes("Cannot replace "))) {
      throw new Error("Installer did not reject a locked destination file.");
    }
  } finally {
    locker.stdin.end("\n");
    await closed;
  }
  const code = await install(destination, "install.log");
  if (code !== 0) {
    const diagnostic = await readFile(join(scratch, "bootstrap-error.log"), "utf8").catch(() => "");
    throw new Error(`Installer exited ${code}: ${diagnostic}`);
  }
  const verify = spawn(process.execPath, ["scripts/package/verifyDesktopPackage.ts", destination, "win", process.arch], {
    stdio: "inherit", windowsHide: true,
  });
  const verified = await new Promise<number | null>((resolve, reject) => {
    verify.once("error", reject);
    verify.once("close", resolve);
  });
  if (verified !== 0) throw new Error(`Installed application verification failed (${verified}).`);
  console.log(`Installed payload verified from ${output}.`);
} catch (error) {
  // Preserve diagnostic logs without retaining a full installation and installer copy.
  await Promise.allSettled([destination, isolated, lockedDir].map((path) =>
    rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
  console.error(`Installation diagnostics retained at ${scratch}`);
  throw error;
}
await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
