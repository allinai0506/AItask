import crypto from 'node:crypto';
import {
  ConfidentialityLevel,
  KnowledgeBucket, KnowledgeBusinessProfile, KnowledgeDocTemplate, KnowledgeDocument,
  KnowledgeDocumentChunk, KnowledgeOverview, KnowledgeProfileKind, KnowledgeReviewRule,
  KnowledgeRuleScenario, KnowledgeRuleSeverity, KnowledgeSearchHit, KnowledgeTemplateDocType,
  KnowledgeTemplateSlot, KnowledgeTemplateSlotPreview,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { EnterpriseLLMClient } from '../llm/llmClient';

export const VALID_PROFILE_KINDS: KnowledgeProfileKind[] = ['客户', '供应商', '项目', '合同', '公司家底'];
export const VALID_BUCKETS: KnowledgeBucket[] = ['制度与红线', '公司家底与业绩', '优秀范本与片段', '项目过程文件'];
export const VALID_RULE_SCENARIOS: KnowledgeRuleScenario[] = ['采购合同', '销售合同', 'EPC工程合同', '招标文件核查', '标书合规检查', '通用文书'];
export const VALID_RULE_SEVERITIES: KnowledgeRuleSeverity[] = ['红线必拦', '高风险提示', '建议优化'];
export const VALID_TEMPLATE_DOC_TYPES: KnowledgeTemplateDocType[] = ['投标文件', '招标文件', '标准合同', '项目周报', '专项汇报'];

const CONF_RANK: Record<ConfidentialityLevel, number> = { public: 0, confidential: 1, top_secret: 2 };
function normConf(v: unknown): ConfidentialityLevel {
  return v === 'top_secret' || v === 'confidential' || v === 'public' ? v : 'public';
}

export type DeptScope = {
  isEnterpriseScope: boolean;
  userDepartmentId: string;
  readableDepartmentIds?: string[];
  maxConfidentialityLevel?: ConfidentialityLevel;
  isExternalContractor?: boolean;
  canReadDocument?: (doc: KnowledgeDocument) => boolean;
};

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

const makeShortId = (prefix: string) => `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

export function normalizeStringList(input: unknown): string[] {
  const arr = Array.isArray(input) ? input.map((i) => String(i ?? '').trim()) : typeof input === 'string' ? input.split(/[,，、;\n]+/).map((s) => s.trim()) : [];
  return Array.from(new Set(arr.filter(Boolean).slice(0, 40)));
}

export function normalizeAttributes(input: unknown): Record<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const key = String(k).trim().slice(0, 60), val = String(v ?? '').trim().slice(0, 300);
    if (key && val) result[key] = val;
  }
  return result;
}

export function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '', inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { current += '"'; i++; } else inQuotes = !inQuotes;
    } else if ((ch === ',' || ch === '\t') && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else current += ch;
  }
  result.push(current.trim());
  return result;
}

export function chunkKnowledgeDocument(rawContent: string, format: string): KnowledgeDocumentChunk[] {
  const normalized = rawContent.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  if (format.toLowerCase() === 'csv') {
    const lines = normalized.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length >= 2) {
      const headers = parseCsvLine(lines[0]);
      const chunks: KnowledgeDocumentChunk[] = [];
      for (let i = 1; i < lines.length && chunks.length < 200; i++) {
        const cols = parseCsvLine(lines[i]);
        const pairs = headers.map((h, idx) => `${h || `列${idx + 1}`}: ${(cols[idx] || '').trim()}`).filter((p) => !p.endsWith(': '));
        if (pairs.length) chunks.push({ index: chunks.length + 1, heading: `数据行 #${i}`, content: pairs.join(' | ') });
      }
      if (chunks.length) return chunks;
    }
  }

  const headingPattern = /^(#{1,3}\s+.+|第[一二三四五六七八九十百千万0-9]+[条章节款].*|[一二三四五六七八九十]+[、.].+)$/;
  const sections: { heading: string; lines: string[] }[] = [];
  let current: { heading: string; lines: string[] } | null = null;
  for (const rawLine of normalized.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (headingPattern.test(line)) {
      if (current?.lines.length) sections.push(current);
      current = { heading: line.replace(/^#{1,3}\s+/, '').slice(0, 80), lines: [line] };
    } else if (!current) current = { heading: '正文摘要', lines: [line] };
    else current.lines.push(line);
  }
  if (current?.lines.length) sections.push(current);
  if (sections.length > 1) {
    return sections.slice(0, 120).map((sec, idx) => ({ index: idx + 1, heading: sec.heading, content: sec.lines.join('\n').slice(0, 1500) }));
  }

  const chunks: KnowledgeDocumentChunk[] = [];
  let buffer = '';
  for (const para of normalized.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)) {
    if (buffer && buffer.length + para.length > 650) {
      chunks.push({ index: chunks.length + 1, heading: `段落 #${chunks.length + 1}`, content: buffer.trim() });
      buffer = para;
    } else buffer = buffer ? `${buffer}\n\n${para}` : para;
  }
  if (buffer.trim()) chunks.push({ index: chunks.length + 1, heading: `段落 #${chunks.length + 1}`, content: buffer.trim() });
  return chunks.slice(0, 120);
}

function tokenizeQuery(query: string): string[] {
  const cleaned = query.toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9.%+-]+/g, ' ').trim();
  if (!cleaned) return [];
  const tokens = new Set<string>();
  for (const t of cleaned.split(/\s+/).filter(Boolean)) {
    tokens.add(t);
    if (/^[\u4e00-\u9fa5]{3,}$/.test(t)) {
      for (let i = 0; i < t.length - 1; i++) tokens.add(t.slice(i, i + 2));
    }
  }
  return Array.from(tokens);
}

