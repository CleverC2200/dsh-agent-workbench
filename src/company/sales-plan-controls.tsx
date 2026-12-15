import React, { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';

type Option = readonly [value: string, label: string];

export function SalesPlanSelect({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  options: readonly Option[];
  onChange?: (value: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const anchorPosition = useRef<DOMRect | null>(null);
  const [position, setPosition] = useState<CSSProperties | null>(null);
  const selected = options.find(([key]) => key === value);
  const expanded = !disabled && position !== null;

  function close(refocus = false) {
    setPosition(null);
    if (refocus) trigger.current?.focus({ preventScroll: true });
  }

  function open() {
    const button = trigger.current;
    const toolbar = button?.closest('.agent-workbench-document-custom-toolbar');
    const panel = button?.closest('.sales-plan-dashboard, .agent-workbench-document');
    const bounds = panel?.getBoundingClientRect();
    const horizontalBounds = toolbar?.getBoundingClientRect() ?? bounds;
    if (!button || !bounds || !horizontalBounds || disabled || !options.length) return;
    const anchor = button.getBoundingClientRect();
    const leftEdge = Math.max(0, horizontalBounds.left) + 6;
    const rightEdge = Math.min(window.innerWidth, horizontalBounds.right) - 6;
    const width = Math.min(Math.max(anchor.width, 188), rightEdge - leftEdge);
    const below = Math.min(window.innerHeight, bounds.bottom) - anchor.bottom - 7;
    const above = anchor.top - Math.max(0, bounds.top) - 7;
    const opensUp = below < Math.min(280, 12 + options.length * 34) && above > below;
    const space = opensUp ? above : below;
    if (width <= 0 || space <= 0) return;
    anchorPosition.current = anchor;
    setPosition({
      width,
      left: Math.max(leftEdge, Math.min(anchor.left, rightEdge - width)),
      maxHeight: Math.min(280, space),
      ...(opensUp ? { bottom: window.innerHeight - anchor.top + 7 } : { top: anchor.bottom + 7 }),
    });
  }

  useEffect(() => {
    if (!expanded) return;
    const first =
      menu.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]') ??
      menu.current?.querySelector<HTMLButtonElement>('[role="option"]');
    first?.focus({ preventScroll: true });
    if (first && menu.current) {
      menu.current.scrollTop = Math.max(
        0,
        first.offsetTop + first.offsetHeight + 5 - menu.current.clientHeight,
      );
    }
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !trigger.current?.contains(event.target) &&
        !menu.current?.contains(event.target)
      )
        setPosition(null);
    };
    const dismiss = () => setPosition(null);
    const onScroll = () => {
      const anchor = anchorPosition.current;
      const current = trigger.current?.getBoundingClientRect();
      if (
        !anchor ||
        !current ||
        Math.abs(anchor.top - current.top) > 1 ||
        Math.abs(anchor.left - current.left) > 1
      )
        dismiss();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [expanded]);

  return (
    <div className="sales-plan-filter">
      <span id={id + '-label'}>{label}</span>
      <button
        ref={trigger}
        className="sales-plan-field sales-plan-select-trigger"
        type="button"
        aria-labelledby={`${id}-label ${id}-value`}
        aria-haspopup="listbox"
        aria-expanded={expanded}
        aria-controls={expanded ? id + '-list' : undefined}
        disabled={disabled}
        onClick={() => (expanded ? close(true) : open())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            open();
          }
        }}
      >
        <span id={id + '-value'} className="sales-plan-select-value">
          {selected?.[1] ?? ''}
        </span>
        <span className="sales-plan-chevron" aria-hidden="true" />
      </button>
      {expanded &&
        createPortal(
          <div
            ref={menu}
            id={id + '-list'}
            className="sales-plan-select-menu"
            role="listbox"
            aria-label={label}
            style={position}
            onBlur={(event) => {
              if (
                event.relatedTarget instanceof Node &&
                !event.currentTarget.contains(event.relatedTarget) &&
                event.relatedTarget !== trigger.current
              )
                close();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' || event.key === 'Tab') {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                }
                close(true);
                return;
              }
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const choices = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]'),
              );
              const current = choices.indexOf(document.activeElement as HTMLButtonElement);
              const target =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? choices.length - 1
                    : Math.max(
                        0,
                        Math.min(
                          choices.length - 1,
                          current + (event.key === 'ArrowDown' ? 1 : -1),
                        ),
                      );
              choices[target]?.focus();
            }}
          >
            {options.map(([key, text]) => (
              <button
                type="button"
                role="option"
                tabIndex={-1}
                key={key}
                aria-selected={key === value}
                onClick={() => {
                  onChange?.(key);
                  close(true);
                }}
              >
                <span>{text}</span>
                {key === value && <span className="sales-plan-option-check" aria-hidden="true" />}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}

export function SalesPlanSearch({
  label,
  value,
  onChange,
  onClear,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onClear: () => void;
  placeholder: string;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const clear = () => {
    onClear();
    input.current?.focus({ preventScroll: true });
  };
  return (
    <div className="sales-plan-filter">
      <label htmlFor={id}>{label}</label>
      <div className="sales-plan-field sales-plan-search" role="search" aria-label={label}>
        <span className="sales-plan-search-icon" aria-hidden="true" />
        <input
          ref={input}
          id={id}
          type="search"
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && value) {
              event.preventDefault();
              event.stopPropagation();
              clear();
            }
          }}
        />
        {value && (
          <button
            className="sales-plan-search-clear"
            type="button"
            aria-label="清空搜索"
            onClick={clear}
          >
            <span aria-hidden="true">×</span>
          </button>
        )}
      </div>
    </div>
  );
}
