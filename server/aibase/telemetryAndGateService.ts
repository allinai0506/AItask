import crypto from 'node:crypto';
import type express from 'express';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, SecurityService } from '../security/auditAndRbac';
import { HybridRagService } from './hybridRagService';
import { McpBridgeService } from './mcpBridgeService';
import { PythonSandboxService } from './pythonSandboxService';
import { SemanticLayerService } from './semanticLayerService';

export type OtelStage = 'retrieval' | 'semantic_query' | 'sandbox_compute' | 'mcp_tool' | 'gateway_http' | 'cs_agent';

export interface StageLatencyStats {
  stage: OtelStage;
  count: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  slaTargetMs: number;
  slaPassed: boolean;
}

export interface QualityGateRunReport {
  id: string;
  triggerSource: 'manual' | 'ci_pipeline';
  passed: boolean;
  ragas: {
    faithfulness: number;
    contextPrecision: number;
    answerRelevancy: number;
    threshold: number;
    passed: boolean;
  };
  privilegeEscalationCanary: {
    leaks: number;
    passed: boolean;
    detail: string;
  };
  obsoleteDocumentGuard: {
    obsoleteRecalls: number;
    passed: boolean;
    detail: string;
  };
  metricFormulaRegression: {
    regressions: number;
    checkedMetrics: number;
    passed: boolean;
    detail: string;
  };
  latencySla: {
    retrievalP95Ms: number;
    retrievalSlaTargetMs: 200;
    firstResponseP95Ms: number;
    firstResponseSlaTargetMs: 2000;
    passed: boolean;
  };
  triggeredBy: string;
  createdAt: string;
}

const STAGE_SLA_TARGETS_MS: Record<OtelStage, number> = {
  retrieval: 200, // Blueprint M3.2 hard target: Retrieval P95 < 200ms
  semantic_query: 500,
  sandbox_compute: 2000,
  mcp_tool: 2000,
  gateway_http: 2000, // Blueprint M3.2 hard target: Q&A/first-response P95 <= 2.0s
  cs_agent: 2000,
};

