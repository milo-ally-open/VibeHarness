import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  LuArrowUp,
  LuCheck,
  LuChevronDown,
  LuChevronRight,
  LuFolder,
  LuListChecks,
  LuLoaderCircle,
  LuPuzzle,
  LuShieldAlert,
  LuSparkles,
  LuSquare,
  LuSquarePen,
  LuTarget,
  LuX,
} from "react-icons/lu";
import {
  ChatTimeline,
  ComposerFrame,
  resizeComposerTextarea,
  EventCard,
  combinePersistedAndLiveToolEvents,
  mergeToolLifecycleEvents,
  type AgentEvent,
} from "../Chat/module.js";
import { anchorRunEventsToLatestTurn } from "../Chat/messageTurns.js";
import { removePersistedAssistantDuplicates } from "../Chat/toolEvents.js";
import {
  buildPersistedTrajectoryRows,
  type TrajectoryMessage,
  type TrajectoryTurn,
} from "../Chat/trajectoryRows.js";
import {
  INITIAL_INPUT_HISTORY_STATE,
  appendInputHistory,
  collectUserInputHistory,
  stepInputHistory,
  type InputHistoryState,
} from "../Chat/inputHistory.js";
import {
  MODE_SLASH_COMMANDS,
  encodePluginCommandPrompt,
  encodeSkillReferencePrompt,
  encodeTypedPluginCommand,
  filterSlashCommands,
  filterSlashSkills,
  findSlashCommandMatch,
  insertSlashCommand,
  isPluginCommand,
  modeChangesActiveRun,
  moveSlashCommandIndex,
  parseModeSlashCommand,
  replaceSlashCommandMatch,
  resolveLearnModeDraftTransition,
  resolveLearnModeSubmissionText,
  resolveModeChipExitDraft,
  toggleComposerMode,
  visibleComposerMode,
  type ComposerMode,
  type SlashCommandSuggestion,
  type SlashSkillSuggestion,
} from "../Chat/slashCommands.js";
import { SlashCommandMenu } from "../Chat/slashCommandMenu.js";
import { ModelSelector, type SelectableModel } from "../Models/module.js";
import { AskUserCard, type AskUserCardRequest } from "../Renderer/module.js";
import { translate } from "../I18n/i18n.js";
import {
  resolveSubagentPermissionMode,
} from "./subagentSettings.js";

export type PermissionMode = "read-only" | "ask" | "auto" | "full";

export interface ChildAgentSettings {
  readonly model?: string;
  readonly reasoningEffort?: string;
  readonly permissionMode?: PermissionMode;
}

export interface ChildAgentChatSession {
  readonly id: string;
  readonly title?: string;
  readonly mode?: ComposerMode;
  readonly messages?: TrajectoryMessage[];
  readonly turns?: TrajectoryTurn[];
}

export interface ChildAgentChatRunState {
  readonly busy: boolean;
  readonly events: readonly AgentEvent[];
}

export function buildChildChatEvents(
  childSession: ChildAgentChatSession | null,
  runState: ChildAgentChatRunState,
): AgentEvent[] {
  const persistedToolEvents = childSession
    ? buildPersistedTrajectoryRows(childSession.messages ?? [], childSession.turns ?? [])
        .map((row) => row.event)
        .filter((event) => event.type === "tool_start" || event.type === "tool_result")
    : [];
  return removePersistedAssistantDuplicates(
    childSession?.messages ?? [],
    mergeToolLifecycleEvents(
      combinePersistedAndLiveToolEvents(
        persistedToolEvents,
        anchorRunEventsToLatestTurn(
          runState.events as AgentEvent[],
          childSession?.messages ?? [],
        ),
        { preferPersistedOutcomes: !runState.busy },
      ),
      { closeUnfinished: !runState.busy },
    ),
  );
}

