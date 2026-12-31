import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const { outputFiles } = await build({
  entryPoints: ['src/workbench.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
});
const { WorkbenchController } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64')
);
const channelBuild = await build({
  entryPoints: ['src/html-view-channel.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
});
const { connectHtmlViewState } = await import(
  'data:text/javascript;base64,' + Buffer.from(channelBuild.outputFiles[0].text).toString('base64')
);
const localDraftBuild = await build({
  entryPoints: ['static/mps/source/local-draft.js'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
});
const { encodeLocalDrafts, decodeLocalDrafts } = await import(
  'data:text/javascript;base64,' +
    Buffer.from(localDraftBuild.outputFiles[0].text).toString('base64')
);
test('the registered sample keeps only its explicit UI values across Document replacement without a login or Session', async () => {
  const workbench = new WorkbenchController({ panel: () => {}, document: () => {} });
  const off = workbench.registerFrame({ id: 'workbench-html-table', kind: 'html', src: '/sample' });
  await workbench.open('workbench-html-table');
  const value = { version: 1, keyword: '采购计划', stage: '' };
  workbench.saveHtmlViewState('workbench-html-table', undefined, value);
  workbench.leaveDocument();
  await workbench.open('workbench-html-table');
  assert.deepEqual(workbench.readHtmlViewState('workbench-html-table'), value);
  assert.throws(
    () =>
      workbench.saveHtmlViewState('workbench-html-table', undefined, {
        ...value,
        results: [{ total: 42 }],
      }),
    /INVALID_HTML_VIEW_STATE/,
  );
  off();
  assert.equal(workbench.readHtmlViewState('workbench-html-table'), undefined);
});
test('one frame generation cannot save after reload, release, or another page/window sends its receipt', async (t) => {
  const old = globalThis.window;
  const listeners = new Set();
  globalThis.window = {
    addEventListener: (_name, listener) => listeners.add(listener),
    removeEventListener: (_name, listener) => listeners.delete(listener),
  };
  t.after(() => {
    globalThis.window = old;
  });
  const posted = [],
    loads = new Set();
  const peer = { postMessage: (value) => posted.push(value) };
  const frame = {
    contentWindow: peer,
    addEventListener: (_name, listener) => loads.add(listener),
    removeEventListener: (_name, listener) => loads.delete(listener),
  };
  const owner = new WorkbenchController({ panel: () => {}, document: () => {} });
  owner.registerFrame({ id: 'workbench-html-table', kind: 'html', src: '/sample' });
  await owner.open('workbench-html-table');
  const stop = connectHtmlViewState(
    frame,
    'workbench-html-table',
    undefined,
    owner,
    new AbortController().signal,
  );
  const receive = (data, source = peer) => {
    for (const listener of listeners)
      listener({
        source,
        data: {
          protocol: 'dsh-workbench-view-v1',
          page: 'workbench-html-table',
          version: 1,
          ...data,
        },
      });
  };
  receive({ type: 'ready' });
  const first = posted.at(-1);
  const value = { version: 1, keyword: '正确来源', stage: '' };
  receive({ type: 'save', channel: first.channel, generation: first.generation, state: value }, {});
  assert.equal(owner.readHtmlViewState('workbench-html-table'), undefined);
  receive({ type: 'save', channel: first.channel, generation: first.generation, state: value });
  assert.deepEqual(owner.readHtmlViewState('workbench-html-table'), value);
  for (const load of loads) load();
  receive({
    type: 'save',
    channel: first.channel,
    generation: first.generation,
    state: { ...value, keyword: '旧代际' },
  });
  assert.deepEqual(owner.readHtmlViewState('workbench-html-table'), value);
  stop();
  receive({
    type: 'save',
    channel: first.channel,
    generation: first.generation + 1,
    state: { ...value, keyword: '已释放' },
  });
  assert.deepEqual(owner.readHtmlViewState('workbench-html-table'), value);
});
test('FC UI records stay partitioned by the real identity and Session address and reject service/authority fields', async () => {
  const workbench = new WorkbenchController({ panel: () => {}, document: () => {} });
  workbench.registerFrame({
    id: 'inventory-fc',
    kind: 'html',
    src: '/fc',
    resourceId: 'inventory-fc',
  });
  const state = {
    version: 1,
    filters: [
      {
        key: 'branch-inventory:v1:filters:account:session:warehouse',
        value: {
          search: '原材料',
          businessOnly: true,
          urgentOnly: false,
          riskOnly: false,
          ageFilters: [],
          orderStatusV2: '全部',
        },
      },
    ],
    drafts: [],
    plans: [],
    cycles: [],
    preferences: [],
    replenishmentCycleDays: 14,
  };
  workbench.saveHtmlViewState('inventory-fc', 'actual-account-scope/actual-session', state);
  assert.equal(
    workbench.readHtmlViewState('inventory-fc', 'next-account-scope/actual-session'),
    undefined,
  );
  assert.equal(
    workbench.readHtmlViewState('inventory-fc', 'actual-account-scope/another-session'),
    undefined,
  );
  assert.throws(
    () => workbench.saveHtmlViewState('inventory-fc', undefined, state),
    /SCOPE_REQUIRED/,
  );
  assert.throws(
    () =>
      workbench.saveHtmlViewState('inventory-fc', 'actual-account-scope/actual-session', {
        ...state,
        grant: { allowed: true },
      }),
    /INVALID_HTML_VIEW_STATE/,
  );
  assert.deepEqual(
    workbench.readHtmlViewState('inventory-fc', 'actual-account-scope/actual-session'),
    state,
  );
});

test('received mock pages keep only authored UI intent under their actual Session address', async () => {
  const owner = new WorkbenchController({ panel() {}, document() {} });
  const states = {
    'inventory-qll': {
      version: 1,
      scope: 'all-channel',
      month: '2026-09',
      tab: 'category',
      sku: 'MOCK-001',
      risk: '',
      structureFilters: { category: '饺子', org: '' },
    },
    'inventory-customer': { version: 1, search: '佳特', page: 2 },
    'inventory-orderworkbench': {
      version: 1,
      mode: 'week',
      month: '2026-09',
      week: '2026-08-31',
      event: 'focus',
      task: 'all',
    },
    'inventory-orderfulfillment': { version: 1, customer: '10010126', page: 1, size: 10 },
  };
  for (const [id, state] of Object.entries(states)) {
    owner.registerFrame({ id, kind: 'html', src: '/mock', resourceId: 'gea-html-' + id });
    owner.saveHtmlViewState(id, 'subject/session-A', state);
    assert.equal(owner.readHtmlViewState(id, 'subject/session-B'), undefined);
    assert.deepEqual(owner.readHtmlViewState(id, 'subject/session-A'), state);
    assert.throws(() => owner.saveHtmlViewState(id, undefined, state), /HTML_VIEW_SCOPE_REQUIRED/);
    assert.throws(
      () =>
        owner.saveHtmlViewState(id, 'subject/session-A', {
          ...state,
          rows: [{ secret: 'derived' }],
        }),
      /INVALID_HTML_VIEW_STATE/,
    );
  }
});
test('the live fulfillment page restores only its filter and dimension intent for its Session', () => {
  const owner = new WorkbenchController({ panel() {}, document() {} });
  const id = 'inventory-orderfulfillment';
  owner.registerFrame({ id, kind: 'html', src: '/fulfillment', resourceId: 'gea-html-' + id });
  const state = {
    version: 1,
    fulfillmentBaseFilter: '郑州',
    deliveryOrgFilter: 'region:华中大区',
    deliveryChannelFilter: '',
    warehouseProviderFilter: '',
    deliveryOrderNumberQuery: '',
    deliveryCustomerQuery: '佳特',
    deliveryRegionQuery: '',
    deliveryBaseQuery: '',
    deliveryStatusQuery: '',
    dimension: 'warehouseDimensionPanel',
  };
  owner.saveHtmlViewState(id, 'subject/session-A', state);
  assert.deepEqual(owner.readHtmlViewState(id, 'subject/session-A'), state);
  assert.equal(owner.readHtmlViewState(id, 'subject/session-B'), undefined);
  for (const extra of [{ dimension: 'unknown' }, { rows: [{ secret: 'derived' }] }])
    assert.throws(
      () => owner.saveHtmlViewState(id, 'subject/session-A', { ...state, ...extra }),
      /INVALID_HTML_VIEW_STATE/,
    );
});

test('the received category page partitions its UI intent by the owned Session', () => {
  const owner = new WorkbenchController({ panel() {}, document() {} });
  owner.registerFrame({
    id: 'plan-region-category',
    kind: 'html',
    src: '/category',
    resourceId: 'gea-html-category-plan',
  });
  const state = { version: 1, category: 'mianmo', draft: '未发送的品类说明' };
  owner.saveHtmlViewState('plan-region-category', 'subject/session-A', state);
  assert.equal(owner.readHtmlViewState('plan-region-category', 'subject/session-B'), undefined);
  assert.throws(
    () => owner.saveHtmlViewState('plan-region-category', undefined, state),
    /HTML_VIEW_SCOPE_REQUIRED/,
  );
  assert.deepEqual(owner.readHtmlViewState('plan-region-category', 'subject/session-A'), state);
});

test('received MPS UI intent belongs to its Session while derived demand and grants are excluded', () => {
  const owner = new WorkbenchController({ panel() {}, document() {} });
  const id = 'plan-category-production';
  owner.registerFrame({ id, kind: 'html', src: '/mps', resourceId: 'gea-html-inventory-mps' });
  const intent = {
    version: 1,
    tab: 'process',
    assistantDraft: '未发送的MPS文字',
    weights: { report: 40, growth: 40, ship: 20 },
  };
  owner.saveHtmlViewState(id, 'subject/session-A', intent);
  assert.equal(owner.readHtmlViewState(id, 'subject/session-B'), undefined);
  assert.deepEqual(owner.readHtmlViewState(id, 'subject/session-A'), intent);
  assert.throws(() => owner.saveHtmlViewState(id, undefined, intent), /HTML_VIEW_SCOPE_REQUIRED/);
  assert.throws(
    () =>
      owner.saveHtmlViewState(id, 'subject/session-A', {
        ...intent,
        parts: { process: { rows: [] } },
      }),
    /INVALID_HTML_VIEW_STATE/,
  );
});

test('personal feedback fields persist in their Session and never accept returned facts or a login flag', () => {
  const owner = new WorkbenchController({ panel() {}, document() {} });
  const page = 'inventory-personal';
  owner.registerFrame({
    id: page,
    kind: 'html',
    src: '/personal-mock',
    resourceId: 'gea-html-inventory-personal',
  });
  const state = {
    version: 1,
    selected: 'base:郑州',
    riskType: '货龄',
    page: 1,
    size: 10,
    feedbackNotes: { 'base:郑州:A': '核对后继续草稿' },
  };
  owner.saveHtmlViewState(page, 'subject/session-A', state);
  assert.deepEqual(owner.readHtmlViewState(page, 'subject/session-A'), state);
  assert.equal(owner.readHtmlViewState(page, 'subject/session-B'), undefined);
  assert.throws(() => owner.saveHtmlViewState(page, undefined, state), /HTML_VIEW_SCOPE_REQUIRED/);
  assert.throws(
    () => owner.saveHtmlViewState(page, 'subject/session-A', { ...state, objects: [] }),
    /INVALID_HTML_VIEW_STATE/,
  );
  assert.throws(
    () => owner.saveHtmlViewState(page, 'subject/session-A', { ...state, loggedIn: true }),
    /INVALID_HTML_VIEW_STATE/,
  );
});

test('MPS local drafts recover across Sessions and restart within the same account', () => {
  const ports = { panel() {}, document() {} };
  const memory = {
    state: { version: 2, selections: [], views: [] },
    getSnapshot() {
      return this.state;
    },
    set(state) {
      this.state = state;
    },
  };
  const owner = new WorkbenchController(ports, memory);
  const page = 'plan-category-production';
  owner.registerFrame({ id: page, kind: 'html', src: '/mps' });
  const localDrafts = {
    format: 1,
    selected: 'local-2',
    drafts: [
      {
        id: 'local-2',
        name: '十二月评估',
        month: '2026-12',
        pull: 'monthly',
        inputs: {
          products: {
            file: '产品.csv',
            rows: [
              {
                基地: '甲',
                产品编码: 'A',
                产品名称: '甲产品',
                大类: '汤圆',
                系列: '系列',
                物料组: '组',
                物料组名称: '',
                老品编码: '',
                老品名称: '',
              },
            ],
          },
        },
        adjustments: {
          categoryDemand: [
            {
              month: '2026-12',
              category: '汤圆',
              quantity: 120,
              systemValue: 100,
              reason: '已确认增量',
              at: '2026-10-30T00:00:00.000Z',
            },
          ],
          shares: [],
          history: [],
        },
      },
    ],
  };
  const state = { version: 1, localDrafts };
  const first = JSON.stringify(['production/tenant-A/user-A', 'session-A']);
  const second = JSON.stringify(['production/tenant-A/user-A', 'session-B']);
  const firstView = { ...state, tab: 'process', assistantDraft: '待发给对话 A' };
  owner.saveHtmlViewState(page, first, firstView);
  assert.deepEqual(owner.readHtmlViewState(page, first), firstView);
  assert.deepEqual(owner.readHtmlViewState(page, second), state);
  owner.saveHtmlViewState(page, second, { ...state, tab: 'ship' });
  const restored = new WorkbenchController(ports, memory);
  restored.registerFrame({ id: page, kind: 'html', src: '/mps' });
  assert.deepEqual(restored.readHtmlViewState(page, second), { ...state, tab: 'ship' });
  assert.deepEqual(restored.readHtmlViewState(page, first), firstView);
  for (const subject of [
    'production/tenant-A/user-B',
    'production/tenant-B/user-A',
    'test/tenant-A/user-A',
  ])
    assert.equal(
      restored.readHtmlViewState(page, JSON.stringify([subject, 'session-A'])),
      undefined,
    );
  for (const field of ['credentials', 'accessToken', 'business', 'calculation']) {
    const invalid = structuredClone(state);
    invalid.localDrafts.drafts[0][field] = {};
    assert.throws(() => owner.saveHtmlViewState(page, first, invalid), /INVALID_HTML_VIEW_STATE/);
  }
  const incompatible = structuredClone(state);
  incompatible.localDrafts.format = 2;
  assert.throws(
    () => owner.saveHtmlViewState(page, first, incompatible),
    /INVALID_HTML_VIEW_STATE/,
  );

  const otherDraft = { ...localDrafts.drafts[0], name: '另一份旧评估' };
  memory.state = {
    version: 2,
    selections: [],
    views: [
      { page, scope: first, state: firstView },
      {
        page,
        scope: second,
        state: {
          version: 1,
          tab: 'ship',
          localDrafts: { ...localDrafts, drafts: [otherDraft] },
        },
      },
    ],
  };
  const migrated = new WorkbenchController(ports, memory);
  migrated.registerFrame({ id: page, kind: 'html', src: '/mps' });
  const recovered = migrated.readHtmlViewState(page, first);
  assert.equal(recovered.localDrafts.selected, 'local-2');
  assert.equal(recovered.localDrafts.drafts[0].name, '十二月评估');
  assert.equal(recovered.localDrafts.drafts[1].name, '另一份旧评估');
  assert.notEqual(recovered.localDrafts.drafts[1].id, 'local-2');
  migrated.saveHtmlViewState(page, first, recovered);
  const restarted = new WorkbenchController(ports, memory);
  const unregister = restarted.registerFrame({ id: page, kind: 'html', src: '/mps' });
  assert.deepEqual(restarted.readHtmlViewState(page, second), {
    version: 1,
    tab: 'ship',
    localDrafts: recovered.localDrafts,
  });
  unregister();
  restarted.dispose();
  const coldStart = new WorkbenchController(ports, memory);
  coldStart.registerFrame({ id: page, kind: 'html', src: '/mps' });
  assert.deepEqual(coldStart.readHtmlViewState(page, second), {
    version: 1,
    localDrafts: recovered.localDrafts,
  });
  assert.equal(memory.state.views.filter(({ state }) => state.localDrafts).length, 1);
});

test('MPS local shipment averages retain zero, missing and positive input through the codec and reject invalid values', () => {
  const owner = new WorkbenchController({ panel() {}, document() {} });
  const page = 'plan-category-production';
  owner.registerFrame({ id: page, kind: 'html', src: '/mps' });
  const row = {
    month: '2026-11',
    base: '郑州',
    code: 'A',
    name: '产品甲',
    category: '汤圆',
    series: '系列',
    group: '组',
    shipped: 0,
    prepped: 0,
    unprepped: 0,
    daily3: 0,
    open: 0,
    inbound: 0,
    remaining: 0,
  };
  const save = (input) => {
    const draft = {
      id: 'average-input',
      name: '日均输入',
      month: '2026-12',
      pull: 'monthly',
      files: {},
      shipment: { rows: [input] },
    };
    const localDrafts = encodeLocalDrafts([draft], draft.id);
    owner.saveHtmlViewState(page, 'tenant/user/session', { version: 1, localDrafts });
    return decodeLocalDrafts(
      owner.readHtmlViewState(page, 'tenant/user/session').localDrafts,
      (id, month) => ({ id, month, files: {} }),
      () => {
        throw Error('Unexpected fallback');
      },
    ).drafts[0].shipment.rows[0];
  };
  for (const average of [0, null, 12.3456])
    assert.equal(save({ ...row, average }).average, average);
  assert.equal(save(row).average, undefined);
  for (const average of [-1, Infinity, NaN, '0']) assert.throws(() => save({ ...row, average }));
});

test('a rejected local view save reaches the page while retaining unsaved user input', async () => {
  const listeners = new Map();
  const parent = { postMessage() {} };
  const savedWindow = globalThis.window;
  globalThis.window = {
    parent,
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener() {},
  };
  try {
    const { createPageViewState } = await import('../business/shared/view-state.js');
    const view = createPageViewState('plan-category-production');
    const events = [];
    view.subscribe((state, event) => events.push({ state, event }));
    const receive = listeners.get('message');
    receive({
      source: parent,
      data: {
        protocol: 'dsh-workbench-view-v1',
        type: 'restore',
        page: 'plan-category-production',
        version: 1,
        channel: 'a',
        generation: 1,
        state: { version: 1 },
      },
    });
    view.update({ assistantDraft: '尚未保存的本地输入' });
    for (const [channel, generation] of [
      ['old', 1],
      ['a', 0],
    ]) {
      receive({
        source: parent,
        data: {
          protocol: 'dsh-workbench-view-v1',
          type: 'rejected',
          page: 'plan-category-production',
          version: 1,
          channel,
          generation,
          error: 'STALE',
        },
      });
      assert.equal(events.at(-1).event, 'restore');
    }
    receive({
      source: parent,
      data: {
        protocol: 'dsh-workbench-view-v1',
        type: 'rejected',
        page: 'plan-category-production',
        version: 1,
        channel: 'a',
        generation: 1,
        error: 'STATE_TOO_LARGE',
      },
    });
    assert.equal(events.at(-1).event, 'rejected');
    assert.equal(view.get().assistantDraft, '尚未保存的本地输入');
  } finally {
    if (savedWindow === undefined) delete globalThis.window;
    else globalThis.window = savedWindow;
  }
});

test('MPS local and business shipment edits recover through the codec and Host without business source facts', () => {
  const key = JSON.stringify(['郑州', 'A']);
  const local = {
    values: { [key]: { value: 301, source: '人工调整', previous: 300 } },
    remaining: { 郑州: { values: { [key]: 11 }, source: '基地调整' } },
  };
  const business = {
    values: { [key]: { value: 99, source: '人工调整', previous: null } },
    remaining: {},
  };
  const draft = {
    id: 'v1',
    name: '试算',
    month: '2026-10',
    pull: 'monthly',
    files: {},
    shipment: {
      forecasts: { '["2026-09","郑州","A"]': 0 },
      activeSource: 'business',
      values: business.values,
      remaining: business.remaining,
      sourceEdits: { 'local-file': local, business },
      business: { rows: [{ secret: 'BUSINESS_FACT' }] },
      businessAttempted: true,
      granted: true,
      credentials: 'CREDENTIAL',
    },
  };
  const encoded = encodeLocalDrafts([draft], 'v1');
  assert.deepEqual(encoded.drafts[0].shipment.sourceEdits, { 'local-file': local, business });
  assert.doesNotMatch(
    JSON.stringify(encoded),
    /BUSINESS_FACT|CREDENTIAL|businessAttempted|granted/,
  );
  const owner = new WorkbenchController({ panel() {}, document() {} });
  const page = 'plan-category-production';
  owner.registerFrame({ id: page, kind: 'html', src: '/mps' });
  owner.saveHtmlViewState(page, 'tenant/user/session', { version: 1, localDrafts: encoded });
  const recovered = decodeLocalDrafts(
    owner.readHtmlViewState(page, 'tenant/user/session').localDrafts,
    (id, month) => ({ id, month, files: {} }),
    () => {
      throw Error('Unexpected fallback');
    },
  );
  assert.deepEqual(recovered.drafts[0].shipment.sourceEdits, { 'local-file': local, business });
  assert.equal(recovered.drafts[0].shipment.business, undefined);
  assert.deepEqual(recovered.drafts[0].shipment.forecasts, draft.shipment.forecasts);
  assert.equal(owner.readHtmlViewState(page, 'another-tenant/user/session'), undefined);
  const invalid = structuredClone(encoded);
  invalid.drafts[0].shipment.sourceEdits.business.credentials = 'CREDENTIAL';
  assert.throws(
    () =>
      owner.saveHtmlViewState(page, 'tenant/user/session', { version: 1, localDrafts: invalid }),
    /INVALID_HTML_VIEW_STATE/,
  );
});

test('structured MPS rules, monthly evidence and change history round-trip through codec and client validation', () => {
  const draft = {
    id: 'rules-v1',
    name: '规则版本',
    month: '2026-11',
    pull: 'monthly',
    files: {},
    constraints: {
      targetVersion: '滚动',
      safetyDays: [],
      rules: {
        local: [
          {
            id: 'R',
            description: '调拨上限',
            target: '郑州',
            strength: '硬',
            until: '',
            category: '调拨',
            source: '计划维护',
            base: '郑州',
            code: '',
            productCategory: '',
            from: '2026-11',
            enabled: true,
            accepted: false,
            effect: { kind: 'transfer-limit', value: 400 },
            observations: [{ month: '2026-11', value: 380, source: '当月方案' }],
          },
        ],
        history: [
          { at: '2026-11-04T00:00:00.000Z', ruleId: 'R', description: '调拨上限', action: '新增' },
        ],
      },
    },
  };
  draft.inventoryTargets = [{ finalTarget: 999 }];
  const encoded = encodeLocalDrafts([draft], draft.id);
  assert.equal(encoded.drafts[0].inventoryTargets, undefined);
  const owner = new WorkbenchController({ panel() {}, document() {} });
  owner.registerFrame({ id: 'plan-category-production', kind: 'html', src: '/mps' });
  owner.saveHtmlViewState('plan-category-production', 'tenant/user/session', {
    version: 1,
    localDrafts: encoded,
  });
  const recovered = decodeLocalDrafts(
    owner.readHtmlViewState('plan-category-production', 'tenant/user/session').localDrafts,
    (id, month) => ({ id, month, files: {} }),
    () => {
      throw Error('Unexpected fallback');
    },
  );
  assert.deepEqual(recovered.drafts[0].constraints, draft.constraints);
  const invalid = structuredClone(encoded);
  invalid.drafts[0].constraints.rules.local[0].credentials = 'forbidden';
  assert.throws(
    () =>
      owner.saveHtmlViewState('plan-category-production', 'tenant/user/session', {
        version: 1,
        localDrafts: invalid,
      }),
    /INVALID_HTML_VIEW_STATE/,
  );
});

test('MPS quantity adjustments persist their level and audit while old drafts default to no fixed quantities', () => {
  const adjustment = {
    kind: 'sku',
    month: '2026-10',
    category: '汤圆',
    group: 'G',
    code: 'A',
    quantity: 0,
    systemValue: 30,
    reason: '取消需求',
    at: '2026-11-05T00:00:00.000Z',
  };
  const draft = {
    id: 'v1',
    name: '数量调整',
    month: '2026-10',
    pull: 'monthly',
    files: {},
    adjustments: {
      categoryDemand: [],
      shares: [],
      quantities: [adjustment],
      history: [
        {
          kind: 'quantities',
          key: '["2026-10","汤圆","G","sku","A",""]',
          action: 'set',
          value: 0,
          systemValue: 30,
          reason: '取消需求',
          at: adjustment.at,
        },
      ],
    },
  };
  const saved = encodeLocalDrafts([draft], 'v1');
  const recovered = decodeLocalDrafts(
    saved,
    (id, month) => ({ id, month, files: {} }),
    () => {
      throw Error('Unexpected fallback');
    },
  );
  assert.deepEqual(recovered.drafts[0].adjustments.quantities, [adjustment]);
  delete saved.drafts[0].adjustments.quantities;
  assert.deepEqual(
    decodeLocalDrafts(
      saved,
      (id, month) => ({ id, month, files: {} }),
      () => {
        throw Error('Unexpected fallback');
      },
    ).drafts[0].adjustments.quantities,
    [],
  );
  const invalid = structuredClone(saved);
  invalid.drafts[0].adjustments.quantities = [{ ...adjustment, quantity: -1 }];
  assert.deepEqual(
    decodeLocalDrafts(
      invalid,
      () => ({}),
      () => ({ invalid: true }),
    ),
    { invalid: true },
  );
});

test('人工资源设备归属经严格草稿保存重开，旧资源仍保留未知归属', () => {
  const resources = [
    {
      id: 'R',
      base: '甲',
      kind: 'tunnel',
      name: '共享隧道',
      dailyTons: 10,
      workshop: '一车间',
      tunnel: 'T1',
      productionLines: ['一产线', '共用产线'],
    },
    { id: 'OLD', base: '甲', kind: 'tunnel', name: '旧资源', dailyTons: null },
  ];
  const draft = { id: 'v1', name: '本地', month: '2026-12', pull: 'monthly', files: {}, resources };
  const saved = JSON.parse(JSON.stringify(encodeLocalDrafts([draft], draft.id)));
  const restored = decodeLocalDrafts(
    saved,
    (id, month) => ({ id, month, files: {} }),
    () => {
      throw Error('不应丢弃有效草稿');
    },
  );
  assert.deepEqual(restored.drafts[0].resources, resources);
  assert.equal(Object.hasOwn(restored.drafts[0].resources[1], 'productionLines'), false);
});

test('MPS 保存拒绝回滚，同账号另一会话的旧页面不能覆盖新结果', async (t) => {
  const original = globalThis.window;
  const events = new EventTarget();
  globalThis.window = events;
  let stop;
  t.after(() => {
    stop?.();
    globalThis.window = original;
  });
  let fail = false;
  const owner = new WorkbenchController(
    { panel() {}, document() {} },
    {
      getSnapshot: () => undefined,
      set() {
        if (fail) throw Error('NO_SPACE');
      },
    },
  );
  const page = 'plan-category-production';
  owner.registerFrame({ id: page, kind: 'html', src: '/mps' });
  await owner.open(page);
  const state = (name) => ({
    version: 1,
    localDrafts: encodeLocalDrafts(
      [{ id: 'v1', month: '2026-12', name, pull: 'monthly', files: {} }],
      'v1',
    ),
  });
  const scope = JSON.stringify(['subject', 'one']);
  const peerScope = JSON.stringify(['subject', 'two']);
  const base = state('原版');
  owner.saveHtmlViewState(page, scope, base);
  const posted = [];
  const frame = new EventTarget();
  frame.contentWindow = { postMessage: (value) => posted.push(value) };
  stop = connectHtmlViewState(frame, page, scope, owner, new AbortController().signal);
  const send = (value) =>
    events.dispatchEvent(
      Object.assign(new Event('message'), {
        source: frame.contentWindow,
        data: { ...posted.at(-1), ...value },
      }),
    );
  send({ type: 'ready' });
  await new Promise((resolve) => setImmediate(resolve));
  const connection = posted.at(-1);
  assert.equal(connection.type, 'restore');
  const save = (id, name) =>
    send({ ...connection, type: 'save', draftRequest: id, state: state(name) });
  fail = true;
  save(1, '不能保存');
  assert.equal(posted.at(-1).type, 'rejected');
  assert.equal(posted.at(-1).draftRequest, 1);
  assert.deepEqual(owner.readHtmlViewState(page, scope), base);
  fail = false;
  save(2, '重试');
  assert.equal(posted.at(-1).type, 'draft-saved');
  assert.equal(posted.at(-1).draftRequest, 2);
  assert.deepEqual(owner.readHtmlViewState(page, scope), state('重试'));
  send({ ...connection, type: 'save', state: base });
  assert.equal(posted.at(-1).error, 'MPS_DRAFT_CONFLICT');
  assert.deepEqual(owner.readHtmlViewState(page, scope), state('重试'));
  connection.draftReceipt = 2;
  owner.saveHtmlViewState(page, peerScope, state('另一会话更新'));
  save(3, '过期输入');
  assert.equal(posted.at(-1).error, 'MPS_DRAFT_CONFLICT');
  assert.deepEqual(owner.readHtmlViewState(page, scope), state('另一会话更新'));
});

test('MPS 回执按请求与页面归属匹配，待保存时不接受重复提交或迟到回执', async (t) => {
  const original = globalThis.window;
  const messages = [];
  const parent = { postMessage: (value) => messages.push(value) };
  const events = new EventTarget();
  globalThis.window = Object.assign(events, { parent });
  t.after(() => {
    globalThis.window = original;
  });
  const { createPageViewState } = await import('../business/shared/view-state.js');
  const view = createPageViewState('plan-category-production');
  const base = {
    ...messages[0],
    type: 'restore',
    channel: 'active',
    generation: 7,
    evaluationStorage: true,
    state: { version: 1 },
  };
  const receive = (value) =>
    events.dispatchEvent(Object.assign(new Event('message'), { source: parent, data: value }));
  receive(base);
  const local = encodeLocalDrafts(
    [{ id: 'v', name: '测试', month: '2026-12', pull: 'monthly', files: {} }],
    'v',
  );
  const saved = view.commitMpsDrafts(local);
  const reply = { ...messages.at(-1), type: 'draft-saved' };
  await assert.rejects(view.commitMpsDrafts(local));
  receive({ ...reply, channel: 'previous' });
  receive({ ...reply, generation: 6 });
  receive({ ...reply, draftRequest: reply.draftRequest + 1 });
  assert.equal(view.get().localDrafts, undefined);
  receive(reply);
  await saved;
  assert.deepEqual(view.get().localDrafts, local);
  const interrupted = view.commitMpsDrafts(local);
  const late = { ...messages.at(-1), type: 'draft-saved' };
  receive({ ...base, type: 'released' });
  await assert.rejects(interrupted);
  receive(late);
  assert.equal(view.get().localDrafts, undefined);
});
