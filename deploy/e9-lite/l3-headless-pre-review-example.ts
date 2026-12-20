/**
 * HAFlow × 泛微 OA E9 — L3 无头协议集成模板（服务端自动化预审 + 可选字段回写 / IM 通知）
 *
 * 适用场景：
 *   企业有自研门户、ESB/iPaaS 或泛微后端流程节点事件（Action / Webhook），
 *   希望完全不弹出 HAFlow 界面，在流程到达审批人前由服务端静默调用
 *   POST /api/approval-agent/embed-pre-review，再把风险标签与建议意见写回泛微自定义字段或 IM 待办卡片。
 *
 * 用法示例：
 *   # 1. 安全预演模式（默认 --dry-run，不发起任何外部回写/通知）：
 *   HAFLOW_URL=http://127.0.0.1:3000 HAFLOW_IDENTIFIER=shen.mz@xinghai.cn HAFLOW_PASSWORD='...' \
 *     npx tsx deploy/e9-lite/l3-headless-pre-review-example.ts --sample
 *
 *   # 2. 使用自定义 JSON 单据文件并开启大模型深度研判：
 *   HAFLOW_URL=https://haflow.corp.internal HAFLOW_TOKEN='...' HAFLOW_USE_AI=true \
 *     npx tsx deploy/e9-lite/l3-headless-pre-review-example.ts --input ./request.json
 *
 *   # 3. 正式执行外部回写与 IM 通知（移除 --dry-run 并显式传 --apply）：
 *   HAFLOW_URL=https://haflow.corp.internal HAFLOW_TOKEN='...' \
 *     WEAVER_WRITEBACK_URL=https://oa.corp.internal/api/custom/risk-tag \
 *     WEAVER_WRITEBACK_TOKEN='...' \
 *     npx tsx deploy/e9-lite/l3-headless-pre-review-example.ts --input ./request.json --apply
 *
 * 安全说明：
 *   - 全部凭据仅从环境变量读取，严禁硬编码或在日志中回显。
 *   - 出站 URL 严格限制为 http/https 协议。
 *   - 未配置 WEAVER_WRITEBACK_URL / IM_WEBHOOK_URL 时诚实输出 skipped (external_env_required)，绝不伪造成功。
 */
import fs from 'node:fs';
import path from 'node:path';

interface ExternalApprovalInput {
  externalId: string;
  sourceSystem?: string;
  processId?: string;
  processName?: string;
  applicant?: string;
  amountWan?: number | null;
  priority?: 'P0' | 'P1' | 'P2' | 'P3';
  evidenceCount?: number;
  isOverdue?: boolean;
  title: string;
  detailText: string;
  formFields?: Record<string, unknown>;
}

interface PreReviewResultPayload {
  item: {
    targetId: string;
    title: string;
    decision: 'suggest_approve' | 'suggest_reject' | 'must_review';
    engineSource: string;
    matchedRuleName?: string | null;
    reason: string;
    suggestedNote: string;
    riskFlags: string[];
  };
  matchedKnowledgeRefs: Array<{
    id: string;
    title: string;
    severity: string;
    policyRef: string;
  }>;
  aiStatus: 'completed' | 'skipped' | 'not_configured' | 'failed';
  aiMessage: string;
  llmConfigured: boolean;
}

const SAMPLE_E9_ITEM: ExternalApprovalInput = {
  externalId: 'E9-L3-20261219-001',
  sourceSystem: 'weaver_oa_e9',
  processName: '合同用印与大额付款审批',
  applicant: '林志远',
  amountWan: 18.5,
  priority: 'P1',
  evidenceCount: 0,
  isOverdue: false,
  title: '华东数据中心 UPS 维保合同付款审批',
  detailText: '本次合同金额 18.5 万元，首付款比例 60%。供应商要求签署补充免责协议，未附原采购比价单与历史履约验收纪要。',
};

const DECISION_LABEL: Record<PreReviewResultPayload['item']['decision'], string> = {
  suggest_approve: '建议通过',
  suggest_reject: '建议退回',
  must_review: '必须亲审',
};

