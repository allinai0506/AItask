import crypto from 'node:crypto';
import {
  KnowledgeBucket,
  KnowledgeBusinessProfile,
  KnowledgeDocTemplate,
  KnowledgeDocument,
  KnowledgeDocumentChunk,
  KnowledgeOverview,
  KnowledgeProfileKind,
  KnowledgeReviewRule,
  KnowledgeRuleScenario,
  KnowledgeRuleSeverity,
  KnowledgeSearchHit,
  KnowledgeTemplateDocType,
  KnowledgeTemplateSlot,
  KnowledgeTemplateSlotPreview,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { EnterpriseLLMClient } from '../llm/llmClient';

export const VALID_PROFILE_KINDS: KnowledgeProfileKind[] = ['客户', '供应商', '项目', '合同', '公司家底'];
export const VALID_BUCKETS: KnowledgeBucket[] = [
  '制度与红线',
  '公司家底与业绩',
  '优秀范本与片段',
  '项目过程文件',
];
export const VALID_RULE_SCENARIOS: KnowledgeRuleScenario[] = [
  '采购合同',
  '销售合同',
  'EPC工程合同',
  '招标文件核查',
  '标书合规检查',
  '通用文书',
];
export const VALID_RULE_SEVERITIES: KnowledgeRuleSeverity[] = ['红线必拦', '高风险提示', '建议优化'];
export const VALID_TEMPLATE_DOC_TYPES: KnowledgeTemplateDocType[] = [
  '投标文件',
  '招标文件',
  '标准合同',
  '项目周报',
  '专项汇报',
];

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function makeShortId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export function normalizeStringList(input: unknown): string[] {
  if (Array.isArray(input)) {
    return Array.from(
      new Set(
        input
          .map((item) => String(item ?? '').trim())
          .filter(Boolean)
          .slice(0, 40)
      )
    );
  }
  if (typeof input === 'string') {
    return Array.from(
      new Set(
        input
          .split(/[,，、;\n]+/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 40)
      )
    );
  }
  return [];
}

export function normalizeAttributes(input: unknown): Record<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const result: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(input as Record<string, unknown>)) {
    const key = String(rawKey).trim().slice(0, 60);
    const val = String(rawVal ?? '').trim().slice(0, 300);
    if (key && val) {
      result[key] = val;
    }
  }
  return result;
}

/**
 * Clause-aware and CSV-row-aware document chunker:
 * - CSV / tabular ledgers keep each row paired with column headers (zero hallucination lookup)
 * - Policies & contracts split along Chinese legal articles ("第X条") or chapter headings without slicing clauses in half
 */
export function chunkKnowledgeDocument(rawContent: string, format: string): KnowledgeDocumentChunk[] {
  const normalized = rawContent.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  if (format.toLowerCase() === 'csv') {
    const lines = normalized
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length >= 2) {
      const headers = parseCsvLine(lines[0]);
      const chunks: KnowledgeDocumentChunk[] = [];
      for (let i = 1; i < lines.length && chunks.length < 200; i++) {
        const cols = parseCsvLine(lines[i]);
        const pairs = headers
          .map((h, idx) => `${h || `列${idx + 1}`}: ${(cols[idx] || '').trim()}`)
          .filter((pair) => !pair.endsWith(': '));
        if (pairs.length > 0) {
          chunks.push({
            index: chunks.length + 1,
            heading: `数据行 #${i}`,
            content: pairs.join(' | '),
          });
        }
      }
      if (chunks.length > 0) return chunks;
    }
  }

  // Split by legal article / chapter / markdown heading boundaries
  const headingPattern = /^(#{1,3}\s+.+|第[一二三四五六七八九十百千万0-9]+[条章节款].*|[一二三四五六七八九十]+[、.].+)$/;
  const lines = normalized.split('\n');
  const sections: { heading: string; lines: string[] }[] = [];
  let current: { heading: string; lines: string[] } | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (headingPattern.test(line)) {
      if (current && current.lines.length > 0) {
        sections.push(current);
      }
      current = { heading: line.replace(/^#{1,3}\s+/, '').slice(0, 80), lines: [line] };
    } else if (!current) {
      current = { heading: '正文摘要', lines: [line] };
    } else {
      current.lines.push(line);
    }
  }
  if (current && current.lines.length > 0) {
    sections.push(current);
  }

  if (sections.length > 1) {
    return sections.slice(0, 120).map((sec, idx) => ({
      index: idx + 1,
      heading: sec.heading,
      content: sec.lines.join('\n').slice(0, 1500),
    }));
  }

  // Fallback paragraph grouping (~600 chars per semantic paragraph block)
  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const chunks: KnowledgeDocumentChunk[] = [];
  let buffer = '';
  for (const para of paragraphs) {
    if (buffer && buffer.length + para.length > 650) {
      chunks.push({
        index: chunks.length + 1,
        heading: `段落 #${chunks.length + 1}`,
        content: buffer.trim(),
      });
      buffer = para;
    } else {
      buffer = buffer ? `${buffer}\n\n${para}` : para;
    }
  }
  if (buffer.trim()) {
    chunks.push({
      index: chunks.length + 1,
      heading: `段落 #${chunks.length + 1}`,
      content: buffer.trim(),
    });
  }
  return chunks.slice(0, 120);
}

export function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if ((ch === ',' || ch === '\t') && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function tokenizeQuery(query: string): string[] {
  const cleaned = query
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9.%+-]+/g, ' ')
    .trim();
  if (!cleaned) return [];
  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  const tokens = new Set<string>();
  for (const t of rawTokens) {
    tokens.add(t);
    // Also add 2-char CJK bigrams for Chinese phrases without spaces
    if (/^[\u4e00-\u9fa5]{3,}$/.test(t)) {
      for (let i = 0; i < t.length - 1; i++) {
        tokens.add(t.slice(i, i + 2));
      }
    }
  }
  return Array.from(tokens);
}

