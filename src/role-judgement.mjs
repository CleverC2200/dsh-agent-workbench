import { roleProfile, checkThresholds } from '../business/shared/role-rules.mjs';
const missing = (message) => ({
  level: '暂无数据',
  missingReason: message,
  targetValue: null,
  targetOperator: null,
});
const judge = (healthy, severe, targetOperator, targetValue, analysis = null) => ({
  level: severe ? '严重' : healthy ? '健康' : '预警',
  targetOperator,
  targetValue,
  analysis,
  missingReason: null,
});
export function rolePeriod(profile, date) {
  const offset = (days) => new Date(Date.parse(date) - days * 86400000).toISOString().slice(0, 10);
  const yesterday = offset(1);
  switch (profile.period) {
    case '当日快照':
      return [date, date];
    case '昨日快照':
      return [yesterday, yesterday];
    case '近30天':
      return [offset(30), yesterday];
    case '截至昨日的月累计':
      return [yesterday.slice(0, 8) + '01', yesterday];
    default:
      return [date.slice(0, 8) + '01', yesterday];
  }
}
export function roleRuleText(m) {
  const p = roleProfile(m);
  if (!p.custom) return p.rule;
  return (
    p.rule +
    '。预警 ≥' +
    m.thresholds.warning +
    p.custom +
    '，严重 ≥' +
    m.thresholds.severe +
    p.custom
  );
}
export function judgeRole(m, fact, date) {
  const p = roleProfile(m);
  const v = fact.value;
  if (v === null && fact.reason?.trim()) return missing(fact.reason);
  if (!Number.isFinite(v)) throw Error('缺少有效指标值');
  if (p.custom) {
    const { value: lines } = checkThresholds(m, m.thresholds);
    if (!lines) throw Error('阈值无效');
    if (
      !p.absolute &&
      (v < 0 || (p.custom === '%' && v > 100) || (p.custom === '个' && !Number.isInteger(v)))
    )
      return missing('指标超出可判定范围');
    const x = p.absolute ? Math.abs(v) : v;
    return judge(
      x < lines.warning,
      x >= lines.severe,
      p.absolute ? '区间内' : '<',
      p.absolute ? [-lines.warning, lines.warning] : lines.warning,
    );
  }
  switch (p.row) {
    case 6:
    case 7:
    case 8:
      return judge(v > 95, v < 90, '>', 95);
    case 11:
      return judge(v >= 98, v < 96, '≥', 98);
    case 12:
      return judge(v > 99, v <= 95, '>', 99);
    case 13:
      return judge(v > 80, v <= 75, '>', 80);
    case 14:
      return judge(v > 92, v <= 90, '>', 92);
    case 15:
      return judge(v > 70, v <= 65, '>', 70);
    case 18:
    case 19: {
      const day = new Date(date);
      const days = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate();
      const progress = (100 * (day.getUTCDate() - 1)) / days;
      return judge(
        v > progress - 3,
        v <= progress - 5,
        '>',
        progress - 3,
        '时间进度 ' + Number(progress.toFixed(2)) + '%',
      );
    }
    case 21:
      return judge(v < 33, v > 103, '<', 33);
    case 23:
    case 30:
      return judge(v >= 100, v < 60, '≥', 100);
    case 24: {
      const { idleDays, change } = fact;
      if (!Number.isInteger(idleDays) || idleDays < 0) return missing('缺连续无动销天数');
      const analysis =
        '连续无发货 ' +
        idleDays +
        ' 天' +
        (Number.isFinite(change) ? '，环比 ' + Number(change.toFixed(2)) + '%' : '');
      if (idleDays >= 15 || change < -50) return judge(false, true, null, null, analysis);
      if (idleDays >= 7 || change <= -20) return judge(false, false, null, null, analysis);
      if (!Number.isFinite(change)) return missing('缺少前期日均动销量或分母为零');
      if (change > 20)
        return missing(
          '日均动销 ' +
            Number(v.toFixed(2)) +
            m.unit +
            '，' +
            analysis +
            '。增幅超过 20%，指标库未定义该区间风险',
        );
      return judge(true, false, null, null, analysis);
    }
    case 26:
      return judge(v < 60, v >= 90, '<', 60, v >= 120 ? '已达 120 天熔断线，请核查库存' : null);
    case 33:
    case 38:
      return judge(v <= 0, v > 10, '≤', 0);
    case 48: {
      const target = fact.total;
      if (!Number.isFinite(target) || target <= 0) return missing('缺少有效目标周转天数');
      return judge(
        v * 10 > target * 9 && v * 10 <= target * 11,
        v * 10 > target * 12,
        '左开右闭',
        [(target * 9) / 10, (target * 11) / 10],
        '目标周转 ' + Number(target.toFixed(2)) + ' 天',
      );
    }
    case 50:
    case 161: {
      const branch = m.dimensions.includes('分仓');
      return judge(v < (branch ? 60 : 30), v >= (branch ? 90 : 60), '<', branch ? 60 : 30);
    }
    case 56:
      if (v === 0) return judge(true, false, '=', 0);
      if (v < 0 || !Number.isFinite(fact.total) || fact.total < 0)
        return missing('缺口或未来 3 天排产量无法核实');
      return judge(false, v >= fact.total, '=', 0, '未来 3 天排产合计 ' + fact.total + ' 件');
    case 57:
    case 58:
      return judge(Math.abs(v) <= 3, false, '闭区间', [-3, 3]);
    case 130:
      return judge(Math.abs(v) <= 10, Math.abs(v) >= 20, '闭区间', [-10, 10]);
    case 156:
      return judge(Math.abs(v - 100) <= 3, Math.abs(v - 100) > 10, '闭区间', [97, 103]);
    case 172:
      return judge(v < 2, v > 4, '<', 2);
    case 173: {
      if (!Number.isFinite(fact.total) || fact.total <= 0 || v < 0 || v > fact.total)
        return missing('当前库存量无效或超龄库存超出总量');
      return judge(
        v * 100 < fact.total * 2,
        v * 100 > fact.total * 4,
        '<',
        (fact.total * 2) / 100,
        '当日库存 ' + fact.total + ' 件',
      );
    }
    default:
      throw Error('缺少可验证的判级规则');
  }
}
