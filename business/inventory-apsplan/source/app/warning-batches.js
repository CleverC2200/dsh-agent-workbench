import { notificationState } from './warning-receipt.js';
import { warningTime, warningTimestamp } from './warning-time.js';

export const outcomes = ['发送成功', '最终失败', '待核实', '发送中'];
const stages = {
  发送失败: 1,
  未发送: 1,
  待核实: 2,
  发送待核实: 2,
  '发送中，待核实': 2,
  待发送: 3,
  发送中: 3,
};
function stage(job) {
  const status = notificationState(job);
  if (status === '未发送' && /已有更新的检测批次|待发超过一小时/.test(job.reason)) return null;
  if (status === '已发送') return job.messageId ? 0 : 2;
  if (/取消|无需/.test(status)) return null;
  if (job.messageId) return 2;
  return stages[status];
}
export function batchesFor(logs, events, tasks) {
  const byRun = new Map();
  function add(job, event) {
    const taskId = job.taskId || event?.monitorId;
    const id =
      job.batchId ||
      (!job.messageId && job.runId && taskId && job.receiveId
        ? JSON.stringify([
            taskId,
            job.runId,
            job.transport || 'personal',
            job.credentialProfile || 'default',
            job.receiveIdType,
            job.receiveId,
          ])
        : job.id || job.messageId);
    if (!id || ['test', 'setter-notice', 'task-reminder'].includes(job.kind) || stage(job) == null)
      return;
    if (!byRun.has(job.runId)) byRun.set(job.runId, new Map());
    const map = byRun.get(job.runId);
    if (!map.has(id)) map.set(id, []);
    map.get(id).push({ ...job, eventStatus: event?.eventStatus, object: event?.scope });
  }
  for (const event of events) for (const job of event.notifications || []) add(job, event);
  const configs = new Map(tasks.map((t) => [t.id, t]));
  return logs
    .map((run) => {
      const role = run.kind === 'role',
        task = configs.get(run.taskId);
      if (role && run.delivery)
        add({
          ...run.delivery,
          runId: run.id,
          recipientName: run.recipient?.name,
          receiveId: run.recipient?.id,
        });
      const jobs =
        run.status === '失败' || run.notificationsDisabled
          ? []
          : Array.from(byRun.get(run.id) || [], ([id, group]) => {
              const first = group[0],
                states = new Set(group.map(stage));
              const outcome = states.size === 1 ? stage(first) : 2;
              return {
                ...first,
                id: first.batchId || first.id || first.messageId || id,
                outcome,
                objects: [...new Set(group.map((x) => x.object).filter(Boolean))].join('、'),
                at: first.plannedAt || run.plannedAt || first.at || run.at,
                retryable:
                  !role &&
                  task?.enabled &&
                  task.notifyStrategy !== 'off' &&
                  (run.configVersion == null ||
                    task.configVersion == null ||
                    run.configVersion === task.configVersion) &&
                  outcome === 1 &&
                  /^[a-f0-9]{32}$/.test(first.batchId || '') &&
                  group.every(
                    (j) =>
                      j.status === '发送失败' &&
                      !j.messageId &&
                      !['已关闭', '已合并', '已归档'].includes(j.eventStatus),
                  ),
              };
            });
      const name = run.name || run.metric || task?.name || '历史检测';
      const scope = role
        ? (run.roleResult?.metrics || run.metrics || []).map((m) => m.metricName).join('、') ||
          run.recipient?.name
        : run.scope || task?.scope;
      return {
        run,
        name,
        scope: scope || '—',
        type: role ? '角色预警' : '指标预警',
        owner: run.definedBy || task?.definedBy || '未记录',
        jobs,
      };
    })
    .sort((a, b) => warningTimestamp(b.run.at) - warningTimestamp(a.run.at));
}
export function overview(batches, { days, kind, query, status }, now) {
  const end = warningTime(now).slice(0, 10);
  const start = new Date(Date.parse(end + 'T00:00:00Z') - (days - 1) * 86400000)
    .toISOString()
    .slice(0, 10);
  const within = (at) => {
    const date = warningTime(at).slice(0, 10);
    return date >= start && date <= end;
  };
  const counts = [0, 0, 0, 0],
    rows = [];
  const q = query.trim().toLowerCase();
  let notified = 0;
  for (const b of batches) {
    if (kind !== '全部类型' && b.type !== kind) continue;
    const { run } = b;
    const match = (...values) => values.join(' ').toLowerCase().includes(q);
    const batchMatch = match(
      b.name,
      b.scope,
      run.taskId,
      'B' + run.id,
      run.taskId + ' / ' + run.id,
      run.recipient?.name,
      run.recipient?.id,
    );
    const jobs = b.jobs.filter(
      (j) =>
        within(j.at) && (batchMatch || match(j.objects, j.recipientName, j.receiveId, 'D' + j.id)),
    );
    if (b.jobs.length ? !jobs.length : !batchMatch || !within(run.plannedAt || run.at)) continue;
    const totals = [0, 0, 0, 0];
    for (const j of jobs) {
      totals[j.outcome]++;
      counts[j.outcome]++;
      if (j.outcome === 1 && j.setterNotice?.sentAt) notified++;
    }
    if (!status || totals[status - 1]) rows.push({ ...b, jobs, totals });
  }
  const [ok, fail] = counts;
  return {
    rows,
    counts,
    notified,
    rate: ok + fail ? ((100 * ok) / (ok + fail)).toFixed(1) + '%' : '—',
  };
}
