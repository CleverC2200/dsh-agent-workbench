import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { expect } from '@playwright/test';
import {
  mpsPageWithExactProductPeriod as mpsPage,
  waitForProductImport,
} from './helpers/mps-page.mjs';
import { authorPage } from './helpers/author-page.mjs';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
const evidence = process.env.MPS_DIALOG_EVIDENCE;
async function fixture(t) {
  return mpsPage(
    t,
    config,
    ({ queryId, parameters }) => {
      const fields = queryId.startsWith('products.')
        ? {
            stat_period: parameters.month,
            material_name: '测试产品',
            responsible_item: '点心',
            product_item: '包点',
          }
        : { sub_category: '点心', plannum_total: 8, allnum_total: 9 };
      const detail = queryId === 'products.detail' || queryId === 'facts.report';
      const rows = queryId.endsWith('.count')
        ? [{ total: queryId === 'products.count' ? 25 : queryId === 'facts.report.count' ? 46 : 0 }]
        : detail
          ? Array.from({ length: queryId === 'products.detail' ? 25 : 46 }, (_, index) => ({
              ...Object.fromEntries(
                config.queries[queryId].columns.map((column) => [column, null]),
              ),
              belong_base: '华南',
              material_code: `OUT${index}`,
              ...fields,
              ...(queryId === 'facts.report' && index === 45
                ? { plannum_total: 0, allnum_total: 0 }
                : {}),
            }))
          : [];
      return {
        rows,
        returnedColumns: config.queries[queryId].columns,
        configVersion: 'dialog-layout-fixture',
        totalRowCount: rows.length,
        offset: parameters.offset ?? 0,
        hasMorePages: false,
      };
    },
    { time: '2026-11-18T13:30:00+08:00' },
  );
}
async function capture(page, name) {
  if (!evidence) return;
  await mkdir(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/${name}.png` });
}
async function headerAtScrollTop(dialog, scroll) {
  await scroll.evaluate((element) => {
    element.scrollTop = 260;
  });
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
  const gap = await dialog
    .locator('thead')
    .first()
    .evaluate(
      (element, selector) => {
        const viewport = element.closest(selector);
        return element.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      },
      await scroll.getAttribute('class').then((value) => `.${value.split(' ')[0]}`),
    );
  assert.ok(Math.abs(gap) <= 1, `sticky header gap is ${gap}px`);
}

test('长表弹窗滚动后表头贴齐正文顶端，横向滚动和关闭保持可用', async (t) => {
  const { page, frame } = await fixture(t);
  await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
    name: '产品.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n华南,A,产品A,点心,系列,包点,OLD,老品',
    ),
  });
  const bell = frame.getByRole('button', { name: '池外销售提报，45 条', exact: true });
  await bell.click();
  const dialog = frame.getByRole('dialog', { name: '池外销售提报', exact: true });
  await expect(dialog.getByRole('row')).toHaveCount(46);
  await expect(dialog.getByRole('cell', { name: 'OUT45', exact: true })).toHaveCount(0);
  await capture(page, 'pool-before-scroll');
  const body = dialog.locator('.dc-dialog-body');
  await body.evaluate((element) => {
    element.scrollTop = 260;
  });
  await capture(page, 'pool-scrolled');
  await headerAtScrollTop(dialog, body);
  for (const width of [1920, 520]) {
    await page.setViewportSize({ width, height: 720 });
    await page.evaluate(() => {
      document.querySelector('#root').style.cssText = 'width:100%;height:100%;margin-left:0';
    });
    await headerAtScrollTop(dialog, body);
    if (width === 520) {
      const horizontalOffset = await body.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
        return element.scrollLeft;
      });
      assert.ok(horizontalOffset > 0);
    }
    const bounds = await dialog.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: innerWidth };
    });
    assert.ok(bounds.left >= 0 && bounds.right <= bounds.width);
    await expect(dialog.getByRole('button', { name: '关闭弹窗' })).toBeVisible();
    await capture(page, `pool-${width}`);
  }
  await dialog.getByRole('button', { name: '关闭弹窗' }).click();
  await expect(dialog).toHaveCount(0);
  await bell.click();
  await dialog.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('源明细保留吸顶和键盘横滚，表单弹窗保留留白及操作区', async (t) => {
  const page = await authorPage(t, { time: '2026-11-18T13:30:00+08:00' });
  await page.evaluate(() => window.openAuthor('mps', 1200));
  const frame = page.frameLocator('iframe');
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const form = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await form.getByLabel('评估月份', { exact: true }).fill('2026-12');
  await form.getByLabel('版本名称', { exact: true }).fill('弹窗验证');
  await capture(page, 'version-form-desktop');
  await form.getByRole('button', { name: '创建本地版本', exact: true }).click();
  const report = frame.getByRole('region', { name: '销售提报', exact: true });
  await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
    name: '产品.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n' +
        Array.from(
          { length: 30 },
          (_, index) => `华南,A${index},产品${index},点心,系列,包点,,`,
        ).join('\n'),
    ),
  });
  await frame.getByLabel('选择计划提报CSV', { exact: true }).setInputFiles({
    name: '提报.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n' +
        Array.from(
          { length: 30 },
          (_, index) => `2026-12,华南,A${index},产品${index},点心,系列,包点,8,9`,
        ).join('\n'),
    ),
  });
  await report.getByRole('button', { name: '预览当前明细', exact: true }).click();
  const source = frame.getByRole('dialog', { name: '计划提报 · 26-12 · 明细核对', exact: true });
  const sourceScroll = source.locator('.dc-table-scroll');
  await headerAtScrollTop(source, sourceScroll);
  await page.setViewportSize({ width: 820, height: 720 });
  await page.evaluate(() => {
    document.querySelector('#root').style.cssText = 'width:100%;height:100%;margin-left:0';
  });
  await headerAtScrollTop(source, sourceScroll);
  await sourceScroll.focus();
  await sourceScroll.press('ArrowRight');
  await expect
    .poll(() => sourceScroll.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  await expect(source.getByRole('button', { name: '下载明细', exact: true })).toBeVisible();
  await capture(page, 'source-preview-scrolled');
  await source.press('Escape');

  await page.setViewportSize({ width: 820, height: 640 });
  await page.evaluate(() => {
    document.querySelector('#root').style.cssText = 'width:100%;height:100%;margin-left:0';
  });
  for (const title of ['新建评估版本', '版本对比']) {
    await frame.getByRole('button', { name: title, exact: true }).click();
    const dialog = frame.getByRole('dialog', { name: title, exact: true });
    const padding = await dialog.locator('.dc-dialog-body').evaluate((element) => {
      const child = element.firstElementChild;
      return (
        child.getBoundingClientRect().left +
        parseFloat(getComputedStyle(child).paddingLeft) -
        element.getBoundingClientRect().left
      );
    });
    assert.equal(padding, 20);
    await expect(dialog.getByRole('button', { name: '关闭弹窗', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /^关闭(?:弹窗)?$/ })).toHaveCount(1);
    if (title === '新建评估版本') {
      await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeVisible();
      await expect(dialog.getByRole('button', { name: '创建本地版本', exact: true })).toBeVisible();
    } else {
      await expect(dialog.locator('.dc-dialog-footer')).toHaveCount(0);
    }
    await capture(page, `narrow-${title}`);
    await dialog.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
});

test('主数据弹窗嵌套表格保留吸顶、键盘横滚和固定下载操作', async (t) => {
  const { page, frame } = await fixture(t);
  await frame.getByRole('region', { name: '产品明细', exact: true }).locator('summary').click();
  await frame.getByRole('button', { name: '查看源表', exact: true }).click();
  const master = frame.getByRole('dialog', { name: '月主计划数据源', exact: true });
  await expect(master.getByRole('row'))
    .toHaveCount(26)
    .catch(async (error) => {
      t.diagnostic(await master.innerText());
      throw error;
    });
  const scroll = master.locator('.dc-table-scroll');
  await headerAtScrollTop(master, scroll);
  await scroll.focus();
  await scroll.press('ArrowRight');
  await expect.poll(() => scroll.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await expect(master.getByRole('button', { name: '下载当前页', exact: true })).toBeVisible();
  await capture(page, 'master-data-scrolled');
  await master.press('Escape');
  await expect(master).toHaveCount(0);
});

test('键盘打开弹窗后按Escape或关闭按钮，焦点回到仍存在的触发按钮', async (t) => {
  const { frame } = await fixture(t);
  for (const title of ['池外销售提报', '新建评估版本']) {
    const trigger = frame.getByRole('button', {
      name: title === '池外销售提报' ? '池外销售提报，45 条' : title,
      exact: true,
    });
    const dialog = frame.getByRole('dialog', { name: title, exact: true });
    for (const method of ['Escape', '关闭弹窗']) {
      await trigger.focus();
      await trigger.press('Enter');
      await expect(dialog).toBeVisible();
      if (title === '新建评估版本') await dialog.getByLabel('版本名称', { exact: true }).focus();
      else await dialog.locator('.dc-table-scroll').focus();
      if (method === 'Escape') await dialog.press('Escape');
      else await dialog.getByRole('button', { name: method, exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
  }
});

test('弹窗卸载不抢走父窗口或后来打开弹窗的焦点', async (t) => {
  const { page, frame } = await fixture(t);
  const trigger = frame.getByRole('button', { name: '新建评估版本', exact: true });
  const dialog = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  const close = dialog.getByRole('button', { name: '关闭弹窗', exact: true });
  await trigger.focus();
  await trigger.press('Enter');
  const composer = page.getByRole('textbox', { name: 'Core草稿接口fixture', exact: true });
  await composer.focus();
  await close.dispatchEvent('click');
  await expect(dialog).toHaveCount(0);
  await expect(composer).toBeFocused();

  await trigger.focus();
  await trigger.press('Enter');
  await frame.getByRole('button', { name: '版本对比', exact: true }).dispatchEvent('click');
  const compare = frame.getByRole('dialog', { name: '版本对比', exact: true });
  const compareClose = compare.getByRole('button', { name: '关闭弹窗', exact: true });
  await expect(compareClose).toBeFocused();
  await close.dispatchEvent('click');
  await expect(dialog).toHaveCount(0);
  await expect(compareClose).toBeFocused();
  await compare.press('Escape');
  await expect(compare).toHaveCount(0);
});

test('产品与版本表单在全宽和分屏按字段关系并排，正文与底部操作可独立滚动', async (t) => {
  const { page, frame } = await fixture(t);
  await frame.getByRole('region', { name: '产品明细', exact: true }).locator('summary').click();
  await frame.getByRole('button', { name: '新增产品', exact: true }).click();
  const product = frame.getByRole('dialog', { name: '新增产品', exact: true });
  for (const width of [1280, 680, 520]) {
    await page.locator('#root').evaluate((root, width) => {
      root.style.width = `${width + 300}px`;
    }, width);
    for (const [left, right] of [
      ['产品编码', '产品名称'],
      ['大类', '系列'],
      ['物料组', '物料组名称'],
      ['替换物料编码', '替换品名称'],
    ]) {
      const a = await product.getByLabel(left, { exact: true }).boundingBox();
      const b = await product.getByLabel(right, { exact: true }).boundingBox();
      assert.ok(
        Math.abs(a.y - b.y) <= 1 && a.x + a.width < b.x,
        `${width}px ${left}与${right}同行`,
      );
    }
    await expect(product.getByRole('button', { name: '新增', exact: true })).toBeVisible();
    await capture(page, `product-related-fields-${width}`);
  }
  await product.press('Escape');
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const version = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await capture(page, 'version-related-fields-520');
  await expect(version.getByLabel('参考版本', { exact: true })).toBeVisible();
  await version.press('Escape');
});

test('版本对比在宽窗和520分屏保留正文留白与完整选择框', async (t) => {
  const { page, frame } = await fixture(t);
  for (const width of [1280, 680, 520]) {
    await page.setViewportSize({ width: width + 300, height: 800 });
    await page.evaluate((contentWidth) => {
      document.querySelector('#root').style.cssText = 'width:100%;height:100%;margin-left:0';
      document.querySelector('iframe').style.width = `${contentWidth}px`;
    }, width);
    await frame.getByRole('button', { name: '版本对比', exact: true }).click();
    const dialog = frame.getByRole('dialog', { name: '版本对比', exact: true });
    const bounds = await dialog.locator('.dc-dialog-body').evaluate((body) => {
      const content = body.firstElementChild;
      const select = body.querySelector('select');
      const rect = select.getBoundingClientRect();
      const contentRect = content.getBoundingClientRect();
      const style = getComputedStyle(content);
      return {
        clientWidth: body.clientWidth,
        scrollWidth: body.scrollWidth,
        selectRight: rect.right,
        contentRight: contentRect.right - parseFloat(style.paddingRight),
        selectLeft: rect.left,
        contentLeft: contentRect.left + parseFloat(style.paddingLeft),
      };
    });
    assert.ok(bounds.scrollWidth <= bounds.clientWidth, `${width}px: ${JSON.stringify(bounds)}`);
    assert.ok(bounds.selectRight <= bounds.contentRight + 1, `${width}px: select clips padding`);
    assert.ok(bounds.selectLeft >= bounds.contentLeft - 1, `${width}px: select clips padding`);
    await expect(dialog.getByLabel('对比版本选择', { exact: true })).toBeVisible();
    await capture(page, `version-compare-${width}`);
    await dialog.press('Escape');
  }
});

test('历史发货明细放大，跨页查编码与名称，窄窗横滚固定识别列且下载保留全量', async (t) => {
  const page = await authorPage(t, { time: '2026-11-18T13:30:00+08:00' });
  await page.evaluate(() => window.openAuthor('mps', 1200));
  const frame = page.frameLocator('iframe');
  page.setDefaultTimeout(5000);
  const products = Array.from(
    { length: 62 },
    (_, i) => `郑州,H${1000 + i},${i === 61 ? '末页产品' : '产品' + i},汤圆,系列,组,,`,
  );
  await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
    name: '产品.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n' + products.join('\n'),
    ),
  });
  await waitForProductImport(page, 62);
  const rows = Array.from(
    { length: 62 },
    (_, i) => `2025-12,郑州,H${1000 + i},${i === 61 ? '末页产品' : '产品' + i},汤圆,系列,组,${i}`,
  );
  await frame.getByLabel('选择历史发货CSV', { exact: true }).setInputFiles({
    name: '历史发货.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n' + rows.join('\n')),
  });
  const history = frame.getByRole('region', { name: '历史同期发货' });
  await history.getByRole('button', { name: '预览当前明细', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '历史发货 · 25-12 · 明细核对' });
  await expect(dialog).toBeVisible();
  assert.ok((await dialog.boundingBox()).width > 1000);
  const filter = dialog.getByRole('searchbox');
  await expect(dialog.locator('tbody tr')).toHaveCount(25);
  await dialog.getByRole('button', { name: '下一页', exact: true }).click();
  await filter.fill(' h1061 ');
  await expect(dialog.locator('tbody tr')).toHaveCount(1);
  await expect(dialog.locator('tbody')).toContainText('末页产品');
  await filter.fill('找不到');
  await expect(dialog).toContainText('匹配 0 条');
  await filter.fill('末页产品');
  await expect(dialog.locator('tbody tr')).toHaveCount(1);
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '下载明细' }).click();
  const { mpsDownloadText } = await import('./helpers/mps-download.mjs');
  const text = await mpsDownloadText(await (await download).path());
  assert.match(text, /H1000/);
  assert.match(text, /H1061/);
  await dialog.getByRole('button', { name: '清空搜索' }).click();
  await expect(dialog.locator('tbody tr')).toHaveCount(25);
  await dialog.getByRole('button', { name: '关闭导出提示' }).click();
  await capture(page, 'history-wide');
  for (const width of [520, 360, 220]) {
    await page.setViewportSize({ width: width + 300, height: 720 });
    await page.evaluate(() => {
      document.querySelector('#root').style.cssText = 'width:100%;height:100%;margin-left:0';
    });
    const scroll = dialog.locator('.dc-table-scroll');
    await headerAtScrollTop(dialog, scroll);
    const metrics = await scroll.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
      const box = (element) => element.getBoundingClientRect();
      const key = (tag, field) => box(el.querySelector(tag + '[data-product="' + field + '"]'));
      const code = key('td', 'code');
      const name = key('td', 'name');
      const edge = innerWidth > 320 ? name.right : code.right;
      const header = el.querySelector('th:last-child');
      const quantities = [...el.querySelectorAll('tbody tr > td:last-child')].filter(
        (cell) => box(cell).top >= box(header).bottom && box(cell).bottom <= box(el).bottom,
      );
      const readable = (cell) => {
        const text = document.createRange();
        text.selectNodeContents(cell);
        const rect = text.getBoundingClientRect();
        const y = (rect.top + rect.bottom) / 2;
        return (
          rect.width > 0 &&
          rect.left >= edge &&
          rect.right <= box(el).right &&
          [rect.left + 1, rect.right - 1].every((x) =>
            cell.contains(document.elementFromPoint(x, y)),
          )
        );
      };
      return {
        width: innerWidth,
        scrolled: el.scrollLeft > 0,
        codeFixed: Math.abs(code.left - box(el).left) <= 1,
        nameFixed:
          Math.abs(name.left - code.right) <= 1 &&
          Math.abs(key('th', 'name').left - name.left) <= 1,
        header: header.textContent,
        numbers: quantities.map((cell) => cell.textContent),
        readable: [header, ...quantities].every(readable),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    await capture(page, 'history-' + width);
    assert.equal(metrics.width, width);
    assert.ok(
      metrics.scrolled && metrics.codeFixed && metrics.overflow <= 1,
      JSON.stringify(metrics),
    );
    assert.equal(metrics.nameFixed, width > 320);
    assert.match(metrics.header, /数量（件）/);
    assert.ok(metrics.numbers.length >= 3 && metrics.numbers.every((x) => /^\d+$/.test(x)));
    assert.ok(metrics.readable, JSON.stringify(metrics));
  }
  await dialog.press('Escape');
  await expect(dialog).toHaveCount(0);
});
