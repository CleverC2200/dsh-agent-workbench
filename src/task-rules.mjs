export function usesThreeDayPlan(task) {
  return (
    task.metric === '未开订单缺货量' &&
    /缺口量\s*≥\s*未来\s*[3三]\s*日排产量/.test(task.description) &&
    /无排产单时，排产按\s*0\s*件/.test(task.description)
  );
}

export function checkThreeDayPlan(row) {
  const { value: gap, rule, plan } = row;
  if (!Number.isFinite(gap) || gap < 0 || row.unit !== '件' || rule?.sourceType !== 'task')
    throw Error('缺口量或三日排产规则无效');
  if (rule.healthy !== 0 || rule.healthyOperator !== 'lte') throw Error('仅零缺口可判为健康');
  const { unmappedRemaining = 0 } = row;
  if (!Number.isFinite(unmappedRemaining) || unmappedRemaining < 0)
    throw Error('待映射的剩余需求量无效');
  if (!gap && !unmappedRemaining) return;
  const upper = gap + unmappedRemaining;
  if (!Number.isFinite(upper)) throw Error('缺口上限无效');
  const date = String(row.cutoff).slice(0, 10);
  const start = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== date)
    throw Error('无法确认排产起始日期');
  const dates = [1, 2, 3].map((n) => new Date(start + n * 86400000).toISOString().slice(0, 10));
  const { baseDays, verifiedQty, unresolved, hasOrders } = plan ?? {};
  const valid =
    Array.isArray(baseDays) &&
    baseDays.every((d) => dates.includes(d)) &&
    new Set(baseDays).size === baseDays.length &&
    Number.isSafeInteger(unresolved) &&
    unresolved >= 0 &&
    typeof hasOrders === 'boolean' &&
    Number.isFinite(verifiedQty) &&
    verifiedQty >= 0 &&
    (hasOrders ? baseDays.length > 0 : verifiedQty === 0 && unresolved === 0);
  const complete = valid && baseDays.length === 3 && unresolved === 0;
  const uncertain =
    unmappedRemaining > 0 && (!gap || (valid && gap < verifiedQty && verifiedQty <= upper));
  if (uncertain || (!complete && !(valid && verifiedQty > upper))) {
    const reason = uncertain
      ? '待映射需求 ' + unmappedRemaining + ' 件，缺口范围跨越风险线'
      : !valid
        ? '缺少可核实的三日排产依据'
        : [
            ...dates.filter((d) => !baseDays.includes(d)).map((d) => d + ' 基地无排产数据'),
            unresolved ? unresolved + ' 组排产单待核实' : '',
          ]
            .filter(Boolean)
            .join('，');
    const message = '缺口 ' + gap + ' 件，' + reason + '，无法判定覆盖。';
    Object.assign(row, {
      shortage: gap,
      value: null,
      status: '暂无数据',
      dataStatus: 'queried-null',
      missingReason: message,
      analysis: message,
      evidence: message,
    });
    return;
  }
  if (unmappedRemaining > 0)
    row.evidence +=
      ' 已映射缺口 ' + gap + ' 件，另有待映射需求 ' + unmappedRemaining + ' 件，风险等级不受影响。';
  if (complete) {
    rule.severe = verifiedQty;
    rule.severeOperator = 'gte';
    delete rule.verifiedPlanMinimum;
  } else {
    rule.severe = null;
    delete rule.severeOperator;
    rule.verifiedPlanMinimum = verifiedQty;
  }
}

