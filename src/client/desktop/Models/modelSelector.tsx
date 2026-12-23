import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { LuCheck, LuChevronDown, LuChevronRight, LuSettings2 } from "react-icons/lu";
import { SiGooglegemini } from "react-icons/si";
import { translate } from "../I18n/i18n.js";
import openAiLogo from "./assets/model-provider-openai.webp";
import deepSeekLogo from "./assets/model-provider-deepseek.webp";
import claudeLogo from "./assets/model-provider-claude.svg";
import anthropicLogo from "./assets/model-provider-anthropic.webp";
import "./modelSelector.css";

export interface SelectableModel {
  readonly id: string;
  readonly provider: string;
  readonly displayName: string;
  readonly reasoningEfforts?: readonly { readonly value: string; readonly label?: string }[];
  readonly recommendedReasoningEffort?: string;
}

function ProviderMark({ provider, list = false }: { readonly provider: string; readonly list?: boolean }) {
  const normalized = provider.trim().toLowerCase().replaceAll("_", "-");
  const className = list ? "mc-model-popover__provider-mark" : "mc-model-trigger__provider";
  if (normalized === "google" || normalized.startsWith("google/") || normalized.includes("gemini")) {
    return <SiGooglegemini className={className} size={list ? 17 : 16} aria-hidden="true" />;
  }
  const brandLogo = normalized === "openai" || normalized === "openai-chatgpt-plan"
    || normalized === "chatgpt" || normalized.startsWith("openai/")
    ? openAiLogo
    : normalized === "deepseek" || normalized.startsWith("deepseek/")
      ? deepSeekLogo
      : normalized === "claude" || normalized.startsWith("claude/")
        ? claudeLogo
        : normalized === "anthropic" || normalized.startsWith("anthropic/")
          ? (list ? claudeLogo : anthropicLogo)
          : undefined;
  return brandLogo
    ? <img className={className} src={brandLogo} alt="" aria-hidden="true" />
    : <span className={className} aria-hidden="true">{provider.slice(0, 1).toUpperCase() || "◈"}</span>;
}

