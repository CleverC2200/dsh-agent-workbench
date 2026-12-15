export function createCalculationHelp(react) {
  const h = react.createElement;
  return function CalculationHelp({
    title,
    label = '口径说明',
    icon = label === '口径说明',
    question = false,
    children,
  }) {
    const id = react.useId();
    const trigger = react.useRef(null);
    const panel = react.useRef(null);
    const hoverTimer = react.useRef(null);
    const pinned = react.useRef(false);
    const clearHover = () => clearTimeout(hoverTimer.current);
    react.useEffect(() => {
      const target = panel.current;
      if (!target) return;
      const updateExpanded = () => {
        const open = target.matches(':popover-open');
        trigger.current?.setAttribute('aria-expanded', String(open));
        if (!open) {
          pinned.current = false;
          clearTimeout(hoverTimer.current);
        }
      };
      target.addEventListener('toggle', updateExpanded);
      return () => {
        target.removeEventListener('toggle', updateExpanded);
        clearTimeout(hoverTimer.current);
      };
    }, [icon]);
    const hover = (event) => {
      if (event.pointerType !== 'mouse') return;
      clearHover();
      if (!panel.current?.matches(':popover-open'))
        hoverTimer.current = setTimeout(() => {
          const target = panel.current;
          if (target && !target.ownerDocument.querySelector('[popover]:popover-open'))
            target.showPopover({ source: trigger.current });
        }, 200);
    };
    const dismissHover = (event) => {
      if (event.pointerType !== 'mouse') return;
      clearHover();
      if (!pinned.current) hoverTimer.current = setTimeout(() => panel.current?.hidePopover(), 160);
    };
    return h(
      react.Fragment,
      null,
      icon
        ? h(
            'button',
            {
              type: 'button',
              className: 'dc-help',
              'aria-label': label,
              'aria-controls': id,
              'aria-expanded': false,
              popovertarget: id,
              popovertargetaction: 'show',
              ref: trigger,
              onPointerEnter: hover,
              onPointerLeave: dismissHover,
              onClick: () => {
                clearHover();
                pinned.current = true;
              },
            },
            h(
              'svg',
              {
                width: 16,
                height: 16,
                viewBox: '0 0 24 24',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 1.5,
                'aria-hidden': true,
              },
              h('circle', { cx: 12, cy: 12, r: 9 }),
              h('path', {
                d: question
                  ? 'M8.5 9a3.5 3.5 0 1 1 5.3 3c-1.2.7-1.8 1.3-1.8 3M12 17v1'
                  : 'M12 10v7M12 7v1',
              }),
            ),
          )
        : h('button', { type: 'button', className: 'dc-link', popovertarget: id }, label),
      h(
        'section',
        {
          id,
          popover: 'auto',
          className: 'dc-calculation-help-panel',
          'aria-label': title,
          ...(icon && {
            ref: panel,
            onPointerEnter: clearHover,
            onPointerLeave: dismissHover,
          }),
        },
        h('h4', null, title),
        children,
      ),
    );
  };
}
