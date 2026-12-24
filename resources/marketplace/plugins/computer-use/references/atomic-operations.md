# Computer Use Atomic Operations Reference

## Coordinate Spaces
- **`image` (default)**: Coordinates are measured directly in the pixel space of the latest full-screen `screenshot` (e.g., `0..1568` x `0..980`). The MCP server scales them linearly to logical screen coordinates and OS physical coordinates.
- **`logical`**: OS logical coordinates (matching `x`, `y`, `width`, `height` returned by `windows(action="list")`).

## Supported Virtual Keys (`keyboard`)
- **Modifiers**: `ctrl` (`control`), `shift`, `alt` (`menu`), `meta` (`win`, `super`, `cmd`)
- **Navigation**: `enter` (`return`), `tab`, `esc` (`escape`), `space`, `backspace`, `delete` (`del`), `insert`, `home`, `end`, `pageup`, `pagedown`, `left`, `up`, `right`, `down`
- **System / Function**: `apps` (`menu_key`), `capslock`, `printscreen`, `f1`..`f12`
- **Alphanumeric**: `a`..`z`, `0`..`9`

## Scroll Convention (`mouse` `action="scroll"`)
- `deltaY > 0`: Scroll up (away from user); `deltaY < 0`: Scroll down (toward user). Typical wheel notch on Windows is `120` or `-120`.
- `deltaX > 0`: Scroll right; `deltaX < 0`: Scroll left.

## Platform Behavior
- **Windows (`win32`)**: Uses `bun:ffi` directly against `user32.dll` (`SendInput` with `MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE`, `EnumWindows`, `GetForegroundWindow`, `WindowFromPoint`) and `dwmapi.dll` (`DwmGetWindowAttribute` `DWMWA_CLOAKED` filtering).
- **macOS (`darwin`)**: Uses `cliclick` and AppleScript (`System Events`). Accessibility permission is required for the host terminal/app.
- **Linux (`linux`)**: Uses `xdotool` and `wmctrl` on X11.
