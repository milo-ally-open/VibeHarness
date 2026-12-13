import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LuCheck, LuChevronDown, LuSettings2 } from "react-icons/lu";
import "./modelSelector.css";

export interface SelectableModel {
  readonly id: string;
  readonly provider: string;
  readonly displayName: string;
}

export function ModelSelector({
  models,
  selectedId,
  onSelect,
  onManage,
}: {
  readonly models: readonly SelectableModel[];
  readonly selectedId: string;
  readonly onSelect: (modelId: string) => void;
  readonly onManage: () => void;
}) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<React.CSSProperties>({});
  const selected = models.find((model) => model.id === selectedId);
  const groups = useMemo(() => {
    const grouped = new Map<string, SelectableModel[]>();
    for (const model of models) {
      const entries = grouped.get(model.provider) ?? [];
      entries.push(model);
      grouped.set(model.provider, entries);
    }
    return [...grouped.entries()];
  }, [models]);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) return;
    const rect = anchorRef.current.getBoundingClientRect();
    const width = 300;
    setStyle({
      position: "fixed",
      top: Math.round(rect.bottom + 8),
      left: Math.round(Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))),
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <>
      <button
        ref={anchorRef}
        className="mc-model-trigger"
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="选择模型"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="mc-model-trigger__provider">{selected?.provider ?? "模型"}</span>
        {selected ? <span className="mc-model-trigger__name">{selected.displayName}</span> : null}
        <LuChevronDown size={13} />
      </button>
      {open ? createPortal(
        <div className="mc-model-popover" ref={panelRef} style={style} role="dialog" aria-label="选择模型">
          <div className="mc-model-popover__list" role="listbox" aria-label="可用模型">
            {groups.map(([provider, entries]) => (
              <section className="mc-model-popover__group" key={provider}>
                <div className="mc-model-popover__groupname">{provider}</div>
                {entries.map((model) => (
                  <button
                    className="mc-model-popover__item"
                    type="button"
                    role="option"
                    aria-selected={model.id === selectedId}
                    key={model.id}
                    onClick={() => {
                      onSelect(model.id);
                      setOpen(false);
                    }}
                  >
                    <span className="mc-model-popover__itemname">{model.displayName}</span>
                    {model.id === selectedId ? <LuCheck size={14} /> : null}
                  </button>
                ))}
              </section>
            ))}
            {models.length === 0 ? <p className="mc-model-popover__empty">还没有可用模型</p> : null}
          </div>
          <div className="mc-model-popover__manage">
            <button type="button" onClick={() => { setOpen(false); onManage(); }}>
              <LuSettings2 size={13} /> 管理模型
            </button>
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  );
}
