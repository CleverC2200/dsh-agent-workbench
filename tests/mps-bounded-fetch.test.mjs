import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readUnitWeights } from '../static/mps/source/unit-weights.js';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
let receive, execute;
const port = {
  start() {},
  postMessage(message) {
    if (message.type !== 'request') return;
    Promise.resolve(execute(message.parameters)).then(
      (result) => port.onmessage({ data: { type: 'response', id: message.id, result } }),
      (error) =>
        port.onmessage({ data: { type: 'response', id: message.id, error: error.message } }),
    );
  },
};
globalThis.window = {
  parent: { postMessage() {} },
  location: { href: 'https://mps.test/' },
  addEventListener(name, handler) {
    if (name === 'message') receive = handler;
  },
  dispatchEvent() {},
};
globalThis.document = {
  referrer: 'https://mps.test/',
  getElementById: () => ({ textContent: JSON.stringify(config) }),
};
const { readCapacityAnnual } = await import('../static/mps/source/master-data.js');
function connectSource() {
  receive({
    source: window.parent,
    origin: 'https://mps.test',
    ports: [port],
    data: {
      protocol: 'gea-html-v2',
      type: 'connect',
      context: { session: 'test', plugin: 'mps' },
    },
  });
}
connectSource();

const response = (queryId, rows, configVersion = 'v1') => ({
  rows,
  configVersion,
  returnedColumns: config.queries[queryId].columns,
  rejectedColumns: [],
});

test('年度产能按20000行批读，保留原全源计数、空SKU剔除数及尾页', async () => {
  const source = Array.from({ length: 20001 }, (_, index) => ({
    ...Object.fromEntries(config.queries['annual.detail'].columns.map((column) => [column, null])),
    stat_month: 'Jul-26',
    belong_base: '华东',
    material_code: String(index),
    demand_qty: index,
  }));
  const calls = [];
  execute = ({ queryId, parameters }) => {
    calls.push({ queryId, parameters });
    return response(
      queryId,
      queryId === 'annual.count'
        ? [{ total: 22002 }]
        : queryId === 'annual.capacity.count'
          ? [{ total: source.length }]
          : source
              .slice(parameters.offset, parameters.offset + parameters.page_size)
              .map((row) => ({ ...row, page_scope_total: source.length, page_row_present: 1 })),
    );
  };
  const result = await readCapacityAnnual(['2026-07']);
  assert.deepEqual(
    result.rows,
    source.map((row) => ({
      month: '2026-07',
      base: '华东',
      code: row.material_code,
      quantity: row.demand_qty,
    })),
  );
  assert.equal(result.excludedRows, 2001);
  assert.deepEqual(
    calls.map((call) => call.queryId),
    [
      'annual.count',
      'annual.capacity.calculation.atomic',
      'annual.capacity.calculation.atomic',
      'annual.count',
    ],
  );
  assert.deepEqual(calls[0].parameters.months, ['2026-07', 'Jul-26', '2026年7月', '2026-7']);
  assert.deepEqual(
    calls
      .filter((call) => call.queryId === 'annual.capacity.calculation.atomic')
      .map((call) => [call.parameters.page_size, call.parameters.offset]),
    [
      [20000, 0],
      [20000, 20000],
    ],
  );
});

test('件吨401编码按200分三批且最多两批并行，保留多渠道尾页及输入排序', async () => {
  const codes = Array.from({ length: 401 }, (_, index) => String(index).padStart(3, '0'));
  const rows = codes.flatMap((material_code) => [
    { material_code, channel_name: '经销', ton_per_piece: 0.01 },
    ...(material_code === '000'
      ? [{ material_code, channel_name: '直营', ton_per_piece: 0.02 }]
      : []),
  ]);
  const batches = [];
  let active = 0,
    peak = 0,
    requests = 0;
  const result = await readUnitWeights(
    config,
    async (_request, { queryId, values }) => {
      requests++;
      const key = values.codes[0];
      const selected = rows.filter((row) => values.codes.includes(row.material_code));
      assert.equal(queryId, 'unit-weights.atomic');
      batches.push(values.codes);
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, key === '000' ? 5 : 0));
      active--;
      return response(
        queryId,
        selected
          .slice(values.offset, values.offset + values.page_size)
          .map((row) => ({ ...row, page_scope_total: selected.length, page_row_present: 1 })),
      );
    },
    [...codes].reverse().concat([' 000 ', '']),
  );
  assert.deepEqual(result.rows, rows);
  assert.deepEqual(result.codes, codes);
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [200, 200, 1],
  );
  assert.equal(peak, 2);
  assert.equal(requests, 3);
  assert.equal(result.configVersion, 'v1');
});

