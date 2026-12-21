import { ArrowRight, BookOpen, Compass, FileCheck2, Play, ShieldCheck, Sparkles, X } from 'lucide-react';
import { EnterpriseSkillInfo, NavModule } from '../../types/domain';
import { NativeDialog } from '../shared/NativeDialog';
import { btnPrimary, btnSecondary } from '../shared/ui';

export interface BuiltinSkillGuideEntry {
  skillName: string;
  oneLineRole: string;
  howAiUsesIt: string;
  whereTriggered: string[];
  configurableItems: Array<{ label: string; detail: string; actionLabel?: string; target?: NavModule | 'governance' }>;
  inputSummary: string[];
  outputSummary: string[];
  samplePrompts: string[];
  primaryTarget: { label: string; target: NavModule; prompt?: string };
}

export const BUILTIN_SKILL_GUIDES: Record<string, BuiltinSkillGuideEntry> = {
  'enterprise.cross_system_reconcile': {
    skillName: 'enterprise.cross_system_reconcile',
    oneLineRole: '帮 AI 一键扫描当前授权范围内的项目、任务、合同审查、风险预警和外部信号，找出卡点与前后不一致的地方。',
    howAiUsesIt:
      '当你在「AI 专项排查」提出与进度、采购、付款或跨系统异常有关的目标时，智能体会先自动调用这个工具把分散在各模块里的事实拉出来做交叉比对，并如实说明哪些外部 ERP/OA 连接器尚未配置真实凭据。',
    whereTriggered: ['AI 专项排查（主力自动调用）', '智能体任务调度执行'],
    configurableItems: [
      {
        label: '急停开关与角色白名单',
        detail: '决定是否允许 AI 调用此工具，以及哪些角色可以触发。',
        actionLabel: '去 AI 治理',
        target: 'governance',
      },
      {
        label: '上游业务台账数据',
        detail: '工具实时读取项目、任务、风险与来源信号台账，更新对应业务数据即会影响扫描结果。',
        actionLabel: '去项目与任务',
        target: 'projects',
      },
    ],
    inputSummary: ['排查关键词（可选，如「光伏」「逾期」「采购」）'],
    outputSummary: [
      '命中的项目清单与延期/阻塞任务',
      '高风险或待处理红线合规审查记录',
      '待落地外部来源信号与未缓解风险预警',
      '当前外部 ERP/OA 连接器的真实连通边界说明',
    ],
    samplePrompts: [
      '检查本月所有正在执行的采购项目，找出合同风险、付款异常与进度延期项，给出证据依据。',
      '跨系统排查逾期阻塞任务及外部未转待办的紧急信号，找出卡点并给出处理建议。',
    ],
    primaryTarget: {
      label: '带示例话术去「AI 专项排查」',
      target: 'goalagent',
      prompt: '检查本月所有正在执行的采购项目，找出合同风险、付款异常与进度延期项，给出证据依据。',
    },
  },
  'knowledge.search_and_resolve': {
    skillName: 'knowledge.search_and_resolve',
    oneLineRole: '帮 AI 识别口头简称（如客户/供应商简称），并只检索现行有效的公司制度、业绩与审查规则。',
    howAiUsesIt:
      '用户提问经常使用简称或口语，智能体会先调用这个工具把简称对应到正式的客户、供应商或项目档案卡，同时拉出历史踩坑提醒与现行制度片段；已废止的旧文档会自动被屏蔽。',
    whereTriggered: ['AI 专项排查（识别客商与查找制度依据）', '智能体任务调度执行'],
    configurableItems: [
      {
        label: '企业知识文档、客商档案与别名表',
        detail: '新增或更新制度文档、客户/供应商别名和踩坑提醒后，AI 会立即检索到最新内容。',
        actionLabel: '去知识与规则库',
        target: 'knowledge',
      },
      {
        label: '急停开关与角色白名单',
        detail: '控制全局停用或按角色限制调用权限。',
        actionLabel: '去 AI 治理',
        target: 'governance',
      },
    ],
    inputSummary: ['检索关键词或客户/供应商/项目简称（必填）'],
    outputSummary: [
      '匹配到的业务档案卡（含正式名称与历史踩坑提醒）',
      '命中的现行有效制度、业绩或规则片段（自动排除废止版本）',
    ],
    samplePrompts: [
      '核查近期高风险合同审查记录与供应商历史踩坑档案，对照付款红线制度提出修订建议。',
    ],
    primaryTarget: {
      label: '去「知识与规则库」维护底料',
      target: 'knowledge',
    },
  },
  'doc.compliance_review': {
    skillName: 'doc.compliance_review',
    oneLineRole: '帮 AI 对照公司现行审查规则和制度，对合同或标书正文逐条挑出红线风险并给出改写建议。',
    howAiUsesIt:
      '平时你可以直接在「合规审查与起草」页面上传文件使用同一套能力；当你在「AI 专项排查」或智能体任务中给出合同/标书正文时，AI 也会自动调用这个工具完成审查并生成审查报告。',
    whereTriggered: ['合规审查与起草（人工上传触发）', 'AI 专项排查（提供正文时自动调用）'],
    configurableItems: [
      {
        label: '自然语言审查规则与现行制度',
        detail: '想让 AI 多查某条红线或放宽某类条款，直接去规则库增改即可，无需修改本工具。',
        actionLabel: '去知识与规则库',
        target: 'knowledge',
      },
      {
        label: '急停开关与角色白名单',
        detail: '控制哪些角色允许让 AI 调用合规审查。',
        actionLabel: '去 AI 治理',
        target: 'governance',
      },
    ],
    inputSummary: [
      '待审查合同或标书正文（必填，至少 20 字）',
      '审查标题与业务场景（可选，如采购合同 / EPC 工程合同）',
    ],
    outputSummary: [
      '综合风险评级与审查摘要',
      '逐条命中规则的问题列表、风险分析及标准改写建议',
      '自动持久化入库的合规审查报告 ID',
    ],
    samplePrompts: [
      '按采购合同红线规则审查以下条款并给出修改建议：甲方应于签订后5日内支付40%预付款，质保金比例为2%，违约责任不设上限。',
    ],
    primaryTarget: {
      label: '去「合规审查与起草」直接使用',
      target: 'docstudio',
    },
  },
  'doc.zero_hallucination_draft': {
    skillName: 'doc.zero_hallucination_draft',
    oneLineRole: '帮 AI 按公司标准文书模板直填真实资质、业绩和客户档案，生成不编造数据的文书底稿。',
    howAiUsesIt:
      '本工具采用「仅直填真实台账」模式，不让大模型自由发挥虚构证书编号或合同金额。你可以在「合规审查与起草」手动发起起草，也可以由 AI 在专项任务中自动调用并保存底稿。',
    whereTriggered: ['合规审查与起草（零幻觉文书起草）', 'AI 专项排查（按需自动调用）'],
    configurableItems: [
      {
        label: '标准文书模板与公司家底业绩',
        detail: '新增或维护标准模板、公司资质和业绩档案后，生成的底稿会自动引用最新数据。',
        actionLabel: '去知识与规则库',
        target: 'knowledge',
      },
      {
        label: '急停开关与角色白名单',
        detail: '控制全局停用或按角色开放调用。',
        actionLabel: '去 AI 治理',
        target: 'governance',
      },
    ],
    inputSummary: [
      '拟起草项目标题（必填）',
      '补充要求说明（可选，例如重点突出近三年同类业绩）',
      '模板 ID 与目标客商档案 ID（可选，未传时默认选用首条现行有效模板）',
    ],
    outputSummary: [
      '基于真实档案直填生成的文书底稿标题与文档类型',
      '已填入的槽位数量与持久化底稿 ID',
    ],
    samplePrompts: [
      '使用现行标准模板起草一份「华能 100MW 光伏 EPC 投标项目」底稿，重点引用真实公司资质与业绩档案。',
    ],
    primaryTarget: {
      label: '去「合规审查与起草」直接使用',
      target: 'docstudio',
    },
  },
  'action.propose_rectification': {
    skillName: 'action.propose_rectification',
    oneLineRole: '帮 AI 把查出来的问题整理成「待人工批准」的整改待办或外部预警提案，绝不擅自落单或外发。',
    howAiUsesIt:
      '这是系统高风险写入的安全闸门：智能体排查完问题后，不能自己直接建任务或给外部发通知，只能调用这个工具生成一份待批提案，必须由你在「AI 专项排查」结果页点击批准并满足七要素门禁后才会真正执行。',
    whereTriggered: ['AI 专项排查（产出待批整改建议）', '智能体任务调度执行'],
    configurableItems: [
      {
        label: '急停开关、审批金额红线与角色白名单',
        detail: '本工具属高风险受控动作，始终强制人工审批；如需彻底禁用或调整角色边界，请到 AI 治理中配置。',
        actionLabel: '去 AI 治理',
        target: 'governance',
      },
    ],
    inputSummary: [
      '整改提案标题（必填）',
      '异常事实与建议说明（必填）',
      '动作类型（建立整改待办 / 发送外部提醒）',
    ],
    outputSummary: [
      '一条标记为「待人工批准」的受控动作提案',
      '附带证据引用，等待人工确认后方可执行',
    ],
    samplePrompts: [
      '排查高风险合同与逾期任务，并将需要立即跟进的事项整理为待人工批准的整改提案。',
    ],
    primaryTarget: {
      label: '带示例话术去「AI 专项排查」',
      target: 'goalagent',
      prompt: '排查高风险合同与逾期任务，并将需要立即跟进的事项整理为待人工批准的整改提案。',
    },
  },
};

