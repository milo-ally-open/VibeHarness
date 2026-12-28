import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { win32 } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const SECURITY_MANDATORY_UNTRUSTED_RID = 0x0000;
export const SECURITY_MANDATORY_LOW_RID = 0x1000;
export const SECURITY_MANDATORY_MEDIUM_RID = 0x2000;
export const SECURITY_MANDATORY_HIGH_RID = 0x3000;
export const SECURITY_MANDATORY_SYSTEM_RID = 0x4000;

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const TOKEN_QUERY = 0x0008;
const TOKEN_INTEGRITY_LEVEL = 25;
const MB_YESNO = 0x00000004;
const MB_ICONQUESTION = 0x00000020;
const MB_SETFOREGROUND = 0x00010000;
const MB_TOPMOST = 0x00040000;
const IDYES = 6;
const SEE_MASK_NOCLOSEPROCESS = 0x00000040;
const SW_HIDE = 0;
const SW_SHOWNORMAL = 1;
const STILL_ACTIVE = 259;
const ERROR_CANCELLED = 1223;
const ERROR_ACCESS_DENIED = 5;

export function formatIntegrityRid(rid: number): string {
  if (!rid) return "Unknown";
  const hex = `0x${rid.toString(16)}`;
  if (rid < SECURITY_MANDATORY_LOW_RID) return `Untrusted (${hex})`;
  if (rid < SECURITY_MANDATORY_MEDIUM_RID) return `Low (${hex})`;
  if (rid < SECURITY_MANDATORY_HIGH_RID) return `Medium (${hex})`;
  if (rid < 0x4000) return `High / Administrator (${hex})`;
  return `System (${hex})`;
}

