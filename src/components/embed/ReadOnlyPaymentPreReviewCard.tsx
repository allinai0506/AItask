import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  ExternalLink,
  FileCheck2,
  FileWarning,
  HelpCircle,
  Lock,
  User,
} from 'lucide-react';
import type { PaymentPreReviewResult, PaymentPreReviewVerdict } from '../../types/domain';

interface Props {
  data: PaymentPreReviewResult;
  externalId?: string;
}

const VERDICT_STYLE: Record<
  PaymentPreReviewVerdict,
  { tone: string; badge: string; icon: typeof CheckCircle2 }
> = {
  rule_passed: {
    tone: 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]',
    badge: 'bg-[#0D9478] text-white',
    icon: CheckCircle2,
  },
  missing_material: {
    tone: 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]',
    badge: 'bg-[#D97706] text-white',
    icon: FileWarning,
  },
  unverified: {
    tone: 'bg-[#F1F5F9] border-[#CBD5E1] text-[#334155]',
    badge: 'bg-[#475569] text-white',
    icon: HelpCircle,
  },
};

const EVIDENCE_BADGE: Record<string, { label: string; cls: string }> = {
  ok: { label: '可读原件', cls: 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]' },
  failed: { label: '读取失败', cls: 'bg-[#FFF1F2] text-[#9F1239] border-[#FECDD3]' },
  unauthorized: { label: '无权读取', cls: 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]' },
  unknown: { label: '未核验', cls: 'bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]' },
};

