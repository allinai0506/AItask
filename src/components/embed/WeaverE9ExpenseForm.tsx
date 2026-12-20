import { Copy, Minus, Plus, Search, Upload } from 'lucide-react';
import {
  calcNetAmount,
  e9CellCls,
  e9InputCls,
  e9LabelCls,
  e9SelectCls,
  e9TdCls,
  e9ThCls,
  formatMoney,
  type E9ExpenseFormState,
} from './weaverE9FormTypes';

interface Props {
  form: E9ExpenseFormState;
  onChange: (next: E9ExpenseFormState) => void;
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

export function WeaverE9ExpenseForm({ form, onChange, onNotice }: Props) {
  const totalIncluded = Number(form.rows.reduce((s, r) => s + (Number(r.taxIncludedYuan) || 0), 0).toFixed(2));
  const totalNet = Number(
    form.rows.reduce((s, r) => s + calcNetAmount(Number(r.taxIncludedYuan) || 0, Number(r.taxRate) || 0), 0).toFixed(2)
  );
  const invTotal = Number(form.invoices.reduce((s, r) => s + r.totalYuan, 0).toFixed(2));
  const invNet = Number(form.invoices.reduce((s, r) => s + r.netYuan, 0).toFixed(2));
  const invTax = Number(form.invoices.reduce((s, r) => s + r.taxYuan, 0).toFixed(2));

  const set = <K extends keyof E9ExpenseFormState>(key: K, value: E9ExpenseFormState[K]) => {
    onChange({ ...form, [key]: value });
  };

  const updateRow = (id: string, patch: Partial<E9ExpenseFormState['rows'][number]>) => {
    set(
      'rows',
      form.rows.map((r) => (r.id === id ? { ...r, ...patch } : r))
    );
  };

  const addRow = () => {
    set('rows', [
      ...form.rows,
      {
        id: `exp-${Date.now()}`,
        costCenter: 'CC-SH-102',
        invoiceType: '增值税电子普通发票',
        subject: '办公费',
        taxRate: 6,
        taxCode: 'J1',
        taxIncludedYuan: 0,
      },
    ]);
  };

  const removeLastRow = () => {
    if (form.rows.length <= 1) {
      onNotice('报销明细至少保留一行');
      return;
    }
    set('rows', form.rows.slice(0, -1));
  };

  return (
    <div className="bg-white border border-[#d8d8d8] text-[#222222]">
      {/* Form Title Banner */}
      <div className="bg-[#e8e8e8] border-b border-[#d8d8d8] py-2.5 text-center text-[15px] font-bold text-[#111111]">
        员工通用费用报销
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
            <col className="w-[14%]" />
            <col className="w-[19%]" />
            <col className="w-[14%]" />
            <col className="w-[20%]" />
          </colgroup>
          <tbody>
            <tr>
              <td className={e9LabelCls}>流程单据编号</td>
              <td colSpan={5} className={e9CellCls}>
                <span className="font-mono text-[#333333]">{form.docNo}</span>
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>凭证号</td>
              <td className={e9CellCls}>
                <input value={form.voucherNo} onChange={(e) => set('voucherNo', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls}>返回信息</td>
              <td colSpan={3} className={e9CellCls}>
                <input value={form.returnMsg} onChange={(e) => set('returnMsg', e.target.value)} className={e9InputCls} />
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>申请人</td>
              <td className={`${e9CellCls} text-center text-[#1f78d1]`}>{form.applicant}</td>
              <td className={e9LabelCls}>申请部门</td>
              <td className={`${e9CellCls} text-center text-[#1f78d1]`}>{form.applyDept}</td>
              <td className={e9LabelCls}>申请日期</td>
              <td className={`${e9CellCls} text-center`}>{form.applyDate}</td>
            </tr>
            <tr>
              <td className={e9LabelCls}>
                <div>报销人</div>
                <div className="text-[10.5px] text-[#e60012] leading-tight whitespace-normal mt-0.5">
                  费用发生人员，并非流程提交人，请谨慎填写
                </div>
              </td>
              <td className={e9CellCls}>
                <SearchField value={form.reimburseUser} onChange={(v) => set('reimburseUser', v)} required />
              </td>
              <td className={e9LabelCls}>报销人部门</td>
              <td className={e9CellCls}>
                <SearchField value={form.reimburseDept} onChange={(v) => set('reimburseDept', v)} required />
              </td>
              <td className={e9LabelCls}>报销人职级</td>
              <td className={e9CellCls}>
                <div className="flex items-center gap-1">
                  <select value={form.reimburseLevel} onChange={(e) => set('reimburseLevel', e.target.value)} className={e9SelectCls}>
                    <option>P5-专员</option>
                    <option>P6-高级专员</option>
                    <option>P7-经理</option>
                    <option>P8-总监</option>
                  </select>
                  <span className="text-[#e60012] font-bold">*</span>
                </div>
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>费用归属</td>
              <td className={e9CellCls}>
                <SearchField value={form.expenseOwner} onChange={(v) => set('expenseOwner', v)} required />
              </td>
              <td className={e9LabelCls}>常驻工作地</td>
              <td className={e9CellCls}>
                <input value={form.workBase} onChange={(e) => set('workBase', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls}>费用性质</td>
              <td className={e9CellCls}>
                <div className="flex items-center gap-1">
                  <select value={form.expenseNature} onChange={(e) => set('expenseNature', e.target.value)} className={e9SelectCls}>
                    <option>差旅费</option>
                    <option>业务招待费</option>
                    <option>办公费</option>
                    <option>交通费</option>
                    <option>培训费</option>
                    <option>团建费</option>
                    <option>通讯费</option>
                  </select>
                  <span className="text-[#e60012] font-bold">*</span>
                </div>
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>是否银企直联</td>
              <td className={e9CellCls}>
                <select value={form.isBankDirect} onChange={(e) => set('isBankDirect', e.target.value as '否' | '是')} className={e9SelectCls}>
                  <option value="否">否</option>
                  <option value="是">是</option>
                </select>
              </td>
              <td className={e9LabelCls}>付款备注</td>
              <td className={e9CellCls}>
                <input value={form.paymentRemark} onChange={(e) => set('paymentRemark', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls}>币种</td>
              <td className={e9CellCls}>
                <SearchField value={form.currency} onChange={(v) => set('currency', v)} required />
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>安全生产费类别</td>
              <td colSpan={5} className={e9CellCls}>
                <input value={form.safetyCategory} onChange={(e) => set('safetyCategory', e.target.value)} className={e9InputCls} />
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>是否向公司支取备用金</td>
              <td colSpan={5} className={e9CellCls}>
                <div className="flex items-center gap-1 max-w-[200px]">
                  <select value={form.hasPettyCash} onChange={(e) => set('hasPettyCash', e.target.value as '否' | '是')} className={e9SelectCls}>
                    <option value="否">否</option>
                    <option value="是">是</option>
                  </select>
                  <span className="text-[#e60012] font-bold">*</span>
                </div>
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>备用金金额</td>
              <td className={e9CellCls}>
                <input value={form.pettyCashAmount} onChange={(e) => set('pettyCashAmount', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls}>原支取备用金流程</td>
              <td className={e9CellCls}>
                <input value={form.pettyCashFlow} onChange={(e) => set('pettyCashFlow', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls}>借款流程编号</td>
              <td className={e9CellCls}>
                <input value={form.loanNo} onChange={(e) => set('loanNo', e.target.value)} className={e9InputCls} />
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
              <td className={e9LabelCls}>出差出发日期</td>
              <td className={e9CellCls}>
                <input type="date" value={form.tripStart} onChange={(e) => set('tripStart', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls}>出差结束日期</td>
              <td className={e9CellCls}>
                <input type="date" value={form.tripEnd} onChange={(e) => set('tripEnd', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls}>出差地点</td>
              <td className={e9CellCls}>
                <input value={form.tripPlace} onChange={(e) => set('tripPlace', e.target.value)} className={e9InputCls} />
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>关联团建活动申请</td>
              <td className={e9CellCls}>
                <SearchField value={form.relTeamBuild} onChange={(v) => set('relTeamBuild', v)} />
              </td>
              <td className={e9LabelCls}>关联派工单申请</td>
              <td className={e9CellCls}>
                <input value={form.relDispatch} onChange={(e) => set('relDispatch', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls}>关联出差申请</td>
              <td className={e9CellCls}>
                <input value={form.relTrip} onChange={(e) => set('relTrip', e.target.value)} className={e9InputCls} />
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>关联用车申请</td>
              <td className={e9CellCls}>
                <SearchField value={form.relCar} onChange={(v) => set('relCar', v)} />
              </td>
              <td className={e9LabelCls}>关联外部培训申请</td>
              <td className={e9CellCls}>
                <input value={form.relTraining} onChange={(e) => set('relTraining', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls} />
              <td className={e9CellCls} />
            </tr>
            <tr>
              <td className={e9LabelCls}>关联用餐申请流程</td>
              <td className={e9CellCls}>
                <input value={form.relMeal} onChange={(e) => set('relMeal', e.target.value)} className={e9InputCls} />
              </td>
              <td className="bg-[#f2f2f2] border border-[#d8d8d8] px-2 py-1 text-[11.5px] text-[#333333] text-center align-middle leading-tight">
                报销金额是否在申请标准内
              </td>
              <td className={e9CellCls}>
                <select value={form.withinStandard} onChange={(e) => set('withinStandard', e.target.value as '是' | '否')} className={e9SelectCls}>
                  <option value="是">是</option>
                  <option value="否">否</option>
                </select>
              </td>
              <td className={e9LabelCls}>超标原因</td>
              <td className={e9CellCls}>
                <input
                  value={form.overStandardReason}
                  onChange={(e) => set('overStandardReason', e.target.value)}
                  placeholder={form.withinStandard === '否' ? '请填写超标说明' : ''}
                  className={e9InputCls}
                />
              </td>
            </tr>
            <tr>
              <td colSpan={6} className="bg-white border border-[#d8d8d8] px-3 py-2 text-[12px] text-[#e60012] leading-relaxed">
                <div>注意：按财务需求单个出差、用车、外部培训、用餐流程只能被报销流程关联一次，请谨慎关联</div>
                <div>取消关联：清空关联流程选项，保存流程，其他报销流程才能关联</div>
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>上传纸质发票及其他附件</td>
              <td colSpan={5} className={`${e9CellCls} py-2`}>
                <div className="flex items-center gap-2 mb-1">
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
                <div className="text-[11.5px] text-[#e60012]">
                  含纸质发票、差旅汇总表、行程单、住宿&amp;餐饮水单、港澳台及国外发票等其他附件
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
              <td className={e9LabelCls}>项目经理</td>
              <td colSpan={5} className={e9CellCls}>
                <input value={form.projectManager} onChange={(e) => set('projectManager', e.target.value)} className={`${e9InputCls} max-w-[240px]`} />
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Sub-table 1: Expense Detail Rows */}
      <div className="mt-2.5 border-t border-[#d8d8d8] px-2 pb-2">
        <div className="flex justify-end items-center gap-1 py-1.5">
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
              if (last) set('rows', [...form.rows, { ...last, id: `exp-${Date.now()}` }]);
            }}
            className="w-5 h-5 rounded-[2px] bg-[#9aa3ad] text-white inline-flex items-center justify-center cursor-pointer"
          >
            <Copy className="w-3 h-3" />
          </button>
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
                <th className={`${e9ThCls} w-32`}>价税合计（含税金额）</th>
                <th className={`${e9ThCls} w-28`}>金额(不含税)</th>
                <th className={`${e9ThCls} w-24`}>税额</th>
              </tr>
            </thead>
            <tbody>
              {form.rows.map((r, i) => {
                const net = calcNetAmount(Number(r.taxIncludedYuan) || 0, Number(r.taxRate) || 0);
                const tax = Number(((Number(r.taxIncludedYuan) || 0) - net).toFixed(2));
                return (
                  <tr key={r.id}>
                    <td className={e9TdCls}><input type="checkbox" aria-label={`选择第${i + 1}行`} /></td>
                    <td className={e9TdCls}>{i + 1}</td>
                    <td className={e9TdCls}>
                      <SearchField value={r.costCenter} onChange={(v) => updateRow(r.id, { costCenter: v })} required />
                    </td>
                    <td className={e9TdCls}>
                      <select value={r.invoiceType} onChange={(e) => updateRow(r.id, { invoiceType: e.target.value })} className={e9SelectCls}>
                        <option>增值税电子普通发票</option>
                        <option>增值税专用发票</option>
                        <option>纸质普通发票</option>
                        <option>铁路电子客票</option>
                      </select>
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
                    <td className={e9TdCls}>
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={r.taxIncludedYuan}
                          onChange={(e) => updateRow(r.id, { taxIncludedYuan: Math.max(0, Number(e.target.value) || 0) })}
                          className={`${e9InputCls} text-right`}
                        />
                        <span className="text-[#e60012] font-bold">*</span>
                      </div>
                    </td>
                    <td className={`${e9TdCls} text-right font-mono`}>{formatMoney(net)}</td>
                    <td className={`${e9TdCls} text-right font-mono`}>{formatMoney(tax)}</td>
                  </tr>
                );
              })}
              <tr className="bg-[#fafafa]">
                <td colSpan={7} className={`${e9TdCls} text-right font-medium`}>价税合计（含税金额）(合计)</td>
                <td data-testid="expense-total-included" className={`${e9TdCls} text-right font-mono font-semibold`}>{formatMoney(totalIncluded)}</td>
                <td className={`${e9TdCls} text-right font-mono font-semibold`}>{formatMoney(totalNet)}</td>
                <td className={`${e9TdCls} text-right font-mono font-semibold`}>{formatMoney(totalIncluded - totalNet)}</td>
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
          <table className="w-full border-collapse min-w-[960px]">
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
                <th className={e9ThCls}>报销状态</th>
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
                  <td className={e9TdCls}>{inv.status}</td>
                </tr>
              ))}
              <tr>
                <td colSpan={6} className={`${e9TdCls} font-medium`}>合计</td>
                <td className={`${e9TdCls} text-[#e60012] font-mono`}>{formatMoney(invTotal)}</td>
                <td className={`${e9TdCls} text-[#e60012] font-mono`}>{formatMoney(invNet)}</td>
                <td className={`${e9TdCls} text-[#e60012] font-mono`}>{formatMoney(invTax)}</td>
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

      {/* Template Links & Payee Bank Info */}
      <div className="border-t border-[#d8d8d8] overflow-x-auto">
        <table className="w-full border-collapse table-fixed min-w-[760px]">
          <colgroup>
            <col className="w-[15%]" />
            <col className="w-[18%]" />
            <col className="w-[14%]" />
            <col className="w-[19%]" />
            <col className="w-[14%]" />
            <col className="w-[20%]" />
          </colgroup>
          <tbody>
            <tr>
              <td className={e9LabelCls}>原始凭证粘贴单下载</td>
              <td className={`${e9CellCls} text-center`}>
                <button type="button" onClick={() => onNotice('演示页面不含企业模板附件')} className="text-[#1f78d1] hover:underline cursor-pointer">
                  原始凭证粘贴单下载
                </button>
              </td>
              <td className={e9LabelCls}>交通及差旅费报销汇总表</td>
              <td className={`${e9CellCls} text-center`}>
                <button type="button" onClick={() => onNotice('演示页面不含企业模板附件')} className="text-[#1f78d1] hover:underline cursor-pointer">
                  交通及差旅费报销汇总表
                </button>
              </td>
              <td className={e9LabelCls}>私车公用里程统计表</td>
              <td className={`${e9CellCls} text-center`}>
                <button type="button" onClick={() => onNotice('演示页面不含企业模板附件')} className="text-[#1f78d1] hover:underline cursor-pointer">
                  私车公用里程统计表
                </button>
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>收款人姓名</td>
              <td className={e9CellCls}>
                <SearchField value={form.payeeName} onChange={(v) => set('payeeName', v)} />
              </td>
              <td className={e9LabelCls}>金额</td>
              <td className={`${e9CellCls} font-mono text-right pr-3`}>{formatMoney(totalIncluded)}</td>
              <td className={e9LabelCls}>账号</td>
              <td className={e9CellCls}>
                <input value={form.payeeAccount} onChange={(e) => set('payeeAccount', e.target.value)} className={e9InputCls} />
              </td>
            </tr>
            <tr>
              <td className={e9LabelCls}>银行名称</td>
              <td className={e9CellCls}>
                <input value={form.bankName} onChange={(e) => set('bankName', e.target.value)} className={e9InputCls} />
              </td>
              <td className={e9LabelCls}>支行名称</td>
              <td colSpan={3} className={e9CellCls}>
                <div className="flex items-center gap-1">
                  <input value={form.branchName} onChange={(e) => set('branchName', e.target.value)} className={e9InputCls} />
                  <span className="text-[#e60012] font-bold">*</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
