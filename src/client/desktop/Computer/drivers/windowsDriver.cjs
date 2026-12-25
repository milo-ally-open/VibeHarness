/**
 * Native Windows desktop input & window driver built directly on Win32 APIs via koffi.
 *
 * Replaces the legacy PowerShell + C# Add-Type bridge:
 * - Zero PowerShell subprocesses, zero runtime C# compilation, zero temporary scripts.
 * - Non-blocking async delays with immediate abort-epoch cancellation.
 * - Automatic modifier tracking and stuck-key cleanup (prevents Ctrl/Alt/Shift/Win hijacking).
 * - Non-intrusive physical Esc detection via GetAsyncKeyState(VK_ESCAPE).
 */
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
const VK_ESCAPE = 0x1b;
const VIBEHARNESS_EXTRA_INFO = 0x56484355n;

const ALL_MODIFIER_VKS = [
  { vk: 0xa0, ext: false }, // VK_LSHIFT
  { vk: 0xa1, ext: false }, // VK_RSHIFT
  { vk: 0x10, ext: false }, // VK_SHIFT
  { vk: 0xa2, ext: false }, // VK_LCONTROL
  { vk: 0xa3, ext: true },  // VK_RCONTROL
  { vk: 0x11, ext: false }, // VK_CONTROL
  { vk: 0xa4, ext: false }, // VK_LMENU (Left Alt)
  { vk: 0xa5, ext: true },  // VK_RMENU (Right Alt)
  { vk: 0x12, ext: false }, // VK_MENU
  { vk: 0x5b, ext: true },  // VK_LWIN
  { vk: 0x5c, ext: true },  // VK_RWIN
];

const VK_MAP = {
  ctrl: { vk: 0xa2, ext: false },
  control: { vk: 0xa2, ext: false },
  lctrl: { vk: 0xa2, ext: false },
  rctrl: { vk: 0xa3, ext: true },
  shift: { vk: 0xa0, ext: false },
  lshift: { vk: 0xa0, ext: false },
  rshift: { vk: 0xa1, ext: false },
  alt: { vk: 0xa4, ext: false },
  menu: { vk: 0xa4, ext: false },
  lalt: { vk: 0xa4, ext: false },
  ralt: { vk: 0xa5, ext: true },
  win: { vk: 0x5b, ext: true },
  meta: { vk: 0x5b, ext: true },
  super: { vk: 0x5b, ext: true },
  cmd: { vk: 0x5b, ext: true },
  enter: { vk: 0x0d, ext: false },
  return: { vk: 0x0d, ext: false },
  tab: { vk: 0x09, ext: false },
  esc: { vk: 0x1b, ext: false },
  escape: { vk: 0x1b, ext: false },
  space: { vk: 0x20, ext: false },
  backspace: { vk: 0x08, ext: false },
  delete: { vk: 0x2e, ext: true },
  del: { vk: 0x2e, ext: true },
  insert: { vk: 0x2d, ext: true },
  home: { vk: 0x24, ext: true },
  end: { vk: 0x23, ext: true },
  pageup: { vk: 0x21, ext: true },
  pagedown: { vk: 0x22, ext: true },
  left: { vk: 0x25, ext: true },
  up: { vk: 0x26, ext: true },
  right: { vk: 0x27, ext: true },
  down: { vk: 0x28, ext: true },
  apps: { vk: 0x5d, ext: true },
  menu_key: { vk: 0x5d, ext: true },
  capslock: { vk: 0x14, ext: false },
  printscreen: { vk: 0x2c, ext: true },
  f1: { vk: 0x70, ext: false },
  f2: { vk: 0x71, ext: false },
  f3: { vk: 0x72, ext: false },
  f4: { vk: 0x73, ext: false },
  f5: { vk: 0x74, ext: false },
  f6: { vk: 0x75, ext: false },
  f7: { vk: 0x76, ext: false },
  f8: { vk: 0x77, ext: false },
  f9: { vk: 0x78, ext: false },
  f10: { vk: 0x79, ext: false },
  f11: { vk: 0x7a, ext: false },
  f12: { vk: 0x7b, ext: false },
};

