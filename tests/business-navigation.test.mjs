import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBusinessMenu } from '../src/company/navigation.ts';
import { zh } from '../src/company/locales.ts';

test('planning menu removes the requested entries without moving them into fallback groups', () => {
  for (const domains of [
    { kind: 'available', items: [{ value: 'market', text: '市场', description: null }] },
    { kind: 'unavailable', message: '暂不可用' },
  ]) {
    const groups = resolveBusinessMenu(
      {
        domains,
        agents: [
          { id: 'category', agentCode: '04', agentName: '品类计划Agent', businessDomain: 'market' },
          {
            id: 'regional',
            agentCode: 'area_plan',
            agentName: '区域计划Agent',
            businessDomain: 'market',
          },
          {
            id: 'production',
            agentCode: '02',
            agentName: '品类与生产计划Agent',
            businessDomain: null,
          },
          { id: 'mps', agentCode: 'mps', agentName: '主生产计划Agent', businessDomain: 'market' },
          {
            id: 'unknown',
            agentCode: 'future',
            agentName: '未来业务Agent',
            businessDomain: 'market',
          },
        ],
      },
      new Map([['plan-category-production', 'MPS']]),
      (key) => zh[key],
      'test',
    );
    const entries = groups.flatMap((group) => group.entries);
    assert.equal(entries.find((entry) => entry.id === 'category').title, '计划管理工作台');
    assert.equal(
      entries.find((entry) => entry.id === 'regional'),
      undefined,
    );
    assert.equal(
      entries.find((entry) => entry.id === 'production'),
      undefined,
    );
    assert.equal(entries.find((entry) => entry.id === 'mps').pageId, 'plan-category-production');
    assert.equal(entries.find((entry) => entry.id === 'mps').disabled, false);
    assert.equal(entries.find((entry) => entry.id === 'unknown').title, '未来业务');
  }
});

test('production hides unconnected entries and empty groups while retaining unavailable real pages', () => {
  const groups = resolveBusinessMenu(
    {
      domains: {
        kind: 'available',
        items: [{ value: 'future', text: '未来业务', description: null }],
      },
      agents: [
        {
          id: 'dealer',
          agentCode: 'dealer-workbench',
          agentName: '经销商助手',
          businessDomain: null,
        },
        { id: 'unknown', agentCode: 'future', agentName: '未来业务', businessDomain: 'future' },
        { id: 'incomplete', agentCode: null, agentName: '未配置', businessDomain: null },
        { id: 'mps', agentCode: 'mps', agentName: 'MPS', businessDomain: null },
        {
          id: 'branch',
          agentCode: 'branch-inventory',
          agentName: '分仓库存',
          businessDomain: null,
        },
      ],
    },
    new Map([['inventory-fc', '分仓库存']]),
    (key) => zh[key],
    'production',
  );
  assert.deepEqual(
    groups.map((group) => group.key),
    ['plan', 'inventory'],
  );
  assert.deepEqual(
    groups.flatMap((group) => group.entries),
    [
      {
        id: 'mps',
        pageId: 'plan-category-production',
        title: zh.menuMpsPage,
        disabled: true,
        reason: zh.businessPageUnavailable,
      },
      {
        id: 'branch',
        pageId: 'inventory-fc',
        title: zh.menuBranchInventoryPage,
        disabled: false,
        reason: undefined,
      },
    ],
  );
});

test('production sales planning dashboard is reachable with both authorized workbenches', () => {
  const salesAgent = {
    id: 'sales',
    agentCode: 'sales_forecast',
    agentName: '销售计划',
    businessDomain: null,
  };
  const branchAgent = {
    id: 'branch',
    agentCode: 'branch-inventory',
    agentName: '分仓库存',
    businessDomain: null,
  };
  const pages = new Map([
    ['gea-proof', '销售计划'],
    ['sales-plan-dashboard', '销售计划工作台'],
    ['inventory-fc', '分仓库存'],
  ]);
  const planPages = (agents) =>
    resolveBusinessMenu(
      { domains: { kind: 'unavailable', message: '' }, agents },
      pages,
      (key) => zh[key],
      'production',
    )
      .find((group) => group.key === 'plan')
      ?.entries.map((entry) => entry.pageId);

  assert.deepEqual(planPages([salesAgent, branchAgent]), ['gea-proof', 'sales-plan-dashboard']);
  assert.deepEqual(planPages([salesAgent]), ['gea-proof']);
  assert.equal(planPages([branchAgent]), undefined);
});

test('authorized chat-only presets join the desktop group while page bindings always win', () => {
  const agent = {
    id: 'future',
    agentCode: 'forecast-service',
    agentName: '未来预测Agent',
    businessDomain: 'supply_chain',
    conversationPreset: 'forecast-chat',
  };
  const groups = resolveBusinessMenu(
    {
      domains: {
        kind: 'available',
        items: [{ value: 'supply_chain', text: '计划管理', description: null }],
      },
      agents: [
        agent,
        { ...agent, id: 'page', agentCode: 'mps' },
        { ...agent, id: 'remote', agentCode: 'unknown', conversationPreset: undefined },
      ],
    },
    new Map(),
    (key) => zh[key],
    'production',
  );
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, 'plan');
  const [page, chat] = groups[0].entries;
  assert.equal(groups[0].entries.length, 2);
  assert.equal(page.pageId, 'plan-category-production');
  assert.equal(page.disabled, true);
  assert.equal(page.conversationPreset, undefined);
  assert.equal(chat.title, '未来预测');
  assert.equal(chat.disabled, false);
  assert.equal(chat.conversationPreset, 'forecast-chat');
  assert.equal(chat.pageId, undefined);
});