export class KnowledgeHubService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly llm: EnterpriseLLMClient
  ) {}

  private canAccessDepartment(
    departmentId: string | null,
    scope: { isEnterpriseScope: boolean; userDepartmentId: string }
  ): boolean {
    if (!departmentId) return true;
    if (scope.isEnterpriseScope) return true;
    return departmentId === scope.userDepartmentId;
  }

  // ==================== 1. BUSINESS PROFILES & ALIASES ====================

  public listProfiles(
    scope: { isEnterpriseScope: boolean; userDepartmentId: string },
    filters?: { kind?: KnowledgeProfileKind; includeInactive?: boolean }
  ): KnowledgeBusinessProfile[] {
    const rows = this.db.db
      .prepare('SELECT * FROM knowledge_business_profiles ORDER BY updated_at DESC, id ASC')
      .all() as Record<string, unknown>[];

    return rows
      .map((r) => this.mapProfileRow(r))
      .filter((p) => this.canAccessDepartment(p.departmentId, scope))
      .filter((p) => (filters?.kind ? p.kind === filters.kind : true))
      .filter((p) => (filters?.includeInactive ? true : p.status === '现行有效'));
  }

  public getProfileById(id: string): KnowledgeBusinessProfile | null {
    const row = this.db.db
      .prepare('SELECT * FROM knowledge_business_profiles WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapProfileRow(row) : null;
  }

  public createProfile(input: {
    kind: KnowledgeProfileKind;
    name: string;
    aliases: string[];
    summary: string;
    attributes: Record<string, string>;
    pitfalls: string;
    departmentId: string | null;
    createdBy: string;
  }): KnowledgeBusinessProfile {
    const id = makeShortId('KBP');
    const ts = nowTimestamp();
    this.db.db
      .prepare(
        `INSERT INTO knowledge_business_profiles (
          id, kind, name, aliases_json, summary, attributes_json, pitfalls,
          department_id, status, data_origin, created_by, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '现行有效', 'live_business', ?, ?)`
      )
      .run(
        id,
        input.kind,
        input.name.trim(),
        JSON.stringify(normalizeStringList(input.aliases)),
        input.summary.trim(),
        JSON.stringify(normalizeAttributes(input.attributes)),
        input.pitfalls.trim(),
        input.departmentId,
        input.createdBy,
        ts
      );
    return this.getProfileById(id)!;
  }

  public updateProfile(
    id: string,
    patch: Partial<{
      kind: KnowledgeProfileKind;
      name: string;
      aliases: string[];
      summary: string;
      attributes: Record<string, string>;
      pitfalls: string;
      status: '现行有效' | '已停用';
      departmentId: string | null;
    }>
  ): KnowledgeBusinessProfile | null {
    const existing = this.getProfileById(id);
    if (!existing) return null;
    const next: KnowledgeBusinessProfile = {
      ...existing,
      kind: patch.kind ?? existing.kind,
      name: patch.name !== undefined ? patch.name.trim() : existing.name,
      aliases: patch.aliases !== undefined ? normalizeStringList(patch.aliases) : existing.aliases,
      summary: patch.summary !== undefined ? patch.summary.trim() : existing.summary,
      attributes: patch.attributes !== undefined ? normalizeAttributes(patch.attributes) : existing.attributes,
      pitfalls: patch.pitfalls !== undefined ? patch.pitfalls.trim() : existing.pitfalls,
      status: patch.status ?? existing.status,
      departmentId: patch.departmentId !== undefined ? patch.departmentId : existing.departmentId,
      updatedAt: nowTimestamp(),
    };
    this.db.db
      .prepare(
        `UPDATE knowledge_business_profiles
         SET kind = ?, name = ?, aliases_json = ?, summary = ?, attributes_json = ?,
             pitfalls = ?, status = ?, department_id = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        next.kind,
        next.name,
        JSON.stringify(next.aliases),
        next.summary,
        JSON.stringify(next.attributes),
        next.pitfalls,
        next.status,
        next.departmentId,
        next.updatedAt,
        id
      );
    return this.getProfileById(id);
  }

  public deleteProfile(id: string): boolean {
    const res = this.db.db.prepare('DELETE FROM knowledge_business_profiles WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  public importProfilesFromCsv(params: {
    csvText: string;
    defaultKind: KnowledgeProfileKind;
    departmentId: string | null;
    createdBy: string;
  }): { imported: KnowledgeBusinessProfile[]; skippedRows: number } {
    const lines = params.csvText
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) {
      return { imported: [], skippedRows: 0 };
    }
    const headers = parseCsvLine(lines[0]).map((h) => h.trim());
    const nameIdx = headers.findIndex((h) => /名称|姓名|客户|供应商|项目|合同|标题|name/i.test(h));
    const kindIdx = headers.findIndex((h) => /类型|分类|对象|kind/i.test(h));
    const aliasIdx = headers.findIndex((h) => /别名|简称|编码|alias|code/i.test(h));
    const summaryIdx = headers.findIndex((h) => /摘要|说明|简介|概况|summary/i.test(h));
    const pitfallIdx = headers.findIndex((h) => /雷点|风险|注意|备注|pitfall/i.test(h));

    const effectiveNameIdx = nameIdx >= 0 ? nameIdx : 0;
    const imported: KnowledgeBusinessProfile[] = [];
    let skippedRows = 0;

    for (let i = 1; i < lines.length && imported.length < 100; i++) {
      const cols = parseCsvLine(lines[i]);
      const name = (cols[effectiveNameIdx] || '').trim();
      if (!name) {
        skippedRows++;
        continue;
      }
      const rawKind = kindIdx >= 0 ? (cols[kindIdx] || '').trim() : '';
      const kind = VALID_PROFILE_KINDS.includes(rawKind as KnowledgeProfileKind)
        ? (rawKind as KnowledgeProfileKind)
        : params.defaultKind;
      const aliases = aliasIdx >= 0 ? normalizeStringList(cols[aliasIdx] || '') : [];
      const summary = summaryIdx >= 0 ? (cols[summaryIdx] || '').trim() : '';
      const pitfalls = pitfallIdx >= 0 ? (cols[pitfallIdx] || '').trim() : '';

      const attrs: Record<string, string> = {};
      headers.forEach((h, idx) => {
        if (
          idx === effectiveNameIdx ||
          idx === kindIdx ||
          idx === aliasIdx ||
          idx === summaryIdx ||
          idx === pitfallIdx
        ) {
          return;
        }
        const val = (cols[idx] || '').trim();
        if (h && val) attrs[h] = val;
      });

      const created = this.createProfile({
        kind,
        name,
        aliases,
        summary: summary || `${kind}台账导入档案`,
        attributes: attrs,
        pitfalls,
        departmentId: params.departmentId,
        createdBy: params.createdBy,
      });
      imported.push(created);
    }

    return { imported, skippedRows };
  }

  public resolveAlias(
    text: string,
    scope: { isEnterpriseScope: boolean; userDepartmentId: string }
  ): {
    query: string;
    matches: Array<{ profile: KnowledgeBusinessProfile; matchedAlias: string; matchType: 'exact' | 'contains' }>;
  } {
    const q = text.trim();
    const qLower = q.toLowerCase();
    if (!qLower) return { query: q, matches: [] };
    const profiles = this.listProfiles(scope, { includeInactive: false });
    const matches: Array<{
      profile: KnowledgeBusinessProfile;
      matchedAlias: string;
      matchType: 'exact' | 'contains';
    }> = [];

    for (const profile of profiles) {
      const candidates = [profile.name, ...profile.aliases];
      let matched: { term: string; type: 'exact' | 'contains' } | null = null;
      for (const cand of candidates) {
        const cLower = cand.toLowerCase();
        if (!cLower) continue;
        if (cLower === qLower) {
          matched = { term: cand, type: 'exact' };
          break;
        }
        if (cLower.includes(qLower) || qLower.includes(cLower)) {
          matched = { term: cand, type: 'contains' };
        }
      }
      if (matched) {
        matches.push({ profile, matchedAlias: matched.term, matchType: matched.type });
      }
    }

    matches.sort((a, b) => (a.matchType === 'exact' ? -1 : 1) - (b.matchType === 'exact' ? -1 : 1));
    return { query: q, matches };
  }

  // ==================== 2. 4-BUCKET KNOWLEDGE DOCUMENTS ====================

  public listDocuments(
    scope: { isEnterpriseScope: boolean; userDepartmentId: string },
    filters?: { bucket?: KnowledgeBucket; includeObsolete?: boolean }
  ): KnowledgeDocument[] {
    const rows = this.db.db
      .prepare('SELECT * FROM knowledge_documents ORDER BY updated_at DESC, id ASC')
      .all() as Record<string, unknown>[];

    return rows
      .map((r) => this.mapDocumentRow(r))
      .filter((d) => this.canAccessDepartment(d.departmentId, scope))
      .filter((d) => (filters?.bucket ? d.bucket === filters.bucket : true))
      .filter((d) => (filters?.includeObsolete ? true : d.status === '现行有效'));
  }

  public getDocumentById(id: string): KnowledgeDocument | null {
    const row = this.db.db
      .prepare('SELECT * FROM knowledge_documents WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapDocumentRow(row) : null;
  }

  public createDocument(input: {
    bucket: KnowledgeBucket;
    title: string;
    version: string;
    status?: '现行有效' | '已废止';
    departmentId: string | null;
    fileName: string;
    format: string;
    rawContent: string;
    tags: string[];
    effectiveDate: string;
    createdBy: string;
  }): KnowledgeDocument {
    const id = makeShortId('KBD');
    const ts = nowTimestamp();
    const chunks = chunkKnowledgeDocument(input.rawContent, input.format);
    this.db.db
      .prepare(
        `INSERT INTO knowledge_documents (
          id, bucket, title, version, status, department_id, file_name, format,
          raw_content, chunks_json, tags_json, effective_date, data_origin, created_by, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'live_business', ?, ?)`
      )
      .run(
        id,
        input.bucket,
        input.title.trim(),
        (input.version || 'v1.0').trim(),
        input.status || '现行有效',
        input.departmentId,
        input.fileName,
        input.format,
        input.rawContent,
        JSON.stringify(chunks),
        JSON.stringify(normalizeStringList(input.tags)),
        input.effectiveDate || ts.slice(0, 10),
        input.createdBy,
        ts
      );
    return this.getDocumentById(id)!;
  }

  public updateDocument(
    id: string,
    patch: Partial<{
      bucket: KnowledgeBucket;
      title: string;
      version: string;
      status: '现行有效' | '已废止';
      departmentId: string | null;
      rawContent: string;
      tags: string[];
      effectiveDate: string;
    }>
  ): KnowledgeDocument | null {
    const existing = this.getDocumentById(id);
    if (!existing) return null;
    const nextContent = patch.rawContent !== undefined ? patch.rawContent : existing.rawContent;
    const nextChunks =
      patch.rawContent !== undefined ? chunkKnowledgeDocument(nextContent, existing.format) : existing.chunks;
    const next: KnowledgeDocument = {
      ...existing,
      bucket: patch.bucket ?? existing.bucket,
      title: patch.title !== undefined ? patch.title.trim() : existing.title,
      version: patch.version !== undefined ? patch.version.trim() : existing.version,
      status: patch.status ?? existing.status,
      departmentId: patch.departmentId !== undefined ? patch.departmentId : existing.departmentId,
      rawContent: nextContent,
      chunks: nextChunks,
      tags: patch.tags !== undefined ? normalizeStringList(patch.tags) : existing.tags,
      effectiveDate: patch.effectiveDate !== undefined ? patch.effectiveDate : existing.effectiveDate,
      updatedAt: nowTimestamp(),
    };
    this.db.db
      .prepare(
        `UPDATE knowledge_documents
         SET bucket = ?, title = ?, version = ?, status = ?, department_id = ?,
             raw_content = ?, chunks_json = ?, tags_json = ?, effective_date = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        next.bucket,
        next.title,
        next.version,
        next.status,
        next.departmentId,
        next.rawContent,
        JSON.stringify(next.chunks),
        JSON.stringify(next.tags),
        next.effectiveDate,
        next.updatedAt,
        id
      );
    return this.getDocumentById(id);
  }

  public deleteDocument(id: string): boolean {
    const res = this.db.db.prepare('DELETE FROM knowledge_documents WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  // ==================== 3. NATURAL-LANGUAGE REVIEW RULES ====================

  public listRules(
    scope: { isEnterpriseScope: boolean; userDepartmentId: string },
    filters?: { scenario?: KnowledgeRuleScenario; includeInactive?: boolean }
  ): KnowledgeReviewRule[] {
    const rows = this.db.db
      .prepare('SELECT * FROM knowledge_review_rules ORDER BY updated_at DESC, id ASC')
      .all() as Record<string, unknown>[];

    return rows
      .map((r) => this.mapRuleRow(r))
      .filter((r) => this.canAccessDepartment(r.departmentId, scope))
      .filter((r) => (filters?.scenario ? r.scenario === filters.scenario : true))
      .filter((r) => (filters?.includeInactive ? true : r.status !== '已停用'));
  }

  public getRuleById(id: string): KnowledgeReviewRule | null {
    const row = this.db.db
      .prepare('SELECT * FROM knowledge_review_rules WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapRuleRow(row) : null;
  }

  public createRule(input: {
    title: string;
    scenario: KnowledgeRuleScenario;
    severity: KnowledgeRuleSeverity;
    checkCriteria: string;
    suggestedClause: string;
    policyRef: string;
    sourceDocId?: string | null;
    status?: '已启用' | '草稿待审' | '已停用';
    departmentId: string | null;
    createdBy: string;
  }): KnowledgeReviewRule {
    const id = makeShortId('KBR');
    const ts = nowTimestamp();
    this.db.db
      .prepare(
        `INSERT INTO knowledge_review_rules (
          id, title, scenario, severity, check_criteria, suggested_clause, policy_ref,
          source_doc_id, status, hit_count, department_id, data_origin, created_by, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'live_business', ?, ?)`
      )
      .run(
        id,
        input.title.trim(),
        input.scenario,
        input.severity,
        input.checkCriteria.trim(),
        input.suggestedClause.trim(),
        input.policyRef.trim(),
        input.sourceDocId ?? null,
        input.status || '已启用',
        input.departmentId,
        input.createdBy,
        ts
      );
    return this.getRuleById(id)!;
  }

  public updateRule(
    id: string,
    patch: Partial<{
      title: string;
      scenario: KnowledgeRuleScenario;
      severity: KnowledgeRuleSeverity;
      checkCriteria: string;
      suggestedClause: string;
      policyRef: string;
      status: '已启用' | '草稿待审' | '已停用';
    }>
  ): KnowledgeReviewRule | null {
    const existing = this.getRuleById(id);
    if (!existing) return null;
    const next: KnowledgeReviewRule = {
      ...existing,
      title: patch.title !== undefined ? patch.title.trim() : existing.title,
      scenario: patch.scenario ?? existing.scenario,
      severity: patch.severity ?? existing.severity,
      checkCriteria: patch.checkCriteria !== undefined ? patch.checkCriteria.trim() : existing.checkCriteria,
      suggestedClause: patch.suggestedClause !== undefined ? patch.suggestedClause.trim() : existing.suggestedClause,
      policyRef: patch.policyRef !== undefined ? patch.policyRef.trim() : existing.policyRef,
      status: patch.status ?? existing.status,
      updatedAt: nowTimestamp(),
    };
    this.db.db
      .prepare(
        `UPDATE knowledge_review_rules
         SET title = ?, scenario = ?, severity = ?, check_criteria = ?, suggested_clause = ?,
             policy_ref = ?, status = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        next.title,
        next.scenario,
        next.severity,
        next.checkCriteria,
        next.suggestedClause,
        next.policyRef,
        next.status,
        next.updatedAt,
        id
      );
    return this.getRuleById(id);
  }

  public deleteRule(id: string): boolean {
    const res = this.db.db.prepare('DELETE FROM knowledge_review_rules WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  /**
   * Cold-start rule reverse-engineering from historical redlined contracts / policies.
   * Strictly Fail-Closed: throws LLMConfigurationError (503) if no real LLM key is configured.
   */
  public async distillRulesFromText(params: {
    sourceTitle: string;
    content: string;
    scenario: KnowledgeRuleScenario;
    departmentId: string | null;
    createdBy: string;
  }): Promise<{ createdRules: KnowledgeReviewRule[]; model: string }> {
    const llmResult = await this.llm.generateJson<{
      rules: Array<{
        title: string;
        severity: KnowledgeRuleSeverity;
        checkCriteria: string;
        suggestedClause: string;
        policyRef: string;
      }>;
    }>({
      systemInstruction: `你是企业资深法务与招投标合规专家。请从用户提供的历史批注合同或企业制度文本中，反推提炼出 2~5 条可直接用于日常合规审查的自然语言规则清单。
严格要求：
1. 只能提炼原文中明确体现的风控要求，严禁编造原文不存在的金额比例或条款。
2. severity 仅允许取值：「红线必拦」「高风险提示」「建议优化」。
3. 输出严格 JSON：{ "rules": [{ "title": "...", "severity": "...", "checkCriteria": "...", "suggestedClause": "...", "policyRef": "..." }] }。`,
      userPrompt: `适用场景：${params.scenario}\n参考文档：${params.sourceTitle}\n\n正文内容：\n${params.content.slice(0, 12000)}`,
    });

    const rawRules = Array.isArray(llmResult.data?.rules) ? llmResult.data.rules : [];
    const createdRules: KnowledgeReviewRule[] = [];
    for (const r of rawRules.slice(0, 6)) {
      if (!r?.title?.trim() || !r?.checkCriteria?.trim()) continue;
      const severity = VALID_RULE_SEVERITIES.includes(r.severity) ? r.severity : '高风险提示';
      const saved = this.createRule({
        title: r.title.trim(),
        scenario: params.scenario,
        severity,
        checkCriteria: r.checkCriteria.trim(),
        suggestedClause: (r.suggestedClause || '').trim(),
        policyRef: (r.policyRef || params.sourceTitle).trim(),
        status: '草稿待审',
        departmentId: params.departmentId,
        createdBy: params.createdBy,
      });
      createdRules.push(saved);
    }

    return { createdRules, model: llmResult.model };
  }

  // ==================== 4. DOCUMENT TEMPLATES & ZERO-HALLUCINATION SLOTS ====================

  public listTemplates(
    scope: { isEnterpriseScope: boolean; userDepartmentId: string },
    filters?: { docType?: KnowledgeTemplateDocType; includeObsolete?: boolean }
  ): KnowledgeDocTemplate[] {
    const rows = this.db.db
      .prepare('SELECT * FROM knowledge_doc_templates ORDER BY updated_at DESC, id ASC')
      .all() as Record<string, unknown>[];

    return rows
      .map((r) => this.mapTemplateRow(r))
      .filter((t) => this.canAccessDepartment(t.departmentId, scope))
      .filter((t) => (filters?.docType ? t.docType === filters.docType : true))
      .filter((t) => (filters?.includeObsolete ? true : t.status === '现行有效'));
  }

  public getTemplateById(id: string): KnowledgeDocTemplate | null {
    const row = this.db.db
      .prepare('SELECT * FROM knowledge_doc_templates WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapTemplateRow(row) : null;
  }

  public createTemplate(input: {
    name: string;
    docType: KnowledgeTemplateDocType;
    description: string;
    skeletonContent: string;
    slots: KnowledgeTemplateSlot[];
    version?: string;
    departmentId: string | null;
    createdBy: string;
  }): KnowledgeDocTemplate {
    const id = makeShortId('KBT');
    const ts = nowTimestamp();
    this.db.db
      .prepare(
        `INSERT INTO knowledge_doc_templates (
          id, name, doc_type, description, skeleton_content, slots_json,
          version, status, department_id, data_origin, created_by, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, '现行有效', ?, 'live_business', ?, ?)`
      )
      .run(
        id,
        input.name.trim(),
        input.docType,
        input.description.trim(),
        input.skeletonContent,
        JSON.stringify(input.slots),
        (input.version || 'v1.0').trim(),
        input.departmentId,
        input.createdBy,
        ts
      );
    return this.getTemplateById(id)!;
  }

  public updateTemplate(
    id: string,
    patch: Partial<{
      name: string;
      docType: KnowledgeTemplateDocType;
      description: string;
      skeletonContent: string;
      slots: KnowledgeTemplateSlot[];
      version: string;
      status: '现行有效' | '已废止';
    }>
  ): KnowledgeDocTemplate | null {
    const existing = this.getTemplateById(id);
    if (!existing) return null;
    const next: KnowledgeDocTemplate = {
      ...existing,
      name: patch.name !== undefined ? patch.name.trim() : existing.name,
      docType: patch.docType ?? existing.docType,
      description: patch.description !== undefined ? patch.description.trim() : existing.description,
      skeletonContent: patch.skeletonContent !== undefined ? patch.skeletonContent : existing.skeletonContent,
      slots: patch.slots !== undefined ? patch.slots : existing.slots,
      version: patch.version !== undefined ? patch.version.trim() : existing.version,
      status: patch.status ?? existing.status,
      updatedAt: nowTimestamp(),
    };
    this.db.db
      .prepare(
        `UPDATE knowledge_doc_templates
         SET name = ?, doc_type = ?, description = ?, skeleton_content = ?,
             slots_json = ?, version = ?, status = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        next.name,
        next.docType,
        next.description,
        next.skeletonContent,
        JSON.stringify(next.slots),
        next.version,
        next.status,
        next.updatedAt,
        id
      );
    return this.getTemplateById(id);
  }

  public deleteTemplate(id: string): boolean {
    const res = this.db.db.prepare('DELETE FROM knowledge_doc_templates WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  /**
   * Deterministic zero-hallucination slot filling preview:
   * - `fact_profile` slots pull exact structured data from `knowledge_business_profiles`
   * - `knowledge_bucket` slots pull ONLY `现行有效` chunks from the target bucket
   * - `manual_input` uses user-supplied context value
   * - `llm_generate` marks the exact prompt slot and bound rules/context for Phase 2 AI generation
   */
  public previewTemplateSlots(params: {
    template: KnowledgeDocTemplate;
    scope: { isEnterpriseScope: boolean; userDepartmentId: string };
    projectTitle?: string;
    targetProfileId?: string;
  }): {
    renderedDocument: string;
    slots: KnowledgeTemplateSlotPreview[];
  } {
    const profiles = this.listProfiles(params.scope, { includeInactive: false });
    const targetProfile = params.targetProfileId
      ? profiles.find((p) => p.id === params.targetProfileId) || null
      : null;

    const previews: KnowledgeTemplateSlotPreview[] = [];
    let rendered = params.template.skeletonContent;

    for (const slot of params.template.slots) {
      let filledContent = '';
      let provenance = '';
      let zeroHallucination = true;

      if (slot.sourceType === 'manual_input') {
        filledContent = (params.projectTitle || '').trim() || `【待填写：${slot.label}】`;
        provenance = '人工输入项';
      } else if (slot.sourceType === 'fact_profile') {
        const matched =
          targetProfile && (!slot.profileKind || targetProfile.kind === slot.profileKind)
            ? [targetProfile]
            : profiles.filter((p) => (slot.profileKind ? p.kind === slot.profileKind : true)).slice(0, 3);

        if (matched.length === 0) {
          filledContent = `【暂无现行有效的「${slot.profileKind || '业务'}」档案记录，请先在业务档案中维护】`;
          provenance = '结构化台账直取（当前为空）';
        } else {
          filledContent = matched
            .map((p) => {
              const attrText = Object.entries(p.attributes)
                .map(([k, v]) => `${k}：${v}`)
                .join('；');
              const pitfallLine = p.pitfalls ? `\n  风险提醒：${p.pitfalls}` : '';
              return `- **${p.name}**：${p.summary}${attrText ? `（${attrText}）` : ''}${pitfallLine}`;
            })
            .join('\n');
          provenance = `真实档案卡直填（${matched.map((m) => m.name).join('、')}）`;
        }
      } else if (slot.sourceType === 'knowledge_bucket') {
        const docs = this.listDocuments(params.scope, {
          bucket: slot.bucket,
          includeObsolete: false,
        });
        const hintTokens = tokenizeQuery(slot.queryHint || slot.label);
        const pickedChunks: Array<{ doc: KnowledgeDocument; chunk: KnowledgeDocumentChunk; score: number }> = [];

        for (const doc of docs) {
          for (const chunk of doc.chunks) {
            const hay = `${doc.title} ${chunk.heading} ${chunk.content}`.toLowerCase();
            const hits = hintTokens.filter((t) => hay.includes(t)).length;
            if (hintTokens.length === 0 || hits > 0) {
              pickedChunks.push({ doc, chunk, score: hits + 1 });
            }
          }
        }
        pickedChunks.sort((a, b) => b.score - a.score);
        const top = pickedChunks.slice(0, 3);
        if (top.length === 0) {
          filledContent = `【「${slot.bucket || '知识库'}」中暂未命中现行有效内容】`;
          provenance = `知识桶直取（${slot.bucket || '全部'} · 仅限现行有效）`;
        } else {
          filledContent = top.map((item) => item.chunk.content).join('\n\n');
          const refs = Array.from(new Set(top.map((t) => `《${t.doc.title}》${t.doc.version}`)));
          provenance = `现行有效文档直引（${refs.join('、')}）`;
        }
      } else {
        zeroHallucination = false;
        filledContent = `【智能起草区 · ${slot.label}】\n写作指令：${slot.instruction}`;
        provenance = '由大模型结合招标/合同原文与现行规则定向起草（需人工确认）';
      }

      previews.push({
        key: slot.key,
        label: slot.label,
        sourceType: slot.sourceType,
        filledContent,
        provenance,
        zeroHallucination,
      });

      rendered = rendered.split(`{{${slot.key}}}`).join(filledContent);
    }

    return { renderedDocument: rendered, slots: previews };
  }

  // ==================== 5. BUCKETED HYBRID SEARCH & OVERVIEW ====================

  public searchKnowledge(params: {
    query: string;
    scope: { isEnterpriseScope: boolean; userDepartmentId: string };
    bucket?: KnowledgeBucket;
    includeObsolete?: boolean;
  }): {
    query: string;
    expandedAliases: string[];
    includeObsolete: boolean;
    hits: KnowledgeSearchHit[];
  } {
    const q = params.query.trim();
    const includeObsolete = Boolean(params.includeObsolete);
    if (!q) {
      return { query: '', expandedAliases: [], includeObsolete, hits: [] };
    }

    // Step 1: Expand query with canonical names / aliases from business profiles
    const aliasResolution = this.resolveAlias(q, params.scope);
    const expandedTerms = new Set<string>(tokenizeQuery(q));
    const expandedAliases: string[] = [];
    for (const m of aliasResolution.matches.slice(0, 3)) {
      expandedAliases.push(`${m.matchedAlias} → ${m.profile.name}`);
      for (const t of tokenizeQuery(m.profile.name)) expandedTerms.add(t);
      for (const al of m.profile.aliases) {
        for (const t of tokenizeQuery(al)) expandedTerms.add(t);
      }
    }
    const tokens = Array.from(expandedTerms);
    const qLower = q.toLowerCase();
    const hits: KnowledgeSearchHit[] = [];

    // Step 2: Search documents with hard bucket & effective-status filter
    const docs = this.listDocuments(params.scope, {
      bucket: params.bucket,
      includeObsolete,
    });
    for (const doc of docs) {
      for (const chunk of doc.chunks) {
        const hay = `${doc.title} ${doc.tags.join(' ')} ${chunk.heading} ${chunk.content}`.toLowerCase();
        const matchedTerms = tokens.filter((t) => hay.includes(t));
        if (matchedTerms.length === 0) continue;
        let score = matchedTerms.length * 10;
        if (hay.includes(qLower)) score += 40;
        if (doc.status === '现行有效') score += 15;
        hits.push({
          kind: 'document_chunk',
          id: doc.id,
          title: doc.title,
          bucketOrCategory: doc.bucket,
          status: doc.status,
          version: doc.version,
          heading: chunk.heading,
          snippet: chunk.content.slice(0, 260),
          matchedTerms: matchedTerms.slice(0, 6),
          score,
        });
      }
    }

    // Step 3: Search business profiles (if no specific document-only bucket filter excludes them)
    if (!params.bucket) {
      const profiles = this.listProfiles(params.scope, { includeInactive: includeObsolete });
      for (const p of profiles) {
        const attrFlat = Object.entries(p.attributes)
          .map(([k, v]) => `${k}:${v}`)
          .join(' ');
        const hay = `${p.name} ${p.aliases.join(' ')} ${p.summary} ${attrFlat} ${p.pitfalls}`.toLowerCase();
        const matchedTerms = tokens.filter((t) => hay.includes(t));
        if (matchedTerms.length === 0) continue;
        let score = matchedTerms.length * 10;
        if (hay.includes(qLower)) score += 45;
        hits.push({
          kind: 'business_profile',
          id: p.id,
          title: p.name,
          bucketOrCategory: `业务档案 · ${p.kind}`,
          status: p.status,
          heading: p.aliases.length > 0 ? `别名：${p.aliases.join(' / ')}` : undefined,
          snippet: `${p.summary}${p.pitfalls ? `｜风险提醒：${p.pitfalls}` : ''}`.slice(0, 260),
          matchedTerms: matchedTerms.slice(0, 6),
          score,
        });
      }

      // Step 4: Search review rules
      const rules = this.listRules(params.scope, { includeInactive: includeObsolete });
      for (const r of rules) {
        const hay = `${r.title} ${r.scenario} ${r.checkCriteria} ${r.suggestedClause} ${r.policyRef}`.toLowerCase();
        const matchedTerms = tokens.filter((t) => hay.includes(t));
        if (matchedTerms.length === 0) continue;
        let score = matchedTerms.length * 10;
        if (hay.includes(qLower)) score += 35;
        hits.push({
          kind: 'review_rule',
          id: r.id,
          title: r.title,
          bucketOrCategory: `审查规则 · ${r.scenario}`,
          status: r.status,
          heading: `${r.severity}${r.policyRef ? ` · ${r.policyRef}` : ''}`,
          snippet: `${r.checkCriteria}${r.suggestedClause ? `｜改写建议：${r.suggestedClause}` : ''}`.slice(0, 260),
          matchedTerms: matchedTerms.slice(0, 6),
          score,
        });
      }
    }

    hits.sort((a, b) => b.score - a.score);
    return {
      query: q,
      expandedAliases,
      includeObsolete,
      hits: hits.slice(0, 30),
    };
  }

  public getOverview(scope: { isEnterpriseScope: boolean; userDepartmentId: string }): KnowledgeOverview {
    const allDocs = this.listDocuments(scope, { includeObsolete: true });
    const allProfiles = this.listProfiles(scope, { includeInactive: true });
    const allRules = this.listRules(scope, { includeInactive: true });
    const allTemplates = this.listTemplates(scope, { includeObsolete: true });

    const bucketCounts: Record<KnowledgeBucket, number> = {
      制度与红线: 0,
      公司家底与业绩: 0,
      优秀范本与片段: 0,
      项目过程文件: 0,
    };
    let activeDocumentCount = 0;
    let obsoleteDocumentCount = 0;
    for (const d of allDocs) {
      if (d.status === '现行有效') {
        activeDocumentCount++;
        bucketCounts[d.bucket] = (bucketCounts[d.bucket] || 0) + 1;
      } else {
        obsoleteDocumentCount++;
      }
    }

    const profileKindCounts: Record<KnowledgeProfileKind, number> = {
      客户: 0,
      供应商: 0,
      项目: 0,
      合同: 0,
      公司家底: 0,
    };
    let aliasCount = 0;
    const activeProfiles = allProfiles.filter((p) => p.status === '现行有效');
    for (const p of activeProfiles) {
      profileKindCounts[p.kind] = (profileKindCounts[p.kind] || 0) + 1;
      aliasCount += p.aliases.length;
    }

    return {
      activeDocumentCount,
      obsoleteDocumentCount,
      profileCount: activeProfiles.length,
      aliasCount,
      activeRuleCount: allRules.filter((r) => r.status === '已启用').length,
      draftRuleCount: allRules.filter((r) => r.status === '草稿待审').length,
      activeTemplateCount: allTemplates.filter((t) => t.status === '现行有效').length,
      bucketCounts,
      profileKindCounts,
    };
  }

  // ==================== ROW MAPPERS ====================

  private mapProfileRow(r: Record<string, unknown>): KnowledgeBusinessProfile {
    return {
      id: String(r.id),
      kind: String(r.kind) as KnowledgeProfileKind,
      name: String(r.name),
      aliases: safeJsonParse<string[]>(String(r.aliases_json || '[]'), []),
      summary: String(r.summary || ''),
      attributes: safeJsonParse<Record<string, string>>(String(r.attributes_json || '{}'), {}),
      pitfalls: String(r.pitfalls || ''),
      departmentId: r.department_id ? String(r.department_id) : null,
      status: String(r.status) as '现行有效' | '已停用',
      dataOrigin: (String(r.data_origin || 'live_business') as 'live_business' | 'seed_demo'),
      createdBy: String(r.created_by || 'system'),
      updatedAt: String(r.updated_at || ''),
    };
  }

  private mapDocumentRow(r: Record<string, unknown>): KnowledgeDocument {
    return {
      id: String(r.id),
      bucket: String(r.bucket) as KnowledgeBucket,
      title: String(r.title),
      version: String(r.version || 'v1.0'),
      status: String(r.status) as '现行有效' | '已废止',
      departmentId: r.department_id ? String(r.department_id) : null,
      fileName: String(r.file_name || ''),
      format: String(r.format || 'txt'),
      rawContent: String(r.raw_content || ''),
      chunks: safeJsonParse<KnowledgeDocumentChunk[]>(String(r.chunks_json || '[]'), []),
      tags: safeJsonParse<string[]>(String(r.tags_json || '[]'), []),
      effectiveDate: String(r.effective_date || ''),
      dataOrigin: (String(r.data_origin || 'live_business') as 'live_business' | 'seed_demo'),
      createdBy: String(r.created_by || 'system'),
      updatedAt: String(r.updated_at || ''),
    };
  }

  private mapRuleRow(r: Record<string, unknown>): KnowledgeReviewRule {
    return {
      id: String(r.id),
      title: String(r.title),
      scenario: String(r.scenario) as KnowledgeRuleScenario,
      severity: String(r.severity) as KnowledgeRuleSeverity,
      checkCriteria: String(r.check_criteria || ''),
      suggestedClause: String(r.suggested_clause || ''),
      policyRef: String(r.policy_ref || ''),
      sourceDocId: r.source_doc_id ? String(r.source_doc_id) : null,
      status: String(r.status) as '已启用' | '草稿待审' | '已停用',
      hitCount: Number(r.hit_count || 0),
      departmentId: r.department_id ? String(r.department_id) : null,
      dataOrigin: (String(r.data_origin || 'live_business') as 'live_business' | 'seed_demo'),
      createdBy: String(r.created_by || 'system'),
      updatedAt: String(r.updated_at || ''),
    };
  }

  private mapTemplateRow(r: Record<string, unknown>): KnowledgeDocTemplate {
    return {
      id: String(r.id),
      name: String(r.name),
      docType: String(r.doc_type) as KnowledgeTemplateDocType,
      description: String(r.description || ''),
      skeletonContent: String(r.skeleton_content || ''),
      slots: safeJsonParse<KnowledgeTemplateSlot[]>(String(r.slots_json || '[]'), []),
      version: String(r.version || 'v1.0'),
      status: String(r.status) as '现行有效' | '已废止',
      departmentId: r.department_id ? String(r.department_id) : null,
      dataOrigin: (String(r.data_origin || 'live_business') as 'live_business' | 'seed_demo'),
      createdBy: String(r.created_by || 'system'),
      updatedAt: String(r.updated_at || ''),
    };
  }
}
