import { useEffect, useRef } from "react";
import { LuCheck, LuListChecks, LuPaperclip, LuPuzzle, LuSparkles, LuTarget } from "react-icons/lu";
import { translate } from "../I18n/i18n.js";
import type { ComposerMode, SlashCommandSuggestion, SlashSkillSuggestion } from "./slashCommands.js";

export type ComposerPlugin = { readonly id: string; readonly name: string; readonly enabled: boolean };

export function ComposerAddMenu({
  mode, plugins, commands, skills, icons, fileDisabled = false, onAddFile, onMode, onPlugin, onCommand, onSkill, onBrowse, onClose,
}: {
  readonly mode: ComposerMode;
  readonly plugins: readonly ComposerPlugin[];
  readonly commands: readonly SlashCommandSuggestion[];
  readonly skills: readonly SlashSkillSuggestion[];
  readonly icons: Readonly<Record<string, string>>;
  readonly fileDisabled?: boolean;
  readonly onAddFile: () => void;
  readonly onMode: (mode: Exclude<ComposerMode, "default">) => void;
  readonly onPlugin: (plugin: ComposerPlugin) => void;
  readonly onCommand: (command: SlashCommandSuggestion) => void;
  readonly onSkill: (skill: SlashSkillSuggestion) => void;
  readonly onBrowse: () => void;
  readonly onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { panel.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true }); }, []);
  const modes = [
    ["plan", translate("chat.planMode"), LuListChecks],
    ["goal", translate("chat.goalMode"), LuTarget],
    ["learn", translate("chat.learnMode"), LuSparkles],
  ] as const;
  return <div className="mc-mention mc-slashmenu mc-addmenu" ref={panel} role="menu"
    aria-label={translate("main.plusMenuDialogAria")}
    onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); return; }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const buttons = [...(panel.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }}>
    <div className="mc-addmenu__group">{translate("main.addFile")}</div>
    <button type="button" role="menuitem" className="mc-addmenu__item" disabled={fileDisabled} onClick={onAddFile}>
      <LuPaperclip size={16} /><span>{translate("main.addFile")}</span>
    </button>
    {modes.map(([value, label, Icon]) => <button key={value} type="button" role="menuitemradio"
      aria-checked={mode === value} className="mc-addmenu__item" onClick={() => onMode(value)}>
      <Icon size={16} /><span>{label}</span>{mode === value && <LuCheck size={14} />}
    </button>)}
    {plugins.length > 0 && <div className="mc-addmenu__group">{translate("main.plugins")}</div>}
    {plugins.filter((plugin) => plugin.enabled).map((plugin) => <button key={plugin.id} type="button"
      role="menuitem" className="mc-addmenu__item" onClick={() => onPlugin(plugin)}>
      <LuPuzzle size={16} /><span>{plugin.name || plugin.id}</span>
    </button>)}
    {commands.filter((command) => command.source.startsWith("plugin:")).map((command) => <button
      key={`${command.source}:${command.name}`} type="button" role="menuitem" className="mc-addmenu__item"
      onClick={() => onCommand(command)}>
      {icons[command.source] ? <img src={icons[command.source]} alt="" /> : <LuPuzzle size={16} />}
      <span>/{command.name}</span><small>{command.pluginName ?? command.description}</small>
    </button>)}
    <div className="mc-addmenu__group">{translate("main.skills")}</div>
    {skills.map((skill) => <button key={skill.id} type="button" role="menuitem" className="mc-addmenu__item"
      title={skill.description} onClick={() => onSkill(skill)}>
      {icons[`skill:${skill.id}`] ? <img src={icons[`skill:${skill.id}`]} alt="" /> : <LuSparkles size={16} />}
      <span>{skill.name}</span><small>{skill.description}</small>
    </button>)}
    <button type="button" role="menuitem" className="mc-addmenu__item" onClick={onBrowse}>
      <LuPuzzle size={16} /><span>{translate("main.browsePlugins")}</span>
    </button>
  </div>;
}
