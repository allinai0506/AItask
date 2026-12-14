import crypto from 'node:crypto';
import { ConfidentialityLevel } from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, SecurityService } from '../security/auditAndRbac';

export interface LayoutBlockInput {
  pageNum: number;
  bbox: [number, number, number, number];
  text: string;
}

export interface HybridRagChunk {
  id: string;
  docKey: string;
  title: string;
  version: string;
  sha256: string;
  status: 'active' | 'superseded';
  departmentId: string | null;
  confidentialityLevel: ConfidentialityLevel;
  parserEngine: string;
  pageNum: number;
  bbox: [number, number, number, number];
  chunkIndex: number;
  chunkText: string;
  createdBy: string;
  createdAt: string;
}

export interface HybridWideRow {
  id: string;
  docKey: string;
  docTitle: string;
  version: string;
  chunkId: string;
  entityType: string;
  entityName: string;
  metricKey: string;
  metricValue: number;
  unit: string;
  period: string;
  departmentId: string | null;
  confidentialityLevel: ConfidentialityLevel;
  sourcePage: number;
  bbox: [number, number, number, number];
  createdAt: string;
}

export interface HybridSearchHit {
  chunkId: string;
  docKey: string;
  title: string;
  version: string;
  sha256: string;
  pageNum: number;
  bbox: [number, number, number, number];
  snippet: string;
  bm25Score: number;
  vectorScore: number;
  rrfScore: number;
  confidentialityLevel: ConfidentialityLevel;
}

const CONFIDENTIALITY_RANK: Record<string, number> = {
  public: 0,
  confidential: 1,
  top_secret: 2,
};

const VECTOR_DIM = 64;

function tokenizeHybrid(text: string): string[] {
  const normalized = text.toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9.%_-]+/g, ' ').trim();
  const tokens: string[] = [];
  for (const seg of normalized.split(/\s+/)) {
    if (!seg) continue;
    if (/^[a-z0-9.%_-]+$/.test(seg)) {
      if (seg.length >= 2) tokens.push(seg);
    } else {
      // CJK bigrams + unigrams for accurate Chinese lexical BM25 & vector hashing
      const chars = Array.from(seg);
      for (let i = 0; i < chars.length; i += 1) {
        if (/[\u4e00-\u9fa5]/.test(chars[i])) tokens.push(chars[i]);
        if (i + 1 < chars.length) {
          tokens.push(chars[i] + chars[i + 1]);
        }
      }
    }
  }
  return tokens;
}

function buildDeterministicVector(tokens: string[]): number[] {
  const vec = new Array<number>(VECTOR_DIM).fill(0);
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i += 1) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % VECTOR_DIM;
    const sign = (h & 1) === 0 ? 1 : -1;
    vec[idx] += sign;
  }
  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
  if (norm > 1e-9) {
    for (let i = 0; i < vec.length; i += 1) {
      vec[i] = Number((vec[i] / norm).toFixed(4));
    }
  }
  return vec;
}

function cosineSim(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let dot = 0;
  for (let i = 0; i < n; i += 1) dot += a[i] * b[i];
  return Number(Math.max(0, dot).toFixed(4));
}

