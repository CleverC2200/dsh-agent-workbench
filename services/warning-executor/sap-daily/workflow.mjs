import { randomUUID } from 'node:crypto';
const basePlant = new Map([
  ['郑州', '3001'],
  ['华东', '6001'],
  ['华南', '7001'],
  ['西南', '8001'],
  ['遂平', '9001'],
]);
export function routes(row) {
  const plant = basePlant.get(row.base);
  if (!plant || !/^([A-Z0-9_-]{1,40})$/.test(row.sku)) throw Error('物料或基地无效');
  if (row.base === '郑州' && ['调理肉', '调理肉制品'].includes(row.category?.trim()))
    return [plant, 'S101'];
  return row.base === '遂平' ? [plant, '5001'] : [plant];
}
const shanghai = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' });
const key = (r) => r.plant + ':' + r.sku;
const allowed = (c) => c === '' || c === '04';
const columns =
  'plant,sku,code,owned,frozen_at,state,details,batch_id,business_day::text AS day,revision';
async function each(items, fn) {
  for (let i = 0; i < items.length; i += 4) {
    const results = await Promise.allSettled(items.slice(i, i + 4).map(fn));
    const error = results.find((r) => r.status === 'rejected');
    if (error) throw error.reason;
  }
}
async function locked(pool, exclusive, fn) {
  const db = await pool.connect();
  let lost = false;
  db.on('error', () => {
    lost = true;
  });
  try {
    const sql = exclusive
      ? 'SELECT pg_try_advisory_lock(742101,1) AS ok'
      : 'SELECT pg_try_advisory_lock_shared(742101,1) AS ok';
    if (!(await db.query(sql)).rows[0].ok) return { kind: 'updating' };
    const control = (
      await db.query(
        'SELECT ' + columns + " FROM data_service.sap_turnover_snapshot WHERE plant='' AND sku=''",
      )
    ).rows[0];
    if (!exclusive && control?.state !== 'ready') {
      return { kind: control ? 'failed' : 'empty' };
    }
    let tail = Promise.resolve();
    const serial = {
      query: (...args) => {
        const work = tail.then(() => db.query(...args));
        tail = work.catch(() => {});
        return work;
      },
    };
    return await fn(serial, control, () => {
      if (lost) throw Error('数据库连接中断');
    });
  } finally {
    db.release(true);
  }
}
export function createWorkflow({
  pool,
  read,
  write,
  load,
  authorize,
  now = () => new Date(),
  enabled = false,
}) {
  async function update(db, record, action, actor, check, automatic = false) {
    const { plant, sku } = record;
    const persist = async (state, code, owned, frozenAt) => {
      const result = await db.query(
        'UPDATE data_service.sap_turnover_snapshot SET state=$3,code=$4,owned=$5,frozen_at=$6,actor=$7,revision=revision+1,updated_at=now() WHERE plant=$1 AND sku=$2 RETURNING ' +
          columns,
        [plant, sku, state, code, owned, frozenAt, actor],
      );
      if (result.rowCount !== 1) throw Error('物料记录不存在');
      return result.rows[0];
    };
    const inspect = async () => {
      try {
        const value = await read(plant, sku);
        return typeof value === 'string' && /^[A-Z0-9]{0,2}$/.test(value) ? value : null;
      } catch {
        return null;
      }
    };
    const before = (await inspect()) ?? (await inspect());
    let owned = record.owned && before === '04';
    let frozen = owned ? record.frozen_at : null;
    if (before === null) {
      await persist('unknown', null, record.owned, record.frozen_at);
      return 'failed';
    }
    const target = action === 'freeze' ? '04' : '';
    if (
      action === 'inspect' ||
      !allowed(before) ||
      before === target ||
      (action === 'unfreeze' && !owned)
    ) {
      await persist('confirmed', before, owned, frozen);
      return automatic ? 'skipped' : 'blocked';
    }
    if (!enabled) throw Error('SAP 变更未启用');
    await persist('checking', null, false, null);
    check();
    let accepted = false;
    try {
      accepted = (await write(plant, sku, target)) === true;
    } catch {}
    const after = (await inspect()) ?? (await inspect());
    if (after === null) {
      await persist('unknown', null, false, null);
      return 'failed';
    }
    if (after === '') {
      owned = false;
      frozen = null;
    } else if (after === '04' && target === '04' && accepted) {
      owned = true;
      frozen = now();
    } else if (after !== '04') {
      owned = false;
      frozen = null;
    }
    await persist('confirmed', after, owned, frozen);
    const outcome = accepted && after === target ? 'updated' : 'failed';
    console.info('SAP 物料回查', { actor, plant, sku, action, automatic, before, after, outcome });
    return outcome;
  }
  async function run(actor, signal, bootstrap = false) {
    if (!enabled && !bootstrap) throw Error('未启用自动处理');
    return locked(pool, true, async (db, control, alive) => {
      const started = now(),
        day = shanghai.format(started);
      if (
        bootstrap &&
        (control ||
          (await db.query('SELECT 1 FROM data_service.sap_turnover_snapshot LIMIT 1')).rowCount)
      )
        throw Error('仅允许空表初始化');
      if (control?.day === day && control.state === 'ready')
        return { kind: 'done', ...control.details.stats };
      if (control?.day >= day) throw Error('本日存在中断批次或日期回退，请人工核对');
      const batch = randomUUID();
      const check = () => {
        alive();
        signal.throwIfAborted();
        if (shanghai.format(now()) !== day) throw Error('批次跨日');
      };
      const data = await load(started, signal);
      if (data.businessDate !== day || data.date !== day || !data.rows.length)
        throw Error('当日快照不可用');
      const items = data.rows.flatMap((r) =>
        routes(r).map((plant) => ({ plant, sku: r.sku, details: r })),
      );
      if (new Set(items.map(key)).size !== items.length) throw Error('工厂与产品组合重复');
      check();
      await db.query(
        "INSERT INTO data_service.sap_turnover_snapshot (plant,sku,batch_id,business_day,state,actor,details) VALUES ('','',$1,$2,'running',$3,'{}') ON CONFLICT (plant,sku) DO UPDATE SET state='running',business_day=$2,batch_id=$1,actor=$3,details='{}',updated_at=now()",
        [batch, day, actor],
      );
      try {
        const stats = {
          candidates: data.rows.length,
          materials: items.length,
          unfrozen: 0,
          frozen: 0,
          skipped: 0,
          issues: 0,
        };
        const old = (
          await db.query(
            'SELECT ' +
              columns +
              ' FROM data_service.sap_turnover_snapshot WHERE owned AND business_day<$1',
            [day],
          )
        ).rows;
        const unresolved = new Set();
        if (bootstrap && old.length) throw Error('初始化存在历史记录');
        await each(old, async (r) => {
          check();
          const result = await update(db, r, 'unfreeze', actor, check, true);
          if (result === 'updated') stats.unfrozen++;
          if (result === 'failed') {
            unresolved.add(key(r));
            stats.issues++;
          }
        });
        await each(items, async (r) => {
          check();
          const record = (
            await db.query(
              "INSERT INTO data_service.sap_turnover_snapshot AS s (plant,sku,batch_id,business_day,state,actor,details) VALUES ($1,$2,$3,$4,'checking',$5,$6) ON CONFLICT (plant,sku) DO UPDATE SET batch_id=$3,business_day=$4,state='checking',actor=$5,details=$6,updated_at=now(),revision=s.revision+1 RETURNING " +
                columns,
              [r.plant, r.sku, batch, day, actor, r.details],
            )
          ).rows[0];
          if (unresolved.has(key(r))) {
            await db.query(
              "UPDATE data_service.sap_turnover_snapshot SET state='unknown' WHERE plant=$1 AND sku=$2",
              [r.plant, r.sku],
            );
            return;
          }
          const result = await update(
            db,
            record,
            bootstrap ? 'inspect' : 'freeze',
            actor,
            check,
            true,
          );
          if (result === 'updated') stats.frozen++;
          else if (result === 'failed') stats.issues++;
          else stats.skipped++;
        });
        check();
        const records = await db.query(
          "SELECT plant,sku,state,code,details FROM data_service.sap_turnover_snapshot WHERE batch_id=$1 AND plant<>''",
          [batch],
        );
        if (records.rowCount !== items.length || records.rows.some((r) => r.state === 'checking'))
          throw Error('物料未全部处理');
        const products = new Map(
          records.rows
            .filter((r) => r.state === 'confirmed' && allowed(r.code))
            .map((r) => [r.details.base + ':' + r.sku, r.details]),
        );
        stats.visible = products.size;
        if (data.forecast) {
          const input = [...products.values()];
          for (let i = 0; i < input.length; i += 10) {
            check();
            let forecasts;
            try {
              forecasts = await data.forecast(input.slice(i, i + 10));
            } catch {
              stats.forecastFailures =
                (stats.forecastFailures || 0) + input.slice(i, i + 10).length;
              continue;
            }
            for (const [id, value] of forecasts) {
              const row = products.get(id);
              if (!row) throw Error('预测数据越界');
              await db.query(
                "UPDATE data_service.sap_turnover_snapshot SET details=jsonb_set(details,'{forecast}',$4::jsonb) WHERE batch_id=$1 AND sku=$2 AND details->>'base'=$3",
                [batch, row.sku, row.base, JSON.stringify(value)],
              );
            }
          }
        }
        check();
        const { plan, threshold, source, variant } = data;
        const meta = { bootstrap, stats, plan, threshold, source, variant, date: day };
        await db.query(
          "UPDATE data_service.sap_turnover_snapshot SET state='ready',details=$2,updated_at=now(),revision=revision+1 WHERE plant='' AND batch_id=$1",
          [batch, meta],
        );
        return { kind: 'done', ...stats };
      } catch (error) {
        await db.query(
          "UPDATE data_service.sap_turnover_snapshot SET state='failed',updated_at=now() WHERE plant='' AND batch_id=$1",
          [batch],
        );
        throw error;
      }
    });
  }
  async function list(bases, revision) {
    return locked(pool, false, async (db, c) => {
      const rev = c.batch_id + ':' + c.revision;
      if (revision === rev) return { kind: 'same' };
      const materials = (
        await db.query(
          'SELECT ' +
            columns +
            " FROM data_service.sap_turnover_snapshot WHERE batch_id=$1 AND plant<>'' AND state='confirmed' AND code IN ('','04') AND details->>'base'=ANY($2::text[]) ORDER BY details->>'base',sku,plant",
          [c.batch_id, bases],
        )
      ).rows;
      const visible = await authorize(
        c.details,
        materials.map((m) => m.details),
      );
      const products = new Map();
      for (const m of materials) {
        const { base, sku } = m.details;
        const k = base + ':' + sku;
        if (!visible.has(k)) continue;
        const r = products.get(k) ?? { ...m.details, plants: [] };
        r.plants.push({
          kind: 'confirmed',
          plant: m.plant,
          code: m.code,
          version: m.revision,
          ...(enabled && (m.code === '' || m.owned) ? { canChange: true } : {}),
        });
        if (m.owned && m.frozen_at) r.frozenAt = m.frozen_at;
        products.set(k, r);
      }
      return {
        kind: 'ready',
        batchId: c.batch_id,
        revision: rev,
        date: c.day,
        businessDate: c.day,
        threshold: c.details.threshold,
        plan: c.details.plan,
        issueCount: c.details.stats.issues,
        rows: [...products.values()],
      };
    });
  }
  async function change(actor, { action, plant, sku, batchId, version, base }, signal) {
    if (!enabled || !['freeze', 'unfreeze'].includes(action)) throw Error('操作未开启');
    return locked(pool, false, async (db, c, alive) => {
      if (c.batch_id !== batchId) throw Error('清单已换批');
      if (
        !(
          await db.query('SELECT pg_try_advisory_lock(742102,hashtext($1)) AS ok', [
            plant + ':' + sku,
          ])
        ).rows[0].ok
      )
        throw Error('正在操作此物料');
      const row = (
        await db.query(
          'SELECT ' +
            columns +
            " FROM data_service.sap_turnover_snapshot WHERE plant=$1 AND sku=$2 AND batch_id=$3 AND state='confirmed'",
          [plant, sku, batchId],
        )
      ).rows[0];
      if (
        !row ||
        row.revision !== version ||
        row.details.base !== base ||
        !routes(row.details).includes(plant) ||
        !(action === 'freeze' ? row.code === '' : row.code === '04' && row.owned) ||
        !(await authorize(c.details, [row.details])).has(base + ':' + sku)
      )
        throw Error('无权限或状态已变化');
      try {
        const result = await update(db, row, action, actor, () => {
          alive();
          signal.throwIfAborted();
        });
        if (result !== 'updated') throw Error('SAP 状态不符，请刷新');
        return { kind: 'updated', sku, plant, code: action === 'freeze' ? '04' : '' };
      } finally {
        await db.query(
          "UPDATE data_service.sap_turnover_snapshot SET revision=revision+1,updated_at=now() WHERE plant=''",
        );
      }
    });
  }
  const progress = () =>
    locked(pool, false, async (_, c) => ({ kind: 'done', date: c.day, ...c.details.stats }));
  return { run, list, change, progress };
}
