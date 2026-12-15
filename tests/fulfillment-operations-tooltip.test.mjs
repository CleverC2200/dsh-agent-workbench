import test from 'node:test';
import assert from 'node:assert/strict';
import {
  operationsTooltip,
  operationsTooltipText,
} from '../prototypes/inventory-orderfulfillment/operations-tooltip.mjs';

test('canvas tooltips display separate business metrics without HTML or missing-value units', () => {
  assert.equal(
    operationsTooltipText(
      '郑州<br/><span style="color:red"></span>计划量：5,329,052件<br/>开单量：—件<br/>发货进度：NaN%',
    ),
    '郑州\n● 计划量：5,329,052件\n开单量：—\n发货进度：—',
  );
  assert.equal(
    operationsTooltipText('A &amp; B &lt;10 &gt;0<br><b>已确认</b>'),
    'A & B <10 >0\n已确认',
  );
});

test('all custom tooltip formatters retain coverage notes and wrap inside their chart', () => {
  const option = operationsTooltip({
    trigger: 'axis',
    formatter: (rows) => rows[0].name + '<br/>已确认小计；其余未知，不补零',
  });
  assert.equal(
    option.formatter([{ name: '华东' }]),
    '{heading|华东}\n已确认小计；其余未知，不补零',
  );
  assert.equal(option.confine, true);
  assert.equal(option.renderMode, 'richText');
  assert.equal(option.textStyle.overflow, 'break');
  assert.equal(operationsTooltip().formatter, undefined);
});
