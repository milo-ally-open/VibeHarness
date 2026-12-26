import { dlopen, FFIType, JSCallback, ptr, toArrayBuffer } from "bun:ffi";
import type { DesktopDriver, InputFeedback, KeyboardOptions, MouseOptions, WindowDescriptor } from "./types.ts";

const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;
const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_UNICODE = 0x0004;

const MOUSEEVENTF_MOVE = 0x0001;
const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_RIGHTDOWN = 0x0008;
const MOUSEEVENTF_RIGHTUP = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP = 0x0040;
const MOUSEEVENTF_WHEEL = 0x0800;
const MOUSEEVENTF_HWHEEL = 0x1000;
const MOUSEEVENTF_VIRTUALDESK = 0x4000;
const MOUSEEVENTF_ABSOLUTE = 0x8000;

const DWMWA_CLOAKED = 14;
const GA_ROOT = 2;
const SW_RESTORE = 9;
const SPI_SETCURSORS = 0x0057;
const OCR_NORMAL = 32512;
const OCR_IBEAM = 32513;
const OCR_HAND = 32649;
const SM_CXSCREEN = 0;
const SM_CYSCREEN = 1;
const SM_XVIRTUALSCREEN = 76;
const SM_YVIRTUALSCREEN = 77;
const SM_CXVIRTUALSCREEN = 78;
const SM_CYVIRTUALSCREEN = 79;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const TOKEN_QUERY = 0x0008;
const TOKEN_INTEGRITY_LEVEL = 25;
const ERROR_ACCESS_DENIED = 5;
const SECURITY_MANDATORY_LOW_RID = 0x1000;
const SECURITY_MANDATORY_MEDIUM_RID = 0x2000;
const SECURITY_MANDATORY_HIGH_RID = 0x3000;
const VK_LSHIFT = 0xa0;
const VK_RSHIFT = 0xa1;
const VK_SHIFT = 0x10;
const VK_LCONTROL = 0xa2;
const VK_RCONTROL = 0xa3;
const VK_CONTROL = 0x11;
const VK_LMENU = 0xa4;
const VK_RMENU = 0xa5;
const VK_MENU = 0x12;
const VK_LWIN = 0x5b;
const VK_RWIN = 0x5c;
const ALL_MODIFIER_VKS = [
  { vk: VK_LSHIFT, ext: false },
  { vk: VK_RSHIFT, ext: false },
  { vk: VK_SHIFT, ext: false },
  { vk: VK_LCONTROL, ext: false },
  { vk: VK_RCONTROL, ext: true },
  { vk: VK_CONTROL, ext: false },
  { vk: VK_LMENU, ext: false },
  { vk: VK_RMENU, ext: true },
  { vk: VK_MENU, ext: false },
  { vk: VK_LWIN, ext: true },
  { vk: VK_RWIN, ext: true },
];
const VIBEHARNESS_EXTRA_INFO = 0x56484355n;

const kernel32 = dlopen("kernel32.dll", {
  GetLastError: { args: [], returns: FFIType.u32 },
  GetCurrentProcess: { args: [], returns: FFIType.ptr },
  OpenProcess: { args: [FFIType.u32, FFIType.bool, FFIType.u32], returns: FFIType.ptr },
  CloseHandle: { args: [FFIType.ptr], returns: FFIType.bool },
});

const advapi32 = dlopen("advapi32.dll", {
  OpenProcessToken: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.bool },
  GetTokenInformation: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.bool },
});

const user32 = dlopen("user32.dll", {
  SetProcessDpiAwarenessContext: { args: [FFIType.i64], returns: FFIType.bool },
  SetProcessDPIAware: { args: [], returns: FFIType.bool },
  GetSystemMetrics: { args: [FFIType.i32], returns: FFIType.i32 },
  SendInput: { args: [FFIType.u32, FFIType.ptr, FFIType.i32], returns: FFIType.u32 },
  GetDoubleClickTime: { args: [], returns: FFIType.u32 },
  GetCursorPos: { args: [FFIType.ptr], returns: FFIType.bool },
  GetForegroundWindow: { args: [], returns: FFIType.ptr },
  GetWindowThreadProcessId: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.u32 },
  SetForegroundWindow: { args: [FFIType.ptr], returns: FFIType.bool },
  ShowWindow: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.bool },
  WindowFromPoint: { args: [FFIType.i64], returns: FFIType.ptr },
  GetAncestor: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.ptr },
  EnumWindows: { args: [FFIType.ptr, FFIType.i64], returns: FFIType.bool },
  IsWindowVisible: { args: [FFIType.ptr], returns: FFIType.bool },
  IsIconic: { args: [FFIType.ptr], returns: FFIType.bool },
  GetWindowTextLengthW: { args: [FFIType.ptr], returns: FFIType.i32 },
  GetWindowTextW: { args: [FFIType.ptr, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  GetClassNameW: { args: [FFIType.ptr, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  GetWindowRect: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.bool },
  FindWindowW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
  FindWindowExW: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
  MapVirtualKeyW: { args: [FFIType.u32, FFIType.u32], returns: FFIType.u32 },
  GetAsyncKeyState: { args: [FFIType.i32], returns: FFIType.i16 },
  VkKeyScanW: { args: [FFIType.u16], returns: FFIType.i16 },
  CreateIconFromResourceEx: {
    args: [FFIType.ptr, FFIType.u32, FFIType.bool, FFIType.u32, FFIType.i32, FFIType.i32, FFIType.u32],
    returns: FFIType.ptr,
  },
  CopyIcon: { args: [FFIType.ptr], returns: FFIType.ptr },
  SetSystemCursor: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.bool },
  SystemParametersInfoW: { args: [FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32], returns: FFIType.bool },
});

