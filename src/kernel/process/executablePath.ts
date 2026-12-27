import { existsSync, statSync } from "node:fs";
import { delimiter, extname, isAbsolute, join } from "node:path";

/** 在 PATH 里解析可执行文件；沙箱 runner 的 CreateProcessAsUserW 需要绝对路径。 */
export function resolveExecutableOnPath(
  file: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (!file) return undefined;
  const candidates: string[] = [];
  if (isAbsolute(file) || file.includes("/") || file.includes("\\")) {
    candidates.push(file);
  } else {
    const pathValue = env.PATH ?? env.Path ?? "";
    for (const dir of pathValue.split(delimiter).filter(Boolean)) {
      candidates.push(join(dir, file));
      if (platform === "win32" && !extname(file)) {
        candidates.push(join(dir, `${file}.exe`));
      }
    }
    if (platform === "win32") {
      const systemRoot = env.SystemRoot ?? env.SYSTEMROOT;
      if (systemRoot) {
        candidates.push(join(systemRoot, "System32", file));
        if (!extname(file)) {
          candidates.push(join(systemRoot, "System32", `${file}.exe`));
        }
        // Windows PowerShell 5.1 不在 System32 根下，PATH 偶尔也不带它
        candidates.push(join(systemRoot, "System32", "WindowsPowerShell", "v1.0", file));
        if (!extname(file)) {
          candidates.push(
            join(systemRoot, "System32", "WindowsPowerShell", "v1.0", `${file}.exe`),
          );
        }
      }
    }
  }
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      // 无权限/瞬时消失的候选继续看下一个
    }
  }
  return undefined;
}
