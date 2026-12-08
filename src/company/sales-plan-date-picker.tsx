import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';

const dayInMilliseconds = 86_400_000;
const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
const dateKey = (value: number) => new Date(value).toISOString().slice(0, 10);

export function SalesPlanDatePicker({
  label,
  value,
  onChange,
  invalid = false,
  toolbar = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
  toolbar?: boolean;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const anchor = useRef<DOMRect | null>(null);
  const focusDate = useRef(false);
  const [position, setPosition] = useState<CSSProperties | null>(null);
  const [month, setMonth] = useState('');
  const [focused, setFocused] = useState('');
  const open = position !== null;
  const today = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const first = month ? new Date(month + '-01T00:00:00Z') : null;
  const start = first ? first.getTime() - ((first.getUTCDay() + 6) % 7) * dayInMilliseconds : 0;
  const actionLabel = `选择${label}`;
  const dateLabel = value ? value.replaceAll('-', ' / ') : actionLabel;

  function close(restore = false) {
    setPosition(null);
    if (restore) trigger.current?.focus({ preventScroll: true });
  }
  function show() {
    const box = trigger.current?.getBoundingClientRect();
    if (!box) return;
    const workspace = toolbar
      ? root.current?.closest('.agent-workbench-document-custom-toolbar, .sales-plan-dashboard')
      : null;
    const bounds = workspace?.getBoundingClientRect();
    const left = Math.max(0, bounds?.left ?? 0) + (toolbar ? 6 : 12);
    const right =
      Math.min(window.innerWidth, bounds?.right ?? window.innerWidth) - (toolbar ? 6 : 12);
    const width = Math.min(360, right - left);
    if (width <= 0) return;
    const topSpace = box.top - 19;
    const bottomSpace = window.innerHeight - box.bottom - 19;
    const above = bottomSpace < 304 && topSpace > bottomSpace;
    const initial = value || today;
    setMonth(initial.slice(0, 7));
    setFocused(initial);
    focusDate.current = true;
    anchor.current = box;
    setPosition({
      width,
      left: Math.max(left, Math.min(box.left, right - width)),
      maxHeight: Math.max(0, above ? topSpace : bottomSpace),
      ...(above ? { bottom: window.innerHeight - box.top + 7 } : { top: box.bottom + 7 }),
    });
  }
  function advanceMonth(offset: number) {
    if (!first) return;
    const next = dateKey(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + offset, 1));
    setMonth(next.slice(0, 7));
    setFocused(next);
  }

  useLayoutEffect(() => {
    if (open && focusDate.current && focused) {
      focusDate.current = false;
      popup.current
        ?.querySelector<HTMLButtonElement>(`[data-date="${focused}"]`)
        ?.focus({ preventScroll: true });
    }
  }, [open, month, focused]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target) &&
        !popup.current?.contains(event.target)
      )
        setPosition(null);
    };
    const dismiss = () => setPosition(null);
    const scroll = () => {
      const box = trigger.current?.getBoundingClientRect();
      if (
        box &&
        anchor.current &&
        (Math.abs(box.top - anchor.current.top) > 1 || Math.abs(box.left - anchor.current.left) > 1)
      )
        dismiss();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [open]);

  return (
    <div
      className={toolbar ? 'sales-plan-filter sales-plan-toolbar-date' : 'sales-plan-task-date'}
      ref={root}
      onBlur={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget) &&
          !popup.current?.contains(event.relatedTarget)
        )
          close();
      }}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close(true);
        }
      }}
    >
      <span id={id + '-label'}>
        {label}
        {toolbar ? '' : ' *'}
      </span>
      <button
        type="button"
        className="sales-plan-field sales-plan-calendar-trigger"
        ref={trigger}
        aria-labelledby={`${id}-label ${id}-value`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id + '-calendar' : undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? id + '-error' : undefined}
        onClick={() => (open ? close(true) : show())}
      >
        <span className="sales-plan-calendar-icon" aria-hidden="true" />
        <span id={id + '-value'} className={value ? undefined : 'sales-plan-calendar-placeholder'}>
          {dateLabel}
        </span>
        <span className="sales-plan-chevron" aria-hidden="true" />
      </button>
      {invalid && (
        <span id={id + '-error'} className="sales-plan-calendar-error" role="alert">
          请选择截止日期。
        </span>
      )}
      {open &&
        first &&
        createPortal(
          <div
            id={id + '-calendar'}
            className="sales-plan-calendar-popup"
            role="dialog"
            aria-label={actionLabel}
            style={position}
            ref={popup}
          >
            <div className="sales-plan-calendar-month">
              <button type="button" aria-label="上个月" onClick={() => advanceMonth(-1)}>
                ‹
              </button>
              <strong aria-live="polite">
                {first.getUTCFullYear()}年{first.getUTCMonth() + 1}月
              </strong>
              <button type="button" aria-label="下个月" onClick={() => advanceMonth(1)}>
                ›
              </button>
            </div>
            <div className="sales-plan-calendar-grid">
              {weekdays.map((day) => (
                <span key={day} aria-hidden="true">
                  {day}
                </span>
              ))}
              {Array.from({ length: 42 }, (_, index) => {
                const date = dateKey(start + index * dayInMilliseconds);
                return (
                  <button
                    type="button"
                    key={date}
                    data-date={date}
                    data-adjacent={date.slice(0, 7) !== month}
                    aria-label={date}
                    aria-pressed={date === value}
                    aria-current={date === today ? 'date' : undefined}
                    tabIndex={date === focused ? 0 : -1}
                    onFocus={() => setFocused(date)}
                    onClick={() => {
                      onChange(date);
                      close(true);
                    }}
                    onKeyDown={(event) => {
                      const offset = offsets[event.key as keyof typeof offsets];
                      if (!offset) return;
                      event.preventDefault();
                      const next = dateKey(Date.parse(date) + offset * dayInMilliseconds);
                      focusDate.current = true;
                      setFocused(next);
                      setMonth(next.slice(0, 7));
                    }}
                  >
                    {Number(date.slice(-2))}
                  </button>
                );
              })}
            </div>
          </div>,
          toolbar ? document.body : root.current!,
        )}
    </div>
  );
}
