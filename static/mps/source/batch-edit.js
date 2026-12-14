import { useStepViewField } from './step-view-state.js';
import { adjustmentReasons } from './local-draft.js';

function focusBatchField(field) {
  if (!field) return;
  field.focus({ preventScroll: true });
  const scroll = field.closest('.wf-table-scroll, .sp-scroll, .dc-table-scroll');
  if (!scroll) return;
  const bounds = field.getBoundingClientRect();
  const viewport = scroll.getBoundingClientRect();
  const identity = field.closest('tr')?.querySelector('th:first-child, td:first-child');
  const identityWidth =
    identity && getComputedStyle(identity).position === 'sticky'
      ? identity.getBoundingClientRect().width
      : 0;
  const left = viewport.left + identityWidth + 12;
  const right = viewport.right - 12;
  if (bounds.right > right) scroll.scrollLeft += bounds.right - right;
  else if (bounds.left < left) scroll.scrollLeft -= left - bounds.left;
  const headerHeight = scroll.querySelector('thead')?.getBoundingClientRect().height ?? 0;
  if (bounds.top < viewport.top + headerHeight + 8)
    scroll.scrollTop -= viewport.top + headerHeight + 8 - bounds.top;
  else if (bounds.bottom > viewport.bottom - 8)
    scroll.scrollTop += bounds.bottom - viewport.bottom + 8;
}

export function createBatchEdit(react, createPortal) {
  const h = react.createElement;
  const reasons = adjustmentReasons;
  function useBatchEdit({
    scope,
    view,
    onEditingChange,
    requireReason = false,
    onStart,
    onCancel,
    hasChanges = false,
  }) {
    const [active, setActive] = useStepViewField(react, view, 'BatchEdit.active', () => false);
    const [pending, setPending] = useStepViewField(react, view, 'BatchEdit.pending', () => ({}));
    const [reason, setReason] = useStepViewField(react, view, 'BatchEdit.reason', () => '');
    const [reasonDetail, setReasonDetail] = useStepViewField(
      react,
      view,
      'BatchEdit.reasonDetail',
      () => '',
    );
    const detailRef = react.useRef(null);
    const errorId = react.useId();
    const [error, setError] = useStepViewField(react, view, 'BatchEdit.error', () => '');
    const [notice, setNotice] = useStepViewField(react, view, 'BatchEdit.notice', () => '');
    const commit = react.useRef(null);
    const fields = react.useRef(new Map());
    const trigger = react.useRef(null);
    const reasonRef = react.useRef(null);
    const resumeField = react.useRef(null);
    const continueRef = react.useRef(null);
    const [cancelPending, setCancelPending] = react.useState(false);
    const pendingCount = Object.values(pending).filter(
      (entry) => entry.text !== entry.originalText,
    ).length;
    const reset = () => {
      setActive(false);
      setPending({});
      setReason('');
      setReasonDetail('');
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
    const save = () => {
      try {
        const entries = Object.entries(pending).map(([id, entry]) => {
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
              const field = fields.current.get(id);
              let fold = field?.closest('details');
              while (fold) {
                fold.open = true;
                fold = fold.parentElement?.closest('details');
              }
              focusBatchField(field);
              throw Error(
                `${entry.label}：请输入${entry.integer ? '安全范围内的整数' : '有效数值'}${entry.min === 0 ? '，且不能小于0' : ''}。`,
              );
            }
          }
          return { ...entry, id, value };
        });
        if (requireReason && entries.length && !reasons.includes(reason)) {
          reasonRef.current?.focus();
          throw Error('请选择本次调整原因。');
        }
        if (requireReason && entries.length && reason === '其他' && !reasonDetail.trim()) {
          detailRef.current?.focus();
          throw Error('请填写其他原因说明。');
        }
        commit.current?.(entries, reason === '其他' ? `其他：${reasonDetail.trim()}` : reason);
        finish();
        setNotice('已保存到本地草稿');
      } catch (failure) {
        setError(failure.message);
      }
    };
    return {
      active,
      pending,
      reason,
      reasonDetail,
      detailRef,
      errorId,
      setReasonDetail: (value) => {
        setReasonDetail(value);
        setError('');
      },
      error,
      notice,
      commit,
      fields,
      trigger,
      reasonRef,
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
        setReason('');
        setReasonDetail('');
        setError('');
        setNotice('');
        setActive(true);
      },
      stage: (id, entry) => {
        setPending((previous) => ({ ...previous, [id]: entry }));
        setError('');
      },
      replace: (entries) => {
        setPending(entries);
        setError('');
      },
      clearError: () => setError(''),
      setReason: (value) => {
        setReason(value);
        setError('');
      },
      keyDown: (event) => {
        if (
          !active ||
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
  function Actions({
    batch,
    container,
    requireReason = false,
    disabled = false,
    hint = '留空恢复系统值',
  }) {
    if (createPortal && !container) return null;
    const actions = h(
      'div',
      { className: 'mps-batch-actions' },
      batch.active
        ? h(
            react.Fragment,
            null,
            requireReason &&
              h(
                'label',
                null,
                '调整原因',
                h(
                  'select',
                  {
                    ref: batch.reasonRef,
                    'aria-label': '批量调整原因',
                    value: batch.reason,
                    required: true,
                    'aria-invalid': Boolean(batch.error && !batch.reason),
                    'aria-describedby': batch.error && !batch.reason ? batch.errorId : undefined,
                    onChange: (event) => batch.setReason(event.target.value),
                  },
                  h('option', { value: '' }, '请选择调整原因'),
                  reasons.map((value) => h('option', { key: value, value }, value)),
                ),
              ),
            requireReason &&
              batch.reason === '其他' &&
              h(
                'label',
                null,
                '其他原因说明',
                h('input', {
                  ref: batch.detailRef,
                  'aria-label': '其他原因说明',
                  required: true,
                  maxLength: 997,
                  value: batch.reasonDetail,
                  'aria-invalid': Boolean(batch.error && !batch.reasonDetail.trim()),
                  'aria-describedby':
                    batch.error && !batch.reasonDetail.trim() ? batch.errorId : undefined,
                  onChange: (event) => batch.setReasonDetail(event.target.value),
                }),
              ),
            hint && h('span', { className: 'dc-card-note' }, hint),
            (batch.pendingCount > 0 || batch.hasChanges) &&
              h(
                'span',
                { className: 'mps-edit-notice', role: 'status' },
                batch.pendingCount ? `待保存 ${batch.pendingCount} 项` : '有未保存调整',
              ),
            h('button', { className: 'dc-primary', onClick: batch.save }, '保存调整'),
            h('button', { onClick: batch.cancel, title: '放弃本次调整，恢复已保存值' }, '取消'),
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
    return h('input', {
      ref: (element) => {
        if (element) batch.fields.current.set(id, element);
        else batch.fields.current.delete(id);
      },
      className: 'mps-batch-input',
      'aria-label': label,
      title,
      type: 'text',
      inputMode: textual ? undefined : integer ? 'numeric' : 'decimal',
      value: onStage ? text : (batch.pending[id]?.text ?? text),
      placeholder,
      onChange: (event) => {
        if (onStage) {
          batch.clearError();
          onStage(event.target.value);
        } else
          batch.stage(id, {
            text: event.target.value,
            originalText: text,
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
    });
  }
  return { useBatchEdit, Actions, Field };
}
