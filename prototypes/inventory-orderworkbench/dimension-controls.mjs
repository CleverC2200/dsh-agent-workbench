const chevron = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 6l5 5 5-5"/></svg>';
let active;
let nextId = 0;

export function closeChoices(container) {
  if (!active || (container && active.trigger.isConnected && !container.contains(active.trigger)))
    return;
  const { trigger, menu, controller } = active;
  active = null;
  controller.abort();
  trigger.setAttribute('aria-expanded', 'false');
  trigger.removeAttribute('aria-controls');
  trigger.removeAttribute('aria-activedescendant');
  menu.remove();
}

function listbox(trigger, searchable, label) {
  closeChoices();
  const menu = document.createElement('div');
  menu.className = searchable ? 'wd-choices' : 'wd-menu';
  menu.id = 'wd-list-' + ++nextId;
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', label);
  trigger.setAttribute('aria-expanded', 'true');
  trigger.setAttribute('aria-controls', menu.id);
  const anchor = searchable ? trigger.parentElement : trigger;
  const dialog = trigger.closest('dialog');
  (dialog || document.body).append(menu);
  const controller = new AbortController();
  active = { trigger, menu, controller };
  const options = { signal: controller.signal };
  const leave = (e) => {
    if (!menu.contains(e.target) && !anchor.contains(e.target)) closeChoices();
  };
  document.addEventListener('pointerdown', leave, options);
  document.addEventListener('focusin', leave, options);
  window.addEventListener('resize', () => closeChoices(), options);
  const position = anchor.getBoundingClientRect();
  window.addEventListener(
    'scroll',
    (e) => {
      if (menu.contains(e.target)) return;
      const { left, top } = anchor.getBoundingClientRect();
      if (left !== position.left || top !== position.top) closeChoices();
    },
    { ...options, capture: true },
  );
  if (dialog) dialog.addEventListener('close', () => closeChoices(dialog), options);
  return menu;
}

function addOption(menu, text, selected, choose) {
  const b = document.createElement('button');
  if (menu.classList.contains('wd-menu')) b.className = 'wd-option';
  b.type = 'button';
  b.id = menu.id + '-' + menu.childElementCount;
  if (!b.classList.contains('wd-option')) b.tabIndex = -1;
  b.setAttribute('role', 'option');
  b.setAttribute('aria-label', Array.isArray(text) ? text.join('') : text);
  b.setAttribute('aria-selected', String(selected));
  if (Array.isArray(text)) b.replaceChildren(...text);
  else b.textContent = text;
  b.onmousedown = (e) => e.preventDefault();
  b.onclick = () => {
    closeChoices();
    choose();
  };
  menu.append(b);
  return b;
}

