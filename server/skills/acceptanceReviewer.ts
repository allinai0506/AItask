import { Type } from '@google/genai';
import { DeliverableReviewReport, Evidence, WorkItem } from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { EnterpriseLLMClient } from '../llm/llmClient';
import { SecurityService } from '../security/auditAndRbac';

interface RawComplianceLLMResponse {
  verdict: '建议通过' | '需补充修改' | '不符合标准';
  complianceScore: number;
  summary: string;
  criteriaChecklist: Array<{
    criterion: string;
    status: '已满足' | '部分满足' | '未满足';
    evidence: string;
    gap?: string;
  }>;
  missingItems: string[];
  riskNotes: string[];
}

const COMPLIANCE_REVIEW_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    verdict: {
      type: Type.STRING,
      description: '总体合规建议：必须是 建议通过、需补充修改 或 不符合标准 之一',
    },
    complianceScore: {
      type: Type.INTEGER,
      description: '对照交付条款的达成率评分（0-100 整数，必须与逐条清单严格一致）',
    },
    summary: {
      type: Type.STRING,
      description: '简明扼要的合规审查总结（中文，不超过 200 字）',
    },
    criteriaChecklist: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          criterion: { type: Type.STRING, description: '从验收标准中拆解出的具体条款' },
          status: { type: Type.STRING, description: '必须是 已满足、部分满足 或 未满足' },
          evidence: { type: Type.STRING, description: '来自交付物或证据链的原文依据，无依据时写明未提供' },
          gap: { type: Type.STRING, description: '若为部分满足或未满足，指明缺失内容' },
        },
        required: ['criterion', 'status', 'evidence'],
      },
    },
    missingItems: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '尚未满足或缺少佐证的清单项',
    },
    riskNotes: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '人工终审需要重点复核的风险提示',
    },
  },
  required: ['verdict', 'complianceScore', 'summary', 'criteriaChecklist', 'missingItems', 'riskNotes'],
};

const VALID_VERDICTS = new Set(['建议通过', '需补充修改', '不符合标准']);
const VALID_ITEM_STATUSES = new Set(['已满足', '部分满足', '未满足']);

export class DeliverableAcceptanceReviewer {
  constructor(
    private db: HAFlowDatabase,
    private llm: EnterpriseLLMClient,
    private security: SecurityService
  ) {}

