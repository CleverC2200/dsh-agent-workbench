import { dayOffset, metricPeriodEnd, metricValue } from './metric-model.mjs';
import { metricSpecs } from './metric-definitions.mjs';
import { trendPeriods } from './trend-periods.mjs';

export async function readTrendPoint(key, spec, base, signal, load) {
  const metric = metricSpecs[key];
  if (!spec || spec.start >= spec.end) return null;
  const report = await load(spec.start, spec.end, signal, {
    singlePeriod: spec,
    base,
    summary: true,
    metadata: false,
    periodQueries: false,
    sections: [metric.section],
    changeKinds: metric.kind ? [metric.kind] : undefined,
    retryTransient: metric.kind === '1' ? false : undefined,
  });
  const result = report.periods.month;
  if (
    result.sections.some(
      (part) => part.status === 'error' || part.status === 'failed' || part.metricFailures?.[key],
    )
  )
    throw Error('趋势读取失败');
  return metricValue(result.metrics, key);
}
export function orderCard(metric, facts, escape) {
  const { key, status, target, unit } = metric;
  const snap = ['ages', 'stock'].includes(metricSpecs[key].section);
  const name = key === '货龄（>60天库存占比）' ? '60天+占比' : metric.label;
  const current = facts?.periods?.month;
  const raw = metricValue(current?.metrics, key);
  const threshold = target?.match(/^(?:全国)?[<>≤≥]([\d.]+)/)?.[1];
  const diff = raw == null || !threshold ? '—' : delta(raw - Number(threshold), { unit });
  const end = metricPeriodEnd(current, key);
  const range =
    end && current.start < end
      ? (snap ? '截至 ' : current.start.slice(5) + ' – ') + dayOffset(end, -1).slice(5)
      : '—';
  const comparison = (i) =>
    `<b title="${escape(metric.comparisonNotes?.[i] ?? '')}">${escape((metric.comparison?.[i] ?? '—').replace('%', 'pp'))}</b>`;
  const state = ['未达', '严重'].includes(status)
    ? 'bad'
    : status === '预警'
      ? 'warn'
      : status === '健康'
        ? ''
        : 'unknown';
  const wk =
    metric.footer?.replace(/^本周(作废率|改单率|准交率|满足率|货龄占比|可发货天数)\s*/, '') ?? '—';
  return `<button type="button" class="wb-kpi kpi" data-metric-question="${escape(key)}" aria-haspopup="dialog" aria-controls="orderTrend" aria-expanded="false" title="查看${escape(name)}趋势和去年同期数据">
 <span class="k-row"><span class="k-name">${icon}${escape(name)}</span><span class="k-badge wb-kpi-state ${state}">${escape(status)}</span></span>
 <span class="k-type" title="${escape(metric.formula ?? '')}"><b>${snap ? '库存快照' : '本月累计'}</b>${escape(range)}</span>
 <span class="k-value wb-kpi-main"><strong title="${escape(metric.coverageNote || metric.missingReason || '')}">${escape(metric.value)}</strong><span>${metric.value === '—' ? '' : escape(unit)}</span></span>
 <span class="k-facts wb-kpi-compare"><span class="k-row"><span>对比指标</span><span>变化量</span></span>
 <span class="k-row">本期环比${comparison(0)}</span><span class="k-row">本期同比${comparison(1)}</span>
 <span class="k-row w-val wb-kpi-foot" title="${escape(metric.footerNote ?? '')}"><span>本周<span class="order-sr">${escape(name)} </span></span><b>${escape(wk)}</b></span>
 <span class="k-row">周环比${comparison(2)}</span><span class="k-row">周同比${comparison(3)}</span></span>
 <span class="k-row k-goal" title="${escape(target || '无目标')}">${target ? '目标 ' + escape(target.split('（')[0]) : '无目标'}<b class="${state ? 'miss' : ''}">${diff}</b></span></button>`;
}
export function openOrderTrend(button, metric, facts, detail, load) {
  const document = button.ownerDocument;
  const dlg = document.getElementById('orderTrend');
  if (!dlg?.showModal) {
    detail(metric.key);
    return;
  }
  if (dlg.open) return;
  const $ = (selector) => dlg.querySelector(selector);
  const key = metric.key,
    snap = ['stock', 'ages'].includes(metricSpecs[key].section);
  const m = {
    name: key === '货龄（>60天库存占比）' ? '60天+占比' : metric.label,
    unit: key === '周转天数' ? '天' : '%',
    snap,
  };
  let request;
  const cache = new Map();
  const finish = () => {
    request?.abort();
    dlg.replaceChildren();
    dlg.onclick = null;
    dlg.onclose = null;
    button.setAttribute('aria-expanded', 'false');
    const next = button.isConnected
      ? button
      : [...document.querySelectorAll('#wbKpis [data-metric-question]')].find(
          (node) => node.dataset.metricQuestion === key,
        );
    next?.setAttribute('aria-expanded', 'false');
    next?.focus({ preventScroll: true });
  };
  dlg.onclose = finish;
  dlg.onclick = (e) => {
    if (e.target.closest('.x')) dlg.close();
    if (e.target.closest('[data-detail]')) {
      dlg.close();
      detail(key);
    }
    const choice = e.target.closest('[data-period]');
    if (choice) void show(+choice.dataset.period, true);
  };
  button.setAttribute('aria-expanded', 'true');
  dlg.showModal();
  void show(1, false);
  async function show(period, refocus) {
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    const spec = facts?.periods[period === 1 ? 'week' : 'month'];
    const modes = ['近 7 天', '近 12 周', '近 12 个月'];
    dlg.innerHTML = `<div class="trend-head"><h2 id="tr-title">${m.name}趋势</h2><button type="button" class="x" aria-label="关闭趋势">×</button></div>
 <div class="trend-tools"><div class="tranges">${modes.map((v, i) => `<button type="button" data-period="${i}" aria-pressed="${i === period}">${v}</button>`).join('')}</div>
 <div class="legend"><span><em class="t-now"></em>本期</span><span><em class="t-last"></em>去年同期</span></div>
 <button type="button" data-detail>生成明细表</button></div><p role="status"></p><div data-chart></div>`;
    $(refocus ? '[aria-pressed=true]' : '.x').focus({ preventScroll: true });
    const progress = $('[role=status]');
    if (!spec || spec.start >= metricPeriodEnd(spec, key)) {
      progress.textContent = '当前周期暂无可用数据';
      return;
    }
    const pts = trendPeriods(spec, period, snap);
    const jobs = [];
    let failures = 0;
    for (const p of [...pts].reverse()) {
      for (const [axis, range] of [
        ['x', p.actual],
        ['y', p.previous],
      ]) {
        if (!range) continue;
        const id = range.start + '/' + range.end;
        const existing = Object.values(facts.periods).find(
          (s) =>
            s?.metrics?.[key] &&
            !s.metrics[key].loading &&
            s.start < metricPeriodEnd(s, key) &&
            metricPeriodEnd(s, key) === range.end &&
            (snap || s.start === range.start),
        );
        if (existing) p[axis] = metricValue(existing.metrics, key);
        else if (cache.has(id)) p[axis] = cache.get(id);
        else
          jobs.push(async () => {
            try {
              const value = await readTrendPoint(key, range, facts.base ?? '', signal, load);
              if (signal.aborted) return;
              p[axis] = value;
              cache.set(id, value);
            } catch {
              if (!signal.aborted) failures++;
            }
          });
      }
    }
    const total = jobs.length;
    let completed = 0;
    const refresh = () => {
      progress.textContent = `正在读取同期数据… ${completed}/${total}`;
      draw(pts, m, period, $);
    };
    refresh();
    $('.tr-scroll').scrollLeft = $('.tr-scroll').scrollWidth;
    async function work() {
      while (dlg.open && !signal.aborted && jobs.length) {
        await jobs.shift()();
        if (signal.aborted || !dlg.open) return;
        completed++;
        if (completed < total && completed % 2 === 0) refresh();
      }
    }
    await Promise.all([work(), work()]);
    if (signal.aborted || !dlg.open) return;
    progress.textContent =
      (failures ? failures + ' 个时段查询失败，可重新选择周期重试。' : '') +
      '缺失数据以 — 显示，零值保留。';
    draw(pts, m, period, $);
  }
}
const icon =
  '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 2v15h16M5 12l4-5 4 3 5-7"/></svg>';
