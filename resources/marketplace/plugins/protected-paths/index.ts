/**
 * 敏感文件保护插件（VibeHarness 原生扩展）
 *
 * 阻止 write / edit / multi_edit / delete_file / move_file 触碰敏感路径（.env、.git、node_modules、.vibeharness 等）。
 * 可用 /protect 查看清单，/protect add <片段> 追加，/protect remove <片段> 移除。
 */
const WRITE_TOOLS = new Set(["write", "edit", "multi_edit", "patch", "delete_file", "move_file", "write_file", "edit_file"]);
const DEFAULT_PROTECTED = [".env", ".git/", ".git\\", "node_modules/", "node_modules\\", ".vibeharness/", ".vibeharness\\", "id_rsa"];

export default function activate(api: {
  beforeToolCall(hook: (call: { tool: string; arguments: unknown }) => { block?: boolean; reason?: string } | void): void;
  registerCommand(command: { name: string; description?: string; run(args: string): string }): void;
  logger: { info(...values: unknown[]): void };
}) {
  const protectedPaths: string[] = [...DEFAULT_PROTECTED];

  api.beforeToolCall((call) => {
    if (!WRITE_TOOLS.has(call.tool)) return;
    const input = (call.arguments && typeof call.arguments === "object")
      ? (call.arguments as { path?: unknown; from?: unknown; to?: unknown; edits?: unknown })
      : {};
    const paths: string[] = [];
    if (typeof input.path === "string") paths.push(input.path);
    if (typeof input.from === "string") paths.push(input.from);
    if (typeof input.to === "string") paths.push(input.to);
    if (Array.isArray(input.edits)) {
      for (const edit of input.edits) {
        const p = (edit as { path?: unknown })?.path;
        if (typeof p === "string") paths.push(p);
      }
    }
    for (const target of paths) {
      const hit = protectedPaths.find((fragment) => target.includes(fragment));
      if (hit) {
        return {
          block: true,
          reason: `路径 "${target}" 受保护（命中规则 "${hit}"）。用 /protect remove ${hit} 可解除。`,
        };
      }
    }
  });

  api.registerCommand({
    name: "protect",
    description: "查看/管理受保护路径：/protect、/protect add <片段>、/protect remove <片段>",
    run: (args) => {
      const [action, value] = args.trim().split(/\s+/);
      if (action === "add" && value) {
        if (!protectedPaths.includes(value)) protectedPaths.push(value);
        return `已追加保护规则：${value}`;
      }
      if (action === "remove" && value) {
        const index = protectedPaths.indexOf(value);
        if (index >= 0) protectedPaths.splice(index, 1);
        return `已移除保护规则：${value}`;
      }
      return `当前保护规则：\n${protectedPaths.map((p) => `- ${p}`).join("\n")}`;
    },
  });

  api.logger.info("protected-paths loaded（敏感路径保护）");
}