const dwmapi = dlopen("dwmapi.dll", {
  DwmGetWindowAttribute: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
});

try {
  if (!user32.symbols.SetProcessDpiAwarenessContext(-4n)) {
    user32.symbols.SetProcessDPIAware();
  }
} catch {
  user32.symbols.SetProcessDPIAware();
}

const sleepSync = (ms: number) => {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

function wideStr(text: string): Uint16Array {
  const buf = new Uint16Array(text.length + 1);
  for (let i = 0; i < text.length; i += 1) buf[i] = text.charCodeAt(i);
  return buf;
}

function readWideBuffer(buf: Uint16Array, charCount: number): string {
  if (charCount <= 0) return "";
  return String.fromCharCode(...buf.subarray(0, charCount));
}

function readWindowTitle(hwnd: number): string {
  if (!hwnd) return "";
  const len = user32.symbols.GetWindowTextLengthW(hwnd);
  if (len <= 0) return "";
  const buf = new Uint16Array(len + 1);
  const copied = user32.symbols.GetWindowTextW(hwnd, ptr(buf), buf.length);
  return readWideBuffer(buf, copied).trim();
}

function readWindowClass(hwnd: number): string {
  if (!hwnd) return "";
  const buf = new Uint16Array(128);
  const copied = user32.symbols.GetClassNameW(hwnd, ptr(buf), buf.length);
  return readWideBuffer(buf, copied);
}

function isWindowCloaked(hwnd: number): boolean {
  const out = new Int32Array(1);
  const hr = dwmapi.symbols.DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, ptr(out), 4);
  return hr === 0 && out[0] !== 0;
}

function describeWindow(hwnd: number): WindowDescriptor | null {
  if (!hwnd) return null;
  return {
    handle: String(hwnd),
    title: readWindowTitle(hwnd),
    className: readWindowClass(hwnd),
  };
}

function sendMouseInput(flags: number, dx = 0, dy = 0, mouseData = 0): number {
  const buf = new ArrayBuffer(40);
  const view = new DataView(buf);
  view.setUint32(0, INPUT_MOUSE, true);
  view.setInt32(8, dx, true);
  view.setInt32(12, dy, true);
  view.setInt32(16, mouseData, true);
  view.setUint32(20, flags, true);
  const sent = user32.symbols.SendInput(1, ptr(buf), 40);
  if (sent === 0) {
    const err = kernel32.symbols.GetLastError();
    throw new Error(
      `Win32 SendInput failed (sent=0, GetLastError=${err}). If targeting an elevated/Administrator window, UIPI may be blocking input injection from VibeHarness.`,
    );
  }
  return sent;
}

function formatIntegrityRid(rid: number): string {
  if (!rid) return "Unknown";
  const hex = `0x${rid.toString(16)}`;
  if (rid < SECURITY_MANDATORY_LOW_RID) return `Untrusted (${hex})`;
  if (rid < SECURITY_MANDATORY_MEDIUM_RID) return `Low (${hex})`;
  if (rid < SECURITY_MANDATORY_HIGH_RID) return `Medium (${hex})`;
  if (rid < 0x4000) return `High / Administrator (${hex})`;
  return `System (${hex})`;
}

function readProcessIntegrityRid(hProcess: number): number {
  if (!hProcess) return 0;
  const tokBuf = new BigUint64Array(1);
  if (!advapi32.symbols.OpenProcessToken(hProcess, TOKEN_QUERY, ptr(tokBuf)) || !tokBuf[0]) return 0;
  const tok = Number(tokBuf[0]);
  try {
    const buf = new Uint8Array(256);
    const retLen = new Uint32Array(1);
    if (!advapi32.symbols.GetTokenInformation(tok, TOKEN_INTEGRITY_LEVEL, ptr(buf), buf.length, ptr(retLen))) return 0;
    const subCount = buf[17] ?? 0;
    if (subCount < 1 || 16 + 8 + subCount * 4 > buf.byteLength) return 0;
    return new DataView(buf.buffer).getUint32(16 + 8 + (subCount - 1) * 4, true);
  } catch {
    return 0;
  } finally {
    try { kernel32.symbols.CloseHandle(tok); } catch {}
  }
}