export function ModelSelector({
  models,
  selectedId,
  reasoningEffort,
  onSelect,
  onReasoningEffortChange,
  onManage,
  showManage = true,
}: {
  readonly models: readonly SelectableModel[];
  readonly selectedId: string;
  readonly reasoningEffort: string;
  readonly onSelect: (modelId: string) => void;
  readonly onReasoningEffortChange: (effort: string) => void;
  readonly onManage: () => void;
  readonly showManage?: boolean;
}) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [showList, setShowList] = useState(false);
  const [style, setStyle] = useState<CSSProperties>({});
  const selected = models.find((model) => model.id === selectedId);
  const levels = selected?.reasoningEfforts ?? [];
  const matchedIndex = levels.findIndex((level) => level.value === reasoningEffort);
  const automatic = matchedIndex < 0;
  const recommendedIndex = Math.max(0, levels.findIndex((level) => level.value === selected?.recommendedReasoningEffort));
  const index = automatic ? recommendedIndex : matchedIndex;
  const selectedLevel = levels[index];
  const effortLabel = levels.length === 0 ? translate("model.reasoning") : automatic ? (selectedLevel?.label ?? selectedLevel?.value ?? translate("model.recommended")) : (selectedLevel?.label ?? selectedLevel?.value ?? "");
  const groupedModels = useMemo(() => {
    const groups = new Map<string, SelectableModel[]>();
    for (const model of models) groups.set(model.provider, [...(groups.get(model.provider) ?? []), model]);
    return [...groups.entries()];
  }, [models]);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) return;
    const rect = anchorRef.current.getBoundingClientRect();
    const width = Math.min(376, window.innerWidth - 20);
    const left = Math.max(10, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 10));
    setStyle({ position: "fixed", left: Math.round(left), bottom: Math.round(window.innerHeight - rect.top + 10) });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return <>
    <button
      ref={anchorRef}
      className="mc-model-trigger"
      type="button"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={`${translate("model.select")}${selected ? `: ${selected.provider} ${selected.displayName}` : ""}`}
      onClick={() => { if (!open) setShowList(models.length === 0); setOpen((value) => !value); }}
    >
      <ProviderMark provider={selected?.provider ?? ""} />
      <span className="mc-model-trigger__name">{selected?.displayName ?? translate("model.select")}</span>
      <span className="mc-model-trigger__effort">{effortLabel}</span>
      <LuChevronDown className="mc-model-trigger__chevron" size={13} />
    </button>
    {open ? createPortal(
      <div className="mc-model-popover" ref={panelRef} style={style} role="dialog" aria-label={translate("model.settings")}>
        {showList ? <>
          <div className="mc-model-popover__list" role="listbox" aria-label={translate("model.chooseByProvider")}>
            {groupedModels.map(([provider, entries]) => <section className="mc-model-popover__group" key={provider}>
              <div className="mc-model-popover__groupname">{provider}</div>
              {entries.map((item) => <button
                className="mc-model-popover__item"
                type="button"
                role="option"
                aria-selected={item.id === selectedId}
                key={item.id}
                onClick={() => { onSelect(item.id); setShowList(false); }}
              >
                <ProviderMark provider={item.provider} list />
                <span className="mc-model-popover__itemname">{item.displayName}</span>
                {item.id === selectedId && <LuCheck size={15} />}
              </button>)}
            </section>)}
            {models.length === 0 && <p className="mc-model-popover__empty">{translate("model.none")}</p>}
          </div>
          {showManage && <div className="mc-model-popover__manage"><button type="button" onClick={onManage}><LuSettings2 size={14} />{translate("model.manage")}</button></div>}
        </> : levels.length === 0 ? <>
          <button className="mc-model-popover__levelbtn" type="button" aria-label={translate("model.back")} onClick={() => setShowList(true)}>
            <span className="mc-model-popover__level">{translate("model.reasoning")}</span>
            <span className="mc-model-popover__model">{selected?.displayName ?? translate("model.select")}<LuChevronRight size={13} /></span>
          </button>
          <div className="mc-reasoning-empty">
            <span className="mc-reasoning-empty__eyebrow">{translate("model.intensity")}</span>
            <strong>{translate("model.noLevels")}</strong>
            <span>{translate("model.connectForLevels")}</span>
          </div>
        </> : <>
          <button className="mc-model-popover__levelbtn" type="button" aria-label={translate("model.back")} onClick={() => setShowList(true)}>
            <span className="mc-model-popover__level">{selectedLevel?.label ?? selectedLevel?.value}</span>
            <span className="mc-model-popover__model">{selected?.displayName ?? translate("model.select")}<LuChevronRight size={13} /></span>
          </button>
          <div className="mc-reasoning-control">
            <div className="mc-reasoning-control__heading"><span>{translate("model.intensity")}</span><span>{index + 1}<i>/</i>{levels.length}</span></div>
            <div className="mc-reasoning-slider" style={{ "--reasoning-progress": `${index / Math.max(1, levels.length - 1) * 100}%` } as CSSProperties}>
              <div className="mc-reasoning-slider__rail" aria-hidden="true">
                <div className="mc-reasoning-slider__liquid" />
                {levels.map((level, levelIndex) => <span
                  className="mc-reasoning-slider__tick"
                  data-active={levelIndex <= index}
                  key={`${level.value}-${levelIndex}`}
                  style={{ left: `${levelIndex / Math.max(1, levels.length - 1) * 100}%` }}
                />)}
                <span className="mc-reasoning-slider__thumb" />
              </div>
              <input type="range" min={0} max={levels.length - 1} step={1} value={index} aria-label={translate("model.intensity")}
                onChange={(event) => onReasoningEffortChange(levels[Number(event.target.value)]?.value ?? "")} />
            </div>
            <div className="mc-reasoning-control__labels" aria-hidden="true">
              <span>{levels[0]?.label ?? levels[0]?.value}</span>
              <span>{levels.at(-1)?.label ?? levels.at(-1)?.value}</span>
            </div>
          </div>
        </>}
      </div>, document.body,
    ) : null}
  </>;
}
