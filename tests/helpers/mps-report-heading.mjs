import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

export async function checkMpsReportHeading(
  page,
  { title, controls = [], download, table, report },
) {
  await expect(title).toHaveCount(1);
  if (download) {
    await expect(report.getByRole('button', { name: /^(下载|导出)/ })).toHaveCount(1);
    controls = [...controls, download];
  }
  for (const width of [1550, 755]) {
    await page.evaluate((width) => {
      document.getElementById('root').style.width = `${width + 300}px`;
    }, width);
    await expect
      .poll(() => page.locator('iframe').evaluate((element) => element.clientWidth))
      .toBe(width);
    const [heading, ...actions] = await Promise.all(
      [title, ...controls].map(async (element) => {
        await expect(element).toBeVisible();
        return element.boundingBox();
      }),
    );
    const [body, bounds] = await Promise.all([table.boundingBox(), report.boundingBox()]);
    const label = `${await title.innerText()} (${width}px)`;
    for (const action of actions) {
      assert.ok(
        action.x >= bounds.x && action.x + action.width <= bounds.x + bounds.width,
        `${label} 操作留在卡片内`,
      );
    }
    if (download) {
      const action = actions.at(-1);
      assert.ok(bounds.x + bounds.width - action.x - action.width <= 20, `${label} 下载靠右`);
    }
    const sameRow = width === 1550 ? actions : actions.slice(0, 1);
    for (const action of sameRow) {
      assert.ok(
        Math.abs(heading.y + heading.height / 2 - (action.y + action.height / 2)) <= 4,
        `${label} 标题和操作同排`,
      );
    }
    const bottom = Math.max(...[heading, ...actions].map(({ y, height }) => y + height));
    assert.ok(body && body.y >= bottom - 2 && body.y <= bottom + 12, `${label} 表头紧接抬头`);
  }
}
