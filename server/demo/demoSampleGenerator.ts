import type { HAFlowDatabase } from '../db/database';
import { shiftDate } from '../db/seedBootstrap';
import type { EnterpriseLLMClient } from '../llm/llmClient';

export type DemoSampleType =
  | 'meeting_minutes'
  | 'manual_signal'
  | 'contract_review'
  | 'doc_draft'
  | 'goal_mission';

export const VALID_DEMO_SAMPLE_TYPES: readonly DemoSampleType[] = [
  'meeting_minutes',
  'manual_signal',
  'contract_review',
  'doc_draft',
  'goal_mission',
] as const;

export function isValidDemoSampleType(value: unknown): value is DemoSampleType {
  return typeof value === 'string' && (VALID_DEMO_SAMPLE_TYPES as readonly string[]).includes(value);
}

export interface GenerateDemoSampleRequest {
  industry: string;
  sampleType: DemoSampleType;
  scenarioHint?: string;
}

export interface GeneratedDemoSampleResult {
  industry: string;
  sampleType: DemoSampleType;
  title: string;
  content: string;
  summary: string;
  suggestedFileName: string;
  scenario?: string;
  focusArea?: string;
  model: string;
  provider: 'gemini' | 'openai_compatible';
  latencyMs: number;
}

interface RawLlmSamplePayload {
  title?: string;
  content?: string;
  summary?: string;
  scenario?: string;
  focusArea?: string;
}

const VALID_CONTRACT_SCENARIOS = new Set([
  '采购合同',
  '销售合同',
  'EPC工程合同',
  '招标文件核查',
  '标书合规检查',
  '通用文书',
]);

const VALID_FOCUS_AREAS = new Set([
  '采购与合同体检',
  '跨系统异常排查',
  '招投标合规筹备',
  '综合经营专项',
]);

