import { Fragment, useEffect, useRef } from "react";
import { LuBlocks, LuFileText, LuListChecks, LuSparkles, LuTarget, LuWorkflow } from "react-icons/lu";
import {
  isPluginCommand,
  type SlashCommandSuggestion,
  type SlashSkillSuggestion,
} from "./slashCommands.js";
import { translate } from "../I18n/i18n.js";

export function SlashCommandMenu({
  commands,
  skills,
  icons,
  activeIndex,
  onActiveIndexChange,
  onSelectCommand,
  onSelectSkill,
  ariaLabel,
  idPrefix,
}: {
  readonly commands: readonly SlashCommandSuggestion[];
  readonly skills: readonly SlashSkillSuggestion[];
  readonly icons: Readonly<Record<string, string>>;
  readonly activeIndex: number;
  readonly onActiveIndexChange: (index: number) => void;
  readonly onSelectCommand: (command: SlashCommandSuggestion) => void;
  readonly onSelectSkill: (skill: SlashSkillSuggestion) => void;
  readonly ariaLabel: string;
  readonly idPrefix: string;
}) {
  const choiceCount = commands.length + skills.length;
  const activeOption = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    activeOption.current?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, choiceCount]);

  return <div className="mc-mention mc-slashmenu mc-slash-commands" role="listbox" aria-label={ariaLabel}>
    <div className="mc-mention__head mc-slashmenu__head">
      <LuWorkflow size={14} />{translate("chat.slashTitle")}
      <span className="mc-mention__hint">{translate("chat.selectInsert")}</span>
    </div>
    {choiceCount > 0 ? <ul className="mc-mention__list mc-slashmenu__list">
      {commands.map((command, index) => {
        const pluginCommand = isPluginCommand(command);
        const modeCommand = Boolean(command.mode);
        const previous = commands[index - 1];
        const startsModeGroup = modeCommand && !previous?.mode;
        const startsMarkdownGroup = !modeCommand && !pluginCommand
          && (!previous || previous.mode || isPluginCommand(previous));
        const startsPluginGroup = pluginCommand
          && (!previous || !isPluginCommand(previous));
        const icon = pluginCommand ? icons[command.source] : undefined;
        return <Fragment key={`${command.source}:${command.name}`}>
          {startsModeGroup && <li className="mc-mention__group" role="presentation">{translate("chat.mode")}</li>}
          {startsMarkdownGroup && <li className="mc-mention__group" role="presentation">{translate("chat.workspaceCommands")}</li>}
          {startsPluginGroup && <li className="mc-mention__group" role="presentation">{translate("chat.pluginCommands")}</li>}
          <li>
            <button
              id={`slash-command-${idPrefix}-${index}`}
              className="mc-slashmenu__item"
              type="button"
              role="option"
              aria-selected={activeIndex === index}
              data-active={activeIndex === index}
              ref={activeIndex === index ? activeOption : undefined}
              onMouseEnter={() => onActiveIndexChange(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onSelectCommand(command)}
            >
              {icon
                ? <img className="mc-slashmenu__icon" src={icon} alt="" />
                : pluginCommand
                  ? <LuBlocks className="mc-slashmenu__icon" size={15} />
                  : command.mode === "plan"
                    ? <LuListChecks className="mc-slashmenu__icon" size={15} />
                    : command.mode === "goal"
                      ? <LuTarget className="mc-slashmenu__icon" size={15} />
                      : command.mode === "learn"
                        ? <LuSparkles className="mc-slashmenu__icon" size={15} />
                  : <LuFileText className="mc-slashmenu__icon" size={15} />}
              <span className="mc-slashmenu__title">/{command.name}</span>
              <span className="mc-slashmenu__desc">
                {[
                  command.pluginName,
                  command.mode === "plan"
                    ? translate("chat.planSlashDesc")
                    : command.mode === "goal"
                      ? translate("chat.goalSlashDesc")
                      : command.mode === "learn"
                        ? translate("chat.learnSlashDesc")
                        : command.description,
                ].filter(Boolean).join(" · ")
                  || translate(pluginCommand ? "chat.pluginCommands" : "chat.workspaceCommands")}
              </span>
            </button>
          </li>
        </Fragment>;
      })}
      {skills.length > 0 && <li className="mc-mention__group mc-slashmenu__group" role="presentation">{translate("chat.skills")}</li>}
      {skills.map((skill, index) => {
        const selectedIndex = commands.length + index;
        return <li key={`skill:${skill.id}`}>
          <button
            id={`slash-skill-${idPrefix}-${index}`}
            className="mc-slashmenu__item"
            type="button"
            role="option"
            aria-selected={activeIndex === selectedIndex}
            data-active={activeIndex === selectedIndex}
            ref={activeIndex === selectedIndex ? activeOption : undefined}
            onMouseEnter={() => onActiveIndexChange(selectedIndex)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onSelectSkill(skill)}
          >
            {icons[`skill:${skill.id}`]
              ? <img className="mc-slashmenu__icon" src={icons[`skill:${skill.id}`]} alt="" />
              : <LuSparkles className="mc-slashmenu__icon" size={14} />}
            <span className="mc-slashmenu__title">{skill.name}</span>
            <span className="mc-slashmenu__desc">
              {skill.description || translate(skill.installed ? "chat.installed" : "chat.installOnSelect")}
            </span>
          </button>
        </li>;
      })}
    </ul> : <p className="mc-mention__empty">{translate("chat.noCommands")}</p>}
  </div>;
}
