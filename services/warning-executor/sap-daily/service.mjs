import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createWorkflow } from './workflow.mjs';
import { loadSource } from './dist/source.mjs';

export function authorizedProducts(bases, items) {
  if (!Array.isArray(bases)) throw Error('未配置基地权限');
  return new Set(items.filter((r) => bases.includes(r.base)).map((r) => r.base + ':' + r.sku));
}
export function dailyService({ sap, call, request, geaBase }) {
  const { database, operator } = sap.daily;
  if (!database?.host || !database.database || !database.user || !operator)
    throw Error('批次库或执行身份未配置');
  const pool = new pg.Pool({
    ...database,
    max: 12,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
  });
  pool.on('error', () => console.error('SAP 批次数据库连接异常'));
  let current;
  return async (session, input) => {
    const actor = session.actor;
    const query = async (body) => {
      const res = await request(geaBase + '/ai/gateway/sql/execute', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(25000),
        headers: {
          'Content-Type': 'application/json',
          'X-Delegation-Token': session.delegationToken,
          'X-Request-Id': randomUUID(),
        },
        body: JSON.stringify(body),
      });
      const { success, result } = await res.json();
      if (
        !res.ok ||
        success !== true ||
        !Array.isArray(result?.rows) ||
        result.failure ||
        !Array.isArray(result.rejectedColumns) ||
        result.rejectedColumns.length
      ) {
        const { stage, reasonCode, statementPath } = result?.failure ?? {};
        console.error('SAP 受控查询失败', { stage, reasonCode, statementPath });
        throw Error('受控查询未完整返回');
      }
      return result;
    };
    const workflow = createWorkflow({
      pool,
      read: call,
      write:
        input.operation === 'sap-daily-bootstrap'
          ? async () => {
              throw Error('初始化禁止 SAP 写入');
            }
          : call,
      enabled: sap.changeEnabled === true && input.operation !== 'sap-daily-bootstrap',
      authorize: (_meta, items) => authorizedProducts(sap.daily.scopes?.[actor], items),
      load: (now, signal) => loadSource(query, now, signal),
    });
    if (input.operation === 'sap-daily-list') {
      if (
        !Array.isArray(input.bases) ||
        input.bases.length > 6 ||
        !input.bases.every((b) => ['郑州', '华东', '华南', '西南', '遂平'].includes(b))
      )
        throw Error('基地无效');
      return workflow.list(input.bases, input.revision);
    }
    if (input.operation === 'sap-daily-change') {
      if (typeof input.sku !== 'string' || typeof input.plant !== 'string') throw Error('物料无效');
      const result = await workflow.change(actor, input, AbortSignal.timeout(22000));
      console.info('SAP 手工操作', {
        actor,
        plant: input.plant,
        sku: input.sku,
        action: input.action,
        outcome: result.kind,
      });
      return result;
    }
    if (actor !== operator || Object.keys(input).length !== 1) throw Error('批次身份无效');
    if (input.operation === 'sap-daily-progress')
      return current ? { kind: 'updating' } : workflow.progress();
    const bootstrap = input.operation === 'sap-daily-bootstrap';
    const hour = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Shanghai',
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(new Date());
    if (
      !bootstrap &&
      (input.operation !== 'sap-daily-start' ||
        hour !== '10' ||
        sap.daily.automatic !== true ||
        sap.changeEnabled !== true)
    )
      throw Error('不允许启动');
    if (!current) {
      const task = async () => {
        const limit = AbortSignal.timeout(45 * 60000);
        for (let attempt = 0; attempt < 30; attempt++) {
          const result = await workflow.run(actor, limit, bootstrap);
          if (result.kind !== 'updating') return result;
          await delay(1500);
        }
        throw Error('未获得批次锁');
      };
      current = task()
        .then(
          (result) => console.info('SAP 批次', result),
          () => console.error('SAP 批次失败'),
        )
        .finally(() => {
          current = undefined;
        });
    }
    return { kind: 'submitted' };
  };
}
