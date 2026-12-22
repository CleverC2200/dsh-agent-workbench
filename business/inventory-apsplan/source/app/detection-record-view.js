import {
  warningMetricValue,
  warningPresentation,
  warningText,
  warningUnit,
} from '../../../shared/warning-format.mjs';
import { mountPagination } from './mount-pagination';
import { call, ask } from '../../../shared/channel.js';
import { openWarningDetail } from './warning-detail.js';
import { feishuReceiptHint, notificationState } from './warning-receipt.js';
import { warningTime } from './warning-time.js';
const esc = (v) =>
  String(v ?? '—').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const date = (v) => warningTime(v, '—');
function modal(title, note, onClose) {
  const previous = document.activeElement,
    mask = document.createElement('div');
  mask.className = 'am-mask audit-mask';
  mask.innerHTML = `<section class="am-panel audit-panel" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header><div><small>工作台运营</small><h2>${esc(title)}</h2></div><button data-close aria-label="关闭${esc(title)}">×</button></header><p class="am-notice">${esc(note)}</p><main></main></section>`;
  const close = () => {
    onClose?.();
    mask.remove();
    document.removeEventListener('keydown', key, true);
    previous?.focus();
  };
  const key = (e) => {
    if (
      document.querySelector('.wd-mask') ||
      (e.key === 'Escape' && e.target?.closest?.('[role="listbox"]'))
    )
      return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    }
    if (e.key === 'Tab') {
      const nodes = [...mask.querySelectorAll('button,input')].filter(
        (x) => !x.disabled && x.getClientRects().length,
      );
      const first = nodes[0],
        last = nodes.at(-1);
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  mask.querySelector('[data-close]').onclick = close;
  mask.onclick = (e) => {
    if (e.target === mask) close();
  };
  document.addEventListener('keydown', key, true);
  const oldClose = close;
  document.body.append(mask);
  mask.querySelector('[data-close]').focus();
  return {
    mask,
    main: mask.querySelector('main'),
    close: () => {
      document.removeEventListener('keydown', key, true);
      oldClose();
    },
  };
}
export function showRunContext(run) {
  const view = modal(
    'AI执行上下文',
    '展示本次检测实际提交的业务上下文与完整提示词；GEA宿主自动加载的系统提示词和工具定义不在此记录中。',
  );
  view.main.innerHTML = `<dl class="audit-summary"><div><dt>检测任务</dt><dd>${esc(run.name)}</dd></div><div><dt>提交时间</dt><dd>${esc(date(run.at))}</dd></div><div><dt>执行状态</dt><dd>${esc(run.status)}</dd></div><div><dt>执行编号</dt><dd>${esc(run.id)}</dd></div></dl>${run.context || run.prompt ? `<h3>任务上下文</h3><pre class="audit-pre">${esc(JSON.stringify(run.context || {}, null, 2))}</pre><h3>实际提交提示词</h3><pre class="audit-pre">${esc(run.prompt || '本次未保存提示词')}</pre>` : '<div class="am-empty">该执行早于上下文留存功能，未保存原始提交内容，不补造历史上下文。</div>'}`;
}
export function describeRunResult(run) {
  if (run.kind === 'role' || run.status !== '成功') return run.result || '';
  const legacyCounts =
    /新增\s*(\d+)\s*[，,]\s*更新\s*(\d+)\s*[，,]\s*恢复\s*(\d+)\s*[，,]\s*数据未更新\s*(\d+)/.exec(
      run.result || '',
    );
  const labels = [
    ['created', '新建预警卡片'],
    ['updated', '更新已有预警'],
    ['recovered', '恢复健康，待关闭'],
    ['unchanged', '数据截止未变化，保留原预警'],
  ];
  const actions = labels.flatMap(([key, label], index) => {
    const count = run[key] ?? Number(legacyCounts?.[index + 1]);
    return count > 0 ? [`${label} ${count} 条`] : [];
  });
  if (actions.length)
    return (
      actions.join('；') + (run.notificationIssue ? '；通知待处理：' + run.notificationIssue : '')
    );
  return legacyCounts || Number.isInteger(run.created)
    ? '本次未新建、更新或恢复预警'
    : run.result || '检测完成';
}

function roleRunDetails(run) {
  const result = run.roleResult;
  if (!result) return '';
  return `<h3>人员预警明细</h3><p>批次号 ${esc(run.id)}</p><p>${esc(run.recipient?.name)} · ${esc(run.delivery?.status || '尚无回执')} ${esc(run.delivery?.reason || '')}</p>
 ${run.delivery?.messageId ? '<p>' + esc(feishuReceiptHint) + '</p>' : ''}
 ${result.metrics
   .map(
     (m) => `<h4>${esc(m.metricName)} · ${esc(m.level)}</h4>
 ${m.outsideDirectory ? `<p>授权组织目录外 ${esc(m.outsideDirectory)} 组，未参与判定和推送。</p>` : ''}
 ${m.objects.length && m.unassigned?.length ? `<p>${esc(m.unassigned.join('、'))}</p>` : ''}
 ${m.objects.length ? `<ul class="audit-detection-results">${m.objects.map((o) => `<li><strong>${esc(o.objectName)} · ${esc(o.level)}</strong><p>${o.actualValue === null ? '缺数原因 ' + esc(o.missingReason) : '检测值 ' + esc(warningMetricValue({ metricName: m.metricName, value: o.actualValue, unit: o.unit })) + ' · 数据截止 ' + esc(o.dataDate)}</p></li>`).join('')}</ul>` : `<p>${esc(m.missingReason)}</p>`}`,
   )
   .join('')}`;
}
function detectionDetails(run) {
  if (run.kind === 'role') return roleRunDetails(run);
  if (!['成功', '部分成功', '暂无数据'].includes(run.status)) return '';
  const rows = run.response?.results;
  if (!Array.isArray(rows) || !rows.length) {
    return '<p class="audit-pre">本次记录未留存逐对象检测明细。</p>';
  }
  const orderedRows = [...rows].sort(
    (a, b) => Number(a.status === '健康') - Number(b.status === '健康'),
  );
  const missingCount = rows.filter((row) => row.status === '暂无数据').length;
  const healthyCount = rows.filter((row) => row.status === '健康').length;
  return `<h3>AI 检测明细</h3>
    <p>共检测 ${rows.length} 个对象，异常 ${rows.length - healthyCount - missingCount} 个，健康 ${healthyCount} 个${missingCount ? `，暂无数据 ${missingCount} 个` : ''}。</p>
    <ul class="audit-detection-results">${orderedRows
      .map(warningPresentation)
      .map((row) => {
        const rule = row.rule || run.response.rule;
        const operator = { gt: '>', gte: '≥', lt: '<', lte: '≤' }[rule?.healthyOperator];
        const unit = warningUnit(row.unit);
        const healthLine =
          operator && Number.isFinite(rule.healthy)
            ? ` · 健康条件 ${operator} ${rule.healthy}${unit}`
            : '';
        return `<li>
        <strong>${esc(row.objectName || row.objectKey)} · ${esc(row.status)}</strong>
        <p>${row.status === '暂无数据' ? '缺数原因 ' + esc(row.missingReason) : row.value === null ? '空值按任务规则正常（非实测达标）' : '检测值 ' + esc(row.value) + esc(unit) + esc(healthLine)}</p>
        <p>统计期间 ${esc(row.period)} · 数据截止 ${esc(warningTime(row.cutoffNote || row.cutoff, row.cutoffNote || row.cutoff))}</p>
        ${row.analysis && row.status !== '暂无数据' ? `<p><b>AI 分析</b> ${esc(row.analysis)}</p>` : ''}
        ${row.evidence ? `<p><b>检测依据</b> ${esc(row.evidence)}</p>` : ''}
      </li>`;
      })
      .join('')}</ul>`;
}

function warningChanges(run, events) {
  const changes = events.flatMap((event) =>
    (event.history || [])
      .filter((entry) => entry.runId === run.id && entry.result)
      .map(
        (entry) =>
          `<li><strong>${esc(event.scope)}</strong><p>${esc(entry.result)} · ${esc(warningText(entry.value))}</p></li>`,
      ),
  );
  return changes.length
    ? `<h3>本次涉及的预警对象</h3><ul class="audit-detection-results">${changes.join('')}</ul>`
    : '';
}

function notificationDetails(run, events, canRetry) {
  const jobs = events.flatMap((event) =>
    (event.notifications || [])
      .filter((job) => job.runId === run.id && job.kind !== 'test')
      .map((job) => ({ ...job, status: notificationState(job), eventStatus: event.eventStatus })),
  );
  if (run.notificationsDisabled && !jobs.length)
    return '<h3>消息通知</h3><p>本次检测未开启推送。</p>';
  if (!run.notificationRouting && !jobs.length && !run.notificationIssue) return '';
  const batches = new Map();
  for (const job of jobs) {
    const key =
      job.batchId ||
      JSON.stringify([
        job.taskId,
        job.runId,
        job.transport,
        job.credentialProfile || 'default',
        job.receiveIdType,
        job.receiveId ?? job.recipientName ?? job.id,
      ]);
    if (!batches.has(key)) batches.set(key, []);
    batches.get(key).push(job);
  }
  const matches = run.notificationRouting?.matches || [];
  return `<h3>消息通知</h3>${jobs.some((job) => job.status === '已发送' && job.messageId && job.transport === 'shared-feishu-app') ? '<p>' + esc(feishuReceiptHint) + '</p>' : ''}${run.notificationIssue ? `<p role="status">${esc(run.notificationIssue)}</p>` : ''}
    ${run.notificationRouting ? `<p>自动匹配 · 负责人配置版本 ${esc(run.notificationRouting.directoryRevision)}</p><ul class="audit-detection-results">${matches.map((row) => `<li><strong>${esc(row.objectName)}</strong><p>${row.recipients.map((person) => esc(person.name) + '（' + esc(person.account) + '）').join('、') || '未匹配有效负责人'}</p></li>`).join('')}</ul>` : ''}
    <ul class="audit-detection-results">${[...batches.values()]
      .map((batch) => {
        const [first] = batch;
        const states = [...new Set(batch.map((job) => job.status))].join('、');
        const retryable =
          canRetry &&
          /^[a-f0-9]{32}$/.test(first.batchId || '') &&
          batch.every(
            (job) =>
              job.status === '发送失败' &&
              !job.messageId &&
              !['已关闭', '已合并', '已归档'].includes(job.eventStatus),
          );
        const receipt = batch.find((job) => job.messageId);
        const time = first.sentAt || first.attemptedAt || first.at;
        const recipient = esc(first.recipientName || '未留存接收人');
        return `<li><strong>${recipient} · <span data-notification-state>${esc(states)}</span></strong><p>${batch.length} 项${time ? ' · ' + esc(date(time)) : ''}${receipt ? ' · 回执 ' + esc(receipt.messageId) : ''}${first.error ? ' · ' + esc(first.error) : ''}</p>${retryable ? `<button type="button" class="am-context-button" data-retry-notification="${esc(first.batchId)}" aria-label="补发给${recipient}">补发</button>` : ''}</li>`;
      })
      .join('')}</ul>`;
}

export function showRunResult(
  run,
  events = [],
  { currentEvents = () => events, canRetry = false } = {},
) {
  const view = modal('执行结果', '查看本次预警处理和 AI 逐对象检测明细。', () => {
    window.removeEventListener('gea-detection-updated', updateNotifications);
  });
  view.main.innerHTML = `<dl class="audit-summary">
    <div><dt>检测任务</dt><dd>${esc(run.name)}</dd></div>
    <div><dt>执行时间</dt><dd>${esc(date(run.at))}</dd></div>
    <div><dt>执行状态</dt><dd>${esc(run.status)}</dd></div>
    </dl>
    <h3>${run.status === '失败' ? '失败原因' : '预警处理结果'}</h3>
    <pre class="audit-pre">${esc(describeRunResult(run) || '暂无处理结果')}</pre>
    ${['成功', '部分成功'].includes(run.status) ? warningChanges(run, events) : ''}
    <section data-run-notifications></section>
    <p role="status" data-notification-feedback></p>
    ${detectionDetails(run)}`;
  const details = view.main.querySelector('[data-run-notifications]');
  const feedback = view.main.querySelector('[data-notification-feedback]');
  let markup,
    retryBatch,
    pending = false;
  function updateNotifications() {
    if (pending) return;
    const latest = currentEvents();
    if (retryBatch) {
      const job = latest
        .flatMap((event) => event.notifications || [])
        .find((item) => item.runId === run.id && item.batchId === retryBatch.id);
      if (
        job &&
        (job.status !== '发送失败' || job.attemptedAt !== retryBatch.at) &&
        ['已发送', '发送失败', '待核实', '已取消'].includes(job.status)
      ) {
        feedback.textContent =
          job.status === '已发送' && job.messageId
            ? '补发已获飞书回执'
            : '补发结果为' + job.status + (job.error ? '，' + job.error : '');
        retryBatch = undefined;
      }
    }
    const next = notificationDetails(run, latest, canRetry);
    if (next === markup) return;
    if (details.contains(document.activeElement)) view.mask.querySelector('[data-close]').focus();
    markup = next;
    details.innerHTML = next;
  }
  window.addEventListener('gea-detection-updated', updateNotifications);
  updateNotifications();
  details.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-retry-notification]');
    if (!button || pending) return;
    pending = true;
    feedback.textContent = '';
    const previous = currentEvents()
      .flatMap((event) => event.notifications || [])
      .find(
        (job) => job.runId === run.id && job.batchId === button.dataset.retryNotification,
      )?.attemptedAt;
    button.setAttribute('aria-disabled', 'true');
    try {
      const result = await call('detection', {
        op: 'retry-notification',
        runId: run.id,
        batchId: button.dataset.retryNotification,
      });
      if (result?.status !== '待发送') throw Error('补发结果待核实，请刷新执行记录');
      button.closest('li').querySelector('[data-notification-state]').textContent = result.status;
      if (button === document.activeElement) view.mask.querySelector('[data-close]').focus();
      button.remove();
      feedback.textContent = '已加入补发队列';
      retryBatch = { id: button.dataset.retryNotification, at: previous };
    } catch (error) {
      button.removeAttribute('aria-disabled');
      feedback.textContent = error.message || '补发失败，请刷新执行记录';
    } finally {
      pending = false;
      updateNotifications();
    }
  });
}
export function combineWarnings(_board, events, _range) {
  return events
    .filter(
      (e) => e.eventStatus === '活跃' || (e.eventStatus === '已恢复' && e.pendingClose === true),
    )
    .sort(
      (a, b) =>
        (a.level === '严重' ? 0 : 1) - (b.level === '严重' ? 0 : 1) ||
        String(b.lastChecked || b.first || '').localeCompare(
          String(a.lastChecked || a.first || ''),
        ),
    );
}
export async function openWarningList(board, context) {
  let unmountPager;
  let pageSize = 10;
  const view = modal(
    '预警列表',
    '当前预警按严重优先、最近检测优先展示；已恢复事件待用户关闭后进入历史。仅展示检测任务生成的预警；合并留痕默认隐藏。',
    () => unmountPager?.(),
  );
  let state,
    tab = 'active',
    query = '',
    showMerged = false,
    page = 0;
  view.main.innerHTML = '<p class="am-empty">正在读取预警记录…</p>';
  try {
    state = await call('detection', { op: 'list' });
  } catch (e) {
    view.main.innerHTML = `<p class="am-empty">${esc(e.message)}</p>`;
    return;
  }
  function draw() {
    if (!view.main.isConnected) return;
    unmountPager?.();
    const current = combineWarnings(board, state.events, context.cutoff);
    const history = state.events
      .filter(
        (e) =>
          e.eventStatus === '已归档' ||
          e.eventStatus === '已关闭' ||
          (e.eventStatus === '已恢复' && !e.pendingClose) ||
          (showMerged && e.eventStatus === '已合并'),
      )
      .sort((a, b) =>
        String(b.recoveredAt || b.lastChecked || b.first).localeCompare(
          String(a.recoveredAt || a.lastChecked || a.first),
        ),
      );
    const all = (tab === 'active' ? current : history).filter((e) =>
      (e.scope + ' ' + e.metric + ' ' + (e.period || ''))
        .toLowerCase()
        .includes(query.toLowerCase()),
    );
    const rows = all.slice(page * pageSize, (page + 1) * pageSize);
    view.main.innerHTML = `<div class="audit-tabs"><button data-tab="active" class="${tab === 'active' ? 'active' : ''}">当前预警 <b>${current.length}</b></button><button data-tab="history" class="${tab === 'history' ? 'active' : ''}">历史预警</button></div><div class="audit-tools"><input type="search" placeholder="搜索指标、对象或统计期间" aria-label="搜索预警" value="${esc(query)}">${tab === 'history' ? `<label><input type="checkbox" data-merged ${showMerged ? 'checked' : ''}>显示合并留痕</label>` : ''}<span>共 ${all.length} 条</span></div><div class="am-table audit-event-table"><table><thead><tr><th>异常对象 / 指标</th><th>检测范围 / 期间</th><th>风险 / 状态</th><th>来源</th><th>最近检测 / 恢复时间</th><th>操作</th></tr></thead><tbody>${rows.map((e) => `<tr><td><strong>${esc(e.scope)}</strong><small>${esc(warningText(e.metric))}</small></td><td>${esc(e.scopeType)}<small>${esc(e.period)}</small></td><td><span class="audit-status ${e.level === '严重' ? 'risk' : e.level === '健康' ? 'healthy' : 'warning'}">${esc(e.level || '预警')}</span><small>${esc(e.isSnapshot ? '即时风险' : e.eventStatus)}</small></td><td>${esc(e.source || '指标检测')}</td><td>${esc(date(e.recoveredAt || e.lastChecked || e.first))}</td><td><button data-detail="${esc(e.id)}">查看详情</button></td></tr>`).join('')}</tbody></table>${rows.length ? '' : `<div class="am-empty">${tab === 'active' ? '暂无活跃预警。检测到异常后将在这里展示。' : '暂无已关闭的历史预警。失败执行请在“执行记录”中查看。'}</div>`}</div><div data-audit-pager></div>`;
    view.main.querySelectorAll('[data-tab]').forEach(
      (b) =>
        (b.onclick = () => {
          tab = b.dataset.tab;
          page = 0;
          draw();
        }),
    );
    const search = view.main.querySelector('[type=search]');
    search.oninput = () => {
      query = search.value;
      page = 0;
      const pos = search.selectionStart;
      draw();
      const next = view.main.querySelector('[type=search]');
      next.focus();
      next.setSelectionRange(pos, pos);
    };
    view.main.querySelector('[data-merged]')?.addEventListener('change', (e) => {
      showMerged = e.target.checked;
      page = 0;
      draw();
    });
    unmountPager = mountPagination(view.main.querySelector('[data-audit-pager]'), {
      ariaLabel: '预警列表分页',
      page: page + 1,
      pageSize,
      totalCount: all.length,
      loading: false,
      onPageChange: (n) => {
        page = n - 1;
        draw();
      },
      onPageSizeChange: (size) => {
        pageSize = size;
        page = 0;
        draw();
      },
    });
    view.main.querySelectorAll('[data-detail]').forEach(
      (b) =>
        (b.onclick = () => {
          const row = all.find((e) => e.id === b.dataset.detail);
          openWarningDetail(row, context, () => {
            void ask(
              `请分析预警：${row.scope}，${row.metric}，统计期间${row.period}，数据截止${row.cutoff || context.cutoff}。依据：${row.range}；来源：${row.evidence}。区分事实与待核查原因。`,
            ).catch(() => {});
          });
        }),
    );
  }
  draw();
}