interface BuiltinSkillGuideDialogProps {
  open: boolean;
  skill: EnterpriseSkillInfo | null;
  onClose: () => void;
  onOpenSandbox: (skill: EnterpriseSkillInfo) => void;
  onNavigateModule: (mod: NavModule, prompt?: string) => void;
  onOpenGovernance: () => void;
}

export function BuiltinSkillGuideDialog({
  open,
  skill,
  onClose,
  onOpenSandbox,
  onNavigateModule,
  onOpenGovernance,
}: BuiltinSkillGuideDialogProps) {
  if (!skill) return null;
  const guide = BUILTIN_SKILL_GUIDES[skill.name];

  const handleAction = (target?: NavModule | 'governance', prompt?: string) => {
    onClose();
    if (target === 'governance') {
      onOpenGovernance();
    } else if (target) {
      onNavigateModule(target, prompt);
    }
  };

  return (
    <NativeDialog
      open={open}
      onClose={onClose}
      closedBy="closerequest"
      ariaLabel={`工具说明 · ${skill.displayName}`}
      className="max-w-2xl"
    >
      <div className="bg-white rounded-xl border border-[#DCE5F2] overflow-hidden flex flex-col max-h-[88dvh]">
        <div className="px-5 py-4 border-b border-[#DCE5F2] flex items-start justify-between gap-3 bg-[#F4F7FB]">
          <div className="min-w-0 space-y-1">
            <h3 className="text-base font-semibold text-[#0D306F]">{skill.displayName}</h3>
            <div className="text-[12px] text-[#697D9B] font-mono tabular-nums">
              {skill.name} · {skill.category} · 系统内置工具（不可直接改代码）
              {skill.requiresHumanApproval ? ' · 需人工审批' : ''}
              {skill.enabled === false ? ' · 当前已停用' : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭说明弹窗"
            className="p-1.5 text-[#697D9B] hover:text-[#0F2544] rounded-md hover:bg-white cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-[13px] text-[#0F2544]">
          <div className="px-3.5 py-3 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] text-[#334B6E] leading-relaxed">
            <strong className="text-[#0D306F]">设计定位说明：</strong>
            这 5 个技能并不是设计给用户“点开手动操作”的表单，而是封装给「AI 智能体」自动调用的底层工具箱。平时无需打开本页面，直接到对应业务入口提问或操作即可。
          </div>

          {guide ? (
            <>
              <div className="space-y-1.5">
                <div className="font-semibold text-[#0D306F] flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-[#21569E]" />
                  <span>它是干什么的</span>
                </div>
                <p className="text-[#334B6E] leading-relaxed">{guide.oneLineRole}</p>
                <p className="text-[#465B78] leading-relaxed">{guide.howAiUsesIt}</p>
              </div>

              <div className="space-y-1.5 pt-3 border-t border-[#E8EFF8]">
                <div className="font-semibold text-[#0D306F] flex items-center gap-1.5">
                  <Compass className="w-4 h-4 text-[#21569E]" />
                  <span>日常在哪里自动触发</span>
                </div>
                <div className="text-[#465B78]">{guide.whereTriggered.join(' · ')}</div>
              </div>

              <div className="space-y-2 pt-3 border-t border-[#E8EFF8]">
                <div className="font-semibold text-[#0D306F] flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#21569E]" />
                  <span>虽然不能改代码，但你可以改这些</span>
                </div>
                <div className="divide-y divide-[#E8EFF8] border border-[#DCE5F2] rounded-lg">
                  {guide.configurableItems.map((item) => (
                    <div key={item.label} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-[#0F2544]">{item.label}</div>
                        <div className="text-[12px] text-[#465B78] mt-0.5">{item.detail}</div>
                      </div>
                      {item.actionLabel && item.target && (
                        <button
                          type="button"
                          onClick={() => handleAction(item.target)}
                          className={btnSecondary}
                        >
                          {item.target === 'knowledge' && <BookOpen className="w-3.5 h-3.5 text-[#21569E]" />}
                          {item.target === 'docstudio' && <FileCheck2 className="w-3.5 h-3.5 text-[#21569E]" />}
                          <span>{item.actionLabel}</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-[#E8EFF8]">
                <div className="space-y-1.5">
                  <div className="font-semibold text-[#0D306F]">AI 调用时会传入什么</div>
                  <ul className="space-y-1 text-[#465B78] list-disc pl-4">
                    {guide.inputSummary.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
                <div className="space-y-1.5">
                  <div className="font-semibold text-[#0D306F]">工具会返回什么</div>
                  <ul className="space-y-1 text-[#465B78] list-disc pl-4">
                    {guide.outputSummary.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
              </div>

              {guide.samplePrompts.length > 0 && (
                <div className="space-y-2 pt-3 border-t border-[#E8EFF8]">
                  <div className="font-semibold text-[#0D306F]">点击示例话术，直接带去「AI 专项排查」体验</div>
                  <div className="space-y-2">
                    {guide.samplePrompts.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => handleAction('goalagent', prompt)}
                        className="w-full text-left px-3.5 py-2.5 rounded-lg border border-[#DCE5F2] hover:border-[#21569E] hover:bg-[#F4F7FB] transition-colors flex items-center justify-between gap-3 cursor-pointer"
                      >
                        <span className="text-[#334B6E] leading-snug">“{prompt}”</span>
                        <span className="text-[12px] font-medium text-[#21569E] inline-flex items-center gap-1 whitespace-nowrap shrink-0">
                          去使用 <ArrowRight className="w-3.5 h-3.5" />
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <p className="text-[#465B78] leading-relaxed">{skill.description}</p>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[#DCE5F2] bg-[#F4F7FB] flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenSandbox(skill);
            }}
            className={btnSecondary}
          >
            <Play className="w-3.5 h-3.5 text-[#21569E]" />
            <span>管理员沙箱试跑</span>
          </button>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className={btnSecondary}>
              关闭
            </button>
            {guide && (
              <button
                type="button"
                onClick={() => handleAction(guide.primaryTarget.target, guide.primaryTarget.prompt)}
                className={btnPrimary}
              >
                <span>{guide.primaryTarget.label}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </NativeDialog>
  );
}
