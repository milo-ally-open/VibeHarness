# 桌面安装包

在对应平台和架构的机器上安装 Bun，执行 `bun install --frozen-lockfile`，然后运行
`bun run package:win`、`bun run package:linux` 或 `bun run package:mac`。
默认输出至 `dist/installers`。Windows 使用 Inno Setup 和独立启动器生成可选择安装目录的单文件离线安装程序，当前文件名为 `VibeHarness-Setup-r8-<版本>-<架构>.exe`。只需分发此 EXE，无需附带其他文件或联网下载。启动器会探测可写的私有临时目录，并为安装进程单独设置 TEMP 和 TMP。安装前会检查目标目录写入权限及已有文件是否可替换。浏览选择目录时使用所选的完整路径，不再自动追加 VibeHarness。若目录受保护，请选择当前用户可写的目录，或使用安装器提供的管理员安装模式。Linux 生成 AppImage 和 deb，macOS 生成 dmg 和 zip。旧版 NSIS 安装包请勿继续分发。

安装包包含桌面界面、本地服务、Bun，以及对应平台的 Python、pip、Node.js 和 Git。Linux 还包含 bubblewrap，Debian 包使用 gzip 以加快构建和解压。用户运行应用无需另外安装这些运行时。系统图形库、操作系统安全策略和模型服务凭据仍由用户环境提供。

Windows 构建使用非固实 7z 快速压缩，安装时由 Inno Setup 解包并记录卸载文件。应用输入未变化时，修改安装器可复用 Electron 暂存目录和经 SHA256 校验的归档。完整安装包未变化时可直接复用安装包。首次构建仍需读取全部依赖文件，安装耗时也受磁盘和实时安全扫描影响。

首次打包需要联网下载并校验固定版本的工具运行时和打包工具。下载和构建缓存保存在 `build/`，详细日志保存在 `build/logs/`。后续构建复用未变化的 GUI 和安装包，并增量检查 TypeScript。Windows 默认使用无损 ZIP 快速压缩，可通过 `ELECTRON_BUILDER_COMPRESSION_LEVEL` 调整，发布时可选择更高等级以减小体积。完整打包结束后会检查包内文件，并在匹配的平台上运行内置运行时和服务的冒烟测试。`bun run package:win` 还会尝试在隔离数据目录启动打包后的 Electron 主程序，检查受保护 MCP 凭据不可用时的恢复行为。如果主机在应用入口执行前触发 Electron 原生 V8 异常，该项会记录为跳过，不代表桌面界面启动已通过。手动修改 `node_modules` 或运行时缓存时，使用 `VIBEHARNESS_DISABLE_PACKAGE_CACHE=1` 强制重新打包。

Windows 需要系统 .NET Framework 4.x 编译器，可用 `bun run package:win --msi` 额外生成 MSI。Inno 编译器和解包工具从固定版本下载，并在使用前校验 SHA256。安装器默认按当前用户安装，支持选择目录和卸载，也可选择便携安装。每次 `bun run package:win` 都会在隔离目录检查长路径和锁定文件拒绝行为，并真实安装、校验便携载荷；这一步会增加数分钟，可用 `--skip-install-smoke` 显式跳过。未配置受信任的代码签名证书时，Windows 可能提示未知发布者。发布版本应配置 electron-builder 签名凭据和 `VIBEHARNESS_INNO_SIGN_COMMAND`，并设置 `VIBEHARNESS_REQUIRE_SIGNING=1`。签名命令使用 Inno SignTool 格式，`$f` 为待签名文件。macOS 公开分发还需配置 Developer ID 签名和公证。

跨平台构建需要目标平台 Bun 和预备好的目标运行时，分别通过 `VIBEHARNESS_PACKAGE_BUN` 和 `VIBEHARNESS_PREBUILT_TOOL_RUNTIMES` 提供。目标架构由 `VIBEHARNESS_PACKAGE_ARCH` 指定。部分安装格式需要在原生平台构建，推荐在对应平台的 CI 执行完整构建与测试。
