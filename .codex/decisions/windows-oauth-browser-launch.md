# Use the interactive Windows URL handler for OAuth

The kernel's reusable external URL launcher used `rundll32.exe url.dll,FileProtocolHandler`.
OAuth sign-in remained pending without presenting a browser page, even though the detached
child process reported a successful spawn. In the desktop runtime, route OAuth URL opening
through the authenticated loopback bridge and Electron's `shell.openExternal`, which uses
the interactive user's registered browser. Keep a platform opener for non-desktop runtimes.
This is a reusable platform behavior shared by built-in provider OAuth and MCP OAuth, and
therefore meets the kernel change criteria in `AGENTS.md`.