function extractWideEntitiesFromText(params: {
  docKey: string;
  docTitle: string;
  version: string;
  chunkId: string;
  text: string;
  departmentId: string | null;
  confidentialityLevel: ConfidentialityLevel;
  pageNum: number;
  bbox: [number, number, number, number];
  createdAt: string;
}): HybridWideRow[] {
  const rows: HybridWideRow[] = [];
  const patterns: Array<{
    metricKey: string;
    entityType: string;
    regex: RegExp;
    defaultUnit: string;
  }> = [
    {
      metricKey: 'contract_amount_wan',
      entityType: '合同金额',
      regex: /(?:合同总额|合同金额|采购金额|预算上限|审批阈值)[：:\s]*([0-9]+(?:\.[0-9]+)?)\s*(万元|万|元)?/g,
      defaultUnit: '万元',
    },
    {
      metricKey: 'sla_hours',
      entityType: 'SLA时效',
      regex: /(?:响应时效|SLA|交付周期|处理时限)[：:\s]*([0-9]+(?:\.[0-9]+)?)\s*(小时|天|工作日)/g,
      defaultUnit: '小时',
    },
    {
      metricKey: 'penalty_rate_pct',
      entityType: '违约比例',
      regex: /(?:违约金比例|扣款比例|质保金比例)[：:\s]*([0-9]+(?:\.[0-9]+)?)\s*(%)/g,
      defaultUnit: '%',
    },
  ];

  const periodMatch = params.text.match(/(20\d{2}\s*年?(?:Q[1-4]|\d{1,2}月)?)/);
  const period = periodMatch ? periodMatch[1].replace(/\s+/g, '') : '2026';

  for (const p of patterns) {
    let m: RegExpExecArray | null;
    while ((m = p.regex.exec(params.text)) !== null) {
      let num = Number(m[1]);
      if (!Number.isFinite(num)) continue;
      const rawUnit = m[2] || p.defaultUnit;
      let finalUnit = rawUnit;
      if (p.metricKey === 'contract_amount_wan' && rawUnit === '元') {
        num = Number((num / 10000).toFixed(4));
        finalUnit = '万元';
      } else if (p.metricKey === 'contract_amount_wan' && rawUnit === '万') {
        finalUnit = '万元';
      }
      rows.push({
        id: `WR-${crypto.randomBytes(4).toString('hex')}`,
        docKey: params.docKey,
        docTitle: params.docTitle,
        version: params.version,
        chunkId: params.chunkId,
        entityType: p.entityType,
        entityName: params.docTitle,
        metricKey: p.metricKey,
        metricValue: num,
        unit: finalUnit,
        period,
        departmentId: params.departmentId,
        confidentialityLevel: params.confidentialityLevel,
        sourcePage: params.pageNum,
        bbox: params.bbox,
        createdAt: params.createdAt,
      });
    }
  }
  return rows;
}

function parseBbox(raw: unknown): [number, number, number, number] {
  try {
    const arr = JSON.parse(String(raw || '[0,0,1000,1000]'));
    if (Array.isArray(arr) && arr.length === 4) {
      return [Number(arr[0]) || 0, Number(arr[1]) || 0, Number(arr[2]) || 1000, Number(arr[3]) || 1000];
    }
  } catch {
    // ignore
  }
  return [0, 0, 1000, 1000];
}