test('件吨系数同页计数允许空集，拒绝漏行、重复及越界编码', async () => {
  const row = {
    material_code: 'A',
    channel_name: '直营',
    ton_per_piece: 0.02,
    page_scope_total: 2,
    page_row_present: 1,
  };
  const read = (rows) =>
    readUnitWeights(config, async (_request, { queryId }) => response(queryId, rows), ['A']);
  assert.deepEqual(
    (
      await read([
        {
          material_code: null,
          channel_name: null,
          ton_per_piece: null,
          page_scope_total: 0,
          page_row_present: null,
        },
      ])
    ).rows,
    [],
  );
  await assert.rejects(read([row]), /分页行数/);
  await assert.rejects(read([row, row]), /重复业务键/);
  await assert.rejects(read([{ ...row, material_code: 'B', page_scope_total: 1 }]), /请求范围外/);
});

test('年度产能超限时按原范围和完整计数缩小分页，拒绝不一致尾页', async () => {
  const sizes = [];
  execute = ({ queryId, parameters }) => {
    if (queryId.endsWith('.count')) return response(queryId, [{ total: 5001 }]);
    sizes.push([parameters.page_size, parameters.offset]);
    if (parameters.page_size > 5000) return Promise.reject(Error('GEA_SQL_RESULT_TOO_LARGE'));
    return response(
      queryId,
      Array.from({ length: parameters.offset === 0 ? 5000 : 1 }, (_, index) => ({
        ...Object.fromEntries(config.queries[queryId].columns.map((k) => [k, null])),
        stat_month: 'Jul-26',
        belong_base: '甲',
        material_code: String(index),
        demand_qty: 0,
        page_scope_total: 5001,
        page_row_present: parameters.offset ? 0 : 1,
      })),
    );
  };
  await assert.rejects(readCapacityAnnual(['2026-07']), /分页行数/);
  assert.deepEqual(sizes, [
    [20000, 0],
    [5000, 0],
    [5000, 5000],
  ]);
});

for (const [failure, expected] of [
  ['short', /分页行数/],
  ['count', /源计数变化/],
  ['version', /配置.*变化/],
  ['duplicate', /重复业务键/],
  ['limit', /完整计算范围超过上限/],
]) {
  test(`年度读取在${failure}时保留完整性拒绝`, async () => {
    let counts = 0;
    execute = ({ queryId }) => {
      if (queryId.endsWith('.count'))
        return response(queryId, [
          {
            total:
              failure === 'limit'
                ? 100001
                : failure === 'count' && queryId === 'annual.count' && ++counts > 1
                  ? 1
                  : 2,
          },
        ]);
      const row = {
        ...Object.fromEntries(config.queries[queryId].columns.map((column) => [column, null])),
        stat_month: 'Jul-26',
        belong_base: '华东',
        material_code: 'A',
        demand_qty: 1,
        page_scope_total: 2,
        page_row_present: 1,
      };
      return response(
        queryId,
        failure === 'short'
          ? [row]
          : [row, failure === 'duplicate' ? row : { ...row, material_code: 'B' }],
        failure === 'version' ? 'v2' : 'v1',
      );
    };
    await assert.rejects(readCapacityAnnual(['2026-07']), expected);
  });
}

for (const [failure, expected] of [
  ['scope', /范围外/],
  ['duplicate', /重复业务键/],
  ['version', /版本变化/],
  ['limit', /完整计算范围超过上限/],
]) {
  test(`件吨批量在${failure}时拒绝整轮结果`, async () => {
    const codes = Array.from({ length: 201 }, (_, index) => String(index).padStart(3, '0'));
    await assert.rejects(
      readUnitWeights(
        config,
        async (_request, { queryId, values }) => {
          const row = {
            material_code: failure === 'scope' ? 'outside' : values.codes[0],
            channel_name: '经销',
            ton_per_piece: 0.01,
            page_scope_total: failure === 'limit' ? 10001 : failure === 'duplicate' ? 2 : 1,
            page_row_present: 1,
          };
          return response(
            queryId,
            Array(Math.min(values.page_size, row.page_scope_total)).fill(row),
            failure === 'version' && values.codes[0] === '200' ? 'v2' : 'v1',
          );
        },
        codes,
      ),
      expected,
    );
  });
}

