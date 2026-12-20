import crypto from 'node:crypto';
import { Source } from '../../../src/types/domain';
import {
  AdapterCredentialCheck, ConnectorVendorCode, EnterpriseConnectorAdapter, OutboundDispatchPayload,
  OutboundHttpRequest, ParsedVendorResponse, WebhookVerificationContext, WebhookVerificationResult,
} from './types';

function readHeader(headers: Record<string, string | string[] | undefined>, name: string): string {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() === target) return Array.isArray(v) ? String(v[0] || '') : String(v || '');
  }
  return '';
}

const readQuery = (q: Record<string, string | string[] | undefined> | undefined, name: string): string => {
  const v = q?.[name];
  return Array.isArray(v) ? String(v[0] || '') : String(v || '');
};

const safeEqualString = (a: string, b: string): boolean => {
  const ba = Buffer.from(a, 'utf8'), bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

const escapeXml = (s: string): string =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

const tryParseJson = (raw: string): Record<string, unknown> | null => {
  try { return JSON.parse(raw) as Record<string, unknown>; } catch { return null; }
};

const strictSignatureMode = (): boolean =>
  process.env.CONNECTOR_STRICT_WEBHOOK_SIGNATURE === 'true' || process.env.NODE_ENV === 'production';

const missingSecretResult = (envVar: string, algorithm: string): WebhookVerificationResult =>
  strictSignatureMode()
    ? { valid: false, mode: 'rejected', algorithm, reason: `严格验签模式已开启，但未配置环境变量 ${envVar}，拒绝接收未验签 Webhook` }
    : { valid: true, mode: 'unverified_no_secret', algorithm, reason: `未配置 ${envVar}（开发/契约测试模式跳过验签；生产环境配置该密钥后将强制执行 ${algorithm} 校验）` };

function standardCredentialCheck(adapter: EnterpriseConnectorAdapter, source: Source): AdapterCredentialCheck {
  const required = source.requiredEnvVars?.length ? source.requiredEnvVars : adapter.requiredEnvVars;
  const missingEnvVars = required.filter((k) => !process.env[k]);
  const ready = missingEnvVars.length === 0 && required.length > 0;
  const productionVerified = ready && source.recentSyncLogs.some((l) => l.status === '成功' && l.message.includes('实时'));
  return {
    ready, productionVerified, missingEnvVars, hasWebhookSecret: Boolean(process.env[adapter.webhookSecretEnvVar]),
    authScheme: adapter.authScheme,
    detail: ready
      ? (productionVerified ? `${adapter.vendorName} 生产凭据已就绪且完成实时联调验证` : `${adapter.vendorName} 凭据已配置，待执行一次实时连接验证`)
      : `生产连接尚未验证：缺少环境变量 ${missingEnvVars.join(', ')}`,
  };
}

const hmac = (secret: string, data: string, enc: 'hex' | 'base64' = 'hex') =>
  crypto.createHmac('sha256', secret).update(data, 'utf8').digest(enc);

const reject = (algorithm: string, reason: string): WebhookVerificationResult => ({ valid: false, mode: 'rejected', algorithm, reason });
const verified = (algorithm: string, reason: string): WebhookVerificationResult => ({ valid: true, mode: 'verified', algorithm, reason });

export class DingTalkAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'dingtalk';
  public readonly sourceId = 'src-dingtalk';
  public readonly vendorName = '钉钉' as const;
  public readonly defaultProtocol = 'Webhook' as const;
  public readonly authScheme = 'HMAC-SHA256 (timestamp + secret) + AppKey';
  public readonly requiredEnvVars = ['DINGTALK_APP_KEY', 'DINGTALK_APP_SECRET', 'DINGTALK_WEBHOOK_URL'];
  public readonly webhookSecretEnvVar = 'DINGTALK_APP_SECRET';
  public readonly isIntranetSystem = false;

  public checkCredentials = (s: Source) => standardCredentialCheck(this, s);
  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const secret = process.env[this.webhookSecretEnvVar];
    const alg = 'HMAC-SHA256(timestamp\\nsecret -> Base64)';
    if (!secret) return missingSecretResult(this.webhookSecretEnvVar, alg);
    const ts = readHeader(ctx.headers, 'timestamp') || readQuery(ctx.query, 'timestamp');
    const sign = readHeader(ctx.headers, 'sign') || readQuery(ctx.query, 'sign');
    if (!ts || !sign) return reject(alg, '钉钉回调缺少 timestamp 或 sign 请求头');
    if (!Number.isFinite(Number(ts)) || Math.abs(Date.now() - Number(ts)) > 5 * 60 * 1000) return reject(alg, '钉钉回调 timestamp 超出 5 分钟防重放窗口');
    return safeEqualString(sign, hmac(secret, `${ts}\n${secret}`, 'base64'))
      ? verified(alg, '钉钉 Webhook HMAC-SHA256 验签通过')
      : reject(alg, '钉钉 HMAC-SHA256 签名校验不匹配');
  }
  public extractExternalPrimaryKey(p: Record<string, unknown>, m: Record<string, unknown>) {
    const k = m.sourceExternalId || (p.msg as Record<string, unknown> | undefined)?.conversationId || p.msgId || p.processInstanceId;
    return k ? String(k) : null;
  }
  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const baseUrl = process.env.DINGTALK_WEBHOOK_URL || source.endpoint;
    const secret = process.env.DINGTALK_APP_SECRET || '';
    const ts = String(Date.now());
    const url = secret && baseUrl.startsWith('http')
      ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}timestamp=${ts}&sign=${encodeURIComponent(hmac(secret, `${ts}\n${secret}`, 'base64'))}`
      : baseUrl;
    const title = req.title || `[HAFlow ${req.kind === 'reminder_message' ? '自动催办' : '状态回写'}] ${req.entityId}`;
    return {
      method: 'POST', url,
      headers: { 'Content-Type': 'application/json', 'X-HAFlow-Vendor': 'dingtalk', 'X-DingTalk-AppKey': process.env.DINGTALK_APP_KEY || '', 'Idempotency-Key': req.idempotencyKey },
      body: JSON.stringify({ msgtype: 'markdown', markdown: { title, text: `### ${title}\n- **单据/任务ID**: ${req.entityId}\n- **当前状态**: ${req.status}${req.recipient ? `\n- **责任人**: @${req.recipient}` : ''}\n- **详情**: ${req.summary}` }, at: { isAtAll: false } }),
      protocolUsed: source.protocol || this.defaultProtocol, authSchemeUsed: this.authScheme,
    };
  }
  public parseOutboundResponse(status: number, raw: string): ParsedVendorResponse {
    if (status < 200 || status >= 300) return { ok: false, message: `钉钉网关返回 HTTP ${status}: ${raw.slice(0, 160)}` };
    const j = tryParseJson(raw);
    if (j && typeof j.errcode === 'number' && j.errcode !== 0) return { ok: false, vendorCode: j.errcode, message: `钉钉业务错误 errcode=${j.errcode}: ${String(j.errmsg || '未知错误')}` };
    return { ok: true, vendorCode: 0, externalReceiptId: j?.request_id ? String(j.request_id) : undefined, message: '钉钉消息/状态回写已获服务端确认 (errcode=0)' };
  }
}