const num = (v) => (v == null ? '—' : v.toFixed(2)),
  sign = (v) => (v == null ? '—' : (v > 0 ? '+' : '') + num(v)),
  delta = (v, m) => (v == null ? '—' : sign(v) + (m.unit === '天' ? '天' : 'pp')),
  val = (v, m) => (v == null ? '—' : num(v) + m.unit);
function draw(pts, m, period, $) {
  const n = pts.length,
    W = 936,
    H = 255,
    L = 90,
    top = 24,
    bot = 232;
  const values = pts.flatMap((p) => [p.x, p.y]).filter(Number.isFinite);
  const mi = values.length ? Math.min(...values) : 0,
    ma = values.length ? Math.max(...values) : 1;
  const step =
    [0.2, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 10, 20].find((x) => x * 4 >= ma - mi) ??
    Math.ceil((ma - mi) / 4);
  const lo = Math.floor(mi / step) * step,
    hi = lo + 5 * step;
  const w = (W - L) / n,
    X = (i) => L + (i + 0.5) * w,
    Y = (v) => bot - ((v - lo) / (hi - lo)) * (bot - top),
    difference = (p) => (p.x == null || p.y == null ? null : p.x - p.y);
  const grid = Array.from({ length: 6 }, (_, i) => {
    const v = lo + i * step,
      y = Y(v);
    return `<path d="M${L - 10} ${y}H${W - 5}" stroke="#e2e6ec" stroke-dasharray="4 4"/><text x="${L - 20}" y="${y + 4}" text-anchor="end">${+v.toFixed(2)}${m.unit}</text>`;
  }).join('');
  function line(key, color) {
    let path = '',
      markers = '';
    pts.forEach((p, i) => {
      if (p[key] == null) return;
      const x = X(i),
        y = Y(p[key]);
      path += (pts[i - 1]?.[key] == null ? 'M' : 'L') + x + ' ' + y;
      markers +=
        key === 'x'
          ? `<circle cx="${x}" cy="${y}" r="3.6" stroke="${color}" stroke-width="2" fill="white"/>`
          : `<rect x="${x - 3}" y="${y - 3}" width="6" height="6" stroke="${color}" stroke-width="1.8" fill="white"/>`;
    });
    return `<path d="${path}" fill="none" stroke="${color}" stroke-width="${key === 'x' ? 2.7 : 2.1}" stroke-dasharray="${key === 'x' ? 'none' : '6 5'}" stroke-linejoin="round"/>${markers}`;
  }
  const tr = (label, f, tag = 'td') =>
    '<tr><th scope="row">' +
    label +
    '</th>' +
    pts.map((p, i) => `<${tag} data-x="${i}">${f(p)}</${tag}>`).join('') +
    '</tr>';
  const seriesName = ['当日', '当周', '当月'][period] + (m.snap ? '快照' : '实际');
  const selection = $('.t-grid .hit')?.dataset.x;
  if (!$('.t-plot'))
    $('[data-chart]').innerHTML =
      ` <div class="t-sums" aria-live="polite"></div><div class="tr-scroll"><div class="t-plot" tabindex="0" aria-label="${m.name}趋势，左右方向键逐期查看">
 <svg viewBox="0 0 ${W} ${H}" aria-hidden="true"></svg><div class="t-tip" hidden></div></div>
 <table class="t-grid" aria-label="${m.name}同期对比"></table></div>
 <p class="t-note">${['按去年同月同日对齐。', '每周一至周日，按去年相同周序对齐。', '按去年同月同一进度对齐。'][period]}${m.unit === '天' ? '差值单位为天。' : '差值单位为百分点（pp）。'} 可悬停或点选查看每期数据。</p>`;
  const plot = $('.t-plot'),
    tip = $('.t-tip'),
    gridEl = $('.t-grid');
  plot.querySelector('svg').innerHTML =
    `${grid}<line id="cursor" y1="12" y2="${bot}" stroke="#a9b2c1" stroke-dasharray="3 4"/>${line('y', '#60789a')}${line('x', '#c91029')}`;
  gridEl.innerHTML = `<thead>${tr(['日期', '截止日期', '月份'][period], (p) => p.label, 'th')}</thead><tbody>${tr(seriesName, (p) => val(p.x, m))}${tr('去年同期', (p) => val(p.y, m))}${tr('同比差值', (p) => delta(difference(p), m))}</tbody>`;
  let current = selection == null ? n - 1 : Number(selection);
  function highlight(i, bubble) {
    current = i;
    const p = pts[i],
      x = X(i);
    $('#cursor').setAttribute('x1', x);
    $('#cursor').setAttribute('x2', x);
    gridEl
      .querySelectorAll('[data-x]')
      .forEach((el) => el.classList.toggle('hit', +el.dataset.x === i));
    $('.t-sums').innerHTML =
      `<div><span>${i === n - 1 ? '最近一期' : '所选期间'}</span><b>${p.a}</b></div><div><span>${seriesName}</span><b>${val(p.x, m)}</b></div><div><span>去年同期 · ${p.b}</span><b>${val(p.y, m)}</b></div><div><span>同比差值</span><b>${delta(difference(p), m)}</b></div>`;
    tip.hidden = !bubble;
    if (bubble) {
      tip.innerHTML = `<b>${p.a}</b><div class="tiprow"><span><em class="t-now"></em>${seriesName}</span><b>${val(p.x, m)}</b></div><div class="tiprow"><span><em class="t-last"></em>去年同期</span><b>${val(p.y, m)}</b></div><div class="tiprow">同比差值<b>${delta(difference(p), m)}</b></div>`;
      const px = (x / W) * plot.clientWidth,
        sc = plot.parentElement;
      tip.style.left =
        (px - sc.scrollLeft > sc.clientWidth / 2 ? px - tip.offsetWidth - 14 : px + 14) + 'px';
    }
  }
  const byX = (e) => {
    const pos = plot.getBoundingClientRect();
    highlight(
      Math.min(n - 1, Math.max(0, Math.floor((((e.clientX - pos.left) * W) / pos.width - L) / w))),
      true,
    );
  };
  plot.onpointermove = byX;
  plot.onclick = byX;
  plot.onpointerleave = () => highlight(n - 1, false);
  plot.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    highlight(Math.min(n - 1, Math.max(0, current + (e.key === 'ArrowLeft' ? -1 : 1))), false);
    gridEl.querySelector('.hit').scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  gridEl.onpointermove = gridEl.onclick = (e) => {
    if (e.target.dataset.x != null) highlight(+e.target.dataset.x, false);
  };
  gridEl.onpointerleave = () => highlight(n - 1, false);
  highlight(current, !tip.hidden);
}