export function field(id, name, placeholder) {
  return (
    '<div class="wd-combo"><input id="' +
    id +
    '" role="combobox" aria-label="' +
    name +
    '" placeholder="' +
    placeholder +
    '" autocomplete="off" aria-autocomplete="list" aria-expanded="false">' +
    chevron +
    '</div>'
  );
}
export function clearField(input) {
  input.value = '';
  delete input.dataset.exact;
}
export function matchesField(input, text) {
  return input.dataset.exact
    ? text === input.value
    : String(text ?? '')
        .toLowerCase()
        .includes(input.value.trim().toLowerCase());
}
export function bindField(input, values, change) {
  const box = input.parentElement;
  const label = input.getAttribute('aria-label');
  function open() {
    const menu = listbox(input, true, label);
    const term = input.dataset.exact ? '' : input.value.trim().toLowerCase();
    const choices = [...new Set(values().filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, 'zh'))
      .filter((v) => v.toLowerCase().includes(term));
    for (const v of ['', ...choices]) {
      addOption(menu, v || '全部' + label, v === input.value, () => {
        input.value = v;
        if (v) input.dataset.exact = '1';
        else delete input.dataset.exact;
        change();
        input.focus({ preventScroll: true });
        input.select();
      });
    }
    if (!choices.length) menu.insertAdjacentHTML('beforeend', '<small>暂无匹配选项</small>');
    const r = box.getBoundingClientRect(),
      below = innerHeight - r.bottom - 16,
      above = r.top - 16;
    const up = below < Math.min(280, 12 + 34 * (choices.length + 1)) && above > below;
    Object.assign(menu.style, {
      left: Math.max(8, Math.min(r.left, innerWidth - r.width - 8)) + 'px',
      width: r.width + 'px',
      top: up ? 'auto' : r.bottom + 7 + 'px',
      bottom: up ? innerHeight - r.top + 7 + 'px' : 'auto',
      maxHeight: Math.max(36, Math.min(280, up ? above : below)) + 'px',
    });
  }
  box.onclick = () => {
    input.focus();
    if (input.dataset.exact) input.select();
    if (active?.trigger === input) closeChoices();
    else open();
  };
  input.onblur = () => closeChoices(box);
  input.oninput = () => {
    delete input.dataset.exact;
    change();
    open();
  };
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape' && active?.trigger === input) {
      e.preventDefault();
      e.stopPropagation();
      closeChoices();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) return;
    if (e.key === ' ' && input.value && !input.dataset.exact) return;
    e.preventDefault();
    if (active?.trigger !== input) {
      open();
      if (e.key === 'Enter' || e.key === ' ') return;
    }
    const opts = [...active.menu.querySelectorAll('[role="option"]')];
    const index = opts.findIndex((b) => b.classList.contains('point'));
    if (e.key === 'Enter' || e.key === ' ') {
      opts[index < 0 ? 1 : index]?.click();
      return;
    }
    const next =
      index < 0
        ? e.key === 'ArrowUp'
          ? opts.length - 1
          : Math.min(1, opts.length - 1)
        : (index + (e.key === 'ArrowUp' ? -1 : 1) + opts.length) % opts.length;
    opts.forEach((b, i) => b.classList.toggle('point', i === next));
    input.setAttribute('aria-activedescendant', opts[next].id);
    opts[next].scrollIntoView({ block: 'nearest' });
  };
}

