# 贡献指南（Contributing to VibeHarness）

感谢关注与参与 **VibeHarness** 的开发！为保持代码库清晰、可测试且无构建污染，请在提交 PR 前阅读以下约定。

---

## 1. 开发环境准备

- **运行时**：[Bun](https://bun.sh/) `>= 1.4.3`
- **桌面端**：Electron（随 `bun install` 安装）

```sh
git clone https://github.com/milo-ally-open/VibeHarness.git
cd VibeHarness
bun install
```

### 常用命令

| 命令 | 用途 |
| --- | --- |
| `bun run dev` | 启动桌面端开发模式（Electron + Vite HMR + 本地 Agent BFF） |
| `bun run gui` | 先构建前端资源，再启动生产形态 Electron 桌面应用 |
| `bun run server` | 构建前端并仅启动本地 Loopback Agent BFF 服务 |
| `bun run build` | 执行 `tsc -b`、`gui:check`、`gui:build` 与源码目录洁净度校验 |
| `bun run check:types` | 执行 `build` 并额外校验测试文件类型（`tsconfig.tests.json`） |
| `bun run test` | 运行全量类型检查 + 所有单元与集成测试 |
| `bun run test:watch` | 监听模式运行内核基础测试 |

`bun run test` 使用临时应用数据、插件缓存和 Git 配置，避免读取本机配置或操作真实仓库。GitHub Actions 会在 Windows、Linux 和 macOS 上运行同一套检查。构建与打包脚本的测试可用 `bun scripts/test/runTests.ts test/scripts` 单独运行。
项目文档的本地链接可用 `bun scripts/check/documentationLinks.ts` 检查，CI 也会执行此检查。

---

## 2. 目录与代码规范

1. **职责边界清晰**：
   - `src/packages/`：可复用微内核契约与通用实现，禁止引入具体模型厂商协议或产品 UI 逻辑；保持 `system ← model/tool/context/loop ← runtime ← sdk` 单向依赖。
   - `src/kernel/`：Agent 运行时策略与工具实现，按领域拆分目录（如 `tools/<ToolName>/`、`providers/<Provider>/`）。
   - `src/server/`：BFF HTTP/SSE 路由与宿主适配层，不包含 Agent Loop 或上下文策略。
   - `src/client/desktop/`：Electron 主进程、Preload 与 React/Vite 界面模块。
2. **禁止编译产物污染 `src/`**：
   - 所有编译与打包输出必须进入 `build/` 或配置的输出目录，`bun run build` 末尾的 `scripts/build/assertSourceTreeClean.ts` 会拦截 `src/` 下的意外生成物。
3. **测试与实现相邻**：
   - 新功能或 Bug 修复请在同一目录下补充对应的 `*.test.ts` / `*.test.tsx` / `*.spec.ts`，并在提交前确保 `bun run test` 通过。
4. **架构决策记录（ADR）**：
   - 涉及核心运行时契约、跨层接口或重要行为调整时，建议在 `.codex/decisions/` 下补充简明的决策记录文档，说明背景、约束与取舍。

---

## 3. 提交规范建议

推荐使用 Conventional Commits 风格，按功能模块拆分独立提交：

- `feat(desktop): ...` — 桌面端新功能或交互增强
- `fix(auth): ...` — 认证、OAuth 或凭据恢复修复
- `refactor(kernel,server): ...` — 内核或 BFF 重构
- `docs: ...` — 文档更新与补充
- `test(...): ...` — 测试补充与修复

提交前请自检：
- 未包含任何个人 API Key、OAuth Token、测试日志或 `.meowcode/` / `.vibeharness/` 本地缓存文件。
- `bun run build` 与相关 `bun test` 均已通过。

## 4. 本地数据与忽略规则

根目录的 .vibeharness/、.vibeharness-cache/、参考源码目录及构建产物不进入版本控制。环境变量文件、日志、临时文件和数据库运行文件也应留在本地。可提交不含凭据的 .env.example。忽略规则不会自动移除已经跟踪的文件。