export class FeishuAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'feishu';
  public readonly sourceId = 'src-feishu';
  public readonly vendorName = '飞书' as const;
  public readonly defaultProtocol = 'Webhook' as const;
  public readonly authScheme = 'Feishu v2 Signature (SHA256 / HMAC-SHA256) + App Secret';
  public readonly requiredEnvVars = ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_WEBHOOK_URL'];
  public readonly webhookSecretEnvVar = 'FEISHU_APP_SECRET';
  public readonly isIntranetSystem = false;

  public checkCredentials = (s: Source) => standardCredentialCheck(this, s);
  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const secret = process.env[this.webhookSecretEnvVar];
    const alg = 'SHA256(timestamp + nonce + secret + rawBody)';
    if (!secret) return missingSecretResult(this.webhookSecretEnvVar, alg);
    const ts = readHeader(ctx.headers, 'x-lark-request-timestamp');
    const nonce = readHeader(ctx.headers, 'x-lark-request-nonce');
    const sig = readHeader(ctx.headers, 'x-lark-signature');
    if (!ts || !nonce || !sig) return reject(alg, '飞书回调缺少 X-Lark-Request-Timestamp/Nonce/Signature');
    const expected = crypto.createHash('sha256').update(`${ts}${nonce}${secret}${ctx.rawBody}`).digest('hex');
    return safeEqualString(sig.toLowerCase(), expected.toLowerCase()) ? verified(alg, '飞书事件回调 SHA256 验签通过') : reject(alg, '飞书事件签名 X-Lark-Signature 校验失败');
  }
  public extractExternalPrimaryKey(p: Record<string, unknown>, m: Record<string, unknown>) {
    const k = m.sourceExternalId || (p.header as Record<string, unknown> | undefined)?.event_id || p.event_id;
    return k ? String(k) : null;
  }
  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const secret = process.env.FEISHU_APP_SECRET || '';
    const tsSec = String(Math.floor(Date.now() / 1000));
    const sign = secret ? crypto.createHmac('sha256', `${tsSec}\n${secret}`).update('').digest('base64') : undefined;
    return {
      method: 'POST', url: process.env.FEISHU_WEBHOOK_URL || source.endpoint,
      headers: { 'Content-Type': 'application/json', 'X-HAFlow-Vendor': 'feishu', 'X-Feishu-App-Id': process.env.FEISHU_APP_ID || '', 'Idempotency-Key': req.idempotencyKey },
      body: JSON.stringify({
        ...(sign ? { timestamp: tsSec, sign } : {}), msg_type: 'interactive',
        card: {
          header: { title: { tag: 'plain_text', content: req.title || `HAFlow 协同通知 · ${req.entityId}` }, template: req.kind === 'reminder_message' ? 'orange' : 'blue' },
          elements: [{ tag: 'div', text: { tag: 'lark_md', content: `**事项编号**：${req.entityId}\n**状态**：${req.status}${req.recipient ? `\n**责任人**：${req.recipient}` : ''}\n**摘要**：${req.summary}` } }],
        },
      }),
      protocolUsed: source.protocol || this.defaultProtocol, authSchemeUsed: this.authScheme,
    };
  }
  public parseOutboundResponse(status: number, raw: string): ParsedVendorResponse {
    if (status < 200 || status >= 300) return { ok: false, message: `飞书网关返回 HTTP ${status}: ${raw.slice(0, 160)}` };
    const j = tryParseJson(raw);
    const code = j?.code ?? j?.StatusCode;
    if (code !== undefined && Number(code) !== 0) return { ok: false, vendorCode: Number(code), message: `飞书业务错误 code=${String(code)}: ${String(j?.msg || j?.StatusMessage || '调用失败')}` };
    const msgId = j?.data && typeof j.data === 'object' ? String((j.data as Record<string, unknown>).message_id || '') || undefined : undefined;
    return { ok: true, vendorCode: 0, externalReceiptId: msgId, message: '飞书卡片消息/状态同步成功 (code=0)' };
  }
}