let cachedSelfIntegrityRid: number | null = null;
function getSelfIntegrityRid(): number {
  if (cachedSelfIntegrityRid !== null) return cachedSelfIntegrityRid;
  const selfProc = kernel32.symbols.GetCurrentProcess() as unknown as number;
  cachedSelfIntegrityRid = readProcessIntegrityRid(selfProc);
  return cachedSelfIntegrityRid;
}

function inspectWindowIntegrity(hwnd: number): { pid: number; rid: number; accessDenied: boolean } | null {
  if (!hwnd) return null;
  const pidOut = new Uint32Array(1);
  user32.symbols.GetWindowThreadProcessId(hwnd, ptr(pidOut));
  const pid = pidOut[0] ?? 0;
  if (!pid) return null;
  const hp = kernel32.symbols.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) as unknown as number;
  if (!hp) {
    return { pid, rid: 0, accessDenied: kernel32.symbols.GetLastError() === ERROR_ACCESS_DENIED };
  }
  try {
    return { pid, rid: readProcessIntegrityRid(hp), accessDenied: false };
  } finally {
    try { kernel32.symbols.CloseHandle(hp); } catch {}
  }
}

function detectUipiBlock(hwnd: number, roleLabel: string): { message: string } | null {
  if (!hwnd) return null;
  const selfRid = getSelfIntegrityRid();
  if (!selfRid) return null;
  const target = inspectWindowIntegrity(hwnd);
  if (!target) return null;
  if (!target.accessDenied && !(target.rid > 0 && target.rid > selfRid)) return null;
  const win = describeWindow(hwnd);
  const targetDesc = win?.title
    ? `"${win.title}" (${win.className || "unknown"}, handle=${hwnd})`
    : `handle=${hwnd} (${win?.className || "unknown"})`;
  const targetLevel = target.accessDenied ? "protected / higher privilege" : formatIntegrityRid(target.rid);
  const remediation = selfRid < SECURITY_MANDATORY_MEDIUM_RID
    ? "VibeHarness is running in a Low-integrity sandbox; restart VibeHarness outside the sandbox so it runs at Medium (or Administrator) integrity."
    : "Run VibeHarness as Administrator to control elevated windows, or focus a non-elevated target window.";
  return {
    message: `Win32 UIPI blocked input to ${roleLabel} ${targetDesc} [integrity=${targetLevel}] from VibeHarness [integrity=${formatIntegrityRid(selfRid)}]. ${remediation}`,
  };
}

function toVirtualNormalized(x: number, y: number): { clampedX: number; clampedY: number; normX: number; normY: number } {
  const vWidth = user32.symbols.GetSystemMetrics(SM_CXVIRTUALSCREEN);
  const vHeight = user32.symbols.GetSystemMetrics(SM_CYVIRTUALSCREEN);
  if (vWidth > 1 && vHeight > 1) {
    const vLeft = user32.symbols.GetSystemMetrics(SM_XVIRTUALSCREEN);
    const vTop = user32.symbols.GetSystemMetrics(SM_YVIRTUALSCREEN);
    const clampedX = Math.min(vLeft + vWidth - 1, Math.max(vLeft, Math.round(x)));
    const clampedY = Math.min(vTop + vHeight - 1, Math.max(vTop, Math.round(y)));
    return {
      clampedX,
      clampedY,
      normX: Math.min(65535, Math.max(0, Math.round(((clampedX - vLeft + 0.5) * 65536) / vWidth))),
      normY: Math.min(65535, Math.max(0, Math.round(((clampedY - vTop + 0.5) * 65536) / vHeight))),
    };
  }
  const sw = Math.max(2, user32.symbols.GetSystemMetrics(SM_CXSCREEN));
  const sh = Math.max(2, user32.symbols.GetSystemMetrics(SM_CYSCREEN));
  const clampedX = Math.min(sw - 1, Math.max(0, Math.round(x)));
  const clampedY = Math.min(sh - 1, Math.max(0, Math.round(y)));
  return {
    clampedX,
    clampedY,
    normX: Math.min(65535, Math.max(0, Math.round(((clampedX + 0.5) * 65536) / sw))),
    normY: Math.min(65535, Math.max(0, Math.round(((clampedY + 0.5) * 65536) / sh))),
  };
}

function isPointNear(actual: { x: number; y: number } | undefined, expectedX: number, expectedY: number, tolerance = 4): boolean {
  if (!actual) return false;
  return Math.abs(actual.x - expectedX) <= tolerance && Math.abs(actual.y - expectedY) <= tolerance;
}

