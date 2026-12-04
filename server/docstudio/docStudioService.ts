import crypto from 'node:crypto';
import {
  DocComplianceFinding,
  DocComplianceReview,
  DocDraftGenerationMode,
  DocDraftStatus,
  DocFindingDisposition,
  DocGeneratedDraft,
  DocMatchedProfileAlert,
  DocRiskLevel,
  DocStudioOverview,
  KnowledgeRuleScenario,
  KnowledgeRuleSeverity,
  KnowledgeTemplateSlotPreview,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { KnowledgeHubService, VALID_RULE_SEVERITIES } from '../knowledge/knowledgeService';
import { EnterpriseLLMClient } from '../llm/llmClient';

const safeJsonParse = <T>(raw: unknown, fallback: T): T => {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
};
const makeId = (prefix: string) => `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

export const VALID_RISK_LEVELS: DocRiskLevel[] = ['高风险', '中风险', '低风险', '合规通过'];
export const VALID_DISPOSITIONS: DocFindingDisposition[] = ['待处理', '已采纳改写', '已忽略说明'];
export const VALID_DRAFT_STATUSES: DocDraftStatus[] = ['草稿编辑中', '已送审', '已定稿'];

type DeptScope = { isEnterpriseScope: boolean; userDepartmentId: string };

export class DocStudioService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly knowledge: KnowledgeHubService,
    private readonly llm: EnterpriseLLMClient
  ) {}

  private canAccessDepartment(recordDeptId: string | null, scope: DeptScope): boolean {
    return scope.isEnterpriseScope || !recordDeptId || recordDeptId === scope.userDepartmentId;
  }

  public getOverview(scope: DeptScope): DocStudioOverview {
    const reviews = this.listReviews(scope);
    const drafts = this.listDrafts(scope);
    const pendingRedlineFindings = reviews.reduce(
      (acc, r) => acc + r.findings.filter((f) => f.severity === '红线必拦' && f.disposition === '待处理').length,
      0
    );
    return {
      totalReviews: reviews.length,
      highRiskReviews: reviews.filter((r) => r.riskLevel === '高风险').length,
      pendingRedlineFindings,
      totalDrafts: drafts.length,
      finalizedDrafts: drafts.filter((d) => d.status === '已定稿').length,
    };
  }

  public listReviews(scope: DeptScope, filters?: { scenario?: KnowledgeRuleScenario }): DocComplianceReview[] {
    const rows = this.db.db.prepare('SELECT * FROM doc_compliance_reviews ORDER BY created_at DESC, id DESC').all() as Record<string, unknown>[];
    return rows
      .map((r) => this.mapReviewRow(r))
      .filter((r) => this.canAccessDepartment(r.departmentId, scope) && (!filters?.scenario || r.scenario === filters.scenario));
  }

  public getReviewById(id: string): DocComplianceReview | null {
    const row = this.db.db.prepare('SELECT * FROM doc_compliance_reviews WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapReviewRow(row) : null;
  }

  public detectMentionedProfiles(sourceText: string, scope: DeptScope): DocMatchedProfileAlert[] {
    const textLower = sourceText.toLowerCase();
    const matched: DocMatchedProfileAlert[] = [];
    for (const p of this.knowledge.listProfiles(scope, { includeInactive: false })) {
      const hit = [p.name, ...p.aliases].filter((s) => s.trim().length >= 2).find((alias) => textLower.includes(alias.toLowerCase()));
      if (hit) matched.push({ profileId: p.id, name: p.name, kind: p.kind, matchedAlias: hit, pitfalls: p.pitfalls });
    }
    return matched.slice(0, 8);
  }

  public async runComplianceReview(params: {
    title: string;
    scenario: KnowledgeRuleScenario;
    fileName: string;
    sourceText: string;
    scope: DeptScope;
    departmentId: string | null;
    createdBy: string;
  }): Promise<DocComplianceReview> {
    const appliedRules = this.knowledge
      .listRules(params.scope, { includeInactive: false })
      .filter((r) => r.status === '已启用' && (r.scenario === params.scenario || r.scenario === '通用文书'));

    const policyExcerpt = this.knowledge
      .listDocuments(params.scope, { bucket: '制度与红线', includeObsolete: false })
      .slice(0, 4)
      .map((d) => `《${d.title}》(${d.version} · 现行有效)\n${d.chunks.slice(0, 4).map((c) => `  - [${c.heading}] ${c.content.slice(0, 260)}`).join('\n')}`)
      .join('\n\n');

    const matchedProfiles = this.detectMentionedProfiles(params.sourceText, params.scope);
    const rulesPrompt = appliedRules.length > 0
      ? appliedRules.map((r, i) => `${i + 1}. [规则编号:${r.id}][${r.severity}] ${r.title}\n   审查要点：${r.checkCriteria}\n   参考改写：${r.suggestedClause || '无'}\n   依据制度：${r.policyRef || '企业现行制度'}`).join('\n')
      : '当前场景暂无自定义审查规则，请基于企业现行制度与通用合同/招投标法务底线进行严格审查。';
    const profilesPrompt = matchedProfiles.length > 0
      ? matchedProfiles.map((p) => `- [${p.kind}] ${p.name}（文中称呼：${p.matchedAlias}）｜历史踩坑提醒：${p.pitfalls || '无特殊提醒'}`).join('\n')
      : '未在正文中命中已登记的特定客户/供应商别名。';

    const llmRes = await this.llm.generateJson<{
      riskLevel: DocRiskLevel;
      summary: string;
      findings: Array<{ ruleId?: string; ruleTitle: string; severity: KnowledgeRuleSeverity; quote: string; riskAnalysis: string; suggestedRewrite: string; policyRef: string }>;
    }>({
      systemInstruction: `你是企业资深法务与招投标合规官。请严格依据企业已启用的审查规则、现行有效制度以及识别到的业务档案提醒，逐项核查用户提交的文书正文。
铁律：
1. 只能针对正文里真实出现的条款或明显缺失的必签条款提出问题，quote 必须引用原文片段或注明「原文缺失该条款」，严禁编造原文中不存在的金额或承诺。
2. riskLevel 仅允许取值：「高风险」「中风险」「低风险」「合规通过」。
3. 每条 finding 的 severity 仅允许取值：「红线必拦」「高风险提示」「建议优化」。
4. 输出严格 JSON：{ "riskLevel": "...", "summary": "...", "findings": [{ "ruleId": "...", "ruleTitle": "...", "severity": "...", "quote": "...", "riskAnalysis": "...", "suggestedRewrite": "...", "policyRef": "..." }] }。`,
      userPrompt: `审查场景：${params.scenario}\n文书标题：${params.title}\n\n【一、本企业已启用审查规则（共 ${appliedRules.length} 条）】\n${rulesPrompt}\n\n【二、本企业「制度与红线」现行有效摘要（已自动剔除废止版本）】\n${policyExcerpt || '暂无额外制度摘要'}\n\n【三、自动识别到的业务对象与踩坑提醒】\n${profilesPrompt}\n\n【四、待审查文书正文】\n${params.sourceText.slice(0, 14000)}`,
    });

    const findings: DocComplianceFinding[] = (Array.isArray(llmRes.data?.findings) ? llmRes.data.findings : [])
      .filter((f) => f && typeof f.ruleTitle === 'string' && f.ruleTitle.trim())
      .slice(0, 20)
      .map((f, idx) => ({
        id: `FND-${idx + 1}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        ruleId: typeof f.ruleId === 'string' && f.ruleId.trim() ? f.ruleId.trim() : undefined,
        ruleTitle: f.ruleTitle.trim().slice(0, 140),
        severity: VALID_RULE_SEVERITIES.includes(f.severity) ? f.severity : '高风险提示',
        quote: String(f.quote || '（原文未明确约定）').trim().slice(0, 600),
        riskAnalysis: String(f.riskAnalysis || '').trim().slice(0, 1000),
        suggestedRewrite: String(f.suggestedRewrite || '').trim().slice(0, 1200),
        policyRef: String(f.policyRef || '企业现行审查规则').trim().slice(0, 200),
        disposition: '待处理',
      }));

    const updateHitStmt = this.db.db.prepare('UPDATE knowledge_review_rules SET hit_count = hit_count + 1 WHERE id = ?');
    for (const f of findings) {
      if (f.ruleId && appliedRules.some((r) => r.id === f.ruleId)) updateHitStmt.run(f.ruleId);
    }

    const derivedRiskLevel: DocRiskLevel = VALID_RISK_LEVELS.includes(llmRes.data?.riskLevel)
      ? llmRes.data.riskLevel
      : findings.some((f) => f.severity === '红线必拦') ? '高风险'
      : findings.some((f) => f.severity === '高风险提示') ? '中风险'
      : findings.length > 0 ? '低风险' : '合规通过';

    const id = makeId('REV');
    const ts = nowTimestamp();
    const summary = String(llmRes.data?.summary || '').trim() || `本次共对照 ${appliedRules.length} 条启用规则完成核查，检出 ${findings.length} 项关注点。`;

    this.db.db
      .prepare(
        `INSERT INTO doc_compliance_reviews (
          id, title, scenario, file_name, source_text, matched_profiles_json, applied_rule_ids_json,
          risk_level, summary, findings_json, llm_model, linked_work_item_id, department_id,
          data_origin, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'live_business', ?, ?, ?)`
      )
      .run(
        id, params.title.trim().slice(0, 160), params.scenario, params.fileName.trim().slice(0, 160),
        params.sourceText, JSON.stringify(matchedProfiles), JSON.stringify(appliedRules.map((r) => r.id)),
        derivedRiskLevel, summary.slice(0, 1200), JSON.stringify(findings), llmRes.model,
        params.departmentId, params.createdBy, ts, ts
      );

    return this.getReviewById(id)!;
  }

  public updateFindingDisposition(reviewId: string, findingId: string, disposition: DocFindingDisposition): DocComplianceReview | null {
    const existing = this.getReviewById(reviewId);
    if (!existing || !existing.findings.some((f) => f.id === findingId)) return null;
    const nextFindings = existing.findings.map((f) => (f.id === findingId ? { ...f, disposition } : f));
    this.db.db.prepare('UPDATE doc_compliance_reviews SET findings_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(nextFindings), nowTimestamp(), reviewId);
    return this.getReviewById(reviewId);
  }

  public linkWorkItemToReview(reviewId: string, workItemId: string): DocComplianceReview | null {
    if (!this.getReviewById(reviewId)) return null;
    this.db.db.prepare('UPDATE doc_compliance_reviews SET linked_work_item_id = ?, updated_at = ? WHERE id = ?').run(workItemId, nowTimestamp(), reviewId);
    return this.getReviewById(reviewId);
  }

  public deleteReview(id: string): boolean {
    return Number(this.db.db.prepare('DELETE FROM doc_compliance_reviews WHERE id = ?').run(id).changes) > 0;
  }

  public listDrafts(scope: DeptScope, filters?: { docType?: string }): DocGeneratedDraft[] {
    const rows = this.db.db.prepare('SELECT * FROM doc_generated_drafts ORDER BY updated_at DESC, id DESC').all() as Record<string, unknown>[];
    return rows
      .map((r) => this.mapDraftRow(r))
      .filter((d) => this.canAccessDepartment(d.departmentId, scope) && (!filters?.docType || d.docType === filters.docType));
  }

  public getDraftById(id: string): DocGeneratedDraft | null {
    const row = this.db.db.prepare('SELECT * FROM doc_generated_drafts WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapDraftRow(row) : null;
  }

  public async generateDraft(params: {
    templateId: string;
    title?: string;
    projectTitle: string;
    targetProfileId?: string;
    requirementsText?: string;
    mode: DocDraftGenerationMode;
    scope: DeptScope;
    departmentId: string | null;
    createdBy: string;
  }): Promise<DocGeneratedDraft> {
    const template = this.knowledge.getTemplateById(params.templateId);
    if (!template) throw Object.assign(new Error('未找到指定的标准文书模板'), { statusCode: 404 });
    if (!this.canAccessDepartment(template.departmentId, params.scope)) {
      throw Object.assign(new Error('数据权限不足：无权使用跨部门文书模板'), { statusCode: 403 });
    }

    const targetProfile = params.targetProfileId ? this.knowledge.getProfileById(params.targetProfileId) : null;
    const basePreview = this.knowledge.previewTemplateSlots({
      template, scope: params.scope, projectTitle: params.projectTitle, targetProfileId: targetProfile?.id,
    });

    let finalSlots: KnowledgeTemplateSlotPreview[] = [...basePreview.slots];
    let rendered = template.skeletonContent;
    let llmModel = '';
    const llmSlots = template.slots.filter((s) => s.sourceType === 'llm_generate');

    if (params.mode === 'ai_assisted' && llmSlots.length > 0) {
      const factContext = basePreview.slots
        .filter((s) => s.zeroHallucination)
        .map((s) => `【${s.label}（已核实事实，严禁篡改）】\n${s.filledContent}`)
        .join('\n\n');
      const slotPrompt = llmSlots.map((s) => `- key="${s.key}"（标题：${s.label}）：${s.instruction}`).join('\n');

      const llmRes = await this.llm.generateJson<{ slots: Record<string, string> }>({
        systemInstruction: `你是资深企业招投标与商务文书专家。请仅针对指定的写作槽位撰写专业、可直接用于正式商务文件的中文段落。
严格要求：
1. 必须与「已核实企业事实」完全一致，严禁编造任何未提供的资质证书编号、虚构中标金额或虚假人员履历。
2. 输出严格 JSON：{ "slots": { "<slot_key>": "专业正文内容..." } }，仅返回要求起草的槽位 key。`,
        userPrompt: `文书类型：${template.docType}\n模板名称：${template.name}\n本次项目名称：${params.projectTitle}\n目标客户/供应商：${targetProfile ? `${targetProfile.name}（${targetProfile.summary}；注意：${targetProfile.pitfalls || '无'}）` : '未指定'}\n\n【用户补充的招标/项目核心要求】\n${(params.requirementsText || '').trim().slice(0, 6000) || '按企业标准规范与高质量交付标准起草'}\n\n【已核实的企业事实槽位（只读参考）】\n${factContext.slice(0, 5000)}\n\n【需要你定向起草的槽位清单】\n${slotPrompt}`,
      });

      llmModel = llmRes.model;
      const generatedMap = llmRes.data?.slots && typeof llmRes.data.slots === 'object' ? llmRes.data.slots : {};
      finalSlots = finalSlots.map((slot) => {
        if (slot.sourceType !== 'llm_generate') return slot;
        const text = typeof generatedMap[slot.key] === 'string' ? generatedMap[slot.key].trim() : '';
        return text ? { ...slot, filledContent: text, provenance: `大模型定向起草（${llmRes.model} · 请人工复核确认）`, zeroHallucination: false } : slot;
      });
    }

    for (const slot of finalSlots) rendered = rendered.split(`{{${slot.key}}}`).join(slot.filledContent);

    const id = makeId('DRF');
    const ts = nowTimestamp();
    const draftTitle = (params.title || '').trim() || `${params.projectTitle.trim() || template.name}（${template.docType}）`;

    this.db.db
      .prepare(
        `INSERT INTO doc_generated_drafts (
          id, title, doc_type, template_id, template_name, project_title,
          target_profile_id, target_profile_name, requirements_text,
          generation_mode, slots_json, rendered_content, llm_model,
          status, linked_review_id, department_id, data_origin,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '草稿编辑中', NULL, ?, 'live_business', ?, ?, ?)`
      )
      .run(
        id, draftTitle.slice(0, 160), template.docType, template.id, template.name,
        params.projectTitle.trim().slice(0, 160), targetProfile?.id ?? null, targetProfile?.name ?? '',
        (params.requirementsText || '').trim().slice(0, 12000), params.mode, JSON.stringify(finalSlots),
        rendered, llmModel, params.departmentId, params.createdBy, ts, ts
      );

    return this.getDraftById(id)!;
  }

  public updateDraft(
    id: string,
    patch: Partial<{ title: string; renderedContent: string; status: DocDraftStatus; linkedReviewId: string | null }>
  ): DocGeneratedDraft | null {
    const existing = this.getDraftById(id);
    if (!existing) return null;
    this.db.db
      .prepare('UPDATE doc_generated_drafts SET title = ?, rendered_content = ?, status = ?, linked_review_id = ?, updated_at = ? WHERE id = ?')
      .run(
        patch.title !== undefined ? patch.title.trim().slice(0, 160) : existing.title,
        patch.renderedContent !== undefined ? patch.renderedContent : existing.renderedContent,
        patch.status ?? existing.status,
        patch.linkedReviewId !== undefined ? patch.linkedReviewId : existing.linkedReviewId,
        nowTimestamp(),
        id
      );
    return this.getDraftById(id);
  }

  public deleteDraft(id: string): boolean {
    return Number(this.db.db.prepare('DELETE FROM doc_generated_drafts WHERE id = ?').run(id).changes) > 0;
  }

  private mapReviewRow(r: Record<string, unknown>): DocComplianceReview {
    return {
      id: String(r.id), title: String(r.title), scenario: String(r.scenario) as KnowledgeRuleScenario,
      fileName: String(r.file_name || ''), sourceText: String(r.source_text || ''),
      matchedProfiles: safeJsonParse<DocMatchedProfileAlert[]>(r.matched_profiles_json, []),
      appliedRuleIds: safeJsonParse<string[]>(r.applied_rule_ids_json, []),
      riskLevel: (VALID_RISK_LEVELS.includes(String(r.risk_level) as DocRiskLevel) ? String(r.risk_level) : '中风险') as DocRiskLevel,
      summary: String(r.summary || ''), findings: safeJsonParse<DocComplianceFinding[]>(r.findings_json, []),
      llmModel: String(r.llm_model || ''), linkedWorkItemId: r.linked_work_item_id ? String(r.linked_work_item_id) : null,
      departmentId: r.department_id ? String(r.department_id) : null,
      dataOrigin: String(r.data_origin || 'live_business') as 'live_business' | 'seed_demo',
      createdBy: String(r.created_by || 'system'), createdAt: String(r.created_at || ''), updatedAt: String(r.updated_at || ''),
    };
  }

  private mapDraftRow(r: Record<string, unknown>): DocGeneratedDraft {
    return {
      id: String(r.id), title: String(r.title), docType: String(r.doc_type) as DocGeneratedDraft['docType'],
      templateId: String(r.template_id), templateName: String(r.template_name), projectTitle: String(r.project_title || ''),
      targetProfileId: r.target_profile_id ? String(r.target_profile_id) : null, targetProfileName: String(r.target_profile_name || ''),
      requirementsText: String(r.requirements_text || ''),
      generationMode: String(r.generation_mode) === 'ai_assisted' ? 'ai_assisted' : 'zero_hallucination_only',
      slots: safeJsonParse<KnowledgeTemplateSlotPreview[]>(r.slots_json, []), renderedContent: String(r.rendered_content || ''),
      llmModel: String(r.llm_model || ''),
      status: (VALID_DRAFT_STATUSES.includes(String(r.status) as DocDraftStatus) ? String(r.status) : '草稿编辑中') as DocDraftStatus,
      linkedReviewId: r.linked_review_id ? String(r.linked_review_id) : null, departmentId: r.department_id ? String(r.department_id) : null,
      dataOrigin: String(r.data_origin || 'live_business') as 'live_business' | 'seed_demo',
      createdBy: String(r.created_by || 'system'), createdAt: String(r.created_at || ''), updatedAt: String(r.updated_at || ''),
    };
  }
}