export class WeComAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'wecom';
  public readonly sourceId = 'src-wecom';
  public readonly vendorName = '企业微信' as const;
  public readonly defaultProtocol = 'Webhook' as const;
  public readonly authScheme = 'WeCom Callback SHA1 + CorpID/Webhook Key';
  public readonly requiredEnvVars = ['WECOM_CORP_ID', 'WECOM_AGENT_SECRET', 'WECOM_WEBHOOK_URL'];
  public readonly webhookSecretEnvVar = 'WECOM_AGENT_SECRET';
  public readonly isIntranetSystem = false;

  public checkCredentials = (s: Source) => standardCredentialCheck(this, s);
  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const token = process.env[this.webhookSecretEnvVar];
    const alg = 'SHA1(sort(token, timestamp, nonce, body))';
    if (!token) return missingSecretResult(this.webhookSecretEnvVar, alg);
    const sig = readHeader(ctx.headers, 'x-wecom-signature') || readQuery(ctx.query, 'msg_signature');
    const ts = readHeader(ctx.headers, 'x-wecom-timestamp') || readQuery(ctx.query, 'timestamp');
    const nonce = readHeader(ctx.headers, 'x-wecom-nonce') || readQuery(ctx.query, 'nonce');
    if (!sig || !ts || !nonce) return reject(alg, '企业微信回调缺少 msg_signature/timestamp/nonce');
    const body = typeof ctx.payload.Encrypt === 'string' ? ctx.payload.Encrypt : ctx.rawBody;
    const expected = crypto.createHash('sha1').update([token, ts, nonce, body].sort().join('')).digest('hex');
    return safeEqualString(sig.toLowerCase(), expected.toLowerCase()) ? verified(alg, '企业微信 Webhook SHA1 验签通过') : reject(alg, '企业微信 SHA1 签名校验失败');
  }
  public extractExternalPrimaryKey(p: Record<string, unknown>, m: Record<string, unknown>) {
    const k = m.sourceExternalId || p.ExternalChatId || p.MsgId;
    return k ? String(k) : null;
  }
  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    return {
      method: 'POST', url: process.env.WECOM_WEBHOOK_URL || source.endpoint,
      headers: { 'Content-Type': 'application/json', 'X-HAFlow-Vendor': 'wecom', 'X-WeCom-CorpId': process.env.WECOM_CORP_ID || '', 'Idempotency-Key': req.idempotencyKey },
      body: JSON.stringify({ msgtype: 'markdown', markdown: { content: `**${req.title || `HAFlow 协同通知 (${req.entityId})`}**\n> 任务编号：<font color="info">${req.entityId}</font>\n> 状态：${req.status}${req.recipient ? `\n> 责任人：${req.recipient}` : ''}\n> 摘要：${req.summary}` } }),
      protocolUsed: source.protocol || this.defaultProtocol, authSchemeUsed: this.authScheme,
    };
  }
  public parseOutboundResponse(status: number, raw: string): ParsedVendorResponse {
    if (status < 200 || status >= 300) return { ok: false, message: `企业微信网关返回 HTTP ${status}: ${raw.slice(0, 160)}` };
    const j = tryParseJson(raw);
    if (j && typeof j.errcode === 'number' && j.errcode !== 0) return { ok: false, vendorCode: j.errcode, message: `企业微信业务错误 errcode=${j.errcode}: ${String(j.errmsg || '调用失败')}` };
    return { ok: true, vendorCode: 0, externalReceiptId: j?.msgid ? String(j.msgid) : undefined, message: '企业微信消息推送已确认 (errcode=0)' };
  }
}