const VK_MAP: Record<string, { vk: number; ext?: boolean }> = {
  ctrl: { vk: VK_LCONTROL }, control: { vk: VK_LCONTROL }, lctrl: { vk: VK_LCONTROL }, rctrl: { vk: VK_RCONTROL, ext: true },
  shift: { vk: VK_LSHIFT }, lshift: { vk: VK_LSHIFT }, rshift: { vk: VK_RSHIFT },
  alt: { vk: VK_LMENU }, menu: { vk: VK_LMENU }, lalt: { vk: VK_LMENU }, ralt: { vk: VK_RMENU, ext: true },
  win: { vk: VK_LWIN, ext: true }, meta: { vk: VK_LWIN, ext: true }, super: { vk: VK_LWIN, ext: true }, cmd: { vk: VK_LWIN, ext: true },
  enter: { vk: 0x0d }, return: { vk: 0x0d },
  tab: { vk: 0x09 },
  esc: { vk: 0x1b }, escape: { vk: 0x1b },
  space: { vk: 0x20 },
  backspace: { vk: 0x08 },
  delete: { vk: 0x2e, ext: true }, del: { vk: 0x2e, ext: true },
  insert: { vk: 0x2d, ext: true },
  home: { vk: 0x24, ext: true }, end: { vk: 0x23, ext: true },
  pageup: { vk: 0x21, ext: true }, pagedown: { vk: 0x22, ext: true },
  left: { vk: 0x25, ext: true }, up: { vk: 0x26, ext: true }, right: { vk: 0x27, ext: true }, down: { vk: 0x28, ext: true },
  apps: { vk: 0x5d, ext: true }, menu_key: { vk: 0x5d, ext: true },
  capslock: { vk: 0x14 }, printscreen: { vk: 0x2c, ext: true },
  f1: { vk: 0x70 }, f2: { vk: 0x71 }, f3: { vk: 0x72 }, f4: { vk: 0x73 },
  f5: { vk: 0x74 }, f6: { vk: 0x75 }, f7: { vk: 0x76 }, f8: { vk: 0x77 },
  f9: { vk: 0x78 }, f10: { vk: 0x79 }, f11: { vk: 0x7a }, f12: { vk: 0x7b },
};

function resolveVk(name: string): { vk: number; ext: boolean; needsShift?: boolean } {
  const k = name.trim().toLowerCase();
  if (VK_MAP[k]) return { vk: VK_MAP[k].vk, ext: Boolean(VK_MAP[k].ext) };
  if (name.length === 1) {
    const code = name.charCodeAt(0);
    const upper = name.toUpperCase().charCodeAt(0);
    if ((upper >= 65 && upper <= 90) || (upper >= 48 && upper <= 57)) {
      return { vk: upper, ext: false };
    }
    const scanResult = user32.symbols.VkKeyScanW(code);
    if (scanResult !== -1) {
      const vk = scanResult & 0xff;
      const shiftState = (scanResult >> 8) & 0xff;
      return { vk, ext: false, needsShift: (shiftState & 1) !== 0 };
    }
  }
  throw new Error(`Unsupported key name: ${name}`);
}

const heldKeyVks = new Set<number>();

function sendKeyInput(vk: number, scan: number, flags: number): void {
  const buf = new ArrayBuffer(40);
  const view = new DataView(buf);
  view.setUint32(0, INPUT_KEYBOARD, true);
  view.setUint16(8, vk, true);
  view.setUint16(10, scan, true);
  view.setUint32(12, flags, true);
  view.setBigUint64(24, VIBEHARNESS_EXTRA_INFO, true);
  const sent = user32.symbols.SendInput(1, ptr(buf), 40);
  if (sent === 0) {
    const err = kernel32.symbols.GetLastError();
    throw new Error(`Win32 keyboard SendInput failed (sent=0, GetLastError=${err}).`);
  }
}

function sendKeyState(name: string, keyUp: boolean): void {
  const { vk, ext, needsShift } = resolveVk(name);
  if (!keyUp && needsShift) {
    const sScan = user32.symbols.MapVirtualKeyW(VK_LSHIFT, 0);
    sendKeyInput(VK_LSHIFT, sScan, 0);
    heldKeyVks.add(VK_LSHIFT);
  }
  const scan = user32.symbols.MapVirtualKeyW(vk, 0);
  const flags = (ext ? KEYEVENTF_EXTENDEDKEY : 0) | (keyUp ? KEYEVENTF_KEYUP : 0);
  if (keyUp) heldKeyVks.delete(vk);
  else heldKeyVks.add(vk);
  sendKeyInput(vk, scan, flags);
  if (keyUp && needsShift && heldKeyVks.has(VK_LSHIFT)) {
    const sScan = user32.symbols.MapVirtualKeyW(VK_LSHIFT, 0);
    sendKeyInput(VK_LSHIFT, sScan, KEYEVENTF_KEYUP);
    heldKeyVks.delete(VK_LSHIFT);
  }
}

