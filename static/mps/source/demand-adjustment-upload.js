import Decimal from 'decimal.js';
import { mpsDemandImportLimit } from '../../../src/mps-local-draft.ts';
import { applyDemandImports, demandImportKey, demandImportTargets } from './demand-comparison.js';
import { displayMonth, displayMonthCell } from './month-display.js';
import { oldProductHint } from './source-projections.js';
import { downloadWorkbook } from './workbook.js';
import { runWorkbookTask } from './workbook-runtime.js';
import { adjustmentReasons } from './local-draft.js';
import { createCalculationHelp } from './calculation-help.js';

const columns = ['基地', 'SKU', '月份', '修正数量', '调整原因', '说明'];

export function demandTemplate(month, rows) {
  const targets = demandImportTargets(rows.filter((row) => row.month === month));
  return {
    name: '需求修正',
    columns,
    textColumns: ['SKU', '月份'],
    rows: [...targets.values()]
      .filter(Boolean)
      .map((row) => ({ 基地: row.base, SKU: row.code, 月份: row.month })),
  };
}

function decodeDemandCsv(bytes) {
  const startsWith = (...prefix) => prefix.every((value, index) => bytes[index] === value);
  if (startsWith(0x50, 0x4b, 3, 4) || startsWith(0xd0, 0xcf, 0x11, 0xe0))
    throw Error('请将工作簿另存为 .xlsx 文件，或使用原 CSV 模板。');
  const decode = (encoding) => new TextDecoder(encoding, { fatal: true }).decode(bytes);
  try {
    if (startsWith(0xff, 0xfe)) return decode('utf-16le');
    if (startsWith(0xfe, 0xff)) return decode('utf-16be');
    try {
      return decode('utf-8');
    } catch (error) {
      if (startsWith(0xef, 0xbb, 0xbf)) throw error;
      return decode('gbk');
    }
  } catch {
    throw Error('文件编码无法识别，请另存为 CSV UTF-8（逗号分隔）。');
  }
}

function demandCsvText(bytes) {
  const text = decodeDemandCsv(bytes);
  const header = text.trimStart().split(/[\r\n]/, 1)[0];
  if (!header.includes(',') && /[;\t，]/.test(header))
    throw Error('请用英文逗号分隔各列，另存为 CSV UTF-8（逗号分隔）。');
  return text;
}