export interface ChildAgentChatViewProps {
  readonly variant: "subagent" | "sidechat";
  readonly childSession: ChildAgentChatSession | null;
  readonly sessionTitleText: string;
  readonly workspaceLabel: string;
  readonly loading?: boolean;
  readonly running: boolean;
  readonly stopping: boolean;
  readonly runState: ChildAgentChatRunState;
  readonly askRequests: readonly AskUserCardRequest[];
  readonly onAnswerAsk: (callId: string, answers: readonly string[]) => Promise<void>;
  readonly models: readonly SelectableModel[];
  readonly parentModel: string;
  readonly parentReasoningEffort: string;
  readonly parentPermissionMode: PermissionMode;
  readonly childSettings: ChildAgentSettings;
  readonly onChangePermission: (mode: PermissionMode | undefined) => void;
  readonly onUpdateSettings: (patch: ChildAgentSettings) => void;
  readonly onPersistMode: (mode: ComposerMode) => Promise<boolean>;
  readonly onSend: (payload: {
    readonly message: string;
    readonly mode: ComposerMode;
    readonly onAccepted: () => void;
  }) => Promise<void>;
  readonly onStop: () => void;
  readonly onBack?: () => void;
  readonly onClose?: () => void;
  readonly onNewSideChat?: () => void;
  readonly onOpenModelsSettings: () => void;
  readonly slashCommands: readonly SlashCommandSuggestion[];
  readonly slashSkills: readonly SlashSkillSuggestion[];
  readonly slashIcons: Record<string, string>;
  readonly onInstallSkill: (skill: SlashSkillSuggestion) => Promise<boolean>;
  readonly error: string;
  readonly onComposerError: (message: string) => void;
  readonly onClearError: () => void;
  readonly onSlashMenuVisible?: () => void;
}

