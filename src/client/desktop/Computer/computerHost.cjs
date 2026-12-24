/**
 * 跨平台桌面级 ComputerUse 控制桥（Electron 主进程）。
 *
 * 复用 browserHost 的回环 HTTP + token 通道（/computer/command）：
 * - screenshot: 通过 Electron desktopCapturer 抓取主屏并缩放到 <= 1568px 宽（Windows/macOS/Linux 通用）。
 * - mouse / keyboard / windows: 按平台路由到原生无外部编译依赖的执行器：
 *   - win32: 常驻 PowerShell + user32.dll P/Invoke（DPI 感知 + Unicode 输入 + 窗口控制）
 *   - darwin: macOS JXA (osascript -l JavaScript) + CoreGraphics/AppKit CGEvent
 *   - linux: xdotool / wmctrl（X11 键鼠与窗口控制）
 * - Agent 专用桌面鼠标 + 状态胶囊：透明穿透悬浮窗随鼠标操作移动并播放点击波纹，截图前自动隐藏。
 */
const { execFile, spawn } = require("node:child_process");
const readline = require("node:readline");
const electron = require("electron");

const SCREENSHOT_MAX_WIDTH = 1568;
const SCREENSHOT_MAX_BASE64 = 3_000_000;
const WORKER_TIMEOUT_MS = 12_000;

const POWERSHELL_WORKER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class VhDesktopNative {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public InputUnion u;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    public const uint INPUT_KEYBOARD = 1;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_UNICODE = 0x0004;

    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    public const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    public const uint MOUSEEVENTF_WHEEL = 0x0800;
    public const uint MOUSEEVENTF_HWHEEL = 0x01000;

    public static void SendUnicodeText(string text) {
        if (string.IsNullOrEmpty(text)) return;
        var list = new List<INPUT>(text.Length * 2);
        foreach (char ch in text) {
            if (ch == '\r') continue;
            if (ch == '\n') {
                list.Add(KeyInput(0x0D, 0, 0));
                list.Add(KeyInput(0x0D, 0, KEYEVENTF_KEYUP));
                continue;
            }
            list.Add(KeyInput(0, (ushort)ch, KEYEVENTF_UNICODE));
            list.Add(KeyInput(0, (ushort)ch, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
        }
        if (list.Count > 0) {
            SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
        }
    }

    public static void SendVirtualKeys(ushort[] keys) {
        if (keys == null || keys.Length == 0) return;
        var list = new List<INPUT>(keys.Length * 2);
        for (int i = 0; i < keys.Length; i++) {
            list.Add(KeyInput(keys[i], 0, 0));
        }
        for (int i = keys.Length - 1; i >= 0; i--) {
            list.Add(KeyInput(keys[i], 0, KEYEVENTF_KEYUP));
        }
        SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
    }

    private static INPUT KeyInput(ushort vk, ushort scan, uint flags) {
        return new INPUT {
            type = INPUT_KEYBOARD,
            u = new InputUnion {
                ki = new KEYBDINPUT {
                    wVk = vk,
                    wScan = scan,
                    dwFlags = flags,
                    time = 0,
                    dwExtraInfo = IntPtr.Zero
                }
            }
        };
    }

    public static List<object> ListVisibleWindows() {
        var result = new List<object>();
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            int len = GetWindowTextLength(hWnd);
            if (len <= 0) return true;
            var sb = new StringBuilder(len + 1);
            GetWindowText(hWnd, sb, sb.Capacity);
            string title = sb.ToString().Trim();
            if (string.IsNullOrEmpty(title)) return true;
            RECT rect;
            if (!GetWindowRect(hWnd, out rect)) return true;
            int w = rect.Right - rect.Left;
            int h = rect.Bottom - rect.Top;
            if (w <= 10 || h <= 10) return true;
            result.Add(new Dictionary<string, object> {
                { "handle", hWnd.ToInt64().ToString() },
                { "title", title },
                { "x", rect.Left },
                { "y", rect.Top },
                { "width", w },
                { "height", h }
            });
            return result.Count < 60;
        }, IntPtr.Zero);
        return result;
    }
}
"@

