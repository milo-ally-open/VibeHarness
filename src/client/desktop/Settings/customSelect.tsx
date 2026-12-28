import type { ReactNode } from "react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { translate } from "../I18n/i18n.js";
import { LuCheck, LuChevronDown } from "react-icons/lu";
import "./customSelect.css";

export type CustomSelectOption = {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly icon?: ReactNode;
};

type CustomSelectProps = {
  readonly value: string;
  readonly options: readonly CustomSelectOption[];
  readonly onChange: (value: string) => void;
  readonly disabled?: boolean;
  readonly placeholder?: string;
  readonly ariaLabel?: string;
  readonly className?: string;
  readonly valueClassName?: string;
  readonly dataMode?: string;
};

export function CustomSelect({
  value,
  options,
  onChange,
  disabled = false,
  placeholder = translate("settings.select"),
  ariaLabel,
  className,
  valueClassName,
  dataMode,
}: CustomSelectProps) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<CSSProperties>({});
  const [activeIndex, setActiveIndex] = useState(-1);

  const selectedOption = options.find((option) => option.value === value);
  const displayLabel = selectedOption?.label ?? placeholder;

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) return;
    const rect = anchorRef.current.getBoundingClientRect();
    const minWidth = Math.max(Math.round(rect.width), 168);
    const maxWidth = Math.min(320, window.innerWidth - 20);
    const width = Math.min(minWidth, maxWidth);
    const left = Math.max(10, Math.min(rect.left, window.innerWidth - width - 10));
    const estimatedHeight = Math.min(280, options.length * 36 + 16);
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUpward = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;

    setStyle({
      position: "fixed",
      left: Math.round(left),
      width: Math.round(width),
      ...(openUpward
        ? {
            bottom: Math.round(window.innerHeight - rect.top + 6),
            maxHeight: Math.max(140, Math.min(280, Math.round(spaceAbove))),
          }
        : {
            top: Math.round(rect.bottom + 6),
            maxHeight: Math.max(140, Math.min(280, Math.round(spaceBelow))),
          }),
    });
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const selectedIdx = options.findIndex((option) => option.value === value && !option.disabled);
    setActiveIndex(selectedIdx >= 0 ? selectedIdx : options.findIndex((option) => !option.disabled));

    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        anchorRef.current?.focus();
      }
    };
    const onScroll = (event: Event) => {
      if (panelRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    const onResize = () => setOpen(false);

    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, options, value]);

  const moveActive = (delta: number) => {
    if (options.length === 0) return;
    let next = activeIndex;
    for (let step = 0; step < options.length; step += 1) {
      next = (next + delta + options.length) % options.length;
      if (!options[next]?.disabled) {
        setActiveIndex(next);
        return;
      }
    }
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        moveActive(event.key === "ArrowDown" ? 1 : -1);
      }
      return;
    }
    if (event.key === "Enter" && open && activeIndex >= 0) {
      const target = options[activeIndex];
      if (target && !target.disabled) {
        event.preventDefault();
        onChange(target.value);
        setOpen(false);
      }
    }
  };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={className ? `mc-select__trigger ${className}` : "mc-select__trigger"}
        data-mode={dataMode}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        {selectedOption?.icon}
        <span className={valueClassName ? `mc-select__value ${valueClassName}` : "mc-select__value"}>{displayLabel}</span>
        <LuChevronDown className="mc-select__chevron" size={14} aria-hidden="true" />
      </button>
      {open
        ? createPortal(
            <div
              ref={panelRef}
              className="mc-select__popover"
              style={style}
              role="listbox"
              aria-label={ariaLabel}
            >
              <div className="mc-select__list">
                {options.map((option, index) => {
                  const selected = option.value === value;
                  const active = index === activeIndex;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      disabled={option.disabled}
                      data-selected={selected}
                      data-active={active}
                      className="mc-select__option"
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => {
                        if (option.disabled) return;
                        onChange(option.value);
                        setOpen(false);
                        anchorRef.current?.focus();
                      }}
                    >
                      {option.icon}
                      <span className="mc-select__option-label">{option.label}</span>
                      {selected && <LuCheck className="mc-select__check" size={14} aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
