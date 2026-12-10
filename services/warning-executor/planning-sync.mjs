import { createHash } from 'node:crypto';

const scalar = (value) =>
  Array.isArray(value) ? value.map((part) => part?.text ?? part).join('') : value;
const ident = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const short = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
const parseTime = (value) => (typeof value === 'number' ? value : Date.parse(value));
const cutoffTime = (value) => {
  const match = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2})?))?$/.exec(value);
  return match ? Date.parse(match[1] + 'T' + (match[2] ?? '00:00:00') + '+08:00') : NaN;
};

function recordToken(baseToken, tableId, eventId) {
  const hex = createHash('sha256')
    .update(JSON.stringify([baseToken, tableId, eventId]))
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function validatePlanningEvents(events) {
  if (
    !Array.isArray(events) ||
    events.length > 100 ||
    new Set(events.map((event) => event?.id)).size !== events.length
  ) {
    throw Error('GEA 台账同步批次无效');
  }
  if (
    events.some(
      (event) =>
        !/^alert-[a-f0-9-]{36}$/i.test(event?.id ?? '') ||
        !short(event.scope, 160) ||
        !short(event.scopeType, 40) ||
        !short(event.metricName, 160) ||
        !short(event.unit, 40) ||
        !short(event.range, 240) ||
        !short(event.cutoff, 120) ||
        !/^(?:预警|严重)$/.test(event.level) ||
        !Number.isFinite(event.value) ||
        !Number.isFinite(Date.parse(event.first)),
    )
  ) {
    throw Error('GEA 台账同步预警字段无效');
  }
  return events.map(
    ({ id, scope, scopeType, metricName, value, unit, level, cutoff, first, range }) => ({
      id,
      scope,
      scopeType,
      metricName,
      value,
      unit,
      level,
      cutoff,
      first,
      range,
    }),
  );
}

export function createPlanningSync(config, feishu) {
  if (!config) return null;
  const { baseToken, riskTableId, capture, progress } = config;
  if (
    !ident(baseToken) ||
    !/^tbl[A-Za-z0-9]+$/.test(riskTableId ?? '') ||
    (capture &&
      (!short(capture.ownerKey, 512) ||
        !Array.isArray(capture.taskIds) ||
        capture.taskIds.length === 0 ||
        !capture.taskIds.every(ident))) ||
    (progress &&
      (!/^tbl[A-Za-z0-9]+$/.test(progress.tableId ?? '') ||
        !/^rec[A-Za-z0-9]+$/.test(progress.recordId ?? '') ||
        !ident(progress.taskGuid) ||
        !short(progress.taskNumber, 128) ||
        !ident(progress.recipient?.username) ||
        !short(progress.recipient?.realname, 100) ||
        !short(progress.recipient?.workNo, 100)))
  ) {
    throw Error('GEA 计划管理台账配置无效');
  }
  const records = (tableId) => `apps/${baseToken}/tables/${tableId}/records`;
  async function findOne(tableId, field, value, fields) {
    const result = await feishu.planningBaseRequest(
      'POST',
      records(tableId) + '/search?page_size=2',
      {
        field_names: fields,
        filter: {
          conjunction: 'and',
          conditions: [{ field_name: field, operator: 'is', value: [value] }],
        },
      },
    );
    if (
      !Array.isArray(result?.items) ||
      result.has_more !== false ||
      result.items.length > 1 ||
      result.items.some((item) => scalar(item.fields?.[field]) !== value)
    ) {
      throw Error('GEA 计划管理台账编号不唯一或回执不完整');
    }
    return result.items[0];
  }
  return {
    accepts: (job) =>
      Boolean(capture && capture.ownerKey === job.ownerKey && capture.taskIds.includes(job.taskId)),
    async ingest(event) {
      const existing = await findOne(riskTableId, '预警实例编号', event.id, ['预警实例编号']);
      if (existing) return existing.record_id;
      const cutoff = cutoffTime(event.cutoff);
      const result = await feishu.planningBaseRequest(
        'POST',
        records(riskTableId) + '?client_token=' + recordToken(baseToken, riskTableId, event.id),
        {
          fields: {
            预警实例编号: event.id,
            风险标题: `${event.scope} · ${event.metricName}`,
            指标名称: event.metricName,
            风险来源: 'GEA 预警',
            业务范围: `${event.scopeType} · ${event.scope}`,
            首次预警时间: Date.parse(event.first),
            ...(Number.isFinite(cutoff) ? { 来源数据时间: cutoff } : {}),
            业务状态: '待核实',
            触发依据: `${event.level}，观测 ${event.value}${event.unit}，规则 ${event.range}，数据截止 ${event.cutoff}`,
            演示数据: true,
          },
        },
      );
      if (!/^rec[A-Za-z0-9]+$/.test(result?.record?.record_id ?? ''))
        throw Error('GEA 台账建单未取得有效回执');
      return result.record.record_id;
    },
    async syncProgress() {
      if (!progress) return;
      const resolved = await feishu.resolveEmployee(progress.recipient);
      if (resolved.name !== progress.recipient.realname) throw Error('GEA 进度同步归属不一致');
      const row = await findOne(progress.tableId, '任务编号', progress.taskNumber, [
        '任务编号',
        '演示数据',
        '执行人',
        '任务状态',
        '进度反馈',
        '进度更新时间',
      ]);
      const people = row?.fields?.['执行人'];
      if (
        row?.record_id !== progress.recordId ||
        row.fields['演示数据'] !== true ||
        !Array.isArray(people) ||
        people.length !== 1 ||
        people[0].id !== resolved.openId
      ) {
        throw Error('飞书台账任务与指定执行人不一致');
      }
      const { task, latest } = await feishu.readPlanningTask(
        progress.taskGuid,
        resolved.openId,
        '【个人联调进度】',
      );
      const state = scalar(row.fields['任务状态']);
      if (!['待接单', '处理中', '待复核'].includes(state)) return;
      const fields = {};
      const updatedAt = Number(latest?.updated_at);
      const previous = parseTime(row.fields['进度更新时间']);
      if (
        Number.isFinite(updatedAt) &&
        (!Number.isFinite(previous) || updatedAt > previous) &&
        scalar(row.fields['进度反馈']) !== latest.content
      ) {
        fields['进度反馈'] = latest.content;
        fields['进度更新时间'] = updatedAt;
      }
      if (task.completed_at !== '0' && state !== '待复核') fields['任务状态'] = '待复核';
      else if (latest && state === '待接单') fields['任务状态'] = '处理中';
      if (Object.keys(fields).length)
        await feishu.planningBaseRequest(
          'PUT',
          records(progress.tableId) + '/' + progress.recordId,
          { fields },
        );
    },
  };
}
