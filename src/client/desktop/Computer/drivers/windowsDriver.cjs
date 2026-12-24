const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");

const WORKER_READY_TIMEOUT_MS = 15_000;
const WORKER_COMMAND_TIMEOUT_MS = 10_000;

const WIN32_INPUT_BRIDGE = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

if ($env:VIBEHARNESS_NATIVE_DLL -and (Test-Path -LiteralPath $env:VIBEHARNESS_NATIVE_DLL)) {
    [Reflection.Assembly]::Load([System.IO.File]::ReadAllBytes($env:VIBEHARNESS_NATIVE_DLL)) | Out-Null
} else {
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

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
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT Point);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);
    [DllImport("user32.dll")] public static extern uint GetDoubleClickTime();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string lpClassName, string lpWindowName);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr hwndParent, IntPtr hwndChildAfter, string lpszClass, string lpszWindow);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X; public int Y; }

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT { public uint type; public InputUnion u; }

    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    public const uint INPUT_MOUSE = 0;
    public const uint INPUT_KEYBOARD = 1;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_UNICODE = 0x0004;
    public const uint MOUSEEVENTF_MOVE = 0x0001;
    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    public const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    public const uint MOUSEEVENTF_WHEEL = 0x0800;
    public const uint MOUSEEVENTF_HWHEEL = 0x01000;

    private static INPUT MouseInput(uint flags, int dx = 0, int dy = 0, uint mouseData = 0) {
        return new INPUT {
            type = INPUT_MOUSE,
            u = new InputUnion { mi = new MOUSEINPUT { dx = dx, dy = dy, mouseData = mouseData, dwFlags = flags, time = 0, dwExtraInfo = IntPtr.Zero } }
        };
    }

    public static void MoveMouse(int x, int y) {
        SetCursorPos(x, y);
        var move = new INPUT[] { MouseInput(MOUSEEVENTF_MOVE) };
        SendInput(1, move, Marshal.SizeOf(typeof(INPUT)));
    }

    private static void ResolveMouseFlags(string button, out uint downFlag, out uint upFlag) {
        string b = (button ?? "left").ToLowerInvariant();
        if (b == "right") { downFlag = MOUSEEVENTF_RIGHTDOWN; upFlag = MOUSEEVENTF_RIGHTUP; return; }
        if (b == "middle") { downFlag = MOUSEEVENTF_MIDDLEDOWN; upFlag = MOUSEEVENTF_MIDDLEUP; return; }
        downFlag = MOUSEEVENTF_LEFTDOWN; upFlag = MOUSEEVENTF_LEFTUP;
    }

    public static void SendMouseClick(int x, int y, string button, int clickCount) {
        uint downFlag, upFlag;
        ResolveMouseFlags(button, out downFlag, out upFlag);
        int count = clickCount < 1 ? 1 : clickCount;
        MoveMouse(x, y);
        Thread.Sleep(40);
        int sz = Marshal.SizeOf(typeof(INPUT));
        for (int i = 0; i < count; i++) {
            if (i > 0) Thread.Sleep(80);
            SendInput(1, new INPUT[] { MouseInput(downFlag) }, sz);
            Thread.Sleep(25);
            SendInput(1, new INPUT[] { MouseInput(upFlag) }, sz);
        }
        Thread.Sleep(40);
    }

    public static void SendMouseButtonState(int x, int y, string button, bool up) {
        uint downFlag, upFlag;
        ResolveMouseFlags(button, out downFlag, out upFlag);
        MoveMouse(x, y);
        Thread.Sleep(15);
        SendInput(1, new INPUT[] { MouseInput(up ? upFlag : downFlag) }, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void SendMouseDrag(int x, int y, int toX, int toY) {
        int sz = Marshal.SizeOf(typeof(INPUT));
        MoveMouse(x, y);
        Thread.Sleep(25);
        SendInput(1, new INPUT[] { MouseInput(MOUSEEVENTF_LEFTDOWN) }, sz);
        Thread.Sleep(60);
        MoveMouse(toX, toY);
        Thread.Sleep(60);
        SendInput(1, new INPUT[] { MouseInput(MOUSEEVENTF_LEFTUP) }, sz);
    }

    public static void SendMouseScroll(int x, int y, int deltaX, int deltaY) {
        int sz = Marshal.SizeOf(typeof(INPUT));
        MoveMouse(x, y);
        Thread.Sleep(15);
        if (deltaY != 0) SendInput(1, new INPUT[] { MouseInput(MOUSEEVENTF_WHEEL, 0, 0, unchecked((uint)deltaY)) }, sz);
        if (deltaX != 0) SendInput(1, new INPUT[] { MouseInput(MOUSEEVENTF_HWHEEL, 0, 0, unchecked((uint)deltaX)) }, sz);
    }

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
        if (list.Count > 0) SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
    }

    public static void SendVirtualKeys(ushort[] keys) {
        if (keys == null || keys.Length == 0) return;
        var list = new List<INPUT>(keys.Length * 2);
        for (int i = 0; i < keys.Length; i++) list.Add(KeyInput(keys[i], 0, 0));
        for (int i = keys.Length - 1; i >= 0; i--) list.Add(KeyInput(keys[i], 0, KEYEVENTF_KEYUP));
        SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
    }

    private static INPUT KeyInput(ushort vk, ushort scan, uint flags) {
        return new INPUT {
            type = INPUT_KEYBOARD,
            u = new InputUnion { ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags, time = 0, dwExtraInfo = IntPtr.Zero } }
        };
    }

    private static string ReadWindowTitle(IntPtr hWnd) {
        int len = GetWindowTextLength(hWnd);
        if (len <= 0) return "";
        var sb = new StringBuilder(len + 1);
        GetWindowText(hWnd, sb, sb.Capacity);
        return sb.ToString().Trim();
    }

    private static string ReadWindowClass(IntPtr hWnd) {
        var sb = new StringBuilder(128);
        int len = GetClassName(hWnd, sb, sb.Capacity);
        return len > 0 ? sb.ToString() : "";
    }

    private static bool IsWindowCloaked(IntPtr hWnd) {
        int cloaked = 0;
        int hr = DwmGetWindowAttribute(hWnd, 14, out cloaked, Marshal.SizeOf(typeof(int)));
        return hr == 0 && cloaked != 0;
    }

    public static Dictionary<string, object> DescribeWindow(IntPtr hWnd) {
        if (hWnd == IntPtr.Zero) return null;
        return new Dictionary<string, object> {
            { "handle", hWnd.ToInt64().ToString() },
            { "title", ReadWindowTitle(hWnd) },
            { "className", ReadWindowClass(hWnd) }
        };
    }

    public static Dictionary<string, object> GetInputFeedback() {
        POINT pt;
        GetCursorPos(out pt);
        IntPtr fg = GetForegroundWindow();
        IntPtr under = WindowFromPoint(pt);
        IntPtr rootUnder = under != IntPtr.Zero ? GetAncestor(under, 2) : IntPtr.Zero;
        return new Dictionary<string, object> {
            { "foregroundWindow", DescribeWindow(fg) },
            { "windowUnderCursor", DescribeWindow(rootUnder != IntPtr.Zero ? rootUnder : under) },
            { "cursorPos", new Dictionary<string, object> { { "x", pt.X }, { "y", pt.Y } } },
            { "doubleClickTimeMs", (int)GetDoubleClickTime() }
        };
    }

    public static bool FocusDesktop() {
        IntPtr progman = FindWindow("Progman", null);
        IntPtr defView = progman != IntPtr.Zero ? FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null) : IntPtr.Zero;
        IntPtr target = progman;
        if (defView == IntPtr.Zero) {
            IntPtr worker = IntPtr.Zero;
            while ((worker = FindWindowEx(IntPtr.Zero, worker, "WorkerW", null)) != IntPtr.Zero) {
                defView = FindWindowEx(worker, IntPtr.Zero, "SHELLDLL_DefView", null);
                if (defView != IntPtr.Zero) { target = worker; break; }
            }
        }
        if (target == IntPtr.Zero) return false;
        SetForegroundWindow(target);
        if (defView != IntPtr.Zero) {
            IntPtr listView = FindWindowEx(defView, IntPtr.Zero, "SysListView32", null);
            if (listView != IntPtr.Zero) SetForegroundWindow(listView);
        }
        return true;
    }

    public static List<object> ListVisibleWindows() {
        var result = new List<object>();
        IntPtr fg = GetForegroundWindow();
        int zOrder = 0;
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            if (IsIconic(hWnd)) return true;
            if (IsWindowCloaked(hWnd)) return true;
            string title = ReadWindowTitle(hWnd);
            if (string.IsNullOrEmpty(title)) return true;
            string cls = ReadWindowClass(hWnd);
            if (cls == "Windows.UI.Core.CoreWindow" && title == "Windows 输入体验") return true;
            RECT rect;
            if (!GetWindowRect(hWnd, out rect)) return true;
            if (rect.Left <= -10000 || rect.Top <= -10000) return true;
            int w = rect.Right - rect.Left;
            int h = rect.Bottom - rect.Top;
            if (w <= 10 || h <= 10) return true;
            result.Add(new Dictionary<string, object> {
                { "zOrder", zOrder++ },
                { "isForeground", hWnd == fg },
                { "handle", hWnd.ToInt64().ToString() },
                { "title", title },
                { "className", cls },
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
}

[VhDesktopNative]::SetProcessDPIAware() | Out-Null

$vkMap = @{
    'ctrl' = 0x11; 'control' = 0x11; 'shift' = 0x10; 'alt' = 0x12; 'menu' = 0x12;
    'win' = 0x5B; 'meta' = 0x5B; 'super' = 0x5B; 'cmd' = 0x5B;
    'enter' = 0x0D; 'return' = 0x0D; 'tab' = 0x09; 'esc' = 0x1B; 'escape' = 0x1B;
    'space' = 0x20; 'backspace' = 0x08; 'delete' = 0x2E; 'del' = 0x2E;
    'home' = 0x24; 'end' = 0x23; 'pageup' = 0x21; 'pagedown' = 0x22;
    'left' = 0x25; 'up' = 0x26; 'right' = 0x27; 'down' = 0x28;
    'apps' = 0x5D; 'menu_key' = 0x5D; 'capslock' = 0x14; 'insert' = 0x2D; 'printscreen' = 0x2C;
    'f1' = 0x70; 'f2' = 0x71; 'f3' = 0x72; 'f4' = 0x73; 'f5' = 0x74; 'f6' = 0x75;
    'f7' = 0x76; 'f8' = 0x77; 'f9' = 0x78; 'f10' = 0x79; 'f11' = 0x7A; 'f12' = 0x7B;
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

[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $id = $null
    try {
        $cmd = $line | ConvertFrom-Json
        $id = $cmd.id
        switch ($cmd.op) {
            'mouse' {
                $x = [int]$cmd.x
                $y = [int]$cmd.y
                $modVks = @()
                if ($null -ne $cmd.modifiers) {
                    foreach ($m in $cmd.modifiers) { $modVks += (Resolve-Vk ([string]$m)) }
                }
                foreach ($vk in $modVks) { [VhDesktopNative]::SendKeyState($vk, $false) }
                try {
                switch ($cmd.action) {
                    'move' {
                        [VhDesktopNative]::MoveMouse($x, $y)
                    }
                    'left_click' {
                        [VhDesktopNative]::SendMouseClick($x, $y, 'left', 1)
                    }
                    'double_click' {
                        [VhDesktopNative]::SendMouseClick($x, $y, 'left', 2)
                    }
                    'triple_click' {
                        [VhDesktopNative]::SendMouseClick($x, $y, 'left', 3)
                    }
                    'right_click' {
                        [VhDesktopNative]::SendMouseClick($x, $y, 'right', 1)
                    }
                    'middle_click' {
                        [VhDesktopNative]::SendMouseClick($x, $y, 'middle', 1)
                    }
                    'mouse_down' {
                        $btn = if ($null -ne $cmd.button) { [string]$cmd.button } else { 'left' }
                        [VhDesktopNative]::SendMouseButtonState($x, $y, $btn, $false)
                    }
                    'mouse_up' {
                        $btn = if ($null -ne $cmd.button) { [string]$cmd.button } else { 'left' }
                        [VhDesktopNative]::SendMouseButtonState($x, $y, $btn, $true)
                    }
                    'drag' {
                        $toX = [int]$cmd.toX; $toY = [int]$cmd.toY
                        [VhDesktopNative]::SendMouseDrag($x, $y, $toX, $toY)
                    }
                    'scroll' {
                        $dy = if ($null -ne $cmd.deltaY) { [int]$cmd.deltaY } else { 0 }
                        $dx = if ($null -ne $cmd.deltaX) { [int]$cmd.deltaX } else { 0 }
                        [VhDesktopNative]::SendMouseScroll($x, $y, $dx, $dy)
                    }
                    default { throw "Unsupported mouse action: $($cmd.action)" }
                }
                } finally {
                    for ($i = $modVks.Count - 1; $i -ge 0; $i--) { [VhDesktopNative]::SendKeyState($modVks[$i], $true) }
                }
                $fb = [VhDesktopNative]::GetInputFeedback()
                [Console]::Out.WriteLine((@{ id = $id; ok = $true; feedback = $fb } | ConvertTo-Json -Compress -Depth 5))
            }
            'keyboard' {
                if ($cmd.action -eq 'type') { [VhDesktopNative]::SendUnicodeText([string]$cmd.text) }
                elseif ($cmd.action -eq 'key' -or $cmd.action -eq 'hotkey') {
                    $vks = @()
                    foreach ($k in $cmd.keys) { $vks += (Resolve-Vk ([string]$k)) }
                    [VhDesktopNative]::SendVirtualKeys([uint16[]]$vks)
                } elseif ($cmd.action -eq 'key_down' -or $cmd.action -eq 'key_up') {
                    $isUp = $cmd.action -eq 'key_up'
                    foreach ($k in $cmd.keys) { [VhDesktopNative]::SendKeyState((Resolve-Vk ([string]$k)), $isUp) }
                } else { throw "Unsupported keyboard action: $($cmd.action)" }
                Start-Sleep -Milliseconds 30
                $fb = [VhDesktopNative]::GetInputFeedback()
                [Console]::Out.WriteLine((@{ id = $id; ok = $true; feedback = $fb } | ConvertTo-Json -Compress -Depth 5))
            }
            'windows' {
                $wins = [VhDesktopNative]::ListVisibleWindows()
                $fb = [VhDesktopNative]::GetInputFeedback()
                if ($cmd.action -eq 'focus') {
                    $needle = ([string]$cmd.title).Trim().ToLowerInvariant()
                    if ($needle -eq 'desktop' -or $needle -eq '桌面') {
                        $focusedDesktop = [VhDesktopNative]::FocusDesktop()
                        Start-Sleep -Milliseconds 40
                        $fbAfter = [VhDesktopNative]::GetInputFeedback()
                        if (-not $focusedDesktop) {
                            [Console]::Out.WriteLine((@{ id = $id; ok = $false; error = 'Failed to focus desktop window.' } | ConvertTo-Json -Compress))
                        } else {
                            [Console]::Out.WriteLine((@{ id = $id; ok = $true; focused = $fbAfter.foregroundWindow; feedback = $fbAfter } | ConvertTo-Json -Compress -Depth 5))
                        }
                    } else {
                        $matched = $wins | Where-Object { $_.title.ToLowerInvariant().Contains($needle) -or $_.handle -eq $needle } | Select-Object -First 1
                        if ($null -eq $matched) {
                            [Console]::Out.WriteLine((@{ id = $id; ok = $false; error = "Window not found: $($cmd.title)"; foregroundWindow = $fb.foregroundWindow; windows = $wins } | ConvertTo-Json -Compress -Depth 5))
                        } else {
                            $hwnd = [IntPtr][int64]$matched.handle
                            [VhDesktopNative]::ShowWindow($hwnd, 9) | Out-Null
                            [VhDesktopNative]::SetForegroundWindow($hwnd) | Out-Null
                            Start-Sleep -Milliseconds 40
                            $fbAfter = [VhDesktopNative]::GetInputFeedback()
                            [Console]::Out.WriteLine((@{ id = $id; ok = $true; focused = $matched; feedback = $fbAfter } | ConvertTo-Json -Compress -Depth 5))
                        }
                    }
                } else {
                    [Console]::Out.WriteLine((@{ id = $id; ok = $true; foregroundWindow = $fb.foregroundWindow; windows = $wins } | ConvertTo-Json -Compress -Depth 5))
                }
            }
            default { [Console]::Out.WriteLine((@{ id = $id; ok = $false; error = "Unsupported op: $($cmd.op)" } | ConvertTo-Json -Compress)) }
        }
        [Console]::Out.Flush()
    } catch {
        [Console]::Out.WriteLine((@{ id = $id; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress))
        [Console]::Out.Flush()
    }
}
`;

function createWindowsDriver(options = {}) {
  let worker = null;
  let readyPromise = null;
  let scriptPath = null;
  let seq = 0;
  const pending = new Map();

  function writableTempDir() {
    if (typeof options.getTempDir === "function") {
      const resolved = options.getTempDir();
      if (resolved) return resolved;
    }
    return options.tempDir || path.join(os.tmpdir(), "vibeharness-computer-use");
  }

  function ensureScriptFile() {
    if (scriptPath && fs.existsSync(scriptPath)) return scriptPath;
    const dir = writableTempDir();
    fs.mkdirSync(dir, { recursive: true });
    scriptPath = path.join(dir, "win32-input-worker.ps1");
    fs.writeFileSync(scriptPath, `\uFEFF${WIN32_INPUT_BRIDGE}`, "utf8");
    return scriptPath;
  }

  function resolveNativeDllPath() {
    const candidates = [
      process.env.VIBEHARNESS_PROJECT_ROOT
        ? path.join(process.env.VIBEHARNESS_PROJECT_ROOT, "resources", "win", "VhDesktopNative.dll")
        : "",
      process.resourcesPath
        ? path.join(process.resourcesPath, "resources", "win", "VhDesktopNative.dll")
        : "",
      path.resolve(__dirname, "..", "..", "..", "..", "..", "resources", "win", "VhDesktopNative.dll"),
    ].filter(Boolean);
    return candidates.find((candidate) => fs.existsSync(candidate)) || "";
  }

  function ensureWorker() {
    if (worker && !worker.killed && worker.exitCode === null && readyPromise) {
      return readyPromise;
    }
    const file = ensureScriptFile();
    const tempDir = writableTempDir();
    const nativeDllPath = resolveNativeDllPath();
    const child = spawn("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      file,
    ], {
      env: {
        ...process.env,
        TEMP: tempDir,
        TMP: tempDir,
        ...(nativeDllPath ? { VIBEHARNESS_NATIVE_DLL: nativeDllPath } : {}),
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let stderrBuffer = "";
    child.stderr.on("data", (chunk) => {
      stderrBuffer = `${stderrBuffer}${chunk.toString()}`.slice(-2000);
    });

    const rl = readline.createInterface({ input: child.stdout });
    let resolveReady;
    let rejectReady;
    let settled = false;
    const readyTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        rejectReady(new Error(`Windows input worker startup timed out.${stderrBuffer ? ` ${stderrBuffer.trim()}` : ""}`));
      }
    }, WORKER_READY_TIMEOUT_MS);

    readyPromise = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });

    rl.on("line", (line) => {
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        return;
      }
      if (parsed.ready) {
        if (!settled) {
          settled = true;
          clearTimeout(readyTimer);
          resolveReady(child);
        }
        return;
      }
      const entry = pending.get(parsed.id);
      if (!entry) return;
      pending.delete(parsed.id);
      clearTimeout(entry.timer);
      entry.resolve(parsed);
    });

    child.on("exit", (code) => {
      rl.close();
      clearTimeout(readyTimer);
      if (!settled) {
        settled = true;
        rejectReady(new Error(`Windows input worker exited (${code}).${stderrBuffer ? ` ${stderrBuffer.trim()}` : ""}`));
      }
      if (worker === child) {
        worker = null;
        readyPromise = null;
      }
      for (const [id, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error("Windows input worker exited unexpectedly."));
        pending.delete(id);
      }
    });

    worker = child;
    return readyPromise;
  }

  return {
    usesPhysicalCoords: true,
    async execute(payload) {
      const child = await ensureWorker();
      return new Promise((resolve, reject) => {
        const id = ++seq;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error("Windows input operation timed out."));
        }, WORKER_COMMAND_TIMEOUT_MS);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
      });
    },
    dispose() {
      if (worker && !worker.killed) {
        try {
          worker.kill();
        } catch {}
      }
      worker = null;
      readyPromise = null;
      for (const [id, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error("Windows driver stopped."));
        pending.delete(id);
      }
    },
  };
}

module.exports = { createWindowsDriver };
