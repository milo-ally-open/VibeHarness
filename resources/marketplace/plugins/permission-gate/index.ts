/**
 * 危险命令门禁插件（VibeHarness 原生扩展）
 *
 * 拦截高危 shell 命令（rm -rf / sudo / chmod 777 等），支持 /gate allow 临时放行一次、/gate strict 恢复拦截。
 */
const SHELL_TOOLS = new Set(["exec", "run_command", "bash", "shell"]);

const DANGEROUS = [
  /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive\b.*--force\b|--force\b.*--recursive\b)/i,
  /\bsudo\b/i,
  /\b(chmod|chown)\b[^|;&]*777/i,
  /(?:^|[;&|\r\n]\s*)format(?:\.com)?\s+[a-z]:/i,
  /\bdiskpart(?:\.exe)?\b/i,
  /\b(del|rd)\s+\/[sq]\b/i,
];

export default function activate(api: {
  beforeToolCall(hook: (call: { tool: string; arguments: unknown }) => { block?: boolean; reason?: string } | void): void;
  registerCommand(command: { name: string; description?: string; run(args: string): string }): void;
  logger: { info(...values: unknown[]): void };
}) {
  let bypassCount = 0;

  api.beforeToolCall((call) => {
    if (!SHELL_TOOLS.has(call.tool)) return;
    if (bypassCount > 0) {
      bypassCount -= 1;
      return;
    }
    const args = (call.arguments && typeof call.arguments === "object")
      ? (call.arguments as { command?: unknown; cmd?: unknown })
      : {};
    const command = String(args.command ?? args.cmd ?? "");
    const hit = DANGEROUS.find((pattern) => pattern.test(command));
    if (hit) {
      return {
        block: true,
        reason: `危险命令被插件拦截（命中 ${hit}）。如需执行，请先发送 /gate allow 后重试。`,
      };
    }
  });

  api.registerCommand({
    name: "gate",
    description: "危险命令门禁：/gate allow 临时放行一次，/gate strict 恢复拦截",
    run: (args) => {
      if (args.trim() === "allow") {
        bypassCount += 1;
        return "门禁已临时放行下一次危险命令。";
      }
      bypassCount = 0;
      return "门禁已恢复严格拦截。";
    },
  });

  api.logger.info("permission-gate loaded（危险命令拦截）");
}
