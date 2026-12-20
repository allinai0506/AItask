export type E9FormKind = 'expense' | 'payment';

export type E9EvidenceMode = 'available' | 'missing' | 'unauthorized' | 'unreadable' | 'unknown';

export interface E9ExpenseDetailRow {
  id: string;
  costCenter: string;
  invoiceType: string;
  subject: string;
  taxRate: number;
  taxCode: string;
  taxIncludedYuan: number;
}

export interface E9PaymentDetailRow {
  id: string;
  costCenter: string;
  invoiceType: string;
  subject: string;
  taxRate: number;
  taxCode: string;
  taxAccount: string;
  taxIncludedYuan: number;
}

export interface E9InvoiceRow {
  id: string;
  buyerName: string;
  sellerName: string;
  invoiceType: string;
  totalYuan: number;
  netYuan: number;
  taxYuan: number;
  invoiceNo: string;
  lineCount: number;
  isAbnormal: '否' | '是';
  postingResult: string;
  buyerTaxId: string;
  uniqueCode: string;
  status: string;
}

export interface E9ExpenseFormState {
  requestId: string;
  docNo: string;
  voucherNo: string;
  returnMsg: string;
  applicant: string;
  applyDept: string;
  applyDate: string;
  reimburseUser: string;
  reimburseDept: string;
  reimburseLevel: string;
  expenseOwner: string;
  workBase: string;
  expenseNature: string;
  isBankDirect: '否' | '是';
  paymentRemark: string;
  currency: string;
  safetyCategory: string;
  hasPettyCash: '否' | '是';
  pettyCashAmount: string;
  pettyCashFlow: string;
  loanNo: string;
  reason: string;
  tripStart: string;
  tripEnd: string;
  tripPlace: string;
  relTeamBuild: string;
  relDispatch: string;
  relTrip: string;
  relCar: string;
  relTraining: string;
  relMeal: string;
  withinStandard: '是' | '否';
  overStandardReason: string;
  voucherHeaderText: string;
  voucherLineText: string;
  projectManager: string;
  payeeName: string;
  payeeAccount: string;
  bankName: string;
  branchName: string;
  rows: E9ExpenseDetailRow[];
  invoices: E9InvoiceRow[];
}

export interface E9PaymentFormState {
  requestId: string;
  processIdEnabled: boolean;
  applicant: string;
  applyDept: string;
  applyDate: string;
  reimburseUser: string;
  reimburseDept: string;
  reimbursePhone: string;
  expenseOwner: string;
  paymentType: string;
  currency: string;
  expenseNature: string;
  safetyCategory: string;
  originPrepayAmount: string;
  isBankDirect: '否' | '是';
  expectedBillFee: string;
  originAccrualDocNo: string;
  relOriginPrepayFlow: string;
  reason: string;
  hasContract: '是' | '否';
  relatedContract: string;
  contractAmountYuan: number;
  contractNo: string;
  historyPaidYuan: number;
  supplierName: string;
  supplierCode: string;
  supplierCodeSub: string;
  supplierSite: string;
  relCar: string;
  relTeamBuild: string;
  relTraining: string;
  relOutsourceProc: string;
  relPurchaseInit: string;
  relOtherFlow: string;
  voucherHeaderText: string;
  voucherLineText: string;
  productManager: string;
  productDept: string;
  accountName: string;
  accountNo: string;
  accountNoSub: string;
  bankName: string;
  branchName: string;
  bankSwiftCode: string;
  paymentRemark: string;
  invoiceAmountYuan: number;
  isOutsourcing: '否' | '是';
  crmNo: string;
  contactOwner: string;
  evidenceMode: E9EvidenceMode;
  rows: E9PaymentDetailRow[];
  invoices: E9InvoiceRow[];
}

export const INITIAL_EXPENSE_FORM: E9ExpenseFormState = {
  requestId: 'FYBX-20260807-0042',
  docNo: 'FYBX-20260807-0042',
  voucherNo: '',
  returnMsg: '',
  applicant: '沈菲',
  applyDept: 'OA流程组',
  applyDate: '2026-08-07',
  reimburseUser: '沈菲',
  reimburseDept: 'OA流程组',
  reimburseLevel: 'P6-高级专员',
  expenseOwner: '华东运营中心',
  workBase: '上海',
  expenseNature: '差旅费',
  isBankDirect: '否',
  paymentRemark: '南京客户回访差旅费报销',
  currency: 'CNY',
  safetyCategory: '',
  hasPettyCash: '否',
  pettyCashAmount: '',
  pettyCashFlow: '',
  loanNo: '',
  reason: '2026年8月上旬赴南京客户现场沟通E9流程上线方案差旅费报销',
  tripStart: '2026-08-03',
  tripEnd: '2026-08-05',
  tripPlace: '南京',
  relTeamBuild: '',
  relDispatch: '',
  relTrip: 'CCSQ-20260801-019',
  relCar: '',
  relTraining: '',
  relMeal: '',
  withinStandard: '是',
  overStandardReason: '',
  voucherHeaderText: '报销',
  voucherLineText: '报销',
  projectManager: '周明远',
  payeeName: '沈菲',
  payeeAccount: '6222 **** **** 3812',
  bankName: '招商银行',
  branchName: '招商银行上海张江支行',
  rows: [
    {
      id: 'exp-1',
      costCenter: 'CC-SH-102',
      invoiceType: '增值税电子普通发票',
      subject: '差旅费-交通',
      taxRate: 9,
      taxCode: 'J2',
      taxIncludedYuan: 545,
    },
    {
      id: 'exp-2',
      costCenter: 'CC-SH-102',
      invoiceType: '增值税专用发票',
      subject: '差旅费-住宿',
      taxRate: 6,
      taxCode: 'J1',
      taxIncludedYuan: 1060,
    },
  ],
  invoices: [
    {
      id: 'inv-e1',
      buyerName: '示例科技有限公司',
      sellerName: '上海虹桥铁路客运服务',
      invoiceType: '电子普通发票',
      totalYuan: 545,
      netYuan: 500,
      taxYuan: 45,
      invoiceNo: '263120000018842',
      lineCount: 1,
      isAbnormal: '否',
      postingResult: '待入账',
      buyerTaxId: '91310115MA1DEMO01X',
      uniqueCode: 'DEMO-EINV-001',
      status: '已关联',
    },
    {
      id: 'inv-e2',
      buyerName: '示例科技有限公司',
      sellerName: '南京金陵商务酒店有限公司',
      invoiceType: '专用发票',
      totalYuan: 1060,
      netYuan: 1000,
      taxYuan: 60,
      invoiceNo: '263210000059217',
      lineCount: 1,
      isAbnormal: '否',
      postingResult: '待入账',
      buyerTaxId: '91310115MA1DEMO01X',
      uniqueCode: 'DEMO-EINV-002',
      status: '已关联',
    },
  ],
};

