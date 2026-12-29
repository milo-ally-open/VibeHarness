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

    public static void SendKeyState(ushort vk, bool keyUp) {
        var input = new INPUT[] { KeyInput(vk, 0, keyUp ? KEYEVENTF_KEYUP : 0) };
        SendInput(1, input, Marshal.SizeOf(typeof(INPUT)));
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