export class SapAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'sap';
  public readonly sourceId = 'src-sap';
  public readonly vendorName = 'SAP' as const;
  public readonly defaultProtocol = 'Web Service (SOAP)' as const;
  public readonly authScheme = 'SAP Bearer/OAuth2 + x-sap-client + HMAC-SHA256 Webhook';
  public readonly requiredEnvVars = ['SAP_ODATA_URL', 'SAP_CLIENT_ID', 'SAP_API_TOKEN'];
  public readonly webhookSecretEnvVar = 'SAP_API_TOKEN';
  public readonly isIntranetSystem = true;

  public checkCredentials = (s: Source) => standardCredentialCheck(this, s);
  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const secret = process.env[this.webhookSecretEnvVar];
    const alg = 'HMAC-SHA256(rawBody)';
    if (!secret) return missingSecretResult(this.webhookSecretEnvVar, alg);
    const sig = readHeader(ctx.headers, 'x-sap-signature');
    if (!sig) return reject(alg, 'SAP 事件网格回调缺少 X-SAP-Signature 请求头');
    return safeEqualString(sig.toLowerCase(), hmac(secret, ctx.rawBody).toLowerCase()) ? verified(alg, 'SAP Event Mesh Webhook 验签通过') : reject(alg, 'SAP Webhook HMAC-SHA256 签名不匹配');
  }
  public extractExternalPrimaryKey(p: Record<string, unknown>, m: Record<string, unknown>) {
    const k = m.sourceExternalId || p.SalesOrder || p.DocumentNumber;
    return k ? String(k) : null;
  }
  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const url = process.env.SAP_ODATA_URL || source.endpoint;
    const protocol = source.protocol || this.defaultProtocol;
    const baseHeaders = { Authorization: `Bearer ${process.env.SAP_API_TOKEN || ''}`, 'x-sap-client': process.env.SAP_CLIENT_ID || '100', 'Idempotency-Key': req.idempotencyKey };
    if (protocol === 'Web Service (SOAP)') {
      const body = `<?xml version="1.0" encoding="UTF-8"?>\n<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:sap="urn:sap-com:document:sap:rfc:functions">\n  <soapenv:Header/>\n  <soapenv:Body>\n    <sap:Z_HAFLOW_STATUS_SYNC>\n      <IV_ENTITY_ID>${escapeXml(req.entityId)}</IV_ENTITY_ID>\n      <IV_STATUS>${escapeXml(req.status)}</IV_STATUS>\n      <IV_SUMMARY>${escapeXml(req.summary)}</IV_SUMMARY>\n      <IV_IDEMPOTENCY_KEY>${escapeXml(req.idempotencyKey)}</IV_IDEMPOTENCY_KEY>\n    </sap:Z_HAFLOW_STATUS_SYNC>\n  </soapenv:Body>\n</soapenv:Envelope>`;
      return { method: 'POST', url, headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '"urn:sap-com:document:sap:rfc:functions:Z_HAFLOW_STATUS_SYNC"', ...baseHeaders }, body, protocolUsed: 'Web Service (SOAP)', authSchemeUsed: this.authScheme };
    }
    return {
      method: 'POST', url, headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...baseHeaders },
      body: JSON.stringify({ SalesOrder: req.entityId, SyncStatus: req.status, SummaryNote: req.summary }),
      protocolUsed: protocol, authSchemeUsed: this.authScheme,
    };
  }
  public parseOutboundResponse(status: number, raw: string): ParsedVendorResponse {
    if (status < 200 || status >= 300) return { ok: false, message: `SAP 网关返回 HTTP ${status}: ${raw.slice(0, 180)}` };
    if (/<(?:soapenv:|soap:)?Fault>/i.test(raw)) {
      const m = raw.match(/<faultstring>([\s\S]*?)<\/faultstring>/i);
      return { ok: false, vendorCode: 'SOAP_FAULT', message: `SAP SOAP Fault: ${m?.[1]?.trim() || raw.slice(0, 160)}` };
    }
    const j = tryParseJson(raw);
    if (j?.error) return { ok: false, vendorCode: 'ODATA_ERROR', message: `SAP OData 业务异常: ${JSON.stringify(j.error).slice(0, 160)}` };
    return { ok: true, vendorCode: 'OK', message: 'SAP SOAP/OData 单据状态回写成功' };
  }
}

