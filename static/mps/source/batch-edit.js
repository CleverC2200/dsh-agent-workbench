import { useStepViewField } from './step-view-state.js';
import { changedDemandField, demandReason } from './demand-row-reason.js';

function focusBatchField(field) {
  if (!field) return;
  field.focus({ preventScroll: true });
  revealBatchField(field);
}

export function revealBatchField(field) {
  const scroll = field.closest('.wf-table-scroll, .sp-scroll, .dc-table-scroll');
  if (!scroll) return;
  const bounds = field.getBoundingClientRect();
  const viewport = scroll.getBoundingClientRect();
  const identity = field.closest('tr')?.querySelector('th:first-child, td:first-child');
  const reasonCell = identity?.nextElementSibling;
  const pinned = [identity, reasonCell].filter(
    (cell) => cell && getComputedStyle(cell).position === 'sticky',
  );
  const left =
    viewport.left + pinned.reduce((sum, cell) => sum + cell.getBoundingClientRect().width, 0) + 12;
  const right = viewport.right - 12;
  if (!pinned.some((cell) => cell.contains(field))) {
    if (bounds.right > right) scroll.scrollLeft += bounds.right - right;
    else if (bounds.left < left) scroll.scrollLeft -= left - bounds.left;
  }
  const headerHeight = scroll.querySelector('thead')?.getBoundingClientRect().height ?? 0;
  if (bounds.top < viewport.top + headerHeight + 8)
    scroll.scrollTop -= viewport.top + headerHeight + 8 - bounds.top;
  else if (bounds.bottom > viewport.bottom - 8)
    scroll.scrollTop += bounds.bottom - viewport.bottom + 8;
}

export function previewBatch(entries, calculate) {
  if (!entries) return { unavailable: true };
  if (!entries.length) return {};
  try {
    return calculate(entries);
  } catch {
    return { unavailable: true };
  }
}