function printHelp(): void {
  console.log(`HAFlow L3 无头预审对接模板

参数：
  --sample         使用内置的泛微 E9 合同付款样例单据（默认）
  --input <file>   从指定 JSON 文件读取待预审单据
  --apply          实际向 WEAVER_WRITEBACK_URL / IM_WEBHOOK_URL 发送回写与通知（默认仅预览，不外发）
  --help           显示本帮助信息

环境变量：
  HAFLOW_URL             必填，HAFlow 服务地址（如 http://127.0.0.1:3000）
  HAFLOW_TOKEN           与 HAFLOW_IDENTIFIER/HAFLOW_PASSWORD 二选一，已签发的 Bearer Token
  HAFLOW_IDENTIFIER      可选，登录账号或邮箱（配合 HAFLOW_PASSWORD 换取临时会话）
  HAFLOW_PASSWORD        可选，登录密码
  HAFLOW_USE_AI          可选，设为 true 时启用大模型深度语义研判（未配密钥则诚实返回 not_configured）
  WEAVER_WRITEBACK_URL   可选，泛微自定义字段回写网关地址（http/https）
  WEAVER_WRITEBACK_TOKEN 可选，回写网关 Bearer 凭据
  IM_WEBHOOK_URL         可选，企微/钉钉/飞书群机器人 Webhook 地址（http/https）`);
}

function assertHttpUrl(raw: string, envName: string): string {
  const cleaned = raw.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error(`环境变量 ${envName} 不是合法 URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`环境变量 ${envName} 仅支持 http/https 协议`);
  }
  return cleaned;
}

function parseArgs(argv: string[]): { inputPath: string | null; apply: boolean; help: boolean } {
  let inputPath: string | null = null;
  let apply = false;
  let help = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--apply') apply = true;
    else if (arg === '--sample') inputPath = null;
    else if (arg === '--input') {
      const next = argv[i + 1];
      if (!next) throw new Error('--input 后需要提供 JSON 文件路径');
      inputPath = next;
      i += 1;
    } else {
      throw new Error(`未知参数：${arg}（使用 --help 查看用法）`);
    }
  }
  return { inputPath, apply, help };
}

async function resolveBearerToken(haflowUrl: string): Promise<{ token: string; ephemeral: boolean }> {
  const envToken = (process.env.HAFLOW_TOKEN || '').trim();
  if (envToken) return { token: envToken, ephemeral: false };

  const identifier = (process.env.HAFLOW_IDENTIFIER || '').trim();
  const password = process.env.HAFLOW_PASSWORD || '';
  if (!identifier || !password) {
    throw new Error('请配置 HAFLOW_TOKEN，或同时配置 HAFLOW_IDENTIFIER 与 HAFLOW_PASSWORD');
  }

  const res = await fetch(`${haflowUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password }),
  });
  const body = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
  if (!res.ok || !body.token) {
    throw new Error(`HAFlow 登录失败（HTTP ${res.status}）：${body.error || '请检查账号与密码'}`);
  }
  return { token: body.token, ephemeral: true };
}

