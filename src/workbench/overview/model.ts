import type { GeaSalesPlanListItem as Plan } from '../original/contracts.ts';
import type { SalesPlanRole } from '../original/salesPlanWorkflow.ts';
import {
  addExactDecimals,
  subtractExactDecimals,
} from '../original/workbenches/regionalApproval/regionalApprovalQueryModel.ts';

export const stages = {
  customer: '客户提报',
  region: '城市经理审批',
  province: '省区审批',
  area: '大区审批',
  category: '品类计划审批',
};
export const dimensions = {
  base: '基地',
  area: '大区',
  province: '省区',
  region: '区域',
  customer: '客户',
};
export type Dimension = keyof typeof dimensions;
export type Organization = Exclude<Dimension, 'customer'>;
type MonthlyTarget = {
  monthlyTargetAmount?: string | null;
  targetIssue?: 'INVALID' | 'UNAVAILABLE' | null;
};
type OrganizationFields = MonthlyTarget &
  Pick<
    Plan,
    | 'dealerName'
    | 'baseName'
    | 'areaName'
    | 'areaCode'
    | 'regionName'
    | 'provinceName'
    | 'provinceCode'
    | 'provinceRegionName'
    | 'orgName'
    | 'orgCode'
    | 'salesGroupName'
  >;
type Dealer = OrganizationFields & { dealerCode: string; dealerStatus: '启用' | '解冻' };
export type AuthorizedDealers = { month: string; total: number; dealers: readonly Dealer[] };
export type Customer = MonthlyTarget & {
  id: string;
  documentId?: string;
  name: string;
  path: Record<Organization, string>;
  keys: Record<Organization, string>;
  plans: Plan[];
};

function customer(id: string, row: OrganizationFields): Customer {
  const clean = (...values: (string | null | undefined)[]) =>
    values.find((value) => value?.trim())?.trim();
  const path = {
    base: clean(row.baseName) ?? '基地待核实',
    area: clean(row.areaName, row.regionName, row.areaCode) ?? '大区待核实',
    province: clean(row.provinceName, row.provinceRegionName, row.provinceCode) ?? '省区待核实',
    region: clean(row.orgName, row.salesGroupName, row.orgCode) ?? '区域待核实',
  };
  const area = clean(row.areaCode) ?? path.area;
  const province = clean(row.provinceCode) ?? path.province;
  const region = clean(row.orgCode) ?? path.region;
  return {
    id,
    monthlyTargetAmount: row.monthlyTargetAmount,
    targetIssue: row.targetIssue,
    name: clean(row.dealerName) ?? id,
    path,
    keys: {
      base: path.base,
      area,
      province: JSON.stringify([area, province]),
      region: JSON.stringify([area, province, region]),
    },
    plans: [],
  };
}

export function monthlyDocuments(plans: Plan[]): Customer[] {
  return plans.map((plan) => ({
    ...customer(plan.dealerCode?.trim() || plan.planId, plan),
    plans: [plan],
    documentId: plan.planId,
  }));
}

export function customers(month: string, plans: Plan[], directory: AuthorizedDealers) {
  const rows = new Map<string, Customer>();
  if (
    !directory ||
    directory.month !== month ||
    !Array.isArray(directory.dealers) ||
    directory.total !== directory.dealers.length
  )
    throw Error('INCOMPLETE_DEALER_SCOPE');
  for (const dealer of directory.dealers) {
    const id = dealer.dealerCode?.trim();
    if (!id || rows.has(id)) throw Error('INVALID_AUTHORIZED_DEALER');
    if (dealer.dealerStatus !== '启用' && dealer.dealerStatus !== '解冻')
      throw Error('GEA_DEALER_STATUS_MISSING');
    rows.set(id, customer(id, dealer));
  }
  for (const plan of plans) {
    const id = plan.dealerCode?.trim();
    if (!id) throw Error('MISSING_DEALER_CODE');
    rows.get(id)?.plans.push(plan);
  }
  return [...rows.values()];
}

const unknown = '待核实';
const approvalCodes = {
  region: 'REGION_APPROVAL',
  province: 'PROVINCE_APPROVAL',
  area: 'AREA_APPROVAL',
  category: 'CATEGORY_APPROVAL',
} as const;
type ApprovalRole = keyof typeof approvalCodes;
const approvalRoles = Object.keys(approvalCodes) as ApprovalRole[];

function verifiedNodes(plan: Plan) {
  const item = plan.approvalProgress;
  if (
    !item ||
    !plan.versionId ||
    item.versionId !== plan.versionId ||
    !Array.isArray(item.nodes) ||
    !item.nodes.length ||
    !['APPROVED', 'REJECTED', 'PENDING'].includes(item.state) ||
    !item.nodes.every(
      (node) => node && approvalRoles.some((r) => approvalCodes[r] === node.code),
    ) ||
    new Set(item.nodes.map((n) => n.code)).size !== item.nodes.length ||
    item.nodes.filter((n) => n.state === 'PENDING').length !== (item.state === 'PENDING' ? 1 : 0) ||
    (item.state === 'APPROVED') !== [5, 10].includes(plan.status) ||
    (item.state === 'REJECTED' && (plan.status < 6 || plan.status > 9))
  )
    return;
  return item.nodes;
}

