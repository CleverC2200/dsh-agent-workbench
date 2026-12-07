export function isInventoryTransportFailure(error) {
  const failure = error?.failure ?? error?.error;
  const cause = error?.code === 'GEA_SQL_DISPLAY_ERROR' ? error.cause : error;
  const code = failure?.reasonCode ?? failure?.code ?? cause?.errorCode ?? cause?.code;
  if (code) return ['GEA_SQL_QUERY_TIMEOUT', 'QUERY_TIMEOUT', 'GEA_SQL_UNAVAILABLE'].includes(code);
  return /^(?:GEA_SQL_QUERY_TIMEOUT|GEA_SQL_UNAVAILABLE|GEA SQL 查询超时|GEA SQL 查询服务暂时不可用)$/.test(
    cause?.message ?? '',
  );
}

export const DATA_PERMISSION_MESSAGE = '当前账号暂无数据权限';
export function sqlQueryError(cause) {
  if (cause?.name === 'AbortError') return cause;
  if (cause?.code === 'GEA_SQL_DISPLAY_ERROR') return cause;
  const code = [cause?.code, cause?.errorCode, cause?.failure?.reasonCode]
    .filter(Boolean)
    .join(' ');
  const message = String(cause?.message ?? '');
  const denied =
    /(?:ROW_SCOPE_DENIED|GEA_SQL_PERMISSION_DENIED|当前账号暂无数据权限|DATA_PERMISSION_DENIED|RETURN_PERMISSION_DENIED|NO_RETURN_COLUMN_ALLOWED|ACCESS_DENIED)/.test(
      code + ' ' + message,
    );
  const expired =
    /(?:SESSION_(?:EXPIRED|REJECTED|NOT_FOUND|MAX_LIFETIME_EXCEEDED)|会话已失效)/.test(
      code + ' ' + message,
    );
  const tenantDatasetDisabled =
    /AUTHORIZATION_REWRITE/.test(code + ' ' + message) &&
    /数据表不在当前租户启用数据集范围内|当前租户(?:尚未|未)启用此数据集/.test(message);
  const unavailable = /(?:RESOURCE_NOT_IN_DATASET|RESOURCE_NOT_PUBLISHED|FIELD_NOT_PUBLISHED)/.test(
    code + ' ' + message,
  );
  const connectionBusy = /(?:DATABASE_UNAVAILABLE|GEA_SQL_CONNECTION_BUSY|数据连接暂时繁忙)/.test(
    code + ' ' + message,
  );
  const error = new Error(
    denied
      ? DATA_PERMISSION_MESSAGE
      : connectionBusy
        ? '数据连接暂时繁忙，请稍后刷新'
        : expired
          ? '数据会话已失效，请刷新页面重试'
          : tenantDatasetDisabled
            ? '当前租户尚未启用此数据集，请联系管理员启用；暂时无法读取，不能判断数据是否为空。'
            : unavailable
              ? '当前环境所需数据源或字段尚未发布或授权，请联系管理员核对；暂时无法读取，不能判断数据是否为空。'
              : '数据读取失败，请刷新重试；若仍失败，请查看接口错误详情',
    { cause },
  );
  error.code = 'GEA_SQL_DISPLAY_ERROR';
  return error;
}
export function queryErrorText(value) {
  const text = value instanceof Error ? value.message : value;
  return typeof text === 'string' && text.includes(DATA_PERMISSION_MESSAGE)
    ? DATA_PERMISSION_MESSAGE
    : text;
}

export function sqlReportCopy(value) {
  if (typeof value === 'string') return queryErrorText(value);
  if (Array.isArray(value)) return value.map(sqlReportCopy);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, sqlReportCopy(item)]),
    );
  return value;
}