export class HybridRagService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService
  ) {}

  public ensureSeeded() {
    const count = Number(
      (
        this.db.db
          .prepare('SELECT COUNT(*) AS c FROM hybrid_rag_chunks')
          .get() as { c?: number } | undefined
      )?.c || 0
    );
    if (count > 0) return;

    const systemActor = { id: 'system', name: '系统内置初始化' };
    this.ingestDocumentInternal(
      {
        docKey: 'policy-procurement-approval',
        title: '集团采购审批分级与资金限额管理办法（2026 现行版）',
        version: 'v2.0',
        departmentId: null,
        confidentialityLevel: 'public',
        blocks: [
          {
            pageNum: 1,
            bbox: [60, 110, 940, 290],
            text: '第 1 条 审批阈值：单笔生产物资采购金额达到 50 万元及以上，须经部门负责人、财务总监与分管副总裁三级审批并留存比价证据。',
          },
          {
            pageNum: 2,
            bbox: [60, 150, 940, 340],
            text: '第 4 条 SLA 时效与质保条款：紧急备件采购响应时效：4 小时内必须完成询价与下单；质保金比例：5%，违约金比例：2%。',
          },
        ],
      },
      systemActor
    );

    this.ingestDocumentInternal(
      {
        docKey: 'contract-solar-epc-2026',
        title: '华东 20MW 分布式光伏 EPC 总包主合同（2026Q1）',
        version: 'v1.0',
        departmentId: null,
        confidentialityLevel: 'public',
        blocks: [
          {
            pageNum: 3,
            bbox: [72, 220, 928, 410],
            text: '2026Q1 光伏并网总包合同金额：185 万元，设备到货交付周期：15 天，逾期违约金比例：1.5%。',
          },
        ],
      },
      systemActor
    );

    this.ingestDocumentInternal(
      {
        docKey: 'contract-erp-upgrade-2026',
        title: '核心 ERP 与财务银企直连接口升级项目合同（2026Q2）',
        version: 'v1.0',
        departmentId: null,
        confidentialityLevel: 'confidential',
        blocks: [
          {
            pageNum: 2,
            bbox: [80, 180, 920, 360],
            text: '2026Q2 银企直连与金蝶集成合同金额：92 万元，故障响应时效：2 小时，需在变更前通过 HITL 人工确认卡审批。',
          },
        ],
      },
      systemActor
    );
  }

  public getOverview() {
    this.ensureSeeded();
    const activeChunks = Number(
      (
        this.db.db
          .prepare("SELECT COUNT(*) AS c FROM hybrid_rag_chunks WHERE status = 'active'")
          .get() as { c?: number } | undefined
      )?.c || 0
    );
    const supersededChunks = Number(
      (
        this.db.db
          .prepare("SELECT COUNT(*) AS c FROM hybrid_rag_chunks WHERE status = 'superseded'")
          .get() as { c?: number } | undefined
      )?.c || 0
    );
    const wideRowCount = Number(
      (
        this.db.db
          .prepare('SELECT COUNT(*) AS c FROM hybrid_rag_wide_rows')
          .get() as { c?: number } | undefined
      )?.c || 0
    );

    const docs = this.db.db
      .prepare(
        `SELECT doc_key, title, version, sha256, status, confidentiality_level, COUNT(*) AS chunk_count, MAX(created_at) AS updated_at
         FROM hybrid_rag_chunks
         GROUP BY doc_key, version, sha256, status
         ORDER BY updated_at DESC LIMIT 30`
      )
      .all() as Array<Record<string, unknown>>;

    return {
      engine: {
        parserCompat: 'IBM Docling + PaddleOCR-VL-1.6 (BBox 坐标协议兼容)',
        retrievalMode: 'BM25 + 向量余弦 + RRF 精排融合（SQL 权限前置过滤）',
        wideTableMode: '离线结构化宽表精确 SQL 聚合（替代重型 GraphRAG）',
        externalOcrService: process.env.DOCLING_OCR_ENDPOINT ? 'configured' : 'external_env_required',
        licenseCompliance: 'Apache 2.0 / MIT（严禁 PyMuPDF / ParadeDB AGPL）',
      },
      stats: {
        activeChunks,
        supersededChunks,
        wideRowCount,
      },
      documents: docs.map((d) => ({
        docKey: String(d.doc_key),
        title: String(d.title),
        version: String(d.version),
        sha256: String(d.sha256),
        status: String(d.status),
        confidentialityLevel: String(d.confidentiality_level || 'public'),
        chunkCount: Number(d.chunk_count || 0),
        updatedAt: String(d.updated_at || ''),
      })),
    };
  }

  public ingestDocument(
    params: {
      docKey: string;
      title: string;
      version?: string;
      content?: string;
      blocks?: LayoutBlockInput[];
      departmentId?: string | null;
      confidentialityLevel?: ConfidentialityLevel;
    },
    auth: AuthContext
  ) {
    this.ensureSeeded();
    const res = this.ingestDocumentInternal(params, { id: auth.user.id, name: auth.user.name });
    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '系统集成',
      entityType: 'System',
      entityId: res.docKey,
      action: res.deduplicated ? '混合检索文档 SHA-256 去重命中' : '混合检索文档入库与版本覆盖',
      result: '成功',
      detail: `${auth.user.name} 入库文档「${params.title}」(${res.docKey} ${res.version}, SHA-256=${res.sha256.slice(0, 12)}...)，新切片 ${res.insertedChunks} 条，旧切片标记 superseded ${res.supersededCount} 条，抽取宽表 ${res.extractedWideRows} 条。`,
    });
    return res;
  }

  private ingestDocumentInternal(
    params: {
      docKey: string;
      title: string;
      version?: string;
      content?: string;
      blocks?: LayoutBlockInput[];
      departmentId?: string | null;
      confidentialityLevel?: ConfidentialityLevel;
    },
    actor: { id: string; name: string }
  ): {
    docKey: string;
    version: string;
    sha256: string;
    deduplicated: boolean;
    supersededCount: number;
    insertedChunks: number;
    extractedWideRows: number;
    chunks: HybridRagChunk[];
  } {
    const docKey = String(params.docKey || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .slice(0, 80);
    if (!docKey) throw new Error('请提供文档唯一业务键 docKey（用于版本覆盖与防冲突）');
    const title = String(params.title || '').trim().slice(0, 160);
    if (!title) throw new Error('请提供文档标题');
    const version = String(params.version || 'v1.0').trim().slice(0, 32);
    const conf: ConfidentialityLevel =
      params.confidentialityLevel === 'confidential' || params.confidentialityLevel === 'top_secret'
        ? params.confidentialityLevel
        : 'public';
    const deptId = params.departmentId ? String(params.departmentId).trim() : null;

    const blocks: LayoutBlockInput[] =
      Array.isArray(params.blocks) && params.blocks.length > 0
        ? params.blocks
            .filter((b) => b && typeof b.text === 'string' && b.text.trim())
            .map((b, idx) => ({
              pageNum: Math.max(1, Number(b.pageNum) || 1),
              bbox:
                Array.isArray(b.bbox) && b.bbox.length === 4
                  ? [Number(b.bbox[0]) || 0, Number(b.bbox[1]) || 0, Number(b.bbox[2]) || 1000, Number(b.bbox[3]) || 1000]
                  : [60, 100 + idx * 180, 940, 260 + idx * 180],
              text: b.text.trim().slice(0, 4000),
            }))
        : String(params.content || '')
            .split(/\n{2,}/)
            .map((p) => p.trim())
            .filter(Boolean)
            .map((text, idx) => ({
              pageNum: Math.floor(idx / 3) + 1,
              bbox: [60, 80 + (idx % 3) * 280, 940, 320 + (idx % 3) * 280] as [number, number, number, number],
              text: text.slice(0, 4000),
            }));

    if (blocks.length === 0) {
      throw new Error('请提供文档正文内容 (content) 或带 BBox 坐标的版面切片 (blocks)');
    }

    const canonicalPayload = blocks.map((b) => `${b.pageNum}:${b.text}`).join('\n');
    const sha256 = crypto.createHash('sha256').update(canonicalPayload).digest('hex');

    // Exact SHA-256 deduplication check on active chunks of the same docKey
    const sameActive = this.db.db
      .prepare("SELECT COUNT(*) AS c FROM hybrid_rag_chunks WHERE doc_key = ? AND sha256 = ? AND status = 'active'")
      .get(docKey, sha256) as { c?: number } | undefined;
    if (Number(sameActive?.c || 0) > 0) {
      return {
        docKey,
        version,
        sha256,
        deduplicated: true,
        supersededCount: 0,
        insertedChunks: 0,
        extractedWideRows: 0,
        chunks: [],
      };
    }

    const ts = nowTimestamp();
    let supersededCount = 0;
    const inserted: HybridRagChunk[] = [];
    let extractedWideRows = 0;

    this.db.db.exec('BEGIN IMMEDIATE');
    try {
      const supRes = this.db.db
        .prepare("UPDATE hybrid_rag_chunks SET status = 'superseded' WHERE doc_key = ? AND status = 'active'")
        .run(docKey);
      supersededCount = Number(supRes.changes || 0);

      // Remove stale wide rows for old version of this docKey
      this.db.db.prepare('DELETE FROM hybrid_rag_wide_rows WHERE doc_key = ?').run(docKey);

      const insChunk = this.db.db.prepare(
        `INSERT INTO hybrid_rag_chunks
         (id, doc_key, title, version, sha256, status, department_id, confidentiality_level, parser_engine, page_num, bbox_json, chunk_index, chunk_text, tokens_json, vector_json, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, 'docling_bbox_compat', ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const insWide = this.db.db.prepare(
        `INSERT INTO hybrid_rag_wide_rows
         (id, doc_key, doc_title, version, chunk_id, entity_type, entity_name, metric_key, metric_value, unit, period, department_id, confidentiality_level, source_page, bbox_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (let i = 0; i < blocks.length; i += 1) {
        const blk = blocks[i];
        const chunkId = `CHK-${crypto.randomBytes(4).toString('hex')}`;
        const tokens = tokenizeHybrid(`${title} ${blk.text}`);
        const vector = buildDeterministicVector(tokens);

        insChunk.run(
          chunkId,
          docKey,
          title,
          version,
          sha256,
          deptId,
          conf,
          blk.pageNum,
          JSON.stringify(blk.bbox),
          i,
          blk.text,
          JSON.stringify(tokens),
          JSON.stringify(vector),
          actor.name,
          ts
        );

        inserted.push({
          id: chunkId,
          docKey,
          title,
          version,
          sha256,
          status: 'active',
          departmentId: deptId,
          confidentialityLevel: conf,
          parserEngine: 'docling_bbox_compat',
          pageNum: blk.pageNum,
          bbox: blk.bbox,
          chunkIndex: i,
          chunkText: blk.text,
          createdBy: actor.name,
          createdAt: ts,
        });

        const wideRows = extractWideEntitiesFromText({
          docKey,
          docTitle: title,
          version,
          chunkId,
          text: blk.text,
          departmentId: deptId,
          confidentialityLevel: conf,
          pageNum: blk.pageNum,
          bbox: blk.bbox,
          createdAt: ts,
        });
        for (const wr of wideRows) {
          insWide.run(
            wr.id,
            wr.docKey,
            wr.docTitle,
            wr.version,
            wr.chunkId,
            wr.entityType,
            wr.entityName,
            wr.metricKey,
            wr.metricValue,
            wr.unit,
            wr.period,
            wr.departmentId,
            wr.confidentialityLevel,
            wr.sourcePage,
            JSON.stringify(wr.bbox),
            wr.createdAt
          );
          extractedWideRows += 1;
        }
      }
      this.db.db.exec('COMMIT');
    } catch (err) {
      this.db.db.exec('ROLLBACK');
      throw err;
    }

    return {
      docKey,
      version,
      sha256,
      deduplicated: false,
      supersededCount,
      insertedChunks: inserted.length,
      extractedWideRows,
      chunks: inserted,
    };
  }

  public hybridSearch(
    params: { query: string; topK?: number },
    auth: AuthContext
  ): {
    query: string;
    supersededExcluded: true;
    totalAuthorizedCandidates: number;
    hits: HybridSearchHit[];
  } {
    this.ensureSeeded();
    const query = String(params.query || '').trim();
    if (!query) throw new Error('请输入检索关键词或问题');
    const topK = Math.max(1, Math.min(20, Number(params.topK) || 6));

    // Step 1: Strictly exclude superseded chunks AND pre-filter by RBAC department & confidentiality clearance
    const effective = this.security.resolveEffectiveDataAccess(auth);
    const callerClearanceRank = CONFIDENTIALITY_RANK[effective.maxConfidentialityLevel] ?? 0;

    const rows = this.db.db
      .prepare("SELECT * FROM hybrid_rag_chunks WHERE status = 'active' ORDER BY created_at DESC")
      .all() as Array<Record<string, unknown>>;

    const authorized = rows.filter((r) => {
      const docDept = r.department_id ? String(r.department_id) : null;
      if (docDept && !effective.isEnterprise && !effective.readDeptIds.has(docDept)) return false;
      const docRank = CONFIDENTIALITY_RANK[String(r.confidentiality_level || 'public')] ?? 0;
      return docRank <= callerClearanceRank;
    });

    const qTokens = tokenizeHybrid(query);
    const qSet = new Set(qTokens);
    const qVec = buildDeterministicVector(qTokens);

    // Compute BM25 + Vector cosine scores
    const docFreq = new Map<string, number>();
    const parsedDocs = authorized.map((r) => {
      let tokens: string[] = [];
      let vector: number[] = [];
      try {
        tokens = JSON.parse(String(r.tokens_json || '[]')) as string[];
        vector = JSON.parse(String(r.vector_json || '[]')) as number[];
      } catch {
        // ignore
      }
      const unique = new Set(tokens);
      for (const t of unique) {
        docFreq.set(t, (docFreq.get(t) || 0) + 1);
      }
      return { row: r, tokens, vector };
    });

    const N = Math.max(1, parsedDocs.length);
    const avgLen =
      parsedDocs.reduce((acc, d) => acc + d.tokens.length, 0) / N || 1;
    const k1 = 1.5;
    const b = 0.75;

    const scored = parsedDocs.map((d) => {
      const tfMap = new Map<string, number>();
      for (const tok of d.tokens) tfMap.set(tok, (tfMap.get(tok) || 0) + 1);
      let bm25 = 0;
      for (const qt of qSet) {
        const tf = tfMap.get(qt) || 0;
        if (tf === 0) continue;
        const df = docFreq.get(qt) || 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        bm25 += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * d.tokens.length) / avgLen)));
      }
      const vecSim = cosineSim(qVec, d.vector);
      return {
        row: d.row,
        bm25Score: Number(bm25.toFixed(4)),
        vectorScore: vecSim,
      };
    });

    // Reciprocal Rank Fusion (RRF, k = 60)
    const byBm25 = [...scored].sort((a, b) => b.bm25Score - a.bm25Score);
    const byVec = [...scored].sort((a, b) => b.vectorScore - a.vectorScore);
    const bm25Rank = new Map(byBm25.map((x, idx) => [String(x.row.id), idx + 1]));
    const vecRank = new Map(byVec.map((x, idx) => [String(x.row.id), idx + 1]));

    const hits: HybridSearchHit[] = scored
      .filter((s) => s.bm25Score > 0 || s.vectorScore > 0.12)
      .map((s) => {
        const id = String(s.row.id);
        const r1 = bm25Rank.get(id) || 999;
        const r2 = vecRank.get(id) || 999;
        const rrf = Number((1 / (60 + r1) + 1 / (60 + r2)).toFixed(6));
        return {
          chunkId: id,
          docKey: String(s.row.doc_key),
          title: String(s.row.title),
          version: String(s.row.version),
          sha256: String(s.row.sha256),
          pageNum: Number(s.row.page_num || 1),
          bbox: parseBbox(s.row.bbox_json),
          snippet: String(s.row.chunk_text || '').slice(0, 320),
          bm25Score: s.bm25Score,
          vectorScore: s.vectorScore,
          rrfScore: rrf,
          confidentialityLevel: String(s.row.confidentiality_level || 'public') as ConfidentialityLevel,
        };
      })
      .sort((a, b) => b.rrfScore - a.rrfScore)
      .slice(0, topK);

    return {
      query,
      supersededExcluded: true,
      totalAuthorizedCandidates: authorized.length,
      hits,
    };
  }

  public queryWideTable(
    params: { metricKey?: string; period?: string },
    auth: AuthContext
  ): {
    metricKey: string;
    rowCount: number;
    summary: { sum: number; avg: number; min: number; max: number; unit: string };
    rows: HybridWideRow[];
  } {
    this.ensureSeeded();
    const effective = this.security.resolveEffectiveDataAccess(auth);
    const callerClearanceRank = CONFIDENTIALITY_RANK[effective.maxConfidentialityLevel] ?? 0;

    const where: string[] = [];
    const binds: Array<string> = [];
    if (params.metricKey && params.metricKey.trim() && params.metricKey !== 'all') {
      where.push('metric_key = ?');
      binds.push(params.metricKey.trim());
    }
    if (params.period && params.period.trim()) {
      where.push('period LIKE ?');
      binds.push(`%${params.period.trim()}%`);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rawRows = this.db.db
      .prepare(`SELECT * FROM hybrid_rag_wide_rows ${whereSql} ORDER BY created_at DESC LIMIT 200`)
      .all(...binds) as Array<Record<string, unknown>>;

    const scoped: HybridWideRow[] = rawRows
      .filter((r) => {
        const docDept = r.department_id ? String(r.department_id) : null;
        if (docDept && !effective.isEnterprise && !effective.readDeptIds.has(docDept)) return false;
        const docRank = CONFIDENTIALITY_RANK[String(r.confidentiality_level || 'public')] ?? 0;
        return docRank <= callerClearanceRank;
      })
      .map((r) => ({
        id: String(r.id),
        docKey: String(r.doc_key),
        docTitle: String(r.doc_title),
        version: String(r.version),
        chunkId: String(r.chunk_id),
        entityType: String(r.entity_type),
        entityName: String(r.entity_name),
        metricKey: String(r.metric_key),
        metricValue: Number(r.metric_value || 0),
        unit: String(r.unit || ''),
        period: String(r.period || ''),
        departmentId: r.department_id ? String(r.department_id) : null,
        confidentialityLevel: String(r.confidentiality_level || 'public') as ConfidentialityLevel,
        sourcePage: Number(r.source_page || 1),
        bbox: parseBbox(r.bbox_json),
        createdAt: String(r.created_at || ''),
      }));

    const vals = scoped.map((r) => r.metricValue);
    const sum = vals.reduce((a, b) => a + b, 0);
    const avg = vals.length > 0 ? sum / vals.length : 0;
    const min = vals.length > 0 ? Math.min(...vals) : 0;
    const max = vals.length > 0 ? Math.max(...vals) : 0;

    return {
      metricKey: params.metricKey || 'all',
      rowCount: scoped.length,
      summary: {
        sum: Number(sum.toFixed(4)),
        avg: Number(avg.toFixed(4)),
        min: Number(min.toFixed(4)),
        max: Number(max.toFixed(4)),
        unit: scoped[0]?.unit || '',
      },
      rows: scoped,
    };
  }
}