export function ReadOnlyPaymentPreReviewCard({ data, externalId }: Props) {
  const style = VERDICT_STYLE[data.verdict];
  const VerdictIcon = style.icon;

  return (
    <div className="space-y-2" data-testid="payment-readonly-card">
      {/* Block 1: 判断 */}
      <section
        data-testid="payment-block-judgment"
        aria-label="预审判断"
        className={`rounded-lg border p-2.5 space-y-1.5 ${style.tone}`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-bold tracking-wide opacity-80">1 · 判断</span>
            <span
              data-testid="payment-verdict-label"
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11.5px] font-bold ${style.badge}`}
            >
              <VerdictIcon className="w-3.5 h-3.5 shrink-0" />
              <span>{data.verdictLabel}</span>
            </span>
          </div>
          <span className="inline-flex items-center gap-1 text-[10px] font-medium opacity-80 shrink-0">
            <Lock className="w-3 h-3" />
            <span>只读预审 · 非审批结论</span>
          </span>
        </div>

        <p data-testid="payment-verdict-reason" className="text-[12px] leading-snug font-medium">
          {data.reason}
        </p>

        <dl className="grid grid-cols-2 gap-2 pt-1.5 border-t border-current/15 text-[11px]">
          <div>
            <dt className="opacity-75">核验金额</dt>
            <dd data-testid="payment-amount-display" className="font-semibold mt-0.5">
              {data.amount.display}
            </dd>
          </div>
          <div>
            <dt className="opacity-75">原单 OA 状态</dt>
            <dd data-testid="payment-oa-status" className="font-semibold mt-0.5">
              {data.oaStatus}
            </dd>
          </div>
        </dl>
      </section>

      {/* Block 2: 依据 */}
      <section
        data-testid="payment-block-basis"
        aria-label="规则与证据依据"
        className="rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] p-2.5 space-y-2"
      >
        <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#0D306F]">
          <FileCheck2 className="w-3.5 h-3.5 text-[#21569E] shrink-0" />
          <span>2 · 依据</span>
        </div>

        {/* Matched rule & real version */}
        <div className="rounded-md bg-white border border-[#DCE5F2] px-2.5 py-2 space-y-0.5 text-[11.5px]">
          {data.basis.ruleName ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span data-testid="payment-rule-name" className="font-semibold text-[#0F2544]">
                  {data.basis.ruleName}
                </span>
                {data.basis.ruleVersion && (
                  <span
                    data-testid="payment-rule-version"
                    className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[#EEF4FB] border border-[#C7D9F1] text-[#174A8D]"
                  >
                    {data.basis.ruleVersion}
                  </span>
                )}
              </div>
              <div className="text-[10.5px] text-[#697D9B] flex flex-wrap gap-x-2 gap-y-0.5">
                {data.basis.ruleSource && <span>来源：{data.basis.ruleSource}</span>}
                {data.basis.policyRef && <span>依据：{data.basis.policyRef}</span>}
              </div>
            </>
          ) : (
            <div data-testid="payment-rule-empty" className="text-[#475569] flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[#64748B]" />
              <span>
                {data.processIdTrusted
                  ? '未命中已启用的付款核验规则，需人工核验。'
                  : '缺少可信流程 ID，未套用同名流程规则。'}
              </span>
            </div>
          )}
        </div>

        {/* Unverified explanation */}
        {data.basis.unverifiedReason && (
          <div
            data-testid="payment-unverified-reason"
            className="rounded-md bg-[#F1F5F9] border border-[#CBD5E1] px-2.5 py-1.5 text-[11px] text-[#334155]"
          >
            {data.basis.unverifiedReason}
          </div>
        )}

        {/* Original evidence items */}
        <div className="space-y-1">
          <div className="text-[10.5px] font-semibold text-[#465B78]">原始材料与授权入口</div>
          {data.basis.evidenceItems.length > 0 ? (
            <ul className="space-y-1.5">
              {data.basis.evidenceItems.map((ev) => {
                const badge = EVIDENCE_BADGE[ev.readStatus] || EVIDENCE_BADGE.unknown;
                return (
                  <li
                    key={ev.id}
                    data-testid="payment-evidence-item"
                    className="rounded-md bg-white border border-[#DCE5F2] px-2.5 py-1.5 flex flex-col gap-1 text-[11.5px]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-medium text-[#0F2544] break-all">{ev.name}</span>
                        {ev.category && (
                          <span className="ml-1 text-[10px] text-[#697D9B] whitespace-nowrap">（{ev.category}）</span>
                        )}
                      </div>
                      <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border shrink-0 whitespace-nowrap ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </div>
                    {ev.safeUrl ? (
                      <a
                        href={ev.safeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="payment-evidence-link"
                        className="inline-flex items-center gap-1 text-[#21569E] text-[11px] font-medium hover:underline w-fit"
                      >
                        <ExternalLink className="w-3 h-3 shrink-0" />
                        <span>打开原始材料</span>
                      </a>
                    ) : (
                      <div data-testid="payment-evidence-unavailable" className="text-[10.5px] text-[#64748B]">
                        {ev.unavailableReason || '暂无可用授权原件链接'}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="rounded-md bg-white border border-[#DCE5F2] px-2.5 py-1.5 text-[11px] text-[#64748B]">
              {data.basis.evidenceStatus === 'missing'
                ? '业务数据已确认缺少必需原件（无可用附件链接）。'
                : '上游未返回可打开的原始材料清单。'}
            </div>
          )}
        </div>
      </section>

      {/* Block 3: 下一步 */}
      <section
        data-testid="payment-block-next"
        aria-label="下一步操作"
        className="rounded-lg border border-[#DCE5F2] bg-white p-2.5 space-y-2"
      >
        <div className="text-[11px] font-bold text-[#0D306F]">3 · 下一步</div>

        <p data-testid="payment-next-action" className="text-[12px] text-[#0F2544] leading-snug">
          {data.nextStep.actionText}
        </p>

        {data.nextStep.missingItems.length > 0 && (
          <div className="text-[11px] text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-md px-2 py-1 font-medium">
            待补材料：{data.nextStep.missingItems.join('、')}
          </div>
        )}

        <div className="flex items-start gap-1.5 text-[11px] text-[#465B78]">
          <User className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[#697D9B]" />
          <div data-testid="payment-owner-info">
            {data.nextStep.confirmedOwnerName ? (
              <span>
                责任人：<strong className="text-[#0F2544]">{data.nextStep.confirmedOwnerName}</strong>
              </span>
            ) : (
              <span className="text-[#64748B]">
                {data.nextStep.ownerNote || '未确认具体责任人，请返回原单核实。'}
              </span>
            )}
          </div>
        </div>

        <div className="pt-1.5 border-t border-[#EDF2F8]">
          {data.nextStep.returnUrl ? (
            <a
              href={data.nextStep.returnUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="payment-return-link"
              className="inline-flex items-center justify-center gap-1.5 w-full px-3 py-1.5 rounded-lg bg-[#0D306F] text-white text-[12px] font-semibold hover:bg-[#174A8D] transition-colors"
            >
              <span>返回原单{externalId ? `（#${externalId}）` : ''}</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </a>
          ) : (
            <div data-testid="payment-return-unavailable" className="text-[11px] text-[#64748B] bg-[#F4F7FB] border border-[#DCE5F2] rounded-md px-2.5 py-1.5">
              {data.nextStep.returnUrlNote || '未提供原单链接，请在泛微 OA 待办中按单号打开。'}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
