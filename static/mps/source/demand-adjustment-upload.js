import { applyDemandImports, demandImportKey, demandImportTargets } from './demand-comparison.js';
import { adjustmentReasons } from './local-draft.js';
import { createCalculationHelp } from './calculation-help.js';

const columns = ['基地', 'SKU', '月份', '修正数量', '调整原因', '说明'];

function decodeDemandCsv(bytes) {
  const startsWith = (...prefix) => prefix.every((value, index) => bytes[index] === value);
  if (startsWith(0x50, 0x4b, 3, 4) || startsWith(0xd0, 0xcf, 0x11, 0xe0))
    throw Error('不能直接上传 Excel 工作簿，请另存为 CSV UTF-8（逗号分隔）。');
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

export function createDemandAdjustmentUpload(react, { Upload, Dialog, parseCsv, downloadCsv }) {
  const h = react.createElement;
  const CalculationHelp = createCalculationHelp(react);
  return function DemandAdjustmentUpload({ draft, result, batch, update, table }) {
    const [preview, setPreview] = react.useState(null);
    const [error, setError] = react.useState('');
    const [notice, setNotice] = react.useState('');
    const request = react.useRef(0);
    const current = react.useRef(draft.id);
    current.current = draft.id;
    react.useEffect(() => {
      setPreview(null);
      setError('');
      setNotice('');
      return () => {
        request.current++;
      };
    }, [draft.id]);
    const read = async (file) => {
      const version = draft.id;
      const token = ++request.current;
      setPreview(null);
      setError('');
      setNotice('');
      try {
        const text = demandCsvText(new Uint8Array(await file.arrayBuffer()));
        if (current.current !== version || request.current !== token) return;
        const rows = [...result.rows, ...(result.referenceRows ?? [])];
        const available = demandImportTargets(rows);
        const months = new Set(rows.map((row) => row.month));
        const records = parseCsv(text, columns, available.size);
        if (!records.length) throw Error('文件没有需求修正行。');
        const seen = new Set();
        const entries = records.map((record, index) => {
          const prefix = `第${index + 2}行`;
          const key = demandImportKey({
            base: record['基地'],
            code: record.SKU,
            month: record['月份'],
          });
          const row = available.get(key);
          if (row === undefined) {
            const hint =
              months.size && !months.has(record['月份'])
                ? `月份可选 ${[...months].sort().join('、')}。`
                : '';
            throw Error(`${prefix}基地、SKU 和月份的组合不在当前版本有效范围。${hint}`);
          }
          if (!row) throw Error(`${prefix}基地、SKU 和月份对应多条明细，请核对当前版本。`);
          const value = Number(record['修正数量']);
          if (
            !record['修正数量'] ||
            !Number.isFinite(value) ||
            value < 0 ||
            value > Number.MAX_SAFE_INTEGER
          )
            throw Error(`${prefix}修正数量须为安全范围内的非负有限数。`);
          if (record['调整原因'] && !adjustmentReasons.includes(record['调整原因']))
            throw Error(`${prefix}请选择一种合法调整原因：${adjustmentReasons.join('、')}。`);
          if (record['调整原因'] === '其他' && !record['说明'])
            throw Error(`${prefix}其他原因必须填写说明。`);
          const reason =
            record['调整原因'] === '其他'
              ? `其他：${record['说明']}`
              : [record['调整原因'], record['说明']].filter(Boolean).join('：');
          if (reason.length > 1000) throw Error(`${prefix}调整原因及说明不得超过1000字。`);
          const meta = {
            kind: row.base === '全国' ? 'national-sku' : 'base-sku',
            month: row.month,
            base: row.base,
            code: row.code,
            category: row.category,
            group: row.group,
            systemValue: row.systemDemand,
          };
          if (seen.has(key)) throw Error(`${prefix}基地SKU月份重复。`);
          seen.add(key);
          return {
            meta,
            value,
            reason,
          };
        });
        setPreview({ version, entries, draft, result });
      } catch (failure) {
        if (current.current === version && request.current === token)
          setError(`${failure.message} 未应用任何修正。`);
      }
    };
    const confirm = () => {
      try {
        if (preview.version !== draft.id || preview.draft !== draft || preview.result !== result)
          throw Error('评估版本或输入已变化，请重新上传核对。');
        update(applyDemandImports(draft, preview.entries));
        setNotice(`已导入${preview.entries.length}条对比数据，最终预测未变。`);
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
        !batch.active && h(Upload, { label: '选择需求修正CSV', text: '上传需求修正', read }),
        h(
          CalculationHelp,
          { label: '上传说明与模板', title: '需求修正上传说明', icon: !batch.active },
          h('p', null, '请按模板六列顺序另存为 CSV UTF-8（逗号分隔），预览确认后生效。'),
          h(
            'p',
            null,
            '基地可填“全国”或具体基地，含第四月库存参考。全国和基地分别对比，不做分摊。',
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
              onClick: () => downloadCsv('需求修正-模板.csv', columns, []),
            },
            '下载模板',
          ),
        ),
      ),
      !preview && error && h('p', { role: 'alert', className: 'mps-batch-feedback' }, error),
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
              h('button', { className: 'dc-primary', onClick: confirm }, '确认应用修正'),
            ),
          },
          h(
            'p',
            null,
            `${draft.name}，共${preview.entries.length}条，预览前50条，只更新对应范围的人工导入和预测偏差，不改变最终预测、手动调整或排产。`,
          ),
          table(
            '需求修正预览',
            ['基地', 'SKU', '月份', '系统需求', '人工导入', '调整原因及说明'],
            preview.entries
              .slice(0, 50)
              .map((entry) => [
                entry.meta.base,
                entry.meta.code,
                entry.meta.month,
                entry.previous ?? '待补',
                entry.value,
                entry.reason,
              ]),
          ),
          error && h('p', { role: 'alert' }, error),
        ),
    );
  };
}
