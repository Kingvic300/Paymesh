import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from "react";

import { Icon } from "./icons";

export type PickerOption<T extends string> = { value: T; label: string; hint?: string; mark?: ReactNode };

const GAP = 8;
const EDGE = 10;

/** A dropdown in the app's own style. Its list sits in the top layer, so no panel or dialog can clip it. */
export function Picker<T extends string>({ label, options, value, onChange, disabled, className = "", minWidth = 0 }: {
  label: string;
  options: PickerOption<T>[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
  minWidth?: number;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.value === value) ?? options[0];

  function place() {
    const menu = list.current!;
    const from = button.current!.getBoundingClientRect();
    menu.style.minWidth = `${Math.min(Math.max(from.width, minWidth), innerWidth - EDGE * 2)}px`;
    const below = innerHeight - from.bottom - GAP - EDGE;
    const above = from.top - GAP - EDGE;
    const up = below < menu.scrollHeight && above > below;
    menu.style.maxHeight = `${Math.max(120, up ? above : below)}px`;
    menu.style.left = `${Math.max(EDGE, Math.min(from.left, innerWidth - menu.offsetWidth - EDGE))}px`;
    menu.style.top = up ? "auto" : `${from.bottom + GAP}px`;
    menu.style.bottom = up ? `${innerHeight - from.top + GAP}px` : "auto";
  }

  const close = () => list.current?.hidePopover();

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Tab") return close();
    if (event.key === "Escape") {
      // Only the list closes, not a dialog around it.
      event.stopPropagation();
      event.preventDefault();
      close();
      button.current?.focus();
      return;
    }
    const items = [...list.current!.querySelectorAll<HTMLButtonElement>("[role=option]")];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: Math.min(at + 1, items.length - 1), ArrowUp: Math.max(at - 1, 0), Home: 0, End: items.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    items[to]?.focus();
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`picker ${className}`}
        popoverTarget={id}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${current?.label ?? ""}`}
        disabled={disabled}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          list.current?.showPopover();
        }}
      >
        {current?.mark}
        <span>{current?.label}</span>
        <Icon name="next" size={15} />
      </button>
      <div
        ref={list}
        id={id}
        popover="auto"
        role="listbox"
        aria-label={label}
        className="picker-list"
        onKeyDown={onKeyDown}
        onToggle={(event) => {
          const shown = event.newState === "open";
          setOpen(shown);
          if (!shown) return;
          place();
          list.current?.querySelector<HTMLButtonElement>("[aria-selected=true]")?.focus();
        }}
      >
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="option"
            aria-selected={option.value === current?.value}
            tabIndex={-1}
            onClick={() => {
              close();
              button.current?.focus();
              if (option.value !== value) onChange(option.value);
            }}
          >
            {option.mark}
            <span>
              <strong>{option.label}</strong>
              {option.hint ? <small>{option.hint}</small> : null}
            </span>
            <Icon name="check" size={16} />
          </button>
        ))}
      </div>
    </>
  );
}

/** Rising bars, filled up to `level` of 3. */
export function Bars({ level }: { level: number }) {
  return (
    <svg className="bars" viewBox="0 0 16 16" width={16} height={16} aria-hidden>
      {[0, 1, 2].map((bar) => (
        <rect key={bar} x={1 + bar * 5} y={10 - bar * 4} width={3.5} height={5 + bar * 4} rx={1.4} opacity={bar < level ? 1 : 0.25} />
      ))}
    </svg>
  );
}
