import { LuListChecks, LuSparkles, LuTarget, LuX } from "react-icons/lu";
import type { ComposerMode } from "./slashCommands.js";
import { translate } from "../I18n/i18n.js";

const MODE_LABELS: Record<Exclude<ComposerMode, "default">, "chat.planMode" | "chat.goalMode" | "chat.learnMode"> = {
  plan: "chat.planMode",
  goal: "chat.goalMode",
  learn: "chat.learnMode",
};

const MODE_ICONS = {
  plan: LuListChecks,
  goal: LuTarget,
  learn: LuSparkles,
} as const;

export function ComposerModeChip({
  mode,
  onExit,
}: {
  readonly mode: ComposerMode;
  readonly onExit: () => void;
}) {
  if (mode === "default") return null;
  const name = translate(MODE_LABELS[mode]);
  const activeHint = translate("chat.modeEnabledExit", { mode: name });
  const Icon = MODE_ICONS[mode];
  return <button
    className="mc-modebadge"
    type="button"
    data-mode={mode}
    aria-label={activeHint}
    title={activeHint}
    onClick={onExit}
  >
    <Icon size={14} />
    <span className="mc-composer__pilllabel">{name}</span>
    <LuX size={12} />
  </button>;
}