export function bindSelect(button, items, current, change, placeholder = '') {
  const label = button.getAttribute('aria-label');
  const paint = () => {
    const labelText = document.createElement('span');
    if (Array.isArray(items[current])) labelText.replaceChildren(...items[current]);
    else labelText.textContent = placeholder || items[current];
    button.replaceChildren(labelText);
    button.insertAdjacentHTML('beforeend', '<span class="wd-chevron" aria-hidden="true"></span>');
  };
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  paint();
  function open() {
    if (active?.trigger === button) {
      closeChoices();
      return;
    }
    const menu = listbox(button, false, label);
    const rect = button.getBoundingClientRect(),
      height = Math.min(items.length * 34 + 12, innerHeight - 24);
    const above = rect.top,
      below = innerHeight - rect.bottom;
    Object.assign(menu.style, {
      width: rect.width + 'px',
      top:
        Math.max(
          12,
          above > below && above >= height + 7
            ? rect.top - height - 7
            : Math.min(rect.bottom + 7, innerHeight - height - 12),
        ) + 'px',
      left: Math.max(12, Math.min(rect.left, innerWidth - rect.width - 12)) + 'px',
    });
    const options = items.map((item, i) =>
      addOption(menu, item, i === current, () => {
        button.focus({ preventScroll: true });
        if (current === i && !placeholder) return;
        if (!placeholder) {
          current = i;
          paint();
        }
        change(i);
      }),
    );
    menu.onkeydown = (e) => {
      if (e.key === 'Escape' || e.key === 'Tab') {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
        }
        closeChoices();
        button.focus({ preventScroll: true });
        return;
      }
      if (!['Home', 'End', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const i = options.indexOf(document.activeElement),
        n = options.length;
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? n - 1
            : (i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      options[next].focus({ preventScroll: true });
      options[next].scrollIntoView({ block: 'nearest' });
    };
    const selected = options[current] || options[0];
    selected?.focus({ preventScroll: true });
    selected?.scrollIntoView({ block: 'nearest' });
  }
  button.onclick = open;
  button.onkeydown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      open();
    }
  };
}
export function paginate(nav, count, p, render) {
  closeChoices(nav);
  const pages = Math.ceil(count / p.size),
    current = pages ? p.page : 0;
  const start = Math.max(1, Math.min(current - 2, pages - 4));
  const numbers = new Set([1, Math.max(1, pages)]);
  for (let i = start; i <= Math.min(start + 4, pages); i++) numbers.add(i);
  const link = (n) =>
    '<button type="button" class="wd-number" data-page="' +
    n +
    '" aria-label="第 ' +
    n +
    ' 页">' +
    n +
    '</button>';
  let previous = 0,
    buttons = '';
  for (const n of [...numbers].sort((a, b) => a - b)) {
    if (n - previous === 2) buttons += link(n - 1);
    if (n - previous > 2) buttons += '<span class="wd-gap" aria-hidden="true">…</span>';
    buttons +=
      n === current || !pages
        ? '<span class="wd-slot"><button type="button" class="wd-current" aria-current="page" aria-label="当前第 ' +
          current +
          ' 页，点击输入页码" ' +
          (!pages ? 'disabled' : '') +
          '>' +
          current +
          '</button></span>'
        : link(n);
    previous = n;
  }
  const arrow = (label, step, disabled) =>
    '<button type="button" class="wd-arrow" aria-label="' +
    label +
    '" data-page="' +
    (current + step) +
    '" ' +
    (disabled ? 'disabled' : '') +
    '>' +
    label +
    '</button>';
  nav.innerHTML =
    '<div class="wd-pagination"><span class="wd-total"></span><div class="wd-controls"><span class="wd-size-label">每页条数</span><button type="button" class="wd-size" aria-label="每页条数"></button><div class="wd-navigation">' +
    arrow('上一页', -1, current <= 1) +
    '<div class="wd-numbers">' +
    buttons +
    '</div>' +
    arrow('下一页', 1, !current || current >= pages) +
    '<span class="wd-pages"></span></div></div></div>';
  nav.querySelector('.wd-total').replaceChildren('共 ', count.toLocaleString('zh-CN'), ' 条');
  nav.querySelector('.wd-pages').replaceChildren('共 ', String(pages), ' 页');
  const sizes = [10, 20, 50, 100];
  bindSelect(
    nav.querySelector('.wd-size'),
    sizes.map((n) => [String(n), ' 条/页']),
    sizes.indexOf(p.size),
    (i) => {
      p.page = 1;
      p.size = sizes[i];
      render();
      nav.querySelector('.wd-size').focus({ preventScroll: true });
    },
  );
  nav.onclick = (e) => {
    const link = e.target.closest('button[data-page]');
    if (link && !link.disabled) {
      p.page = Number(link.dataset.page);
      render();
    }
  };
  const currentButton = nav.querySelector('.wd-current');
  currentButton.onclick = () => {
    const slot = currentButton.parentElement;
    const input = document.createElement('input');
    input.className = 'wd-page-input';
    input.inputMode = 'numeric';
    input.autocomplete = 'off';
    input.setAttribute('aria-label', '输入页码');
    input.value = String(current);
    input.style.width = Math.max(36, String(pages).length * 12 + 20) + 'px';
    const error = document.createElement('span');
    error.className = 'wd-page-error';
    error.id = 'wd-error-' + ++nextId;
    error.setAttribute('role', 'alert');
    error.hidden = true;
    slot.replaceChildren(input, error);
    input.select();
    const restore = () => slot.replaceChildren(currentButton);
    input.onblur = restore;
    input.oninput = () => {
      error.hidden = true;
      input.setAttribute('aria-invalid', 'false');
      input.removeAttribute('aria-describedby');
    };
    input.onkeydown = (event) => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        input.blur();
        return;
      }
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const raw = input.value.trim(),
        n = Number(raw);
      if (!/^[1-9]\d*$/.test(raw) || n > pages) {
        error.textContent = '请输入 1–' + pages + ' 页';
        error.hidden = false;
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', error.id);
        input.select();
        return;
      }
      input.blur();
      if (n !== current) {
        p.page = n;
        render();
      }
    };
  };
}
