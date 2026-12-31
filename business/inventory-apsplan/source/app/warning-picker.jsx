import React, { useId, useState, useRef, useLayoutEffect } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export function Picker({ label, children, value, onChange, disabled, name, ...props }) {
  const id = useId(),
    host = useRef(null),
    menu = useRef(null),
    trigger = useRef(null);
  const [open, toggle] = useState(false),
    [active, highlight] = useState(-1);
  const options = React.Children.toArray(children)
    .filter((x) => x.type === 'option')
    .map((o) => ({
      label: o.props.children,
      value: String(o.props.value ?? o.props.children),
      disabled: o.props.disabled,
    }));
  const selected = options.findIndex((o) => o.value === String(value));
  const items = options.filter((o) => !o.disabled && o.value !== '');
  const start = Math.max(
    0,
    items.findIndex((o) => o.value === String(value)),
  );
  function expand() {
    highlight(start);
    toggle(true);
  }
  function choose(o) {
    toggle(false);
    onChange({ target: { value: o.value } });
    trigger.current.focus();
  }
  useLayoutEffect(() => {
    if (!open) return;
    const el = menu.current;
    const place = () => {
      const box = trigger.current.getBoundingClientRect();
      const space = innerHeight - box.bottom - 10,
        up = space < Math.min(el.scrollHeight, 226) && space < box.top;
      Object.assign(el.style, {
        left: box.left + 'px',
        width: box.width + 'px',
        top: up ? 'auto' : box.bottom + 4 + 'px',
        bottom: up ? innerHeight - box.top + 4 + 'px' : 'auto',
        maxHeight: Math.max(40, Math.min(226, up ? box.top - 10 : space)) + 'px',
      });
    };
    const outside = (e) => {
      if (!host.current.contains(e.target)) toggle(false);
    };
    if (el.showPopover) el.showPopover();
    place();
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (open) menu.current.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);
  return (
    <span className="wp-picker" ref={host}>
      <select
        hidden
        aria-hidden="true"
        style={{ display: 'none' }}
        name={name}
        disabled={disabled}
        value={value}
        onChange={onChange}
      >
        {children}
      </select>
      <button
        type="button"
        id={props.id}
        className="wp-trigger"
        ref={trigger}
        aria-label={label || props['aria-label']}
        aria-describedby={props['aria-describedby']}
        aria-invalid={props['aria-invalid']}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? id + '-' + active : undefined}
        disabled={disabled || !items.length}
        onBlur={() => toggle(false)}
        onClick={() => (open ? toggle(false) : expand())}
        onKeyDown={(e) => {
          const key = e.key;
          if (key === 'Escape' && open) {
            e.preventDefault();
            e.stopPropagation();
            toggle(false);
            return;
          }
          if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) {
            e.preventDefault();
            if (!open) expand();
            else
              highlight(
                key === 'Home'
                  ? 0
                  : key === 'End'
                    ? items.length - 1
                    : (active + (key === 'ArrowDown' ? 1 : -1) + items.length) % items.length,
              );
          } else if (open && ['Enter', ' '].includes(key)) {
            e.preventDefault();
            if (items[active]) choose(items[active]);
          }
        }}
      >
        <span>{options[selected]?.label || options[0]?.label}</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <span
          id={id}
          className="wp-menu"
          popover={'showPopover' in HTMLElement.prototype ? 'manual' : undefined}
          ref={menu}
          style={{ position: 'fixed', margin: 0, right: 'auto' }}
          role="listbox"
          aria-label={label || props['aria-label']}
          onMouseDown={(e) => e.preventDefault()}
        >
          {items.map((o, i) => (
            <span
              role="option"
              key={o.value}
              id={id + '-' + i}
              aria-selected={i === start && selected >= 0 && o.value === String(value)}
              data-active={active === i}
              onClick={(e) => {
                e.preventDefault();
                choose(o);
              }}
            >
              {o.label}
              {o.value === String(value) && <Check size={14} />}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
