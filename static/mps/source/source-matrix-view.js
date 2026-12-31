import { readMasterPage } from './master-data.js';
import { oldCategoryLookup } from './source-matrix.js';
import { readFailure } from './mps-read.js';

const empty = oldCategoryLookup([]);

export function useOldCategories(react, enabled, scope, transfers) {
  const [result, setResult] = react.useState(null);
  const shared = react.useMemo(() => transfers && oldCategoryLookup(transfers), [transfers]);
  const loaded = result?.scope === scope ? result : null;
  react.useEffect(() => {
    const controller = new AbortController();
    const events = ['gea-session-changing', 'gea-identity-changed', 'pagehide'];
    const invalidate = () => {
      controller.abort();
      setResult({ scope, ...empty, error: '数据会话已变更，请重新连接页面。' });
    };
    events.forEach((event) => window.addEventListener(event, invalidate));
    if (enabled && !loaded && !shared)
      readMasterPage('transfers', null, 0, controller.signal, { complete: true })
        .then(({ rows }) => {
          if (!controller.signal.aborted) setResult({ scope, ...oldCategoryLookup(rows) });
        })
        .catch((error) => {
          if (!controller.signal.aborted)
            setResult({ scope, ...empty, error: readFailure(error).text });
        });
    return () => {
      controller.abort();
      events.forEach((event) => window.removeEventListener(event, invalidate));
    };
  }, [enabled, scope, loaded, shared]);
  if (!enabled) return empty;
  return loaded ?? shared ?? { ...empty, pending: true };
}

export function renderSourceMatrix(h, title, matrix) {
  const label = title + '老大类与基地件数';
  const line = ([category, ...values]) =>
    h(
      'tr',
      { key: category },
      h('th', { scope: 'row' }, category),
      values.map((value, index) => h('td', { key: index }, value)),
    );
  return h(
    'div',
    { className: 'dc-matrix', tabIndex: 0, role: 'region', 'aria-label': '老大类与基地件数滚动区' },
    h(
      'table',
      { 'aria-label': label },
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          matrix.columns.map((column, index) =>
            h('th', { key: column, scope: 'col' }, index ? column : '老大类（件）'),
          ),
        ),
      ),
      h('tbody', {}, matrix.rows.slice(0, -1).map(line)),
      h('tfoot', {}, line(matrix.rows.at(-1))),
    ),
  );
}