export const ChildAgentChatView = memo(function ChildAgentChatView({
  variant,
  childSession,
  sessionTitleText,
  workspaceLabel,
  loading = false,
  running,
  stopping,
  runState,
  askRequests,
  onAnswerAsk,
  models,
  parentModel,
  parentReasoningEffort,
  parentPermissionMode,
  childSettings,
  onChangePermission,
  onUpdateSettings,
  onPersistMode,
  onSend,
  onStop,
  onBack,
  onClose,
  onNewSideChat,
  onOpenModelsSettings,
  slashCommands,
  slashSkills,
  slashIcons,
  onInstallSkill,
  error,
  onComposerError,
  onClearError,
  onSlashMenuVisible,
}: ChildAgentChatViewProps) {
  const [draft, setDraft] = useState("");
  const [sentHistory, setSentHistory] = useState<string[]>([]);
  const [historyState, setHistoryState] = useState<InputHistoryState>(INITIAL_INPUT_HISTORY_STATE);
  const [draftCaret, setDraftCaret] = useState<number | null>(null);
  const [composerMode, setComposerMode] = useState<ComposerMode>(childSession?.mode ?? "default");
  const [selectedCommand, setSelectedCommand] = useState<SlashCommandSuggestion | null>(null);
  const [selectedSkills, setSelectedSkills] = useState<SlashSkillSuggestion[]>([]);
  const [slashActiveIndex, setSlashActiveIndex] = useState(0);
  const [permissionMenuOpen, setPermissionMenuOpen] = useState(false);
  const [permissionPopupPosition, setPermissionPopupPosition] = useState({ left: 16, bottom: 72 });
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    resizeComposerTextarea(textareaRef.current);
  }, [draft]);
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || typeof ResizeObserver === "undefined") return;
    let width = 0;
    const observer = new ResizeObserver(() => {
      const nextWidth = textarea.getBoundingClientRect().width;
      if (Math.abs(nextWidth - width) < 1) return;
      width = nextWidth;
      resizeComposerTextarea(textarea);
    });
    observer.observe(textarea);
    return () => observer.disconnect();
  }, []);
  const bodyRef = useRef<HTMLDivElement>(null);
  const permissionMenuRef = useRef<HTMLDivElement>(null);
  const permissionPopupRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setComposerMode(childSession?.mode ?? "default");
    setDraft("");
    setSelectedCommand(null);
    setSelectedSkills([]);
    setSlashActiveIndex(0);
    setPermissionMenuOpen(false);
    setHistoryState(INITIAL_INPUT_HISTORY_STATE);
  }, [childSession?.id]);

  useEffect(() => {
    if (childSession?.mode) setComposerMode(childSession.mode);
  }, [childSession?.mode]);

  useLayoutEffect(() => {
    if (!permissionMenuOpen) return;
    const position = () => {
      const rect = permissionMenuRef.current?.getBoundingClientRect();
      if (!rect) return;
      setPermissionPopupPosition({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 296)),
        bottom: Math.max(8, window.innerHeight - rect.top + 8),
      });
    };
    position();
    const closeOutside = (event: PointerEvent) => {
      if (!permissionMenuRef.current?.contains(event.target as Node)
        && !permissionPopupRef.current?.contains(event.target as Node)) {
        setPermissionMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPermissionMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [permissionMenuOpen]);

  const slashMatch = findSlashCommandMatch(draft, draftCaret ?? draft.length);
  const slashQuery = slashMatch?.query ?? null;
  const slashSuggestions = slashQuery === null
    ? []
    : filterSlashCommands([...MODE_SLASH_COMMANDS, ...slashCommands], slashQuery);
  const slashSkillSuggestions = slashQuery === null
    ? []
    : filterSlashSkills(slashSkills, slashQuery);
  const slashChoiceCount = slashSuggestions.length + slashSkillSuggestions.length;

  useEffect(() => {
    setSlashActiveIndex(0);
    if (slashQuery !== null) onSlashMenuVisible?.();
  }, [slashQuery]);

  const inputHistory = useMemo(
    () => collectUserInputHistory(childSession?.messages ?? [], sentHistory),
    [childSession?.messages, sentHistory],
  );
  const chatEvents = useMemo(
    () => buildChildChatEvents(childSession, runState),
    [childSession, runState],
  );

  useEffect(() => {
    if (variant !== "sidechat") return;
    bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight });
  }, [variant, childSession?.id, childSession?.messages?.length, chatEvents.length, running]);

  const renderChildEvent = useCallback(
    (event: unknown) => <EventCard event={event as AgentEvent} />,
    [],
  );

  const effectiveModel = childSettings.model ?? parentModel;
  const effectiveReasoning = childSettings.reasoningEffort
    ?? (childSettings.model ? "" : parentReasoningEffort);
  const effectivePermission = resolveSubagentPermissionMode(
    childSettings.permissionMode,
    parentPermissionMode,
  );
  const permissionLabel = translate(effectivePermission === "read-only"
    ? "main.readOnly"
    : effectivePermission === "ask"
      ? "main.askEveryTime"
      : effectivePermission === "auto"
        ? "main.workspaceAuto"
        : "main.fullAccess");
  const permissionSource = childSettings.permissionMode
    ? translate("main.customPermission")
    : translate("main.inheritParentPermission");

  async function changeComposerMode(next: ComposerMode) {
    setComposerMode(next);
    if (childSession) await onPersistMode(next);
  }

  function selectSlashCommand(command: SlashCommandSuggestion) {
    const next = replaceSlashCommandMatch(
      draft,
      slashMatch,
      command.mode || isPluginCommand(command) ? "" : insertSlashCommand(command.name),
    );
    if (command.mode) {
      const previousMode = composerMode;
      const nextMode = toggleComposerMode(previousMode, command.mode);
      void changeComposerMode(nextMode);
      const transition = resolveLearnModeDraftTransition({
        previousMode,
        nextMode,
        draft: next.text,
        defaultPrompt: translate("chat.learnDefaultPrompt"),
      });
      const finalText = transition ? transition.text : next.text;
      const finalCaret = transition ? transition.caret : next.caret;
      setSelectedCommand(null);
      setSelectedSkills([]);
      setDraft(finalText);
      setDraftCaret(finalCaret);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(finalCaret, finalCaret);
      });
      return;
    }
    if (isPluginCommand(command)) {
      setSelectedCommand(command);
      setSelectedSkills([]);
      setDraft(next.text);
      setDraftCaret(next.caret);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(next.caret, next.caret);
      });
      return;
    }
    setSelectedCommand(null);
    setSelectedSkills([]);
    setDraft(next.text);
    setDraftCaret(next.caret);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(next.caret, next.caret);
    });
  }

  async function selectSlashSkill(skill: SlashSkillSuggestion) {
    if (!skill.installed) {
      const installed = await onInstallSkill(skill);
      if (!installed) return;
    }
    const next = replaceSlashCommandMatch(draft, slashMatch, "");
    setSelectedSkills((items) => items.some((item) => item.id === skill.id)
      ? items
      : [...items, { ...skill, installed: true }]);
    setSelectedCommand(null);
    setDraft(next.text);
    setDraftCaret(next.caret);
    onClearError();
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(next.caret, next.caret);
    });
  }

  async function submitMessage() {
    const typedModeCommand = !selectedCommand && selectedSkills.length === 0
      ? parseModeSlashCommand(draft)
      : null;
    if (typedModeCommand) {
      const previousMode = composerMode;
      const nextMode = typedModeCommand.task
        ? typedModeCommand.mode
        : toggleComposerMode(previousMode, typedModeCommand.mode);
      if (!typedModeCommand.task) {
        void changeComposerMode(nextMode);
        const transition = resolveLearnModeDraftTransition({
          previousMode,
          nextMode,
          draft: "",
          defaultPrompt: translate("chat.learnDefaultPrompt"),
        });
        setDraft(transition ? transition.text : "");
        setDraftCaret(transition ? transition.caret : 0);
        return;
      }
    }
    const modeForSend = typedModeCommand?.task ? typedModeCommand.mode : composerMode;
    const content = typedModeCommand?.task ?? draft.trim();
    const rawSentText = typedModeCommand?.task
      ? content
      : selectedCommand
        ? encodePluginCommandPrompt(selectedCommand, draft.trim())
        : selectedSkills.length > 0
          ? encodeSkillReferencePrompt(selectedSkills, draft.trim())
          : encodeTypedPluginCommand(draft.trim(), slashCommands);
    const sentText = resolveLearnModeSubmissionText({
      mode: modeForSend,
      content: rawSentText,
      defaultPrompt: translate("chat.learnDefaultPrompt"),
      hasStructuredSelection: Boolean(selectedCommand || selectedSkills.length > 0),
    });
    if (!sentText || (selectedSkills.length > 0 && !draft.trim())) return;
    if (running) {
      if (modeForSend === "plan") {
        onComposerError(translate("mainRuntime.subagentRunningPlanError"));
        return;
      }
      if (childSession && modeChangesActiveRun(modeForSend, childSession.mode ?? "default")) {
        onComposerError(translate("mainRuntime.subagentModeKeptError"));
        return;
      }
    }
    await onSend({
      message: sentText,
      mode: modeForSend,
      onAccepted: () => {
        if (draft.trim()) {
          setSentHistory((current) => appendInputHistory(current, draft));
          setHistoryState(INITIAL_INPUT_HISTORY_STATE);
        }
        setDraft("");
        setDraftCaret(0);
        setSelectedCommand(null);
        setSelectedSkills([]);
        onClearError();
      },
    });
  }

  const visibleAskRequests = childSession
    ? askRequests.filter((ask) => ask.sessionId === childSession.id)
    : [];
  const hasMessagesOrEvents = (childSession?.messages?.length ?? 0) > 0 || chatEvents.length > 0;
  const canSubmit = visibleComposerMode(composerMode, draft) === "learn"
    || Boolean(draft.trim() || selectedCommand || selectedSkills.length > 0);
  const idPrefix = variant === "sidechat" ? "sidechat" : "subagent";

  return <section
    className={`subagent-session-view${variant === "sidechat" ? " subagent-session-view--sidechat" : ""}`}
    aria-label={variant === "sidechat" ? translate("tool.sideChat") : sessionTitleText}
  >
    {variant === "subagent" ? (
      <header className="subagent-session-view__head">
        <button type="button" className="subagent-session-view__back" onClick={onBack}>
          <LuChevronRight size={14} /> {translate("main.subagents")}
        </button>
        <span className="subagent-session-view__title" title={sessionTitleText}>
          {sessionTitleText}
        </span>
        <button
          type="button"
          className="icon-btn"
          title={translate("main.closeSubchat")}
          aria-label={translate("main.closeSubchat")}
          onClick={onClose}
        ><LuX size={15} /></button>
      </header>
    ) : (
      <header className="subagent-session-view__head subagent-session-view__head--sidechat">
        <div className="side-tool-chat__headmeta">
          <strong>{translate("tool.sideChat")}</strong>
          <span>{translate("tool.sideChatScope")}</span>
        </div>
        <div className="side-tool-chat__headactions">
          <button
            type="button"
            className="icon-btn"
            title={translate("tool.newSideChat")}
            aria-label={translate("tool.newSideChat")}
            disabled={stopping || loading}
            onClick={onNewSideChat}
          ><LuSquarePen size={15} /></button>
        </div>
      </header>
    )}
    <div className="subagent-session-view__body" ref={bodyRef}>
      {visibleAskRequests.map((ask) => <AskUserCard
        key={ask.callId}
        request={ask}
        onAnswer={onAnswerAsk}
      />)}
      {hasMessagesOrEvents && <ChatTimeline
        messages={childSession?.messages ?? []}
        events={chatEvents}
        running={running}
        renderEvent={renderChildEvent}
      />}
      {loading && <div className="subagent-session-view__loading">{translate("main.loadingSubchat")}</div>}
      {variant === "sidechat" && !hasMessagesOrEvents && !loading && (
        <p className="side-tool-chat__empty">{translate("tool.sideChatScope")}</p>
      )}
    </div>
    {error && <div className="approval-error subagent-composer__error" role="alert">{error}</div>}
    <div className="mc-composerwrap subagent-composerwrap">
      <ComposerFrame className="subagent-composer">
        <div className="mc-composer__context" aria-label={translate("main.subagentWorkspace")}>
          <span className="mc-composer__projpill" title={workspaceLabel}>
            <span className="mc-composer__projicon" aria-hidden="true"><LuFolder size={15} /></span>
            <span className="mc-composer__projname mc-truncate">{workspaceLabel}</span>
          </span>
        </div>
        {composerMode !== "default" && <button className="mc-mode-chip" type="button"
          title={translate("main.exitSubagentMode")}
          onClick={() => {
            const exitDraft = resolveModeChipExitDraft({
              mode: composerMode,
              draft,
              defaultLearnPrompt: translate("chat.learnDefaultPrompt"),
            });
            if (exitDraft) {
              setDraft(exitDraft.text);
              setDraftCaret(exitDraft.caret);
            }
            void changeComposerMode("default");
          }}>
          {composerMode === "plan" ? <LuListChecks size={13} /> : composerMode === "goal" ? <LuTarget size={13} /> : <LuSparkles size={13} />}
          {composerMode === "plan" ? translate("main.planReadOnly") : composerMode === "goal" ? translate("main.goal") : translate("chat.learnMode")}<LuX size={12} />
        </button>}
        {selectedCommand && <div className="mc-composer__skillrow">
          <span className="mc-skillchip">
            {slashIcons[selectedCommand.source]
              ? <img className="mc-skillchip__icon" src={slashIcons[selectedCommand.source]} alt="" />
              : <LuPuzzle className="mc-skillchip__icon" size={13} />}
            {selectedCommand.pluginName ?? selectedCommand.name}
            <button type="button" aria-label={translate("main.removeCommand")} onClick={() => setSelectedCommand(null)}><LuX size={12} /></button>
          </span>
        </div>}
        {selectedSkills.length > 0 && <div className="mc-composer__skillrow">
          {selectedSkills.map((skill) => <span className="mc-skillchip" key={skill.id}>
            {slashIcons[`skill:${skill.id}`]
              ? <img className="mc-skillchip__icon" src={slashIcons[`skill:${skill.id}`]} alt="" />
              : <LuSparkles className="mc-skillchip__icon" size={14} />}
            <span className="mc-skillchip__name">{skill.name}</span>
            <button type="button" aria-label={translate("main.removeSkill", { name: skill.name })} onClick={() => setSelectedSkills((items) => items.filter((item) => item.id !== skill.id))}><LuX size={12} /></button>
          </span>)}
        </div>}
        {slashQuery !== null && <SlashCommandMenu
          commands={slashSuggestions}
          skills={slashSkillSuggestions}
          icons={slashIcons}
          activeIndex={slashActiveIndex}
          onActiveIndexChange={setSlashActiveIndex}
          onSelectCommand={selectSlashCommand}
          onSelectSkill={(skill) => void selectSlashSkill(skill)}
          ariaLabel={translate("main.subagentCommands")}
          idPrefix={idPrefix}
        />}
        <textarea
          ref={textareaRef}
          className="mc-composer__input"
          value={draft}
          aria-expanded={slashQuery !== null && slashChoiceCount > 0}
          aria-activedescendant={slashActiveIndex < slashSuggestions.length
            ? `slash-command-${idPrefix}-${slashActiveIndex}`
            : slashActiveIndex < slashChoiceCount
              ? `slash-skill-${idPrefix}-${slashActiveIndex - slashSuggestions.length}`
              : undefined}
          placeholder={visibleComposerMode(composerMode, draft) === "learn"
            ? translate("chat.learnComposerPlaceholder")
            : variant === "sidechat"
              ? translate("chat.composerPlaceholder")
              : translate("main.continueSubagent")}
          rows={2}
          onChange={(event) => {
            setDraft(event.target.value);
            setDraftCaret(event.target.selectionStart);
            setHistoryState(INITIAL_INPUT_HISTORY_STATE);
            setSlashActiveIndex(0);
            onClearError();
          }}
          onClick={(event) => setDraftCaret(event.currentTarget.selectionStart)}
          onKeyUp={(event) => setDraftCaret(event.currentTarget.selectionStart)}
          onSelect={(event) => setDraftCaret(event.currentTarget.selectionStart)}
          onKeyDown={(event) => {
            if (slashChoiceCount > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault();
              setSlashActiveIndex((index) => event.key === "ArrowDown"
                ? moveSlashCommandIndex(index, "next", slashChoiceCount)
                : moveSlashCommandIndex(index, "previous", slashChoiceCount));
              return;
            }
            if (slashChoiceCount > 0 && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey))) {
              event.preventDefault();
              if (slashActiveIndex < slashSuggestions.length) {
                const command = slashSuggestions[slashActiveIndex];
                if (command) selectSlashCommand(command);
              } else {
                const skill = slashSkillSuggestions[slashActiveIndex - slashSuggestions.length];
                if (skill) void selectSlashSkill(skill);
              }
              return;
            }
            if ((event.key === "ArrowUp" || event.key === "ArrowDown")
              && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
              const step = stepInputHistory({
                direction: event.key === "ArrowUp" ? "up" : "down",
                history: inputHistory,
                state: historyState,
                draft,
                selectionStart: event.currentTarget.selectionStart,
                selectionEnd: event.currentTarget.selectionEnd,
              });
              if (step.handled) {
                event.preventDefault();
                setDraft(step.nextText);
                setDraftCaret(step.nextCaret);
                setHistoryState(step.nextState);
                requestAnimationFrame(() =>
                  textareaRef.current?.setSelectionRange(step.nextCaret, step.nextCaret));
                return;
              }
            }
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submitMessage();
            }
          }}
        />
        <div className="mc-composer__bar">
          <div className="mc-composer__left">
            <div className="mc-composer__accesswrap" ref={permissionMenuRef}>
              <button className="mc-composer__access" type="button" data-mode={effectivePermission}
                aria-haspopup="menu" aria-expanded={permissionMenuOpen}
                aria-label={`${translate("main.currentPermission", { permission: permissionLabel })} · ${permissionSource}`}
                title={`${translate("main.currentPermission", { permission: permissionLabel })} · ${permissionSource}`}
                onClick={() => setPermissionMenuOpen((open) => !open)}>
                <LuShieldAlert size={14} />
                <span className="mc-composer__pilllabel">{permissionLabel}</span>
                <LuChevronDown size={12} />
              </button>
              {permissionMenuOpen && createPortal(<div ref={permissionPopupRef}
                className="mc-permmenu" role="menu" aria-label={translate("main.subagentPermissionAria")}
                style={{ position: "fixed", left: permissionPopupPosition.left,
                  bottom: permissionPopupPosition.bottom, zIndex: 1100,
                  maxWidth: "calc(100vw - 16px)", maxHeight: "calc(100vh - 24px)", overflowY: "auto" }}>
                <button className="mc-permmenu__item" type="button" role="menuitemradio"
                  aria-checked={!childSettings.permissionMode}
                  data-active={!childSettings.permissionMode}
                  onClick={() => {
                    setPermissionMenuOpen(false);
                    onChangePermission(undefined);
                  }}>
                  <span className="mc-permmenu__label">{translate("main.defaultPermission")}</span>
                  <span className="mc-permmenu__desc">{translate("main.inheritParentPermission")}</span>
                  {!childSettings.permissionMode && <LuCheck className="mc-permmenu__check" size={14} />}
                </button>
                {([
                  ["read-only", translate("main.readOnly"), translate("main.permReadOnlyDesc")],
                  ["ask", translate("main.askEveryTime"), translate("main.permAskDesc")],
                  ["auto", translate("main.workspaceAuto"), translate("main.permAutoDesc")],
                  ["full", translate("main.fullAccess"), translate("main.permFullDesc")],
                ] as const).map(([value, label, description]) =>
                  <button key={value} className="mc-permmenu__item" type="button" role="menuitemradio"
                    aria-checked={childSettings.permissionMode === value}
                    data-active={childSettings.permissionMode === value}
                    data-mode={value}
                    onClick={() => {
                      setPermissionMenuOpen(false);
                      onChangePermission(value);
                    }}>
                    <span className="mc-permmenu__label">{label}</span>
                    <span className="mc-permmenu__desc">{description}</span>
                    {childSettings.permissionMode === value && <LuCheck className="mc-permmenu__check" size={14} />}
                  </button>)}
              </div>, document.body)}
            </div>
            <span className="subagent-composer__inherit">{permissionSource}</span>
          </div>
          <div className="mc-composer__right">
            {!childSettings.model && !childSettings.reasoningEffort && (
              <span className="subagent-composer__inherit">{translate("main.inheritModelReasoning")}</span>
            )}
            {childSettings.model && <button type="button" className="subagent-composer__reset"
              title={translate("main.inheritParentModel")}
              onClick={() => onUpdateSettings({ model: undefined, reasoningEffort: undefined })}>{translate("main.inheritModel")}</button>}
            {childSettings.reasoningEffort && <button type="button" className="subagent-composer__reset"
              title={translate("main.inheritParentReasoning")}
              onClick={() => onUpdateSettings({ reasoningEffort: undefined })}>{translate("main.inheritReasoning")}</button>}
            <ModelSelector
              models={models}
              selectedId={effectiveModel}
              reasoningEffort={effectiveReasoning}
              onSelect={(nextModel) => onUpdateSettings({ model: nextModel, reasoningEffort: undefined })}
              onReasoningEffortChange={(effort) => onUpdateSettings({ reasoningEffort: effort })}
              onManage={onOpenModelsSettings}
            />
            {running && <button
              type="button"
              className="mc-sendbtn"
              title={translate(stopping ? "main.stoppingSubagent" : "main.stopSubagent")}
              aria-label={translate(stopping ? "main.stoppingSubagent" : "main.stopSubagent")}
              aria-busy={stopping}
              disabled={stopping}
              onClick={onStop}
            >{stopping ? <LuLoaderCircle size={15} className="mc-composer__polishspin" /> : <LuSquare size={13} />}</button>}
            <button
              type="button"
              className="mc-sendbtn"
              title={translate(running ? "main.steerSubagent" : "main.sendSubagent")}
              aria-label={translate(running ? "main.steerSubagent" : "main.sendSubagent")}
              disabled={!canSubmit}
              onClick={() => void submitMessage()}
            ><LuArrowUp size={17} /></button>
          </div>
        </div>
      </ComposerFrame>
    </div>
  </section>;
});