function submission(row: Customer) {
  if (!row.plans.length) return '未提报';
  if (row.plans.length !== 1) return '多单待核实';
  const [plan] = row.plans;
  if (plan.status === 0) return row.documentId ? '草稿' : '未提报';
  if (plan.status === 10) return '回写完成';
  if (plan.status === 5) return '审批完成待回写';
  if (plan.status >= 6 && plan.status <= 9) return '已退回';
  if (plan.status < 1 || plan.status > 4) return unknown;
  const active = verifiedNodes(plan)?.find((n) => n.state === 'PENDING');
  const role = approvalRoles.find((r) => approvalCodes[r] === active?.code);
  return role ? '待' + stages[role] : '审批节点待核实';
}

export function approval(row: Customer, stage: ApprovalRole) {
  if (!row.plans.length) return;
  if (row.plans.length !== 1) return '多单待核实';
  const [plan] = row.plans;
  if (plan.status === 0) return;
  const nodes = verifiedNodes(plan);
  if (!nodes) return unknown;
  const node = nodes.find((n) => n.code === approvalCodes[stage]);
  if (!node || node.state === 'SKIPPED') return;
  if (node.state === 'RESUMED') return '重提免审';
  switch (node.state) {
    case 'PENDING':
      return plan.status >= 6 ? '退回待修改' : '待审';
    case 'APPROVED':
      return '已通过';
    case 'NOT_REACHED':
      return '未到达';
    case 'RETURNED':
    case 'REJECTED':
      return '已退回';
    default:
      return unknown;
  }
}

export type Item = { customer: Customer; status: string };
export function stageItems(rows: Customer[], stage: SalesPlanRole): Item[] {
  const priority = (status: string) =>
    ['未提报', '待审'].includes(status) ? 0 : ['回写完成', '已通过'].includes(status) ? 2 : 1;
  return rows
    .flatMap((customer) => {
      const status = stage === 'customer' ? submission(customer) : approval(customer, stage);
      return status && status !== '重提免审' ? [{ customer, status }] : [];
    })
    .sort(
      (a, b) =>
        priority(a.status) - priority(b.status) || a.customer.id.localeCompare(b.customer.id, 'zh'),
    );
}

export function progress(items: Item[], submit: boolean) {
  const pending = items.filter(({ status }) => status === (submit ? '未提报' : '待审')).length;
  const done = items.filter(({ status }) =>
    submit
      ? status === '审批节点待核实' ||
        (!['未提报', '已退回'].includes(status) && !status.includes(unknown))
      : status === '已通过',
  ).length;
  const uncertain = items.some(
    ({ status }) =>
      (status.includes(unknown) && status !== '审批节点待核实') || (submit && status === '已退回'),
  );
  const verified = !uncertain && items.length > 0;
  return {
    total: items.length,
    done,
    pending,
    uncertain,
    rate: verified ? done / items.length : undefined,
  };
}

export function groupItems(items: Item[], dim: Organization, submit: boolean) {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const id = item.customer.keys[dim];
    const members = groups.get(id) ?? [];
    members.push(item);
    groups.set(id, members);
  }
  return [...groups]
    .map(([id, members]) => {
      const { path } = members[0].customer;
      const parent =
        dim === 'region' ? [path.area, path.province] : dim === 'province' ? [path.area] : [];
      return {
        id,
        dimension: dim,
        name: path[dim],
        parent: parent.join(' / '),
        members,
        ...progress(members, submit),
      };
    })
    .sort(
      (a, b) =>
        (!submit ? b.pending - a.pending : 0) ||
        (a.rate ?? 2) - (b.rate ?? 2) ||
        a.name.localeCompare(b.name, 'zh'),
    );
}

export function targetFor(customer: Customer) {
  const { plans, monthlyTargetAmount, targetIssue } = customer;
  if (plans.length > 1) return;
  const recorded = plans[0]?.targetAmount;
  if (recorded != null && /^\d+(?:\.\d+)?$/.test(String(recorded))) return String(recorded);
  if (
    !targetIssue &&
    monthlyTargetAmount != null &&
    /^\d{1,16}(?:\.\d{1,2})?$/.test(monthlyTargetAmount)
  )
    return monthlyTargetAmount;
}

export function totals(items: Item[]) {
  const planned = items.filter(({ customer }) => customer.plans.length > 0);
  const ambiguous = planned.some(({ customer }) => customer.plans.length !== 1);
  const sum = (key: 'currentAmount' | 'currentQty') => {
    if (!planned.length || ambiguous) return;
    const values = planned.map(({ customer }) => String(customer.plans[0][key]));
    if (!values.every((value) => /^-?\d+(?:\.\d+)?$/.test(value))) return;
    return addExactDecimals(values);
  };
  const targets = items
    .map(({ customer }) => targetFor(customer))
    .filter((value): value is string => value !== undefined);
  const incompletePlan = planned.some(({ customer }) => targetFor(customer) == null);
  const target = !incompletePlan && targets.length ? addExactDecimals(targets) : undefined;
  const amount = sum('currentAmount');
  return {
    planCount: ambiguous ? undefined : planned.length,
    targetCount: targets.length,
    target,
    amount,
    qty: sum('currentQty'),
    difference:
      target != null && amount != null ? subtractExactDecimals(amount, target) : undefined,
  };
}
