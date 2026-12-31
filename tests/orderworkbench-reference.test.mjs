import { orderCard, openOrderTrend } from '../prototypes/inventory-orderworkbench/order-trends.mjs';
import {
  provinceAnalysis,
  provinceAnalysisContext,
} from '../prototypes/inventory-orderworkbench/province-analysis.mjs';
import { mountReportImport } from '../prototypes/inventory-orderworkbench/report-import.mjs';
import {
  projectReportImports,
  importedSummary,
  summarySupplement,
} from '../prototypes/inventory-orderworkbench/import-content.mjs';
import { createReportPersistence } from '../prototypes/inventory-orderworkbench/report-persistence.mjs';
import { achievementWorkbook } from '../prototypes/inventory-orderworkbench/achievement-workbook.mjs';
import { createFrameProgress } from '../business/shared/frame-progress.js';
import { metricDetailsRequest } from '../prototypes/inventory-orderworkbench/metric-details.mjs';
import { metricDefinition } from '../prototypes/inventory-orderworkbench/metric-definitions.mjs';
import { startDashboardTiming } from '../business/shared/dashboard-timing.js';
import {
  createWorkbenchPresentationCache,
  createWorkbenchEvidenceCache,
  createWorkbenchPeriodCacheLifecycle,
  createWorkbenchScopedFactsCache,
} from '../prototypes/inventory-orderworkbench/presentation-cache.mjs';
import { startWorkbenchStagedRead } from '../prototypes/inventory-orderworkbench/staged-facts.mjs';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { validHtmlViewState } from '../src/html-view-state.ts';
import { model, fixturePeriod } from './orderworkbench-data.test.mjs';
import {
  metricCalculationVersion,
  reusableWorkbenchFacts,
  compatibleWorkbenchFacts,
  retainableWorkbenchFacts,
} from '../prototypes/inventory-orderworkbench/metric-model.mjs';
import {
  shippableDaysTarget,
  performanceStyleVersion,
  metricTarget,
  workbenchMetricState,
} from '../prototypes/inventory-orderworkbench/performance-rules.mjs';

