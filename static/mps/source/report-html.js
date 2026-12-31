import { downloadFile } from './workbook.js';

const escape = (value) =>
  String(value ?? '—')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

function list(title, rows, line) {
  if (!rows.length) return '';
  const chunks = [];
  for (let start = 0; start < rows.length; start += 200) {
    const items = rows.slice(start, start + 200).map((row) => '<li>' + escape(line(row)) + '</li>');
    chunks.push(
      `<details><summary>${escape(title)} · ${start + 1}–${start + items.length} / ${rows.length}</summary><ol start="${start + 1}">${items.join('')}</ol></details>`,
    );
  }
  return chunks.join('');
}

export function downloadReport({
  board,
  externalGroups = [],
  draft,
  stamp,
  status,
  plan,
  reportRows,
  columns,
  reportStatus,
  anomalyIndex,
  anomalyKind,
  selectedAnomalies,
  issueCounts,
  issueKind,
  selectedIssues,
  causeGroups,
  causes,
}) {
  const pieces = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
  const quantity = (value) => {
    return value == null ? '—' : pieces.format(value);
  };
  const externalDetails = externalGroups
    .map((group) =>
      list(group.label, group.items, (item) =>
        Object.entries(item)
          .filter(([, value]) => value != null && value !== '')
          .map(([label, value]) => label + ' ' + value)
          .join('　'),
      ),
    )
    .join('');
  const title = escape(draft.month + ' 产销存与产能缺口 · ' + draft.name);
  const identity = (row) =>
    [row.month, row.base, row.category ?? row.productCategory, row.code, row.name]
      .filter(Boolean)
      .join(' / ');
  const counts = (groups) =>
    [...groups].map(([name, rows]) => escape(name) + ' ' + rows.length).join('　');
  const evidence = (row) =>
    [
      identity(row),
      row.kind,
      row.reason,
      row.tags && '来源标签 ' + row.tags,
      row.sourceMonth && '所属月 ' + row.sourceMonth,
      row.sourceTable && '源表 ' + row.sourceTable,
      row.sourceFields && '字段 ' + row.sourceFields,
      row.action && '核对处理 ' + row.action,
      row.causeGroupId && '上游原因组 ' + row.causeGroupId,
    ]
      .filter(Boolean)
      .join('　');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>
body{margin:0 auto;max-width:1240px;padding:16px;background:#f4f6f9;color:#1c2634;font:14px/1.65 system-ui,sans-serif;overflow-wrap:anywhere}
h1{font-size:22px}h2{font-size:17px}summary{cursor:pointer;padding:8px 0}
li{white-space:pre-wrap;border-bottom:1px solid #dce2e9;padding:6px 0}
article{background:white;padding:16px;margin:16px 0;border-radius:12px}
</style></head><body><h1>${title}</h1>
<p>${escape(stamp)} · ${escape(status)} · 整轮已评估 ${escape(plan.summary.evaluatedRows)}/${escape(plan.summary.totalRows)} 个单品月份${plan.partial ? ' · 待定单品已排除，完整范围总量未知' : ''}</p>
${board.outerHTML}
${externalDetails ? '<article><h2>外供需求明细</h2>' + externalDetails + '</article>' : ''}
<article><h2>滚动主计划与产销存 · 件</h2>
${list('基地 SKU 明细', reportRows, (row) => [identity(row), ...columns.map(({ label, read }) => label + ' ' + quantity(read(row))), reportStatus(row)].join('　'))}
</article>
<article><h2>问题分类与补充清单</h2>
<p>异常合计 ${anomalyIndex.rows.length} 个单品月份　${counts(Object.entries(anomalyIndex.groups))}</p>
${list(anomalyKind || '全部异常', selectedAnomalies, (row) => identity(row) + '　' + reportStatus(row))}
<p>${counts(issueCounts) || '当前筛选没有分类问题。'}</p>
${list('分类问题明细 · ' + (issueKind || '全部'), selectedIssues, evidence)}
${list('上游原因组', causeGroups, (row) => [row.id, row.month, row.category, ...row.causeIds].join('　'))}
${list('上游原因', causes, (row) => row.id + '　' + row.reason)}
</article></body></html>`;
  downloadFile(draft.month + '-产销存与产能缺口.html', 'text/html;charset=utf-8', html);
}