export function permitsNullHealthy(description = '') {
  const normalized = String(description).replace(
    /((?:空值|NULL|null)(?:时|的情况下))[，,]\s*(?:该对象|该指标|该项)?(?=\s*(?:算|视为|按|判为|作为))/g,
    '$1',
  );
  return normalized
    .split(/[，,。；;\n]/)
    .some(
      (clause) =>
        /(?:空值|NULL|null).{0,12}(?:算|视为|按|判为|作为).{0,4}(?:正常|健康)/.test(clause) &&
        !/(?:不|未|勿|禁|非|无权|拒绝).{0,15}(?:正常|健康)/.test(clause),
    );
}
export function validateTaskRule(row, task, nullPolicyText) {
  const r = row.rule;
  if (r?.sourceType !== 'task') return false;
  const description = String(task.description || '');
  const original = typeof r.taskQuote === 'string' ? r.taskQuote : '';
  const wrapper = `指标：${task.metric}；检测范围：${task.scope}；任务说明：`;
  let quote = original;
  if (quote === wrapper + description) quote = description;
  const suffix = '空值处理补充：' + nullPolicyText;
  if (nullPolicyText && !description.includes(quote) && quote.endsWith(suffix)) {
    quote = quote
      .slice(0, -suffix.length)
      .trimEnd()
      .replace(/[。；;]$/, '')
      .trimEnd();
    for (const prefix of [wrapper, '任务说明：']) {
      if (quote.startsWith(prefix)) {
        quote = quote.slice(prefix.length).trim();
        break;
      }
    }
  }
  if (!quote || !description.includes(quote)) throw Error('任务规则缺少原文依据');
  if (quote !== original) {
    r.originalTaskQuote = original;
    r.taskQuote = quote;
  }
  r.source = '任务自定义：' + r.taskQuote;
  r.id = 'task:' + task.id;
  r.version = '任务执行快照';
  let healthy;
  if (row.value === null) {
    if (
      !permitsNullHealthy(task.description) ||
      r.nullPolicy !== 'healthy' ||
      row.dataStatus !== 'queried-null'
    )
      throw Error('仅明确指定空值正常且查询成功返回空值时可判定正常');
    if (row.status !== '健康') throw Error('空值应按任务规则判为健康');
    row.analysis = [row.analysis, '空值按任务规则视为正常（非实测正常值）']
      .filter(Boolean)
      .join('；');
    return true;
  }
  if (!Number.isFinite(row.value)) throw Error('指标值无效，缺失字段不等于查询空值');
  if (r.kind === 'range') {
    if (!Number.isFinite(r.min) || !Number.isFinite(r.max) || r.min > r.max)
      throw Error('任务正常区间无效');
    healthy = row.value >= r.min && row.value <= r.max;
  } else {
    if (!Number.isFinite(r.healthy) || !['gt', 'gte', 'lt', 'lte'].includes(r.healthyOperator))
      throw Error('任务阈值或比较符无效');
    healthy = {
      gt: row.value > r.healthy,
      gte: row.value >= r.healthy,
      lt: row.value < r.healthy,
      lte: row.value <= r.healthy,
    }[r.healthyOperator];
  }

  let status = healthy ? '健康' : '预警';
  if (r.severe != null) {
    if (
      !Number.isFinite(r.severe) ||
      !['higher', 'lower'].includes(r.direction) ||
      r.kind === 'range'
    )
      throw Error('任务严重等级规则不完整');
    const operator = r.severeOperator ?? (r.direction === 'higher' ? 'lt' : 'gt');
    const allowed = r.direction === 'higher' ? ['lt', 'lte'] : ['gt', 'gte'];
    if (!allowed.includes(operator)) throw Error('任务严重阈值比较方向不一致');
    const beyond = r.direction === 'higher' ? row.value < r.severe : row.value > r.severe;
    const boundary = row.value === r.severe && (operator === 'lte' || operator === 'gte');
    if (!healthy && (beyond || boundary)) status = '严重';
  }
  if (row.status !== status) throw Error('AI风险状态与任务规则不一致');
  return true;
}
export function displayRule(r, unit = '') {
  if (
    (r.verifiedPlanMinimum > 0 || (r.severe === 0 && r.severeOperator === 'gte')) &&
    r.direction === 'lower' &&
    r.healthy === 0 &&
    r.taskQuote?.includes('排产')
  )
    return '缺口为 0 时健康；正缺口小于三日排产量时预警，达到或超过时严重';
  const severeSign =
    { gte: '≥', lte: '≤', gt: '>', lt: '<' }[r.severeOperator] ??
    (r.direction === 'higher' ? '<' : '>');
  if (r.nullPolicy === 'healthy' && r.kind !== 'range' && !Number.isFinite(r.healthy))
    return '查询成功返回空值按任务规则正常（非实测达标）';
  if (r.kind === 'range') return `正常区间 ${r.min}—${r.max}${unit}；区间外预警`;
  return (
    `健康 ${{ gt: '>', gte: '≥', lt: '<', lte: '≤' }[r.healthyOperator]} ${r.healthy}${unit}` +
    (r.severe == null ? '；未设置严重阈值' : `；严重${severeSign}${r.severe}${unit}`)
  );
}
export const displayValue = (value, unit = '') =>
  value === null ? '空值（按任务规则正常）' : `${value}${unit}`;