export class KnowledgeHubService {
  constructor(private readonly db: HAFlowDatabase, private readonly llm: EnterpriseLLMClient) {}

  private canAccessDepartment(departmentId: string | null, scope: DeptScope): boolean {
    if (!departmentId) {
      if (scope.isExternalContractor && !scope.isEnterpriseScope) return false;
      return true;
    }
    if (scope.isEnterpriseScope) return true;
    if (departmentId === scope.userDepartmentId) return true;
    if (scope.readableDepartmentIds && scope.readableDepartmentIds.includes(departmentId)) return true;
    return false;
  }

  private canAccessDocument(doc: KnowledgeDocument, scope: DeptScope): boolean {
    if (scope.maxConfidentialityLevel) {
      const docLevel = normConf(doc.confidentialityLevel);
      if (CONF_RANK[docLevel] > CONF_RANK[scope.maxConfidentialityLevel]) return false;
    }
    if (scope.canReadDocument) {
      return scope.canReadDocument(doc);
    }
    return this.canAccessDepartment(doc.departmentId, scope);
  }

  private queryAll(table: string): Record<string, unknown>[] {
    return this.db.db.prepare(`SELECT * FROM ${table} ORDER BY updated_at DESC, id ASC`).all() as Record<string, unknown>[];
  }

  private queryById(table: string, id: string): Record<string, unknown> | undefined {
    return this.db.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  }

