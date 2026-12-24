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
