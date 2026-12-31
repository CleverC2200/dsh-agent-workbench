import { oemSeries, oemCapacity } from './oem-sources.js';
import { canonicalBaseName, latestTransferSnapshot, physicalTunnelKey } from './relations.js';

const codeOf = (row) => (typeof row.material_code === 'string' ? row.material_code.trim() : '');
const baseOf = (row) => canonicalBaseName(row.target_base);
const tagOf = (row) => (typeof row.transfer_tag === 'string' ? row.transfer_tag.trim() : '');
const odm = (row) => tagOf(row) === 'ODM代工品';
const externalUnit = (row) =>
  row.belong_base === 'ODM' && row.production_category === 'ODM' && row.tunnel_no === 'ODM';
const unitKey = (row) =>
  physicalTunnelKey(row.belong_base, row.production_unit ?? row.workshop, row.tunnel_no);

function checkOdm(products, transfers, lines, units) {
  const receivers = new Set(products.filter(odm).map(baseOf));
  const receiver = [...receivers][0];
  if (!receiver || receivers.size !== 1 || !transfers.some((r) => odm(r) && baseOf(r) === receiver))
    return '当月产品与调拨的 ODM 收货基地待核';
  if (!lines.length || !lines.every(externalUnit)) return 'ODM 标签与 SKU 产线不一致';
  if (
    lines.some((r) => !r.workshop?.trim() || !units.has(unitKey(r))) ||
    new Set(lines.map(unitKey)).size !== 1
  )
    return 'ODM 生产单位待核';
  if (
    [...products, ...transfers].some((r) =>
      baseOf(r) === receiver ? !odm(r) : tagOf(r) !== '调拨品',
    )
  )
    return '自产或其他供给标签与 ODM 并存';
  return '';
}

export function factoryMaster(month, sources) {
  const catalog = (sources?.products ?? []).filter(
    (r) => typeof r.stat_period === 'string' && r.stat_period.slice(0, 7) === month,
  );
  if (!catalog.length) return null;
  const { period, rows } = latestTransferSnapshot(sources.transfers ?? []);
  const transfers = Map.groupBy(rows, codeOf);
  const lines = Map.groupBy(sources.sku_capacity ?? [], codeOf);
  const units = new Set((sources.tunnels ?? []).filter(externalUnit).map(unitKey));
  const items = [];
  for (const [code, products] of Map.groupBy(catalog, codeOf)) {
    if (!code) continue;
    const routes = transfers.get(code) ?? [];
    const capacity = lines.get(code) ?? [];
    const kinds = routes.map(oemSeries);
    const oem = kinds.includes('oem') || kinds.includes('dual') || capacity.some(oemCapacity);
    if (!oem && !products.some(odm) && !routes.some(odm) && !capacity.some(externalUnit)) continue;
    const issue = oem
      ? kinds.includes('dual')
        ? '自产与 OEM 拆分待补'
        : '系列含 OEM，独立标识待补'
      : checkOdm(products, routes, capacity, units);
    items.push({
      code,
      kind: oem ? 'OEM' : 'ODM',
      bases: [...new Set(products.map(baseOf))],
      factory: issue ? null : capacity[0].workshop,
      issue,
    });
  }
  return { month, period, items };
}