test('件吨任一批失败取消同组在途读取并停止后续批，保留原失败', async () => {
  const original = Error('上游拒绝');
  const started = [],
    aborted = [];
  const codes = Array.from({ length: 601 }, (_, index) => String(index).padStart(3, '0'));
  await assert.rejects(
    readUnitWeights(
      config,
      async (_request, { values, signal }) => {
        started.push(values.codes[0]);
        if (values.codes[0] === '000') {
          await new Promise((resolve) => setImmediate(resolve));
          throw original;
        }
        return new Promise((_resolve, reject) =>
          signal.addEventListener(
            'abort',
            () => {
              aborted.push(values.codes[0]);
              reject(signal.reason);
            },
            { once: true },
          ),
        );
      },
      codes,
    ),
    (error) => error === original,
  );
  assert.deepEqual(started, ['000', '200']);
  assert.deepEqual(aborted, ['200']);
});

test('调用者取消件吨读取后清除同组工作，不返回部分成功', async () => {
  const controller = new AbortController();
  const cancelled = Error('取消本轮');
  let started = 0,
    aborted = 0;
  await assert.rejects(
    readUnitWeights(
      config,
      async (_request, { signal }) => {
        started++;
        const pending = new Promise((_resolve, reject) =>
          signal.addEventListener(
            'abort',
            () => {
              aborted++;
              reject(signal.reason);
            },
            { once: true },
          ),
        );
        if (started === 2) controller.abort(cancelled);
        return pending;
      },
      Array.from({ length: 401 }, (_, index) => String(index)),
      controller.signal,
    ),
    (error) => error === cancelled,
  );
  assert.equal(started, 2);
  assert.equal(aborted, 2);
});