function releaseStuckModifiers(): void {
  for (const vk of [...heldKeyVks].reverse()) {
    const isExt = vk === VK_RCONTROL || vk === VK_RMENU || vk === VK_LWIN || vk === VK_RWIN;
    const scan = user32.symbols.MapVirtualKeyW(vk, 0);
    try { sendKeyInput(vk, scan, (isExt ? KEYEVENTF_EXTENDEDKEY : 0) | KEYEVENTF_KEYUP); } catch {}
    heldKeyVks.delete(vk);
  }
  for (const mod of ALL_MODIFIER_VKS) {
    if ((user32.symbols.GetAsyncKeyState(mod.vk) & 0x8000) !== 0) {
      const scan = user32.symbols.MapVirtualKeyW(mod.vk, 0);
      try {
        sendKeyInput(mod.vk, scan, (mod.ext ? KEYEVENTF_EXTENDEDKEY : 0) | KEYEVENTF_KEYUP);
      } catch {}
    }
  }
}

function buttonFlags(button?: string): { down: number; up: number } {
  if (button === "right") return { down: MOUSEEVENTF_RIGHTDOWN, up: MOUSEEVENTF_RIGHTUP };
  if (button === "middle") return { down: MOUSEEVENTF_MIDDLEDOWN, up: MOUSEEVENTF_MIDDLEUP };
  return { down: MOUSEEVENTF_LEFTDOWN, up: MOUSEEVENTF_LEFTUP };
}

function readFeedbackInternal(): InputFeedback & { _fgHwnd: number; _underHwnd: number } {
  const ptBuf = new Int32Array(2);
  user32.symbols.GetCursorPos(ptr(ptBuf));
  const cx = ptBuf[0] ?? 0;
  const cy = ptBuf[1] ?? 0;
  const packedPoint = (BigInt(cy) << 32n) | BigInt(cx >>> 0);
  const fg = user32.symbols.GetForegroundWindow() as unknown as number;
  const under = user32.symbols.WindowFromPoint(packedPoint) as unknown as number;
  const rootUnder = under ? (user32.symbols.GetAncestor(under, GA_ROOT) as unknown as number) : 0;
  const selfRid = getSelfIntegrityRid();
  return {
    foregroundWindow: describeWindow(fg),
    windowUnderCursor: describeWindow(rootUnder || under),
    cursorPos: { x: cx, y: cy },
    doubleClickTimeMs: user32.symbols.GetDoubleClickTime(),
    ...(selfRid ? { callerIntegrity: formatIntegrityRid(selfRid) } : {}),
    _fgHwnd: fg,
    _underHwnd: rootUnder || under,
  };
}

function readFeedbackSync(): InputFeedback {
  const { _fgHwnd, _underHwnd, ...pub } = readFeedbackInternal();
  return pub;
}

function listVisibleWindowsSync(): { foregroundWindow: WindowDescriptor | null; windows: WindowDescriptor[] } {
  const fg = user32.symbols.GetForegroundWindow() as unknown as number;
  const windows: WindowDescriptor[] = [];
  let zOrder = 0;
  const rectBuf = new Int32Array(4);
  const cb = new JSCallback(
    (hwnd: number) => {
      if (!user32.symbols.IsWindowVisible(hwnd)) return true;
      if (user32.symbols.IsIconic(hwnd)) return true;
      if (isWindowCloaked(hwnd)) return true;
      const title = readWindowTitle(hwnd);
      if (!title) return true;
      const className = readWindowClass(hwnd);
      if (className === "Windows.UI.Core.CoreWindow" && title === "Windows 输入体验") return true;
      if (!user32.symbols.GetWindowRect(hwnd, ptr(rectBuf))) return true;
      const left = rectBuf[0] ?? 0;
      const top = rectBuf[1] ?? 0;
      const right = rectBuf[2] ?? 0;
      const bottom = rectBuf[3] ?? 0;
      if (left <= -10000 || top <= -10000) return true;
      const width = right - left;
      const height = bottom - top;
      if (width <= 10 || height <= 10) return true;
      windows.push({
        zOrder: zOrder++,
        isForeground: hwnd === fg,
        handle: String(hwnd),
        title,
        className,
        x: left,
        y: top,
        width,
        height,
      });
      return windows.length < 60;
    },
    { args: [FFIType.ptr, FFIType.i64], returns: FFIType.bool },
  );
  try {
    user32.symbols.EnumWindows(cb.ptr, 0n);
  } finally {
    cb.close();
  }
  return {
    foregroundWindow: describeWindow(fg),
    windows,
  };
}