  private deleteById(table: string, id: string): boolean {
    return Number(this.db.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id).changes) > 0;
  }

  // ==================== 1. BUSINESS PROFILES & ALIASES ====================

  public listProfiles(scope: DeptScope, filters?: { kind?: KnowledgeProfileKind; includeInactive?: boolean }): KnowledgeBusinessProfile[] {
    return this.queryAll('knowledge_business_profiles')
      .map((r) => this.mapProfileRow(r))
      .filter((p) => this.canAccessDepartment(p.departmentId, scope) && (!filters?.kind || p.kind === filters.kind) && (filters?.includeInactive || p.status === '现行有效'));
  }

  public getProfileById(id: string): KnowledgeBusinessProfile | null {
    const row = this.queryById('knowledge_business_profiles', id);
    return row ? this.mapProfileRow(row) : null;
  }

  public createProfile(input: {
    kind: KnowledgeProfileKind; name: string; aliases: string[]; summary: string;
    attributes: Record<string, string>; pitfalls: string; departmentId: string | null; createdBy: string;
  }): KnowledgeBusinessProfile {
    const id = makeShortId('KBP');
    this.db.db.prepare(
      `INSERT INTO knowledge_business_profiles (id, kind, name, aliases_json, summary, attributes_json, pitfalls, department_id, status, data_origin, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '现行有效', 'live_business', ?, ?)`
    ).run(id, input.kind, input.name.trim(), JSON.stringify(normalizeStringList(input.aliases)), input.summary.trim(), JSON.stringify(normalizeAttributes(input.attributes)), input.pitfalls.trim(), input.departmentId, input.createdBy, nowTimestamp());
    return this.getProfileById(id)!;
  }

  public updateProfile(id: string, patch: Partial<{
    kind: KnowledgeProfileKind; name: string; aliases: string[]; summary: string;
    attributes: Record<string, string>; pitfalls: string; status: '现行有效' | '已停用'; departmentId: string | null;
  }>): KnowledgeBusinessProfile | null {
    const ex = this.getProfileById(id);
    if (!ex) return null;
    const next: KnowledgeBusinessProfile = {
      ...ex,
      kind: patch.kind ?? ex.kind,
      name: patch.name !== undefined ? patch.name.trim() : ex.name,
      aliases: patch.aliases !== undefined ? normalizeStringList(patch.aliases) : ex.aliases,
      summary: patch.summary !== undefined ? patch.summary.trim() : ex.summary,
      attributes: patch.attributes !== undefined ? normalizeAttributes(patch.attributes) : ex.attributes,
      pitfalls: patch.pitfalls !== undefined ? patch.pitfalls.trim() : ex.pitfalls,
      status: patch.status ?? ex.status,
      departmentId: patch.departmentId !== undefined ? patch.departmentId : ex.departmentId,
      updatedAt: nowTimestamp(),
    };
    this.db.db.prepare(
      `UPDATE knowledge_business_profiles SET kind = ?, name = ?, aliases_json = ?, summary = ?, attributes_json = ?, pitfalls = ?, status = ?, department_id = ?, updated_at = ? WHERE id = ?`
    ).run(next.kind, next.name, JSON.stringify(next.aliases), next.summary, JSON.stringify(next.attributes), next.pitfalls, next.status, next.departmentId, next.updatedAt, id);
    return this.getProfileById(id);
  }

  public deleteProfile(id: string): boolean { return this.deleteById('knowledge_business_profiles', id); }

  public importProfilesFromCsv(params: {
    csvText: string; defaultKind: KnowledgeProfileKind; departmentId: string | null; createdBy: string;
  }): { imported: KnowledgeBusinessProfile[]; skippedRows: number } {
    const lines = params.csvText.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return { imported: [], skippedRows: 0 };
    const headers = parseCsvLine(lines[0]).map((h) => h.trim());
    const idxOf = (re: RegExp) => headers.findIndex((h) => re.test(h));
    const effectiveNameIdx = Math.max(0, idxOf(/名称|姓名|客户|供应商|项目|合同|标题|name/i));
    const kindIdx = idxOf(/类型|分类|对象|kind/i);
    const aliasIdx = idxOf(/别名|简称|编码|alias|code/i);
    const summaryIdx = idxOf(/摘要|说明|简介|概况|summary/i);
    const pitfallIdx = idxOf(/雷点|风险|注意|备注|pitfall/i);
    const specialCols = new Set([effectiveNameIdx, kindIdx, aliasIdx, summaryIdx, pitfallIdx]);

    const imported: KnowledgeBusinessProfile[] = [];
    let skippedRows = 0;
    for (let i = 1; i < lines.length && imported.length < 100; i++) {
      const cols = parseCsvLine(lines[i]);
      const name = (cols[effectiveNameIdx] || '').trim();
      if (!name) { skippedRows++; continue; }
      const rawKind = kindIdx >= 0 ? (cols[kindIdx] || '').trim() : '';
      const kind = VALID_PROFILE_KINDS.includes(rawKind as KnowledgeProfileKind) ? (rawKind as KnowledgeProfileKind) : params.defaultKind;
      const attrs: Record<string, string> = {};
      headers.forEach((h, idx) => {
        if (!specialCols.has(idx) && h && (cols[idx] || '').trim()) attrs[h] = cols[idx].trim();
      });
      imported.push(this.createProfile({
        kind, name,
        aliases: aliasIdx >= 0 ? normalizeStringList(cols[aliasIdx] || '') : [],
        summary: (summaryIdx >= 0 ? (cols[summaryIdx] || '').trim() : '') || `${kind}台账导入档案`,
        attributes: attrs, pitfalls: pitfallIdx >= 0 ? (cols[pitfallIdx] || '').trim() : '',
        departmentId: params.departmentId, createdBy: params.createdBy,
      }));
    }
    return { imported, skippedRows };
  }

  public resolveAlias(text: string, scope: DeptScope): {
    query: string; matches: Array<{ profile: KnowledgeBusinessProfile; matchedAlias: string; matchType: 'exact' | 'contains' }>;
  } {
    const q = text.trim(), qLower = q.toLowerCase();
    if (!qLower) return { query: q, matches: [] };
    const matches: Array<{ profile: KnowledgeBusinessProfile; matchedAlias: string; matchType: 'exact' | 'contains' }> = [];
    for (const profile of this.listProfiles(scope, { includeInactive: false })) {
      let matched: { term: string; type: 'exact' | 'contains' } | null = null;
      for (const cand of [profile.name, ...profile.aliases]) {
        const cLower = cand.toLowerCase();
        if (!cLower) continue;
        if (cLower === qLower) { matched = { term: cand, type: 'exact' }; break; }
        if (cLower.includes(qLower) || qLower.includes(cLower)) matched = { term: cand, type: 'contains' };
      }
      if (matched) matches.push({ profile, matchedAlias: matched.term, matchType: matched.type });
    }
    matches.sort((a, b) => (a.matchType === 'exact' ? -1 : 1) - (b.matchType === 'exact' ? -1 : 1));
    return { query: q, matches };
  }

  // ==================== 2. 4-BUCKET KNOWLEDGE DOCUMENTS ====================

  public listDocuments(scope: DeptScope, filters?: { bucket?: KnowledgeBucket; includeObsolete?: boolean }): KnowledgeDocument[] {
    return this.queryAll('knowledge_documents')
      .map((r) => this.mapDocumentRow(r))
      .filter((d) => this.canAccessDocument(d, scope) && (!filters?.bucket || d.bucket === filters.bucket) && (filters?.includeObsolete || d.status === '现行有效'));
  }

  public getDocumentById(id: string): KnowledgeDocument | null {
    const row = this.queryById('knowledge_documents', id);
    return row ? this.mapDocumentRow(row) : null;
  }

  public createDocument(input: {
    bucket: KnowledgeBucket; title: string; version: string; status?: '现行有效' | '已废止';
    departmentId: string | null; confidentialityLevel?: ConfidentialityLevel; fileName: string; format: string; rawContent: string;
    tags: string[]; effectiveDate: string; createdBy: string;
  }): KnowledgeDocument {
    const id = makeShortId('KBD'), ts = nowTimestamp();
    const confLevel = normConf(input.confidentialityLevel);
    this.db.db.prepare(
      `INSERT INTO knowledge_documents (id, bucket, title, version, status, department_id, confidentiality_level, file_name, format, raw_content, chunks_json, tags_json, effective_date, data_origin, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'live_business', ?, ?)`
    ).run(id, input.bucket, input.title.trim(), (input.version || 'v1.0').trim(), input.status || '现行有效', input.departmentId, confLevel, input.fileName, input.format, input.rawContent, JSON.stringify(chunkKnowledgeDocument(input.rawContent, input.format)), JSON.stringify(normalizeStringList(input.tags)), input.effectiveDate || ts.slice(0, 10), input.createdBy, ts);
    return this.getDocumentById(id)!;
  }

  public updateDocument(id: string, patch: Partial<{
    bucket: KnowledgeBucket; title: string; version: string; status: '现行有效' | '已废止';
    departmentId: string | null; confidentialityLevel: ConfidentialityLevel; rawContent: string; tags: string[]; effectiveDate: string;
  }>): KnowledgeDocument | null {
    const ex = this.getDocumentById(id);
    if (!ex) return null;
    const rawContent = patch.rawContent !== undefined ? patch.rawContent : ex.rawContent;
    const chunks = patch.rawContent !== undefined ? chunkKnowledgeDocument(rawContent, ex.format) : ex.chunks;
    const next: KnowledgeDocument = {
      ...ex, rawContent, chunks,
      bucket: patch.bucket ?? ex.bucket,
      title: patch.title !== undefined ? patch.title.trim() : ex.title,
      version: patch.version !== undefined ? patch.version.trim() : ex.version,
      status: patch.status ?? ex.status,
      departmentId: patch.departmentId !== undefined ? patch.departmentId : ex.departmentId,
      confidentialityLevel: patch.confidentialityLevel !== undefined ? normConf(patch.confidentialityLevel) : normConf(ex.confidentialityLevel),
      tags: patch.tags !== undefined ? normalizeStringList(patch.tags) : ex.tags,
      effectiveDate: patch.effectiveDate !== undefined ? patch.effectiveDate : ex.effectiveDate,
      updatedAt: nowTimestamp(),
    };
    this.db.db.prepare(
      `UPDATE knowledge_documents SET bucket = ?, title = ?, version = ?, status = ?, department_id = ?, confidentiality_level = ?, raw_content = ?, chunks_json = ?, tags_json = ?, effective_date = ?, updated_at = ? WHERE id = ?`
    ).run(next.bucket, next.title, next.version, next.status, next.departmentId, next.confidentialityLevel || 'public', next.rawContent, JSON.stringify(next.chunks), JSON.stringify(next.tags), next.effectiveDate, next.updatedAt, id);
    return this.getDocumentById(id);
  }

  public deleteDocument(id: string): boolean { return this.deleteById('knowledge_documents', id); }

  // ==================== 3. NATURAL-LANGUAGE REVIEW RULES ====================

  public listRules(scope: DeptScope, filters?: { scenario?: KnowledgeRuleScenario; includeInactive?: boolean }): KnowledgeReviewRule[] {
    return this.queryAll('knowledge_review_rules')
      .map((r) => this.mapRuleRow(r))
      .filter((r) => this.canAccessDepartment(r.departmentId, scope) && (!filters?.scenario || r.scenario === filters.scenario) && (filters?.includeInactive || r.status !== '已停用'));
  }

  public getRuleById(id: string): KnowledgeReviewRule | null {
    const row = this.queryById('knowledge_review_rules', id);
    return row ? this.mapRuleRow(row) : null;
  }

  public createRule(input: {
    title: string; scenario: KnowledgeRuleScenario; severity: KnowledgeRuleSeverity; checkCriteria: string;
    suggestedClause: string; policyRef: string; sourceDocId?: string | null;
    status?: '已启用' | '草稿待审' | '已停用'; departmentId: string | null; createdBy: string;
  }): KnowledgeReviewRule {
    const id = makeShortId('KBR');
    this.db.db.prepare(
      `INSERT INTO knowledge_review_rules (id, title, scenario, severity, check_criteria, suggested_clause, policy_ref, source_doc_id, status, hit_count, department_id, data_origin, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'live_business', ?, ?)`
    ).run(id, input.title.trim(), input.scenario, input.severity, input.checkCriteria.trim(), input.suggestedClause.trim(), input.policyRef.trim(), input.sourceDocId ?? null, input.status || '已启用', input.departmentId, input.createdBy, nowTimestamp());
    return this.getRuleById(id)!;
  }

  public updateRule(id: string, patch: Partial<{
    title: string; scenario: KnowledgeRuleScenario; severity: KnowledgeRuleSeverity; checkCriteria: string;
    suggestedClause: string; policyRef: string; status: '已启用' | '草稿待审' | '已停用';
  }>): KnowledgeReviewRule | null {
    const ex = this.getRuleById(id);
    if (!ex) return null;
    const next: KnowledgeReviewRule = {
      ...ex,
      title: patch.title !== undefined ? patch.title.trim() : ex.title,
      scenario: patch.scenario ?? ex.scenario,
      severity: patch.severity ?? ex.severity,
      checkCriteria: patch.checkCriteria !== undefined ? patch.checkCriteria.trim() : ex.checkCriteria,
      suggestedClause: patch.suggestedClause !== undefined ? patch.suggestedClause.trim() : ex.suggestedClause,
      policyRef: patch.policyRef !== undefined ? patch.policyRef.trim() : ex.policyRef,
      status: patch.status ?? ex.status,
      updatedAt: nowTimestamp(),
    };
    this.db.db.prepare(
      `UPDATE knowledge_review_rules SET title = ?, scenario = ?, severity = ?, check_criteria = ?, suggested_clause = ?, policy_ref = ?, status = ?, updated_at = ? WHERE id = ?`
    ).run(next.title, next.scenario, next.severity, next.checkCriteria, next.suggestedClause, next.policyRef, next.status, next.updatedAt, id);
    return this.getRuleById(id);
  }

  public deleteRule(id: string): boolean { return this.deleteById('knowledge_review_rules', id); }

  public async distillRulesFromText(params: {
    sourceTitle: string; content: string; scenario: KnowledgeRuleScenario; departmentId: string | null; createdBy: string;
  }): Promise<{ createdRules: KnowledgeReviewRule[]; model: string }> {
    const llmResult = await this.llm.generateJson<{
      rules: Array<{ title: string; severity: KnowledgeRuleSeverity; checkCriteria: string; suggestedClause: string; policyRef: string }>;
    }>({
      systemInstruction: `你是企业资深法务与招投标合规专家。请从用户提供的历史批注合同或企业制度文本中，反推提炼出 2~5 条可直接用于日常合规审查的自然语言规则清单。\n严格要求：\n1. 只能提炼原文中明确体现的风控要求，严禁编造原文不存在的金额比例或条款。\n2. severity 仅允许取值：「红线必拦」「高风险提示」「建议优化」。\n3. 输出严格 JSON：{ "rules": [{ "title": "...", "severity": "...", "checkCriteria": "...", "suggestedClause": "...", "policyRef": "..." }] }。`,
      userPrompt: `适用场景：${params.scenario}\n参考文档：${params.sourceTitle}\n\n正文内容：\n${params.content.slice(0, 12000)}`,
    });
    const createdRules: KnowledgeReviewRule[] = [];
    for (const r of (Array.isArray(llmResult.data?.rules) ? llmResult.data.rules : []).slice(0, 6)) {
      if (!r?.title?.trim() || !r?.checkCriteria?.trim()) continue;
      createdRules.push(this.createRule({
        title: r.title.trim(), scenario: params.scenario,
        severity: VALID_RULE_SEVERITIES.includes(r.severity) ? r.severity : '高风险提示',
        checkCriteria: r.checkCriteria.trim(), suggestedClause: (r.suggestedClause || '').trim(),
        policyRef: (r.policyRef || params.sourceTitle).trim(), status: '草稿待审',
        departmentId: params.departmentId, createdBy: params.createdBy,
      }));
    }
    return { createdRules, model: llmResult.model };
  }

  // ==================== 4. DOCUMENT TEMPLATES & ZERO-HALLUCINATION SLOTS ====================

  public listTemplates(scope: DeptScope, filters?: { docType?: KnowledgeTemplateDocType; includeObsolete?: boolean }): KnowledgeDocTemplate[] {
    return this.queryAll('knowledge_doc_templates')
      .map((r) => this.mapTemplateRow(r))
      .filter((t) => this.canAccessDepartment(t.departmentId, scope) && (!filters?.docType || t.docType === filters.docType) && (filters?.includeObsolete || t.status === '现行有效'));
  }

  public getTemplateById(id: string): KnowledgeDocTemplate | null {
    const row = this.queryById('knowledge_doc_templates', id);
    return row ? this.mapTemplateRow(row) : null;
  }

  public createTemplate(input: {
    name: string; docType: KnowledgeTemplateDocType; description: string; skeletonContent: string;
    slots: KnowledgeTemplateSlot[]; version?: string; departmentId: string | null; createdBy: string;
  }): KnowledgeDocTemplate {
    const id = makeShortId('KBT');
    this.db.db.prepare(
      `INSERT INTO knowledge_doc_templates (id, name, doc_type, description, skeleton_content, slots_json, version, status, department_id, data_origin, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, '现行有效', ?, 'live_business', ?, ?)`
    ).run(id, input.name.trim(), input.docType, input.description.trim(), input.skeletonContent, JSON.stringify(input.slots), (input.version || 'v1.0').trim(), input.departmentId, input.createdBy, nowTimestamp());
    return this.getTemplateById(id)!;
  }

  public updateTemplate(id: string, patch: Partial<{
    name: string; docType: KnowledgeTemplateDocType; description: string; skeletonContent: string;
    slots: KnowledgeTemplateSlot[]; version: string; status: '现行有效' | '已废止';
  }>): KnowledgeDocTemplate | null {
    const ex = this.getTemplateById(id);
    if (!ex) return null;
    const next: KnowledgeDocTemplate = {
      ...ex,
      name: patch.name !== undefined ? patch.name.trim() : ex.name,
      docType: patch.docType ?? ex.docType,
      description: patch.description !== undefined ? patch.description.trim() : ex.description,
      skeletonContent: patch.skeletonContent !== undefined ? patch.skeletonContent : ex.skeletonContent,
      slots: patch.slots !== undefined ? patch.slots : ex.slots,
      version: patch.version !== undefined ? patch.version.trim() : ex.version,
      status: patch.status ?? ex.status,
      updatedAt: nowTimestamp(),
    };
    this.db.db.prepare(
      `UPDATE knowledge_doc_templates SET name = ?, doc_type = ?, description = ?, skeleton_content = ?, slots_json = ?, version = ?, status = ?, updated_at = ? WHERE id = ?`
    ).run(next.name, next.docType, next.description, next.skeletonContent, JSON.stringify(next.slots), next.version, next.status, next.updatedAt, id);
    return this.getTemplateById(id);
  }

  public deleteTemplate(id: string): boolean { return this.deleteById('knowledge_doc_templates', id); }

  public previewTemplateSlots(params: {
    template: KnowledgeDocTemplate; scope: DeptScope; projectTitle?: string; targetProfileId?: string;
  }): { renderedDocument: string; slots: KnowledgeTemplateSlotPreview[] } {
    const profiles = this.listProfiles(params.scope, { includeInactive: false });
    const targetProfile = params.targetProfileId ? profiles.find((p) => p.id === params.targetProfileId) || null : null;
    const previews: KnowledgeTemplateSlotPreview[] = [];
    let rendered = params.template.skeletonContent;

    for (const slot of params.template.slots) {
      let filledContent = '', provenance = '', zeroHallucination = true;
      if (slot.sourceType === 'manual_input') {
        filledContent = (params.projectTitle || '').trim() || `【待填写：${slot.label}】`;
        provenance = '人工输入项';
      } else if (slot.sourceType === 'fact_profile') {
        const matched = targetProfile && (!slot.profileKind || targetProfile.kind === slot.profileKind)
          ? [targetProfile]
          : profiles.filter((p) => !slot.profileKind || p.kind === slot.profileKind).slice(0, 3);
        if (!matched.length) {
          filledContent = `【暂无现行有效的「${slot.profileKind || '业务'}」档案记录，请先在业务档案中维护】`;
          provenance = '结构化台账直取（当前为空）';
        } else {
          filledContent = matched.map((p) => {
            const attrs = Object.entries(p.attributes).map(([k, v]) => `${k}：${v}`).join('；');
            return `- **${p.name}**：${p.summary}${attrs ? `（${attrs}）` : ''}${p.pitfalls ? `\n  风险提醒：${p.pitfalls}` : ''}`;
          }).join('\n');
          provenance = `真实档案卡直填（${matched.map((m) => m.name).join('、')}）`;
        }
      } else if (slot.sourceType === 'knowledge_bucket') {
        const hintTokens = tokenizeQuery(slot.queryHint || slot.label);
        const picked = this.listDocuments(params.scope, { bucket: slot.bucket, includeObsolete: false })
          .flatMap((doc) => doc.chunks.map((chunk) => {
            const hay = `${doc.title} ${chunk.heading} ${chunk.content}`.toLowerCase();
            const hits = hintTokens.filter((t) => hay.includes(t)).length;
            return { doc, chunk, score: hits + 1, match: hintTokens.length === 0 || hits > 0 };
          }))
          .filter((x) => x.match)
          .sort((a, b) => b.score - a.score)
          .slice(0, 3);
        if (!picked.length) {
          filledContent = `【「${slot.bucket || '知识库'}」中暂未命中现行有效内容】`;
          provenance = `知识桶直取（${slot.bucket || '全部'} · 仅限现行有效）`;
        } else {
          filledContent = picked.map((item) => item.chunk.content).join('\n\n');
          provenance = `现行有效文档直引（${Array.from(new Set(picked.map((t) => `《${t.doc.title}》${t.doc.version}`))).join('、')}）`;
        }
      } else {
        zeroHallucination = false;
        filledContent = `【智能起草区 · ${slot.label}】\n写作指令：${slot.instruction}`;
        provenance = '由大模型结合招标/合同原文与现行规则定向起草（需人工确认）';
      }
      previews.push({ key: slot.key, label: slot.label, sourceType: slot.sourceType, filledContent, provenance, zeroHallucination });
      rendered = rendered.split(`{{${slot.key}}}`).join(filledContent);
    }
    return { renderedDocument: rendered, slots: previews };
  }

  // ==================== 5. BUCKETED HYBRID SEARCH & OVERVIEW ====================

  public searchKnowledge(params: {
    query: string; scope: DeptScope; bucket?: KnowledgeBucket; includeObsolete?: boolean;
  }): { query: string; expandedAliases: string[]; includeObsolete: boolean; hits: KnowledgeSearchHit[] } {
    const q = params.query.trim(), includeObsolete = Boolean(params.includeObsolete);
    if (!q) return { query: '', expandedAliases: [], includeObsolete, hits: [] };

    const expandedTerms = new Set<string>(tokenizeQuery(q));
    const expandedAliases: string[] = [];
    for (const m of this.resolveAlias(q, params.scope).matches.slice(0, 3)) {
      expandedAliases.push(`${m.matchedAlias} → ${m.profile.name}`);
      for (const t of tokenizeQuery(m.profile.name)) expandedTerms.add(t);
      for (const al of m.profile.aliases) for (const t of tokenizeQuery(al)) expandedTerms.add(t);
    }
    const tokens = Array.from(expandedTerms), qLower = q.toLowerCase();
    const hits: KnowledgeSearchHit[] = [];

    for (const doc of this.listDocuments(params.scope, { bucket: params.bucket, includeObsolete })) {
      for (const chunk of doc.chunks) {
        const hay = `${doc.title} ${doc.tags.join(' ')} ${chunk.heading} ${chunk.content}`.toLowerCase();
        const matchedTerms = tokens.filter((t) => hay.includes(t));
        if (!matchedTerms.length) continue;
        hits.push({
          kind: 'document_chunk', id: doc.id, title: doc.title, bucketOrCategory: doc.bucket, status: doc.status,
          version: doc.version, heading: chunk.heading, snippet: chunk.content.slice(0, 260),
          matchedTerms: matchedTerms.slice(0, 6),
          score: matchedTerms.length * 10 + (hay.includes(qLower) ? 40 : 0) + (doc.status === '现行有效' ? 15 : 0),
        });
      }
    }

    if (!params.bucket) {
      for (const p of this.listProfiles(params.scope, { includeInactive: includeObsolete })) {
        const attrFlat = Object.entries(p.attributes).map(([k, v]) => `${k}:${v}`).join(' ');
        const hay = `${p.name} ${p.aliases.join(' ')} ${p.summary} ${attrFlat} ${p.pitfalls}`.toLowerCase();
        const matchedTerms = tokens.filter((t) => hay.includes(t));
        if (!matchedTerms.length) continue;
        hits.push({
          kind: 'business_profile', id: p.id, title: p.name, bucketOrCategory: `业务档案 · ${p.kind}`, status: p.status,
          heading: p.aliases.length ? `别名：${p.aliases.join(' / ')}` : undefined,
          snippet: `${p.summary}${p.pitfalls ? `｜风险提醒：${p.pitfalls}` : ''}`.slice(0, 260),
          matchedTerms: matchedTerms.slice(0, 6), score: matchedTerms.length * 10 + (hay.includes(qLower) ? 45 : 0),
        });
      }
      for (const r of this.listRules(params.scope, { includeInactive: includeObsolete })) {
        const hay = `${r.title} ${r.scenario} ${r.checkCriteria} ${r.suggestedClause} ${r.policyRef}`.toLowerCase();
        const matchedTerms = tokens.filter((t) => hay.includes(t));
        if (!matchedTerms.length) continue;
        hits.push({
          kind: 'review_rule', id: r.id, title: r.title, bucketOrCategory: `审查规则 · ${r.scenario}`, status: r.status,
          heading: `${r.severity}${r.policyRef ? ` · ${r.policyRef}` : ''}`,
          snippet: `${r.checkCriteria}${r.suggestedClause ? `｜改写建议：${r.suggestedClause}` : ''}`.slice(0, 260),
          matchedTerms: matchedTerms.slice(0, 6), score: matchedTerms.length * 10 + (hay.includes(qLower) ? 35 : 0),
        });
      }
    }

    hits.sort((a, b) => b.score - a.score);
    return { query: q, expandedAliases, includeObsolete, hits: hits.slice(0, 30) };
  }

  public getOverview(scope: DeptScope): KnowledgeOverview {
    const allDocs = this.listDocuments(scope, { includeObsolete: true });
    const allProfiles = this.listProfiles(scope, { includeInactive: true });
    const allRules = this.listRules(scope, { includeInactive: true });
    const allTemplates = this.listTemplates(scope, { includeObsolete: true });
    const bucketCounts: Record<KnowledgeBucket, number> = { 制度与红线: 0, 公司家底与业绩: 0, 优秀范本与片段: 0, 项目过程文件: 0 };
    let activeDocumentCount = 0, obsoleteDocumentCount = 0;
    for (const d of allDocs) {
      if (d.status === '现行有效') { activeDocumentCount++; bucketCounts[d.bucket] = (bucketCounts[d.bucket] || 0) + 1; }
      else obsoleteDocumentCount++;
    }
    const profileKindCounts: Record<KnowledgeProfileKind, number> = { 客户: 0, 供应商: 0, 项目: 0, 合同: 0, 公司家底: 0 };
    const activeProfiles = allProfiles.filter((p) => p.status === '现行有效');
    let aliasCount = 0;
    for (const p of activeProfiles) { profileKindCounts[p.kind] = (profileKindCounts[p.kind] || 0) + 1; aliasCount += p.aliases.length; }
    return {
      activeDocumentCount, obsoleteDocumentCount, profileCount: activeProfiles.length, aliasCount,
      activeRuleCount: allRules.filter((r) => r.status === '已启用').length,
      draftRuleCount: allRules.filter((r) => r.status === '草稿待审').length,
      activeTemplateCount: allTemplates.filter((t) => t.status === '现行有效').length,
      bucketCounts, profileKindCounts,
    };
  }

  // ==================== ROW MAPPERS ====================

  private mapProfileRow(r: Record<string, unknown>): KnowledgeBusinessProfile {
    return {
      id: String(r.id), kind: String(r.kind) as KnowledgeProfileKind, name: String(r.name),
      aliases: safeJsonParse<string[]>(String(r.aliases_json || '[]'), []), summary: String(r.summary || ''),
      attributes: safeJsonParse<Record<string, string>>(String(r.attributes_json || '{}'), {}),
      pitfalls: String(r.pitfalls || ''), departmentId: r.department_id ? String(r.department_id) : null,
      status: String(r.status) as '现行有效' | '已停用',
      dataOrigin: String(r.data_origin || 'live_business') as 'live_business' | 'seed_demo',
      createdBy: String(r.created_by || 'system'), updatedAt: String(r.updated_at || ''),
    };
  }

  private mapDocumentRow(r: Record<string, unknown>): KnowledgeDocument {
    return {
      id: String(r.id), bucket: String(r.bucket) as KnowledgeBucket, title: String(r.title),
      version: String(r.version || 'v1.0'), status: String(r.status) as '现行有效' | '已废止',
      departmentId: r.department_id ? String(r.department_id) : null,
      confidentialityLevel: normConf(r.confidentiality_level),
      fileName: String(r.file_name || ''),
      format: String(r.format || 'txt'), rawContent: String(r.raw_content || ''),
      chunks: safeJsonParse<KnowledgeDocumentChunk[]>(String(r.chunks_json || '[]'), []),
      tags: safeJsonParse<string[]>(String(r.tags_json || '[]'), []),
      effectiveDate: String(r.effective_date || ''),
      dataOrigin: String(r.data_origin || 'live_business') as 'live_business' | 'seed_demo',
      createdBy: String(r.created_by || 'system'), updatedAt: String(r.updated_at || ''),
    };
  }

  private mapRuleRow(r: Record<string, unknown>): KnowledgeReviewRule {
    return {
      id: String(r.id), title: String(r.title), scenario: String(r.scenario) as KnowledgeRuleScenario,
      severity: String(r.severity) as KnowledgeRuleSeverity, checkCriteria: String(r.check_criteria || ''),
      suggestedClause: String(r.suggested_clause || ''), policyRef: String(r.policy_ref || ''),
      sourceDocId: r.source_doc_id ? String(r.source_doc_id) : null,
      status: String(r.status) as '已启用' | '草稿待审' | '已停用', hitCount: Number(r.hit_count || 0),
      departmentId: r.department_id ? String(r.department_id) : null,
      dataOrigin: String(r.data_origin || 'live_business') as 'live_business' | 'seed_demo',
      createdBy: String(r.created_by || 'system'), updatedAt: String(r.updated_at || ''),
    };
  }

  private mapTemplateRow(r: Record<string, unknown>): KnowledgeDocTemplate {
    return {
      id: String(r.id), name: String(r.name), docType: String(r.doc_type) as KnowledgeTemplateDocType,
      description: String(r.description || ''), skeletonContent: String(r.skeleton_content || ''),
      slots: safeJsonParse<KnowledgeTemplateSlot[]>(String(r.slots_json || '[]'), []),
      version: String(r.version || 'v1.0'), status: String(r.status) as '现行有效' | '已废止',
      departmentId: r.department_id ? String(r.department_id) : null,
      dataOrigin: String(r.data_origin || 'live_business') as 'live_business' | 'seed_demo',
      createdBy: String(r.created_by || 'system'), updatedAt: String(r.updated_at || ''),
    };
  }
}
