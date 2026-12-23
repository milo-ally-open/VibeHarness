/**
 * 自动提交插件（VibeHarness 原生扩展）
 *
 * turn_end 且状态 completed 时，若工作区是 git 仓库且有未提交改动，自动 commit。
 * 默认关闭：/autocommit on 开启、/autocommit off 关闭，状态持久化。
 */
import { execFile } from "node:child_process";

function git(cwd: string, args: string[]): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, windowsHide: true }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        output: `${stdout}${stderr}`.trim() || (error?.message ?? ""),
      });
    });
  });
}

function resolveWorkspace(): string {
  return process.env.VIBEHARNESS_WORKSPACE?.trim() || process.cwd();
}

export default function activate(api: {
  registerCommand(command: { name: string; description?: string; run(args: string): string | Promise<string> }): void;
  on(event: "turn_end", handler: (event: { turnId: string; status: string }) => void | Promise<void>): void;
  storage: { get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<void> };
  logger: { info(...values: unknown[]): void; warn(...values: unknown[]): void };
}) {
  let enabled = false;
  let running = false;

  void api.storage.get<boolean>("enabled").then((value) => {
    enabled = value === true;
  });

  api.registerCommand({
    name: "autocommit",
    description: "回合结束自动 git commit：/autocommit on 开启，/autocommit off 关闭",
    run: async (args) => {
      enabled = args.trim() === "on";
      await api.storage.set("enabled", enabled);
      return enabled ? "自动提交已开启：每个完成的回合若有改动将自动 commit。" : "自动提交已关闭。";
    },
  });

  api.on("turn_end", async (event) => {
    if (!enabled || event.status !== "completed" || running) return;
    running = true;
    try {
      const cwd = resolveWorkspace();
      const status = await git(cwd, ["status", "--porcelain"]);
      if (!status.ok || status.output.length === 0) return;
      const add = await git(cwd, ["add", "-A"]);
      if (!add.ok) {
        api.logger.warn(`auto-commit add failed: ${add.output}`);
        return;
      }
      const commit = await git(cwd, [
        "commit",
        "-m",
        `chore: auto-commit after completed turn (${event.turnId.slice(0, 8)})`,
      ]);
      if (!commit.ok) api.logger.warn(`auto-commit failed: ${commit.output}`);
      else api.logger.info(`auto-commit done: ${commit.output.split("\n")[0]}`);
    } finally {
      running = false;
    }
  });

  api.logger.info("auto-commit loaded（默认关闭，/autocommit on 开启）");
}