[VhDesktopNative]::SetProcessDPIAware() | Out-Null

$vkMap = @{
    'ctrl' = 0x11; 'control' = 0x11;
    'shift' = 0x10;
    'alt' = 0x12; 'menu' = 0x12;
    'win' = 0x5B; 'meta' = 0x5B; 'super' = 0x5B; 'cmd' = 0x5B;
    'enter' = 0x0D; 'return' = 0x0D;
    'tab' = 0x09;
    'esc' = 0x1B; 'escape' = 0x1B;
    'space' = 0x20;
    'backspace' = 0x08;
    'delete' = 0x2E; 'del' = 0x2E;
    'home' = 0x24; 'end' = 0x23;
    'pageup' = 0x21; 'pagedown' = 0x22;
    'left' = 0x25; 'up' = 0x26; 'right' = 0x27; 'down' = 0x28;
    'f1' = 0x70; 'f2' = 0x71; 'f3' = 0x72; 'f4' = 0x73;
    'f5' = 0x74; 'f6' = 0x75; 'f7' = 0x76; 'f8' = 0x77;
    'f9' = 0x78; 'f10' = 0x79; 'f11' = 0x7A; 'f12' = 0x7B;
}

function Resolve-Vk([string]$name) {
    $k = $name.Trim().ToLowerInvariant()
    if ($vkMap.ContainsKey($k)) { return [uint16]$vkMap[$k] }
    if ($k.Length -eq 1) {
        $ch = $k[0]
        if ($ch -ge 'a' -and $ch -le 'z') { return [uint16]([int][char]::ToUpperInvariant($ch)) }
        if ($ch -ge '0' -and $ch -le '9') { return [uint16]([int]$ch) }
    }
    throw "Unsupported key: $name"
}

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    try {
        $cmd = $line | ConvertFrom-Json
        $id = $cmd.id
        switch ($cmd.op) {
            'mouse' {
                $x = [int]$cmd.x
                $y = [int]$cmd.y
                [VhDesktopNative]::SetCursorPos($x, $y) | Out-Null
                switch ($cmd.action) {
                    'move' { }
                    'left_click' {
                        [VhDesktopNative]::mouse_event([VhDesktopNative]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
                        [VhDesktopNative]::mouse_event([VhDesktopNative]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
                    }
                    'double_click' {
                        [VhDesktopNative]::mouse_event([VhDesktopNative]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
                        [VhDesktopNative]::mouse_event([VhDesktopNative]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
                        Start-Sleep -Milliseconds 60
                        [VhDesktopNative]::mouse_event([VhDesktopNative]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
                        [VhDesktopNative]::mouse_event([VhDesktopNative]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
                    }
                    'right_click' {
                        [VhDesktopNative]::mouse_event([VhDesktopNative]::MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, [UIntPtr]::Zero)
                        [VhDesktopNative]::mouse_event([VhDesktopNative]::MOUSEEVENTF_RIGHTUP, 0, 0, 0, [UIntPtr]::Zero)
                    }
                    'middle_click' {
                        [VhDesktopNative]::mouse_event([VhDesktopNative]::MOUSEEVENTF_MIDDLEDOWN, 0, 0, 0, [UIntPtr]::Zero)
                        [VhDesktopNative]::mouse_event([VhDesktopNative]::MOUSEEVENTF_MIDDLEUP, 0, 0, 0, [UIntPtr]::Zero)
                    }
                    'drag' {
                        $toX = [int]$cmd.toX
                        $toY = [int]$cmd.toY
                        [VhDesktopNative]::mouse_event([VhDesktopNative]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
                        Start-Sleep -Milliseconds 60
                        [VhDesktopNative]::SetCursorPos($toX, $toY) | Out-Null
                        Start-Sleep -Milliseconds 60
                        [VhDesktopNative]::mouse_event([VhDesktopNative]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
                    }
                    'scroll' {
                        $dy = if ($null -ne $cmd.deltaY) { [int]$cmd.deltaY } else { 0 }
                        $dx = if ($null -ne $cmd.deltaX) { [int]$cmd.deltaX } else { 0 }
                        if ($dy -ne 0) {
                            [VhDesktopNative]::mouse_event([VhDesktopNative]::MOUSEEVENTF_WHEEL, 0, 0, $dy, [UIntPtr]::Zero)
                        }
                        if ($dx -ne 0) {
                            [VhDesktopNative]::mouse_event([VhDesktopNative]::MOUSEEVENTF_HWHEEL, 0, 0, $dx, [UIntPtr]::Zero)
                        }
                    }
                    default { throw "Unsupported mouse action: $($cmd.action)" }
                }
                [Console]::Out.WriteLine((@{ id = $id; ok = $true } | ConvertTo-Json -Compress))
            }
            'keyboard' {
                if ($cmd.action -eq 'type') {
                    [VhDesktopNative]::SendUnicodeText([string]$cmd.text)
                } elseif ($cmd.action -eq 'key' -or $cmd.action -eq 'hotkey') {
                    $vks = @()
                    foreach ($k in $cmd.keys) { $vks += (Resolve-Vk ([string]$k)) }
                    [VhDesktopNative]::SendVirtualKeys([uint16[]]$vks)
                } else {
                    throw "Unsupported keyboard action: $($cmd.action)"
                }
                [Console]::Out.WriteLine((@{ id = $id; ok = $true } | ConvertTo-Json -Compress))
            }
            'windows' {
                $wins = [VhDesktopNative]::ListVisibleWindows()
                if ($cmd.action -eq 'focus') {
                    $needle = ([string]$cmd.title).Trim().ToLowerInvariant()
                    $matched = $wins | Where-Object { $_.title.ToLowerInvariant().Contains($needle) } | Select-Object -First 1
                    if ($null -eq $matched) {
                        [Console]::Out.WriteLine((@{ id = $id; ok = $false; error = "Window not found: $($cmd.title)" } | ConvertTo-Json -Compress))
                    } else {
                        $hwnd = [IntPtr][int64]$matched.handle
                        [VhDesktopNative]::ShowWindow($hwnd, 9) | Out-Null
                        [VhDesktopNative]::SetForegroundWindow($hwnd) | Out-Null
                        [Console]::Out.WriteLine((@{ id = $id; ok = $true; focused = $matched } | ConvertTo-Json -Compress))
                    }
                } else {
                    [Console]::Out.WriteLine((@{ id = $id; ok = $true; windows = $wins } | ConvertTo-Json -Compress -Depth 4))
                }
            }
            default {
                [Console]::Out.WriteLine((@{ id = $id; ok = $false; error = "Unsupported op: $($cmd.op)" } | ConvertTo-Json -Compress))
            }
        }
    } catch {
        [Console]::Out.WriteLine((@{ id = $id; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress))
    }
}
`;

function runExecFile(bin, args) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: WORKER_TIMEOUT_MS }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr?.trim() || error.message));
        return;
      }
      resolve(stdout);
    });
  });
}

async function executeMacOSNative(payload) {
  const script = `
    ObjC.import('Cocoa');
    ObjC.import('CoreGraphics');
    const cmd = ${JSON.stringify(payload)};
    function postMouse(type, x, y, btn) {
      const pt = $.CGPointMake(x, y);
      const ev = $.CGEventCreateMouseEvent(null, type, pt, btn);
      $.CGEventPost($.kCGHIDEventTap, ev);
    }
    if (cmd.op === 'mouse') {
      const x = Number(cmd.x) || 0;
      const y = Number(cmd.y) || 0;
      if (cmd.action === 'move') {
        postMouse($.kCGEventMouseMoved, x, y, $.kCGMouseButtonLeft);
      } else if (cmd.action === 'left_click') {
        postMouse($.kCGEventMouseMoved, x, y, $.kCGMouseButtonLeft);
        postMouse($.kCGEventLeftMouseDown, x, y, $.kCGMouseButtonLeft);
        postMouse($.kCGEventLeftMouseUp, x, y, $.kCGMouseButtonLeft);
      } else if (cmd.action === 'double_click') {
        postMouse($.kCGEventMouseMoved, x, y, $.kCGMouseButtonLeft);
        postMouse($.kCGEventLeftMouseDown, x, y, $.kCGMouseButtonLeft);
        postMouse($.kCGEventLeftMouseUp, x, y, $.kCGMouseButtonLeft);
        delay(0.05);
        postMouse($.kCGEventLeftMouseDown, x, y, $.kCGMouseButtonLeft);
        postMouse($.kCGEventLeftMouseUp, x, y, $.kCGMouseButtonLeft);
      } else if (cmd.action === 'right_click') {
        postMouse($.kCGEventMouseMoved, x, y, $.kCGMouseButtonRight);
        postMouse($.kCGEventRightMouseDown, x, y, $.kCGMouseButtonRight);
        postMouse($.kCGEventRightMouseUp, x, y, $.kCGMouseButtonRight);
      } else if (cmd.action === 'drag') {
        const tx = Number(cmd.toX) || x;
        const ty = Number(cmd.toY) || y;
        postMouse($.kCGEventLeftMouseDown, x, y, $.kCGMouseButtonLeft);
        delay(0.05);
        postMouse($.kCGEventLeftMouseDragged, tx, ty, $.kCGMouseButtonLeft);
        postMouse($.kCGEventLeftMouseUp, tx, ty, $.kCGMouseButtonLeft);
      } else if (cmd.action === 'scroll') {
        const dy = Math.round((Number(cmd.deltaY) || 0) / 12);
        const dx = Math.round((Number(cmd.deltaX) || 0) / 12);
        const ev = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitLine, 2, dy, dx);
        $.CGEventPost($.kCGHIDEventTap, ev);
      }
      JSON.stringify({ ok: true });
    } else if (cmd.op === 'keyboard') {
      const se = Application('System Events');
      if (cmd.action === 'type') {
        se.keystroke(String(cmd.text || ''));
      } else {
        const keys = (cmd.keys || []).map((k) => String(k).toLowerCase());
        const mods = [];
        let mainKey = '';
        for (const k of keys) {
          if (k === 'cmd' || k === 'meta' || k === 'super') mods.push('command down');
          else if (k === 'ctrl' || k === 'control') mods.push('control down');
          else if (k === 'alt' || k === 'option') mods.push('option down');
          else if (k === 'shift') mods.push('shift down');
          else mainKey = k;
        }
        const keyCodes = { enter: 36, return: 36, tab: 48, space: 49, backspace: 51, delete: 117, esc: 53, escape: 53, left: 123, right: 124, down: 125, up: 126 };
        if (keyCodes[mainKey] !== undefined) {
          se.keyCode(keyCodes[mainKey], mods.length ? { using: mods } : {});
        } else if (mainKey) {
          se.keystroke(mainKey, mods.length ? { using: mods } : {});
        }
      }
      JSON.stringify({ ok: true });
    } else if (cmd.op === 'windows') {
      const se = Application('System Events');
      const procs = se.processes.whose({ visible: true })();
      const wins = [];
      for (const p of procs) {
        try {
          const pName = p.name();
          for (const w of p.windows()) {
            const pos = w.position();
            const sz = w.size();
            const title = w.name() || pName;
            wins.push({ title: String(title), process: pName, x: pos[0], y: pos[1], width: sz[0], height: sz[1] });
          }
        } catch {}
      }
      if (cmd.action === 'focus') {
        const needle = String(cmd.title || '').toLowerCase();
        const found = wins.find((w) => w.title.toLowerCase().includes(needle));
        if (!found) JSON.stringify({ ok: false, error: 'Window not found: ' + cmd.title });
        else {
          Application(found.process).activate();
          JSON.stringify({ ok: true, focused: found });
        }
      } else {
        JSON.stringify({ ok: true, windows: wins });
      }
    } else {
      JSON.stringify({ ok: false, error: 'Unsupported macOS op' });
    }
  `;
  const stdout = await runExecFile("osascript", ["-l", "JavaScript", "-e", script]);
  return JSON.parse(stdout.trim() || '{"ok":false}');
}

async function executeLinuxNative(payload) {
  if (payload.op === "mouse") {
    const x = String(Math.round(payload.x || 0));
    const y = String(Math.round(payload.y || 0));
    await runExecFile("xdotool", ["mousemove", "--sync", x, y]);
    switch (payload.action) {
      case "move":
        break;
      case "left_click":
        await runExecFile("xdotool", ["click", "1"]);
        break;
      case "right_click":
        await runExecFile("xdotool", ["click", "3"]);
        break;
      case "middle_click":
        await runExecFile("xdotool", ["click", "2"]);
        break;
      case "double_click":
        await runExecFile("xdotool", ["click", "--repeat", "2", "--delay", "50", "1"]);
        break;
      case "drag":
        await runExecFile("xdotool", [
          "mousedown",
          "1",
          "mousemove",
          "--sync",
          String(Math.round(payload.toX || 0)),
          String(Math.round(payload.toY || 0)),
          "mouseup",
          "1",
        ]);
        break;
      case "scroll": {
        const dy = Number(payload.deltaY) || 0;
        const button = dy >= 0 ? "4" : "5";
        const steps = Math.max(1, Math.min(10, Math.round(Math.abs(dy) / 120) || 1));
        await runExecFile("xdotool", ["click", "--repeat", String(steps), button]);
        break;
      }
      default:
        return { ok: false, error: `Unsupported mouse action: ${payload.action}` };
    }
    return { ok: true };
  }
  if (payload.op === "keyboard") {
    if (payload.action === "type") {
      await runExecFile("xdotool", ["type", "--clearmodifiers", "--delay", "4", String(payload.text || "")]);
      return { ok: true };
    }
    const combo = (payload.keys || []).map((k) => String(k).trim()).join("+");
    await runExecFile("xdotool", ["key", "--clearmodifiers", combo]);
    return { ok: true };
  }
  if (payload.op === "windows") {
    if (payload.action === "focus") {
      await runExecFile("wmctrl", ["-a", String(payload.title || "")]);
      return { ok: true, focused: { title: String(payload.title || ""), x: 0, y: 0, width: 0, height: 0 } };
    }
    const out = await runExecFile("wmctrl", ["-lG"]);
    const windows = out
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => {
        const parts = line.trim().split(/\s+/);
        return {
          x: Number(parts[2]) || 0,
          y: Number(parts[3]) || 0,
          width: Number(parts[4]) || 0,
          height: Number(parts[5]) || 0,
          title: parts.slice(7).join(" "),
        };
      });
    return { ok: true, windows };
  }
  return { ok: false, error: `Unsupported op: ${payload.op}` };
}

function createComputerHostController(options = {}) {
  const BrowserWindow = options.BrowserWindow || electron.BrowserWindow;
  const desktopCapturer = options.desktopCapturer || electron.desktopCapturer;
  const screen = options.screen || electron.screen;
  const platform = options.platform || process.platform;
  const executeNative = options.executeNative || defaultExecuteNative;

  let worker = null;
  let workerSeq = 0;
  const pending = new Map();
  let overlayWindow = null;
  let cursorWindow = null;
  let overlayHideTimer = null;

  function ensureWindowsWorker() {
    if (worker && !worker.killed && worker.exitCode === null) {
      return worker;
    }
    const child = spawn("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      "-",
    ], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        return;
      }
      const entry = pending.get(parsed.id);
      if (!entry) return;
      pending.delete(parsed.id);
      clearTimeout(entry.timer);
      entry.resolve(parsed);
    });
    child.on("exit", () => {
      rl.close();
      if (worker === child) worker = null;
      for (const [id, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error("Desktop input worker exited unexpectedly."));
        pending.delete(id);
      }
    });
    child.stdin.write(`${POWERSHELL_WORKER_SCRIPT}\n`);
    worker = child;
    return child;
  }

  function defaultExecuteNative(payload) {
    if (platform === "win32") {
      return new Promise((resolve, reject) => {
        const child = ensureWindowsWorker();
        const id = ++workerSeq;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error("Desktop input operation timed out."));
        }, WORKER_TIMEOUT_MS);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
      });
    }
    if (platform === "darwin") {
      return executeMacOSNative(payload);
    }
    if (platform === "linux") {
      return executeLinuxNative(payload);
    }
    return Promise.resolve({ ok: false, error: `Unsupported platform for ComputerUse: ${platform}` });
  }

  function ensureCursorOverlay(logicalX, logicalY, clicking = false) {
    if (!BrowserWindow || !screen || options.disableOverlay) return;
    try {
      const x = Math.max(0, Math.round(logicalX) - 10);
      const y = Math.max(0, Math.round(logicalY) - 10);
      if (!cursorWindow || cursorWindow.isDestroyed()) {
        cursorWindow = new BrowserWindow({
          x,
          y,
          width: 120,
          height: 52,
          frame: false,
          transparent: true,
          alwaysOnTop: true,
          skipTaskbar: true,
          resizable: false,
          focusable: false,
          hasShadow: false,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
        cursorWindow.setIgnoreMouseEvents(true);
        const cursorHtml = `<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden;">
          <style>
            @keyframes r { 0% { transform: scale(0.35); opacity: 0.9; } 100% { transform: scale(1.9); opacity: 0; } }
            .ring { position:absolute; left:2px; top:2px; width:20px; height:20px; border-radius:999px; border:2px solid #38bdf8; background:rgba(99,102,241,0.22); opacity:0; }
            .ring.active { animation: r 460ms ease-out; }
          </style>
          <div style="position:relative;display:inline-flex;align-items:flex-start;gap:4px;padding:6px;">
            <div id="vh-ring" class="ring"></div>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" style="filter:drop-shadow(0 3px 8px rgba(99,102,241,0.55));">
              <defs><linearGradient id="g" x1="3" y1="2" x2="20" y2="21" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#38bdf8"/><stop offset="55%" stop-color="#6366f1"/><stop offset="100%" stop-color="#8b5cf6"/></linearGradient></defs>
              <path d="M4.2 2.6L19.4 10.7C20.2 11.1 20.1 12.3 19.2 12.6L13.1 14.5L10.3 20.3C9.9 21.1 8.7 21.0 8.5 20.1L3.1 3.7C2.9 2.9 3.5 2.2 4.2 2.6Z" fill="url(#g)" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/>
            </svg>
            <span style="margin-top:14px;margin-left:-4px;padding:1px 7px;border-radius:999px;background:rgba(15,23,42,0.88);border:1px solid rgba(129,140,248,0.55);color:#f8fafc;font-family:-apple-system,Segoe UI,sans-serif;font-size:10.5px;font-weight:600;">Agent</span>
          </div>
          <script>window.__pulse = () => { const el = document.getElementById('vh-ring'); if (!el) return; el.classList.remove('active'); void el.offsetWidth; el.classList.add('active'); };</script>
        </body></html>`;
        void cursorWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(cursorHtml)}`);
      } else {
        cursorWindow.setPosition(x, y);
        cursorWindow.showInactive();
      }
      if (clicking) {
        void cursorWindow.webContents.executeJavaScript("window.__pulse && window.__pulse()").catch(() => undefined);
      }
    } catch {
      // Best-effort visual indicator
    }
  }

  function showOverlay(statusText = "Agent 正在操作桌面", cursorPoint) {
    if (!BrowserWindow || !screen || options.disableOverlay) return;
    try {
      if (overlayHideTimer) {
        clearTimeout(overlayHideTimer);
        overlayHideTimer = null;
      }
      if (!overlayWindow || overlayWindow.isDestroyed()) {
        const display = screen.getPrimaryDisplay();
        const width = 260;
        const height = 36;
        const x = Math.round(display.workArea.x + (display.workArea.width - width) / 2);
        const y = Math.round(display.workArea.y + 8);
        overlayWindow = new BrowserWindow({
          x,
          y,
          width,
          height,
          frame: false,
          transparent: true,
          alwaysOnTop: true,
          skipTaskbar: true,
          resizable: false,
          focusable: false,
          hasShadow: false,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
        overlayWindow.setIgnoreMouseEvents(true);
        const html = `<!doctype html><html><body style="margin:0;background:transparent;display:flex;justify-content:center;align-items:center;font-family:-apple-system,Segoe UI,sans-serif;">
          <div style="display:inline-flex;align-items:center;gap:8px;padding:6px 14px;border-radius:999px;background:rgba(15,23,42,0.88);border:1px solid rgba(99,102,241,0.6);color:#f8fafc;font-size:12px;font-weight:600;box-shadow:0 4px 16px rgba(0,0,0,0.35);">
            <span style="width:7px;height:7px;border-radius:999px;background:#38bdf8;box-shadow:0 0 8px #38bdf8;"></span>
            <span id="vh-status">${statusText}</span>
          </div>
        </body></html>`;
        void overlayWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      } else {
        overlayWindow.showInactive();
      }
      if (cursorPoint) {
        ensureCursorOverlay(cursorPoint.x, cursorPoint.y, cursorPoint.clicking);
      }
      overlayHideTimer = setTimeout(() => {
        hideOverlay();
      }, 6000);
    } catch {
      // Overlay is best-effort
    }
  }

  function hideOverlay() {
    for (const win of [overlayWindow, cursorWindow]) {
      if (win && !win.isDestroyed()) {
        try {
          win.hide();
        } catch {}
      }
    }
  }

  function getPrimaryDisplayMetrics() {
    const display = screen?.getPrimaryDisplay?.();
    const logicalWidth = Math.max(1, Math.round(display?.size?.width || 1920));
    const logicalHeight = Math.max(1, Math.round(display?.size?.height || 1080));
    const scaleFactor = Number(display?.scaleFactor) > 0 ? Number(display.scaleFactor) : 1;
    return { logicalWidth, logicalHeight, scaleFactor };
  }

  function toDriverCoords(logicalX, logicalY, scaleFactor) {
    // On Windows (SetProcessDPIAware), user32 expects physical pixels; macOS CGEvent and Linux X11 expect logical pixels.
    const factor = platform === "win32" ? scaleFactor : 1;
    return {
      x: Math.round(Number(logicalX) * factor),
      y: Math.round(Number(logicalY) * factor),
    };
  }

  async function captureScreen(command) {
    if (!desktopCapturer || typeof desktopCapturer.getSources !== "function") {
      return { ok: false, error: "Desktop screen capture is unavailable." };
    }
    hideOverlay();
    await new Promise((resolve) => setTimeout(resolve, 30));

    const { logicalWidth, logicalHeight, scaleFactor } = getPrimaryDisplayMetrics();
    const targetWidth = Math.min(SCREENSHOT_MAX_WIDTH, Math.round(logicalWidth * scaleFactor));
    const targetHeight = Math.max(1, Math.round(targetWidth * (logicalHeight / logicalWidth)));

    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: targetWidth, height: targetHeight },
    });
    const primary = sources[0];
    if (!primary || !primary.thumbnail || primary.thumbnail.isEmpty()) {
      return { ok: false, error: "Failed to capture desktop screen." };
    }

    let image = primary.thumbnail;
    if (command.region && typeof command.region === "object") {
      const rx = Math.max(0, Math.round(Number(command.region.x) || 0));
      const ry = Math.max(0, Math.round(Number(command.region.y) || 0));
      const rw = Math.max(1, Math.round(Number(command.region.width) || logicalWidth));
      const rh = Math.max(1, Math.round(Number(command.region.height) || logicalHeight));
      const imgSize = image.getSize();
      const ratioX = imgSize.width / logicalWidth;
      const ratioY = imgSize.height / logicalHeight;
      const cropRect = {
        x: Math.min(imgSize.width - 1, Math.round(rx * ratioX)),
        y: Math.min(imgSize.height - 1, Math.round(ry * ratioY)),
        width: Math.max(1, Math.min(imgSize.width, Math.round(rw * ratioX))),
        height: Math.max(1, Math.min(imgSize.height, Math.round(rh * ratioY))),
      };
      if (cropRect.x + cropRect.width > imgSize.width) {
        cropRect.width = Math.max(1, imgSize.width - cropRect.x);
      }
      if (cropRect.y + cropRect.height > imgSize.height) {
        cropRect.height = Math.max(1, imgSize.height - cropRect.y);
      }
      image = image.crop(cropRect);
    }

    const size = image.getSize();
    const base64 = image.toPNG().toString("base64");
    if (base64.length > SCREENSHOT_MAX_BASE64) {
      return { ok: false, error: "Desktop screenshot exceeds maximum payload size." };
    }

    return {
      ok: true,
      screenshotBase64: base64,
      mimeType: "image/png",
      logicalWidth,
      logicalHeight,
      imageWidth: size.width,
      imageHeight: size.height,
      scaleFactor,
    };
  }

  async function handleCommand(command) {
    if (!command || typeof command !== "object" || typeof command.op !== "string") {
      return { ok: false, error: "Invalid computer command." };
    }
    switch (command.op) {
      case "screenshot":
        return await captureScreen(command);
      case "mouse": {
        const { logicalWidth, logicalHeight, scaleFactor } = getPrimaryDisplayMetrics();
        const x = Math.max(0, Math.min(logicalWidth - 1, Number(command.x) || 0));
        const y = Math.max(0, Math.min(logicalHeight - 1, Number(command.y) || 0));
        const driverCoords = toDriverCoords(x, y, scaleFactor);
        const action = String(command.action || "left_click");
        const payload = {
          op: "mouse",
          action,
          x: driverCoords.x,
          y: driverCoords.y,
          ...(command.toX !== undefined && command.toY !== undefined
            ? (() => {
                const toDriver = toDriverCoords(command.toX, command.toY, scaleFactor);
                return { toX: toDriver.x, toY: toDriver.y };
              })()
            : {}),
          ...(command.deltaX !== undefined ? { deltaX: Math.round(Number(command.deltaX) || 0) } : {}),
          ...(command.deltaY !== undefined ? { deltaY: Math.round(Number(command.deltaY) || 0) } : {}),
        };
        showOverlay("Agent 正在操作桌面鼠标", {
          x,
          y,
          clicking: action !== "move" && action !== "scroll",
        });
        const res = await executeNative(payload);
        return res?.ok ? { ok: true, x, y, action } : { ok: false, error: res?.error || "Mouse action failed." };
      }
      case "keyboard": {
        showOverlay("Agent 正在输入桌面按键");
        const res = await executeNative({
          op: "keyboard",
          action: String(command.action || "type"),
          ...(typeof command.text === "string" ? { text: command.text } : {}),
          ...(Array.isArray(command.keys) ? { keys: command.keys } : {}),
        });
        return res?.ok ? { ok: true, action: command.action } : { ok: false, error: res?.error || "Keyboard action failed." };
      }
      case "windows": {
        const res = await executeNative({
          op: "windows",
          action: String(command.action || "list"),
          ...(typeof command.title === "string" ? { title: command.title } : {}),
        });
        if (!res?.ok) return { ok: false, error: res?.error || "Window operation failed." };
        const { scaleFactor } = getPrimaryDisplayMetrics();
        const factor = platform === "win32" ? scaleFactor : 1;
        const mapWindow = (win) => ({
          title: win.title,
          x: Math.round(win.x / factor),
          y: Math.round(win.y / factor),
          width: Math.round(win.width / factor),
          height: Math.round(win.height / factor),
        });
        return {
          ok: true,
          ...(Array.isArray(res.windows) ? { windows: res.windows.map(mapWindow) } : {}),
          ...(res.focused ? { focused: mapWindow(res.focused) } : {}),
        };
      }
      default:
        return { ok: false, error: `Unsupported computer op: ${command.op}` };
    }
  }

  function stop() {
    if (overlayHideTimer) {
      clearTimeout(overlayHideTimer);
      overlayHideTimer = null;
    }
    for (const win of [overlayWindow, cursorWindow]) {
      if (win && !win.isDestroyed()) {
        try {
          win.close();
        } catch {}
      }
    }
    overlayWindow = null;
    cursorWindow = null;
    if (worker && !worker.killed) {
      try {
        worker.kill();
      } catch {}
    }
    worker = null;
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("ComputerUse host stopped."));
      pending.delete(id);
    }
  }

  return {
    handleCommand,
    stop,
  };
}

module.exports = { createComputerHostController };
