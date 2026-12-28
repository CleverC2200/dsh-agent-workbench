import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { expect } from '@playwright/test';
import * as XLSX from 'xlsx-republish';

const columns =
  '分级 所属基地 库存组织 大区 省区 区域名称 客户类型 客户组名称 客户编码 客户名称 产品大类 物料组编码 物料组名称 产品编码 产品名称 状态 纠偏状态 月份 月初计划 纠偏计划（客户） 纠偏计划（品类） 纠偏后计划 月初计划额 纠偏后计划额'.split(
    ' ',
  );
const scenarios = {
  normal: { rows: [1, 2, 3] },
  statusOnly: { rows: [1, 2, 3], listDenied: true },
  codeOnly: { rows: [1, 2, 3], listDenied: true },
  supplement: { rows: [1, 2, 3], masked: 2 },
  mixed: { rows: [1, 2], masked: 2, denied: [3] },
  alternate: { rows: [1, 3], masked: 1, denied: [2] },
  all: { rows: [], denied: [1, 2, 3] },
  session: { rows: [] },
  technical: { rows: [] },
  stale: { rows: [] },
  partial: { rows: [] },
  foreign: { rows: [] },
};

function inject({ name, masked, denied = [] }) {
  window.exportBehavior = name;
  window.exportFailures = [];
  window.exportProbe = (part, version) => {
    const reject = (code, status) => {
      window.exportFailures.push({ part, version, code, status });
      throw Object.assign(Error(code), { name: 'BackendHttpError', code, status });
    };
    if (part === 'list' && version === 'Z') {
      if (name === 'statusOnly') reject('', 403);
      if (name === 'codeOnly') reject('SALES_PLAN_FORBIDDEN', 502);
    }
    if (part === 'details' && denied.includes(Number(version.slice(1))))
      reject('SALES_PLAN_FORBIDDEN', 403);
    if (part !== 'facts') return;
    if (version === 'v' + masked) reject('ROW_SCOPE_DENIED', masked === 1 ? 403 : 502);
    if (name === 'session' && version === 'v2') reject('SESSION_EXPIRED', 401);
    if (name === 'technical' && version === 'v2') reject('SERVICE_UNAVAILABLE', 502);
    if (name === 'stale' && version === 'v1') window.fixtureRows[0].versionId = 'v-next';
  };
}

function expectedRow(n, masked) {
  const row = [
    '工厂级',
    '基地' + n,
    n === 1 ? '补查库存组织' : '总部库存',
    '大区' + n,
    '省区' + n,
    '销售组' + n,
    '经销商',
    '组',
    'd' + n,
    '客户' + n,
    '汤圆',
    '0001',
    '组',
    'skuv' + n,
    '汤圆',
    '销售已提报',
    0,
    '2026-10',
    20,
    0,
    0,
    20,
    200,
    200,
  ];
  if (masked === n) for (const index of [0, 2, 6, 7, 11, 12]) row[index] = null;
  return row;
}

function checkFile(bytes, { rows, masked }) {
  const book = XLSX.read(bytes, { type: 'buffer' });
  assert.deepEqual(book.SheetNames, ['月度计划']);
  const sheet = book.Sheets['月度计划'];
  assert.ok(!Object.values(sheet).some((cell) => cell?.f));
  const values = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null });
  assert.deepEqual(values, [columns, ...rows.map((n) => expectedRow(n, masked))]);
}

export function monthlyExportChecks(openWorkbench) {
  for (const [name, scenario] of Object.entries(scenarios)) {
    test('monthly-export/' + name, { timeout: 30000 }, async (t) => {
      const { page, pageErrors, externalRequests } = await openWorkbench(t);
      await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
      await expect(
        page.locator('[data-testid^="regional-approval-month-plan-"]').first(),
      ).toContainText('¥200');
      const button = page.getByRole('button', { name: '导出月度计划报表', exact: true });
      const downloads = [];
      page.on('download', (file) => downloads.push(file));
      await page.evaluate(inject, { name, ...scenario });
      await button.click();
      await expect(button).toBeEnabled({ timeout: 8000 });
      await expect(page.getByRole('alert').last()).toBeVisible({ timeout: 5000 });
      if (scenario.rows.length && !downloads.length)
        await page.waitForEvent('download', { timeout: 2000 }).catch((error) => {
          if (error.name !== 'TimeoutError') throw error;
        });
      if (!scenario.rows.length) await page.waitForTimeout(450);
      const feedback = (await page.getByRole('alert').allTextContents()).join(' ');
      const { failures, months, writes } = await page.evaluate(() => ({
        failures: window.exportFailures,
        months: window.exportMonths,
        writes:
          window.coverageCalls.write + window.coverageCalls.draftWrite + window.coverageCalls.model,
      }));
      assert.equal(writes, 0);
      assert.equal(externalRequests(), 0);
      assert.deepEqual(pageErrors, []);
      assert.ok(months.length > 0 && months.every((month) => month === '2026-10'));
      if (scenario.listDenied) assert.ok(failures.some((e) => e.part === 'list'));
      if (scenario.masked) assert.ok(failures.some((e) => e.code === 'ROW_SCOPE_DENIED'));
      if (scenario.denied) assert.ok(failures.some((e) => e.code === 'SALES_PLAN_FORBIDDEN'));
      const bytes = downloads.length === 1 ? await readFile(await downloads[0].path()) : null;
      const dir = process.env.MONTHLY_EXPORT_EVIDENCE;
      if (dir && bytes) await writeFile(join(dir, name + '.xlsx'), bytes, { flag: 'wx' });
      const proof = {
        name,
        feedback,
        failures,
        months,
        writes,
        downloads: downloads.length,
        sha256: bytes && createHash('sha256').update(bytes).digest('hex'),
        passed: false,
      };
      try {
        assert.equal(downloads.length, Number(scenario.rows.length > 0));
        if (bytes) checkFile(bytes, scenario);
        if (scenario.masked) assert.match(feedback, /对应单元格已留空/);
        if (scenario.denied || scenario.listDenied)
          assert.match(feedback, name === 'all' ? /当前权限范围内没有可导出/ : /已跳过无权读取/);
        if (!scenario.rows.length && !scenario.denied)
          assert.match(feedback, /未产生文件|未生成文件/);
        proof.passed = true;
      } finally {
        if (dir)
          await writeFile(join(dir, name + '.json'), JSON.stringify(proof, null, 2), {
            flag: 'wx',
          });
      }
    });
  }
}