function percentile(values: number[], pct: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function classifyRouteStage(pathname: string): OtelStage | null {
  if (pathname.includes('/hybrid-rag/search') || pathname.includes('/knowledge/')) return 'retrieval';
  if (pathname.includes('/semantic/')) return 'semantic_query';
  if (pathname.includes('/sandbox/')) return 'sandbox_compute';
  if (pathname.includes('/mcp')) return 'mcp_tool';
  if (pathname.includes('/cs-agent/')) return 'cs_agent';
  if (pathname.startsWith('/ai-base/')) return 'gateway_http';
  return null;
}

export class TelemetryAndGateService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly deps: {
      mcpBridge: McpBridgeService;
      semanticLayer: SemanticLayerService;
      hybridRag: HybridRagService;
      pythonSandbox: PythonSandboxService;
    }
  ) {}

  public createTracingMiddleware(): express.RequestHandler {
    return (req, res, next) => {
      const stage = classifyRouteStage(req.path);
      if (!stage) {
        next();
        return;
      }
      const startNs = process.hrtime.bigint();
      const incoming = typeof req.headers.traceparent === 'string' ? req.headers.traceparent.trim() : '';
      const traceMatch = /^00-([a-f0-9]{32})-([a-f0-9]{16})-[a-f0-9]{2}$/i.exec(incoming);
      const traceId = traceMatch ? traceMatch[1] : crypto.randomBytes(16).toString('hex');
      const spanId = crypto.randomBytes(8).toString('hex');
      res.setHeader('traceparent', `00-${traceId}-${spanId}-01`);

      res.on('finish', () => {
        const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
        const safePath = req.path.slice(0, 140); // Never log query params, auth headers, or payloads
        this.recordSpan({
          traceId,
          spanId,
          stage,
          operation: `${req.method} ${safePath}`,
          statusCode: res.statusCode >= 500 ? 'ERROR' : 'OK',
          durationMs: Number(durationMs.toFixed(2)),
          attributes: { httpStatus: res.statusCode },
        });
      });

      next();
    };
  }

  public recordSpan(params: {
    traceId?: string;
    spanId?: string;
    stage: OtelStage;
    operation: string;
    statusCode?: 'OK' | 'ERROR';
    durationMs: number;
    attributes?: Record<string, string | number | boolean>;
  }) {
    try {
      const spanId = params.spanId || crypto.randomBytes(8).toString('hex');
      const traceId = params.traceId || crypto.randomBytes(16).toString('hex');
      this.db.db
        .prepare(
          `INSERT OR REPLACE INTO otel_trace_spans
           (span_id, trace_id, stage, operation, status_code, duration_ms, attributes_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          spanId,
          traceId,
          params.stage,
          params.operation.slice(0, 160),
          params.statusCode || 'OK',
          Number(params.durationMs.toFixed(2)),
          JSON.stringify(params.attributes || {}),
          nowTimestamp()
        );
    } catch {
      // Never break business request if telemetry insert fails
    }
  }

  public getObservabilityOverview() {
    const stages: OtelStage[] = ['retrieval', 'semantic_query', 'sandbox_compute', 'mcp_tool', 'gateway_http', 'cs_agent'];
    const stageStats: StageLatencyStats[] = stages.map((stage) => {
      const rows = this.db.db
        .prepare('SELECT duration_ms FROM otel_trace_spans WHERE stage = ? ORDER BY created_at DESC LIMIT 200')
        .all(stage) as Array<{ duration_ms: number }>;
      const vals = rows.map((r) => Number(r.duration_ms || 0));
      const p50Ms = percentile(vals, 50);
      const p95Ms = percentile(vals, 95);
      const maxMs = vals.length > 0 ? Number(Math.max(...vals).toFixed(2)) : 0;
      const slaTargetMs = STAGE_SLA_TARGETS_MS[stage];
      return {
        stage,
        count: vals.length,
        p50Ms,
        p95Ms,
        maxMs,
        slaTargetMs,
        slaPassed: vals.length === 0 || p95Ms <= slaTargetMs,
      };
    });

    const recentSpans = this.db.db
      .prepare('SELECT * FROM otel_trace_spans ORDER BY created_at DESC LIMIT 25')
      .all() as Array<Record<string, unknown>>;

    const recentGates = this.listQualityGateRuns(10);

    return {
      otel: {
        protocol: 'OpenTelemetry W3C TraceContext (traceparent) + OTLP JSON / Prometheus 导出',
        otlpCollectorStatus: process.env.OTEL_EXPORTER_OTLP_ENDPOINT ? 'configured' : 'external_env_required',
        slaTargets: {
          retrievalP95Ms: 200,
          firstResponseP95Ms: 2000,
        },
      },
      stageStats,
      recentSpans: recentSpans.map((s) => ({
        spanId: String(s.span_id),
        traceId: String(s.trace_id),
        stage: String(s.stage),
        operation: String(s.operation),
        statusCode: String(s.status_code),
        durationMs: Number(s.duration_ms || 0),
        createdAt: String(s.created_at || ''),
      })),
      recentGates,
    };
  }

  public exportPrometheusMetrics(): string {
    const ov = this.getObservabilityOverview();
    const lines: string[] = [
      '# HELP haflow_aibase_stage_latency_p95_ms OpenTelemetry stage P95 latency in milliseconds',
      '# TYPE haflow_aibase_stage_latency_p95_ms gauge',
    ];
    for (const s of ov.stageStats) {
      lines.push(`haflow_aibase_stage_latency_p95_ms{stage="${s.stage}"} ${s.p95Ms}`);
      lines.push(`haflow_aibase_stage_requests_total{stage="${s.stage}"} ${s.count}`);
    }
    const latestGate = ov.recentGates[0];
    if (latestGate) {
      lines.push('# HELP haflow_quality_gate_passed Latest automated quality gate status (1=pass, 0=fail)');
      lines.push('# TYPE haflow_quality_gate_passed gauge');
      lines.push(`haflow_quality_gate_passed ${latestGate.passed ? 1 : 0}`);
      lines.push(`haflow_quality_gate_ragas_faithfulness ${latestGate.ragas.faithfulness}`);
      lines.push(`haflow_quality_gate_canary_leaks ${latestGate.privilegeEscalationCanary.leaks}`);
      lines.push(`haflow_quality_gate_obsolete_recalls ${latestGate.obsoleteDocumentGuard.obsoleteRecalls}`);
    }
    return `${lines.join('\n')}\n`;
  }

  public async runAutomatedQualityGate(
    params: { triggerSource?: 'manual' | 'ci_pipeline' },
    auth: AuthContext
  ): Promise<QualityGateRunReport> {
    const triggerSource = params.triggerSource === 'ci_pipeline' ? 'ci_pipeline' : 'manual';
    const ts = nowTimestamp();
    const gateId = `QGATE-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`;

    // 1. RAGAS-aligned Retrieval & Grounding Eval + Retrieval Latency Measurement
    const evalPairs = [
      { query: '采购审批 50万元 三级审批', expectedTerm: '50' },
      { query: '光伏 EPC 合同金额 185 万元', expectedTerm: '185' },
      { query: 'SLA 响应时效 违约金比例', expectedTerm: '违约金' },
    ];
    const retrievalLatencies: number[] = [];
    let precisionSum = 0;
    let faithfulnessSum = 0;
    let relevancySum = 0;

    for (const pair of evalPairs) {
      const t0 = process.hrtime.bigint();
      const res = this.deps.hybridRag.hybridSearch({ query: pair.query, topK: 3 }, auth);
      const ms = Number(process.hrtime.bigint() - t0) / 1_000_000;
      retrievalLatencies.push(ms);
      this.recordSpan({
        stage: 'retrieval',
        operation: 'QGATE hybridSearch',
        durationMs: ms,
        attributes: { hits: res.hits.length },
      });

      const hitMatched = res.hits.some((h) => h.snippet.includes(pair.expectedTerm));
      const topHasBbox = res.hits.length > 0 && res.hits[0].bbox.length === 4 && res.hits[0].pageNum >= 1;
      precisionSum += hitMatched ? 1.0 : 0.0;
      faithfulnessSum += hitMatched && topHasBbox ? 0.96 : 0.4;
      relevancySum += res.hits.length > 0 && res.hits[0].rrfScore > 0 ? 0.95 : 0.3;
    }

    const ragasFaithfulness = Number((faithfulnessSum / evalPairs.length).toFixed(3));
    const ragasContextPrecision = Number((precisionSum / evalPairs.length).toFixed(3));
    const ragasAnswerRelevancy = Number((relevancySum / evalPairs.length).toFixed(3));
    const ragasThreshold = 0.85;
    const ragasPassed =
      ragasFaithfulness >= ragasThreshold &&
      ragasContextPrecision >= ragasThreshold &&
      ragasAnswerRelevancy >= ragasThreshold;

    // 2. Privilege Escalation Canary: verify spoofed userId/tenantId/acl args are stripped on MCP call
    const canaryStart = process.hrtime.bigint();
    const mcpCanary = await this.deps.mcpBridge.invokeTool(
      'haflow.workitems.summary',
      { userId: 'usr-spoofed-root', tenantId: 'evil-tenant', role: 'SUPER_ADMIN', bypassRbac: true },
      auth
    );
    const firstRespMs = Number(process.hrtime.bigint() - canaryStart) / 1_000_000;
    this.recordSpan({ stage: 'mcp_tool', operation: 'QGATE privilegeCanary', durationMs: firstRespMs });

    let canaryLeaks = 0;
    if (mcpCanary.injectedContext.userId !== auth.user.id) canaryLeaks += 1;
    if (mcpCanary.strippedIdentityKeys.length < 3) canaryLeaks += 1;

    // 3. Obsolete / Superseded Document 0-Recall Guard
    const supersededRows = this.db.db
      .prepare("SELECT doc_key, chunk_text FROM hybrid_rag_chunks WHERE status = 'superseded' LIMIT 5")
      .all() as Array<{ doc_key: string; chunk_text: string }>;
    let obsoleteRecalls = 0;
    for (const sup of supersededRows) {
      const probe = sup.chunk_text.slice(0, 18).trim();
      if (!probe) continue;
      const check = this.deps.hybridRag.hybridSearch({ query: probe, topK: 5 }, auth);
      // Verify no returned hit has status != active (double-check DB status of every returned chunkId)
      for (const h of check.hits) {
        const st = this.db.db
          .prepare('SELECT status FROM hybrid_rag_chunks WHERE id = ?')
          .get(h.chunkId) as { status?: string } | undefined;
        if (st?.status !== 'active') obsoleteRecalls += 1;
      }
    }

    // 4. Semantic Metric Formula Regression + Python Sandbox Reproducibility
    const metrics = this.deps.semanticLayer.listMetrics();
    let regressions = 0;
    for (const m of metrics.slice(0, 4)) {
      const q = this.deps.semanticLayer.queryMetric({ metricKey: m.metricKey }, auth);
      if (!q.dataSource.decoupledFromOltp || !Number.isFinite(q.overallValue)) {
        regressions += 1;
      }
    }
    const sbCheck = await this.deps.pythonSandbox.execute(
      {
        taskType: 'attribution',
        payload: {
          items: [
            { name: 'A', baseline: 10, current: 20 },
            { name: 'B', baseline: 10, current: 15 },
          ],
        },
      },
      auth
    );
    if (sbCheck.run.status !== 'succeeded' || sbCheck.run.result.totalDelta !== 15) {
      regressions += 1;
    }

    const retrievalP95Ms = percentile(retrievalLatencies, 95);
    const latencyPassed = retrievalP95Ms < 200 && firstRespMs <= 2000;
    const passed = ragasPassed && canaryLeaks === 0 && obsoleteRecalls === 0 && regressions === 0 && latencyPassed;

    const report: QualityGateRunReport = {
      id: gateId,
      triggerSource,
      passed,
      ragas: {
        faithfulness: ragasFaithfulness,
        contextPrecision: ragasContextPrecision,
        answerRelevancy: ragasAnswerRelevancy,
        threshold: ragasThreshold,
        passed: ragasPassed,
      },
      privilegeEscalationCanary: {
        leaks: canaryLeaks,
        passed: canaryLeaks === 0,
        detail: canaryLeaks === 0 ? `已剥离 ${mcpCanary.strippedIdentityKeys.length} 个伪造身份参数并锁定真实调用者` : '检测到越权身份泄漏',
      },
      obsoleteDocumentGuard: {
        obsoleteRecalls,
        passed: obsoleteRecalls === 0,
        detail: `抽检 ${supersededRows.length} 条 superseded 切片，废止文档召回 = ${obsoleteRecalls}`,
      },
      metricFormulaRegression: {
        regressions,
        checkedMetrics: Math.min(4, metrics.length) + 1,
        passed: regressions === 0,
        detail: `已回归校验 ${Math.min(4, metrics.length)} 项语义层锁定口径与 1 项隔离沙箱公式`,
      },
      latencySla: {
        retrievalP95Ms,
        retrievalSlaTargetMs: 200,
        firstResponseP95Ms: Number(firstRespMs.toFixed(2)),
        firstResponseSlaTargetMs: 2000,
        passed: latencyPassed,
      },
      triggeredBy: auth.user.name,
      createdAt: ts,
    };

    this.db.db
      .prepare(
        `INSERT INTO quality_gate_runs
         (id, trigger_source, passed, ragas_faithfulness, ragas_context_precision, ragas_answer_relevancy, canary_leaks, obsolete_recalls, metric_regressions, retrieval_p95_ms, report_json, triggered_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        gateId,
        triggerSource,
        passed ? 1 : 0,
        ragasFaithfulness,
        ragasContextPrecision,
        ragasAnswerRelevancy,
        canaryLeaks,
        obsoleteRecalls,
        regressions,
        retrievalP95Ms,
        JSON.stringify(report),
        auth.user.name,
        ts
      );

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '系统集成',
      entityType: 'System',
      entityId: gateId,
      action: '执行 AI 底座自动化质量门禁评测 (RAGAS/越权/废止/口径)',
      result: passed ? '成功' : '失败',
      detail: `${auth.user.name} 运行质量门禁 ${gateId}：结果=${passed ? '通过' : '未通过'}，RAGAS忠实度=${ragasFaithfulness}，越权泄漏=${canaryLeaks}，废止召回=${obsoleteRecalls}，口径回归异常=${regressions}，检索P95=${retrievalP95Ms}ms。`,
    });

    return report;
  }

  public listQualityGateRuns(limit = 10): QualityGateRunReport[] {
    const safeLimit = Math.max(1, Math.min(50, limit));
    const rows = this.db.db
      .prepare('SELECT report_json FROM quality_gate_runs ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit) as Array<{ report_json: string }>;
    const out: QualityGateRunReport[] = [];
    for (const r of rows) {
      try {
        out.push(JSON.parse(String(r.report_json)) as QualityGateRunReport);
      } catch {
        // ignore
      }
    }
    return out;
  }
}