export function checkDemandImports(
  records,
  rows,
  products,
  { templateMonth, rawProducts = [] } = {},
) {
  const available = demandImportTargets(rows);
  const months = new Set(rows.map((row) => row.month));
  const bases = new Set(['全国', ...rows.map((row) => row.base)]);
  const codes = new Set(rows.map((row) => row.code));
  const pool = new Set(products.map((product) => product.产品编码).filter(Boolean));
  for (const product of rawProducts) {
    const code = String(product.material_code ?? '').trim();
    if (code) pool.add(code);
  }
  const scopes = new Set(rows.map((row) => JSON.stringify([row.month, row.base])));
  const oldHint = oldProductHint(products);
  const seen = new Map();
  const entries = [],
    issues = [];
  const skipped = [];
  let firstError;
  let zero = 0,
    blank = 0,
    nonzero = 0,
    invalid = 0;
  for (const [index, record] of records.entries()) {
    const {
      基地: base,
      SKU: code,
      月份: month,
      修正数量: quantity,
      调整原因: choice,
      说明: note,
    } = record;
    const line = record.line ?? index + 2;
    const key = demandImportKey({ base, code, month });
    const row = available.get(key);
    if (templateMonth && month === templateMonth && row && quantity === '' && !choice && !note)
      continue;
    const problems = [];
    const value = Number(quantity);
    const validQuantity =
      /^[-+]?\d+(\.\d+)?$/.test(quantity) &&
      Number.isFinite(value) &&
      (value !== 0 || !/[1-9]/.test(quantity)) &&
      value >= 0 &&
      value <= Number.MAX_SAFE_INTEGER;
    if (!validQuantity) problems.push('修正数量须为安全范围内的非负有限数');
    if (choice && !adjustmentReasons.includes(choice))
      problems.push('请选择一种合法调整原因：' + adjustmentReasons.join('、'));
    if (choice === '其他' && !note) problems.push('其他原因必须填写说明');
    const reason = [choice, note].filter(Boolean).join('：');
    if (reason.length > 1000) problems.push('调整原因及说明不得超过1000字');
    if (seen.has(key)) problems.push('与第' + seen.get(key) + '行基地SKU月份重复');
    else seen.set(key, line);
    const invalidFields = problems.length > 0;
    if (row === undefined) {
      problems.push('基地、SKU 和月份的组合不在当前版本有效范围');
      if (months.size && !months.has(month))
        problems.push('月份可选 ' + [...months].sort().join('、'));
      if (!bases.has(base)) problems.push('请核对基地');
      if (!code) problems.push('请填写 SKU');
      else if (!codes.has(code) && pool.has(code))
        problems.push('SKU 在产品清单中，请核对本版参与范围');
      else if (!codes.has(code))
        problems.push(oldHint(code, base) || 'SKU 不在本版有效需求中，请核对产品池和编码');
    } else if (!row) problems.push('基地、SKU 和月份对应多条明细，请核对当前版本');
    const outside =
      !invalidFields &&
      row === undefined &&
      code &&
      pool.size > 0 &&
      !codes.has(code) &&
      !pool.has(code) &&
      months.has(month) &&
      (base === '全国' || scopes.has(JSON.stringify([month, base])));

    if (problems.length) {
      if (quantity === '') blank++;
      else if (!validQuantity) invalid++;
      else if (value === 0) zero++;
      else nonzero++;
      const issue = {
        行号: line,
        基地: base,
        SKU: code,
        月份: month,
        修正值原文: quantity,
        原因: problems.join('。') + '。',
      };
      issues.push(issue);
      if (outside) skipped.push(issue);
      else firstError ??= issue;
      continue;
    }
    const meta = {
      kind: row.base === '全国' ? 'national-sku' : 'base-sku',
      month: row.month,
      base: row.base,
      code: row.code,
      category: row.category,
      group: row.group,
      systemValue: row.systemDemand,
    };
    entries.push({ meta, value, reason });
  }
  if (!entries.length && !issues.length) throw Error('文件没有需求修正行。');
  if (!firstError && entries.length) {
    const nonzeroRows = skipped.filter((item) => Number(item.修正值原文) !== 0);
    const totals = new Map();
    for (const item of nonzeroRows) {
      const scope = displayMonth(item.月份) + ' ' + item.基地;
      totals.set(scope, (totals.get(scope) ?? new Decimal(0)).plus(item.修正值原文));
    }
    const impact = Array.from(totals, ([scope, total]) => scope + ' ' + total.toFixed() + ' 件');
    return { entries, issues: [], skipped, nonzero: nonzeroRows, impact };
  }
  const first = firstError ?? issues[0];
  const summary = `${firstError ? '' : '没有可导入的有效行。'}第${first.行号}行${first.原因} 共${entries.length + issues.length}行，需核对${issues.length}行（零值${zero}、非零${nonzero}、未填${blank}、数量无效${invalid}）。未应用任何修正。请核对后重新上传。`;
  return { entries: [], issues, summary };
}

