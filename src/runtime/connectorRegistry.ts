import { Signal, Source } from '../types/domain';

export interface EnterpriseConnectorAdapter {
  sourceId: string;
  testConnection(source: Source): { ok: boolean; latencyMs: number; message: string };
  simulatePullSignals(source: Source): Signal;
}

export function simulateConnectorSync(source: Source, seq: number): {
  log: Source['recentSyncLogs'][number];
  newSignal: Signal;
} {
  const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const extId = `${source.name.toUpperCase().slice(0, 3)}-${20261126 + seq}`;
  const sigId = `SIG-2026-${100 + seq}`;

  const templates: Record<string, { title: string; rawContent: string; summary: string }> = {
    钉钉: {
      title: '华南大区客户群反馈：移动端审批附件预览偶发白屏',
      rawContent:
        '【钉钉客户支持群 #CS-402】销售经理周明反馈：华南两家制造业客户在审批采购单时，PDF 附件大于 8MB 会出现白屏，已影响今天下午的下单节奏，请产品和研发确认是否为网关超时配置问题。',
      summary: '华南客户审批附件 >8MB 预览白屏，疑似网关超时限制，需排查修复。',
    },
    ERP: {
      title: 'ERP 夜间批处理告警：SKU 成本核算表增量同步延迟 18 分钟',
      rawContent:
        '【ERP Connector Webhook】任务 JOB_COST_DELTA_04 在 02:15 触发重试，原因为锁表等待超时（18m22s），影响财务部次日 09:00 毛利报表生成。关联单据批次：BATCH-20261125-09。',
      summary: 'ERP 成本核算同步延迟 18 分钟，影响财务毛利日报准点产出。',
    },
    CRM: {
      title: '商机推进提醒：华东重点客户「精工重科」要求补充等保三级证明',
      rawContent:
        '【CRM 商机 #OPP-7719】客户信息安全部在终审前提出补充要求：需在 12 月 2 日前提供最新等保三级测评报告与数据隔离架构说明，合同金额 ¥186 万。',
      summary: '精工重科 ¥186 万商机终审前需补充等保三级证明与数据隔离说明。',
    },
    GitHub: {
      title: 'GitHub PR #1489 合并阻塞：财务对账导出并发压测未通过阈值',
      rawContent:
        '【GitHub CI Check】Pull Request #1489 (feat/erp-reconcile-stream) 在 50 并发压测下 P99 响应达到 4.8s（标准 ≤ 2.0s），需研发部优化分页游标查询。',
      summary: 'PR #1489 对账导出压测 P99 超标，需优化游标查询。',
    },
  };

  const tpl = templates[source.name] || {
    title: `${source.name} 业务事件同步：跨部门协同处理单 #${extId}`,
    rawContent: `通过 ${source.integrationMode} 从 ${source.name} 捕获的新业务信号，外部业务单号 ${extId}，需 AI 理解分析并判断是否转化为正式工作事项。`,
    summary: `来自 ${source.name} (${extId}) 的待分析业务信号。`,
  };

  const newSignal: Signal = {
    id: sigId,
    sourceId: source.id,
    sourceSystem: source.name,
    sourceExternalId: extId,
    title: tpl.title,
    rawContent: tpl.rawContent,
    summary: tpl.summary,
    receivedAt: nowStr,
    relatedUserIds: ['usr-lin', 'usr-chen'],
    status: '待 AI 处理',
    aiRecognizedIntent: '待 AI 任务分析 Agent 解析',
    aiConfidence: 0,
    aiReasoning: '刚刚通过连接器同步进入统一工作收件箱，尚未触发 AI 语义理解与七要素提取。',
    aiSuggestedAction: '创建新任务',
    processingHistory: [
      {
        id: `ph-${Date.now()}`,
        timestamp: nowStr,
        actor: `连接器 (${source.name})`,
        action: '信号接入',
        detail: `通过 ${source.integrationMode} 同步原始事件，保留外部 ID ${extId}。`,
      },
    ],
  };

  const log: Source['recentSyncLogs'][number] = {
    id: `sync-${Date.now()}`,
    timestamp: nowStr,
    status: '成功',
    eventsFetched: 1,
    message: `成功拉取 1 条新信号 (${extId}) 并写入 Inbox 队列`,
  };

  return { log, newSignal };
}
