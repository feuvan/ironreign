import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { playCue } from "../../audio/pentatonicSynth";

export interface InkSelectOption<T extends string = string> {
  value: T;
  label: string;
}

export interface InkSelectProps<T extends string = string> {
  value: T;
  options: ReadonlyArray<InkSelectOption<T>>;
  onChange: (value: T) => void;
  variant?: "obsidian" | "paper";
  direction?: "auto" | "up" | "down";
  align?: "left" | "right";
  compact?: boolean;
  ariaLabel?: string;
  title?: string;
  id?: string;
  testId?: string;
  style?: React.CSSProperties;
  disabled?: boolean;
}

/**
 * Game-native Song-dynasty custom dropdown replacing OS-native `<select>` popups.
 * Renders an obsidian-lacquer or Xuan-paper ink-scroll listbox with keyboard navigation,
 * viewport-aware up/down placement, and zero browser/OS native chrome.
 */
export function InkSelect<T extends string = string>({
  value,
  options,
  onChange,
  variant = "paper",
  direction = "auto",
  align = "left",
  compact = false,
  ariaLabel,
  title,
  id,
  testId,
  style,
  disabled = false,
}: InkSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [openUp, setOpenUp] = useState(direction === "up");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listboxId = useId();

  const selectedOption = useMemo(
    () => options.find((o) => o.value === value) ?? options[0],
    [options, value]
  );

  // Close on click/tap outside or Escape
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const handleToggle = () => {
    if (disabled) return;
    playCue("bamboo_tick");
    if (!open) {
      if (direction === "auto" && rootRef.current && typeof window !== "undefined") {
        const rect = rootRef.current.getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        const estimatedHeight = Math.min(240, options.length * 34 + 12);
        setOpenUp(spaceBelow < estimatedHeight && rect.top > spaceBelow);
      } else {
        setOpenUp(direction === "up");
      }
      setOpen(true);
    } else {
      setOpen(false);
    }
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const idx = options.findIndex((o) => o.value === value);
      if (options.length === 0) return;
      const nextIdx =
        e.key === "ArrowDown"
          ? (idx + 1) % options.length
          : (idx - 1 + options.length) % options.length;
      const nextOpt = options[nextIdx];
      if (nextOpt) {
        playCue("bamboo_tick");
        onChange(nextOpt.value);
      }
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handleToggle();
    }
  };

  return (
    <div
      ref={rootRef}
      className={`ir-ink-select ${variant} ${compact ? "compact" : ""} ${open ? "open" : ""}`}
      style={style}
    >
      <button
        id={id}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        title={title}
        disabled={disabled}
        className="ir-ink-select-trigger"
        onClick={handleToggle}
        onKeyDown={handleTriggerKeyDown}
        data-testid={testId}
        data-value={value}
      >
        <span className="ir-ink-select-label">{selectedOption?.label ?? ""}</span>
        <span className="ir-ink-select-caret" aria-hidden="true">
          ▾
        </span>
      </button>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className={`ir-ink-select-menu ${openUp ? "up" : "down"} ${align === "right" ? "align-right" : ""}`}
          data-testid={testId ? `${testId}-menu` : undefined}
        >
          {options.map((opt) => {
            const isSelected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`ir-ink-select-option ${isSelected ? "selected" : ""}`}
                onClick={() => {
                  playCue("bamboo_tick");
                  onChange(opt.value);
                  setOpen(false);
                }}
                data-testid={testId ? `${testId}-option-${opt.value}` : undefined}
                data-option-value={opt.value}
              >
                <span className="ir-ink-select-mark" aria-hidden="true">
                  {isSelected ? "◆" : ""}
                </span>
                <span className="ir-ink-select-opt-text">{opt.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