function buildAgentCursorDib(size = 32) {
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

  const poly = [
    [2, 2],
    [21, 12],
    [13, 15],
    [9, 24],
  ];
  const inside = (px, py) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi)) {
        c = !c;
      }
    }
    return c;
  };
  const nearEdge = (px, py) => {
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

function createWindowsDriver() {
  let api = null;
  let takeoverCursorActive = false;
  let exitHookRegistered = false;
  const heldVirtualKeys = new Set();
  const heldMouseButtons = new Set();

  function ensureApi() {
    if (api) return api;
    const koffi = require("koffi");
    const POINT = koffi.struct("VH_POINT", { x: "int", y: "int" });
    const RECT = koffi.struct("VH_RECT", { left: "int", top: "int", right: "int", bottom: "int" });
    const EnumWindowsProc = koffi.proto("bool __stdcall VH_EnumWindowsProc(uintptr_t hwnd, intptr_t lParam)");

    const user32 = koffi.load("user32.dll");
    const kernel32 = koffi.load("kernel32.dll");
    const dwmapi = koffi.load("dwmapi.dll");

    const fn = {
      GetLastError: kernel32.func("uint32 __stdcall GetLastError()"),
      SetProcessDpiAwarenessContext: user32.func("bool __stdcall SetProcessDpiAwarenessContext(intptr_t value)"),
      SetProcessDPIAware: user32.func("bool __stdcall SetProcessDPIAware()"),
      GetSystemMetrics: user32.func("int __stdcall GetSystemMetrics(int nIndex)"),
      SendInput: user32.func("uint32 __stdcall SendInput(uint32 cInputs, void *pInputs, int cbSize)"),
      GetDoubleClickTime: user32.func("uint32 __stdcall GetDoubleClickTime()"),
      GetCursorPos: user32.func("bool __stdcall GetCursorPos(_Out_ VH_POINT *lpPoint)"),
      GetAsyncKeyState: user32.func("int16 __stdcall GetAsyncKeyState(int vKey)"),
      VkKeyScanW: user32.func("int16 __stdcall VkKeyScanW(uint16 ch)"),
      MapVirtualKeyW: user32.func("uint32 __stdcall MapVirtualKeyW(uint32 uCode, uint32 uMapType)"),
      GetForegroundWindow: user32.func("uintptr_t __stdcall GetForegroundWindow()"),
      SetForegroundWindow: user32.func("bool __stdcall SetForegroundWindow(uintptr_t hWnd)"),
      ShowWindow: user32.func("bool __stdcall ShowWindow(uintptr_t hWnd, int nCmdShow)"),
      WindowFromPoint: user32.func("uintptr_t __stdcall WindowFromPoint(int64 Point)"),
      GetAncestor: user32.func("uintptr_t __stdcall GetAncestor(uintptr_t hwnd, uint32 gaFlags)"),
      EnumWindows: user32.func("bool __stdcall EnumWindows(VH_EnumWindowsProc *lpEnumFunc, intptr_t lParam)"),
      IsWindowVisible: user32.func("bool __stdcall IsWindowVisible(uintptr_t hWnd)"),
      IsIconic: user32.func("bool __stdcall IsIconic(uintptr_t hWnd)"),
      GetWindowTextLengthW: user32.func("int __stdcall GetWindowTextLengthW(uintptr_t hWnd)"),
      GetWindowTextW: user32.func("int __stdcall GetWindowTextW(uintptr_t hWnd, _Out_ uint16 *lpString, int nMaxCount)"),
      GetClassNameW: user32.func("int __stdcall GetClassNameW(uintptr_t hWnd, _Out_ uint16 *lpClassName, int nMaxCount)"),
      GetWindowRect: user32.func("bool __stdcall GetWindowRect(uintptr_t hWnd, _Out_ VH_RECT *lpRect)"),
      FindWindowW: user32.func("uintptr_t __stdcall FindWindowW(uint16 *lpClassName, uint16 *lpWindowName)"),
      FindWindowExW: user32.func("uintptr_t __stdcall FindWindowExW(uintptr_t hWndParent, uintptr_t hWndChildAfter, uint16 *lpszClass, uint16 *lpszWindow)"),
      CreateIconFromResourceEx: user32.func("uintptr_t __stdcall CreateIconFromResourceEx(uint8 *presbits, uint32 dwResSize, bool fIcon, uint32 dwVer, int cxDesired, int cyDesired, uint32 Flags)"),
      CopyIcon: user32.func("uintptr_t __stdcall CopyIcon(uintptr_t hIcon)"),
      SetSystemCursor: user32.func("bool __stdcall SetSystemCursor(uintptr_t hcur, uint32 id)"),
      SystemParametersInfoW: user32.func("bool __stdcall SystemParametersInfoW(uint32 uiAction, uint32 uiParam, void *pvParam, uint32 fWinIni)"),
      DwmGetWindowAttribute: dwmapi.func("int32 __stdcall DwmGetWindowAttribute(uintptr_t hwnd, uint32 dwAttribute, _Out_ int32 *pvAttribute, uint32 cbAttribute)"),
      koffi,
      EnumWindowsProc,
      POINT,
      RECT,
    };

    try {
      if (!fn.SetProcessDpiAwarenessContext(-4)) {
        fn.SetProcessDPIAware();
      }
    } catch {
      try { fn.SetProcessDPIAware(); } catch {}
    }

    api = fn;
    return api;
  }

  function encodeMouseInput(flags, dx = 0, dy = 0, mouseData = 0) {
    return { kind: INPUT_MOUSE, flags, dx, dy, mouseData };
  }

  function encodeKeyboardInput(vk, scan, flags) {
    return { kind: INPUT_KEYBOARD, vk, scan, flags };
  }

  function sendInputBatch(items) {
    if (!items.length) return 0;
    const { SendInput, GetLastError } = ensureApi();
    const stride = 40;
    const buffer = new Uint8Array(items.length * stride);
    const view = new DataView(buffer.buffer);
    for (let i = 0; i < items.length; i += 1) {
      const base = i * stride;
      const item = items[i];
      if (item.kind === INPUT_MOUSE) {
        view.setUint32(base, INPUT_MOUSE, true);
        view.setInt32(base + 8, item.dx | 0, true);
        view.setInt32(base + 12, item.dy | 0, true);
        view.setInt32(base + 16, item.mouseData | 0, true);
        view.setUint32(base + 20, item.flags >>> 0, true);
        view.setBigUint64(base + 32, VIBEHARNESS_EXTRA_INFO, true);
      } else {
        view.setUint32(base, INPUT_KEYBOARD, true);
        view.setUint16(base + 8, item.vk & 0xffff, true);
        view.setUint16(base + 10, item.scan & 0xffff, true);
        view.setUint32(base + 12, item.flags >>> 0, true);
        view.setBigUint64(base + 24, VIBEHARNESS_EXTRA_INFO, true);
      }
    }
    const sent = SendInput(items.length, buffer, stride);
    if (sent === 0) {
      const err = GetLastError();
      throw new Error(
        `Win32 SendInput failed (sent=0, GetLastError=${err}). If targeting an elevated/Administrator window, UIPI may be blocking input injection from VibeHarness.`,
      );
    }
    return sent;
  }

  function toVirtualNormalized(x, y) {
    const { GetSystemMetrics } = ensureApi();
    const vWidth = GetSystemMetrics(SM_CXVIRTUALSCREEN);
    const vHeight = GetSystemMetrics(SM_CYVIRTUALSCREEN);
    if (vWidth > 1 && vHeight > 1) {
      const vLeft = GetSystemMetrics(SM_XVIRTUALSCREEN);
      const vTop = GetSystemMetrics(SM_YVIRTUALSCREEN);
      return {
        normX: Math.round(((x - vLeft) * 65535) / (vWidth - 1)),
        normY: Math.round(((y - vTop) * 65535) / (vHeight - 1)),
      };
    }
    const sw = Math.max(2, GetSystemMetrics(SM_CXSCREEN));
    const sh = Math.max(2, GetSystemMetrics(SM_CYSCREEN));
    return {
      normX: Math.round((x * 65535) / (sw - 1)),
      normY: Math.round((y * 65535) / (sh - 1)),
    };
  }

  function resolveKeyDescriptor(name) {
    const { VkKeyScanW, MapVirtualKeyW } = ensureApi();
    const normalized = String(name || "").trim().toLowerCase();
    const mapped = VK_MAP[normalized];
    if (mapped) {
      return {
        vk: mapped.vk,
        ext: mapped.ext,
        scan: MapVirtualKeyW(mapped.vk, 0),
        needsShift: false,
      };
    }
    if (name.length === 1) {
      const code = name.charCodeAt(0);
      const upper = name.toUpperCase().charCodeAt(0);
      if (upper >= 65 && upper <= 90) {
        return { vk: upper, ext: false, scan: MapVirtualKeyW(upper, 0), needsShift: false };
      }
      if (upper >= 48 && upper <= 57) {
        return { vk: upper, ext: false, scan: MapVirtualKeyW(upper, 0), needsShift: false };
      }
      const scanResult = VkKeyScanW(code);
      if (scanResult !== -1) {
        const vk = scanResult & 0xff;
        const shiftState = (scanResult >> 8) & 0xff;
        return {
          vk,
          ext: false,
          scan: MapVirtualKeyW(vk, 0),
          needsShift: (shiftState & 1) !== 0,
        };
      }
    }
    throw new Error(`Unsupported key name: ${name}`);
  }

  function releaseHeldInputs() {
    if (!api) return;
    const inputs = [];
    for (const btn of [...heldMouseButtons].reverse()) {
      const upFlag = btn === "right" ? MOUSEEVENTF_RIGHTUP : btn === "middle" ? MOUSEEVENTF_MIDDLEUP : MOUSEEVENTF_LEFTUP;
      inputs.push(encodeMouseInput(upFlag));
      heldMouseButtons.delete(btn);
    }
    const { MapVirtualKeyW, GetAsyncKeyState } = ensureApi();
    for (const vk of [...heldVirtualKeys].reverse()) {
      const isExt = vk === 0x5b || vk === 0x5c || vk === 0xa3 || vk === 0xa5
        || (vk >= 0x21 && vk <= 0x28) || vk === 0x2d || vk === 0x2e || vk === 0x5d;
      inputs.push(encodeKeyboardInput(
        vk,
        MapVirtualKeyW(vk, 0),
        (isExt ? KEYEVENTF_EXTENDEDKEY : 0) | KEYEVENTF_KEYUP,
      ));
      heldVirtualKeys.delete(vk);
    }
    for (const mod of ALL_MODIFIER_VKS) {
      if ((GetAsyncKeyState(mod.vk) & 0x8000) !== 0) {
        inputs.push(encodeKeyboardInput(
          mod.vk,
          MapVirtualKeyW(mod.vk, 0),
          (mod.ext ? KEYEVENTF_EXTENDEDKEY : 0) | KEYEVENTF_KEYUP,
        ));
      }
    }
    if (inputs.length > 0) {
      try { sendInputBatch(inputs); } catch {}
    }
  }

  function releaseStuckModifiersBeforeInput() {
    if (!api) return;
    const { GetAsyncKeyState, MapVirtualKeyW } = ensureApi();
    const releaseInputs = [];
    for (const mod of ALL_MODIFIER_VKS) {
      if (heldVirtualKeys.has(mod.vk) || (GetAsyncKeyState(mod.vk) & 0x8000) !== 0) {
        releaseInputs.push(encodeKeyboardInput(
          mod.vk,
          MapVirtualKeyW(mod.vk, 0),
          (mod.ext ? KEYEVENTF_EXTENDEDKEY : 0) | KEYEVENTF_KEYUP,
        ));
        heldVirtualKeys.delete(mod.vk);
      }
    }
    if (releaseInputs.length > 0) {
      try { sendInputBatch(releaseInputs); } catch {}
    }
  }

  function sendKeyDescriptorState(desc, keyUp) {
    const flags = (desc.ext ? KEYEVENTF_EXTENDEDKEY : 0) | (keyUp ? KEYEVENTF_KEYUP : 0);
    if (keyUp) {
      heldVirtualKeys.delete(desc.vk);
    } else {
      heldVirtualKeys.add(desc.vk);
    }
    sendInputBatch([encodeKeyboardInput(desc.vk, desc.scan, flags)]);
  }

  function wideStr(text) {
    const buf = new Uint16Array(text.length + 1);
    for (let i = 0; i < text.length; i += 1) buf[i] = text.charCodeAt(i);
    return buf;
  }

  function readWindowTitle(hwnd) {
    if (!hwnd) return "";
    const { GetWindowTextLengthW, GetWindowTextW } = ensureApi();
    const len = GetWindowTextLengthW(hwnd);
    if (len <= 0) return "";
    const buf = new Uint16Array(len + 1);
    const copied = GetWindowTextW(hwnd, buf, buf.length);
    if (copied <= 0) return "";
    return String.fromCharCode(...buf.subarray(0, copied)).trim();
  }

  function readWindowClass(hwnd) {
    if (!hwnd) return "";
    const { GetClassNameW } = ensureApi();
    const buf = new Uint16Array(128);
    const copied = GetClassNameW(hwnd, buf, buf.length);
    if (copied <= 0) return "";
    return String.fromCharCode(...buf.subarray(0, copied));
  }

  function isWindowCloaked(hwnd) {
    const { DwmGetWindowAttribute } = ensureApi();
    const out = [0];
    const hr = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out, 4);
    return hr === 0 && out[0] !== 0;
  }

  function describeWindow(hwnd) {
    if (!hwnd) return null;
    return {
      handle: String(hwnd),
      title: readWindowTitle(hwnd),
      className: readWindowClass(hwnd),
    };
  }

  function readFeedback() {
    const {
      GetCursorPos,
      GetForegroundWindow,
      WindowFromPoint,
      GetAncestor,
      GetDoubleClickTime,
    } = ensureApi();
    const pt = {};
    GetCursorPos(pt);
    const cx = pt.x ?? 0;
    const cy = pt.y ?? 0;
    const packedPoint = (BigInt(cy) << 32n) | BigInt(cx >>> 0);
    const fg = Number(GetForegroundWindow() || 0);
    const under = Number(WindowFromPoint(packedPoint) || 0);
    const rootUnder = under ? Number(GetAncestor(under, GA_ROOT) || 0) : 0;
    return {
      foregroundWindow: describeWindow(fg),
      windowUnderCursor: describeWindow(rootUnder || under),
      cursorPos: { x: cx, y: cy },
      doubleClickTimeMs: GetDoubleClickTime(),
    };
  }

  function listVisibleWindows() {
    const {
      koffi,
      EnumWindows,
      EnumWindowsProc,
      GetForegroundWindow,
      IsWindowVisible,
      IsIconic,
      GetWindowRect,
    } = ensureApi();
    const fg = Number(GetForegroundWindow() || 0);
    const windows = [];
    let zOrder = 0;
    const rect = {};
    const cb = koffi.register((hwnd) => {
      const h = Number(hwnd);
      if (!IsWindowVisible(h)) return true;
      if (IsIconic(h)) return true;
      if (isWindowCloaked(h)) return true;
      const title = readWindowTitle(h);
      if (!title) return true;
      const className = readWindowClass(h);
      if (className === "Windows.UI.Core.CoreWindow" && title === "Windows 输入体验") return true;
      if (!GetWindowRect(h, rect)) return true;
      if (rect.left <= -10000 || rect.top <= -10000) return true;
      const width = rect.right - rect.left;
      const height = rect.bottom - rect.top;
      if (width <= 10 || height <= 10) return true;
      windows.push({
        zOrder: zOrder++,
        isForeground: h === fg,
        handle: String(h),
        title,
        className,
        x: rect.left,
        y: rect.top,
        width,
        height,
      });
      return windows.length < 60;
    }, koffi.pointer(EnumWindowsProc));
    try {
      EnumWindows(cb, 0);
    } finally {
      koffi.unregister(cb);
    }
    return {
      foregroundWindow: describeWindow(fg),
      windows,
    };
  }

  function focusDesktop() {
    const { FindWindowW, FindWindowExW, SetForegroundWindow } = ensureApi();
    const progmanCls = wideStr("Progman");
    const defViewCls = wideStr("SHELLDLL_DefView");
    const listViewCls = wideStr("SysListView32");
    const workerCls = wideStr("WorkerW");

    const progman = Number(FindWindowW(progmanCls, null) || 0);
    let defView = progman ? Number(FindWindowExW(progman, 0, defViewCls, null) || 0) : 0;
    let target = progman;
    if (!defView) {
      let worker = 0;
      while ((worker = Number(FindWindowExW(0, worker, workerCls, null) || 0)) !== 0) {
        defView = Number(FindWindowExW(worker, 0, defViewCls, null) || 0);
        if (defView) {
          target = worker;
          break;
        }
      }
    }
    if (!target) return false;
    SetForegroundWindow(target);
    if (defView) {
      const lv = Number(FindWindowExW(defView, 0, listViewCls, null) || 0);
      if (lv) SetForegroundWindow(lv);
    }
    return true;
  }

  function delayAbortable(ms, shouldAbort) {
    if (ms <= 0) return Promise.resolve();
    if (typeof shouldAbort !== "function") {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }
    return new Promise((resolve, reject) => {
      if (shouldAbort()) {
        reject(new Error("Computer Use interrupted by user (Esc)."));
        return;
      }
      const step = Math.min(20, ms);
      const started = Date.now();
      const timer = setInterval(() => {
        if (shouldAbort()) {
          clearInterval(timer);
          reject(new Error("Computer Use interrupted by user (Esc)."));
          return;
        }
        if (Date.now() - started >= ms) {
          clearInterval(timer);
          resolve();
        }
      }, step);
    });
  }

  function buttonFlags(button) {
    if (button === "right") return { down: MOUSEEVENTF_RIGHTDOWN, up: MOUSEEVENTF_RIGHTUP, name: "right" };
    if (button === "middle") return { down: MOUSEEVENTF_MIDDLEDOWN, up: MOUSEEVENTF_MIDDLEUP, name: "middle" };
    return { down: MOUSEEVENTF_LEFTDOWN, up: MOUSEEVENTF_LEFTUP, name: "left" };
  }

  function enterTakeoverCursor() {
    try {
      const { CreateIconFromResourceEx, CopyIcon, SetSystemCursor } = ensureApi();
      const dib = buildAgentCursorDib(32);
      const hCur = CreateIconFromResourceEx(dib, dib.byteLength, false, 0x00030000, 32, 32, 0);
      if (!hCur) return;
      for (const id of [OCR_NORMAL, OCR_IBEAM, OCR_HAND]) {
        const copy = CopyIcon(hCur);
        if (copy) SetSystemCursor(copy, id);
      }
      takeoverCursorActive = true;
      if (!exitHookRegistered) {
        exitHookRegistered = true;
        process.once("exit", () => exitTakeoverCursor());
      }
    } catch {
      // Best-effort OS cursor visual swap
    }
  }

  function exitTakeoverCursor() {
    releaseHeldInputs();
    if (!takeoverCursorActive) return;
    try {
      const { SystemParametersInfoW } = ensureApi();
      SystemParametersInfoW(SPI_SETCURSORS, 0, null, 0);
    } catch {}
    takeoverCursorActive = false;
  }

  function resetEscLatch() {
    try {
      const { GetAsyncKeyState } = ensureApi();
      GetAsyncKeyState(VK_ESCAPE);
    } catch {}
  }

  function pollEscPressed() {
    try {
      const { GetAsyncKeyState } = ensureApi();
      const state = GetAsyncKeyState(VK_ESCAPE);
      return (state & 0x8000) !== 0 || (state & 1) !== 0;
    } catch {
      return false;
    }
  }

  async function execute(command, context = {}) {
    const shouldAbort = context.shouldAbort;
    const assertActive = () => {
      if (typeof shouldAbort === "function" && shouldAbort()) {
        throw new Error("Computer Use interrupted by user (Esc).");
      }
    };

    switch (command.op) {
      case "mouse": {
        assertActive();
        const modDescs = (Array.isArray(command.modifiers) ? command.modifiers : [])
          .map((m) => resolveKeyDescriptor(String(m)));
        for (const desc of modDescs) sendKeyDescriptorState(desc, false);
        let sentEvents = 0;
        let clickIntervalMs;
        const absFlags = MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        try {
          const x = Math.round(Number(command.x) || 0);
          const y = Math.round(Number(command.y) || 0);
          const { normX, normY } = toVirtualNormalized(x, y);
          sentEvents += sendInputBatch([encodeMouseInput(MOUSEEVENTF_MOVE | absFlags, normX, normY)]);
          await delayAbortable(45, shouldAbort);

          switch (command.action) {
            case "move":
              break;
            case "left_click":
            case "right_click":
            case "middle_click": {
              const btn = buttonFlags(
                command.action === "right_click" ? "right" : command.action === "middle_click" ? "middle" : "left",
              );
              sentEvents += sendInputBatch([encodeMouseInput(btn.down)]);
              await delayAbortable(25, shouldAbort);
              sentEvents += sendInputBatch([encodeMouseInput(btn.up)]);
              break;
            }
            case "double_click": {
              const preFb = readFeedback();
              const underCls = preFb.windowUnderCursor?.className;
              if ((underCls === "Progman" || underCls === "WorkerW")
                && preFb.foregroundWindow?.handle !== preFb.windowUnderCursor?.handle) {
                focusDesktop();
                await delayAbortable(35, shouldAbort);
                sentEvents += sendInputBatch([encodeMouseInput(MOUSEEVENTF_MOVE | absFlags, normX, normY)]);
                await delayAbortable(20, shouldAbort);
              }
              const btn = buttonFlags("left");
              clickIntervalMs = 75;
              sentEvents += sendInputBatch([encodeMouseInput(btn.down)]);
              await delayAbortable(25, shouldAbort);
              sentEvents += sendInputBatch([encodeMouseInput(btn.up)]);
              await delayAbortable(clickIntervalMs, shouldAbort);
              sentEvents += sendInputBatch([encodeMouseInput(btn.down)]);
              await delayAbortable(25, shouldAbort);
              sentEvents += sendInputBatch([encodeMouseInput(btn.up)]);
              break;
            }
            case "triple_click": {
              const btn = buttonFlags("left");
              for (let i = 0; i < 3; i += 1) {
                if (i > 0) await delayAbortable(60, shouldAbort);
                sentEvents += sendInputBatch([encodeMouseInput(btn.down)]);
                await delayAbortable(20, shouldAbort);
                sentEvents += sendInputBatch([encodeMouseInput(btn.up)]);
              }
              break;
            }
            case "mouse_down": {
              const btn = buttonFlags(command.button);
              heldMouseButtons.add(btn.name);
              sentEvents += sendInputBatch([encodeMouseInput(btn.down)]);
              break;
            }
            case "mouse_up": {
              const btn = buttonFlags(command.button);
              heldMouseButtons.delete(btn.name);
              sentEvents += sendInputBatch([encodeMouseInput(btn.up)]);
              break;
            }
            case "drag": {
              const toX = Math.round(command.toX ?? x);
              const toY = Math.round(command.toY ?? y);
              const toNorm = toVirtualNormalized(toX, toY);
              heldMouseButtons.add("left");
              try {
                sentEvents += sendInputBatch([encodeMouseInput(MOUSEEVENTF_LEFTDOWN)]);
                await delayAbortable(55, shouldAbort);
                sentEvents += sendInputBatch([encodeMouseInput(MOUSEEVENTF_MOVE | absFlags, toNorm.normX, toNorm.normY)]);
                await delayAbortable(55, shouldAbort);
                sentEvents += sendInputBatch([encodeMouseInput(MOUSEEVENTF_LEFTUP)]);
              } finally {
                heldMouseButtons.delete("left");
              }
              break;
            }
            case "scroll": {
              const dy = Math.round(Number(command.deltaY) || 0);
              const dx = Math.round(Number(command.deltaX) || 0);
              if (dy !== 0) sentEvents += sendInputBatch([encodeMouseInput(MOUSEEVENTF_WHEEL, 0, 0, dy)]);
              if (dx !== 0) sentEvents += sendInputBatch([encodeMouseInput(MOUSEEVENTF_HWHEEL, 0, 0, dx)]);
              break;
            }
            default:
              return { ok: false, error: `Unsupported mouse action: ${command.action}` };
          }
        } finally {
          for (let i = modDescs.length - 1; i >= 0; i -= 1) {
            try { sendKeyDescriptorState(modDescs[i], true); } catch {}
          }
        }
        await delayAbortable(80, shouldAbort);
        return {
          ok: true,
          feedback: {
            ...readFeedback(),
            sentEvents,
            ...(clickIntervalMs !== undefined ? { clickIntervalMs } : {}),
          },
        };
      }

      case "keyboard": {
        assertActive();
        const action = String(command.action || "type");
        switch (action) {
          case "type": {
            // Ensure no stuck Ctrl/Alt/Shift/Win turns typed text into accidental hotkeys.
            releaseStuckModifiersBeforeInput();
            const text = String(command.text ?? "");
            const batch = [];
            for (let i = 0; i < text.length; i += 1) {
              const code = text.charCodeAt(i);
              if (code === 0x0d) continue;
              if (code === 0x0a) {
                batch.push(encodeKeyboardInput(0x0d, 0x1c, 0));
                batch.push(encodeKeyboardInput(0x0d, 0x1c, KEYEVENTF_KEYUP));
              } else {
                batch.push(encodeKeyboardInput(0, code, KEYEVENTF_UNICODE));
                batch.push(encodeKeyboardInput(0, code, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
              }
              if (batch.length >= 64) {
                assertActive();
                sendInputBatch(batch.splice(0, batch.length));
                await delayAbortable(2, shouldAbort);
              }
            }
            if (batch.length > 0) {
              assertActive();
              sendInputBatch(batch);
            }
            break;
          }
          case "key":
          case "hotkey": {
            releaseStuckModifiersBeforeInput();
            const keys = Array.isArray(command.keys) ? command.keys.map(String) : [];
            const descs = keys.map(resolveKeyDescriptor);
            const pressed = [];
            try {
              for (const desc of descs) {
                if (desc.needsShift && !pressed.some((p) => p.vk === 0xa0)) {
                  const shiftDesc = resolveKeyDescriptor("shift");
                  sendKeyDescriptorState(shiftDesc, false);
                  pressed.push(shiftDesc);
                }
                sendKeyDescriptorState(desc, false);
                pressed.push(desc);
              }
              await delayAbortable(15, shouldAbort);
            } finally {
              for (let i = pressed.length - 1; i >= 0; i -= 1) {
                try { sendKeyDescriptorState(pressed[i], true); } catch {}
              }
              releaseStuckModifiersBeforeInput();
            }
            break;
          }
          case "key_down": {
            const keys = Array.isArray(command.keys) ? command.keys.map(String) : [];
            const descs = keys.map(resolveKeyDescriptor);
            for (const desc of descs) sendKeyDescriptorState(desc, false);
            break;
          }
          case "key_up": {
            const keys = Array.isArray(command.keys) ? command.keys.map(String) : [];
            const descs = keys.map(resolveKeyDescriptor);
            for (const desc of descs) sendKeyDescriptorState(desc, true);
            break;
          }
          default:
            return { ok: false, error: `Unsupported keyboard action: ${action}` };
        }
        await delayAbortable(25, shouldAbort);
        return { ok: true, feedback: readFeedback() };
      }

      case "windows": {
        const list = listVisibleWindows();
        if (command.action === "focus") {
          const needle = String(command.title || "").trim().toLowerCase();
          if (needle === "desktop" || needle === "桌面") {
            const ok = focusDesktop();
            if (!ok) return { ok: false, error: "Failed to focus desktop window." };
            await delayAbortable(35, shouldAbort);
            const fb = readFeedback();
            return { ok: true, focused: fb.foregroundWindow, feedback: fb };
          }
          const matched = list.windows.find(
            (w) => w.title.toLowerCase().includes(needle) || w.handle === String(command.title || "").trim(),
          );
          if (!matched) {
            return {
              ok: false,
              error: `Window not found: ${command.title}`,
              foregroundWindow: list.foregroundWindow,
              windows: list.windows,
            };
          }
          const { ShowWindow, SetForegroundWindow } = ensureApi();
          const hwnd = Number(matched.handle);
          ShowWindow(hwnd, SW_RESTORE);
          SetForegroundWindow(hwnd);
          await delayAbortable(35, shouldAbort);
          return { ok: true, focused: matched, feedback: readFeedback() };
        }
        return { ok: true, ...list };
      }

      default:
        return { ok: false, error: `Unsupported computer op: ${command.op}` };
    }
  }

  return {
    usesPhysicalCoords: true,
    execute,
    enterTakeoverCursor,
    exitTakeoverCursor,
    releaseAllModifiers: releaseHeldInputs,
    resetEscLatch,
    pollEscPressed,
    dispose() {
      exitTakeoverCursor();
    },
  };
}

module.exports = { createWindowsDriver };