export function createDemandAdjustmentUpload(react, { Upload, Dialog, parseCsv, downloadCsv }) {
  const h = react.createElement;
  const CalculationHelp = createCalculationHelp(react);
  function SkippedRows({ preview, download, onAcknowledge }) {
    const fields = ['行号', '基地', 'SKU', '月份', '修正值原文'];
    const { skipped, nonzero, impact, acknowledged } = preview;
    const [start, setStart] = react.useState(0);
    const size = 50;
    return h(
      'section',
      { className: 'mps-import-skipped', 'aria-label': '产品池外明细' },
      h(
        'div',
        { className: 'mps-import-actions' },
        h(
          'strong',
          null,
          `产品池外共 ${skipped.length} 行。零值 ${skipped.length - nonzero.length} 行将跳过，非零 ${nonzero.length} 行。`,
        ),
        h('button', { type: 'button', onClick: download }, '下载差异清单'),
      ),
      nonzero.length > 0 &&
        h(
          react.Fragment,
          null,
          h('div', null, '跳过的数量按月份和范围分列，全国与基地不相加。'),
          h(
            'div',
            { className: 'mps-import-impact' },
            impact.map((label) => h('span', { key: label }, label)),
          ),
          h(
            'details',
            null,
            h('summary', null, `查看非零明细（${nonzero.length} 行）`),
            nonzero.length > size &&
              h(
                'div',
                { className: 'mps-import-actions' },
                h(
                  'button',
                  { type: 'button', disabled: start === 0, onClick: () => setStart(start - size) },
                  '上一页',
                ),
                h(
                  'span',
                  { 'aria-live': 'polite' },
                  `第 ${start + 1}–${Math.min(nonzero.length, start + size)} 行，共 ${nonzero.length} 行`,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    disabled: start + size >= nonzero.length,
                    onClick: () => setStart(start + size),
                  },
                  '下一页',
                ),
              ),
            h(
              'div',
              { className: 'dc-table-scroll', tabIndex: 0, key: start },
              h(
                'table',
                { 'aria-label': '池外非零明细' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    fields.map((field) =>
                      h(
                        'th',
                        { key: field, scope: 'col' },
                        field === '修正值原文' ? '修正数量' : field,
                      ),
                    ),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  nonzero.slice(start, start + size).map((item) =>
                    h(
                      'tr',
                      { key: item.行号 },
                      fields.map((field) =>
                        h('td', { key: field }, displayMonthCell(field, item[field])),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
          h(
            'label',
            null,
            h('input', {
              type: 'checkbox',
              checked: acknowledged,
              onChange: (event) => onAcknowledge(event.target.checked),
            }),
            `我已核对，确认跳过 ${nonzero.length} 行池外非零需求`,
          ),
        ),
    );
  }
  return function DemandAdjustmentUpload({ draft, result, batch, update, table }) {
    const [preview, setPreview] = react.useState(null);
    const [error, setError] = react.useState('');
    const [differences, setDifferences] = react.useState([]);
    const [notice, setNotice] = react.useState('');
    const request = react.useRef();
    const current = react.useRef(draft.id);
    current.current = draft.id;
    react.useEffect(() => {
      setPreview(null);
      setError('');
      setNotice('');
      setDifferences([]);
      return () => {
        request.current?.abort();
      };
    }, [draft.id]);
    const read = async (file) => {
      const version = draft.id;
      request.current?.abort();
      const token = new AbortController();
      request.current = token;
      setPreview(null);
      setError('');
      setNotice('');
      setDifferences([]);
      try {
        const workbook = /\.xlsx$/i.test(file.name);
        if (!workbook && !/\.csv$/i.test(file.name))
          throw Error('需求修正只支持 .xlsx 或 .csv 文件。');
        if (workbook && file.size > 5 * 1024 * 1024)
          throw Error('工作簿超过5 MiB上限，请拆分文件后核对。');
        const bytes = await file.arrayBuffer();
        token.signal.throwIfAborted();
        const rows = [...result.rows, ...(result.referenceRows ?? [])];
        const records = workbook
          ? await runWorkbookTask(
              'demand',
              { bytes, columns, limit: mpsDemandImportLimit, month: draft.month },
              { signal: token.signal },
            )
          : parseCsv(demandCsvText(new Uint8Array(bytes)), columns, mpsDemandImportLimit, {
              validateQuantityPerRow: true,
            });
        if (token.signal.aborted || current.current !== version || request.current !== token)
          return;
        const checked = checkDemandImports(records, rows, draft.products, {
          templateMonth: workbook ? draft.month : null,
          rawProducts: draft.productRaw,
        });
        if (checked.issues.length) {
          setDifferences(checked.issues);
          setError(checked.summary);
          return;
        }
        setPreview({ version, ...checked, draft, result, acknowledged: false });
      } catch (failure) {
        if (!token.signal.aborted && current.current === version && request.current === token)
          setError(`${failure.message} 未应用任何修正。`);
      }
    };
    const needsAcknowledgment = preview?.nonzero.length > 0 && !preview.acknowledged;
    const downloadDifferences = (items) =>
      downloadCsv(draft.month + '-需求修正差异.csv', Object.keys(items[0]), items);
    const confirm = () => {
      if (needsAcknowledgment) return;
      try {
        if (preview.version !== draft.id || preview.draft !== draft || preview.result !== result)
          throw Error('评估版本或输入已变化，请重新上传核对。');
        update(applyDemandImports(draft, preview.entries));
        setNotice(
          `已导入${preview.entries.length}条对比数据，${preview.skipped.length ? '已跳过池外 ' + preview.skipped.length + ' 行，' : ''}最终预测未变。`,
        );
        setPreview(null);
      } catch (failure) {
        setError(failure.message);
      }
    };
    return h(
      react.Fragment,
      null,
      h(
        'div',
        { className: 'mps-import-action', role: 'group', 'aria-label': '需求修正' },
        !batch.active &&
          h(Upload, {
            label: '选择需求修正Excel或CSV',
            accept:
              '.xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv',
            text: '上传需求修正',
            read,
          }),
        h(
          CalculationHelp,
          { label: '上传说明与模板', title: '需求修正上传说明', icon: !batch.active },
          h(
            'p',
            null,
            `下载 Excel 模板，按六列填写后直接保存并上传 .xlsx，也可上传原 CSV。预览确认后生效。`,
          ),
          h(
            'p',
            null,
            `已预填本版有效基地、SKU 和评估月 ${displayMonth(draft.month)}。只填需修正的行，留空不改，填 0 会导入。跨月按 YYYY-MM 修改，SKU 保留前导零。`,
          ),
          h(
            'p',
            null,
            '基地可填“全国”或具体基地，含第四月库存参考。全国和基地分别对比，不做分摊。产品池外的零值行将跳过，非零行需确认后才跳过。',
          ),
          h(
            'p',
            null,
            `仅作对比时调整原因可留空。填写时可选${adjustmentReasons.join('、')}。选“其他”时须填写说明。`,
          ),
          h(
            'button',
            {
              className: 'mps-download',
              onClick: () =>
                downloadWorkbook('需求修正-模板.xlsx', [demandTemplate(draft.month, result.rows)]),
            },
            '下载模板',
          ),
        ),
      ),
      !preview &&
        error &&
        h(
          'p',
          { role: 'alert', className: 'mps-batch-feedback' },
          error,
          differences.length > 0 &&
            h(
              'button',
              {
                className: 'mps-download',
                onClick: () => downloadDifferences(differences),
              },
              '下载差异清单',
            ),
        ),
      notice && h('p', { role: 'status', className: 'mps-batch-feedback' }, notice),
      preview &&
        h(
          Dialog,
          {
            title: '确认需求修正上传',
            close: () => {
              setPreview(null);
              setError('');
            },
            footer: h(
              react.Fragment,
              null,
              h(
                'button',
                {
                  autoFocus: true,
                  onClick: () => {
                    setPreview(null);
                    setError('');
                  },
                },
                '取消上传',
              ),
              h(
                'button',
                { className: 'dc-primary', disabled: needsAcknowledgment, onClick: confirm },
                '确认应用修正',
              ),
            ),
          },
          h(
            'p',
            null,
            `${draft.name}，共${preview.entries.length}条，预览前50条，只更新对应范围的人工导入和预测偏差，不改变最终预测、手动调整或排产。`,
          ),
          preview.skipped.length > 0 &&
            h(SkippedRows, {
              preview,
              download: () => downloadDifferences(preview.skipped),
              onAcknowledge: (acknowledged) => setPreview({ ...preview, acknowledged }),
            }),
          table(
            '需求修正预览',
            ['基地', 'SKU', '月份', '系统需求', '人工导入', '调整原因及说明'],
            preview.entries
              .slice(0, 50)
              .map((entry) => [
                entry.meta.base,
                entry.meta.code,
                entry.meta.month,
                entry.meta.systemValue ?? '待补',
                entry.value,
                entry.reason,
              ]),
          ),
          error && h('p', { role: 'alert' }, error),
        ),
    );
  };
}
