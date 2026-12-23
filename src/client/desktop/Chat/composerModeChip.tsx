import { LuListChecks, LuTarget, LuX } from "react-icons/lu";
import type { ComposerMode } from "./slashCommands.js";
import { translate } from "../I18n/i18n.js";

export function ComposerModeChip({
  mode,
  onExit,
}: {
  readonly mode: ComposerMode;
  readonly onExit: () => void;
}) {
  if (mode === "default") return null;
  const name = translate(mode === "plan" ? "chat.planMode" : "chat.goalMode");
  const activeHint = translate("chat.modeEnabledExit", { mode: name });
  const Icon = mode === "plan" ? LuListChecks : LuTarget;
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