function focusDesktopSync(): boolean {
  const progmanCls = wideStr("Progman");
  const defViewCls = wideStr("SHELLDLL_DefView");
  const listViewCls = wideStr("SysListView32");
  const workerCls = wideStr("WorkerW");

  const progman = user32.symbols.FindWindowW(ptr(progmanCls), null) as unknown as number;
  let defView = progman ? (user32.symbols.FindWindowExW(progman, null, ptr(defViewCls), null) as unknown as number) : 0;
  let target = progman;
  if (!defView) {
    let worker = 0;
    while ((worker = user32.symbols.FindWindowExW(null, worker || null, ptr(workerCls), null) as unknown as number) !== 0) {
      defView = user32.symbols.FindWindowExW(worker, null, ptr(defViewCls), null) as unknown as number;
      if (defView) {
        target = worker;
        break;
      }
    }
  }
  if (!target) return false;
  user32.symbols.SetForegroundWindow(target);
  if (defView) {
    const lv = user32.symbols.FindWindowExW(defView, null, ptr(listViewCls), null) as unknown as number;
    if (lv) user32.symbols.SetForegroundWindow(lv);
  }
  return true;
}

function buildAgentCursorDib(size = 32): Uint8Array {
  const xorBytes = size * size * 4;
  const andStride = Math.ceil(size / 32) * 4;
  const andBytes = andStride * size;
  const headerSize = 40;
  const buf = new ArrayBuffer(headerSize + xorBytes + andBytes);
  const view = new DataView(buf);
  view.setUint32(0, headerSize, true);
  view.setInt32(4, size, true);
  view.setInt32(8, size * 2, true);
  view.setUint16(12, 1, true);
  view.setUint16(14, 32, true);
  view.setUint32(16, 0, true);

  const poly: Array<[number, number]> = [
    [2, 2],
    [21, 12],
    [13, 15],
    [9, 24],
  ];
  const inside = (px: number, py: number) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i]!;
      const [xj, yj] = poly[j]!;
      if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi)) {
        c = !c;
      }
    }
    return c;
  };
  const nearEdge = (px: number, py: number) => {
    for (let d = -1.6; d <= 1.6; d += 0.8) {
      for (let e = -1.6; e <= 1.6; e += 0.8) {
        if (inside(px + d, py + e)) return true;
      }
    }
    return false;
  };

  for (let y = 0; y < size; y += 1) {
    const dibRow = size - 1 - y;
    for (let x = 0; x < size; x += 1) {
      const offset = headerSize + (dibRow * size + x) * 4;
      const inFill = inside(x + 0.5, y + 0.5);
      const inBorder = !inFill && nearEdge(x + 0.5, y + 0.5);
      if (inFill) {
        const t = Math.min(1, (x + y) / 36);
        const r = Math.round(56 + t * (139 - 56));
        const g = Math.round(189 + t * (92 - 189));
        const b = Math.round(248 + t * (246 - 248));
        view.setUint8(offset, b);
        view.setUint8(offset + 1, g);
        view.setUint8(offset + 2, r);
        view.setUint8(offset + 3, 255);
      } else if (inBorder) {
        view.setUint8(offset, 255);
        view.setUint8(offset + 1, 255);
        view.setUint8(offset + 2, 255);
        view.setUint8(offset + 3, 255);
      }
    }
  }
  const curBuf = new Uint8Array(4 + buf.byteLength);
  const curView = new DataView(curBuf.buffer);
  curView.setUint16(0, 2, true);
  curView.setUint16(2, 2, true);
  curBuf.set(new Uint8Array(buf), 4);
  return curBuf;
}

let takeoverCursorActive = false;
let cleanupRegistered = false;

function installTakeoverCursor(): void {
  // Leave the user's physical OS cursor unchanged; desktop host renders a
  // separate virtual Agent cursor overlay.
  if (!cleanupRegistered) {
    cleanupRegistered = true;
    process.once("exit", () => restoreTakeoverCursor());
  }
}

function restoreTakeoverCursor(): void {
  releaseStuckModifiers();
  if (!takeoverCursorActive) return;
  try {
    user32.symbols.SystemParametersInfoW(SPI_SETCURSORS, 0, null, 0);
  } catch {}
  takeoverCursorActive = false;
}