  public async reviewWorkItemDeliverables(params: {
    workItem: WorkItem;
    actorId: string;
    actorName: string;
    deliverableTitle?: string;
    deliverableContent?: string;
    deliverableFileName?: string;
  }): Promise<{ report: DeliverableReviewReport; evidence: Evidence }> {
    const wi = params.workItem;
    if (!wi.acceptanceCriteria || wi.acceptanceCriteria.trim().length < 4) {
      throw new Error('该工作事项缺少明确的交付验收标准，无法执行 AI 合规辅审');
    }

    const relatedEvidence = this.db
      .getEvidence()
      .filter((ev) => ev.relatedWorkItemId === wi.id || wi.evidenceIds.includes(ev.id))
      .filter((ev) => ev.type !== 'AI验收辅审报告');

    const extraText = (params.deliverableContent || '').trim();
    if (relatedEvidence.length === 0 && !extraText) {
      throw new Error('当前任务尚未提交任何交付物或执行证据，请先上传交付物文件或填写交付内容后再发起 AI 验收辅审');
    }

    const evidenceContext = relatedEvidence
      .map((ev, idx) => {
        const body = ev.extractedText ? `${ev.summary}\n正文节选：${ev.extractedText.slice(0, 4000)}` : ev.summary;
        return `[证据 ${idx + 1}] (${ev.type}${ev.fileName ? ` / 文件: ${ev.fileName}` : ''}) ${ev.title}\n${body}`;
      })
      .join('\n\n');

    const subtaskContext = wi.subtasks
      .map((s, idx) => `${idx + 1}. [${s.done ? '已完成' : '未完成'}] ${s.title}`)
      .join('\n');

    const userPrompt = [
      `任务编号：${wi.id}`,
      `任务标题：${wi.title}`,
      `任务目标：${wi.objective}`,
      `交付验收标准（逐条核验基准）：\n${wi.acceptanceCriteria}`,
      subtaskContext ? `子任务完成情况：\n${subtaskContext}` : '子任务：无',
      evidenceContext ? `已提交交付物与执行证据：\n${evidenceContext}` : '',
      extraText
        ? `本次待审交付物补充内容（${params.deliverableFileName || params.deliverableTitle || '手工录入'}）：\n${extraText.slice(0, 12000)}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const llmResult = await this.llm.generateJson<RawComplianceLLMResponse>({
      systemInstruction:
        '你是企业级任务治理与质量审计专家。请严格对照任务「交付验收标准」，逐条核验已提交交付物和执行证据是否真实达标。' +
        '严禁凭空臆测或脑补未提供的证据；若交付物未覆盖某条款，必须判为「未满足」并列出具体缺口。' +
        '只要存在任一核心条款「未满足」，总体结论绝不能判为「建议通过」。输出严格合法的中文 JSON。',
      userPrompt,
      responseSchema: COMPLIANCE_REVIEW_SCHEMA,
      jsonMode: true,
    });

    const raw = llmResult.data;
    const checklist = Array.isArray(raw.criteriaChecklist)
      ? raw.criteriaChecklist.map((item) => ({
          criterion: String(item.criterion || '').trim() || '验收条款',
          status: (VALID_ITEM_STATUSES.has(item.status) ? item.status : '未满足') as '已满足' | '部分满足' | '未满足',
          evidence: String(item.evidence || '未提供明确佐证').trim(),
          gap: item.gap ? String(item.gap).trim() : undefined,
        }))
      : [];

    const hasUnmet = checklist.some((c) => c.status === '未满足');
    let verdict = (VALID_VERDICTS.has(raw.verdict) ? raw.verdict : '需补充修改') as DeliverableReviewReport['verdict'];
    if (hasUnmet && verdict === '建议通过') {
      verdict = '需补充修改';
    }

    const complianceScore = Math.max(0, Math.min(100, Math.round(Number(raw.complianceScore) || 0)));
    const ts = nowTimestamp();
    const evId = `EV-REV-${Date.now().toString().slice(-6)}`;

    const report: DeliverableReviewReport = {
      id: `REV-${Date.now().toString().slice(-6)}`,
      workItemId: wi.id,
      verdict,
      complianceScore,
      summary: String(raw.summary || '已完成 AI 交付物合规性辅审').trim(),
      criteriaChecklist: checklist,
      missingItems: Array.isArray(raw.missingItems) ? raw.missingItems.map((x) => String(x)) : [],
      riskNotes: Array.isArray(raw.riskNotes) ? raw.riskNotes.map((x) => String(x)) : [],
      modelUsed: `${llmResult.provider}:${llmResult.model}`,
      reviewedAt: ts,
      deliverableTitle: params.deliverableTitle || params.deliverableFileName || `任务 ${wi.id} 交付物集合`,
      deliverableFileName: params.deliverableFileName,
      evidenceId: evId,
    };

    const evidence: Evidence = {
      id: evId,
      type: 'AI验收辅审报告',
      title: `AI 验收合规辅审：${verdict}（${complianceScore}分）`,
      summary: `${report.summary}（模型：${report.modelUsed}，共核验 ${checklist.length} 项条款，缺失 ${report.missingItems.length} 项）`,
      sourceSystem: 'HAFlow Agent',
      sourceExternalId: report.id,
      createdAt: ts,
      createdBy: params.actorName,
      relatedWorkItemId: wi.id,
      relatedProjectId: wi.projectId ?? undefined,
      fileName: params.deliverableFileName,
      reviewReport: report,
    };

    this.db.upsertEvidence(evidence);
    this.db.upsertWorkItem({
      ...wi,
      evidenceIds: wi.evidenceIds.includes(evId) ? wi.evidenceIds : [...wi.evidenceIds, evId],
      lastUpdatedAt: ts,
    });

    this.security.recordAudit({
      actorType: 'agent',
      actorId: params.actorId,
      actorName: params.actorName,
      category: '审批验收',
      entityType: 'WorkItem',
      entityId: wi.id,
      action: 'AI交付物合规辅审',
      result: '成功',
      detail: `AI 对照交付标准核验 ${checklist.length} 项条款，结论「${verdict}」（${complianceScore}分，模型 ${report.modelUsed}），已归档至 ${evId}。`,
    });

    return { report, evidence };
  }
}
