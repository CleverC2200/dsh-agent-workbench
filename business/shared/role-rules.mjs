import {
  warningMetricInfo,
  warningMetricNames,
  warningDetectionScopes,
} from './warning-metrics.mjs';

const product = ['品类', '基地', '品类*基地'];
const region = ['大区', '省区'];
const sales = ['品类', ...region];
const profiles = new Map();
function register(ids, scopes, period, rule, options = {}) {
  for (const row of ids)
    profiles.set((row >= 172 ? 'core-v0.4-row-' : 'core-v0.6-row-') + row, {
      row,
      scopes,
      period,
      rule,
      ...options,
    });
}
register([6], [...product, '分仓'], '本月累计', '健康 >95%，严重 <90%，其余预警');
register([7], product, '本月累计', '健康 >95%，严重 <90%，其余预警');
register([8], ['品类', '分仓'], '本月累计', '健康 >95%，严重 <90%，其余预警');
register([11], ['品类'], '昨日快照', '健康 ≥98%，严重 <96%，其余预警', {
  formula: '1 − 五基地货龄超过 60 天的库存量 ÷ 同范围当前库存',
});
register([12], product, '本月累计', '健康 >99%，严重 ≤95%，其余预警');
register([13], product, '当月发布累计', '健康 >80%，严重 ≤75%，其余预警');
register([14], sales, '本月累计', '健康 >92%，严重 ≤90%，其余预警');
register([15], sales, '当月发布累计', '健康 >70%，严重 ≤65%，其余预警');
register(
  [18],
  product,
  '当月发布累计',
  '高于时间进度减 3 个百分点为健康，低于或等于时间进度减 5 个百分点为严重，其余预警',
);
register([19], sales, '当月发布累计', profiles.get('core-v0.6-row-18').rule);
register([21], region, '昨日快照', '健康 <33 天，严重 >103 天，其余预警');
register([23, 30], region, '截至昨日的月累计', '健康 ≥100%，严重 <60%，其余预警');
register(
  [24],
  region,
  '近30天',
  '环比降幅超过 50% 或连续 15 天无动销为严重，降幅达到 20% 或连续 7 天无发货为预警',
);
register([26], sales, '昨日快照', '健康 <60 天，严重 ≥90 天，其余预警。达到 120 天提示熔断');
register([33, 38], region, '昨日快照', '健康 ≤0%，严重 >10%，其余预警');
register([46], product, '当日快照', '按库存差额绝对值判定，达到对应阈值即预警或严重', {
  custom: '件',
  absolute: true,
  formula: '当前库存总量 − 目标库存总量，保留正负号',
});
register(
  [48],
  product,
  '当日快照',
  '超过目标的 90% 且不超过 110% 为健康，超过 120% 为严重，其余预警',
);
register(
  [50],
  ['基地', '品类*基地', '分仓'],
  '昨日快照',
  '基地满 30 天预警、满 60 天严重。分仓满 60 天预警、满 90 天严重',
);
register(
  [51, 52, 59],
  product,
  '昨日快照',
  '货龄超过 60 天，不含第 60 天。达到对应阈值即预警或严重',
  { custom: '件' },
);
profiles.get('core-v0.6-row-52').custom = '%';
profiles.get('core-v0.6-row-59').custom = '个';
register(
  [56],
  ['品类*基地'],
  '当日快照',
  '缺口为 0 健康，正缺口小于未来 3 日排产量预警，达到或超过排产量严重',
);
register([57], ['分仓'], '当日快照', '回顾周转与目标周转之差超出 ±3 天预警，其余健康');
register([58], product, '当日快照', '回顾周转与目标周转之差超出 ±3 天预警，其余健康');
const netGap = '先按 SKU 剔除目标缺失或为零的记录，再汇总当前库存减目标库存，按净差额绝对值判级';
register([105], sales, '昨日快照', netGap, { custom: '箱', absolute: true });
register([106], ['品类', '分仓'], '当日快照', netGap, { custom: '件', absolute: true });
register(
  [130],
  ['品类'],
  '本月累计',
  '偏差绝对值不超过 10 个百分点为健康，达到 20 个百分点为严重，其余预警',
  { formula: '生产规划达成率 − 销售提报达成率' },
);
register(
  [156],
  product,
  '本月累计',
  '与 100% 相差不超过 3 个百分点为健康，超过 10 个百分点为严重，其余预警',
);
register([161], product, '昨日快照', '健康 <30 天，严重 ≥60 天，其余预警');
register(
  [172, 173],
  ['基地'],
  '昨日快照',
  '货龄含第 60 天。低于当日库存的 2% 健康，超过 4% 严重，其余预警',
);

export const roleProfile = (metric) => profiles.get(metric.recordId ?? metric.metricId);
export const additionalRoleMetrics = warningMetricNames.filter((name) =>
  roleProfile(warningMetricInfo(name)),
);
export function roleScopes(metric) {
  const profile = roleProfile(metric);
  if (profile?.row === 11) return profile.scopes;
  const original = warningDetectionScopes(metric);
  return profile ? original.filter((axis) => profile.scopes.includes(axis)) : original;
}

export function checkThresholds(metric, thresholds) {
  const profile = roleProfile(metric);
  if (!profile?.custom) return thresholds === undefined ? {} : { error: '该指标使用固定规则' };
  const value = {};
  for (const key of ['warning', 'severe']) {
    const v = thresholds?.[key];
    const n =
      typeof v === 'number'
        ? v
        : typeof v === 'string' && /^(?:\d+\.?\d*|\.\d+)$/.test(v)
          ? Number(v)
          : NaN;
    const unit = profile.custom;
    const kind = key === 'warning' ? '预警' : '严重';
    if (
      !Number.isFinite(n) ||
      n <= 0 ||
      n > Number.MAX_SAFE_INTEGER ||
      (unit === '%' && n > 100) ||
      (unit === '个' && !Number.isInteger(n))
    )
      return {
        key,
        error:
          '请填写' +
          kind +
          '阈值，' +
          (unit === '%' ? '应大于 0 且不超过 100%' : unit === '个' ? '应为正整数' : '应为正数'),
      };
    value[key] = n;
  }
  if (value.severe <= value.warning) return { key: 'severe', error: '严重阈值须大于预警阈值' };
  return { value };
}
