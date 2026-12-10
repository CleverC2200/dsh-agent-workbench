import { createHash } from 'node:crypto';

export const planningDailyHandler = 'geaPlanningDailyReportHandler';
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const timestamp = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const text = (value) => typeof value === 'string' && !!value.trim();
const shanghai = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  dateStyle: 'short',
  timeStyle: 'short',
});
const formatTime = (value) => shanghai.format(new Date(value));
const progressPrefix = '【个人联调进度】';

export function createPlanningDailyReport(config, feishu) {
  if (!config) return null;
  const { jobId, reportId, recipient, taskGuid, warning, expiresAt } = config;
  if (
    !Number.isSafeInteger(jobId) ||
    jobId <= 0 ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(reportId || '') ||
    !text(recipient?.username) ||
    !text(recipient?.workNo) ||
    !text(recipient?.realname) ||
    !guid.test(taskGuid || '') ||
    !timestamp(expiresAt) ||
    !text(warning?.object) ||
    !text(warning?.metric) ||
    ![warning.observedPct, warning.recoveryAbovePct].every(
      (pct) => Number.isFinite(pct) && pct >= 0 && pct <= 100,
    ) ||
    warning.observedPct > warning.recoveryAbovePct ||
    !Number.isSafeInteger(warning.unfilledUnits) ||
    warning.unfilledUnits < 0 ||
    !timestamp(warning.detectedAt) ||
    !timestamp(warning.dataAsOf) ||
    Date.parse(warning.dataAsOf) > Date.parse(warning.detectedAt)
  ) {
    throw Error('GEA 个人计划日报配置无效');
  }
  const binding = createHash('sha256')
    .update(JSON.stringify([jobId, reportId, recipient, taskGuid, warning, expiresAt]))
    .digest('hex');
  async function readInputs() {
    if (Date.now() >= Date.parse(expiresAt)) throw Error('GEA 个人日报试点已过发送期限');
    const resolved = await feishu.resolveEmployee(recipient);
    if (resolved.name !== recipient.realname) throw Error('GEA 个人日报收件人姓名与绑定身份不一致');
    const progress = await feishu.readPlanningTask(taskGuid, resolved.openId, progressPrefix);
    return { resolved, ...progress };
  }
  return {
    binding,
    matches: (job) =>
      job.executorHandler === planningDailyHandler &&
      job.jobId === jobId &&
      job.executorParams === reportId,
    async preflight() {
      const { latest } = await readInputs();
      return {
        recipientVerified: true,
        taskReadVerified: true,
        hasProgress: Boolean(latest),
      };
    },
    async run(logDateTime) {
      const { resolved, task, latest } = await readInputs();
      const taskStatus =
        task.completed_at === '0'
          ? latest
            ? '处理中'
            : '待反馈'
          : '飞书任务已完成，业务结果待复核';
      const lines = [
        '调度时间 ' + formatTime(logDateTime) + '（北京时间）',
        'GEA 历史预警 ' +
          formatTime(warning.detectedAt) +
          '，数据截止 ' +
          formatTime(warning.dataAsOf),
        warning.object + ' · ' + warning.metric + ' ' + warning.observedPct.toFixed(2) + '%',
        '恢复条件 >' +
          warning.recoveryAbovePct +
          '%，当次未满足 ' +
          warning.unfilledUnits.toLocaleString('zh-CN') +
          ' 件',
        '业务风险待核实。需对照最新同口径指标及未满足量，由负责人核验恢复。',
        '飞书处置 ' + taskStatus + ' · ' + recipient.realname,
        latest
          ? formatTime(Number(latest.updated_at)) +
            ' · ' +
            latest.content.slice(progressPrefix.length, 600)
          : '截至本次生成，尚未读取到本人进度反馈。',
      ];
      if (task.due?.timestamp && task.due.timestamp !== '0') {
        const due = formatTime(Number(task.due.timestamp));
        lines.push('任务截止 ' + (task.due.is_all_day ? due.slice(0, 10) : due));
      }
      const card = {
        header: { title: { tag: 'plain_text', content: '【个人联调】GEA 计划日报' } },
        elements: [
          { tag: 'div', text: { tag: 'plain_text', content: lines.join('\n') } },
          {
            tag: 'action',
            actions: [
              {
                tag: 'button',
                text: { tag: 'plain_text', content: '打开飞书任务' },
                url: 'https://applink.feishu.cn/client/todo/detail?guid=' + taskGuid,
              },
            ],
          },
        ],
      };
      const uuid = createHash('sha256')
        .update(
          JSON.stringify([planningDailyHandler, reportId, formatTime(logDateTime).slice(0, 10)]),
        )
        .digest('hex')
        .slice(0, 32);
      return feishu.send({
        ownerKey: JSON.stringify([planningDailyHandler, recipient.username, recipient.workNo]),
        expectedOpenId: resolved.openId,
        person: recipient,
        uuid,
        card,
      });
    },
  };
}