export function createBatchEdit(react, createPortal) {
  const h = react.createElement;
  function useBatchEdit({
    scope,
    view,
    onEditingChange,
    requireReason = false,
    onStart,
    onCancel,
    hasChanges = false,
    retainedChanges = false,
  }) {
    const [active, setActive] = useStepViewField(react, view, 'BatchEdit.active', () => false);
    const [pending, setPending] = useStepViewField(react, view, 'BatchEdit.pending', () => ({}));
    const [rowReasons, setRowReasons] = useStepViewField(
      react,
      view,
      'BatchEdit.rowReasons',
      () => ({}),
    );
    const reasonFields = react.useRef(new Map());
    const [invalidRow, setInvalidRow] = useStepViewField(react, view, 'BatchEdit.invalidRow', null);
    const errorId = react.useId();
    const [error, setError] = useStepViewField(react, view, 'BatchEdit.error', () => '');
    const [notice, setNotice] = useStepViewField(react, view, 'BatchEdit.notice', () => '');
    const commit = react.useRef(null);
    const fields = react.useRef(new Map());
    const trigger = react.useRef(null);
    const resumeField = react.useRef(null);
    const continueRef = react.useRef(null);
    const [cancelPending, setCancelPending] = react.useState(false);
    const changed = Object.entries(pending).filter(([, entry]) => changedDemandField(entry));
    const changedRows = new Set(changed.map(([, entry]) => entry.meta?.editorRow));
    const pendingCount = changed.length;
    const dirty = retainedChanges || (active && Boolean(pendingCount || hasChanges));
    react.useEffect(() => {
      if (!dirty) return;
      const warn = (event) => {
        event.preventDefault();
        event.returnValue = true;
      };
      window.addEventListener('beforeunload', warn);
      return () => window.removeEventListener('beforeunload', warn);
    }, [dirty]);
    const reset = () => {
      setActive(false);
      setPending({});
      setRowReasons({});
      setInvalidRow(null);
      setError('');
      setCancelPending(false);
    };
    react.useEffect(() => {
      if (!view) {
        reset();
        setNotice('');
      }
    }, [scope, view]);
    react.useEffect(() => {
      onEditingChange?.(active);
      return () => onEditingChange?.(false);
    }, [active, onEditingChange]);
    react.useEffect(() => {
      if (active)
        focusBatchField(
          [...fields.current.values()].find((field) => field.getClientRects().length),
        );
    }, [active]);
    react.useEffect(() => {
      if (cancelPending) continueRef.current?.focus({ preventScroll: true });
    }, [cancelPending]);
    const finish = () => {
      const previousFocus = document.activeElement;
      reset();
      requestAnimationFrame(() => {
        if (document.activeElement === previousFocus || document.activeElement === document.body)
          trigger.current?.focus({ preventScroll: true });
      });
    };
    const cancel = () => {
      onCancel?.();
      finish();
    };
    const parseEntries = (focus) => {
      return changed.map(([id, entry]) => {
        let value = entry.text;
        if (!entry.textual) {
          value = entry.text.trim() === '' ? null : Number(entry.text);
          if (
            (value === null && entry.required) ||
            (value !== null &&
              (!Number.isFinite(value) ||
                (entry.min != null && value < entry.min) ||
                value > (entry.max ?? Number.MAX_SAFE_INTEGER) ||
                (entry.integer && !Number.isSafeInteger(value))))
          ) {
            if (focus) {
              const field = fields.current.get(id);
              let fold = field?.closest('details');
              while (fold) {
                fold.open = true;
                fold = fold.parentElement?.closest('details');
              }
              focusBatchField(field);
            }
            throw Error(
              `${entry.label}：请输入${entry.integer ? '安全范围内的整数' : '有效数值'}${entry.min === 0 ? '，且不能小于0' : ''}。`,
            );
          }
        }
        return { ...entry, id, value };
      });
    };
    const previewEntries = react.useMemo(() => {
      if (!active || !pendingCount) return [];
      try {
        return parseEntries(false);
      } catch {
        return null;
      }
    }, [pending, active, requireReason]);
    const saving = react.useRef(false);
    const [waiting, setWaiting] = react.useState(false);
    const save = async () => {
      if (saving.current) return;
      try {
        if (requireReason) setInvalidRow(null);
        const entries = parseEntries(true);
        if (requireReason) {
          for (const entry of entries) {
            const row = entry.meta.editorRow;
            entry.reason = demandReason(rowReasons[row]);
            if (entry.reason) continue;
            setInvalidRow(row);
            const field = reasonFields.current.get(row);
            if (field) {
              field.scrollIntoView({ block: 'center', inline: 'nearest' });
              field.focus({ preventScroll: true });
            }
            const message =
              rowReasons[row]?.choice === '其他' ? '请填写其他原因说明' : '请选择调整原因';
            throw Error(`${entry.label}：${message}。${field ? '' : '请展开对应行或恢复筛选。'}`);
          }
        }
        if (!commit.current) throw Error('计算尚未就绪，请稍后再保存。');
        const result = commit.current(entries);
        if (result) {
          saving.current = true;
          setWaiting(true);
          await result;
        }
        finish();
        setNotice('已保存到本地草稿');
      } catch (failure) {
        setError(failure.message);
      } finally {
        saving.current = false;
        setWaiting(false);
      }
    };
    return {
      active,
      pending,
      previewEntries,
      waiting,
      rowReasons,
      changedRows,
      invalidRow,
      errorId,
      registerReason: (row, field) => {
        if (field) reasonFields.current.set(row, field);
        else reasonFields.current.delete(row);
      },
      setRowReason: (row, reason) => {
        setRowReasons((previous) => ({ ...previous, [row]: reason }));
        setError('');
      },
      error,
      notice,
      commit,
      fields,
      trigger,
      cancelPending,
      continueRef,
      pendingCount,
      hasChanges,
      resume: () => {
        setCancelPending(false);
        focusBatchField(resumeField.current);
      },
      save,
      cancel,
      start: () => {
        onStart?.();
        setPending({});
        setRowReasons({});
        setInvalidRow(null);
        setError('');
        setNotice('');
        setActive(true);
      },
      stage: (id, entry) => {
        setPending((previous) => {
          const original = previous[id];
          return {
            ...previous,
            [id]: original
              ? {
                  ...entry,
                  meta: original.meta.kind === 'shipment' ? original.meta : entry.meta,
                  originalText: original.originalText,
                  originalValue: original.originalValue,
                }
              : entry,
          };
        });
        setError('');
      },
      discardUnchanged: (id) =>
        setPending((previous) => {
          if (!previous[id] || changedDemandField(previous[id])) return previous;
          const next = { ...previous };
          delete next[id];
          return next;
        }),
      replace: (entries) => {
        setPending(entries);
        setError('');
      },
      clearError: () => setError(''),
      keyDown: (event) => {
        if (
          !active ||
          saving.current ||
          event.isComposing ||
          event.nativeEvent?.isComposing ||
          event.target.closest('dialog')
        )
          return;
        if (event.key === 'Escape') {
          event.preventDefault();
          if (pendingCount || hasChanges) {
            resumeField.current = event.target;
            setCancelPending(true);
          } else cancel();
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          save();
        }
      },
    };
  }
  function Actions({ batch, container, disabled = false, hint = '留空恢复系统值' }) {
    if (createPortal && !container) return null;
    const actions = h(
      'div',
      { className: 'mps-batch-actions' },
      batch.active
        ? h(
            react.Fragment,
            null,
            hint && h('span', { className: 'dc-card-note' }, hint),
            (batch.pendingCount > 0 || batch.hasChanges) &&
              h(
                'span',
                { className: 'mps-edit-notice', role: 'status' },
                batch.pendingCount
                  ? `预览 · 待保存 ${batch.pendingCount} 项`
                  : '预览 · 有未保存调整',
              ),
            h(
              'button',
              { className: 'dc-primary', disabled: batch.waiting, onClick: batch.save },
              batch.waiting ? '保存中…' : '保存调整',
            ),
            h(
              'button',
              {
                disabled: batch.waiting,
                onClick: batch.cancel,
                title: '放弃本次调整，恢复已保存值',
              },
              '取消',
            ),
            batch.cancelPending &&
              h(
                'div',
                {
                  role: 'alertdialog',
                  'aria-label': '取消本次调整',
                  className: 'mps-cancel-confirmation',
                  onKeyDown: (event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      batch.resume();
                    }
                  },
                },
                h(
                  'span',
                  null,
                  batch.pendingCount
                    ? `本次 ${batch.pendingCount} 项调整尚未保存，放弃后恢复已保存值。`
                    : '本次调整尚未保存，放弃后恢复已保存值。',
                ),
                h('button', { ref: batch.continueRef, onClick: batch.resume }, '继续调整'),
                h('button', { onClick: batch.cancel }, '放弃调整'),
              ),
          )
        : h(
            'button',
            { ref: batch.trigger, className: 'dc-primary', disabled, onClick: batch.start },
            '调整',
          ),
      batch.error &&
        h('p', { id: batch.errorId, role: 'alert', className: 'mps-batch-feedback' }, batch.error),
      !batch.error &&
        batch.notice &&
        h('span', { role: 'status', className: 'mps-edit-notice' }, batch.notice),
    );
    return createPortal ? createPortal(actions, container) : actions;
  }
  function Field({
    batch,
    id,
    label,
    value,
    meta,
    min = 0,
    max,
    integer = false,
    required = false,
    disabled = false,
    title,
    textual = false,
    format = (value) => String(value),
    editFormat = (value) => String(value),
    placeholder = '待补',
    onStage,
    onExplain,
  }) {
    const text = value == null ? '' : editFormat(value);
    if (!batch.active || disabled) {
      const content = value == null || value === '' ? placeholder : format(value);
      return onExplain
        ? h(
            'button',
            { className: 'sp-number', 'aria-label': `${label} 计算过程`, onClick: onExplain },
            content,
          )
        : h(
            'span',
            {
              'aria-label': label,
              className:
                value == null || value === ''
                  ? 'mps-batch-value dc-demand-missing'
                  : 'mps-batch-value',
              title,
            },
            content,
          );
    }
    const pending = batch.pending[id];
    const staged = pending && (textual || changedDemandField(pending));
    return h(
      react.Fragment,
      null,
      h('input', {
        ref: (element) => {
          if (element) batch.fields.current.set(id, element);
          else batch.fields.current.delete(id);
        },
        className: 'mps-batch-input',
        readOnly: batch.waiting,
        'aria-label': label,
        title,
        type: 'text',
        inputMode: textual ? undefined : integer ? 'numeric' : 'decimal',
        value: onStage || !pending ? text : pending.text,
        onBlur: () => {
          if (pending && !changedDemandField(pending)) batch.discardUnchanged(id);
        },
        placeholder,
        onChange: (event) => {
          if (onStage) {
            batch.clearError();
            onStage(event.target.value);
          } else
            batch.stage(id, {
              text: event.target.value,
              originalText: text,
              originalValue: value,
              label,
              meta,
              min,
              max,
              integer,
              required,
              textual,
            });
        },
        onDoubleClick: onExplain,
        onKeyDown: (event) => {
          if (event.altKey && event.key === 'Enter' && onExplain) {
            event.preventDefault();
            onExplain();
          }
        },
      }),
      staged &&
        !textual &&
        batch.previewEntries &&
        value != null &&
        (!pending.text.trim() ||
          (Number(pending.text) !== value && Number(pending.text) !== Number(text))) &&
        h('small', { className: 'dc-card-note' }, `联动值 ${format(value)}`),
    );
  }
  return { useBatchEdit, Actions, Field };
}