export class YonyouAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'yonyou';
  public readonly sourceId = 'src-yonyou';
  public readonly vendorName = '用友' as const;
  public readonly defaultProtocol = 'REST API' as const;
  public readonly authScheme = 'YonBIP AppKey + HMAC-SHA256(timestamp + body)';
  public readonly requiredEnvVars = ['YONYOU_API_URL', 'YONYOU_APP_KEY', 'YONYOU_APP_SECRET'];
  public readonly webhookSecretEnvVar = 'YONYOU_APP_SECRET';
  public readonly isIntranetSystem = true;

  public checkCredentials = (s: Source) => standardCredentialCheck(this, s);
  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const secret = process.env[this.webhookSecretEnvVar];
    const alg = 'HMAC-SHA256(timestamp + rawBody)';
    if (!secret) return missingSecretResult(this.webhookSecretEnvVar, alg);
    const sig = readHeader(ctx.headers, 'x-yonyou-signature'), ts = readHeader(ctx.headers, 'x-yonyou-timestamp');
    if (!sig || !ts) return reject(alg, '用友回调缺少 X-Yonyou-Signature 或 X-Yonyou-Timestamp');
    return safeEqualString(sig.toLowerCase(), hmac(secret, `${ts}${ctx.rawBody}`).toLowerCase()) ? verified(alg, '用友 YonBIP Webhook 验签通过') : reject(alg, '用友 YonBIP HMAC-SHA256 验签失败');
  }
  public extractExternalPrimaryKey(p: Record<string, unknown>, m: Record<string, unknown>) {
    const k = m.sourceExternalId || p.billNo || p.voucherId;
    return k ? String(k) : null;
  }
  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const ts = String(Date.now());
    const body = JSON.stringify({ billNo: req.entityId, syncStatus: req.status, auditMemo: req.summary, idempotencyKey: req.idempotencyKey, sourceApp: 'HAFlow' });
    const secret = process.env.YONYOU_APP_SECRET || '';
    return {
      method: 'POST', url: process.env.YONYOU_API_URL || source.endpoint,
      headers: { 'Content-Type': 'application/json', 'X-Yonyou-AppKey': process.env.YONYOU_APP_KEY || '', 'X-Yonyou-Timestamp': ts, 'X-Yonyou-Signature': secret ? hmac(secret, `${ts}${body}`) : '', 'Idempotency-Key': req.idempotencyKey },
      body, protocolUsed: source.protocol || this.defaultProtocol, authSchemeUsed: this.authScheme,
    };
  }
  public parseOutboundResponse(status: number, raw: string): ParsedVendorResponse {
    if (status < 200 || status >= 300) return { ok: false, message: `用友 YonBIP 返回 HTTP ${status}: ${raw.slice(0, 160)}` };
    const j = tryParseJson(raw);
    if (j && j.code !== undefined && String(j.code) !== '200' && String(j.code) !== '0') return { ok: false, vendorCode: String(j.code), message: `用友接口返回业务失败 code=${String(j.code)}: ${String(j.message || '未知错误')}` };
    const id = j?.data && typeof j.data === 'object' ? String((j.data as Record<string, unknown>).id || '') || undefined : undefined;
    return { ok: true, vendorCode: '200', externalReceiptId: id, message: '用友 YonBIP 对账单据回写成功 (code=200)' };
  }
}