export function quoteWindowsArg(arg: string): string {
  if (arg.length === 0) return '""';
  if (!/[\s"&|<>^()]/.test(arg) && !arg.includes('"')) return arg;
  let out = '"';
  let backslashes = 0;
  for (let i = 0; i < arg.length; i += 1) {
    const ch = arg[i]!;
    if (ch === "\\") {
      backslashes += 1;
    } else if (ch === '"') {
      out += "\\".repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
    } else {
      if (backslashes > 0) {
        out += "\\".repeat(backslashes);
        backslashes = 0;
      }
      out += ch;
    }
  }
  if (backslashes > 0) out += "\\".repeat(backslashes * 2);
  out += '"';
  return out;
}

export function formatWindowsCommandLine(args: readonly string[]): string {
  return args.map(quoteWindowsArg).join(" ");
}

export function shouldAttemptWindowsElevation(options: {
  platform: NodeJS.Platform;
  selfRid: number;
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
}): boolean {
  if (options.platform !== "win32") return false;
  if (options.argv.includes("--no-elevate")) return false;
  if (options.env.VIBEHARNESS_NO_ELEVATE === "1") return false;
  if (options.env.CI === "true" || options.env.CI === "1") return false;
  return options.selfRid > 0 && options.selfRid < SECURITY_MANDATORY_HIGH_RID;
}

let cachedWin32ElevationApi: ReturnType<typeof createWin32ElevationApi> | undefined;

function createWin32ElevationApi() {
  const koffi = createRequire(import.meta.url)("koffi");
  const kernel32 = koffi.load("kernel32.dll");
  const advapi32 = koffi.load("advapi32.dll");
  const user32 = koffi.load("user32.dll");
  const shell32 = koffi.load("shell32.dll");

  const SHELLEXECUTEINFOW = koffi.struct("VH_LAUNCH_SHELLEXECUTEINFOW", {
    cbSize: "uint32",
    fMask: "uint32",
    hwnd: "uintptr_t",
    lpVerb: "const char16 *",
    lpFile: "const char16 *",
    lpParameters: "const char16 *",
    lpDirectory: "const char16 *",
    nShow: "int",
    hInstApp: "uintptr_t",
    lpIDList: "uintptr_t",
    lpClass: "const char16 *",
    hkeyClass: "uintptr_t",
    dwHotKey: "uint32",
    hMonitor: "uintptr_t",
    hProcess: "uintptr_t",
  });

  return {
    koffi,
    SHELLEXECUTEINFOW,
    GetLastError: kernel32.func("uint32 __stdcall GetLastError()"),
    GetCurrentProcess: kernel32.func("uintptr_t __stdcall GetCurrentProcess()"),
    OpenProcess: kernel32.func("uintptr_t __stdcall OpenProcess(uint32 dwDesiredAccess, bool bInheritHandle, uint32 dwProcessId)"),
    CloseHandle: kernel32.func("bool __stdcall CloseHandle(uintptr_t hObject)"),
    GetExitCodeProcess: kernel32.func("bool __stdcall GetExitCodeProcess(uintptr_t hProcess, _Out_ uint32 *lpExitCode)"),
    OpenProcessToken: advapi32.func("bool __stdcall OpenProcessToken(uintptr_t ProcessHandle, uint32 DesiredAccess, _Out_ uintptr_t *TokenHandle)"),
    GetTokenInformation: advapi32.func("bool __stdcall GetTokenInformation(uintptr_t TokenHandle, int TokenInformationClass, _Out_ uint8 *TokenInformation, uint32 TokenInformationLength, _Out_ uint32 *ReturnLength)"),
    MessageBoxW: user32.func("int __stdcall MessageBoxW(uintptr_t hWnd, const char16 *lpText, const char16 *lpCaption, uint32 uType)"),
    ShellExecuteExW: shell32.func("bool __stdcall ShellExecuteExW(_Inout_ VH_LAUNCH_SHELLEXECUTEINFOW *pExecInfo)"),
  };
}

function loadWin32ElevationApi() {
  if (!cachedWin32ElevationApi) cachedWin32ElevationApi = createWin32ElevationApi();
  return cachedWin32ElevationApi;
}

function readProcessIntegrityRidWithApi(
  api: ReturnType<typeof createWin32ElevationApi>,
  hProcess: number | bigint,
): number {
  if (!hProcess) return 0;
  const tok = [0];
  if (!api.OpenProcessToken(hProcess, TOKEN_QUERY, tok) || !tok[0]) return 0;
  try {
    const buf = new Uint8Array(256);
    const retLen = [0];
    if (!api.GetTokenInformation(tok[0], TOKEN_INTEGRITY_LEVEL, buf, buf.length, retLen)) return 0;
    const subCount = buf[17] ?? 0;
    if (subCount < 1 || 16 + 8 + subCount * 4 > buf.byteLength) return 0;
    return new DataView(buf.buffer).getUint32(16 + 8 + (subCount - 1) * 4, true);
  } catch {
    return 0;
  } finally {
    try { api.CloseHandle(tok[0]); } catch {}
  }
}

export function getCurrentProcessIntegrityRid(): number {
  if (process.platform !== "win32") return 0;
  try {
    const api = loadWin32ElevationApi();
    return readProcessIntegrityRidWithApi(api, api.GetCurrentProcess());
  } catch {
    return 0;
  }
}

export function getProcessIntegrityRid(pid: number | undefined): number {
  if (process.platform !== "win32" || !pid || !Number.isSafeInteger(pid) || pid <= 0) return 0;
  try {
    const api = loadWin32ElevationApi();
    const hProcess = Number(api.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid));
    if (!hProcess) return 0;
    try {
      return readProcessIntegrityRidWithApi(api, hProcess);
    } finally {
      try { api.CloseHandle(hProcess); } catch {}
    }
  } catch {
    return 0;
  }
}

export function parseIcaclsIntegrityRid(output: string): number | undefined {
  if (/Mandatory Label\\System Mandatory Level/i.test(output)) return SECURITY_MANDATORY_SYSTEM_RID;
  if (/Mandatory Label\\High Mandatory Level/i.test(output)) return SECURITY_MANDATORY_HIGH_RID;
  if (/Mandatory Label\\Medium Mandatory Level/i.test(output)) return SECURITY_MANDATORY_MEDIUM_RID;
  if (/Mandatory Label\\Low Mandatory Level/i.test(output)) return SECURITY_MANDATORY_LOW_RID;
  if (/Mandatory Label\\Untrusted Mandatory Level/i.test(output)) return SECURITY_MANDATORY_UNTRUSTED_RID;
  return undefined;
}

export type ExecutableIntegrityCheckResult =
  | { readonly status: "not-needed" }
  | { readonly status: "repaired"; readonly previousRid: number }
  | { readonly status: "failed"; readonly message: string };

export async function ensureExecutableNotLowIntegrity(options: {
  readonly platform: NodeJS.Platform;
  readonly executablePath: string;
  readonly selfRid: number;
  readonly runIcacls?: (args: readonly string[]) => Promise<string>;
}): Promise<ExecutableIntegrityCheckResult> {
  if (options.platform !== "win32") return { status: "not-needed" };
  if (options.selfRid > 0 && options.selfRid < SECURITY_MANDATORY_MEDIUM_RID) {
    return { status: "not-needed" };
  }
  const runIcacls = options.runIcacls ?? (async (args: readonly string[]) => {
    const { stdout, stderr } = await execFileAsync("icacls.exe", [...args], { windowsHide: true });
    return `${stdout}\n${stderr}`;
  });
  try {
    const inspected = await runIcacls([options.executablePath]);
    const fileRid = parseIcaclsIntegrityRid(inspected);
    if (fileRid === undefined || fileRid >= SECURITY_MANDATORY_MEDIUM_RID) {
      return { status: "not-needed" };
    }
    await runIcacls([options.executablePath, "/setintegritylevel", "Medium"]);
    await runIcacls([win32.dirname(options.executablePath), "/setintegritylevel", "Medium", "/T"]).catch(() => undefined);
    return { status: "repaired", previousRid: fileRid };
  } catch (error) {
    return {
      status: "failed",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export type ElevationAttemptResult =
  | { status: "not-needed" }
  | { status: "declined" }
  | { status: "failed"; errorCode: number; message: string }
  | { status: "launched"; exitCode: number; spawnedIntegrityRid: number };

export function formatElevationPrompt(selfRid: number, locale?: string): {
  readonly title: string;
  readonly text: string;
} {
  const { detectSystemHostLocale, normalizeHostLocale } = createRequire(import.meta.url)("./I18n/hostI18n.cjs") as {
    detectSystemHostLocale: () => string;
    normalizeHostLocale: (value?: string) => string;
  };
  const resolved = normalizeHostLocale(locale ?? detectSystemHostLocale());
  const level = formatIntegrityRid(selfRid);
  if (resolved === "en") {
    return {
      title: "VibeHarness Desktop Control Permission",
      text: [
        `Current launcher process integrity level: ${level}`,
        "",
        "At Low or Medium integrity, Computer Use is blocked by Windows UIPI and cannot click desktop icons, the taskbar, or elevated windows.",
        "",
        "Grant permission now and launch VibeHarness with Administrator privileges (High / Administrator)?",
        "(Choose No to continue with the current restricted privileges.)",
      ].join("\n"),
    };
  }
  if (resolved === "ja") {
    return {
      title: "VibeHarness デスクトップ制御権限の確認",
      text: [
        `現在の起動プロセスの整合性レベル：${level}`,
        "",
        "Low / Medium 整合性レベルのまま起動すると、Windows UIPI により Computer Use が制限され、デスクトップアイコンやタスクバー、高権限ウィンドウをクリックできなくなります。",
        "",
        "管理者権限（High / Administrator）で VibeHarness を起動しますか？",
        "（「いいえ」を選ぶと現在の制限付き権限のまま続行します）",
      ].join("\n"),
    };
  }
  if (resolved === "ko") {
    return {
      title: "VibeHarness 데스크톱 제어 권한 승인",
      text: [
        `현재 실행 프로세스 무결성 수준: ${level}`,
        "",
        "낮음/보통 무결성 수준으로 실행하면 Windows UIPI에 의해 Computer Use가 차단되어 바탕 화면 아이콘, 작업 표시줄 또는 관리자 권한 창을 클릭할 수 없습니다.",
        "",
        "지금 권한을 승인하고 관리자 권한(High / Administrator)으로 VibeHarness를 시작하시겠습니까?",
        "('아니요'를 선택하면 현재 제한된 권한으로 계속 시작합니다.)",
      ].join("\n"),
    };
  }
  return {
    title: "VibeHarness 桌面控制权限授权",
    text: [
      `当前启动进程完整性级别为：${level}`,
      "",
      "若以低/中完整性运行，Computer Use 将被 Windows UIPI 拦截，无法点击桌面图标、任务栏或高权限窗口。",
      "",
      "是否立即授权并以完整管理员权限（High / Administrator）启动 VibeHarness？",
      "（选择“否”将以当前受限权限继续启动）",
    ].join("\n"),
  };
}

export async function promptAndLaunchElevated(options: {
  executable: string;
  args: readonly string[];
  cwd: string;
  selfRid: number;
  autoConfirm?: boolean;
  hideWindow?: boolean;
}): Promise<ElevationAttemptResult> {
  const api = loadWin32ElevationApi();
  if (!options.autoConfirm) {
    const { title, text } = formatElevationPrompt(options.selfRid);
    const choice = api.MessageBoxW(
      0,
      text,
      title,
      MB_YESNO | MB_ICONQUESTION | MB_TOPMOST | MB_SETFOREGROUND,
    );
    if (choice !== IDYES) {
      return { status: "declined" };
    }
  }

  const sei: Record<string, unknown> = {
    cbSize: api.koffi.sizeof(api.SHELLEXECUTEINFOW),
    fMask: SEE_MASK_NOCLOSEPROCESS,
    hwnd: 0,
    lpVerb: "runas",
    lpFile: options.executable,
    lpParameters: formatWindowsCommandLine(options.args),
    lpDirectory: options.cwd,
    nShow: options.hideWindow ? SW_HIDE : SW_SHOWNORMAL,
    hInstApp: 0,
    lpIDList: 0,
    lpClass: null,
    hkeyClass: 0,
    dwHotKey: 0,
    hMonitor: 0,
    hProcess: 0,
  };

  const ok = api.ShellExecuteExW(sei);
  if (!ok) {
    const err = api.GetLastError();
    const detail = err === ERROR_CANCELLED
      ? "User cancelled the Windows elevation (UAC) prompt."
      : err === ERROR_ACCESS_DENIED && options.selfRid < SECURITY_MANDATORY_MEDIUM_RID
        ? "Windows blocked UAC elevation from inside a Low-integrity sandbox. Run 'bun run dev' from a normal Windows terminal or outside the sandbox."
        : `ShellExecuteExW('runas') failed with Win32 error ${err}.`;
    return { status: "failed", errorCode: err, message: detail };
  }

  const hProcess = Number(sei.hProcess || 0);
  if (!hProcess) {
    return { status: "launched", exitCode: 0, spawnedIntegrityRid: 0 };
  }

  const spawnedIntegrityRid = readProcessIntegrityRidWithApi(api, hProcess);
  try {
    while (true) {
      const codeOut = [0];
      if (!api.GetExitCodeProcess(hProcess, codeOut)) {
        return { status: "launched", exitCode: 0, spawnedIntegrityRid };
      }
      if (codeOut[0] !== STILL_ACTIVE) {
        return { status: "launched", exitCode: codeOut[0] ?? 0, spawnedIntegrityRid };
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  } finally {
    try { api.CloseHandle(hProcess); } catch {}
  }
}