function buildWritebackPayload(input: ExternalApprovalInput, result: PreReviewResultPayload) {
  const label = DECISION_LABEL[result.item.decision] || result.item.decision;
  const refsSummary = result.matchedKnowledgeRefs.map((r) => `${r.title} [${r.severity}]`).join('；');
  return {
    requestId: input.externalId,
    sourceSystem: input.sourceSystem || 'weaver_oa_e9',
    haflowDecision: result.item.decision,
    haflowDecisionLabel: label,
    riskFlags: result.item.riskFlags,
    matchedRuleName: result.item.matchedRuleName || null,
    matchedKnowledgeTitles: result.matchedKnowledgeRefs.map((r) => r.title),
    reason: result.item.reason,
    suggestedOpinion: result.item.suggestedNote || `【AI预审：${label}】${result.item.reason}`,
    aiStatus: result.aiStatus,
    summaryText: [
      `[HAFlow 预审：${label}] ${result.item.title}`,
      result.item.riskFlags.length > 0 ? `风险标签：${result.item.riskFlags.join('、')}` : '',
      `依据说明：${result.item.reason}`,
      refsSummary ? `制度引用：${refsSummary}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

async function main(): Promise<void> {
  const { inputPath, apply, help } = parseArgs(process.argv.slice(2));
  if (help) {
    printHelp();
    return;
  }

  const rawHaflowUrl = process.env.HAFLOW_URL || '';
  if (!rawHaflowUrl.trim()) {
    throw new Error('缺少环境变量 HAFLOW_URL（使用 --help 查看用法）');
  }
  const haflowUrl = assertHttpUrl(rawHaflowUrl, 'HAFLOW_URL');
  const useAi = String(process.env.HAFLOW_USE_AI || '').trim().toLowerCase() === 'true';

  const item: ExternalApprovalInput = inputPath
    ? (JSON.parse(fs.readFileSync(path.resolve(inputPath), 'utf8')) as ExternalApprovalInput)
    : SAMPLE_E9_ITEM;

  if (!item || !String(item.title || '').trim()) {
    throw new Error('输入单据缺少必填字段 title');
  }

  const { token, ephemeral } = await resolveBearerToken(haflowUrl);
  try {
    const preRes = await fetch(`${haflowUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ ...item, useAi }),
    });
    const preBody = (await preRes.json().catch(() => ({}))) as PreReviewResultPayload & { error?: string };
    if (!preRes.ok) {
      throw new Error(`预审接口调用失败（HTTP ${preRes.status}）：${preBody.error || '未知错误'}`);
    }

    const writebackPayload = buildWritebackPayload(item, preBody);
    const report: Record<string, unknown> = {
      mode: apply ? 'apply' : 'dry_run',
      preReview: {
        externalId: preBody.item.targetId,
        decision: preBody.item.decision,
        decisionLabel: DECISION_LABEL[preBody.item.decision],
        engineSource: preBody.item.engineSource,
        riskFlags: preBody.item.riskFlags,
        matchedKnowledgeCount: preBody.matchedKnowledgeRefs.length,
        aiStatus: preBody.aiStatus,
        aiMessage: preBody.aiMessage,
      },
      writebackPayload,
      deliveries: {
        weaverWriteback: { delivered: false, status: 'skipped_dry_run' },
        imWebhook: { delivered: false, status: 'skipped_dry_run' },
      },
    };

    if (apply) {
      const deliveries = report.deliveries as Record<string, Record<string, unknown>>;

      const rawWeaverUrl = (process.env.WEAVER_WRITEBACK_URL || '').trim();
      if (!rawWeaverUrl) {
        deliveries.weaverWriteback = { delivered: false, status: 'external_env_required', missing: 'WEAVER_WRITEBACK_URL' };
      } else {
        const weaverUrl = assertHttpUrl(rawWeaverUrl, 'WEAVER_WRITEBACK_URL');
        const weaverToken = (process.env.WEAVER_WRITEBACK_TOKEN || '').trim();
        const wRes = await fetch(weaverUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(weaverToken ? { Authorization: `Bearer ${weaverToken}` } : {}),
          },
          body: JSON.stringify(writebackPayload),
        });
        deliveries.weaverWriteback = { delivered: wRes.ok, httpStatus: wRes.status };
      }

      const rawImUrl = (process.env.IM_WEBHOOK_URL || '').trim();
      if (!rawImUrl) {
        deliveries.imWebhook = { delivered: false, status: 'external_env_required', missing: 'IM_WEBHOOK_URL' };
      } else {
        const imUrl = assertHttpUrl(rawImUrl, 'IM_WEBHOOK_URL');
        const imRes = await fetch(imUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            msgtype: 'text',
            text: { content: writebackPayload.summaryText },
          }),
        });
        deliveries.imWebhook = { delivered: imRes.ok, httpStatus: imRes.status };
      }
    }

    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (ephemeral) {
      await fetch(`${haflowUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error('[HAFlow L3 Pre-Review] 执行失败：', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