function sanitizeFilenameBase(input: string): string {
  const cleaned = input
    .replace(/[\\/:*?"<>|\r\n]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  return cleaned || '行业演示样例';
}

export async function generateIndustryDemoSample(
  db: HAFlowDatabase,
  llm: EnterpriseLLMClient,
  req: GenerateDemoSampleRequest
): Promise<GeneratedDemoSampleResult> {
  const industry = req.industry.trim().slice(0, 60);
  const scenarioHint = (req.scenarioHint || '').trim().slice(0, 200);
  const today = shiftDate(0);
  const plus3 = shiftDate(3);
  const plus7 = shiftDate(7);

  const teamMembers = db
    .getUsers()
    .slice(0, 8)
    .map((u) => `${u.name}（${u.title || '成员'}）`)
    .join('、');
  const existingProjects = db
    .getProjects()
    .slice(0, 4)
    .map((p) => `${p.name}（${p.code}）`)
    .join('、');

  const systemInstruction = [
    '你是企业数字化演示剧本架构师，专门为 HAFlow 企业 AI 任务协同中枢生成高逼真、贴合真实业务术语的中文行业演示素材。',
    '所有内容必须专业、克制、像真实企业内部一线业务文档，避免空话套话。',
    '严禁输出 Markdown 代码块，严格返回单个合法 JSON 对象。',
  ].join('\n');

  let typeInstruction = '';
  if (req.sampleType === 'meeting_minutes') {
    typeInstruction = [
      `请生成一份【${industry}】行业的真实内部跨部门例会纪要（用于现场演示“上传会议纪要 -> AI 解析拆解 -> 七要素门禁转任务”）。`,
      '要求：',
      `1. 纪要日期使用 ${today}，参会人优先使用本系统已有成员：${teamMembers || '沈明哲、陈墨、林致远、吴静、许晴'}。`,
      `2. 纪要正文中包含 2 条七要素齐全的行动项（明确写清责任人姓名、开始日期 ${today}、截止日期 ${plus3} 或 ${plus7}、优先级 P0/P1、具体目标与量化验收标准），以及 1 条故意缺少责任人和截止日期的待议事项（用于现场演示七要素门禁拦截）。`,
      '3. 返回 JSON 字段：{"title": "会议纪要标题", "summary": "40字以内摘要", "content": "完整会议纪要正文（含时间、参会人、议题背景、编号行动项，350-650字）"}。',
    ].join('\n');
  } else if (req.sampleType === 'manual_signal') {
    typeInstruction = [
      `请生成一条【${industry}】行业一线急需处理的业务待办信号（来自客户、财务或现场运营，用于演示手工录入待办信号并转正任务）。`,
      `可引用已有成员：${teamMembers || '陈墨、吴静、许晴'}；参考日期：${today} 至 ${plus7}。`,
      '返回 JSON 字段：{"title": "信号标题", "summary": "30字以内摘要", "content": "详细业务背景、影响范围、诉求与建议时限（150-300字）"}。',
    ].join('\n');
  } else if (req.sampleType === 'contract_review') {
    typeInstruction = [
      `请生成一份【${industry}】行业的真实合同关键条款节选（用于演示“合同合规审查”检出付款、违约金、验收或知识产权风险）。`,
      '要求：包含 4-6 条正式合同条款，其中刻意埋入 2-3 处常见商业风控隐患（如高额预付款无担保、违约金上限缺失、模糊验收口径或无限连带责任），正文 350-650 字。',
      '返回 JSON 字段：{"title": "合同名称", "scenario": "从[采购合同,销售合同,EPC工程合同,招标文件核查,标书合规检查,通用文书]中选一个", "summary": "40字以内风险看点摘要", "content": "合同条款正文"}。',
    ].join('\n');
  } else if (req.sampleType === 'doc_draft') {
    typeInstruction = [
      `请为【${industry}】行业生成一份用于“零幻觉文书起草”的业务需求说明与项目背景（如投标响应函、交付实施方案或项目阶段汇报需求）。`,
      '返回 JSON 字段：{"title": "项目/文书标题", "summary": "30字以内摘要", "content": "具体起草目标、受众对象、核心交付要点与合规约束（180-320字）"}。',
    ].join('\n');
  } else {
    typeInstruction = [
      `请为【${industry}】行业生成一条高层向“目标驱动自主智能体”下达的经营体检或异常排查目标指令。`,
      '返回 JSON 字段：{"title": "快捷标签名（12字以内）", "focusArea": "从[采购与合同体检,跨系统异常排查,招投标合规筹备,综合经营专项]中选一个", "summary": "30字以内说明", "content": "清晰具体的排查目标指令（40-100字）"}。',
    ].join('\n');
  }

  const userPrompt = [
    `目标客户行业：${industry}`,
    existingProjects ? `系统当前已有项目上下文（可供参考衔接）：${existingProjects}` : '',
    scenarioHint ? `演示者补充侧重：${scenarioHint}` : '',
    '',
    typeInstruction,
  ]
    .filter(Boolean)
    .join('\n');

  const result = await llm.generateJson<RawLlmSamplePayload>({
    systemInstruction,
    userPrompt,
    jsonMode: true,
  });

  const title = String(result.data?.title || `${industry}业务演示样例`).trim().slice(0, 120);
  const content = String(result.data?.content || '').trim();
  const summary = String(result.data?.summary || `${industry}行业定制演示素材`).trim().slice(0, 200);

  if (!content || content.length < 20) {
    throw new Error('大模型返回的演示素材内容为空或过短，请重试');
  }

  const rawScenario = String(result.data?.scenario || '').trim();
  const rawFocusArea = String(result.data?.focusArea || '').trim();

  return {
    industry,
    sampleType: req.sampleType,
    title,
    content,
    summary,
    suggestedFileName: `${sanitizeFilenameBase(title)}.md`,
    scenario: VALID_CONTRACT_SCENARIOS.has(rawScenario) ? rawScenario : undefined,
    focusArea: VALID_FOCUS_AREAS.has(rawFocusArea) ? rawFocusArea : undefined,
    model: result.model,
    provider: result.provider,
    latencyMs: result.latencyMs,
  };
}