test('order workbench reference interactions', async () => {
  const dom = new JSDOM(readFileSync('prototypes/inventory-orderworkbench/index.html', 'utf8'), {
    url: 'https://workbench.test',
    runScripts: 'outside-only',
  });
  const { window } = dom;
  window.structuredClone = structuredClone;
  window.AbortController = AbortController;
  window.AbortSignal = AbortSignal;
  window.achievementWorkbook = achievementWorkbook;
  window.saveAchievementFile = async (file) => {
    window.downloadedWorkbook = file;
    return 'saved';
  };
  window.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  window.eval(
    readFileSync('prototypes/inventory-orderworkbench/frozen-columns.mjs', 'utf8').replace(
      'export function',
      'function',
    ),
  );
  Object.assign(window, {
    createDimensionAnalysis: () => ({ attach() {}, reset() {} }),
    provinceAnalysis,
    provinceAnalysisContext,
    provinceMetricReads: 0,
    loadWorkbenchProvinceMetric: async () => {
      window.provinceMetricReads++;
      return Object.fromEntries(
        ['month', 'yearMonth', 'previousMonth'].map((name) => [
          name,
          { status: 'ready', rows: [] },
        ]),
      );
    },
    loadWorkbenchProvinceCancellationReasons: async () => ({ status: 'ready', rows: [] }),
    loadWorkbenchProvinceOrderCounts: async () => ({ status: 'ready', rows: [] }),
    mountReportImport,
    projectReportImports,
    importedSummary,
    summarySupplement,
  });
  window.createReportPersistence = createReportPersistence;
  window.createFrameProgress = createFrameProgress;
  window.startDashboardTiming = startDashboardTiming;
  window.createWorkbenchPresentationCache = createWorkbenchPresentationCache;
  window.createWorkbenchEvidenceCache = createWorkbenchEvidenceCache;
  window.createWorkbenchPeriodCacheLifecycle = createWorkbenchPeriodCacheLifecycle;
  window.createWorkbenchScopedFactsCache = createWorkbenchScopedFactsCache;
  window.startWorkbenchStagedRead = startWorkbenchStagedRead;
  window.retainableWorkbenchFacts = retainableWorkbenchFacts;
  window.currentSessionId = () => 'order-reference-session';
  window.encodeReportRequest = async (request) => request;
  window.savedReports = new Map();
  window.savedEdits = new Map();
  window.call = async (method, request) => {
    assert.equal(method, 'workspace');
    const key = JSON.stringify(request.period);
    if (request.operation === 'load') {
      window.reportLoads = (window.reportLoads ?? 0) + 1;
      const snapshot = window.savedReports.get(key) ?? { version: 0, report: null };
      const edited = window.savedEdits.get(key);
      return {
        ...snapshot,
        scope: { key: 'reference-scope', base: '' },
        editVersion: edited?.version ?? 0,
        report: edited
          ? { ...(snapshot.report ?? { schemaVersion: 1, facts: null }), edits: edited.edits }
          : snapshot.report,
      };
    }
    if (window.rejectReportSaves) throw Error('WRITE_CONFIRMATION');
    if (request.operation === 'save-edits') {
      window.savedEdits.set(key, {
        version: request.expectedVersion + 1,
        edits: structuredClone(request.report.edits),
      });
      return { saved: true, version: request.expectedVersion + 1, requestId: request.requestId };
    }
    window.savedReports.set(key, {
      version: request.expectedVersion + 1,
      report: structuredClone(request.report),
    });
    return { saved: true, version: request.expectedVersion + 1, requestId: request.requestId };
  };
  const period = fixturePeriod();
  period.sections[0].rows = [];
  period.metrics = model.computeWorkbenchMetrics(period);
  window.liveFixture = {
    base: '郑州',
    complete: true,
    attributionVersion: 2,
    metricCalculationVersion,
    selected: 'month',
    periods: Object.fromEntries(
      ['month', 'week', 'previousMonth', 'yearMonth', 'previousWeek', 'yearWeek'].map((key) => [
        key,
        period,
      ]),
    ),
    directors: { status: 'ready', rows: [] },
    customers: { status: 'ready', rows: [] },
    customerManagers: { status: 'ready', rows: [] },
  };
  window.workbenchPresentation = model.workbenchPresentation;
  window.workbenchBaseIncluded = model.workbenchBaseIncluded;
  window.workbenchEvidence = model.workbenchEvidence;
  window.workbenchMetricDetail = model.workbenchMetricDetail;
  window.workbenchCellMissingReason = model.workbenchCellMissingReason;
  window.metricDetailsRequest = metricDetailsRequest;
  Object.assign(window, { orderCard, openOrderTrend });
  window.metricDefinition = metricDefinition;
  window.detailRequests = [];
  window.ask = async (text, context) => {
    window.detailRequests.push({ text, context });
  };
  window.shippableDaysTarget = shippableDaysTarget;
  window.performanceStyleVersion = performanceStyleVersion;
  window.metricTarget = metricTarget;
  window.workbenchMetricState = workbenchMetricState;
  window.metricCalculationVersion = metricCalculationVersion;
  window.reusableWorkbenchFacts = reusableWorkbenchFacts;
  window.compatibleWorkbenchFacts = compatibleWorkbenchFacts;
  window.Date = class extends Date {
    constructor(...args) {
      super(...(args.length ? args : ['2026-09-18T00:00:00Z']));
    }
    static now() {
      return Date.parse('2026-09-18T00:00:00Z') + (window.cacheClockOffset ?? 0);
    }
  };
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const errors = [];
  window.addEventListener('error', (event) => errors.push(event.error));
  try {
    const code = readFileSync('prototypes/inventory-orderworkbench/entry.js', 'utf8').replace(
      /^import .*;$/gm,
      '',
    );
    window.eval(
      'const ready=Promise.resolve(); const loadWorkbenchFacts=async(start,end,signal,options)=>{window.requestedPeriod={start,end};if(window.deferLoad)return new Promise(resolve=>window.pendingReads.push({resolve,progress:options.onProgress,signal,start,end}));return {...window.liveFixture,start,end}}; const createPageViewState=()=>({subscribe(fn){window.restoreView=fn},update(state){window.savedView=state}}); const draft=async()=>{}; const publishReport=(snapshot)=>{for(const type of ["click","change","submit"]) document.addEventListener(type,()=>{window.pageSnapshot=snapshot()}); window.pageSnapshot=snapshot(); return ()=>{window.pageSnapshot=snapshot()}};\n' +
        code,
    );
    const document = window.document;
    window.dispatchEvent(new window.Event('gea-session-changed'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(
      window.reportLoads,
      1,
      'initial Session notification and ready resolve share one live load',
    );
    window.dispatchEvent(new window.Event('gea-session-changed'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(
      window.reportLoads,
      1,
      'duplicate connected notifications do not restart a live report',
    );
    assert.equal(document.querySelectorAll('.wb-kpi').length, 6);
    assert.equal(window.pageSnapshot.consumerCode, 'order');
    assert.equal(window.pageSnapshot.mock, false);
    assert.equal(window.pageSnapshot.metrics.length, 6);
    assert.equal(window.pageSnapshot.metrics[2].value, '—');
    assert.equal(window.pageSnapshot.dimension.key, 'base-performance');
    assert.equal(window.pageSnapshot.dimension.unmet.length, 0);
    assert.equal(window.savedView.mode, 'week');
    assert.equal(window.savedView.week, '2026-09-14');
    assert.equal(window.requestedPeriod.start, '2026-09-14');
    assert.equal(window.requestedPeriod.end, '2026-09-21');
    assert.ok(window.pageSnapshot.improvements.length);
    assert.equal(document.querySelector('.assistant'), null);
    const click = (selector) => {
      const node = document.querySelector(selector);
      assert.ok(node, selector);
      node.click();
    };
    const submit = (id) =>
      document
        .getElementById(id)
        .dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    assert.ok(document.querySelector('#wbDimensionDownload svg[aria-hidden="true"]'));
    assert.equal(document.getElementById('wbDimensionDownload').title, '导出 Excel');
    click('#wbDimensionDownload');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(window.downloadedWorkbook.content instanceof Uint8Array);
    assert.match(window.downloadedWorkbook.filename, /基地维度达成分析.*xlsx$/);
    assert.equal(
      window.downloadedWorkbook.rowCount,
      document.querySelectorAll('#wbDimensionPanel .wb-performance-table tbody tr').length,
    );
    click('.wb-kpi');
    click('.wb-kpi');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(document.getElementById('wbDetailOverlay').hidden, true);
    assert.equal(window.detailRequests.length, 1);
    assert.match(window.detailRequests[0].text, /请生成郑州基地作废率指标明细/);
    assert.ok(window.detailRequests[0].text.length < 180);
    assert.doesNotMatch(window.detailRequests[0].text, /页面指标快照|页面基地分组/);
    assert.match(
      window.detailRequests[0].context.metricDetails.agentPrompt,
      /operations-order-kpi-details.*作废率指标明细/,
    );
    assert.match(window.detailRequests[0].context.metricDetails.agentPrompt, /页面指标快照/);
    assert.equal(
      window.detailRequests[0].context.metricDetails.displayText,
      window.detailRequests[0].text,
    );
    assert.equal(window.detailRequests[0].context.consumerCode, 'order');
    click('#periodPickerTrigger');
    assert.equal(document.getElementById('periodPickerMenu').hidden, false);
    click('[data-period-week="2026-08-31"]');
    assert.equal(window.savedView.mode, 'week');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(window.requestedPeriod.start, '2026-09-01');
    assert.equal(window.requestedPeriod.end, '2026-09-07');
    assert.equal(document.getElementById('reportPersistenceStatus').dataset.state, 'loaded');
    assert.equal(window.pageSnapshot.filters.base, '郑州');
    assert.equal(
      window.savedReports.size,
      0,
      'viewing periods does not write full metric snapshots',
    );
    assert.equal(
      validHtmlViewState('inventory-orderworkbench', { ...window.savedView, version: 1 }),
      true,
    );
    click('#periodPickerTrigger');
    click('[data-period-all]');
    await new Promise((resolve) => setTimeout(resolve, 0));
    click('[data-wb-summary-edit]');
    document.getElementById('wbSummaryPositiveInput').value = '测试正向结论';
    submit('wbSummaryEditForm');
    assert.equal(
      document.querySelector('[data-wb-summary-content="positive"]').textContent,
      '测试正向结论',
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(
      [...window.savedEdits.values()].some(
        (value) => value.edits.summary.positive === '测试正向结论',
      ),
    );
    assert.equal(window.pageSnapshot.summary.positive, '测试正向结论');
    click('[data-wb-add-unmet="base"]');
    const entity = document.getElementById('wbUnmetEntity');
    entity.value = [...entity.options].find((option) => option.value).value;
    document.getElementById('wbUnmetTitleInput').value = '测试未达成';
    document.getElementById('wbUnmetReasonInput').value = '测试原因';
    document.getElementById('wbUnmetMeasureInput').value = '测试措施';
    submit('wbUnmetAddForm');
    assert.match(document.getElementById('wbDimensionPanel').textContent, /测试未达成/);
    click('[data-wb-dimension-tab="item-performance"]');
    click('[data-wb-add-unmet="item"]');
    const itemEntity = document.getElementById('wbUnmetEntity');
    assert.deepEqual([...itemEntity.options].map((option) => option.value).filter(Boolean), [
      '小水饺',
    ]);
    assert.equal(document.getElementById('wbUnmetAddTitle').textContent, '添加品项未达成项');
    itemEntity.value = '小水饺';
    document.getElementById('wbUnmetTitleInput').value = '品项选择验证';
    document.getElementById('wbUnmetReasonInput').value = '品项原因';
    document.getElementById('wbUnmetMeasureInput').value = '品项措施';
    submit('wbUnmetAddForm');
    assert.match(document.getElementById('wbDimensionPanel').textContent, /小水饺｜品项选择验证/);
    click('[data-wb-edit-unmet]');
    assert.equal(document.getElementById('wbUnmetEntity').value, '小水饺');
    click('#wbUnmetAddCancel');
    const metricNode = document.querySelector('#wbKpis .wb-kpi');
    let missingReasonReads = 0;
    const readMissingReason = window.workbenchCellMissingReason;
    window.workbenchCellMissingReason = (...args) => {
      missingReasonReads++;
      return readMissingReason(...args);
    };
    for (let repeat = 0; repeat < 3; repeat++)
      for (const button of document.querySelectorAll('[data-wb-dimension-tab]')) {
        button.click();
        assert.equal(document.querySelector('#wbKpis .wb-kpi'), metricNode);
        assert.equal(window.pageSnapshot.dimension.key, button.dataset.wbDimensionTab);
      }
    assert.ok(
      missingReasonReads < 50,
      `table rendering recalculated ${missingReasonReads} cell diagnostics`,
    );
    click('[data-wb-reference-add]');
    document.getElementById('wbReferenceName').value = '月度报告';
    document.getElementById('wbReferenceUrl').value = 'https://example.com/report';
    submit('wbReferenceForm');
    assert.equal(document.querySelector('#wbReferenceList a').href, 'https://example.com/report');
    click('[data-wb-improvement-add="short"]');
    for (const field of document.querySelectorAll(
      '#wbImprovementAddFields input, #wbImprovementAddFields textarea',
    ))
      field.value = '测试改善';
    submit('wbImprovementAddForm');
    assert.match(document.querySelector('.wb-improvement-table').textContent, /测试改善/);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(
      [...window.savedEdits.values()].some((value) =>
        value.edits.improvements.flat(2).some((cell) => cell.text === '测试改善'),
      ),
    );
    click('#periodPickerTrigger');
    click('[data-period-week="2026-08-31"]');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.notEqual(
      document.querySelector('[data-wb-summary-content="positive"]').textContent,
      '测试正向结论',
    );
    click('#periodPickerTrigger');
    click('[data-period-all]');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(
      document.querySelector('[data-wb-summary-content="positive"]').textContent,
      '测试正向结论',
    );
    assert.equal(document.querySelector('#wbReferenceList a').href, 'https://example.com/report');
    assert.match(document.querySelector('.wb-improvement-table').textContent, /测试改善/);
    window.rejectReportSaves = true;
    click('[data-period-month="2026-08"]');
    await new Promise((resolve) => setTimeout(resolve, 0));
    click('[data-wb-summary-edit]');
    document.getElementById('wbSummaryPositiveInput').value = '保存失败时保留的编辑';
    submit('wbSummaryEditForm');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(document.getElementById('reportPersistenceStatus').dataset.state, 'error');
    click('[data-period-month="2026-09"]');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.match(document.getElementById('periodPickerValue').textContent, /2026年9月/);
    window.rejectReportSaves = false;
    window.dispatchEvent(new window.Event('gea-identity-changed'));
    window.savedReports.clear();
    window.savedEdits.clear();
    window.deferLoad = true;
    window.pendingReads = [];
    click('#periodPickerTrigger');
    click('[data-period-month="2026-08"]');
    window.dispatchEvent(new window.Event('gea-session-changed'));
    assert.deepEqual(
      [...document.querySelectorAll('[data-period-month]')].map((node) => node.dataset.periodMonth),
      ['2026-09', '2026-08', '2026-07'],
    );
    assert.equal(
      document.querySelector('[data-period-month="2026-08"]').getAttribute('aria-pressed'),
      'true',
    );
    const partial = {
      ...window.liveFixture,
      complete: false,
      periods: { month: period },
      directors: { status: 'loading', rows: [] },
    };
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.pendingReads[0].progress(partial);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(document.querySelector('.wb-kpi-main strong').textContent, '10.00');
    assert.match(document.querySelector('.wb-kpi-compare').textContent, /加载中/);
    assert.equal(window.pageSnapshot.evidence.complete, false);
    const savesBeforeEdit = JSON.stringify([...window.savedReports]);
    click('[data-wb-summary-edit]');
    assert.equal(document.getElementById('wbSummaryEditOverlay').hidden, false);
    document.getElementById('wbSummaryPositiveInput').value = '对比加载时编辑的摘要';
    submit('wbSummaryEditForm');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(document.getElementById('reportPersistenceStatus').dataset.state, 'saved');
    assert.equal(
      JSON.stringify([...window.savedReports]),
      savesBeforeEdit,
      'partial facts must not be saved',
    );
    const leave = new window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    assert.equal(leave.defaultPrevented, false);
    click('[data-period-month="2026-07"]');
    assert.match(document.getElementById('periodPickerValue').textContent, /2026年7月/);
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.pendingReads[0].resolve(window.liveFixture);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.match(
      document.getElementById('periodPickerValue').textContent,
      /2026年7月/,
      'background save must not change selected period',
    );
    assert.ok(
      [...window.savedEdits.values()].some(
        (value) => value.edits.summary.positive === '对比加载时编辑的摘要',
      ),
      'cancelling inactive reads does not cancel independently saved edits',
    );
    assert.equal(window.pendingReads[0].signal.aborted, true);
    click('[data-period-month="2026-08"]');
    assert.match(document.getElementById('periodPickerValue').textContent, /2026年8月/);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const resumed = window.pendingReads.at(-1);
    resumed.progress(partial);
    assert.equal(
      document.querySelector('[data-wb-summary-content="positive"]').textContent,
      '对比加载时编辑的摘要',
    );
    resumed.resolve(window.liveFixture);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(document.getElementById('reportPersistenceStatus').dataset.state, 'loaded');
    assert.equal(
      window.savedReports.size,
      0,
      'completed metric loads remain in memory without background database writes',
    );
    assert.ok(
      [...window.savedEdits.values()].some(
        (value) => value.edits.summary.positive === '对比加载时编辑的摘要',
      ),
    );
    click('[data-period-month="2026-07"]');
    assert.ok(
      document.querySelector('[data-period-month="2026-09"]'),
      'the current month remains available after selecting older months',
    );
    const readCount = window.pendingReads.length;
    const provinceReadCount = window.provinceMetricReads;
    const loadsBeforeCache = window.reportLoads;
    window.cacheClockOffset = 19 * 60 * 1000;
    click('[data-period-month="2026-08"]');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(
      window.pendingReads.length,
      readCount,
      'returning to a completed period must reuse the scoped cache',
    );
    assert.equal(
      document.querySelector('[data-wb-summary-content="positive"]').textContent,
      '对比加载时编辑的摘要',
    );
    assert.equal(
      window.reportLoads,
      loadsBeforeCache,
      '19-minute cache avoids database report reload',
    );
    window.dispatchEvent(new window.Event('gea-session-changing'));
    assert.equal(document.querySelector('.wb-kpi-main strong').textContent, '—');
    window.dispatchEvent(new window.Event('gea-session-changed'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(
      window.reportLoads,
      loadsBeforeCache,
      'returning from another page to the same Session must not reload cached reports',
    );
    assert.equal(
      window.pendingReads.length,
      readCount,
      'cross-page reconnect must not restart metric queries',
    );
    assert.ok(provinceReadCount > 0);
    assert.equal(window.provinceMetricReads, provinceReadCount);
    assert.equal(
      document.querySelector('[data-wb-summary-content="positive"]').textContent,
      '对比加载时编辑的摘要',
    );
    click('[data-period-month="2026-07"]');
    window.cacheClockOffset = 21 * 60 * 1000;
    click('[data-period-month="2026-08"]');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(
      window.reportLoads,
      loadsBeforeCache + 1,
      'expired cache revalidates through the governed report channel',
    );
    click('[data-period-month="2026-07"]');
    window.pendingReads[0].progress(window.liveFixture);
    assert.equal(document.querySelector('.wb-kpi-main strong').textContent, '—');
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.dispatchEvent(new window.Event('gea-identity-changed'));
    window.pendingReads[1].progress(partial);
    for (const read of window.pendingReads) read.resolve(window.liveFixture);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(
      [...document.querySelectorAll('.wb-kpi-main strong')].every(
        (node) => node.textContent === '—',
      ),
    );
    assert.deepEqual(errors, []);
  } finally {
    window.close();
  }
});
