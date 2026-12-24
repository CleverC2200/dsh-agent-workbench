import { adjustmentReasons } from './local-draft.js';

export function changedDemandField({ text, originalText, originalValue, textual }) {
  if (textual) return text !== originalText;
  if (originalText === undefined) return true;
  if (!text.trim()) return originalText !== '';
  return (
    originalText === '' || (Number(text) !== Number(originalText) && Number(text) !== originalValue)
  );
}

export function demandReason({ choice, detail } = {}) {
  if (!adjustmentReasons.includes(choice)) return '';
  if (choice !== '其他') return choice;
  return detail?.trim() ? `其他：${detail.trim()}` : '';
}

export function createDemandRowReason(react) {
  const h = react.createElement;
  return function DemandRowReason({ batch, row, label }) {
    const { choice = '', detail = '' } = batch.rowReasons[row] ?? {};
    const required = batch.changedRows.has(row);
    const other = choice === '其他';
    const invalid = batch.error && batch.invalidRow === row;
    const focusDetail = react.useRef(false);
    const props = (field) => ({
      required,
      'aria-label': `${label} ${field}`,
      'aria-invalid': Boolean(invalid),
      'aria-describedby': invalid ? batch.errorId : undefined,
    });
    return h(
      'div',
      { className: 'wf-row-reason' },
      h(
        'select',
        {
          ...props('调整原因'),
          ref: other ? undefined : (node) => batch.registerReason(row, node),
          value: choice,
          onChange: (event) => {
            focusDetail.current = event.target.value === '其他';
            batch.setRowReason(row, { choice: event.target.value });
          },
        },
        h('option', { value: '' }, required ? '请选择调整原因' : '调整原因'),
        adjustmentReasons.map((value) => h('option', { key: value, value }, value)),
      ),
      other &&
        h('input', {
          ...props('其他原因说明'),
          ref: (node) => {
            batch.registerReason(row, node);
            if (node && focusDetail.current) {
              focusDetail.current = false;
              node.focus();
            }
          },
          maxLength: 997,
          value: detail,
          placeholder: '填写其他原因',
          onChange: (event) => batch.setRowReason(row, { choice, detail: event.target.value }),
        }),
    );
  };
}
