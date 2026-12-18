export * from './workbench/original/salesPlanWorkflow.ts';
export * from './workbench/original/contracts.ts';
export * from './workbench/original/workbenches/regionalApproval/models/salesPlanLocalDraftModel.ts';
export * from './workbench/original/workbenches/regionalApproval/models/salesPlanReturnModel.ts';
export * from './workbench/original/workbenches/regionalApproval/models/salesPlanCorrectionModel.ts';
export * from './workbench/original/workbenches/regionalApproval/models/salesPlanAccessModel.ts';
export * from './workbench/original/workbenches/regionalApproval/models/salesPlanActionModel.ts';
export * from './workbench/original/workbenches/regionalApproval/models/salesPlanSubmitModel.ts';
export type { ApprovalStageId } from './workbench/original/workbenches/regionalApproval/salesPlanDomain.ts';
import { rowPacketSql, unpackRowPackets } from '../business/shared/row-packets.mjs';

export const salesPlanReportPackets = {
  sql: (sql: string, columns: string[], order: string[]) => rowPacketSql(sql, columns, order),
  rows: (packets: Record<string, unknown>[], columns: string[], keys: string[]) =>
    unpackRowPackets(packets, columns, keys),
};
