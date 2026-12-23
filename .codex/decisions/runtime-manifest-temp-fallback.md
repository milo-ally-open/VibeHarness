# Runtime manifest temp directory fallback

`createRuntimeManifest` normally creates its transient manifest under the OS
temporary directory. On managed Windows installations, the configured temp
directory can exist but reject writes with `EPERM` or `EACCES`, which prevents
the Agent server from starting.

Desktop Agent servers receive an app-owned runtime temporary directory under
Electron's user data folder. `createRuntimeManifest` tries that configured
location, the normal OS temp path, and finally the workspace-local
`.vibeharness-cache/runtime-tmp` directory. It falls through only for
`EACCES`/`EPERM`; other filesystem errors remain visible. The per-run directory
is removed by the existing cleanup function, and generated files stay outside
`src`.

This keeps the fallback reusable for every host while giving desktop-managed
workspaces a writable location that does not depend on the permissions of the
workspace itself.