export class KingdeeAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'kingdee';
  public readonly sourceId = 'src-kingdee';
  public readonly vendorName = '金蝶' as const;
  public readonly defaultProtocol = 'JDBC' as const;
  public readonly authScheme = 'Kingdee K3Cloud AcctID + AppSecret HMAC-SHA256';
  public readonly requiredEnvVars = ['KINGDEE_API_URL', 'KINGDEE_ACCT_ID', 'KINGDEE_APP_SECRET'];
  public readonly webhookSecretEnvVar = 'KINGDEE_APP_SECRET';
  public readonly isIntranetSystem = true;

  public checkCredentials = (s: Source) => standardCredentialCheck(this, s);
  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const secret = process.env[this.webhookSecretEnvVar];
    const alg = 'HMAC-SHA256(rawBody)';
    if (!secret) return missingSecretResult(this.webhookSecretEnvVar, alg);
    const sig = readHeader(ctx.headers, 'x-kingdee-signature');
    if (!sig) return reject(alg, '金蝶回调缺少 X-Kingdee-Signature 请求头');
    return safeEqualString(sig.toLowerCase(), hmac(secret, ctx.rawBody).toLowerCase()) ? verified(alg, '金蝶 Webhook HMAC-SHA256 验签通过') : reject(alg, '金蝶 HMAC-SHA256 签名不匹配');
  }
  public extractExternalPrimaryKey(p: Record<string, unknown>, m: Record<string, unknown>) {
    const k = m.sourceExternalId || p.FBILLNO || p.FID;
    return k ? String(k) : null;
  }
  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const body = JSON.stringify({ formid: 'HAFLOW_TASK_SYNC', data: { IsAutoSubmitAndAudit: false, Model: { FBILLNO: req.entityId, FSYNCSTATUS: req.status, FNOTE: req.summary, FIDEMPOTENCYKEY: req.idempotencyKey } } });
    const secret = process.env.KINGDEE_APP_SECRET || '';
    return {
      method: 'POST', url: process.env.KINGDEE_API_URL || source.endpoint,
      headers: { 'Content-Type': 'application/json', 'X-KDApi-AcctID': process.env.KINGDEE_ACCT_ID || '', 'X-KDApi-Signature': secret ? hmac(secret, body) : '', 'Idempotency-Key': req.idempotencyKey },
      body, protocolUsed: source.protocol || this.defaultProtocol, authSchemeUsed: this.authScheme,
    };
  }
  public parseOutboundResponse(status: number, raw: string): ParsedVendorResponse {
    if (status < 200 || status >= 300) return { ok: false, message: `金蝶接口返回 HTTP ${status}: ${raw.slice(0, 160)}` };
    const j = tryParseJson(raw);
    const rs = (j?.Result as Record<string, unknown> | undefined)?.ResponseStatus as { IsSuccess?: boolean; Errors?: Array<{ Message?: string }> } | undefined;
    if (rs && rs.IsSuccess === false) return { ok: false, vendorCode: 'K3_FAIL', message: `金蝶 K3Cloud 业务异常: ${rs.Errors?.map((e) => e.Message).filter(Boolean).join('；') || '保存失败'}` };
    return { ok: true, vendorCode: 'IsSuccess=true', message: '金蝶云单据状态同步成功' };
  }
}

