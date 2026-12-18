import { LuListChecks, LuTarget, LuX } from "react-icons/lu";
import type { ComposerMode } from "./slashCommands.js";

export function ComposerModeChip({
  mode,
  onExit,
}: {
  readonly mode: ComposerMode;
  readonly onExit: () => void;
}) {
  if (mode === "default") return null;
  const name = mode === "plan" ? "计划" : "目标";
  const Icon = mode === "plan" ? LuListChecks : LuTarget;
  return <button
    className="mc-modebadge"
    type="button"
    data-mode={mode}
    aria-label={`${name}模式已启用，点击退出`}
    title={`${name}模式已启用 · 点击退出`}
    onClick={onExit}
  >
    <Icon size={14} />
    <span className="mc-composer__pilllabel">{name}模式</span>
    <LuX size={12} />
  </button>;
}
