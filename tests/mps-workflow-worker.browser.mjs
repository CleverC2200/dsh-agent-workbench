import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { mpsComputePlugin } from '../scripts/mps-compute-build.mjs';

test('opaque MPS page computes in a worker without blocking UI, preserves results and terminates cancelled work', async (t) => {
  const output = await build({
    stdin: {
      contents: `import {categorySourceInputs} from './static/mps/source/category-source-inputs.js';window.categorySourceInputs=categorySourceInputs;import {computeWorkflow} from './static/mps/source/workflow-worker-client.js'; import {buildMpsWorkflow} from './static/mps/source/workflow-inputs.js'; import {workflowPerformanceInput} from './tests/helpers/mps-workflow-fixture.mjs';window.workflowPerformanceInput=workflowPerformanceInput;window.computeWorkflow=computeWorkflow;window.buildMpsWorkflow=buildMpsWorkflow;`,
      resolveDir: process.cwd(),
    },
    plugins: [await mpsComputePlugin()],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
  });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const policy =
    "default-src 'none'; script-src 'unsafe-inline'; worker-src blob:; connect-src 'none'";
  await page.route('http://mps-worker.test/**', (route) => {
    const workerPage = route.request().url().endsWith('/worker');
    return route.fulfill({
      contentType: 'text/html',
      headers: workerPage ? { 'Content-Security-Policy': policy } : {},
      body: workerPage
        ? `<script>${output.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`
        : '<iframe sandbox="allow-scripts" src="/worker"></iframe>',
    });
  });
  await page.goto('http://mps-worker.test/');
  const frame = page.frames().find((item) => item.url().endsWith('/worker'));
  await frame.waitForFunction(() => window.computeWorkflow);
  const result = await frame.evaluate(async () => {
    const { draft, shipment, evaluation } = window.workflowPerformanceInput(200);
    draft.resourceAssignments = draft.resourceAssignments.filter((row) => row.code !== '0');
    const relations = {
      sources: {
        tunnels: [],
        sku_capacity: [],
        transfers: [
          {
            stat_period: '2026-11',
            target_base: '甲',
            material_code: '0',
            transfer_tag: 'ODM代工品',
            transfer_direction: '',
          },
        ],
      },
    };
    evaluation.weights = null;
    evaluation.sourceIssues = [];
    const expected = window.buildMpsWorkflow(draft, relations, shipment, evaluation);
    let created = 0;
    let terminated = 0;
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        created++;
      }
      terminate() {
        terminated++;
        super.terminate();
      }
    };
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    try {
      const actual = await window.computeWorkflow(
        draft,
        relations,
        shipment,
        evaluation,
        new AbortController().signal,
      );
      const snapshot = await window.computeWorkflow(
        draft,
        relations,
        shipment,
        evaluation,
        new AbortController().signal,
        { planOnly: true },
      );
      const { annual, ...early } = evaluation;
      const deferred = Promise.withResolvers();
      const staged = window.computeWorkflow(
        draft,
        relations,
        shipment,
        early,
        new AbortController().signal,
        {
          planOnly: true,
          annualRead: deferred.promise,
          categorySources: window.categorySourceInputs(draft),
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      deferred.resolve(annual);
      const delayed = await staged;
      const active = new AbortController();
      const cancelled = Promise.withResolvers();
      const pending = window.computeWorkflow(draft, relations, shipment, early, active.signal, {
        planOnly: true,
        annualRead: cancelled.promise,
      });
      active.abort();
      cancelled.resolve(annual);
      let aborted;
      try {
        await pending;
      } catch (error) {
        aborted = error.name;
      }
      const completed = await window.computeWorkflow(
        draft,
        relations,
        shipment,
        evaluation,
        new AbortController().signal,
      );
      delete draft.categoryDemand;
      draft.historicalIndicatorsRead = {
        status: 'failed',
        month: draft.month,
        error: '上游原因经过真实Worker消息返回',
      };
      const upstream = await window.computeWorkflow(
        draft,
        relations,
        shipment,
        evaluation,
        new AbortController().signal,
      );
      return {
        actual,
        snapshot,
        delayed,
        expected,
        completed,
        upstream: upstream.plan,
        aborted,
        ticks,
        created,
        terminated,
      };
    } finally {
      clearInterval(timer);
    }
  });
  assert.ok(result.actual.rows.length > 0);
  assert.ok(result.actual.plan.rows.some((row) => row.mainPlan > 0));
  assert.equal(
    new Set(result.actual.plan.rows.filter((row) => row.mainPlan > 0).map((row) => row.month)).size,
    3,
  );
  assert.ok(
    result.actual.plan.rows.some(
      (row) => row.supplyMode === 'odm' && row.odmArrival > 0 && row.mainPlan === 0,
    ),
  );
  assert.deepEqual(result.actual, result.expected);
  assert.deepEqual(result.completed, result.expected);
  assert.equal(result.aborted, 'AbortError');
  assert.ok(result.ticks > 0, 'the UI event loop remains responsive during computation');
  assert.equal(
    JSON.stringify(result.upstream).split('上游原因经过真实Worker消息返回').length - 1,
    1,
  );
  assert.ok(
    result.upstream.reportIssues
      .filter((row) => row.kind === '缺有效需求')
      .every((issue) =>
        result.upstream.reportCauseGroups.some((group) => group.id === issue.causeGroupId),
      ),
  );
  assert.deepEqual(result.snapshot.plan, result.expected.plan);
  assert.deepEqual(
    result.snapshot.categoryComputation.festival,
    result.expected.categoryComputation.festival,
  );
  assert.deepEqual(Object.keys(result.snapshot).sort(), ['categoryComputation', 'plan']);
  assert.deepEqual(result.delayed, result.snapshot);
  assert.equal(result.created, 6);
  assert.equal(result.terminated, 6);
});