export class WeaverOaAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'weaver-oa';
  public readonly sourceId = 'src-weaver-oa';
  public readonly vendorName = '泛微OA' as const;
  public readonly defaultProtocol = '非侵入式 UI 适配' as const;
  public readonly authScheme = 'Weaver Ecology AppId + Bearer Token + HMAC-SHA256';
  public readonly requiredEnvVars = ['WEAVER_OA_URL', 'WEAVER_APP_ID', 'WEAVER_TOKEN'];
  public readonly webhookSecretEnvVar = 'WEAVER_TOKEN';
  public readonly isIntranetSystem = true;

  public checkCredentials = (s: Source) => standardCredentialCheck(this, s);
  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const token = process.env[this.webhookSecretEnvVar];
    const alg = 'HMAC-SHA256(timestamp:rawBody)';
    if (!token) return missingSecretResult(this.webhookSecretEnvVar, alg);
    const sig = readHeader(ctx.headers, 'x-weaver-signature'), ts = readHeader(ctx.headers, 'x-weaver-timestamp');
    if (!sig || !ts) return reject(alg, '泛微 OA 回调缺少 X-Weaver-Signature 或 X-Weaver-Timestamp');
    const tsNum = Number(ts);
    const tsMs = tsNum > 1e12 ? tsNum : tsNum * 1000;
    if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 5 * 60 * 1000) {
      return reject(alg, '泛微 OA Webhook 时间戳超出 ±5 分钟有效窗口，疑似重放请求');
    }
    return safeEqualString(sig.toLowerCase(), hmac(token, `${ts}:${ctx.rawBody}`).toLowerCase()) ? verified(alg, '泛微 OA Webhook 验签通过') : reject(alg, '泛微 OA Webhook 签名不匹配');
  }
  public extractExternalPrimaryKey(p: Record<string, unknown>, m: Record<string, unknown>) {
    const dataObj = p.data && typeof p.data === 'object' && !Array.isArray(p.data) ? (p.data as Record<string, unknown>) : null;
    const flowId = p.flowid || p.flowId;
    const syscode = p.syscode || p.sysCode;
    const k = m.sourceExternalId || p.requestId || p.requestid || p.workflowRequestId || dataObj?.requestId || dataObj?.requestid || (syscode && flowId ? `${String(syscode)}:${String(flowId)}` : flowId);
    return k ? String(k) : null;
  }
  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const mode = source.protocol || this.defaultProtocol;
    return {
      method: 'POST', url: process.env.WEAVER_OA_URL || source.endpoint,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.WEAVER_TOKEN || ''}`, 'X-Weaver-AppId': process.env.WEAVER_APP_ID || '', 'X-Integration-Mode': mode, 'Idempotency-Key': req.idempotencyKey },
      body: JSON.stringify({ requestId: req.entityId, remark: `[HAFlow 状态同步: ${req.status}] ${req.summary}`, integrationMode: mode, idempotencyKey: req.idempotencyKey }),
      protocolUsed: mode, authSchemeUsed: this.authScheme,
    };
  }
  public parseOutboundResponse(status: number, raw: string): ParsedVendorResponse {
    if (status < 200 || status >= 300) return { ok: false, message: `泛微 OA 返回 HTTP ${status}: ${raw.slice(0, 160)}` };
    const j = tryParseJson(raw);
    if (j && (j.status === false || (j.code !== undefined && String(j.code) !== '0' && String(j.code) !== '200'))) {
      return { ok: false, vendorCode: String(j.code ?? 'FALSE'), message: `泛微 OA 业务拒绝: ${String(j.message || j.msg || '审批流状态回写失败')}` };
    }
    return { ok: true, vendorCode: 'OK', message: '泛微 OA 流程节点回写成功' };
  }
}

export class TencentMeetingAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'tencent-meeting';
  public readonly sourceId = 'src-meeting';
  public readonly vendorName = '腾讯会议' as const;
  public readonly defaultProtocol = '文件上传' as const;
  public readonly authScheme = 'Tencent Meeting TC3-HMAC-SHA256 (X-TC-Key/Timestamp/Nonce/Signature)';
  public readonly requiredEnvVars = ['TENCENT_MEETING_SECRET_ID', 'TENCENT_MEETING_SECRET_KEY'];
  public readonly webhookSecretEnvVar = 'TENCENT_MEETING_SECRET_KEY';
  public readonly isIntranetSystem = false;

  public checkCredentials = (s: Source) => standardCredentialCheck(this, s);
  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const webhookToken = process.env.TENCENT_MEETING_WEBHOOK_TOKEN;
    const secretKey = process.env[this.webhookSecretEnvVar];
    const alg = 'Tencent Meeting SHA1 / TC3-HMAC-SHA256';
    if (!webhookToken && !secretKey) return missingSecretResult(this.webhookSecretEnvVar, alg);
    const sig = readHeader(ctx.headers, 'x-tc-signature') || readHeader(ctx.headers, 'signature');
    const ts = readHeader(ctx.headers, 'x-tc-timestamp') || readHeader(ctx.headers, 'timestamp');
    const nonce = readHeader(ctx.headers, 'x-tc-nonce') || readHeader(ctx.headers, 'nonce');
    if (!sig || !ts || !nonce) return reject(alg, '腾讯会议回调缺少 Signature/Timestamp/Nonce');
    if (webhookToken) {
      const pf = typeof ctx.payload?.payload === 'string' ? ctx.payload.payload : '';
      const sha1 = (d: string) => crypto.createHash('sha1').update([webhookToken, ts, nonce, d].sort().join(''), 'utf8').digest('hex');
      if (safeEqualString(sig.toLowerCase(), sha1(ctx.rawBody).toLowerCase()) || (pf && safeEqualString(sig.toLowerCase(), sha1(pf).toLowerCase()))) {
        return verified('SHA1(token,timestamp,nonce,data)', '腾讯会议官方 Webhook SHA1 验签通过');
      }
    }
    if (secretKey && safeEqualString(sig, hmac(secretKey, `POST\nX-TC-Timestamp=${ts}&X-TC-Nonce=${nonce}\n${ctx.rawBody}`, 'base64'))) {
      return verified('TC3-HMAC-SHA256', '腾讯会议 Webhook TC3-HMAC-SHA256 验签通过');
    }
    return reject(alg, '腾讯会议 Webhook 签名校验失败');
  }
  public extractExternalPrimaryKey(p: Record<string, unknown>, m: Record<string, unknown>) {
    const k = m.sourceExternalId || p.meeting_code || p.meeting_id;
    return k ? String(k) : null;
  }
  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const url = process.env.TENCENT_MEETING_API_URL || source.endpoint;
    const ts = String(Math.floor(Date.now() / 1000)), nonce = String(Math.floor(Math.random() * 1e9));
    const secretId = process.env.TENCENT_MEETING_SECRET_ID || '', secretKey = process.env.TENCENT_MEETING_SECRET_KEY || '';
    const body = JSON.stringify({ meeting_code: req.entityId, summary_status: req.status, action_summary: req.summary });
    let uri = '/v1/meetings';
    try { const u = new URL(url); uri = `${u.pathname}${u.search}`; } catch { /* fallback */ }
    const sigHex = secretKey ? hmac(secretKey, `POST\nX-TC-Key=${secretId}&X-TC-Nonce=${nonce}&X-TC-Timestamp=${ts}\n${uri}\n${body}`) : '';
    const headers: Record<string, string> = {
      'Content-Type': 'application/json', 'X-TC-Key': secretId, 'X-TC-Timestamp': ts, 'X-TC-Nonce': nonce,
      'X-TC-Registered': '1', 'X-TC-Signature': sigHex ? Buffer.from(sigHex, 'utf8').toString('base64') : '', 'Idempotency-Key': req.idempotencyKey,
    };
    if (process.env.TENCENT_MEETING_APP_ID) headers.AppId = process.env.TENCENT_MEETING_APP_ID;
    if (process.env.TENCENT_MEETING_SDK_ID) headers.SdkId = process.env.TENCENT_MEETING_SDK_ID;
    return { method: 'POST', url, headers, body, protocolUsed: source.protocol || this.defaultProtocol, authSchemeUsed: this.authScheme };
  }
  public parseOutboundResponse(status: number, raw: string): ParsedVendorResponse {
    if (status < 200 || status >= 300) return { ok: false, message: `腾讯会议 API 返回 HTTP ${status}: ${raw.slice(0, 160)}` };
    const errInfo = tryParseJson(raw)?.error_info as { error_code?: number; message?: string } | undefined;
    if (errInfo) return { ok: false, vendorCode: errInfo.error_code, message: `腾讯会议业务错误 (${String(errInfo.error_code)}): ${String(errInfo.message || '未知错误')}` };
    return { ok: true, vendorCode: 0, message: '腾讯会议纪要状态同步成功' };
  }
}

const ADAPTER_LIST: EnterpriseConnectorAdapter[] = [
  new DingTalkAdapter(), new FeishuAdapter(), new WeComAdapter(), new SapAdapter(),
  new YonyouAdapter(), new KingdeeAdapter(), new WeaverOaAdapter(), new TencentMeetingAdapter(),
];

export const listConnectorAdapters = (): EnterpriseConnectorAdapter[] => ADAPTER_LIST;

export function getConnectorAdapter(codeOrId: string): EnterpriseConnectorAdapter | null {
  const key = (codeOrId || '').trim().toLowerCase();
  return ADAPTER_LIST.find((a) => a.code === key || a.sourceId.toLowerCase() === key || a.vendorName.toLowerCase() === key) || null;
}
