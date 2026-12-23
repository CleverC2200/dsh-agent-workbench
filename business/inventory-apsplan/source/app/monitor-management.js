import { notificationState } from './warning-receipt.js';
import { monitorScheduleLabel } from './role-schedule.js';
import { mountRoles } from './role-warning.jsx';
import { bindPeopleSearch } from './warning-people-search.js';
import { warningText } from '../../../shared/warning-format.mjs';
import { mountPagination } from './mount-pagination';
import { renderOwnerDirectory } from './warning-owner-directory.js';
import {
  isDailyTimeOnlyEdit,
  warningDetectionScopes,
  warningMetricAgent,
  warningMetricInfo,
  warningMetricNames,
  warningScopeError,
} from '../../../shared/warning-metrics.mjs';
import { describeRunResult, showRunContext, showRunResult } from './detection-record-view.js';
import { call } from '../../../shared/channel.js';
import { warningTime, warningTimestamp as timestamp } from './warning-time.js';

function newestFirst(rows, timeOf) {
  return rows
    .map((row) => ({ row, time: timeOf(row) }))
    .sort((a, b) => (a.time === b.time ? 0 : b.time - a.time))
    .map(({ row }) => row);
}

const displayTime = warningTime;

function chooseWarningType() {
  const dialog = document.createElement('dialog');
  dialog.className = 'am-create-choice';
  dialog.setAttribute('aria-labelledby', 'am-choice-heading');
  dialog.innerHTML =
    '<header><h2 id="am-choice-heading">新增检测</h2><button type="button" value="cancel" aria-label="取消">×</button></header><section><h3>选择预警类型</h3><button type="button" data-create-metric value="monitors" autofocus><b>指标预警</b><span>选择指标与检测范围，设置执行频率和通知人</span></button><button type="button" data-create-role value="roles"><b>角色预警</b><span>选择接收人和多个指标，单独设置角色预警时间</span></button></section>';
  document.body.append(dialog);
  dialog.onclick = (event) => {
    if (event.target === dialog) dialog.close();
    const button = event.target.closest('button');
    if (button) dialog.close(button.value);
  };
  return new Promise((resolve) => {
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue);
    };
    dialog.showModal();
  });
}

