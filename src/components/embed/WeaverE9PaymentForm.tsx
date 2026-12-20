import { Copy, ExternalLink, Minus, Plus, Search, Upload } from 'lucide-react';
import {
  e9CellCls,
  e9InputCls,
  e9LabelCls,
  e9SelectCls,
  e9TdCls,
  e9ThCls,
  formatMoney,
  type E9EvidenceMode,
  type E9PaymentFormState,
} from './weaverE9FormTypes';

interface Props {
  form: E9PaymentFormState;
  onChange: (next: E9PaymentFormState) => void;
  onNotice: (msg: string) => void;
}

function SearchField({
  value,
  onChange,
  required,
}: {
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
}) {
  return (
    <div className="flex items-center gap-1">
      <div className="relative flex-1 min-w-0">
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`${e9InputCls} pr-6`}
        />
        <Search className="w-3.5 h-3.5 text-[#999999] absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
      </div>
      {required && <span className="text-[#e60012] font-bold shrink-0">*</span>}
    </div>
  );
}

export function WeaverE9PaymentForm({ form, onChange, onNotice }: Props) {
  const detailTotal = Number(form.rows.reduce((s, r) => s + (Number(r.taxIncludedYuan) || 0), 0).toFixed(2));
  const pendingYuan = Math.max(0, Number((form.contractAmountYuan - form.historyPaidYuan).toFixed(2)));
  const ratioPct =
    form.contractAmountYuan > 0 ? Number(((detailTotal / form.contractAmountYuan) * 100).toFixed(2)) : 0;
  const invTotal = Number(form.invoices.reduce((s, r) => s + r.totalYuan, 0).toFixed(2));
  const invNet = Number(form.invoices.reduce((s, r) => s + r.netYuan, 0).toFixed(2));
  const invTax = Number(form.invoices.reduce((s, r) => s + r.taxYuan, 0).toFixed(2));

  const set = <K extends keyof E9PaymentFormState>(key: K, value: E9PaymentFormState[K]) => {
    onChange({ ...form, [key]: value });
  };

  const updateRow = (id: string, patch: Partial<E9PaymentFormState['rows'][number]>) => {
    set(
      'rows',
      form.rows.map((r) => (r.id === id ? { ...r, ...patch } : r))
    );
  };

  const setSinglePaymentAmount = (yuan: number) => {
    const safeYuan = Math.max(0, Number.isFinite(yuan) ? yuan : 0);
    if (form.rows.length === 1) {
      onChange({
        ...form,
        invoiceAmountYuan: safeYuan,
        rows: [{ ...form.rows[0], taxIncludedYuan: safeYuan }],
      });
    } else {
      onChange({ ...form, invoiceAmountYuan: safeYuan });
    }
  };

  const addRow = () => {
    set('rows', [
      ...form.rows,
      {
        id: `pay-${Date.now()}`,
        costCenter: 'CC-SH-ADM01',
        invoiceType: '增值税专用发票',
        subject: '维修保养费',
        taxRate: 6,
        taxCode: 'J1',
        taxAccount: '22210101',
        taxIncludedYuan: 0,
      },
    ]);
  };

  const removeLastRow = () => {
    if (form.rows.length <= 1) {
      onNotice('付款类型要求明细至少保留一行');
      return;
    }
    set('rows', form.rows.slice(0, -1));
  };

  return (
    <div className="bg-white border border-[#d8d8d8] text-[#222222]">
      {/* Form Title Banner */}
      <div className="bg-[#e8e8e8] border-b border-[#d8d8d8] py-2.5 text-center text-[15px] font-bold text-[#111111]">
        费用款项支付
      </div>

      {/* Contact Strip */}
      <div className="bg-[#f2f2f2] border-b border-[#d8d8d8] px-3 py-1.5 text-right text-[11.5px] text-[#333333]">
        流程对接人：<span className="text-[#1f78d1] font-medium space-x-2"><span>裴培</span><span>李瑾文</span><span>蒋颖慧</span></span>
      </div>

      {/* Main 6-Column E9 Grid */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse table-fixed min-w-[760px]">
          <colgroup>
            <col className="w-[15%]" />
            <col className="w-[18%]" />
            <col className="w-[15%]" />
            <col className="w-[18%]" />
            <col className="w-[14%]" />
            <col className="w-[20%]" />
          </colgroup>
          <tbody>
            <tr>
              <td className={e9LabelCls}>申请人</td>
              <td className={`${e9CellCls} text-center text-[#1f78d1]`}>{form.applicant}</td>
              <td className={e9LabelCls}>申请部门</td>
              <td className={`${e9CellCls} text-center text-[#1f78d1]`}>{form.applyDept}</td>
              <td className={e9LabelCls}>申请日期</td>
              <td className={`${e9CellCls} text-center`}>{form.applyDate}</td>
            </tr>
            <tr>
              <td className={e9LabelCls}>报销人</td>
              <td className={e9CellCls}>
                <SearchField value={form.reimburseUser} onChange={(v) => set('reimburseUser', v)} required />
              </td>
              <td className={e9LabelCls}>报销人部门</td>
              <td className={e9CellCls}>
                <input value={form.reimburseDept} onChange={(e) => set('reimburseDept', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls}>报销人联系方式</td>
              <td className={e9CellCls}>
                <input value={form.reimbursePhone} onChange={(e) => set('reimbursePhone', e.target.value)} className={e9InputCls} />
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>费用归属</td>
              <td className={e9CellCls}>
                <SearchField value={form.expenseOwner} onChange={(v) => set('expenseOwner', v)} required />
              </td>
              <td className={e9LabelCls}>付款类型</td>
              <td className={e9CellCls}>
                <div className="flex items-center gap-1">
                  <select value={form.paymentType} onChange={(e) => set('paymentType', e.target.value)} className={e9SelectCls}>
                    <option>含票付款</option>
                    <option>挂账后付款</option>
                    <option>预付款</option>
                    <option>退还保证金/押金</option>
                    <option>支付保证金/押金</option>
                    <option>冲账</option>
                    <option>挂账</option>
                    <option>退还预收款</option>
                  </select>
                  <span className="text-[#e60012] font-bold">*</span>
                </div>
              </td>
              <td className={e9LabelCls}>报销币种</td>
              <td className={e9CellCls}>
                <SearchField value={form.currency} onChange={(v) => set('currency', v)} required />
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>费用性质</td>
              <td className={e9CellCls}>
                <div className="flex items-center gap-1">
                  <select value={form.expenseNature} onChange={(e) => set('expenseNature', e.target.value)} className={e9SelectCls}>
                    <option>维护保养费</option>
                    <option>外协服务费</option>
                    <option>设备租赁费</option>
                    <option>咨询服务费</option>
                    <option>市场宣传费</option>
                    <option>物流运输费</option>
                  </select>
                  <span className="text-[#e60012] font-bold">*</span>
                </div>
              </td>
              <td className={e9LabelCls}>安全生产费类别</td>
              <td className={e9CellCls}>
                <input value={form.safetyCategory} onChange={(e) => set('safetyCategory', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls}>原预付金额</td>
              <td className={e9CellCls}>
                <input value={form.originPrepayAmount} onChange={(e) => set('originPrepayAmount', e.target.value)} className={e9InputCls} />
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>是否银企直联</td>
              <td className={e9CellCls}>
                <select value={form.isBankDirect} onChange={(e) => set('isBankDirect', e.target.value as '否' | '是')} className={e9SelectCls}>
                  <option value="是">是</option>
                  <option value="否">否</option>
                </select>
              </td>
              <td className={e9LabelCls} />
              <td className={e9CellCls} />
              <td className={e9LabelCls}>预计账单费用</td>
              <td className={e9CellCls}>
                <input value={form.expectedBillFee} onChange={(e) => set('expectedBillFee', e.target.value)} className={e9InputCls} />
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>挂账原单据号</td>
              <td className={e9CellCls}>
                <input value={form.originAccrualDocNo} onChange={(e) => set('originAccrualDocNo', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls}>关联原预付/挂账流程</td>
              <td colSpan={3} className={e9CellCls}>
                <input value={form.relOriginPrepayFlow} onChange={(e) => set('relOriginPrepayFlow', e.target.value)} className={e9InputCls} />
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>费用事由</td>
              <td colSpan={5} className={e9CellCls}>
                <div className="flex items-center gap-1">
                  <input value={form.reason} onChange={(e) => set('reason', e.target.value)} className={e9InputCls} />
                  <span className="text-[#e60012] font-bold">*</span>
                </div>
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>是否有合同</td>
              <td className={e9CellCls}>
                <div className="flex items-center gap-1">
                  <select value={form.hasContract} onChange={(e) => set('hasContract', e.target.value as '是' | '否')} className={e9SelectCls}>
                    <option value="是">是</option>
                    <option value="否">否</option>
                  </select>
                  <span className="text-[#e60012] font-bold">*</span>
                </div>
              </td>
              <td className={e9LabelCls}>相关合同</td>
              <td colSpan={3} className={e9CellCls}>
                <input value={form.relatedContract} onChange={(e) => set('relatedContract', e.target.value)} className={e9InputCls} />
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>合同金额（含税）</td>
              <td className={e9CellCls}>
                <input
                  type="number"
                  min={0}
                  value={form.contractAmountYuan}
                  onChange={(e) => set('contractAmountYuan', Math.max(0, Number(e.target.value) || 0))}
                  className={`${e9InputCls} text-right font-mono`}
                />
              </td>
              <td className={e9LabelCls}>合同编号</td>
              <td className={e9CellCls}>
                <input value={form.contractNo} onChange={(e) => set('contractNo', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls}>本次付款比例</td>
              <td className={`${e9CellCls} text-right pr-3 font-mono`}>{ratioPct}%</td>
            </tr>
            <tr>
              <td className={e9LabelCls}>历史付款金额</td>
              <td className={e9CellCls}>
                <input
                  type="number"
                  min={0}
                  value={form.historyPaidYuan}
                  onChange={(e) => set('historyPaidYuan', Math.max(0, Number(e.target.value) || 0))}
                  className={`${e9InputCls} text-right font-mono`}
                />
              </td>
              <td className={e9LabelCls}>待付款金额</td>
              <td className={`${e9CellCls} text-right pr-3 font-mono`}>{formatMoney(pendingYuan)}</td>
              <td className={e9LabelCls}>流程 ID（只读）</td>
              <td className={`${e9CellCls} font-mono text-[11px]`}>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.processIdEnabled}
                    onChange={(e) => set('processIdEnabled', e.target.checked)}
                  />
                  <span>{form.processIdEnabled ? 'wf_expense_pay_e9' : '模拟缺失流程 ID'}</span>
                </label>
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>供应商</td>
              <td className={e9CellCls}>
                <input value={form.supplierName} onChange={(e) => set('supplierName', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls}>供应商编号</td>
              <td className={e9CellCls}>
                <div className="grid grid-cols-[1.45fr_0.85fr] gap-1">
                  <SearchField value={form.supplierCode} onChange={(v) => set('supplierCode', v)} />
                  <SearchField value={form.supplierCodeSub} onChange={(v) => set('supplierCodeSub', v)} />
                </div>
              </td>
              <td className={e9LabelCls}>供应商地点</td>
              <td className={e9CellCls}>
                <input value={form.supplierSite} onChange={(e) => set('supplierSite', e.target.value)} className={e9InputCls} />
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>关联用车申请</td>
              <td className={e9CellCls}><input value={form.relCar} onChange={(e) => set('relCar', e.target.value)} className={e9InputCls} /></td>
              <td className={e9LabelCls}>关联团建活动申请</td>
              <td className={e9CellCls}><SearchField value={form.relTeamBuild} onChange={(v) => set('relTeamBuild', v)} /></td>
              <td className={e9LabelCls}>关联外部培训申请</td>
              <td className={e9CellCls}><input value={form.relTraining} onChange={(e) => set('relTraining', e.target.value)} className={e9InputCls} /></td>
            </tr>
            <tr>
              <td className={e9LabelCls}>关联外协采购流程</td>
              <td className={e9CellCls}><input value={form.relOutsourceProc} onChange={(e) => set('relOutsourceProc', e.target.value)} className={e9InputCls} /></td>
              <td className={e9LabelCls}>关联采购立项</td>
              <td className={e9CellCls}><SearchField value={form.relPurchaseInit} onChange={(v) => set('relPurchaseInit', v)} /></td>
              <td className={e9LabelCls}>关联其他流程</td>
              <td className={e9CellCls}><SearchField value={form.relOtherFlow} onChange={(v) => set('relOtherFlow', v)} /></td>
            </tr>
            <tr>
              <td className={e9LabelCls}>上传纸质发票及其他附件</td>
              <td colSpan={5} className={`${e9CellCls} py-2`}>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onNotice('本地演示页面未连接真实泛微文件服务，未执行上传')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#d9d9d9] rounded-[2px] bg-white hover:bg-[#f5f5f5] text-[12px] cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>上传附件</span>
                    </button>
                    <span className="text-[11.5px] text-[#666666]">最大500M/个</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <span className="text-[#666666]">演示附件状态：</span>
                    <select
                      aria-label="演示附件状态"
                      value={form.evidenceMode}
                      onChange={(e) => set('evidenceMode', e.target.value as E9EvidenceMode)}
                      className="h-[24px] px-1.5 border border-[#c7d9f1] rounded-[2px] bg-[#f4f7fb] text-[#0d306f]"
                    >
                      <option value="available">材料齐全（可读验收证明）</option>
                      <option value="missing">确认缺验收证明</option>
                      <option value="unauthorized">无权读取附件</option>
                      <option value="unreadable">附件读取失败</option>
                      <option value="unknown">上游未返回状态</option>
                    </select>
                  </div>
                </div>
                {form.evidenceMode === 'available' && (
                  <div className="flex flex-wrap gap-3 text-[11.5px] mb-1">
                    <a
                      href="/demo/e9-attachments/accept-proof-e9-pay"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[#1f78d1] hover:underline"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>项目服务验收证明_Q2.txt（演示原件）</span>
                    </a>
                    <a
                      href="/demo/e9-attachments/contract-e9-pay"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[#1f78d1] hover:underline"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>年度维保框架合同_HT-2026-YW-018.txt（演示原件）</span>
                    </a>
                  </div>
                )}
                <div className="text-[11.5px] text-[#e60012]">
                  含纸质发票、合同、对账单、港澳台及国外发票等其他附件
                </div>
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>上传电子发票</td>
              <td colSpan={5} className={`${e9CellCls} py-2`}>
                <div className="text-[11.5px] text-[#e60012]">
                  电子发票为中国大陆电子发票（不含港澳台及国外发票）
                </div>
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>凭证抬头文本</td>
              <td colSpan={5} className={e9CellCls}>{form.voucherHeaderText}</td>
            </tr>
            <tr>
              <td className={e9LabelCls}>凭证行文本</td>
              <td colSpan={5} className={e9CellCls}>{form.voucherLineText}</td>
            </tr>
            <tr>
              <td className={e9LabelCls}>产品经理</td>
              <td colSpan={3} className={e9CellCls}>
                <input value={form.productManager} onChange={(e) => set('productManager', e.target.value)} className={`${e9InputCls} max-w-[220px]`} />
              </td>
              <td className={e9LabelCls}>产品经理所属事业部</td>
              <td className={e9CellCls}>{form.productDept}</td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Sub-table 1: Payment Detail Rows */}
      <div className="mt-2 border-t border-[#d8d8d8] px-2 pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2 py-1.5">
          <div className="text-[11.5px] text-[#e60012] flex-1 text-center">
            付款类型为：挂账后付款、预付款、退还保证金、退还押金、支付保证金、支付押金时，无需删除空明细行，必须保留一行。正常提交即可。
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button type="button" onClick={addRow} title="新增明细行" className="w-5 h-5 rounded-[2px] bg-[#2896e6] text-white inline-flex items-center justify-center cursor-pointer">
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button type="button" onClick={removeLastRow} title="删除末行" className="w-5 h-5 rounded-[2px] bg-[#b8c0c8] text-white inline-flex items-center justify-center cursor-pointer">
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="复制末行"
              onClick={() => {
                const last = form.rows[form.rows.length - 1];
                if (last) set('rows', [...form.rows, { ...last, id: `pay-${Date.now()}` }]);
              }}
              className="w-5 h-5 rounded-[2px] bg-[#9aa3ad] text-white inline-flex items-center justify-center cursor-pointer"
            >
              <Copy className="w-3 h-3" />
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse min-w-[780px]">
            <thead>
              <tr>
                <th className={`${e9ThCls} w-8`}><input type="checkbox" aria-label="全选" /></th>
                <th className={`${e9ThCls} w-12`}>序号</th>
                <th className={e9ThCls}>成本中心</th>
                <th className={e9ThCls}>发票类型</th>
                <th className={e9ThCls}>费用科目</th>
                <th className={`${e9ThCls} w-20`}>税率</th>
                <th className={`${e9ThCls} w-16`}>税码</th>
                <th className={`${e9ThCls} w-24`}>税科目</th>
                <th className={`${e9ThCls} w-32`}>价税合计</th>
              </tr>
            </thead>
            <tbody>
              {form.rows.map((r, i) => (
                <tr key={r.id}>
                  <td className={e9TdCls}><input type="checkbox" aria-label={`选择第${i + 1}行`} /></td>
                  <td className={e9TdCls}>{i + 1}</td>
                  <td className={e9TdCls}>
                    <input value={r.costCenter} onChange={(e) => updateRow(r.id, { costCenter: e.target.value })} className={e9InputCls} />
                  </td>
                  <td className={e9TdCls}>
                    <div className="flex items-center gap-1">
                      <select value={r.invoiceType} onChange={(e) => updateRow(r.id, { invoiceType: e.target.value })} className={e9SelectCls}>
                        <option>增值税专用发票</option>
                        <option>增值税电子普通发票</option>
                        <option>纸质普通发票</option>
                      </select>
                      <span className="text-[#e60012] font-bold">*</span>
                    </div>
                  </td>
                  <td className={e9TdCls}>
                    <SearchField value={r.subject} onChange={(v) => updateRow(r.id, { subject: v })} required />
                  </td>
                  <td className={e9TdCls}>
                    <div className="flex items-center gap-0.5">
                      <input
                        type="number"
                        min={0}
                        max={20}
                        value={r.taxRate}
                        onChange={(e) => updateRow(r.id, { taxRate: Number(e.target.value) || 0 })}
                        className={`${e9InputCls} text-right`}
                      />
                      <span>%</span>
                    </div>
                  </td>
                  <td className={e9TdCls}>{r.taxCode}</td>
                  <td className={`${e9TdCls} font-mono`}>{r.taxAccount}</td>
                  <td className={e9TdCls}>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={r.taxIncludedYuan}
                      onChange={(e) => updateRow(r.id, { taxIncludedYuan: Math.max(0, Number(e.target.value) || 0) })}
                      className={`${e9InputCls} text-right font-mono`}
                    />
                  </td>
                </tr>
              ))}
              <tr className="bg-[#fafafa]">
                <td colSpan={8} className={`${e9TdCls} text-right font-medium`}>价税合计(合计)</td>
                <td data-testid="payment-total-included" className={`${e9TdCls} text-right font-mono font-semibold`}>{formatMoney(detailTotal)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Sub-table 2: Invoice Recognition Table */}
      <div className="mt-2 border-t border-[#d8d8d8] px-2 pb-2">
        <div className="flex justify-end py-1">
          <button type="button" disabled title="删除发票行" className="w-5 h-5 rounded-[2px] bg-[#b8c0c8] text-white inline-flex items-center justify-center opacity-70">
            <Minus className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse min-w-[920px]">
            <thead>
              <tr>
                <th className={`${e9ThCls} w-8`}><input type="checkbox" aria-label="全选发票" /></th>
                <th className={e9ThCls}>序号</th>
                <th className={e9ThCls}>发票图片</th>
                <th className={e9ThCls}>购买方名称</th>
                <th className={e9ThCls}>销售方名称</th>
                <th className={e9ThCls}>发票类型</th>
                <th className={e9ThCls}>价税合计</th>
                <th className={e9ThCls}>不含税金额</th>
                <th className={e9ThCls}>税额</th>
                <th className={e9ThCls}>发票号码</th>
                <th className={e9ThCls}>明细行数量</th>
                <th className={e9ThCls}>是否异常</th>
                <th className={e9ThCls}>入账结果</th>
                <th className={e9ThCls}>购买方纳税人识别号</th>
              </tr>
            </thead>
            <tbody>
              {form.invoices.map((inv, idx) => (
                <tr key={inv.id}>
                  <td className={e9TdCls}><input type="checkbox" aria-label={`发票${idx + 1}`} /></td>
                  <td className={e9TdCls}>{idx + 1}</td>
                  <td className={`${e9TdCls} text-[#1f78d1]`}>演示缩略图</td>
                  <td className={e9TdCls}>{inv.buyerName}</td>
                  <td className={e9TdCls}>{inv.sellerName}</td>
                  <td className={e9TdCls}>{inv.invoiceType}</td>
                  <td className={`${e9TdCls} font-mono`}>{formatMoney(inv.totalYuan)}</td>
                  <td className={`${e9TdCls} font-mono`}>{formatMoney(inv.netYuan)}</td>
                  <td className={`${e9TdCls} font-mono`}>{formatMoney(inv.taxYuan)}</td>
                  <td className={`${e9TdCls} font-mono`}>{inv.invoiceNo}</td>
                  <td className={e9TdCls}>{inv.lineCount}</td>
                  <td className={e9TdCls}>{inv.isAbnormal}</td>
                  <td className={e9TdCls}>{inv.postingResult}</td>
                  <td className={`${e9TdCls} font-mono`}>{inv.buyerTaxId}</td>
                </tr>
              ))}
              <tr>
                <td colSpan={6} className={`${e9TdCls} font-medium`}>合计</td>
                <td className={`${e9TdCls} font-mono`}>{formatMoney(invTotal)}</td>
                <td className={`${e9TdCls} font-mono`}>{formatMoney(invNet)}</td>
                <td className={`${e9TdCls} font-mono`}>{formatMoney(invTax)}</td>
                <td colSpan={5} className={e9TdCls} />
              </tr>
            </tbody>
          </table>
        </div>
        <div className="flex justify-end items-center gap-2 pt-1.5 text-[11.5px] text-[#666666]">
          <span>共{form.invoices.length}条</span>
          <span className="px-1.5 py-0.5 border border-[#d9d9d9] rounded-[2px] bg-white">10 条/页</span>
          <span>跳至 1 页</span>
        </div>
      </div>

      {/* Payment Info Section */}
      <div className="bg-[#e8e8e8] border-y border-[#d8d8d8] py-1.5 text-center text-[12.5px] font-medium text-[#222222]">
        付款信息
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse table-fixed min-w-[760px]">
          <colgroup>
            <col className="w-[15%]" />
            <col className="w-[18%]" />
            <col className="w-[15%]" />
            <col className="w-[18%]" />
            <col className="w-[14%]" />
            <col className="w-[20%]" />
          </colgroup>
          <tbody>
            <tr>
              <td className={e9LabelCls}>账户名</td>
              <td className={e9CellCls}><input value={form.accountName} onChange={(e) => set('accountName', e.target.value)} className={e9InputCls} /></td>
              <td className={e9LabelCls}>付款金额（原币）</td>
              <td className={e9CellCls}>
                <div className="flex items-center gap-1">
                  <input
                    data-testid="payment-amount-input"
                    type="number"
                    min={0}
                    step="0.01"
                    value={detailTotal}
                    onChange={(e) => setSinglePaymentAmount(Number(e.target.value))}
                    className={`${e9InputCls} text-right font-mono`}
                  />
                  <span className="text-[#e60012] font-bold">*</span>
                </div>
              </td>
              <td className={e9LabelCls}>账号</td>
              <td className={e9CellCls}>
                <div className="grid grid-cols-[1fr_64px] gap-1">
                  <SearchField value={form.accountNo} onChange={(v) => set('accountNo', v)} />
                  <SearchField value={form.accountNoSub} onChange={(v) => set('accountNoSub', v)} />
                </div>
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>银行名称</td>
              <td className={e9CellCls}><input value={form.bankName} onChange={(e) => set('bankName', e.target.value)} className={e9InputCls} /></td>
              <td className={e9LabelCls}>支行名称</td>
              <td className={e9CellCls}><input value={form.branchName} onChange={(e) => set('branchName', e.target.value)} className={e9InputCls} /></td>
              <td className={`${e9LabelCls} whitespace-normal leading-tight`}>
                <div>付款备注</div>
                <div className="text-[10.5px] font-bold">请控制在20个字符以内</div>
              </td>
              <td className={e9CellCls}>
                <input
                  maxLength={20}
                  value={form.paymentRemark}
                  onChange={(e) => set('paymentRemark', e.target.value)}
                  className={e9InputCls}
                />
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>银行行号</td>
              <td className={e9CellCls}><input value={form.bankSwiftCode} onChange={(e) => set('bankSwiftCode', e.target.value)} className={e9InputCls} /></td>
              <td className={e9LabelCls} />
              <td className={e9CellCls} />
              <td className={e9LabelCls}>发票金额</td>
              <td className={e9CellCls}>
                <input
                  type="number"
                  min={0}
                  value={form.invoiceAmountYuan}
                  onChange={(e) => set('invoiceAmountYuan', Math.max(0, Number(e.target.value) || 0))}
                  className={`${e9InputCls} text-right font-mono`}
                />
              </td>
            </tr>
            <tr>
              <td colSpan={6} className="bg-white border border-[#d8d8d8] px-3 py-2 text-[11.5px] text-[#333333] leading-relaxed">
                <div>1、弹出“ERP错误信息”请联系各地费用会计；</div>
                <div>
                  2、供应商编号：选择“供应商编号”时，通过“高级搜索”无法找到对应公司，请提交财务管理中心下的非采购类OA供应商主数据新增流程。流程通过并完成SAP新建后，再提交支付流程；如果发现供应商编号选择后，带出来的银行信息（账号、银行名称、支行名称）与实际支付不一致时，请提交财务管理中心下的非采购类OA供应商主数据更新流程，流程通过并完成SAP更新后，再提交支付流程；
                </div>
                <div>3、付款类型：</div>
                <div className="pl-2">
                  含票付款：是指按照发票或者合同付款；<br />
                  挂账后付款：是指前期已挂账，经过一定周期后办理付款；<br />
                  预付款：是指按照合同付款条款，无发票即支付约定金额；<br />
                  退还保证金/押金：是指供应商投标保证金和押金的退回支付；<br />
                  支付保证金/押金：是指支付客户的招投标保证金和押金；<br />
                  冲账：是指已预付款后办理发票入账事项；<br />
                  挂账：是指发票立账，暂不付款；<br />
                  退还预收款：因未完成交付等各类情况，需要将预收货款退还客户
                </div>
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>是否为外包业务</td>
              <td colSpan={5} className={e9CellCls}>
                <div className="flex items-center gap-2">
                  <select value={form.isOutsourcing} onChange={(e) => set('isOutsourcing', e.target.value as '否' | '是')} className={`${e9SelectCls} max-w-[140px]`}>
                    <option value="否">否</option>
                    <option value="是">是</option>
                  </select>
                  <span className="text-[11.5px] text-[#333333]">如无特殊需要，请不要勾选此项</span>
                </div>
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>CRM编号</td>
              <td colSpan={5} className={e9CellCls}>
                <input value={form.crmNo} onChange={(e) => set('crmNo', e.target.value)} className={`${e9InputCls} max-w-[240px]`} />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