for (const total of [null, '', -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
  test(`年度过滤不能绕过原全源计数约束 ${String(total)}`, async () => {
    execute = ({ queryId }) => response(queryId, [{ total }]);
    await assert.rejects(readCapacityAnnual(['2026-07']), /计数必须是唯一非负整数/);
  });
}

test('年度全源尾计数配置变化时拒绝已有的过滤结果', async () => {
  let fullCounts = 0;
  execute = ({ queryId }) =>
    response(
      queryId,
      queryId.endsWith('.atomic') ? [] : [{ total: 0 }],
      queryId === 'annual.count' && ++fullCounts === 2 ? 'v2' : 'v1',
    );
  await assert.rejects(readCapacityAnnual(['2026-07']), /配置.*变化/);
});

test('年度源端过滤与原始完整投影等价，保留重复数量、冲突和空SKU统计', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { makeRequest } = await import('../business/shared/configured-query-client.mjs');
  const { capacityAnnualRows } = await import('../static/mps/source/master-data.js');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agents_dim_demand_annual_mi (
    belong_base TEXT, sub_category TEXT, old_category TEXT, product_item TEXT,
    product_item_name TEXT, material_code TEXT, material_name TEXT, stat_month TEXT,
    demand_qty INTEGER, update_time TEXT
  )`);
  const insert = db.prepare(
    'INSERT INTO agents_dim_demand_annual_mi VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (const [base, code, month, quantity] of [
    ['华东', 'A', 'Jul-26', 10],
    ['华东', 'A', 'Jul-26', 10],
    ['华东', 'A', '2026-07', 10],
    ['华东', 'B', 'Jul-26', 10],
    ['华东', 'B', 'Jul-26', 20],
    ['华东', 'C', '2026年7月', null],
    ['华东', 'D', '2026-7', 0],
    ['华东', null, 'Jul-26', 50],
    ['华东', '', 'Jul-26', 50],
    ['华东', ' ', 'Jul-26', 50],
    ['华东', '\t', 'Jul-26', 50],
    [null, 'E', 'Jul-26', 50],
    ['华东', 'Z', 'Aug-26', 10],
  ])
    insert.run(base, '点心', '旧类', '组', '组名', code, '品名', month, quantity, null);
  const run = (queryId, parameters) => {
    const request = makeRequest(config, queryId, parameters);
    let sql = request.sql;
    const bindings = {};
    for (const [name, value] of Object.entries(request.parameters)) {
      if (Array.isArray(value)) {
        sql = sql.replace(':' + name, value.map((_, index) => ':' + name + '_' + index).join(','));
        value.forEach((item, index) => {
          bindings[name + '_' + index] = item;
        });
      } else bindings[name] = value;
    }
    return db
      .prepare(sql)
      .all(bindings)
      .map((row) => ({ ...row }));
  };
  const months = ['2026-07', 'Jul-26', '2026年7月', '2026-7'];
  const original = run('annual.detail', { months, page_size: 200, offset: 0 });
  execute = ({ queryId, parameters }) => response(queryId, run(queryId, parameters));
  const result = await readCapacityAnnual(['2026-07']);
  assert.deepEqual(result, capacityAnnualRows(original, ['2026-07']));
  assert.equal(result.excludedRows, 4);
  assert.equal(result.rows.find((row) => row.code === 'B').quantity, null);
  assert.equal(result.rows.find((row) => row.code === 'D').quantity, 0);
  assert.equal(result.unmapped.length, 1);
});

test('重叠历史窗口只读取新增月份，恢复完整月份、记录顺序、空月和区间计数', async () => {
  const { createCategoryHistoryReader } = await import('../static/mps/source/source-tables.js');
  const calls = [];
  execute = ({ queryId, parameters }) => {
    assert.equal(queryId, 'category-history.calculation.atomic');
    calls.push(parameters.months);
    const months = parameters.months.filter((m) => m !== '202601');
    return response(
      queryId,
      months.map((stat_month) => ({
        stat_month,
        belong_base: '甲',
        dimension_value: '100',
        fiscal_year: '2025',
        dimension_act_dl_qty: stat_month === '202512' ? 0 : null,
        national_dimension_fiscal_act_dl_qty: null,
        page_scope_total: months.length,
        page_row_present: 1,
      })),
    );
  };
  const read = createCategoryHistoryReader(new AbortController().signal, 3);
  const older = ['2025-11', '2025-12', '2026-01'];
  const newer = ['2025-12', '2026-01', '2026-02'];
  const [first, second] = await Promise.all([read('2025-12', older), read('2026-02', newer)]);
  assert.deepEqual(calls, [['202511', '202512', '202601'], ['202602']]);
  assert.deepEqual(second.metadata.requestedMonths, newer);
  assert.equal(second.metadata.period, '2026-02');
  assert.equal(second.metadata.total, 2);
  assert.deepEqual(
    second.rows.map((row) => [row.月份, row.月发货数量]),
    [
      ['2025-12', 0],
      ['2026-02', ''],
    ],
  );
  assert.deepEqual(first.rows.at(-1), second.rows[0]);
});

test('全国销售提报占比优先于同轮明细，完整单页保留零值和精度且不重复计数', async () => {
  const { readSourceTable } = await import('../static/mps/source/source-tables.js');
  const calls = [];
  execute = ({ queryId }) => {
    calls.push(queryId);
    if (queryId === 'forecast.detail') return response(queryId, []);
    assert.equal(queryId, 'plan-rate.detail');
    return response(queryId, [
      {
        dimension_type: '基地+产品',
        stat_month: '202612',
        belong_base: '甲',
        category_name: '水饺',
        material_group_name: '组',
        material_code: 'A',
        product_name: '产品甲',
        dimension_allnum: 0,
        parent_allnum: 100,
        dimension_rate: '0.123456789012',
      },
    ]);
  };
  const [forecasts, rates] = await Promise.all([
    Promise.all(Array.from({ length: 4 }, () => readSourceTable('forecast', '2026-12'))),
    readSourceTable('plan-rate', '2026-12'),
  ]);
  assert.equal(calls[0], 'plan-rate.detail');
  assert.equal(calls.length, 5);
  assert(forecasts.every((f) => f.rows.length === 0));
  assert.equal(rates.rows[0].计划占比, '0.123456789012');
  assert.equal(rates.rows[0].当前维度计划量, 0);
});

test('历史占比批量超限时回退小页，满页仍验证前后计数', async () => {
  const { readSourceTable } = await import('../static/mps/source/source-tables.js');
  const calls = [];
  const items = Array.from({ length: 5001 }, (_, index) => ({
    dimension_type: '基地+产品',
    fiscal_year: '25财年',
    belong_base: '甲',
    category_name: '水饺',
    material_group_name: '组',
    material_code: String(index),
    product_name: '产品甲',
    dimension_act_dl_qty: 1,
    parent_act_dl_qty: 10,
    dimension_rate: '0.1',
    source_rows: 1,
  }));
  execute = ({ queryId, parameters }) => {
    calls.push([queryId, parameters.page_size, parameters.offset]);
    if (queryId === 'history-rate.count') return response(queryId, [{ total: items.length }]);
    if (parameters.page_size > 5000) return Promise.reject(Error('GEA_SQL_RESULT_TOO_LARGE'));
    return response(
      queryId,
      items.slice(parameters.offset, parameters.offset + parameters.page_size),
    );
  };
  const result = await readSourceTable('history-rate', '2026-12');
  assert.deepEqual(calls[0], ['history-rate.detail', 10000, 0]);
  assert.equal(calls.filter(([id]) => id === 'history-rate.count').length, 2);
  assert.equal(result.rows.length, 5001);
  assert.equal(result.rows.at(-1).产品编码, '5000');
});

test('大类历史响应超限按原窗口降档，首尾月份保持不变', async () => {
  const { readSourceTable } = await import('../static/mps/source/source-tables.js');
  const calls = [];
  execute = ({ queryId, parameters }) => {
    calls.push([parameters.months, parameters.page_size]);
    if (parameters.page_size > 5000) return Promise.reject(Error('GEA_SQL_RESULT_TOO_LARGE'));
    return response(
      queryId,
      parameters.months.map((stat_month) => ({
        stat_month,
        belong_base: '甲',
        dimension_value: '100',
        fiscal_year: '2025',
        dimension_act_dl_qty: 0,
        national_dimension_fiscal_act_dl_qty: null,
        page_scope_total: parameters.months.length,
        page_row_present: 1,
      })),
    );
  };
  const months = ['2025-12', '2026-01'];
  const { rows } = await readSourceTable(
    'category-history',
    '2025-12',
    new AbortController().signal,
    months,
  );
  assert.deepEqual(
    calls,
    [20000, 10000, 5000].map((n) => [['202512', '202601'], n]),
  );
  assert.deepEqual(
    rows.map((row) => row.月份),
    months,
  );
});

async function compiledFacts() {
  const { build } = await import('esbuild');
  const { mpsComputePlugin } = await import('../scripts/mps-compute-build.mjs');
  const output = await build({
    entryPoints: ['static/mps/source/facts.js'],
    plugins: [await mpsComputePlugin()],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'esm',
  });
  const facts = await import(
    'data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].text).toString('base64')
  );
  connectSource();

  return facts;
}
test('合并计划量逐月核对，未返回的月份单读，整批不完整时丢弃且权限失败不重试', async () => {
  const { readPlanMonths } = await compiledFacts();
  const months = ['2026-09', '2026-10', '2026-11'];
  const row = {
    stat_month: '202609',
    belong_base: '甲',
    material_code: 'A',
    plan_qty_total: 0,
    known_plan_qty_total: 0,
    source_plan_qty_total: 0,
    source_rows: 1,
    missing_rows: 0,
    duplicate_rows: 0,
    source_date_start: '20260920',
    source_date_end: '20260920',
    page_scope_total: 2,
    page_row_present: 1,
  };
  const calls = [];
  const run = (rows) => {
    execute = ({ queryId, parameters }) => {
      calls.push([queryId, parameters.months]);
      return response(queryId, rows);
    };
    return readPlanMonths(months);
  };
  const result = await run([
    row,
    { ...row, stat_month: '202611', plan_qty_total: null, missing_rows: 1 },
  ]);
  assert.deepEqual(calls, [
    ['facts.plan-quantity.calculation.months', ['202609', '202610', '202611']],
  ]);
  assert.equal(result.get('2026-09').rows[0].计划数量, 0);
  assert.equal(result.has('2026-10'), false);
  assert.equal(result.get('2026-11').rows[0].计划数量, '');
  for (const input of [
    [row],
    [row, row],
    [row, { ...row, stat_month: '202604' }],
    [row, { ...row, stat_month: '202610', plan_qty_total: 'bad' }],
  ])
    assert.equal((await run(input)).size, 0);
  let denied = 0;
  execute = () => {
    denied++;
    return Promise.reject(Error('ACCESS_DENIED'));
  };
  await assert.rejects(readPlanMonths(months), /当前账号暂无数据权限/);
  assert.equal(denied, 1);
});

test('相邻提报合查区分有量、空量与空月，超限或短页逐月补读，拒绝和取消不追加查询', async () => {
  const { readReportMonths } = await compiledFacts();
  const sequence = [];
  const time = ['2026-12', '2027-01'];
  const combined = 'facts.report.calculation.months';
  const alone = 'facts.report.calculation.atomic';
  const a = {
    region_name: '华东',
    belong_base: '甲',
    material_code: 'A',
    material_name: '饺子',
    sub_category: '水饺',
    series: '系列',
    product_item: 'G',
    product_item_name: '产品组',
    plannum_total: 0,
    allnum_total: null,
    page_row_present: 1,
    page_scope_total: 1,
  };
  const row = { ...a, stat_month: '2026-12-01' };
  const empty = { ...a, page_scope_total: 0, page_row_present: null };
  const run = (rows, signal) => {
    sequence.length = 0;
    execute = ({ queryId, parameters }) => {
      sequence.push(queryId);
      assert.equal(parameters.catalog_month, '2026-11');
      if (queryId !== combined)
        return response(queryId, parameters.month === '2026-12-01' ? [a] : [empty]);
      assert.equal(parameters.month, '2026-12-01');
      assert.equal(parameters.next_month, '2027-01-01');
      return rows instanceof Error ? Promise.reject(rows) : response(queryId, rows);
    };
    return readReportMonths(time, '2026-11', signal);
  };
  const expected = await run([row]);
  assert.deepEqual(sequence, [combined]);
  assert.equal(expected[0].value.rows[0].月初数量, 0);
  assert.equal(expected[0].value.rows[0].纠偏数量, '');
  assert.equal(expected[1].value.metadata.total, 0);
  assert.equal(expected[1].value.metadata.period, '2027-01');
  for (const broken of [
    [{ ...row, page_scope_total: 10001 }],
    [{ ...row, page_scope_total: 2 }],
    [{ ...row, stat_month: '2027-02-01' }],
    Error('GEA_SQL_RESULT_TOO_LARGE'),
  ]) {
    assert.deepEqual(await run(broken), expected);
    assert.deepEqual(sequence, [combined, alone, alone]);
  }
  const denied = await run(Error('ACCESS_DENIED'));
  assert.ok(denied.every((item) => item.status === 'rejected'));
  assert.deepEqual(sequence, [combined]);
  const stopped = await run([row], AbortSignal.abort());
  assert.ok(
    stopped.every((item) => item.status === 'rejected' && item.reason.name === 'AbortError'),
  );
  assert.deepEqual(sequence, []);
});

test('单月销售提报等待响应头超时后只重试一次，参数和空月结果保持一致', async () => {
  const { readReportMonths } = await compiledFacts();
  const requests = [];
  const read = () => readReportMonths(['2026-12'], '2026-11');
  const empty = ({ queryId }) =>
    response(queryId, [
      {
        ...Object.fromEntries(config.queries[queryId].columns.map((k) => [k, null])),
        page_scope_total: 0,
      },
    ]);
  execute = empty;
  const expected = await read();
  assert.equal(expected[0].value.metadata.total, 0);
  execute = (request) => {
    requests.push(request);
    if (requests.length === 1) return Promise.reject(Error('GEA_SQL_QUERY_TIMEOUT'));
    return empty(request);
  };
  assert.deepEqual(await read(), expected);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].queryId, 'facts.report.calculation.atomic');
  assert.deepEqual(requests[1].parameters, requests[0].parameters);
  let denied = 0;
  execute = () => {
    denied++;
    return Promise.reject(Error('ACCESS_DENIED'));
  };
  assert.equal((await read())[0].status, 'rejected');
  assert.equal(denied, 1);
});