export const openAlertManagement = async function (events, onEvent, startNew) {
  const existing = document.querySelector('.am-mask');
  if (existing) {
    existing.querySelector('[data-close]')?.focus();
    return;
  }
  if (document.querySelector('.am-create-choice')) return;
  const choice = startNew ? await chooseWarningType() : '';
  if (startNew && choice !== 'monitors' && choice !== 'roles') return;
  const catalog = warningMetricNames,
    esc = (x) =>
      String(x ?? '').replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
      ),
    _read = (k) => {
      try {
        return JSON.parse(localStorage.getItem(k) || '[]');
      } catch {
        return [];
      }
    };
  const api = (data) => call('detection', data);
  const runLog = (run) => ({
    ...run,
    value: run.response?.results?.length ? '检测 ' + run.response.results.length + ' 个对象' : '—',
  });
  function readRunLogs(state) {
    const notificationsByRun = new Map();
    for (const event of state.events || []) {
      for (const delivery of event.notifications || []) {
        if (delivery.kind === 'test' || !delivery.runId) continue;
        if (!notificationsByRun.has(delivery.runId))
          notificationsByRun.set(delivery.runId, { names: new Set(), statuses: new Set() });
        const { names, statuses } = notificationsByRun.get(delivery.runId);
        const status = notificationState(delivery);
        statuses.add(status);
        if (status === '已发送' && typeof delivery.recipientName === 'string') {
          const name = delivery.recipientName.trim();
          if (name) names.add(name);
        }
      }
    }
    return state.runs.map((run) => {
      if (run.kind === 'role')
        return {
          ...run,
          value: run.roleResult?.metrics?.length
            ? '检测 ' + run.roleResult.metrics.length + ' 项指标'
            : '—',
          sentTo: run.delivery?.messageId ? run.recipient?.name : '',
          notificationStatus: run.delivery?.status || '',
        };
      const receipts = notificationsByRun.get(run.id);
      const notices = ['发送失败', '待核实', '发送中', '待发送', '已取消'].filter((status) =>
        receipts?.statuses.has(status),
      );
      if (run.notificationsDisabled && !receipts) notices.push('未开启推送');
      if (run.notificationIssue) notices.push('通知待处理');
      return {
        ...runLog(run),
        sentTo: Array.from(receipts?.names || []).join('、'),
        notificationStatus: notices.join(' · '),
      };
    });
  }
  let roleTasks = [],
    roleReason = '',
    supportedRoleMetrics,
    createRole = false;
  let monitors = [],
    logs = [],
    runEvents = [],
    previousTab = 'monitors',
    tab = 'monitors',
    runPending = null,
    runNotice = '',
    recordKind = '',
    recipientSearch = '',
    watchedRunId = null,
    runPage = 0;
  let pageSize = 10,
    unmountPager;
  const toggling = new Set();
  let onDelete = null;
  let deletePending = null;
  let deleteError = '';
  let locatedTaskId;
  let stateVersion = 0;
  events = [...events];
  const mask = document.createElement('div');
  mask.className = 'am-mask';
  mask.innerHTML =
    '<section class="am-panel" role="dialog" aria-modal="true" aria-label="预警管理"><header><div><small>工作台运营</small><h2>预警管理</h2></div><button data-close aria-label="关闭预警管理">×</button></header><div class="am-notice">预警按指标库规则检测，个别对象缺数时保留原因，继续检测其余对象。<button type="button" data-access-refresh>刷新预警</button><span aria-live="polite" data-access-status></span></div><nav role="tablist" aria-label="预警管理内容"><button role="tab" data-tab="monitors">指标预警</button><button role="tab" data-tab="roles">角色预警</button><button role="tab" data-tab="logs">执行记录</button><button role="tab" data-tab="owners">通知负责人</button></nav><main role="tabpanel"></main></section>';
  document.body.append(mask);
  const main = mask.querySelector('main');
  const nav = mask.querySelector('nav');
  const deleteDialog = document.createElement('dialog');
  deleteDialog.className = 'am-delete-dialog';
  deleteDialog.setAttribute('aria-labelledby', 'am-delete-title');
  deleteDialog.setAttribute('aria-describedby', 'am-delete-detail');
  deleteDialog.innerHTML =
    '<h2 id="am-delete-title"></h2><p id="am-delete-detail"></p><footer><button type="button" data-delete-cancel autofocus>取消</button><button type="button" data-delete-confirm class="am-primary">确认删除</button></footer>';
  main.after(deleteDialog);
  function confirmDelete(title, detail, action) {
    if (onDelete || !canWrite) return;
    onDelete = action;
    deleteDialog.querySelector('#am-delete-title').textContent = title;
    deleteDialog.querySelector('#am-delete-detail').textContent = detail;
    deleteDialog.showModal();
  }
  deleteDialog.querySelector('[data-delete-cancel]').onclick = () => deleteDialog.close();
  deleteDialog.querySelector('[data-delete-confirm]').onclick = () => deleteDialog.close('delete');
  deleteDialog.onclose = () => {
    const action = onDelete;
    const confirmed = deleteDialog.returnValue === 'delete';
    onDelete = null;
    deleteDialog.returnValue = '';
    if (confirmed && mask.isConnected) void action?.();
  };
  const drafts = new Map();
  let draftPanel;
  let poll;
  let loading = false;
  let canWrite = false;
  let writeReason = '';
  const accessRefresh = mask.querySelector('[data-access-refresh]');
  const accessStatus = mask.querySelector('[data-access-status]');
  async function checkAccess(manual) {
    if (accessRefresh.disabled) return;
    accessRefresh.disabled = true;
    if (manual) accessStatus.textContent = '正在核验预警权限…';
    try {
      const result = await api({ op: 'recheck-warning-access' });
      if (!mask.isConnected) return;
      if (result.paused) {
        accessStatus.textContent = '当前账号无产销协同权限，后台预警已暂停。补权后请刷新预警。';
        return;
      }
      if (manual) await refresh();
      accessStatus.textContent = manual ? '已刷新' : '';
    } catch {
      accessStatus.textContent = '预警状态核验失败，请稍后刷新。';
    } finally {
      accessRefresh.disabled = false;
    }
  }
  accessRefresh.onclick = () => void checkAccess(true);
  async function load() {
    if (loading || !mask.isConnected) return;
    loading = true;
    nav.hidden = true;
    main.setAttribute('aria-busy', 'true');
    main.innerHTML = '<div class="am-empty" role="status">正在连接预警后台…</div>';
    try {
      const state = await api({ op: 'list' });
      if (!mask.isConnected) return;
      roleTasks = state.tasks.filter((t) => t.kind === 'role');
      roleReason = state.roleUnavailable;
      supportedRoleMetrics = state.roleMetrics;
      monitors = state.tasks.filter((t) => t.kind !== 'role');
      runEvents = state.events || [];
      logs = readRunLogs(state);
      canWrite = state.capabilities?.write !== false;
      writeReason = canWrite ? '' : state.capabilities.reason;
      nav.hidden = false;
      if (canWrite && choice === 'roles') {
        tab = 'roles';
        createRole = true;
      }
      render();
      if (canWrite && choice === 'monitors') form();
      if (createRole || tab === 'roles') nav.querySelector('[data-tab="roles"]').focus();
      scheduleRefresh();
      void checkAccess(false);
    } catch (error) {
      if (!mask.isConnected) return;
      main.innerHTML =
        '<div class="am-connection-error" role="alert"><p>预警后台暂不可用，无法读取或保存检测任务。</p><p>' +
        esc(error instanceof Error ? error.message : '连接失败') +
        '</p></div><button data-retry>重新连接</button>';
      main.querySelector('[data-retry]').onclick = () => void load();
    } finally {
      loading = false;
      main.removeAttribute('aria-busy');
    }
  }
  function scheduleRefresh(delay = 5000) {
    poll = setTimeout(async () => {
      if (!mask.isConnected) return;
      let nextDelay = 5000;
      try {
        await refresh();
      } catch {
        nextDelay = 60000;
      }
      if (mask.isConnected) scheduleRefresh(nextDelay);
    }, delay);
  }
  const _persist = () => {};
  async function refresh() {
    if (tab === 'owners' || tab === 'roles') return;
    const version = stateVersion;
    const before = JSON.stringify([monitors, logs]);
    const state = await api({ op: 'list' });
    if (!mask.isConnected || version !== stateVersion || deleteDialog.open) return;
    roleTasks = state.tasks.filter((t) => t.kind === 'role');
    roleReason = state.roleUnavailable;
    supportedRoleMetrics = state.roleMetrics;
    monitors = state.tasks.filter((t) => t.kind !== 'role');
    runEvents = state.events || [];
    logs = readRunLogs(state);
    const watched = watchedRunId && logs.find((entry) => entry.id === watchedRunId);
    if (watched && watched.status !== '执行中') {
      runNotice =
        (watched.name || '本次检测') +
        ' · ' +
        watched.status +
        (watched.result ? ' · ' + watched.result : '');
      watchedRunId = null;
    }
    window.dispatchEvent(new Event('gea-detection-updated'));
    if (
      tab !== 'owners' &&
      tab !== 'roles' &&
      !main.hidden &&
      !main.querySelector('[data-log-filters]')?.contains(document.activeElement) &&
      before !== JSON.stringify([monitors, logs])
    )
      render();
  }
  function showNewRun(run) {
    recordKind = '';
    recipientSearch = '';
    watchedRunId = run?.id ?? null;
    if (run) logs = [runLog(run), ...logs.filter((entry) => entry.id !== run.id)];
    tab = 'logs';
    runPage = 0;
  }
  async function run(m) {
    if (!m || runPending) return;
    runPending = m.id;
    watchedRunId = null;
    runNotice = '正在启动检测…';
    render();
    try {
      const result = await api({ op: 'run', id: m.id });
      stateVersion++;
      showNewRun(result.run);
      runNotice = result.run ? '本次检测已启动，执行结果见下方记录。' : '执行请求已提交。';
    } catch (e) {
      runNotice = '启动检测时收到提示：' + e.message + '。可在执行记录中核对。';
    } finally {
      runPending = null;
      if (mask.isConnected && !main.classList.contains('am-editing')) render();
    }
    void refresh().catch(() => {});
  }
  async function removeEntry(request) {
    if (deletePending || !canWrite) return;
    const isRun = request.op === 'delete-run';
    deletePending = request;
    deleteError = '';
    runNotice = '';
    watchedRunId = null;
    render();
    try {
      const receipt = await api(request);
      if (isRun && (receipt?.id !== request.runId || !receipt.deletedAt))
        throw Error('未收到删除回执，请刷新后核对');
      stateVersion++;
      if (isRun) {
        logs = logs.filter((entry) => entry.id !== request.runId);
        runNotice = '已删除这条失败记录。';
      } else {
        monitors = monitors.filter((m) => m.id !== request.id);
        runNotice = '检测任务已删除，后续调度已停止；历史预警和执行记录已保留。';
      }
      window.dispatchEvent(new Event('gea-detection-updated'));
    } catch (error) {
      deleteError =
        (isRun ? '删除执行记录失败：' : '删除检测任务失败：') +
        (error instanceof Error ? error.message : String(error));
    } finally {
      deletePending = null;
      if (mask.isConnected && !main.classList.contains('am-editing')) {
        render();
        if (isRun && tab === 'logs') {
          const retry = [...main.querySelectorAll('[data-delete-run]')].find(
            (b) => b.dataset.deleteRun === request.runId,
          );
          (retry || main.querySelector('.am-run-table'))?.focus({ preventScroll: true });
        } else if (!isRun && tab === 'monitors') {
          const focusTarget = deleteError
            ? [...main.querySelectorAll('[data-delete]')].find(
                (b) => b.dataset.delete === request.id,
              )
            : main.querySelector('[data-new]');
          focusTarget?.focus();
        }
      }
    }
    if (!deleteError && mask.isConnected) void refresh().catch(() => {});
  }
  function renderActualModel(model) {
    if (!model?.model) return '未获取';
    const full = [model.provider, model.model].filter(Boolean).join(' / ');
    return (
      '<div class="am-model-value" title="' +
      esc(full) +
      '"><span>' +
      esc(model.model) +
      '</span>' +
      (model.provider ? '<small>' + esc(model.provider) + '</small>' : '') +
      '</div>'
    );
  }
  function locateTask(taskId) {
    tab = 'monitors';
    locatedTaskId = taskId;
    render();
    const target = main.querySelector('[data-located-task]');
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center', inline: 'start', behavior: 'instant' });
  }
  function render() {
    unmountPager?.();
    unmountPager = undefined;
    const focused = main.querySelector('[data-log-filters]')?.contains(document.activeElement)
      ? document.activeElement.name
      : '';
    const visibleLogs = logs.filter(
      (r) =>
        (!recordKind || (r.kind === 'role' ? 'role' : 'metric') === recordKind) &&
        (!recipientSearch ||
          (r.kind === 'role' &&
            [
              r.recipient?.name,
              r.recipient?.id,
              r.id,
              r.taskId,
              r.taskId && r.taskId + ' / ' + r.id,
              ...(r.roleResult?.metrics ?? r.metrics ?? []).map((m) => m.metricName),
            ].some((v) => v && String(v).toLowerCase().includes(recipientSearch.toLowerCase())))),
    );
    const pageCount = Math.max(1, Math.ceil(visibleLogs.length / pageSize));
    runPage = Math.min(runPage, pageCount - 1);
    const previousTable = main.querySelector('.am-table');
    const previousScroll = previousTable?.scrollLeft || 0;
    const previousRunTop = previousTable?.matches('.am-run-table') ? previousTable.scrollTop : 0;
    const restoreTableFocus = previousTable === document.activeElement;
    const restoreLocatedFocus =
      main.querySelector('[data-located-task]') === document.activeElement;
    const showRuns = tab === 'logs' && visibleLogs.length > 0;
    if (tab !== 'monitors') locatedTaskId = undefined;
    main.classList.remove('am-editing', 'am-owner-page');
    main.classList.toggle('am-run-list', showRuns);
    mask
      .querySelectorAll('[data-tab]')
      .forEach(
        (b) => (
          b.classList.toggle('active', b.dataset.tab === tab),
          b.setAttribute('aria-selected', String(b.dataset.tab === tab)),
          (b.tabIndex = b.dataset.tab === tab ? 0 : -1)
        ),
      );
    main.setAttribute(
      'aria-label',
      nav.querySelector('[aria-selected="true"]')?.textContent || '预警管理内容',
    );
    const showDraft = tab === 'monitors' && !!draftPanel && !locatedTaskId;
    if (tab !== 'owners') previousTab = tab;
    main.hidden = showDraft;
    for (const editor of drafts.values()) editor.hidden = !showDraft || editor !== draftPanel;
    if (showDraft) return;
    if (tab === 'roles') {
      unmountPager = mountRoles(main, {
        api,
        canWrite,
        runs: logs,
        onChange: (tasks, state) => {
          roleTasks = tasks;
          logs = readRunLogs(state);
          monitors = state.tasks.filter((t) => t.kind !== 'role');
        },
        tasks: roleTasks,
        reason: roleReason,
        supported: supportedRoleMetrics,
        create: createRole,
        label: monitorScheduleLabel,
        confirmDelete,
      });
      createRole = false;
      return;
    }
    if (tab === 'owners') {
      const back = nav.querySelector('[data-tab="' + previousTab + '"]');
      void renderOwnerDirectory(main, api, {
        canWrite,
        writeReason,
        enhanceSelect,
        confirmDelete,
        back,
      });
      return;
    }
    const actionNotice = deletePending
      ? deletePending.op === 'delete-run'
        ? '正在删除失败记录…'
        : '正在删除检测任务…'
      : runNotice;
    main.innerHTML =
      (writeReason
        ? '<div class="am-run-notice" role="status">' + esc(writeReason) + '</div>'
        : '') +
      (actionNotice
        ? '<div class="am-run-notice" role="status" aria-live="polite">' +
          esc(actionNotice) +
          '</div>'
        : '') +
      (deleteError
        ? '<div class="am-connection-error" role="alert"><p>' + esc(deleteError) + '</p></div>'
        : '') +
      '<div class="am-toolbar"><span>' +
      (tab === 'monitors'
        ? 'XXL-JOB 按上海时间调度，设置人的 GEA 客户端需在线领取任务。多个任务依次执行。'
        : tab === 'events'
          ? '同一指标、范围和周期持续异常时更新原事件。'
          : '每次执行单独留痕，包括持续异常的重复检查。') +
      '</span><button data-new class="am-primary">' +
      (drafts.has(null) ? '继续新增' : '＋ 新增检测') +
      '</button></div><div class="am-table"></div>';
    let html = '';
    if (tab === 'monitors') {
      const lastRunByTask = new Map();
      const activeTasks = new Set();
      for (const run of logs) {
        if (run.status === '执行中') activeTasks.add(run.taskId);
        if (timestamp(run.at) > timestamp(lastRunByTask.get(run.taskId)?.at))
          lastRunByTask.set(run.taskId, run);
      }
      const lastRunTime = (task) =>
        Math.max(timestamp(task.lastRun), timestamp(lastRunByTask.get(task.id)?.at));
      const lastRunLabel = (task) => {
        const run = lastRunByTask.get(task.id);
        const label = '最近执行 ' + displayTime(lastRunTime(task));
        if (!run?.status || timestamp(run.at) < lastRunTime(task)) return esc(label);
        const source = run.runKey?.startsWith('manual-')
          ? '手动'
          : run.runKey?.startsWith('xxl-')
            ? '定时'
            : '';
        const summary = esc(label + ' · ' + source + run.status);
        if (!run.id || !run.result || !['失败', '待核实', '已拦截'].includes(run.status))
          return summary;
        const action =
          run.status === '失败'
            ? '查看失败原因'
            : run.status === '已拦截'
              ? '查看拦截原因'
              : '查看待核实说明';
        return (
          summary +
          '<button type="button" class="am-result-more" data-result="' +
          esc(run.id) +
          '" aria-label="' +
          esc(action + ' · ' + task.metric) +
          '">' +
          action +
          '</button>'
        );
      };
      const taskTime = (task) => {
        const lastRun = lastRunTime(task);
        return Number.isFinite(lastRun) ? lastRun : timestamp(task.createdAt);
      };
      html =
        '<table><thead><tr><th>指标</th><th>检测范围</th><th scope="col" aria-sort="descending">执行频次 / 时间</th><th>任务说明</th><th>预警设置人</th><th>判定规则</th><th>操作</th></tr></thead><tbody>' +
        newestFirst(monitors, taskTime)
          .map(
            (m) =>
              (locatedTaskId && m.id === locatedTaskId
                ? '<tr class="am-located-task"><td data-located-task tabindex="-1">'
                : '<tr><td>') +
              esc(m.metric) +
              '<small class="am-task-state ' +
              (m.enabled ? 'is-enabled' : 'is-disabled') +
              '">' +
              (m.enabled ? '● 已启用' : '○ 已停用') +
              '</small></td><td>' +
              esc(m.scope) +
              '</td><td>' +
              esc(m.frequency) +
              '<small>' +
              (Number.isFinite(lastRunTime(m))
                ? lastRunLabel(m)
                : Number.isFinite(timestamp(m.createdAt))
                  ? '尚未执行 · 创建于 ' + esc(displayTime(timestamp(m.createdAt)))
                  : '尚未执行 · 创建时间未记录') +
              '</small></td><td>' +
              esc(m.description) +
              '</td><td>' +
              esc(m.definedBy || '未记录') +
              '</td><td>' +
              esc(warningMetricInfo(m.metric).version) +
              ' 固定口径<small>展示与执行一致</small></td><td class="am-actions"><button data-edit="' +
              m.id +
              '">修改</button><button data-toggle="' +
              m.id +
              '">' +
              (m.enabled ? '停用' : '启用') +
              '</button> <button data-run="' +
              m.id +
              '" ' +
              (!m.enabled || runPending || activeTasks.has(m.id) ? 'disabled' : '') +
              '>' +
              (runPending === m.id ? '提交中…' : activeTasks.has(m.id) ? '执行中' : '立即执行') +
              '</button><button type="button" data-delete="' +
              esc(m.id) +
              '" ' +
              (deletePending ? 'disabled' : '') +
              '>' +
              (deletePending?.id === m.id ? '正在删除…' : '删除') +
              '</button></td></tr>',
          )
          .join('') +
        '</tbody></table>';
    }
    if (tab === 'events')
      html =
        '<table><thead><tr><th>对象 / 指标</th><th>来源</th><th>依据</th><th>首次 / 最近检查</th><th>状态</th><th>异常次数</th></tr></thead><tbody>' +
        events
          .map(
            (x) =>
              '<tr><td>' +
              esc(x.scope) +
              '<small>' +
              esc(warningText(x.metric)) +
              '</small></td><td>' +
              esc(x.source || '示例') +
              '</td><td>' +
              esc(warningText(x.range)) +
              '</td><td>' +
              esc(displayTime(x.first, '模拟')) +
              '<small>' +
              esc(displayTime(x.cutoff, x.cutoff || '模拟')) +
              '</small></td><td>' +
              esc(x.eventStatus || '活跃') +
              ' / ' +
              esc(x.level || '预警') +
              '</td><td>' +
              esc(x.hits || '—') +
              '</td></tr>',
          )
          .join('') +
        '</tbody></table>';
    if (tab === 'logs') {
      if (
        roleTasks.length ||
        logs.some((r) => r.kind === 'role') ||
        recordKind ||
        recipientSearch
      ) {
        const filters = document.createElement('form');
        filters.dataset.logFilters = '';
        filters.className = 'am-log-filters';
        filters.innerHTML =
          '<div class="rw-pills"><button type="button" name="all" data-kind="">全部</button><button type="button" name="metric" data-kind="metric">指标预警</button><button type="button" name="role" data-kind="role">人员预警</button></div><input aria-label="搜索接收人、指标或批次" name="recipient" type="search" placeholder="搜索接收人、指标或批次"><button name="apply" type="submit">筛选记录</button><button type="reset" name="resetFilters">清空筛选</button>';
        main.querySelector('.am-table').before(filters);
        const search = filters.elements.namedItem('recipient');
        search.value = recipientSearch;
        search.disabled = recordKind === 'metric';
        for (const btn of filters.querySelectorAll('[data-kind]')) {
          btn.setAttribute('aria-pressed', String(btn.dataset.kind === recordKind));
          btn.onclick = () => {
            recordKind = btn.dataset.kind;
            recipientSearch = '';
            runPage = 0;
            render();
            main.querySelector('[data-kind="' + recordKind + '"]')?.focus();
          };
        }
        const applyFilters = (e) => {
          e.preventDefault();
          recipientSearch = search.value.trim();
          recordKind = recipientSearch ? 'role' : recordKind;
          runPage = 0;
          render();
        };
        filters.onsubmit = applyFilters;
        filters.elements.namedItem('apply').onclick = applyFilters;
        filters.onreset = (e) => {
          e.preventDefault();
          recordKind = recipientSearch = '';
          runPage = 0;
          render();
        };
        if (focused) filters.elements.namedItem(focused)?.focus({ preventScroll: true });
      }
      const pageLogs = newestFirst(visibleLogs, (run) => timestamp(run.at)).slice(
        runPage * pageSize,
        (runPage + 1) * pageSize,
      );
      const taskIds = new Set(monitors.map((task) => task.id));
      if (recordKind === 'role') {
        html =
          '<table class="rw-runs"><thead><tr><th>执行时间</th><th>接收人</th><th>检测指标</th><th>执行状态</th><th>风险状态</th><th>飞书消息</th><th>操作</th></tr></thead><tbody>' +
          pageLogs
            .map((x) => {
              const metrics = x.roleResult?.metrics ?? x.metrics ?? [];
              const level =
                ['严重', '预警', '健康', '暂无数据'].find((k) => x.roleResult?.counts?.[k] > 0) ||
                '—';
              const remove =
                x.status === '失败' && x.id && canWrite
                  ? '<button data-delete-run="' +
                    esc(x.id) +
                    '" ' +
                    (deletePending ? 'disabled' : '') +
                    '>删除失败记录</button>'
                  : '';
              return (
                '<tr><td>' +
                esc(displayTime(timestamp(x.at))) +
                '</td><td>' +
                esc(x.recipient?.name || '—') +
                '<small>' +
                esc(x.recipient?.id) +
                '</small></td><td>' +
                esc(metrics.map((m) => m.metricName).join('、') || x.name) +
                '<small>' +
                metrics.length +
                ' 项指标</small></td><td>' +
                esc(x.status) +
                '</td><td><span class="rw-badge" data-tone="' +
                level +
                '">' +
                level +
                '</span></td><td>' +
                esc(x.notificationStatus || '未发送') +
                '</td><td><button data-result="' +
                esc(x.id) +
                '">详情</button>' +
                (x.context || x.prompt
                  ? '<button data-context="' + esc(x.id) + '">上下文</button>'
                  : '') +
                remove +
                '</td></tr>'
              );
            })
            .join('') +
          '</tbody></table>';
      } else
        html =
          '<table><thead><tr><th scope="col" aria-sort="descending">执行时间</th><th>检测任务</th><th>执行数字人</th><th>实际模型</th><th>检测结果</th><th scope="col">检测状态</th><th scope="col">发送对象</th><th>AI上下文</th><th>处理结果</th></tr></thead><tbody>' +
          pageLogs
            .map(
              (x) =>
                '<tr><td>' +
                esc(displayTime(timestamp(x.at))) +
                (x.status === '失败' && x.id && canWrite
                  ? '<button type="button" class="am-result-more" data-delete-run="' +
                    esc(x.id) +
                    '" ' +
                    (deletePending ? 'disabled' : '') +
                    '>' +
                    (deletePending?.runId === x.id ? '正在删除…' : '删除失败记录') +
                    '</button>'
                  : '') +
                '</td><td>' +
                (x.taskId && taskIds.has(x.taskId)
                  ? '<button type="button" class="am-run-task-link" data-locate-task="' +
                    esc(x.taskId) +
                    '" title="' +
                    esc(x.name) +
                    '">' +
                    esc(x.name) +
                    '</button>'
                  : esc(x.name)) +
                '</td><td>' +
                esc(x.actualAgent?.name || x.actualAgent?.id || '未留存') +
                '</td><td>' +
                renderActualModel(x.actualModel) +
                '</td><td>' +
                esc(x.value) +
                '</td><td>' +
                esc(x.status) +
                '</td><td class="am-run-recipients">' +
                esc(x.sentTo || x.notificationStatus || '-') +
                (x.sentTo && x.notificationStatus
                  ? '<small>' + esc(x.notificationStatus) + '</small>'
                  : '') +
                '</td><td><button type="button" class="am-context-button" data-context="' +
                esc(x.id) +
                '" ' +
                (!(x.context || x.prompt) ? 'disabled' : '') +
                '>' +
                (x.context || x.prompt ? '查看完整上下文' : '未留存') +
                '</button></td><td><div class="am-result-cell"><span class="am-result-summary">' +
                esc(describeRunResult(x) || '—') +
                '</span>' +
                (x.result
                  ? '<button type="button" class="am-result-more" data-result="' +
                    esc(x.id) +
                    '">查看</button>'
                  : '') +
                '</div></td></tr>',
            )
            .join('') +
          '</tbody></table>';
    }
    const table = main.querySelector('.am-table');
    table.innerHTML =
      tab === 'monitors' && !monitors.length
        ? '<div class="am-empty">暂无检测任务，点击“新增检测”开始。</div>'
        : tab === 'logs' && !visibleLogs.length && logs.length
          ? '<div class="am-empty" role="status">没有匹配的执行记录。</div>'
          : tab === 'logs' && !logs.length
            ? '<div class="am-empty">暂无执行记录。任务执行后将在这里显示。</div>'
            : html;
    table.classList.add(tab === 'monitors' ? 'am-task-table' : 'am-run-table');
    if (showRuns) {
      table.tabIndex = 0;
      table.setAttribute('role', 'region');
      table.setAttribute('aria-label', '执行记录表格');
      const pager = document.createElement('div');
      main.append(pager);
      unmountPager = mountPagination(pager, {
        ariaLabel: '执行记录分页',
        page: runPage + 1,
        pageSize,
        totalCount: visibleLogs.length,
        loading: false,
        onPageChange: (n) => {
          runPage = n - 1;
          table.scrollTop = 0;
          render();
        },
        onPageSizeChange: (size) => {
          pageSize = size;
          runPage = 0;
          table.scrollTop = 0;
          render();
        },
      });
      table.scrollTop = previousRunTop;
      if (restoreTableFocus) table.focus({ preventScroll: true });
    }
    table.scrollLeft = previousScroll;
    if (restoreLocatedFocus)
      (
        table.querySelector('[data-located-task]') || nav.querySelector('[data-tab="monitors"]')
      ).focus({
        preventScroll: true,
      });
    table.querySelectorAll('[data-locate-task]').forEach((button) => {
      button.onclick = () => locateTask(button.dataset.locateTask);
    });
    main
      .querySelectorAll('[data-context]')
      .forEach(
        (b) => (b.onclick = () => showRunContext(logs.find((r) => r.id === b.dataset.context))),
      );
    main.querySelectorAll('[data-result]').forEach(
      (b) =>
        (b.onclick = () => {
          const entry = logs.find((r) => r.id === b.dataset.result);
          showRunResult(entry, runEvents, {
            canRetry: canWrite && monitors.some((task) => task.id === entry.taskId),
            currentEvents: () => runEvents,
          });
        }),
    );
    if (!canWrite)
      main
        .querySelectorAll('[data-new],[data-edit],[data-toggle],[data-run],[data-delete]')
        .forEach((button) => {
          button.disabled = true;
          button.title = writeReason;
        });
    main.querySelector('[data-new]').onclick = () => form();
    main
      .querySelectorAll('[data-edit]')
      .forEach((b) => (b.onclick = () => editTask(b.dataset.edit)));
    main
      .querySelectorAll('[data-run]')
      .forEach((b) => (b.onclick = () => run(monitors.find((m) => m.id === b.dataset.run))));
    main.querySelectorAll('[data-delete-run]').forEach((button) => {
      button.onclick = () => {
        const entry = logs.find((run) => run.id === button.dataset.deleteRun);
        if (!entry || entry.status !== '失败' || deletePending) return;
        confirmDelete(
          '删除失败记录',
          '确认删除“' +
            (entry.name || '历史检测') +
            '”在 ' +
            displayTime(entry.at) +
            ' 的失败记录？仅从执行记录列表移除，保留检测任务和预警。',
          () => removeEntry({ op: 'delete-run', runId: entry.id }),
        );
      };
    });
    main.querySelectorAll('[data-delete]').forEach(
      (b) =>
        (b.onclick = () => {
          const task = monitors.find((m) => m.id === b.dataset.delete);
          if (!task || deletePending) return;
          confirmDelete(
            '删除检测任务',
            '确认删除“' +
              task.metric +
              ' · ' +
              task.scope +
              '”？删除后停止检测，未关闭的预警将归档，历史预警和执行记录保留。',
            () => removeEntry({ op: 'delete', id: task.id }),
          );
        }),
    );
    main.querySelectorAll('[data-toggle]').forEach((button) => {
      const id = button.dataset.toggle;
      if (toggling.has(id)) button.disabled = true;
      button.onclick = async () => {
        if (!canWrite || toggling.has(id)) return;
        toggling.add(id);
        button.disabled = true;
        button.parentElement.querySelector('[data-toggle-error]')?.remove();
        try {
          const updated = await api({ op: 'toggle', id });
          stateVersion++;
          if (updated?.id === id && typeof updated.enabled === 'boolean') {
            monitors = monitors.map((task) =>
              task.id === id ? { ...task, enabled: updated.enabled } : task,
            );
            if (mask.isConnected && tab === 'monitors' && !main.hidden) render();
            window.dispatchEvent(new Event('gea-detection-updated'));
          } else await refresh();
        } catch (error) {
          if (!button.isConnected) return;
          const message = document.createElement('p');
          message.dataset.toggleError = '';
          message.setAttribute('role', 'alert');
          message.textContent = button.textContent + '失败。' + error.message;
          button.after(message);
        } finally {
          toggling.delete(id);
          const current = [...main.querySelectorAll('[data-toggle]')].find(
            (b) => b.dataset.toggle === id,
          );
          if (current) current.disabled = !canWrite;
        }
      };
    });
  }

  function enhanceSelect(select, searchable) {
    select.required = false;
    select.hidden = true;
    select.style.display = 'none';
    const wrap = document.createElement('div');
    wrap.className = 'am-select';
    select.after(wrap);
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'am-select-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute(
      'aria-label',
      {
        metric: '选择指标',
        scope: '检测范围',
        frequency: '执行频次',
        monthday: '每月日期',
        timeHour: '执行小时',
        timeMinute: '执行分钟',
        notifyRecipient: '飞书接收人',
        notifyMode: '通知频率',
        agentPreset: '执行数字人',
      }[select.name] ||
        select.labels?.[0]?.textContent?.replace(select.textContent, '').trim() ||
        '选择范围',
    );
    wrap.append(trigger);
    const menu = document.createElement('div');
    menu.className = 'am-select-menu';
    menu.hidden = true;
    wrap.append(menu);
    let search = null;
    if (searchable) {
      search = document.createElement('input');
      search.type = 'search';
      search.placeholder = '搜索指标名称';
      search.setAttribute('aria-label', '搜索指标');
      search.className = 'am-select-search';
      menu.append(search);
    }
    const list = document.createElement('div');
    list.className = 'am-options';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', trigger.getAttribute('aria-label'));
    menu.append(list);
    const sync = () => {
      trigger.textContent = select.selectedOptions[0]?.textContent || '请选择';
      trigger.classList.toggle('is-placeholder', !select.value);
      trigger.disabled = select.disabled;
    };
    const close = () => {
      menu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
    };
    const draw = () => {
      list.replaceChildren();
      const q = (search?.value || '').trim().toLowerCase();
      Array.from(select.options)
        .filter(
          (o) =>
            (o.value || select.hasAttribute('data-filter')) &&
            (o.textContent + ' ' + (o.dataset.classification || '')).toLowerCase().includes(q),
        )
        .forEach((o) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'am-option';
          b.disabled = o.disabled;
          b.setAttribute('role', 'option');
          b.setAttribute('aria-selected', String(o.value === select.value));
          b.textContent = o.textContent;
          if (o.dataset.classification) {
            b.setAttribute('aria-label', o.textContent);
            b.setAttribute('aria-description', o.dataset.classification);
            const classification = document.createElement('small');
            classification.className = 'am-option-classification';
            classification.textContent = o.dataset.classification;
            b.append(classification);
          }
          b.onclick = (e) => {
            e.preventDefault();
            select.value = o.value;
            sync();
            close();
            select.dispatchEvent(new Event('change', { bubbles: true }));
            trigger.focus();
          };
          list.append(b);
        });
      if (!list.children.length) {
        const empty = document.createElement('div');
        empty.className = 'am-select-empty';
        empty.textContent = '未找到匹配的指标';
        list.append(empty);
      }
    };
    trigger.onclick = (e) => {
      e.preventDefault();
      const opening = menu.hidden;
      mask.querySelectorAll('.am-select-menu').forEach((n) => (n.hidden = true));
      mask
        .querySelectorAll('.am-select-trigger')
        .forEach((n) => n.setAttribute('aria-expanded', 'false'));
      if (opening) {
        if (search) search.value = '';
        draw();
        menu.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        (
          search ||
          list.querySelector('[aria-selected="true"]') ||
          list.querySelector('button')
        )?.focus();
      } else close();
    };
    if (search) search.oninput = draw;
    wrap.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !menu.hidden) {
        e.preventDefault();
        e.stopPropagation();
        close();
        trigger.focus();
        return;
      }
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        if (menu.hidden) {
          trigger.click();
          return;
        }
        const items = [...list.querySelectorAll('button')],
          i = items.indexOf(document.activeElement);
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      }
      if (e.key === 'Tab') close();
    });
    wrap.addEventListener('focusout', () =>
      setTimeout(() => {
        if (!wrap.contains(document.activeElement)) close();
      }, 0),
    );
    sync();
    return { trigger, sync };
  }

  function bindMetricAgent(form, api) {
    const input = form.elements.agentPreset;
    const display = form.querySelector('[data-agent-name]');
    const status = form.querySelector('[data-agent-status]');
    let agents;
    let failed = false;
    const sync = () => {
      const selected = warningMetricAgent(warningMetricInfo(form.elements.metric.value));
      const available = agents?.find((agent) => agent.id === selected?.id && !agent.broken);
      input.value = available?.id || '';
      display.value = available?.name || selected?.name || '';
      status.textContent = failed
        ? '数字人列表读取失败，请重新打开此表单后重试。'
        : selected && !agents
          ? '正在核验关联数字人…'
          : selected && !available
            ? '该指标关联的执行数字人暂不可用。'
            : '';
    };
    void api({ op: 'agents' }).then(
      (rows) => {
        agents = rows;
        if (form.isConnected) sync();
      },
      () => {
        failed = true;
        if (form.isConnected) sync();
      },
    );
    return sync;
  }

  function bindPersonnelSearch(form, api, task) {
    const picker = form.querySelector('[data-recipient-picker]');
    const keyword = picker.querySelector('[data-people-keyword]');
    keyword.id = form.getAttribute('aria-labelledby') + '-recipient-search';
    picker.querySelector('label').htmlFor = keyword.id;
    const status = picker.querySelector('[data-people-status]');
    const results = picker.querySelector('[data-people-results]');
    const chips = picker.querySelector('[data-people-selected]');
    const saved =
      task?.notifyRecipients ??
      (task && task.notifyRecipient !== 'none' ? [task.notifyRecipient || 'self'] : []);
    const recipients = new Map(saved.map((id) => [id, id === 'self' ? '我' : id.slice(4)]));
    const pending = new Set();
    function drawRecipients() {
      chips.replaceChildren();
      for (const [id, name] of recipients) {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = 'notifyRecipients';
        input.value = id;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.setAttribute('aria-label', '移除接收人 ' + name);
        chip.textContent = name + ' ×';
        chip.title = id === 'self' ? '当前用户' : name + ' · ' + id.slice(4);
        chip.onclick = () => {
          recipients.delete(id);
          drawRecipients();
          drawResults();
          keyword.focus();
        };
        chips.append(input, chip);
      }
    }

    function renderPeople(people) {
      results.replaceChildren();
      for (const person of people) {
        const id = 'gea:' + person.username;
        const option = document.createElement('button');
        option.type = 'button';
        option.disabled = recipients.has(id) || pending.has(id);
        option.textContent =
          [person.realname, person.username, person.orgCodeTxt].filter(Boolean).join(' · ') +
          (recipients.has(id) ? '（已选）' : '');
        option.onclick = async () => {
          const term = keyword.value;
          keyword.focus();
          pending.add(id);
          picker.setAttribute('aria-busy', 'true');
          option.disabled = true;
          status.textContent = '正在核验飞书账号…';
          try {
            const { mapped } = await api({ op: 'recipient-check', username: person.username });
            if (!form.isConnected) return;
            if (!mapped) {
              status.textContent = '该人员尚未配置飞书账号映射。';
              return;
            }
            recipients.set(id, person.realname || person.username);
            drawRecipients();
            if (keyword.value === term) {
              keyword.value = '';
              resetSearch();
              keyword.focus();
            } else {
              drawResults();
            }
          } catch (error) {
            if (form.isConnected) status.textContent = error.message || '飞书账号核验失败';
          } finally {
            pending.delete(id);
            if (!pending.size) picker.removeAttribute('aria-busy');
            option.disabled = recipients.has(id);
          }
        };
        results.append(option);
      }
    }

    const { resetSearch, drawResults } = bindPeopleSearch(picker, api, renderPeople);
    drawRecipients();

    void Promise.all(
      saved
        .filter((id) => id.startsWith('gea:'))
        .map(async (id) => {
          const username = id.slice(4);
          try {
            const response = await api({
              op: 'people',
              keyword: username,
              pageNo: 1,
              pageSize: 10,
            });
            const matches = (response.people || []).filter(
              (person) => String(person.username) === username,
            );
            if (!form.isConnected || !recipients.has(id)) return;
            if (matches.length === 1 && matches[0].realname) {
              recipients.set(id, matches[0].realname);
              drawRecipients();
            }
          } catch {}
        }),
    );
  }

  function editTask(id) {
    const task = monitors.find((entry) => entry.id === id);
    if (task && canWrite) form(task);
  }

  function showEditor(editor) {
    tab = 'monitors';
    locatedTaskId = undefined;
    draftPanel = editor;
    render();
    editor.querySelector('h3').focus();
  }

  function form(edit = null) {
    const draftKey = edit?.id ?? null;
    const existingDraft = drafts.get(draftKey);
    if (existingDraft) return showEditor(existingDraft);

    const requestKey = Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) =>
      x.toString(16).padStart(2, '0'),
    ).join('');
    const formCatalog =
      edit?.metric && !catalog.includes(edit.metric) ? [...catalog, edit.metric] : catalog;
    const titleId = 'am-editor-' + requestKey;
    const editor = document.createElement('main');
    editor.className = 'am-editing';
    editor.setAttribute('role', 'tabpanel');
    editor.setAttribute('aria-label', '指标预警');
    editor.hidden = true;
    main.after(editor);
    drafts.set(draftKey, editor);
    const discard = () => {
      editor.remove();
      drafts.delete(draftKey);
      if (draftPanel === editor) draftPanel = undefined;
    };
    editor.innerHTML =
      '<h3 tabindex="-1" id="' +
      titleId +
      '">' +
      (edit ? '修改检测任务' : '新增检测任务') +
      '</h3><p class="am-mode-note">指标口径按所选指标的版本固定，展示和执行使用同一份配置。新建后按设定时间检测，可勾选保存后立即执行一次；修改仅更新配置，保留原启用状态。</p><form class="am-form" aria-labelledby="' +
      titleId +
      '"><label style="grid-column:1/-1">选择指标<select name="metric"><option value="">请选择检测指标</option>' +
      formCatalog
        .map((n) => {
          const info = warningMetricInfo(n);
          const classification = [
            info.primaryModule || '一级分类未登记',
            info.module || '二级分类未登记',
            warningMetricAgent(info)?.name || '关联数字人未登记',
          ].join(' · ');
          return (
            '<option value="' +
            esc(n) +
            '" data-classification="' +
            esc(classification) +
            '">' +
            esc(n) +
            '</option>'
          );
        })
        .join('') +
      '</select><small>共 ' +
      catalog.length +
      ' 项固定口径；选择后直接展示，执行沿用相同定义。</small></label><label style="grid-column:1/-1">执行数字人<input data-agent-name readonly placeholder="选择指标后自动匹配"><input type="hidden" name="agentPreset"><small data-agent-status aria-live="polite"></small></label><section class="am-metric-info" data-metric-info aria-live="polite" style="grid-column:1/-1"><p>选择指标后展示指标库中的定义、规则与排除逻辑。</p></section><label>检测范围<select name="scope" required disabled><option value="">请先选择指标</option></select><small data-scope-status aria-live="polite"></small></label><label>执行频次<select name="frequency"><option value="daily">每天</option><option value="workdays">工作日（周一至周五）</option><option value="weekly">每周</option><option value="monthly">每月</option><option value="interval">间隔执行</option></select></label><div class="am-schedule"><div data-time class="am-time-row"><span class="am-field-label">执行时间</span><input name="time" type="hidden" value="09:00"><div class="am-time-fields"><label>小时<select name="timeHour">' +
      Array.from(
        { length: 24 },
        (_, i) =>
          '<option value="' +
          String(i).padStart(2, '0') +
          '">' +
          String(i).padStart(2, '0') +
          '</option>',
      ).join('') +
      '</select></label><span>:</span><label>分钟<select name="timeMinute">' +
      Array.from(
        { length: 60 },
        (_, i) =>
          '<option value="' +
          String(i).padStart(2, '0') +
          '">' +
          String(i).padStart(2, '0') +
          '</option>',
      ).join('') +
      '</select></label><small>上海时间</small></div></div><fieldset data-week hidden><legend>执行星期（可多选）</legend><label><input type="checkbox" name="days" value="1" checked>周一</label><label><input type="checkbox" name="days" value="2" >周二</label><label><input type="checkbox" name="days" value="3" >周三</label><label><input type="checkbox" name="days" value="4" >周四</label><label><input type="checkbox" name="days" value="5" >周五</label><label><input type="checkbox" name="days" value="6" >周六</label><label><input type="checkbox" name="days" value="7" >周日</label></fieldset><label data-month hidden>每月日期<select name="monthday"><option>1</option><option>2</option><option>3</option><option>4</option><option>5</option><option>6</option><option>7</option><option>8</option><option>9</option><option>10</option><option>11</option><option>12</option><option>13</option><option>14</option><option>15</option><option>16</option><option>17</option><option>18</option><option>19</option><option>20</option><option>21</option><option>22</option><option>23</option><option>24</option><option>25</option><option>26</option><option>27</option><option>28</option></select><small>仅支持 1—28 日，避免部分月份跳过。</small></label><label data-interval hidden>每隔小时数<input name="interval" type="number" min="1" max="23" step="1" value="2"></label><p data-preview aria-live="polite"></p></div><label style="grid-column:1/-1">任务说明<textarea name="description" required placeholder="描述关注的问题和期望的分析" style="min-height:90px"></textarea></label><fieldset style="grid-column:1/-1" class="am-people"><legend>消息通知</legend><fieldset class="am-routing"><legend>推送给（可多选）</legend><label><input type="checkbox" name="automaticRecipients">对应责任人</label><label><input type="checkbox" name="specifiedRecipients">指定接收人</label><small>两项都不选时不发送通知。</small></fieldset><p data-routing-help role="status" hidden>负责人按“通知负责人”清单匹配。分仓按仓名匹配，品类与基地交叉范围优先使用专属负责人。同一任务同次检测向每人发送一条汇总。</p><div class="am-recipient-picker" data-recipient-picker><label>飞书接收人</label><div class="am-recipient-control"><div class="am-recipient-chips" data-people-selected></div><input data-people-keyword type="search" maxlength="80" placeholder="输入姓名或 GEA 账号，搜索添加"></div><div class="am-recipient-menu" data-people-menu hidden><p data-people-status role="status"></p><div data-people-results></div><button type="button" data-people-more hidden>加载更多</button></div><small>可搜索并添加多位指定接收人。</small></div><label>通知频率<select name="notifyMode"><option value="repeat">重复通知</option><option value="once">通知一次</option></select><small>通知一次：首次异常发送。重复通知：异常触发后，每次检测都发送，恢复后也继续，直到手动关闭预警。</small></label></fieldset><p class="am-mode-note">时间按上海时区。指标定义、公式、排除规则和统计期间按指标库固定配置执行。</p>' +
      (!edit
        ? '<label style="grid-column:1/-1;display:flex;align-items:center;gap:8px;flex-direction:row"><input type="checkbox" name="runImmediately" style="width:16px;height:16px;margin:0;flex:none">保存后立即执行一次</label>'
        : '') +
      '<p class="am-validation" role="alert"></p><footer><button type="button" data-edit-duplicate hidden>修改已有任务</button><button type="button" data-cancel>取消</button><button type="submit" class="am-primary">' +
      (edit ? '保存修改' : '保存检测任务') +
      '</button></footer></form>';
    const f = editor.querySelector('form');
    const strategy = edit?.notifyStrategy ?? 'specified';
    const automatic = f.elements.automaticRecipients;
    const specified = f.elements.specifiedRecipients;
    automatic.checked = strategy === 'automatic' || strategy === 'combined';
    specified.checked = strategy === 'specified' || strategy === 'combined';
    if (edit) {
      f.elements.notifyMode.value = edit.notifyMode || 'repeat';
      const v = edit.schedule || { frequency: 'daily', time: '09:00' };
      f.elements.metric.value = edit.metric;
      f.elements.description.value = edit.description;
      for (const k of ['frequency', 'time', 'monthday', 'interval'])
        if (v[k] != null) f.elements[k].value = v[k];
      f.querySelectorAll('[name=days]').forEach(
        (n) => (n.checked = (v.days || []).map(String).includes(n.value)),
      );
    }
    const savedTime = (edit?.schedule?.time || '09:00').split(':');
    f.elements.timeHour.value = savedTime[0];
    f.elements.timeMinute.value = savedTime[1];
    enhanceSelect(f.elements.metric, true);
    f.querySelectorAll('select[name]:not([name=agentPreset],[name=scope],[name=metric])').forEach(
      (select) => enhanceSelect(select, false),
    );
    const scope = f.elements.scope;
    const scopeStatus = f.querySelector('[data-scope-status]');
    scopeStatus.id = titleId + '-scope-status';
    scopeStatus.setAttribute('aria-live', 'polite');
    const scopePicker = enhanceSelect(scope, false);
    const fixedScope = document.createElement('span');
    fixedScope.hidden = true;
    scopePicker.trigger.after(fixedScope);
    scopePicker.trigger.setAttribute('aria-describedby', scopeStatus.id);
    const legacyScope = () =>
      edit?.scope &&
      f.elements.metric.value === edit.metric &&
      scope.value === edit.scope &&
      warningScopeError(warningMetricInfo(edit.metric), edit.scope);
    const updateScopeStatus = (message = '') => {
      scopePicker.trigger.removeAttribute('aria-invalid');
      const issue = legacyScope();
      scopeStatus.textContent = issue
        ? issue +
          '。原范围暂不能执行。' +
          (edit.schedule?.frequency === 'daily'
            ? '保留原范围时仅可调整时间。'
            : '请重新选择检测范围。')
        : message || (scope.value === '分仓' ? '按当前账号可查询的分仓逐仓检测。' : '');
    };
    scope.addEventListener('change', () => updateScopeStatus());
    const loadScopes = (metric, previous) => {
      const choices = warningDetectionScopes(metric);
      if (edit?.scope && f.elements.metric.value === edit.metric && !choices.includes(edit.scope))
        choices.unshift(edit.scope);
      scope.replaceChildren(new Option(metric.name ? '请选择范围' : '请先选择指标', ''));
      for (const value of choices) scope.add(new Option(value.replace('*', '×'), value));
      scope.disabled = choices.length <= 1;
      scope.value = choices.includes(previous) ? previous : choices.length === 1 ? choices[0] : '';
      scopePicker.sync();
      scopePicker.trigger.hidden = choices.length === 1;
      fixedScope.hidden = choices.length !== 1;
      fixedScope.textContent = choices.length === 1 ? scope.value.replace('*', '×') : '';
      updateScopeStatus(
        !choices.length && metric.name
          ? warningScopeError(metric, '')
          : !scope.value && previous
            ? '原范围与此指标不匹配，请重新选择。'
            : '',
      );
    };
    bindPersonnelSearch(f, api, edit);
    const syncRouting = () => {
      const picker = f.querySelector('[data-recipient-picker]');
      picker.hidden = !specified.checked;
      picker.inert = !specified.checked;
      f.querySelector('[data-routing-help]').hidden = !automatic.checked;
      f.elements.notifyMode.disabled = !automatic.checked && !specified.checked;
      f.elements.notifyMode.closest('label').hidden = f.elements.notifyMode.disabled;
    };
    automatic.addEventListener('change', syncRouting);
    specified.addEventListener('change', syncRouting);
    syncRouting();
    const syncAgent = bindMetricAgent(f, api);
    const updateSchedule = () => {
      f.elements.time.value = f.elements.timeHour.value + ':' + f.elements.timeMinute.value;
      const v = f.elements.frequency.value;
      editor.querySelector('[data-week]').hidden = v !== 'weekly';
      editor.querySelector('[data-month]').hidden = v !== 'monthly';
      editor.querySelector('[data-interval]').hidden = v !== 'interval';
      editor.querySelector('[data-time]').hidden = v === 'interval';
      f.elements.time.disabled = v === 'interval';
      f.elements.interval.disabled = v !== 'interval';
      editor.querySelector('[data-preview]').textContent =
        monitorScheduleLabel({
          frequency: v,
          time: f.elements.time.value,
          days: [...f.querySelectorAll('[name=days]:checked')].map((x) => x.value),
          monthday: f.elements.monthday.value,
          interval: f.elements.interval.value,
        }) + ' · 上海时区';
    };
    f.addEventListener('change', updateSchedule);
    updateSchedule();
    const loadMetric = (previousScope) => {
      const metric = warningMetricInfo(f.elements.metric.value);
      loadScopes(metric, previousScope);
      syncAgent();
      const box = f.querySelector('[data-metric-info]');
      if (!metric.name) {
        box.innerHTML = '<p>选择指标后展示指标库中的定义、规则与排除逻辑。</p>';
        return;
      }
      try {
        const m = metric;
        if (!editor.contains(f)) return;
        if (m.status !== 'available') {
          box.innerHTML = '<h4>指标库未登记此指标</h4><p>' + esc(m.message) + '</p>';
          return;
        }
        box.innerHTML =
          '<div class="am-metric-heading"><h4>指标库口径</h4><span>' +
          esc(m.version) +
          '</span></div><dl><div><dt>适用业务</dt><dd>' +
          esc(m.module) +
          '</dd></div><div><dt>业务定义</dt><dd>' +
          esc(m.definition || '未维护') +
          '</dd></div><div><dt>度量规则</dt><dd>' +
          esc(m.measureRules || '指标库未维护').replace(/\n/g, '<br>') +
          '</dd></div><div><dt>排除逻辑</dt><dd>' +
          esc(m.exclusions || '指标库未维护').replace(/\n/g, '<br>') +
          '</dd></div></dl><details><summary>计算公式、时间口径与来源</summary><dl><div><dt>计算公式</dt><dd>' +
          esc(m.formula || '未维护') +
          '</dd></div><div><dt>时间口径</dt><dd>' +
          esc(m.timeBasis || '未维护') +
          '</dd></div><div><dt>单位 / 方向</dt><dd>' +
          esc(m.unit) +
          ' / ' +
          esc(m.direction) +
          '</dd></div><div><dt>底层调整说明</dt><dd>' +
          esc(m.adjustmentNotes || '未维护') +
          '</dd></div></dl><p class="am-metric-source">来源：' +
          esc(m.source) +
          ' · ' +
          esc(m.row ? (m.sheet || '') + ' 第 ' + m.row + ' 行' : '记录 ' + m.recordId) +
          '</p></details>';
      } catch (error) {
        box.innerHTML = '<p>指标口径显示失败：' + esc(error.message) + '</p>';
      }
    };
    f.elements.metric.addEventListener('change', () => loadMetric(scope.value));
    loadMetric(edit?.scope);
    editor.querySelector('[data-cancel]').onclick = () => {
      discard();
      render();
      main.querySelector('[data-new]')?.focus();
    };
    f.noValidate = true;
    const submit = f.querySelector('button[type=submit]');
    const feedback = f.querySelector('.am-validation');
    const editDuplicate = f.querySelector('[data-edit-duplicate]');
    feedback.tabIndex = -1;
    const showError = (message, duplicate) => {
      feedback.textContent = message;
      editDuplicate.hidden = !duplicate;
      editDuplicate.dataset.taskId = duplicate?.id ?? '';
      if (!editor.hidden) feedback.focus();
    };
    const findDuplicate = (metric, scope) =>
      monitors.find(
        (task) =>
          task.id !== edit?.id && task.metric === metric && task.scope === scope && task.enabled,
      );
    const showDuplicate = (duplicate) =>
      showError('此指标和范围已有启用的检测任务，可以直接修改已有任务。', duplicate);
    editDuplicate.onclick = () => {
      const task = findDuplicate(f.elements.metric.value, scope.value);
      if (task?.id === editDuplicate.dataset.taskId) editTask(task.id);
      else showError('已有任务已变更，请重新尝试保存。');
    };
    f.addEventListener('change', (event) => {
      if (!editDuplicate.hidden && [f.elements.metric, scope].includes(event.target)) {
        feedback.textContent = '';
        editDuplicate.hidden = true;
      }
    });
    const saveTask = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      if (specified.checked && f.querySelector('[data-recipient-picker][aria-busy=true]')) {
        return showError('正在核验飞书接收人，请稍候再保存');
      }
      const data = new FormData(f);
      data.set('scope', scope.value);
      let m = Object.fromEntries(data);
      if (!m.agentPreset) {
        return showError('请先选择有可用执行数字人的指标');
      }
      m.days = [...f.querySelectorAll('[name=days]:checked')].map((x) => x.value).join(',');
      Object.keys(m).forEach((k) => (m[k] = m[k].trim()));
      delete m.automaticRecipients;
      delete m.specifiedRecipients;
      m.notifyStrategy = automatic.checked
        ? specified.checked
          ? 'combined'
          : 'automatic'
        : specified.checked
          ? 'specified'
          : 'off';
      m.notifyRecipients = specified.checked ? data.getAll('notifyRecipients') : [];
      if (m.notifyStrategy === 'combined' && !m.notifyRecipients.length)
        return showError('请添加指定接收人，或只勾选对应责任人');
      m.runImmediately = !edit && f.elements.runImmediately.checked;
      if (!formCatalog.includes(m.metric)) return showError('请从指标清单选择有效指标');
      if (!m.description) return showError('请填写任务说明');
      if (m.frequency === 'weekly' && !m.days) {
        return showError('请至少选择一个执行星期');
      }
      if (m.frequency === 'interval' && (!m.interval || !f.elements.interval.validity.valid)) {
        return showError('请输入 1 至 23 的整数间隔小时数');
      }
      m.schedule = {
        frequency: m.frequency,
        time: m.time,
        days: m.days ? m.days.split(',') : [],
        monthday: m.monthday,
        interval: m.interval,
        timezone: 'Asia/Shanghai',
      };
      const scopeError = warningScopeError(warningMetricInfo(m.metric), m.scope);
      if (scopeError && !isDailyTimeOnlyEdit(edit, m)) {
        scopePicker.trigger.setAttribute('aria-invalid', 'true');
        return showError(legacyScope() ? scopeStatus.textContent : scopeError);
      }
      scopePicker.trigger.removeAttribute('aria-invalid');
      m.frequency = monitorScheduleLabel(m.schedule);
      const duplicate = findDuplicate(m.metric, m.scope);
      if (duplicate) return showDuplicate(duplicate);
      const label = submit.textContent;
      feedback.textContent = '';
      editDuplicate.hidden = true;
      submit.disabled = true;
      submit.textContent = '正在保存…';
      let saved;
      try {
        saved = await api({ op: 'save', task: { ...m, id: edit?.id, requestKey } });
      } catch (error) {
        let conflict;
        if (error.message === '已有相同指标与检测范围的启用任务') {
          await refresh().catch(() => {});
          conflict = findDuplicate(f.elements.metric.value, scope.value);
        }
        if (f.isConnected) {
          submit.disabled = false;
          submit.textContent = label;
          if (conflict) showDuplicate(conflict);
          else showError(error.message);
        }
        return;
      }
      if (!mask.isConnected) return;
      stateVersion++;
      monitors = edit
        ? monitors.map((task) => (task.id === saved.id ? saved : task))
        : [saved, ...monitors.filter((task) => task.id !== saved.id)];
      const showSaved = f.isConnected && !editor.hidden;
      if (f.isConnected) discard();
      if (showSaved) {
        tab = 'monitors';
        if (saved.immediateRun) showNewRun(saved.immediateRun);
        runNotice = edit
          ? scopeError
            ? '执行时间已更新，原范围暂不能执行，请核对指标库维度。'
            : '检测任务已更新。'
          : saved.scheduleActivationError
            ? '检测任务已保存，调度启用未确认，请在列表重试启用：' + saved.scheduleActivationError
            : saved.immediateRunError
              ? '检测任务已保存，本次立即执行未启动：' + saved.immediateRunError
              : saved.immediateRun
                ? '检测任务已保存，本次检测已启动。'
                : m.runImmediately
                  ? '检测任务已保存，立即执行状态请查看执行记录。'
                  : '检测任务已保存，将按设定时间执行。';
        render();
        main.querySelector('[data-new]')?.focus();
      }
      window.dispatchEvent(new Event('gea-detection-updated'));
      void refresh().catch(() => {});
    };
    f.onsubmit = saveTask;
    submit.onclick = saveTask;
    f.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && e.target === f.elements.interval) {
        e.preventDefault();
        submit.click();
      }
    });
    showEditor(editor);
  }
  function close() {
    clearTimeout(poll);
    unmountPager?.();
    mask.remove();
    onEvent?.();
    document.removeEventListener('keydown', key);
  }
  function key(e) {
    if (deleteDialog.open || document.querySelector('.audit-mask')) return;
    if (e.key === 'Escape' && !e.defaultPrevented) close();
    if (e.key === 'Tab') {
      const nodes = [
        ...mask.querySelectorAll('button,input,select,textarea,.am-run-table[tabindex]'),
      ].filter((x) => !x.disabled && x.getClientRects().length);
      if (!nodes.length) return;
      const first = nodes[0],
        last = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }
  document.addEventListener('keydown', key);
  mask.querySelector('[data-close]').onclick = close;
  mask.onclick = (e) => {
    if (e.target === mask) close();
  };
  mask.querySelectorAll('[data-tab]').forEach(
    (b) =>
      (b.onclick = () => {
        tab = b.dataset.tab;
        render();
      }),
  );
  mask.querySelector('nav').onkeydown = (e) => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const tabs = [...nav.querySelectorAll('[data-tab]')].map((button) => button.dataset.tab);
      const index = tabs.indexOf(tab);
      tab =
        tabs[
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? tabs.length - 1
              : (index + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length
        ];
      render();
      mask.querySelector('[data-tab="' + tab + '"]').focus();
    }
  };
  mask.querySelector('[data-close]').focus();
  await load();
};
