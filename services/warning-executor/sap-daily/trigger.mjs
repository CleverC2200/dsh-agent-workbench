import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
const hour = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  hourCycle: 'h23',
}).format(new Date());
if (process.argv.length !== 3 || process.argv[2] !== '--daily' || hour !== '10')
  throw Error('仅限上海时间 10 点的日批任务');
const login = JSON.parse(
  await readFile(
    join(
      homedir(),
      'Library/Application Support/Synear GEA/DSH/profiles/desktop/gea/web-login.json',
    ),
    'utf8',
  ),
);
if (
  login.environment !== 'production' ||
  login.base !== 'https://gea.synear.cn/gea-boot' ||
  String(login.auth?.tenantId) !== '0' ||
  !login.auth.token
)
  throw Error('请先登录正式 GEA');
async function invoke(operation) {
  const response = await fetch('https://gea.synear.cn:4443/gea-warning/client', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(24000),
    headers: {
      'Content-Type': 'application/json',
      'X-Access-Token': login.auth.token,
      'X-Tenant-Id': '0',
      'X-GEA-Environment': 'production',
    },
    body: JSON.stringify({ operation }),
  });
  if (!response.ok) throw Error('预警服务未确认请求，请核对批次与登录状态');
  const result = await response.json();
  if (result.ok !== true || !result.value) throw Error('预警服务返回失败');
  return result.value;
}
const start = await invoke('sap-daily-start');
if (start.kind !== 'submitted') throw Error('未受理批次');
for (let i = 0; i < 150; i++) {
  await delay(20000);
  const r = await invoke('sap-daily-progress');
  if (r.kind === 'updating') continue;
  if (r.kind !== 'done' || r.date !== day) throw Error('当日批次未完成，请检查预警服务');
  const {
    date,
    candidates,
    materials,
    frozen,
    unfrozen,
    skipped,
    issues,
    visible,
    forecastFailures,
  } = r;
  console.log(
    JSON.stringify({
      date,
      candidates,
      materials,
      frozen,
      unfrozen,
      skipped,
      issues,
      visible,
      forecastFailures,
    }),
  );
  if (issues || forecastFailures) process.exitCode = 1;
  process.exit();
}
throw Error('批次等待超时，请核对服务端结果，不重复提交');
