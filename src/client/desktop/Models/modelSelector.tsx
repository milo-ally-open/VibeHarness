import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { LuCheck, LuChevronDown, LuChevronRight, LuSettings2 } from "react-icons/lu";
import { reasoningLevelsFor, recommendedReasoningEffortFor } from "./reasoningLevels.js";
import openAiLogo from "./assets/model-provider-openai.webp";
import deepSeekLogo from "./assets/model-provider-deepseek.webp";
import "./modelSelector.css";

export interface SelectableModel {
  readonly id: string;
  readonly provider: string;
  readonly displayName: string;
}

function ProviderMark({ provider, list = false }: { readonly provider: string; readonly list?: boolean }) {
  const normalized = provider.trim().toLowerCase().replaceAll("_", "-");
  const brandLogo = normalized === "openai" || normalized === "openai-chatgpt-plan"
    || normalized === "chatgpt" || normalized.startsWith("openai/")
    ? openAiLogo
    : normalized === "deepseek" || normalized.startsWith("deepseek/")
      ? deepSeekLogo
      : undefined;
  return brandLogo
    ? <img className={list ? "mc-model-popover__provider-mark" : "mc-model-trigger__provider"} src={brandLogo} alt="" aria-hidden="true" />
    : <span className={list ? "mc-model-popover__provider-mark" : "mc-model-trigger__provider"} aria-hidden="true">{provider.slice(0, 1).toUpperCase() || "◈"}</span>;
}

export function ModelSelector({
  models,
  selectedId,
  reasoningEffort,
  onSelect,
  onReasoningEffortChange,
  onManage,
}: {
  readonly models: readonly SelectableModel[];
  readonly selectedId: string;
  readonly reasoningEffort: string;
  readonly onSelect: (modelId: string) => void;
  readonly onReasoningEffortChange: (effort: string) => void;
  readonly onManage: () => void;
}) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [showList, setShowList] = useState(false);
  const [style, setStyle] = useState<CSSProperties>({});
  const selected = models.find((model) => model.id === selectedId);
  const levels = useMemo(() => reasoningLevelsFor(selected?.id ?? ""), [selected?.id]);
  const matchedIndex = levels.findIndex((level) => level.value === reasoningEffort);
  const automatic = matchedIndex < 0;
  const recommendedIndex = Math.max(0, levels.findIndex((level) => level.value === recommendedReasoningEffortFor(selected?.id ?? "")));
  const index = automatic ? recommendedIndex : matchedIndex;
  const selectedLevel = levels[index] ?? levels[0]!;
  const effortLabel = automatic ? "自适应" : selectedLevel.label;
  const groupedModels = useMemo(() => {
    const groups = new Map<string, SelectableModel[]>();
    for (const model of models) groups.set(model.provider, [...(groups.get(model.provider) ?? []), model]);
    return [...groups.entries()];
  }, [models]);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) return;
    const rect = anchorRef.current.getBoundingClientRect();
    const width = Math.min(340, window.innerWidth - 20);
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
      aria-label={`选择模型${selected ? `：${selected.provider} ${selected.displayName}` : ""}`}
      onClick={() => { if (!open) setShowList(models.length === 0); setOpen((value) => !value); }}
    >
      <ProviderMark provider={selected?.provider ?? ""} />
      <span className="mc-model-trigger__name">{selected?.displayName ?? "选择模型"}</span>
      <span className="mc-model-trigger__effort">{effortLabel}</span>
      <LuChevronDown className="mc-model-trigger__chevron" size={13} />
    </button>
    {open ? createPortal(
      <div className="mc-model-popover" ref={panelRef} style={style} role="dialog" aria-label="模型与推理设置">
        {showList ? <>
          <div className="mc-model-popover__list" role="listbox" aria-label="按供应商选择模型">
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
            {models.length === 0 && <p className="mc-model-popover__empty">还没有可用模型</p>}
          </div>
          <div className="mc-model-popover__manage"><button type="button" onClick={onManage}><LuSettings2 size={14} />管理模型</button></div>
        </> : <>
          <button className="mc-model-popover__levelbtn" type="button" aria-label="返回模型列表" onClick={() => setShowList(true)}>
            <span className="mc-model-popover__level">{effortLabel}</span>
            <span className="mc-model-popover__model">{selected?.displayName ?? "选择模型"}<LuChevronRight size={13} /></span>
          </button>
          <div className="mc-reasoning-slider" data-max={index === levels.length - 1 && levels.length > 1}>
            <div className="mc-reasoning-slider__track" />
            {(() => {
              const fraction = index / Math.max(1, levels.length - 1);
              const percent = fraction * 100;
              const inset = 14 - fraction * 28;
              return <>
                <div className="mc-reasoning-slider__fill" style={{ width: `calc(${percent}% - ${fraction * 28}px)` }} />
                <div className="mc-reasoning-slider__thumb" style={{ left: `calc(${percent}% + ${inset}px)` }} />
              </>;
            })()}
            {levels.map((level, levelIndex) => <span
              className="mc-reasoning-slider__tick"
              data-active={levelIndex <= index}
              key={`${level.value}-${levelIndex}`}
              style={{ left: `calc(${levelIndex / Math.max(1, levels.length - 1) * 100}% + ${14 - levelIndex / Math.max(1, levels.length - 1) * 28}px)` }}
            />)}
            <input type="range" min={0} max={levels.length - 1} step={1} value={index} aria-label="推理强度"
              onChange={(event) => onReasoningEffortChange(levels[Number(event.target.value)]?.value ?? "")} />
          </div>
        </>}
      </div>, document.body,
    ) : null}
  </>;
}
