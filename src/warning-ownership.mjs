export function warningOwner(status) {
  const user = status?.user;
  if (!status?.authenticated || !status.environment || !user?.id || !user?.username)
    throw Error('请登录 GEA 后查看或管理自己的预警');
  return {
    key: JSON.stringify([status.environment, user.tenantId ?? null, String(user.id)]),
    environment: status.environment,
    tenantId: user.tenantId ?? null,
    id: String(user.id),
    username: String(user.username),
    name: user.name || user.username,
  };
}

export function ownsWarningTask(task, owner) {
  return Boolean(owner?.key && task?.owner?.key === owner.key);
}

export function migrateWarningOwners(state, mappings) {
  for (const task of state.tasks) {
    const owner = mappings[task.id];
    if (!task.owner && owner?.key && task.definedBy === owner.name) {
      task.owner = { ...owner };
      task.ownerMigration = 'verified-directory-20261111';
    }
  }
}

export function ownerWarningState(state, owner) {
  const owned = state.tasks.filter((t) => ownsWarningTask(t, owner));
  const tasks = new Map(owned.map((t) => [t.id, t]));
  return {
    tasks: owned.filter((t) => !t.deletedAt),
    events: state.events
      .filter((e) => tasks.has(e.monitorId))
      .map((e) => {
        const task = tasks.get(e.monitorId);
        const open = e.eventStatus === '活跃' || (e.eventStatus === '已恢复' && e.pendingClose);
        return task.deletedAt && open
          ? { ...e, task, eventStatus: '已归档', archivedFrom: e.eventStatus, pendingClose: false }
          : { ...e, task };
      }),
    runs: state.runs.filter((r) => !r.deletedAt && tasks.has(r.taskId)),
  };
}

export function createOwnerScopedApi({ state, currentOwner, api }) {
  return async (input) => {
    const owner = await currentOwner();
    if (input.op === 'list') return ownerWarningState(state, owner);
    if (input.op === 'close-events') {
      if (!Array.isArray(input.events) || !input.events.length) throw Error('请先选择要关闭的预警');
      const owned = new Set(
        state.tasks.filter((task) => ownsWarningTask(task, owner)).map((task) => task.id),
      );
      const allowed = new Set(
        state.events.filter((event) => owned.has(event.monitorId)).map((event) => event.id),
      );
      const seen = new Set();
      for (const event of input.events) {
        if (typeof event?.id !== 'string' || !allowed.has(event.id))
          throw Error('预警不存在或不属于当前用户');
        if (
          seen.has(event.id) ||
          !['活跃', '已恢复'].includes(event.eventStatus) ||
          (event.lastChecked !== undefined && typeof event.lastChecked !== 'string')
        )
          throw Error('预警选择无效，请刷新后重新选择');
        seen.add(event.id);
      }
      return api({ op: input.op, events: input.events, owner });
    }
    let taskId;
    if (['delete', 'toggle', 'run'].includes(input.op)) taskId = input.id;
    else if (input.op === 'save' && input.task?.id) taskId = input.task.id;
    else if (input.op === 'retry-notification' || input.op === 'delete-run') {
      const run = state.runs.find((entry) => entry.id === input.runId);
      if (!input.runId || (run?.deletedAt && input.op === 'retry-notification'))
        throw Error('执行记录不存在或不属于当前用户');
      taskId = run?.taskId;
      if (!taskId) throw Error('执行记录不存在或不属于当前用户');
    } else if (['close-event', 'notify-test'].includes(input.op)) {
      const event = state.events.find(
        (e) => e.id === (input.op === 'notify-test' ? input.eventId : input.id),
      );
      taskId = event?.monitorId;
      if (!taskId) throw Error('预警不存在或不属于当前用户');
    }
    if (taskId !== undefined || ['delete', 'toggle', 'run'].includes(input.op)) {
      if (
        !ownsWarningTask(
          state.tasks.find((t) => t.id === taskId),
          owner,
        )
      )
        throw Error('预警不存在或不属于当前用户');
    }

    const request =
      input.op === 'save'
        ? { ...input, task: { ...input.task, owner, definedBy: owner.name } }
        : input.op === 'close-event' || input.op === 'delete-run'
          ? { ...input, owner }
          : input;
    return api(request);
  };
}
