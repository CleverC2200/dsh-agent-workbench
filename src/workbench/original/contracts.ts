import type { CorrectionFields } from './workbenches/regionalApproval/models/salesPlanCorrectionModel.ts';

export type GeaSalesPlanId = string;

export type GeaSalesPlanDecimal = string;

export type GeaSalesPlanGroupMetrics = {
  dimension: 'area' | 'province' | 'region' | 'base' | 'customer';
  key: string;
  targetAmount: string;
  planAmount: string | null;
  diffAmount: string | null;
  planQty: string | null;
  amountProgress?: string | null;
  shipmentError?: string | null;
  shipAmount?: string | null;
  shipQty?: string | null;
};

export type GeaSalesPlanPage<T> = {
  records: T[];
  total: number;
  size: number;
  current: number;
  pages: number;
  groupMetrics?: GeaSalesPlanGroupMetrics[];
  summary?: {
    targetAmount: string;
    planAmount: string | null;
    diffAmount: string | null;
    planQty: string | null;
  };
};

export type GeaSalesPlanPeriod = {
  periodId: GeaSalesPlanId;
  tenantId: GeaSalesPlanId;
  periodMonth: string;
  planType: string;
  planTypeCode: string;

  status?: string;
  submitDeadline?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type GeaSalesPlanPeriodQuery = {
  periodsOnly?: true;
  forceRefresh?: boolean;
  periodMonth?: string;
  planType?: string;
  pageNo?: number;
  pageSize?: number;
  signal?: AbortSignal;
};

export type GeaSalesPlanListItem = {
  approvalProgress?: {
    versionId: string;
    state: 'PENDING' | 'APPROVED' | 'REJECTED' | 'UNKNOWN';
    nodes: ReadonlyArray<{ code: string; state: string }>;
  };
  channelCode?: string | null;
  channelName?: string | null;
  orderType?: 'M' | 'Z';
  monthlyApproved?: boolean;
  hasCorrection?: boolean;
  mPlanAmount?: string | null;
  mPlanQty?: string | null;
  shipmentError?: string | null;
  shipmentPending?: boolean;
  shipmentQueryFailed?: boolean;
  shipAmount?: string | null;
  shipQty?: string | null;
  corrPlanAmount?: string | null;
  corrPlanQty?: string | null;
  amountProgress?: string | null;
  correctionProgress?: string | null;
  prevAdjAddQty?: string | null;
  prevAdjCutQty?: string | null;
  planId: string;
  versionId: string;
  seq: number;
  periodId: GeaSalesPlanId;
  planTypeCode: string;
  dealerCode?: GeaSalesPlanId | null;
  orgCode?: string | null;
  orgName?: string | null;
  provinceCode?: string | null;
  provinceName?: string | null;
  areaCode?: string | null;
  areaName?: string | null;

  regionName?: string | null;
  provinceRegionName?: string | null;
  salesGroupName?: string | null;
  baseName?: string | null;
  dealerName?: string | null;
  status: number;
  returnReason?: string | null;
  targetQty: GeaSalesPlanDecimal;
  targetAmount: GeaSalesPlanDecimal;
  skuCount: number;
  currentQty: GeaSalesPlanDecimal;
  currentAmount: GeaSalesPlanDecimal;
  submitter?: string | null;
  submitTime?: string | null;
  finishedAt?: string | null;
  updatedAt?: string | null;
};

export type GeaSalesPlanPageQuery = {
  forReport?: true;
  approvalRole?: GeaSalesPlanApprovalRole;
  versionIds?: string[];
  summaryOnly?: boolean;
  orderType?: 'M' | 'Z';
  periodId?: GeaSalesPlanId;
  planTypeCode?: string;
  dealerCode?: GeaSalesPlanId;
  areaCode?: string;
  provinceCode?: string;
  orgCode?: string;
  baseName?: string;
  status?: number;
  statuses?: number[];
  pageNo?: number;
  pageSize?: number;
  signal?: AbortSignal;
};

export type GeaSalesPlanVersion = {
  orderType?: 'M' | 'Z';
  id: string;
  planId: string;
  seq: number;
  periodId: GeaSalesPlanId;
  planTypeCode: string;
  dealerCode?: GeaSalesPlanId | null;
  orgCode?: string | null;
  orgName?: string | null;
  provinceCode?: string | null;
  provinceName?: string | null;
  areaCode?: string | null;
  areaName?: string | null;
  baseName?: string | null;
  status: number;
  effective: boolean;
  returnReason?: string | null;
  targetAmount: GeaSalesPlanDecimal;
  targetQty: GeaSalesPlanDecimal;
  submitter?: string | null;
  submitTime?: string | null;
  finishedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type GeaSalesPlanSku = CorrectionFields & {
  corrBaseQty?: GeaSalesPlanDecimal;
  nodeAdjAddQty?: GeaSalesPlanDecimal | null;
  nodeAdjCutQty?: GeaSalesPlanDecimal | null;
  prevAdjAddQty?: GeaSalesPlanDecimal | null;
  prevAdjCutQty?: GeaSalesPlanDecimal | null;
  editable?: boolean;
  id: GeaSalesPlanId;
  versionId: string;
  skuCode: GeaSalesPlanId;

  materialDescription?: string | null;
  skuName?: string | null;
  productCategName: string;
  baseQty: GeaSalesPlanDecimal;
  qty: GeaSalesPlanDecimal;
  price: GeaSalesPlanDecimal;
  amt: GeaSalesPlanDecimal;
  amtBase: GeaSalesPlanDecimal;
  regionConfirmedQty?: GeaSalesPlanDecimal | null;
  regionConfirmedAmount?: GeaSalesPlanDecimal | null;
  provinceConfirmedQty?: GeaSalesPlanDecimal | null;
  provinceConfirmedAmount?: GeaSalesPlanDecimal | null;
  areaConfirmedQty?: GeaSalesPlanDecimal | null;
  areaConfirmedAmount?: GeaSalesPlanDecimal | null;
  categoryConfirmedQty?: GeaSalesPlanDecimal | null;
  categoryConfirmedAmount?: GeaSalesPlanDecimal | null;
};

export type GeaSalesPlanSkuReview = {
  versionId: string;
  skus: GeaSalesPlanSku[];
  months: [string, string, string];
  rows: Array<{
    skuCode: string;
    shipments: [string | null, string | null, string | null];
  }>;
  shipmentUnavailable: boolean;
};

export type GeaSalesPlanApprovalLog = {
  nodeOrder?: number | null;
  decisionJson?: string | null;
  id: GeaSalesPlanId;
  planId: string;
  versionId: string;
  fromStatus?: number | null;
  toStatus: number;
  actionCode: string;
  operatorCode: string;
  operatorName?: string | null;
  remark?: string | null;
  requestId?: string | null;
  traceId?: string | null;
  serviceClientId?: string | null;
  actionAt: string;
};

export type GeaSalesPlanApprovalRole = 'region' | 'province' | 'area' | 'category';

export type GeaSalesPlanActionContext = {
  policy?: 'role-visible-v1';
  roleActions?: Array<{ role: GeaSalesPlanApprovalRole; allowedActions: GeaSalesPlanAction[] }>;
  versionId: string;
  status: number;
  nodeOrder?: number | null;
  allowedActions: GeaSalesPlanAction[];
  snapshotHash: string;
  reason?: 'MISSING_PERMISSION' | 'NOT_CANDIDATE' | 'UNAVAILABLE' | null;
};

export type GeaSalesPlanDetail = {
  correctionContext?: {
    contract?: 'absolute-net-v1';
    monthlyApproved: boolean;
    hasCorrection?: boolean;
    approvalOpen: boolean;
  };
  dmsMock?: {
    source: 'DMS_MOCK';
    syncStatus: string;
    finishedAt: string | null;
    receipts: Array<{ key: string; dmsId: string }>;
  };

  actionContext?: GeaSalesPlanActionContext;

  currentVersion: GeaSalesPlanVersion;
  skus: GeaSalesPlanSku[];
  versions: GeaSalesPlanVersion[];
  logs: GeaSalesPlanApprovalLog[];
};

export type GeaSalesPlanChangeType = 'ADDED' | 'DELETED' | 'UPDATED';

export type GeaSalesPlanSkuDiff = {
  skuCode: GeaSalesPlanId;
  changeType: GeaSalesPlanChangeType;
  before?: GeaSalesPlanSku | null;
  after?: GeaSalesPlanSku | null;
  qtyDelta: GeaSalesPlanDecimal;
  amountDelta: GeaSalesPlanDecimal;
};

export type GeaSalesPlanResourceQuery = {
  approvalRole?: GeaSalesPlanApprovalRole;
  planId: string;
  orderType?: 'M' | 'Z';
  signal?: AbortSignal;
};

export type GeaSalesPlanVersionSkuQuery = {
  versionId: string;
  signal?: AbortSignal;
};

export type GeaSalesPlanCompareQuery = {
  planId: string;
  fromVersionId: string;
  toVersionId: string;
  signal?: AbortSignal;
};

export type GeaSalesPlanAddedSku = {
  skuCode: GeaSalesPlanId;
  qty: GeaSalesPlanDecimal;
};

export type GeaSalesPlanSkuQuote = {
  skuCode: GeaSalesPlanId;
  skuName: string;
  productCategName: string;
  price: GeaSalesPlanDecimal | null;
};

export type GeaSalesPlanSkuQuoteQuery = {
  planId: string;
  versionId: string;
  skuCodes: GeaSalesPlanId[];
  signal?: AbortSignal;
};

export type GeaSalesPlanReportFacts = {
  planId: string;
  versionId: string;
  month: string;
  fallbackAreaName?: string | null;
  rows: Array<{
    skuCode: string;
    grading: string | null;
    inventoryOrganization: string | null;
    customerType: string | null;
    customerGroup: string | null;
    materialGroupCode: string | null;
    materialGroupName: string | null;
  }>;
};

export type GeaSalesPlanReportRequest = {
  planId: string;
  versionId: string;
  resolveAreaName?: true;
};

export type GeaSalesPlanReportResult = {
  planId: string;
  versionId: string;
} & (
  | { status: 'denied' }
  | { status: 'restricted'; skus: GeaSalesPlanSku[] }
  | { status: 'complete'; skus: GeaSalesPlanSku[]; facts: GeaSalesPlanReportFacts }
);

export type GeaSalesPlanSubmitItem = {
  useLatestSkuPrice?: true;
  confirmedQty?: GeaSalesPlanDecimal;
  adjAddQty?: string;
  adjCutQty?: string;
  skuCode: GeaSalesPlanId;
  productCategName: string;
  baseQty: GeaSalesPlanDecimal;
  qty: GeaSalesPlanDecimal;
  price: GeaSalesPlanDecimal;
};

export type GeaSalesPlanSubmitRequest = {
  sourceVersionId?: GeaSalesPlanId;
  adjustmentMode?: 'ABSOLUTE_NET';
  orderType: 'M' | 'Z';
  status: number;
  periodId: GeaSalesPlanId;
  periodMonth: string;
  planTypeCode: string;
  channelCode: string;
  dealerCode: GeaSalesPlanId;
  orgCode?: string;
  provinceCode?: string;
  areaCode?: string;
  baseName?: string;
  targetQty: GeaSalesPlanDecimal;
  targetAmount: GeaSalesPlanDecimal;
  submitterCode: string;
  submitterName?: string;
  items: GeaSalesPlanSubmitItem[];
};

export type GeaSalesPlanSubmitReceipt = {
  planId: GeaSalesPlanId;
  versionId: GeaSalesPlanId;
  seq: number;
  status: number;
  replayed: boolean;
  requestId: string;
  traceId: string;
  auditId?: string | null;
};

export type GeaSalesPlanSubmitParams = {
  source: { planId: string; versionId: string };
  request: GeaSalesPlanSubmitRequest;
  idempotencyKey: string;
  requestId: string;
};

export type GeaSalesPlanAction = 'APPROVE' | 'REJECT' | 'SAVE';

export type GeaSalesPlanSkuAdjustment = {
  skuCode: GeaSalesPlanId;

  adjustQty: GeaSalesPlanDecimal;
};

export type GeaSalesPlanActionRequest = {
  addedSkus?: GeaSalesPlanAddedSku[];
  expectedReturnTargetStage?: number;
  approvalPolicy?: 'role-visible-v1';
  approvalRole?: GeaSalesPlanApprovalRole;
  adjustmentMode?: 'ABSOLUTE_NET';
  expectedSnapshot?: string;
  action: GeaSalesPlanAction;
  expectedStatus: number;
  remark?: string;
  adjustments?: GeaSalesPlanSkuAdjustment[];
};

export type GeaSalesPlanActionReceipt = {
  approvalRole?: GeaSalesPlanApprovalRole;

  approvedRoles?: GeaSalesPlanApprovalRole[];
  planId: GeaSalesPlanId;
  versionId: GeaSalesPlanId;
  fromStatus: number;
  toStatus: number;
  replayed: boolean;
  requestId: string;
  traceId: string;
  auditId?: string | null;
};

export type GeaSalesPlanActionParams = {
  planId?: GeaSalesPlanId;
  versionId: GeaSalesPlanId;
  request: GeaSalesPlanActionRequest;
  idempotencyKey: string;
  requestId: string;
};
