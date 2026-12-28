import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { LuCheck, LuChevronDown, LuChevronRight, LuInfo } from "react-icons/lu";
import { translate, translateReasoningEffort } from "../I18n/i18n.js";
import { formatProviderDisplayName, ProviderIcon } from "./providerIcon.js";
import "./modelSelector.css";

export interface SelectableModel {
  readonly id: string;
  readonly provider: string;
  readonly displayName: string;
  readonly reasoningEfforts?: readonly { readonly value: string; readonly label?: string }[];
  readonly recommendedReasoningEffort?: string;
}

function ProviderMark({ provider, list = false }: { readonly provider: string; readonly list?: boolean }) {
  const className = list ? "mc-model-popover__provider-mark" : "mc-model-trigger__provider";
  return <ProviderIcon provider={provider} size={list ? 17 : 16} className={className} />;
}

export function ModelSelector({
  models,
  selectedId,
  reasoningEffort,
  reasoningEffortsByModel = {},
  onSelect,
  onReasoningEffortChange,
  onManage,
  showManage = true,
}: {
  readonly models: readonly SelectableModel[];
  readonly selectedId: string;
  readonly reasoningEffort: string;
  readonly reasoningEffortsByModel?: Readonly<Record<string, string>>;
  readonly onSelect: (modelId: string) => void;
  readonly onReasoningEffortChange: (effort: string, modelId?: string) => void;
  readonly onManage: () => void;
  readonly showManage?: boolean;
}) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const effortPanelRef = useRef<HTMLDivElement>(null);
  const effortAnchorRef = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [activeEffortModelId, setActiveEffortModelId] = useState<string | null>(null);
  const [style, setStyle] = useState<CSSProperties>({});
  const [effortStyle, setEffortStyle] = useState<CSSProperties>({});
  const selected = models.find((item) => item.id === selectedId);
  const activeEffortModel = models.find((item) => item.id === activeEffortModelId);
  const levels = activeEffortModel?.reasoningEfforts ?? [];
  const groupedModels = useMemo(() => {
    const groups = new Map<string, SelectableModel[]>();
    for (const item of models) groups.set(item.provider, [...(groups.get(item.provider) ?? []), item]);
    return [...groups.entries()];
  }, [models]);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) return;
    const rect = anchorRef.current.getBoundingClientRect();
    const width = Math.min(376, window.innerWidth - 20);
    const left = Math.max(10, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 10));
    setStyle({ position: "fixed", left: Math.round(left), bottom: Math.round(window.innerHeight - rect.top + 10) });
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !activeEffortModelId || !panelRef.current || !effortAnchorRef.current) return;
    const panelRect = panelRef.current.getBoundingClientRect();
    const anchorRect = effortAnchorRef.current.getBoundingClientRect();
    const width = Math.min(204, window.innerWidth - 20);
    const roomRight = window.innerWidth - panelRect.right - 10;
    const roomLeft = panelRect.left - 10;
    const placeRight = roomRight >= width || roomRight >= roomLeft;
    const left = placeRight
      ? Math.min(window.innerWidth - width - 10, panelRect.right + 8)
      : Math.max(10, panelRect.left - width - 8);
    const estimatedHeight = Math.min(320, levels.length * 34 + 44);
    const top = Math.max(10, Math.min(anchorRect.top - 6, window.innerHeight - estimatedHeight - 10));
    setEffortStyle({ position: "fixed", left: Math.round(left), top: Math.round(top), width: Math.round(width), maxHeight: Math.min(320, window.innerHeight - 24) });
  }, [open, activeEffortModelId, models]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)
        || effortPanelRef.current?.contains(target)
        || anchorRef.current?.contains(target)) return;
      setOpen(false);
      setActiveEffortModelId(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        setActiveEffortModelId(null);
        anchorRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const effortValueFor = (item: SelectableModel) => {
    const configured = item.id === selectedId ? reasoningEffort : reasoningEffortsByModel[item.id] ?? item.recommendedReasoningEffort;
    const match = item.reasoningEfforts?.find((level) => level.value === configured)
      ?? item.reasoningEfforts?.find((level) => level.value === item.recommendedReasoningEffort)
      ?? item.reasoningEfforts?.[0];
    return match ? translateReasoningEffort(match.value, match.label ?? match.value) : "";
  };

  return <>
    <button
      ref={anchorRef}
      className="mc-model-trigger"
      type="button"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={`${translate("model.select")}${selected ? `: ${selected.provider} ${selected.displayName}` : ""}`}
      onClick={() => {
        setActiveEffortModelId(null);
        effortAnchorRef.current = null;
        setOpen((value) => !value);
      }}
    >
      <ProviderMark provider={selected?.provider ?? ""} />
      <span className="mc-model-trigger__name">{selected?.displayName ?? translate("model.select")}</span>
      <span className="mc-model-trigger__effort">{effortValueFor(selected ?? { id: "", provider: "", displayName: "" }) || translate("model.reasoning")}</span>
      <LuChevronDown className="mc-model-trigger__chevron" size={13} />
    </button>
    {open ? createPortal(<>
      <div className="mc-model-popover" ref={panelRef} style={style} role="dialog" aria-label={translate("model.settings")}>
        <div className="mc-model-popover__heading">
          <span>{"Model"}</span>
        </div>
        <div className="mc-model-popover__list" role="listbox" aria-label={translate("model.chooseByProvider")}>
          {groupedModels.map(([provider, entries]) => <section className="mc-model-popover__group" key={provider}>
            <div className="mc-model-popover__groupname">{formatProviderDisplayName(provider)}</div>
            {entries.map((item) => {
              const itemLevels = item.reasoningEfforts ?? [];
              const itemEffort = effortValueFor(item);
              return <div
                className="mc-model-popover__row"
                data-selected={item.id === selectedId}
                key={item.id}
                onMouseEnter={(event) => {
                  effortAnchorRef.current = event.currentTarget;
                  setActiveEffortModelId(itemLevels.length > 0 ? item.id : null);
                }}
              >
                <button
                  className="mc-model-popover__item"
                  type="button"
                  role="option"
                  aria-selected={item.id === selectedId}
                  onClick={() => { onSelect(item.id); setOpen(false); setActiveEffortModelId(null); }}
                >
                  <ProviderMark provider={item.provider} list />
                  <span className="mc-model-popover__itemname">{item.displayName}</span>
                  {itemEffort && <span className="mc-model-popover__itemeffort">{itemEffort}</span>}
                  {item.id === selectedId && <LuCheck className="mc-model-popover__check" size={15} />}
                </button>

              </div>;
            })}
          </section>)}
          {models.length === 0 && <p className="mc-model-popover__empty">{translate("model.none")}</p>}
        </div>
      </div>
      {activeEffortModel && <div
        className="mc-model-effort-popover"
        ref={effortPanelRef}
        style={effortStyle}
        role="dialog"
        aria-label={`${translate("model.intensity")}: ${activeEffortModel.displayName}`}
      >
        <div className="mc-model-effort-popover__heading">
          <span>{translate("model.intensity")}</span>
          <LuInfo size={14} aria-hidden="true" />
        </div>
        <div className="mc-model-effort-popover__list" role="listbox" aria-label={translate("model.intensity")}>
          {levels.map((level) => {
            const currentValue = activeEffortModel.id === selectedId
              ? reasoningEffort
              : reasoningEffortsByModel[activeEffortModel.id] ?? activeEffortModel.recommendedReasoningEffort;
            const active = level.value === currentValue
              || (!currentValue && (level.value === activeEffortModel.recommendedReasoningEffort || level.value === levels[0]?.value));
            return <button
              key={level.value}
              type="button"
              role="option"
              aria-selected={active}
              onClick={() => {
                if (activeEffortModel.id !== selectedId) onSelect(activeEffortModel.id);
                onReasoningEffortChange(level.value, activeEffortModel.id);
                setOpen(false);
                setActiveEffortModelId(null);
                effortAnchorRef.current = null;
              }}
            >
              <span>{translateReasoningEffort(level.value, level.label ?? level.value)}</span>
              {active && <LuCheck size={14} aria-hidden="true" />}
            </button>;
          })}
        </div>
      </div>}
    </>, document.body) : null}
  </>;
}