export const INITIAL_PAYMENT_FORM: E9PaymentFormState = {
  requestId: 'FKSQ-20260807-0012',
  processIdEnabled: true,
  applicant: '沈菲',
  applyDept: 'OA流程组',
  applyDate: '2026-08-07',
  reimburseUser: '沈菲',
  reimburseDept: 'OA流程组',
  reimbursePhone: '138-0000-8821',
  expenseOwner: '园区行政运维部',
  paymentType: '含票付款',
  currency: 'CNY',
  expenseNature: '维护保养费',
  safetyCategory: '',
  originPrepayAmount: '',
  isBankDirect: '是',
  expectedBillFee: '1000.00',
  originAccrualDocNo: '',
  relOriginPrepayFlow: '',
  reason: '2026年Q2园区空调系统例行巡检保养费用款项支付',
  hasContract: '是',
  relatedContract: '年度维保框架合同（HT-2026-YW-018）',
  contractAmountYuan: 120000,
  contractNo: 'HT-2026-YW-018',
  historyPaidYuan: 30000,
  supplierName: '星云机电维保有限公司',
  supplierCode: 'SUP-80412',
  supplierCodeSub: '001',
  supplierSite: '上海',
  relCar: '',
  relTeamBuild: '',
  relTraining: '',
  relOutsourceProc: '',
  relPurchaseInit: 'CGLX-20260115-008',
  relOtherFlow: '',
  voucherHeaderText: '付款',
  voucherLineText: 'Q2空调维保费',
  productManager: '陈建国',
  productDept: '综合行政事业部',
  accountName: '星云机电维保有限公司',
  accountNo: '3100 1580 **** **** 0921',
  accountNoSub: 'CNY',
  bankName: '中国建设银行',
  branchName: '建行上海高新支行',
  bankSwiftCode: '105290073001',
  paymentRemark: 'Q2空调维保结算',
  invoiceAmountYuan: 1000,
  isOutsourcing: '否',
  crmNo: '',
  contactOwner: '林财务',
  evidenceMode: 'available',
  rows: [
    {
      id: 'pay-1',
      costCenter: 'CC-SH-ADM01',
      invoiceType: '增值税专用发票',
      subject: '维修保养费',
      taxRate: 6,
      taxCode: 'J1',
      taxAccount: '22210101',
      taxIncludedYuan: 1000,
    },
  ],
  invoices: [
    {
      id: 'inv-p1',
      buyerName: '示例科技有限公司',
      sellerName: '星云机电维保有限公司',
      invoiceType: '专用发票',
      totalYuan: 1000,
      netYuan: 943.4,
      taxYuan: 56.6,
      invoiceNo: '263110000074108',
      lineCount: 1,
      isAbnormal: '否',
      postingResult: '校验通过',
      buyerTaxId: '91310115MA1DEMO01X',
      uniqueCode: 'DEMO-PINV-001',
      status: '未入账',
    },
  ],
};

export function calcNetAmount(totalYuan: number, taxRatePct: number): number {
  if (!Number.isFinite(totalYuan) || totalYuan <= 0) return 0;
  const rate = Number.isFinite(taxRatePct) && taxRatePct >= 0 ? taxRatePct / 100 : 0;
  return Number((totalYuan / (1 + rate)).toFixed(2));
}

export function formatMoney(n: number): string {
  if (!Number.isFinite(n)) return '0.00';
  return n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Authentic Weaver E9 styling tokens (crisp bordered spreadsheet-like OA grid)
export const e9LabelCls =
  'bg-[#f2f2f2] border border-[#d8d8d8] px-2.5 py-1.5 text-[12px] text-[#333333] text-center align-middle whitespace-nowrap';
export const e9CellCls =
  'bg-white border border-[#d8d8d8] px-2 py-1 text-[12px] text-[#222222] align-middle';
export const e9InputCls =
  'w-full h-[26px] px-2 text-[12px] text-[#222222] bg-white border border-[#d9d9d9] rounded-[2px] focus:outline-none focus:border-[#2896e6]';
export const e9SelectCls =
  'w-full h-[26px] px-1.5 text-[12px] text-[#222222] bg-white border border-[#d9d9d9] rounded-[2px] focus:outline-none focus:border-[#2896e6]';
export const e9ThCls =
  'bg-[#f5f5f5] border border-[#d8d8d8] px-2 py-1.5 text-[12px] font-normal text-[#333333] text-center whitespace-nowrap';
export const e9TdCls =
  'bg-white border border-[#d8d8d8] px-1.5 py-1 text-[12px] text-[#333333] text-center align-middle whitespace-nowrap';
