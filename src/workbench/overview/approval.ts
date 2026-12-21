import type {
  GeaSalesPlanApprovalLog,
  GeaSalesPlanListItem as Plan,
  WorkbenchHost,
} from '../original/bridge.ts';
import { salesPlanWorkflow } from '../original/salesPlanWorkflow.ts';

const codes = ['REGION_APPROVAL', 'PROVINCE_APPROVAL', 'AREA_APPROVAL', 'CATEGORY_APPROVAL'];

export function currentApproval(
  plan: Plan,
  logs: GeaSalesPlanApprovalLog[],
): Plan['approvalProgress'] {
  if (!plan.versionId || !plan.planId || logs.some((log) => log.planId !== plan.planId)) return;
  const flow = salesPlanWorkflow(plan.planTypeCode);
  if (!flow.rolesKnown) return;
  const events = logs.filter((log) => log.versionId === plan.versionId);
  const first = events[0];
  if (!first) return;
  const resume =
    first.actionCode === 'RESUBMIT' &&
    first.fromStatus != null &&
    flow.resubmit(first.fromStatus) === first.toStatus;
  if (
    !resume &&
    !(
      first.actionCode === 'SUBMIT' &&
      first.fromStatus === 0 &&
      Number(flow.nextNode('0')) === first.toStatus
    )
  )
    return;
  let cursor = first.toStatus;
  if (!flow.actor(cursor) || cursor < 1 || cursor > 4) return;
  const nodes = codes.map((code, i) => ({
    code,
    state: !flow.actor(i + 1) ? 'SKIPPED' : i + 1 < cursor ? 'RESUMED' : 'NOT_REACHED',
  }));
  for (const event of events.slice(1)) {
    const { fromStatus: from, toStatus: to, actionCode: action } = event;
    if (from !== cursor) return;
    if (action === 'SAVE' && to === from) continue;
    if (action === 'DMS_SYNC' && from === 5 && to === 10) {
      cursor = to;
      continue;
    }
    if (from < 1 || from > 4 || (action !== 'APPROVE' && action !== 'REJECT')) return;
    if (action === 'APPROVE' && from === to) continue;
    if (flow.transition(from, action) !== to) return;
    nodes[from - 1].state = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    cursor = to;
  }
  if (cursor !== plan.status) return;
  if (cursor >= 1 && cursor <= 4) nodes[cursor - 1].state = 'PENDING';
  return {
    versionId: plan.versionId,
    state: cursor === 5 || cursor === 10 ? 'APPROVED' : cursor >= 6 ? 'REJECTED' : 'PENDING',
    nodes,
  };
}

export async function readApprovals(
  plans: Plan[],
  logs: WorkbenchHost['salesPlan']['logs'],
  signal: AbortSignal,
  visible: (planId: string) => boolean = () => true,
) {
  const result = [...plans];
  let index = 0;
  const worker = async () => {
    while (index < plans.length) {
      signal.throwIfAborted();
      const i = index++;
      const plan = plans[i];
      if (!visible(plan.planId) || !plan.versionId || !plan.status || plan.approvalProgress)
        continue;
      const history = await logs.invoke({ planId: plan.planId, signal });
      signal.throwIfAborted();
      result[i] = { ...plan, approvalProgress: currentApproval(plan, history) };
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, plans.length) }, worker));
  return result;
}