export function createWin32Driver(): DesktopDriver {
  return {
    platform: "win32",
    usesPhysicalCoords: true,

    enterTakeoverCursor() {
      installTakeoverCursor();
    },

    exitTakeoverCursor() {
      restoreTakeoverCursor();
    },

    async mouse(options: MouseOptions) {
      const preFb = readFeedbackInternal();
      const userCursorBefore = preFb.cursorPos;
      const shouldRestoreUserCursor = options.action !== "move" && options.action !== "mouse_down";
      let expectedEndPos: { x: number; y: number } | null = null;
      const absFlags = MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
      const restoreUserCursorIfUnmoved = () => {
        if (!shouldRestoreUserCursor || !expectedEndPos || !userCursorBefore) return;
        if (isPointNear(userCursorBefore, expectedEndPos.x, expectedEndPos.y, 2)) return;
        const current = readFeedbackSync().cursorPos;
        if (!isPointNear(current, expectedEndPos.x, expectedEndPos.y, 8)) return;
        try {
          const restoreNorm = toVirtualNormalized(userCursorBefore.x, userCursorBefore.y);
          sendMouseInput(MOUSEEVENTF_MOVE | absFlags, restoreNorm.normX, restoreNorm.normY);
        } catch {}
      };
      const fgBlock = detectUipiBlock(preFb._fgHwnd, "foreground window");
      if (fgBlock) {
        const { _fgHwnd, _underHwnd, ...pub } = preFb;
        return {
          ok: false,
          error: fgBlock.message,
          feedback: { ...pub, sentEvents: 0, uipiBlocked: true },
        };
      }
      const modifiers = options.modifiers ?? [];
      for (const m of modifiers) sendKeyState(m, false);
      let sentEvents = 0;
      let clickIntervalMs: number | undefined;
      let moveError: string | null = null;
      let moveFeedback: InputFeedback | undefined;
      try {
        const x = Math.round(options.x);
        const y = Math.round(options.y);
        const { clampedX, clampedY, normX, normY } = toVirtualNormalized(x, y);
        sentEvents += sendMouseInput(MOUSEEVENTF_MOVE | absFlags, normX, normY);
        sleepSync(50);

        let afterMoveFb = readFeedbackInternal();
        if (!isPointNear(afterMoveFb.cursorPos, clampedX, clampedY)) {
          sleepSync(25);
          afterMoveFb = readFeedbackInternal();
        }
        if (!isPointNear(afterMoveFb.cursorPos, clampedX, clampedY)) {
          const uipi = detectUipiBlock(afterMoveFb._fgHwnd, "foreground window")
            || detectUipiBlock(afterMoveFb._underHwnd, "window under cursor");
          const { _fgHwnd, _underHwnd, ...pub } = afterMoveFb;
          moveFeedback = {
            ...pub,
            expectedPos: { x: clampedX, y: clampedY },
            sentEvents,
            ...(uipi ? { uipiBlocked: true } : {}),
          };
          moveError = uipi
            ? uipi.message
            : `Win32 SendInput mouse move did not reach target (${clampedX}, ${clampedY}); cursor stayed at (${pub.cursorPos?.x ?? "?"}, ${pub.cursorPos?.y ?? "?"}).`;
        } else {
          expectedEndPos = { x: clampedX, y: clampedY };
          if (options.action !== "move") {
            const underBlock = detectUipiBlock(afterMoveFb._underHwnd, "target window under cursor");
            if (underBlock) {
              const { _fgHwnd, _underHwnd, ...pub } = afterMoveFb;
              moveFeedback = { ...pub, sentEvents, uipiBlocked: true };
              moveError = underBlock.message;
            }
          }
        }

        if (!moveError) {
          switch (options.action) {
            case "move":
              break;
            case "left_click":
            case "right_click":
            case "middle_click": {
              const btn = options.action === "right_click" ? "right" : options.action === "middle_click" ? "middle" : "left";
              const { down, up } = buttonFlags(btn);
              sentEvents += sendMouseInput(down);
              sleepSync(30);
              sentEvents += sendMouseInput(up);
              break;
            }
            case "double_click": {
              const underCls = afterMoveFb.windowUnderCursor?.className;
              if ((underCls === "Progman" || underCls === "WorkerW")
                && afterMoveFb.foregroundWindow?.handle !== afterMoveFb.windowUnderCursor?.handle) {
                focusDesktopSync();
                sleepSync(40);
                sentEvents += sendMouseInput(MOUSEEVENTF_MOVE | absFlags, normX, normY);
                sleepSync(25);
              }
              const { down, up } = buttonFlags("left");
              clickIntervalMs = 80;
              sentEvents += sendMouseInput(down);
              sleepSync(30);
              sentEvents += sendMouseInput(up);
              sleepSync(clickIntervalMs);
              sentEvents += sendMouseInput(down);
              sleepSync(30);
              sentEvents += sendMouseInput(up);
              break;
            }
            case "triple_click": {
              const { down, up } = buttonFlags("left");
              for (let i = 0; i < 3; i += 1) {
                if (i > 0) sleepSync(65);
                sentEvents += sendMouseInput(down);
                sleepSync(25);
                sentEvents += sendMouseInput(up);
              }
              break;
            }
            case "mouse_down":
              sentEvents += sendMouseInput(buttonFlags(options.button).down);
              break;
            case "mouse_up":
              sentEvents += sendMouseInput(buttonFlags(options.button).up);
              break;
            case "drag": {
              const toX = Math.round(options.toX ?? x);
              const toY = Math.round(options.toY ?? y);
              const toNorm = toVirtualNormalized(toX, toY);
              sentEvents += sendMouseInput(MOUSEEVENTF_LEFTDOWN);
              sleepSync(60);
              sentEvents += sendMouseInput(MOUSEEVENTF_MOVE | absFlags, toNorm.normX, toNorm.normY);
              sleepSync(60);
              sentEvents += sendMouseInput(MOUSEEVENTF_LEFTUP);
              const afterDrag = readFeedbackSync();
              expectedEndPos = { x: toNorm.clampedX, y: toNorm.clampedY };
              if (!isPointNear(afterDrag.cursorPos, toNorm.clampedX, toNorm.clampedY)) {
                moveFeedback = {
                  ...afterDrag,
                  expectedPos: { x: toNorm.clampedX, y: toNorm.clampedY },
                  sentEvents,
                };
                moveError = `Win32 drag move did not reach target (${toNorm.clampedX}, ${toNorm.clampedY}); cursor ended at (${afterDrag.cursorPos?.x ?? "?"}, ${afterDrag.cursorPos?.y ?? "?"}).`;
              }
              break;
            }
            case "scroll": {
              const dy = Math.round(options.deltaY ?? 0);
              const dx = Math.round(options.deltaX ?? 0);
              if (dy !== 0) sentEvents += sendMouseInput(MOUSEEVENTF_WHEEL, 0, 0, dy);
              if (dx !== 0) sentEvents += sendMouseInput(MOUSEEVENTF_HWHEEL, 0, 0, dx);
              break;
            }
          }
        }
      } finally {
        for (let i = modifiers.length - 1; i >= 0; i -= 1) {
          sendKeyState(modifiers[i], true);
        }
      }
      if (moveError) {
        restoreUserCursorIfUnmoved();
        return { ok: false, error: moveError, feedback: moveFeedback };
      }
      sleepSync(120);
      const targetFeedback = readFeedbackSync();
      restoreUserCursorIfUnmoved();
      return {
        ok: true,
        feedback: {
          ...targetFeedback,
          sentEvents,
          ...(clickIntervalMs !== undefined ? { clickIntervalMs } : {}),
        },
      };
    },

    async keyboard(options: KeyboardOptions) {
      const preFb = readFeedbackInternal();
      const fgBlock = detectUipiBlock(preFb._fgHwnd, "foreground window");
      if (fgBlock) {
        const { _fgHwnd, _underHwnd, ...pub } = preFb;
        return { ok: false, error: fgBlock.message, feedback: { ...pub, uipiBlocked: true } };
      }
      switch (options.action) {
        case "type": {
          releaseStuckModifiers();
          const text = options.text ?? "";
          for (const ch of text) {
            if (ch === "\r") continue;
            if (ch === "\n") {
              sendKeyInput(0x0d, 0x1c, 0);
              sendKeyInput(0x0d, 0x1c, KEYEVENTF_KEYUP);
              continue;
            }
            const code = ch.charCodeAt(0);
            sendKeyInput(0, code, KEYEVENTF_UNICODE);
            sendKeyInput(0, code, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
          }
          break;
        }
        case "key":
        case "hotkey": {
          releaseStuckModifiers();
          const keys = options.keys ?? [];
          try {
            for (const k of keys) sendKeyState(k, false);
            sleepSync(15);
          } finally {
            for (let i = keys.length - 1; i >= 0; i -= 1) {
              try { sendKeyState(keys[i], true); } catch {}
            }
            releaseStuckModifiers();
          }
          break;
        }
        case "key_down":
          for (const k of options.keys ?? []) sendKeyState(k, false);
          break;
        case "key_up":
          for (const k of options.keys ?? []) sendKeyState(k, true);
          break;
      }
      sleepSync(30);
      return { ok: true, feedback: readFeedbackSync() };
    },

    async listWindows() {
      const { foregroundWindow, windows } = listVisibleWindowsSync();
      return { ok: true, foregroundWindow, windows };
    },

    async focusWindow(titleOrHandle: string) {
      const needle = titleOrHandle.trim().toLowerCase();
      if (needle === "desktop" || needle === "桌面") {
        const ok = focusDesktopSync();
        if (!ok) return { ok: false, error: "Failed to locate Desktop (Progman/WorkerW) window." };
        sleepSync(40);
        const fb = readFeedbackSync();
        return { ok: true, focused: fb.foregroundWindow, feedback: fb };
      }
      const { windows } = listVisibleWindowsSync();
      const matched = windows.find(
        (w) => w.title.toLowerCase().includes(needle) || (w.handle && w.handle === titleOrHandle.trim()),
      );
      if (!matched || !matched.handle) {
        return { ok: false, error: `Window not found matching "${titleOrHandle}".` };
      }
      const hwnd = Number(matched.handle);
      if (user32.symbols.IsIconic(hwnd)) user32.symbols.ShowWindow(hwnd, SW_RESTORE);
      user32.symbols.SetForegroundWindow(hwnd);
      sleepSync(40);
      return { ok: true, focused: matched, feedback: readFeedbackSync() };
    },

    async getFeedback() {
      return readFeedbackSync();
    },
  };
}
