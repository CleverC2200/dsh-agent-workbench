import React, { useEffect, useId, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';

const weekdays = ['一', '二', '三', '四', '五', '六', '日'];

export function TaskDuePicker({
  minimum,
  value,
  onChange,
  disabled = false,
}: {
  minimum: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [month, setMonth] = useState((value || minimum).slice(0, 7));
  const [placement, setPlacement] = useState<'above' | 'below'>();
  const [year, monthNumber] = month.split('-').map(Number);
  const start = new Date(Date.UTC(year, monthNumber - 1, 1));
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const offset = (start.getUTCDay() + 6) % 7;
  const close = () => {
    setPlacement(undefined);
    trigger.current?.focus({ preventScroll: true });
  };
  const navigate = (direction: number) => {
    const next = new Date(Date.UTC(year, monthNumber - 1 + direction, 1)).toISOString().slice(0, 7);
    if (next >= minimum.slice(0, 7)) setMonth(next);
  };

  useEffect(() => {
    if (!placement) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setPlacement(undefined);
    };
    const resize = () => setPlacement(undefined);
    document.addEventListener('pointerdown', dismiss);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('resize', resize);
    };
  }, [placement]);

  return (
    <div
      className="task-due-picker"
      ref={root}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setPlacement(undefined);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && placement) {
          event.stopPropagation();
          event.preventDefault();
          close();
        }
      }}
    >
      <span id={id + '-label'} className="task-field-label">
        截止日期 *
      </span>
      <button
        type="button"
        ref={trigger}
        className="task-date-trigger"
        disabled={disabled}
        aria-labelledby={id + '-label ' + id + '-value'}
        aria-haspopup="dialog"
        aria-expanded={Boolean(placement)}
        aria-controls={placement ? id : undefined}
        onClick={() => {
          if (placement) {
            close();
            return;
          }
          const rect = trigger.current?.getBoundingClientRect();
          const dialog = trigger.current
            ?.closest('.live-task-dialog,dialog')
            ?.getBoundingClientRect();
          if (!rect || !dialog) return;
          const below = Math.min(window.innerHeight, dialog.bottom) - rect.bottom;
          setMonth((value || minimum).slice(0, 7));
          setPlacement(below < 310 && rect.top - dialog.top > below ? 'above' : 'below');
        }}
      >
        <CalendarDays aria-hidden="true" />
        <span id={id + '-value'}>{value || '选择日期'}</span>
      </button>
      {placement && (
        <div
          className="task-calendar"
          data-placement={placement}
          id={id}
          role="dialog"
          aria-label="截止日期日历"
        >
          <div className="task-calendar-heading">
            <button
              type="button"
              aria-label="上个月"
              disabled={month === minimum.slice(0, 7)}
              onClick={() => navigate(-1)}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <strong aria-live="polite">
              {year}年{monthNumber}月
            </strong>
            <button
              type="button"
              disabled={month >= '2099-12'}
              aria-label="下个月"
              onClick={() => navigate(1)}
            >
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
          <div className="task-calendar-grid">
            {weekdays.map((day) => (
              <span key={day} aria-hidden="true">
                {day}
              </span>
            ))}
            {Array.from({ length: offset }, (_, index) => (
              <span key={index} aria-hidden="true" />
            ))}
            {Array.from({ length: days }, (_, index) => {
              const day = index + 1;
              const date = month + '-' + String(day).padStart(2, '0');
              return (
                <button
                  type="button"
                  key={date}
                  aria-label={date}
                  aria-pressed={value === date}
                  aria-current={date === minimum ? 'date' : undefined}
                  disabled={date < minimum}
                  onClick={() => {
                    onChange(date);
                    close();
                  }}
                >
                  {day}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
