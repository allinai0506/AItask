import crypto from 'node:crypto';
import { Source } from '../../../src/types/domain';
import {
  AdapterCredentialCheck,
  ConnectorVendorCode,
  EnterpriseConnectorAdapter,
  OutboundDispatchPayload,
  OutboundHttpRequest,
  ParsedVendorResponse,
  WebhookVerificationContext,
  WebhookVerificationResult,
} from './types';

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? String(v[0] || '') : String(v || '');
    }
  }
  return '';
}

function readQuery(
  query: Record<string, string | string[] | undefined> | undefined,
  name: string
): string {
  if (!query) return '';
  const v = query[name];
  return Array.isArray(v) ? String(v[0] || '') : String(v || '');
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function tryParseJson(rawBody: string): Record<string, unknown> | null {
  try {
    return JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function strictSignatureMode(): boolean {
  return (
    process.env.CONNECTOR_STRICT_WEBHOOK_SIGNATURE === 'true' ||
    process.env.NODE_ENV === 'production'
  );
}

function missingSecretResult(envVar: string, algorithm: string): WebhookVerificationResult {
  if (strictSignatureMode()) {
    return {
      valid: false,
      mode: 'rejected',
      algorithm,
      reason: `严格验签模式已开启，但未配置环境变量 ${envVar}，拒绝接收未验签 Webhook`,
    };
  }
  return {
    valid: true,
    mode: 'unverified_no_secret',
    algorithm,
    reason: `未配置 ${envVar}（开发/契约测试模式跳过验签；生产环境配置该密钥后将强制执行 ${algorithm} 校验）`,
  };
}

function standardCredentialCheck(
  adapter: EnterpriseConnectorAdapter,
  source: Source
): AdapterCredentialCheck {
  const required = source.requiredEnvVars?.length ? source.requiredEnvVars : adapter.requiredEnvVars;
  const missingEnvVars = required.filter((k) => !process.env[k]);
  const hasWebhookSecret = Boolean(process.env[adapter.webhookSecretEnvVar]);
  const ready = missingEnvVars.length === 0 && required.length > 0;
  // Production verification is ONLY true when credentials exist AND a live HTTP sync actually succeeded
  const hasLiveSuccess = source.recentSyncLogs.some(
    (log) => log.status === '成功' && log.message.includes('实时')
  );
  const productionVerified = ready && hasLiveSuccess;

  return {
    ready,
    productionVerified,
    missingEnvVars,
    hasWebhookSecret,
    authScheme: adapter.authScheme,
    detail: ready
      ? productionVerified
        ? `${adapter.vendorName} 生产凭据已就绪且完成实时联调验证`
        : `${adapter.vendorName} 凭据已配置，待执行一次实时连接验证`
      : `生产连接尚未验证：缺少环境变量 ${missingEnvVars.join(', ')}`,
  };
}

// ============================================================================
// 1. 钉钉 DingTalk Adapter (Webhook + REST API, HMAC-SHA256)
// ============================================================================
export class DingTalkAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'dingtalk';
  public readonly sourceId = 'src-dingtalk';
  public readonly vendorName = '钉钉' as const;
  public readonly defaultProtocol = 'Webhook' as const;
  public readonly authScheme = 'HMAC-SHA256 (timestamp + secret) + AppKey';
  public readonly requiredEnvVars = ['DINGTALK_APP_KEY', 'DINGTALK_APP_SECRET', 'DINGTALK_WEBHOOK_URL'];
  public readonly webhookSecretEnvVar = 'DINGTALK_APP_SECRET';
  public readonly isIntranetSystem = false;

  public checkCredentials(source: Source): AdapterCredentialCheck {
    return standardCredentialCheck(this, source);
  }

  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const secret = process.env[this.webhookSecretEnvVar];
    const algorithm = 'HMAC-SHA256(timestamp\\nsecret -> Base64)';
    if (!secret) return missingSecretResult(this.webhookSecretEnvVar, algorithm);

    const timestamp = readHeader(ctx.headers, 'timestamp') || readQuery(ctx.query, 'timestamp');
    const sign = readHeader(ctx.headers, 'sign') || readQuery(ctx.query, 'sign');
    if (!timestamp || !sign) {
      return { valid: false, mode: 'rejected', algorithm, reason: '钉钉回调缺少 timestamp 或 sign 请求头' };
    }
    const tsNum = Number(timestamp);
    if (!Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > 5 * 60 * 1000) {
      return { valid: false, mode: 'rejected', algorithm, reason: '钉钉回调 timestamp 超出 5 分钟防重放窗口' };
    }
    const expected = crypto.createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64');
    if (!safeEqualString(sign, expected)) {
      return { valid: false, mode: 'rejected', algorithm, reason: '钉钉 HMAC-SHA256 签名校验不匹配' };
    }
    return { valid: true, mode: 'verified', algorithm, reason: '钉钉 Webhook HMAC-SHA256 验签通过' };
  }

  public extractExternalPrimaryKey(payload: Record<string, unknown>, mapped: Record<string, unknown>): string | null {
    const msg = payload.msg as Record<string, unknown> | undefined;
    const key = mapped.sourceExternalId || msg?.conversationId || payload.msgId || payload.processInstanceId;
    return key ? String(key) : null;
  }

  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const baseUrl = process.env.DINGTALK_WEBHOOK_URL || source.endpoint;
    const secret = process.env.DINGTALK_APP_SECRET || '';
    const ts = String(Date.now());
    let finalUrl = baseUrl;
    if (secret && baseUrl.startsWith('http')) {
      const sign = encodeURIComponent(
        crypto.createHmac('sha256', secret).update(`${ts}\n${secret}`).digest('base64')
      );
      finalUrl = `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}timestamp=${ts}&sign=${sign}`;
    }
    const title = req.title || `[HAFlow ${req.kind === 'reminder_message' ? '自动催办' : '状态回写'}] ${req.entityId}`;
    const body = JSON.stringify({
      msgtype: 'markdown',
      markdown: {
        title,
        text: `### ${title}\n- **单据/任务ID**: ${req.entityId}\n- **当前状态**: ${req.status}${
          req.recipient ? `\n- **责任人**: @${req.recipient}` : ''
        }\n- **详情**: ${req.summary}`,
      },
      at: { isAtAll: false },
    });
    return {
      method: 'POST',
      url: finalUrl,
      headers: {
        'Content-Type': 'application/json',
        'X-HAFlow-Vendor': 'dingtalk',
        'X-DingTalk-AppKey': process.env.DINGTALK_APP_KEY || '',
        'Idempotency-Key': req.idempotencyKey,
      },
      body,
      protocolUsed: source.protocol || this.defaultProtocol,
      authSchemeUsed: this.authScheme,
    };
  }

  public parseOutboundResponse(httpStatus: number, rawBody: string): ParsedVendorResponse {
    if (httpStatus < 200 || httpStatus >= 300) {
      return { ok: false, message: `钉钉网关返回 HTTP ${httpStatus}: ${rawBody.slice(0, 160)}` };
    }
    const json = tryParseJson(rawBody);
    if (json && typeof json.errcode === 'number' && json.errcode !== 0) {
      return {
        ok: false,
        vendorCode: json.errcode,
        message: `钉钉业务错误 errcode=${json.errcode}: ${String(json.errmsg || '未知错误')}`,
      };
    }
    return {
      ok: true,
      vendorCode: 0,
      externalReceiptId: json?.request_id ? String(json.request_id) : undefined,
      message: '钉钉消息/状态回写已获服务端确认 (errcode=0)',
    };
  }
}

// ============================================================================
// 2. 飞书 Feishu / Lark Adapter (Webhook + REST API, SHA256 / HMAC-SHA256)
// ============================================================================
export class FeishuAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'feishu';
  public readonly sourceId = 'src-feishu';
  public readonly vendorName = '飞书' as const;
  public readonly defaultProtocol = 'Webhook' as const;
  public readonly authScheme = 'Feishu v2 Signature (SHA256 / HMAC-SHA256) + App Secret';
  public readonly requiredEnvVars = ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_WEBHOOK_URL'];
  public readonly webhookSecretEnvVar = 'FEISHU_APP_SECRET';
  public readonly isIntranetSystem = false;

  public checkCredentials(source: Source): AdapterCredentialCheck {
    return standardCredentialCheck(this, source);
  }

  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const secret = process.env[this.webhookSecretEnvVar];
    const algorithm = 'SHA256(timestamp + nonce + secret + rawBody)';
    if (!secret) return missingSecretResult(this.webhookSecretEnvVar, algorithm);

    const timestamp = readHeader(ctx.headers, 'x-lark-request-timestamp');
    const nonce = readHeader(ctx.headers, 'x-lark-request-nonce');
    const sig = readHeader(ctx.headers, 'x-lark-signature');
    if (!timestamp || !nonce || !sig) {
      return { valid: false, mode: 'rejected', algorithm, reason: '飞书回调缺少 X-Lark-Request-Timestamp/Nonce/Signature' };
    }
    const expected = crypto.createHash('sha256').update(`${timestamp}${nonce}${secret}${ctx.rawBody}`).digest('hex');
    if (!safeEqualString(sig.toLowerCase(), expected.toLowerCase())) {
      return { valid: false, mode: 'rejected', algorithm, reason: '飞书事件签名 X-Lark-Signature 校验失败' };
    }
    return { valid: true, mode: 'verified', algorithm, reason: '飞书事件回调 SHA256 验签通过' };
  }

  public extractExternalPrimaryKey(payload: Record<string, unknown>, mapped: Record<string, unknown>): string | null {
    const header = payload.header as Record<string, unknown> | undefined;
    const key = mapped.sourceExternalId || header?.event_id || payload.event_id;
    return key ? String(key) : null;
  }

  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const url = process.env.FEISHU_WEBHOOK_URL || source.endpoint;
    const secret = process.env.FEISHU_APP_SECRET || '';
    const tsSec = String(Math.floor(Date.now() / 1000));
    const sign = secret
      ? crypto.createHmac('sha256', `${tsSec}\n${secret}`).update('').digest('base64')
      : undefined;

    const body = JSON.stringify({
      ...(sign ? { timestamp: tsSec, sign } : {}),
      msg_type: 'interactive',
      card: {
        header: {
          title: {
            tag: 'plain_text',
            content: req.title || `HAFlow 协同通知 · ${req.entityId}`,
          },
          template: req.kind === 'reminder_message' ? 'orange' : 'blue',
        },
        elements: [
          {
            tag: 'div',
            text: {
              tag: 'lark_md',
              content: `**事项编号**：${req.entityId}\n**状态**：${req.status}${
                req.recipient ? `\n**责任人**：${req.recipient}` : ''
              }\n**摘要**：${req.summary}`,
            },
          },
        ],
      },
    });

    return {
      method: 'POST',
      url,
      headers: {
        'Content-Type': 'application/json',
        'X-HAFlow-Vendor': 'feishu',
        'X-Feishu-App-Id': process.env.FEISHU_APP_ID || '',
        'Idempotency-Key': req.idempotencyKey,
      },
      body,
      protocolUsed: source.protocol || this.defaultProtocol,
      authSchemeUsed: this.authScheme,
    };
  }

  public parseOutboundResponse(httpStatus: number, rawBody: string): ParsedVendorResponse {
    if (httpStatus < 200 || httpStatus >= 300) {
      return { ok: false, message: `飞书网关返回 HTTP ${httpStatus}: ${rawBody.slice(0, 160)}` };
    }
    const json = tryParseJson(rawBody);
    const code = json?.code ?? json?.StatusCode;
    if (code !== undefined && Number(code) !== 0) {
      return {
        ok: false,
        vendorCode: Number(code),
        message: `飞书业务错误 code=${String(code)}: ${String(json?.msg || json?.StatusMessage || '调用失败')}`,
      };
    }
    return {
      ok: true,
      vendorCode: 0,
      externalReceiptId: json?.data && typeof json.data === 'object' ? String((json.data as Record<string, unknown>).message_id || '') || undefined : undefined,
      message: '飞书卡片消息/状态同步成功 (code=0)',
    };
  }
}

// ============================================================================
// 3. 企业微信 WeCom Adapter (Webhook + REST API, SHA1 sorted-token verify)
// ============================================================================
export class WeComAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'wecom';
  public readonly sourceId = 'src-wecom';
  public readonly vendorName = '企业微信' as const;
  public readonly defaultProtocol = 'Webhook' as const;
  public readonly authScheme = 'WeCom Callback SHA1 + CorpID/Webhook Key';
  public readonly requiredEnvVars = ['WECOM_CORP_ID', 'WECOM_AGENT_SECRET', 'WECOM_WEBHOOK_URL'];
  public readonly webhookSecretEnvVar = 'WECOM_AGENT_SECRET';
  public readonly isIntranetSystem = false;

  public checkCredentials(source: Source): AdapterCredentialCheck {
    return standardCredentialCheck(this, source);
  }

  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const token = process.env[this.webhookSecretEnvVar];
    const algorithm = 'SHA1(sort(token, timestamp, nonce, body))';
    if (!token) return missingSecretResult(this.webhookSecretEnvVar, algorithm);

    const sig = readHeader(ctx.headers, 'x-wecom-signature') || readQuery(ctx.query, 'msg_signature');
    const timestamp = readHeader(ctx.headers, 'x-wecom-timestamp') || readQuery(ctx.query, 'timestamp');
    const nonce = readHeader(ctx.headers, 'x-wecom-nonce') || readQuery(ctx.query, 'nonce');
    if (!sig || !timestamp || !nonce) {
      return { valid: false, mode: 'rejected', algorithm, reason: '企业微信回调缺少 msg_signature/timestamp/nonce' };
    }
    const contentToSign = typeof ctx.payload.Encrypt === 'string' ? ctx.payload.Encrypt : ctx.rawBody;
    const sorted = [token, timestamp, nonce, contentToSign].sort().join('');
    const expected = crypto.createHash('sha1').update(sorted).digest('hex');
    if (!safeEqualString(sig.toLowerCase(), expected.toLowerCase())) {
      return { valid: false, mode: 'rejected', algorithm, reason: '企业微信 SHA1 签名校验失败' };
    }
    return { valid: true, mode: 'verified', algorithm, reason: '企业微信 Webhook SHA1 验签通过' };
  }

  public extractExternalPrimaryKey(payload: Record<string, unknown>, mapped: Record<string, unknown>): string | null {
    const key = mapped.sourceExternalId || payload.ExternalChatId || payload.MsgId;
    return key ? String(key) : null;
  }

  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const url = process.env.WECOM_WEBHOOK_URL || source.endpoint;
    const body = JSON.stringify({
      msgtype: 'markdown',
      markdown: {
        content: `**${req.title || `HAFlow 协同通知 (${req.entityId})`}**\n> 任务编号：<font color="info">${req.entityId}</font>\n> 状态：${req.status}${
          req.recipient ? `\n> 责任人：${req.recipient}` : ''
        }\n> 摘要：${req.summary}`,
      },
    });
    return {
      method: 'POST',
      url,
      headers: {
        'Content-Type': 'application/json',
        'X-HAFlow-Vendor': 'wecom',
        'X-WeCom-CorpId': process.env.WECOM_CORP_ID || '',
        'Idempotency-Key': req.idempotencyKey,
      },
      body,
      protocolUsed: source.protocol || this.defaultProtocol,
      authSchemeUsed: this.authScheme,
    };
  }

  public parseOutboundResponse(httpStatus: number, rawBody: string): ParsedVendorResponse {
    if (httpStatus < 200 || httpStatus >= 300) {
      return { ok: false, message: `企业微信网关返回 HTTP ${httpStatus}: ${rawBody.slice(0, 160)}` };
    }
    const json = tryParseJson(rawBody);
    if (json && typeof json.errcode === 'number' && json.errcode !== 0) {
      return {
        ok: false,
        vendorCode: json.errcode,
        message: `企业微信业务错误 errcode=${json.errcode}: ${String(json.errmsg || '调用失败')}`,
      };
    }
    return {
      ok: true,
      vendorCode: 0,
      externalReceiptId: json?.msgid ? String(json.msgid) : undefined,
      message: '企业微信消息推送已确认 (errcode=0)',
    };
  }
}

// ============================================================================
// 4. SAP S/4HANA Adapter (Web Service SOAP / OData, Intranet-capable)
// ============================================================================
export class SapAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'sap';
  public readonly sourceId = 'src-sap';
  public readonly vendorName = 'SAP' as const;
  public readonly defaultProtocol = 'Web Service (SOAP)' as const;
  public readonly authScheme = 'SAP Bearer/OAuth2 + x-sap-client + HMAC-SHA256 Webhook';
  public readonly requiredEnvVars = ['SAP_ODATA_URL', 'SAP_CLIENT_ID', 'SAP_API_TOKEN'];
  public readonly webhookSecretEnvVar = 'SAP_API_TOKEN';
  public readonly isIntranetSystem = true;

  public checkCredentials(source: Source): AdapterCredentialCheck {
    return standardCredentialCheck(this, source);
  }

  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const secret = process.env[this.webhookSecretEnvVar];
    const algorithm = 'HMAC-SHA256(rawBody)';
    if (!secret) return missingSecretResult(this.webhookSecretEnvVar, algorithm);

    const sig = readHeader(ctx.headers, 'x-sap-signature');
    if (!sig) {
      return { valid: false, mode: 'rejected', algorithm, reason: 'SAP 事件网格回调缺少 X-SAP-Signature 请求头' };
    }
    const expected = crypto.createHmac('sha256', secret).update(ctx.rawBody).digest('hex');
    if (!safeEqualString(sig.toLowerCase(), expected.toLowerCase())) {
      return { valid: false, mode: 'rejected', algorithm, reason: 'SAP Webhook HMAC-SHA256 签名不匹配' };
    }
    return { valid: true, mode: 'verified', algorithm, reason: 'SAP Event Mesh Webhook 验签通过' };
  }

  public extractExternalPrimaryKey(payload: Record<string, unknown>, mapped: Record<string, unknown>): string | null {
    const key = mapped.sourceExternalId || payload.SalesOrder || payload.DocumentNumber;
    return key ? String(key) : null;
  }

  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const url = process.env.SAP_ODATA_URL || source.endpoint;
    const protocol = source.protocol || this.defaultProtocol;
    const isSoap = protocol === 'Web Service (SOAP)';

    if (isSoap) {
      const soapXml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:sap="urn:sap-com:document:sap:rfc:functions">',
        '  <soapenv:Header/>',
        '  <soapenv:Body>',
        '    <sap:Z_HAFLOW_STATUS_SYNC>',
        `      <IV_ENTITY_ID>${escapeXml(req.entityId)}</IV_ENTITY_ID>`,
        `      <IV_STATUS>${escapeXml(req.status)}</IV_STATUS>`,
        `      <IV_SUMMARY>${escapeXml(req.summary)}</IV_SUMMARY>`,
        `      <IV_IDEMPOTENCY_KEY>${escapeXml(req.idempotencyKey)}</IV_IDEMPOTENCY_KEY>`,
        '    </sap:Z_HAFLOW_STATUS_SYNC>',
        '  </soapenv:Body>',
        '</soapenv:Envelope>',
      ].join('\n');
      return {
        method: 'POST',
        url,
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          SOAPAction: '"urn:sap-com:document:sap:rfc:functions:Z_HAFLOW_STATUS_SYNC"',
          Authorization: `Bearer ${process.env.SAP_API_TOKEN || ''}`,
          'x-sap-client': process.env.SAP_CLIENT_ID || '100',
          'Idempotency-Key': req.idempotencyKey,
        },
        body: soapXml,
        protocolUsed: 'Web Service (SOAP)',
        authSchemeUsed: this.authScheme,
      };
    }

    return {
      method: 'POST',
      url,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${process.env.SAP_API_TOKEN || ''}`,
        'x-sap-client': process.env.SAP_CLIENT_ID || '100',
        'Idempotency-Key': req.idempotencyKey,
      },
      body: JSON.stringify({
        SalesOrder: req.entityId,
        SyncStatus: req.status,
        SummaryNote: req.summary,
      }),
      protocolUsed: protocol,
      authSchemeUsed: this.authScheme,
    };
  }

  public parseOutboundResponse(httpStatus: number, rawBody: string): ParsedVendorResponse {
    if (httpStatus < 200 || httpStatus >= 300) {
      return { ok: false, message: `SAP 网关返回 HTTP ${httpStatus}: ${rawBody.slice(0, 180)}` };
    }
    if (/<(?:soapenv:|soap:)?Fault>/i.test(rawBody)) {
      const faultMatch = rawBody.match(/<faultstring>([\s\S]*?)<\/faultstring>/i);
      return {
        ok: false,
        vendorCode: 'SOAP_FAULT',
        message: `SAP SOAP Fault: ${faultMatch?.[1]?.trim() || rawBody.slice(0, 160)}`,
      };
    }
    const json = tryParseJson(rawBody);
    if (json?.error) {
      return {
        ok: false,
        vendorCode: 'ODATA_ERROR',
        message: `SAP OData 业务异常: ${JSON.stringify(json.error).slice(0, 160)}`,
      };
    }
    return {
      ok: true,
      vendorCode: 'OK',
      message: 'SAP SOAP/OData 单据状态回写成功',
    };
  }
}

// ============================================================================
// 5. 用友 YonBIP / U8C Adapter (REST API, AppKey + HMAC-SHA256, Intranet)
// ============================================================================
export class YonyouAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'yonyou';
  public readonly sourceId = 'src-yonyou';
  public readonly vendorName = '用友' as const;
  public readonly defaultProtocol = 'REST API' as const;
  public readonly authScheme = 'YonBIP AppKey + HMAC-SHA256(timestamp + body)';
  public readonly requiredEnvVars = ['YONYOU_API_URL', 'YONYOU_APP_KEY', 'YONYOU_APP_SECRET'];
  public readonly webhookSecretEnvVar = 'YONYOU_APP_SECRET';
  public readonly isIntranetSystem = true;

  public checkCredentials(source: Source): AdapterCredentialCheck {
    return standardCredentialCheck(this, source);
  }

  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const secret = process.env[this.webhookSecretEnvVar];
    const algorithm = 'HMAC-SHA256(timestamp + rawBody)';
    if (!secret) return missingSecretResult(this.webhookSecretEnvVar, algorithm);

    const sig = readHeader(ctx.headers, 'x-yonyou-signature');
    const ts = readHeader(ctx.headers, 'x-yonyou-timestamp');
    if (!sig || !ts) {
      return { valid: false, mode: 'rejected', algorithm, reason: '用友回调缺少 X-Yonyou-Signature 或 X-Yonyou-Timestamp' };
    }
    const expected = crypto.createHmac('sha256', secret).update(`${ts}${ctx.rawBody}`).digest('hex');
    if (!safeEqualString(sig.toLowerCase(), expected.toLowerCase())) {
      return { valid: false, mode: 'rejected', algorithm, reason: '用友 YonBIP HMAC-SHA256 验签失败' };
    }
    return { valid: true, mode: 'verified', algorithm, reason: '用友 YonBIP Webhook 验签通过' };
  }

  public extractExternalPrimaryKey(payload: Record<string, unknown>, mapped: Record<string, unknown>): string | null {
    const key = mapped.sourceExternalId || payload.billNo || payload.voucherId;
    return key ? String(key) : null;
  }

  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const url = process.env.YONYOU_API_URL || source.endpoint;
    const ts = String(Date.now());
    const body = JSON.stringify({
      billNo: req.entityId,
      syncStatus: req.status,
      auditMemo: req.summary,
      idempotencyKey: req.idempotencyKey,
      sourceApp: 'HAFlow',
    });
    const secret = process.env.YONYOU_APP_SECRET || '';
    const signature = secret
      ? crypto.createHmac('sha256', secret).update(`${ts}${body}`).digest('hex')
      : '';

    return {
      method: 'POST',
      url,
      headers: {
        'Content-Type': 'application/json',
        'X-Yonyou-AppKey': process.env.YONYOU_APP_KEY || '',
        'X-Yonyou-Timestamp': ts,
        'X-Yonyou-Signature': signature,
        'Idempotency-Key': req.idempotencyKey,
      },
      body,
      protocolUsed: source.protocol || this.defaultProtocol,
      authSchemeUsed: this.authScheme,
    };
  }

  public parseOutboundResponse(httpStatus: number, rawBody: string): ParsedVendorResponse {
    if (httpStatus < 200 || httpStatus >= 300) {
      return { ok: false, message: `用友 YonBIP 返回 HTTP ${httpStatus}: ${rawBody.slice(0, 160)}` };
    }
    const json = tryParseJson(rawBody);
    if (json && json.code !== undefined && String(json.code) !== '200' && String(json.code) !== '0') {
      return {
        ok: false,
        vendorCode: String(json.code),
        message: `用友接口返回业务失败 code=${String(json.code)}: ${String(json.message || '未知错误')}`,
      };
    }
    return {
      ok: true,
      vendorCode: '200',
      externalReceiptId: json?.data && typeof json.data === 'object' ? String((json.data as Record<string, unknown>).id || '') || undefined : undefined,
      message: '用友 YonBIP 对账单据回写成功 (code=200)',
    };
  }
}

// ============================================================================
// 6. 金蝶云·苍穹 / K3 Cloud Adapter (JDBC / REST, Intranet)
// ============================================================================
export class KingdeeAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'kingdee';
  public readonly sourceId = 'src-kingdee';
  public readonly vendorName = '金蝶' as const;
  public readonly defaultProtocol = 'JDBC' as const;
  public readonly authScheme = 'Kingdee K3Cloud AcctID + AppSecret HMAC-SHA256';
  public readonly requiredEnvVars = ['KINGDEE_API_URL', 'KINGDEE_ACCT_ID', 'KINGDEE_APP_SECRET'];
  public readonly webhookSecretEnvVar = 'KINGDEE_APP_SECRET';
  public readonly isIntranetSystem = true;

  public checkCredentials(source: Source): AdapterCredentialCheck {
    return standardCredentialCheck(this, source);
  }

  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const secret = process.env[this.webhookSecretEnvVar];
    const algorithm = 'HMAC-SHA256(rawBody)';
    if (!secret) return missingSecretResult(this.webhookSecretEnvVar, algorithm);

    const sig = readHeader(ctx.headers, 'x-kingdee-signature');
    if (!sig) {
      return { valid: false, mode: 'rejected', algorithm, reason: '金蝶回调缺少 X-Kingdee-Signature 请求头' };
    }
    const expected = crypto.createHmac('sha256', secret).update(ctx.rawBody).digest('hex');
    if (!safeEqualString(sig.toLowerCase(), expected.toLowerCase())) {
      return { valid: false, mode: 'rejected', algorithm, reason: '金蝶 HMAC-SHA256 签名不匹配' };
    }
    return { valid: true, mode: 'verified', algorithm, reason: '金蝶 Webhook HMAC-SHA256 验签通过' };
  }

  public extractExternalPrimaryKey(payload: Record<string, unknown>, mapped: Record<string, unknown>): string | null {
    const key = mapped.sourceExternalId || payload.FBILLNO || payload.FID;
    return key ? String(key) : null;
  }

  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const url = process.env.KINGDEE_API_URL || source.endpoint;
    const body = JSON.stringify({
      formid: 'HAFLOW_TASK_SYNC',
      data: {
        IsAutoSubmitAndAudit: false,
        Model: {
          FBILLNO: req.entityId,
          FSYNCSTATUS: req.status,
          FNOTE: req.summary,
          FIDEMPOTENCYKEY: req.idempotencyKey,
        },
      },
    });
    const secret = process.env.KINGDEE_APP_SECRET || '';
    const sig = secret ? crypto.createHmac('sha256', secret).update(body).digest('hex') : '';
    return {
      method: 'POST',
      url,
      headers: {
        'Content-Type': 'application/json',
        'X-KDApi-AcctID': process.env.KINGDEE_ACCT_ID || '',
        'X-KDApi-Signature': sig,
        'Idempotency-Key': req.idempotencyKey,
      },
      body,
      protocolUsed: source.protocol || this.defaultProtocol,
      authSchemeUsed: this.authScheme,
    };
  }

  public parseOutboundResponse(httpStatus: number, rawBody: string): ParsedVendorResponse {
    if (httpStatus < 200 || httpStatus >= 300) {
      return { ok: false, message: `金蝶接口返回 HTTP ${httpStatus}: ${rawBody.slice(0, 160)}` };
    }
    const json = tryParseJson(rawBody);
    const respStatus = (json?.Result as Record<string, unknown> | undefined)?.ResponseStatus as
      | { IsSuccess?: boolean; Errors?: Array<{ Message?: string }> }
      | undefined;
    if (respStatus && respStatus.IsSuccess === false) {
      const errMsg = respStatus.Errors?.map((e) => e.Message).filter(Boolean).join('；') || '保存失败';
      return { ok: false, vendorCode: 'K3_FAIL', message: `金蝶 K3Cloud 业务异常: ${errMsg}` };
    }
    return { ok: true, vendorCode: 'IsSuccess=true', message: '金蝶云单据状态同步成功' };
  }
}

// ============================================================================
// 7. 泛微 OA Ecology Adapter (REST + Non-Invasive UI, Intranet)
// ============================================================================
export class WeaverOaAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'weaver-oa';
  public readonly sourceId = 'src-weaver-oa';
  public readonly vendorName = '泛微OA' as const;
  public readonly defaultProtocol = '非侵入式 UI 适配' as const;
  public readonly authScheme = 'Weaver Ecology AppId + Bearer Token + HMAC-SHA256';
  public readonly requiredEnvVars = ['WEAVER_OA_URL', 'WEAVER_APP_ID', 'WEAVER_TOKEN'];
  public readonly webhookSecretEnvVar = 'WEAVER_TOKEN';
  public readonly isIntranetSystem = true;

  public checkCredentials(source: Source): AdapterCredentialCheck {
    return standardCredentialCheck(this, source);
  }

  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const token = process.env[this.webhookSecretEnvVar];
    const algorithm = 'HMAC-SHA256(timestamp:rawBody)';
    if (!token) return missingSecretResult(this.webhookSecretEnvVar, algorithm);

    const sig = readHeader(ctx.headers, 'x-weaver-signature');
    const ts = readHeader(ctx.headers, 'x-weaver-timestamp');
    if (!sig || !ts) {
      return { valid: false, mode: 'rejected', algorithm, reason: '泛微 OA 回调缺少 X-Weaver-Signature 或 X-Weaver-Timestamp' };
    }
    const expected = crypto.createHmac('sha256', token).update(`${ts}:${ctx.rawBody}`).digest('hex');
    if (!safeEqualString(sig.toLowerCase(), expected.toLowerCase())) {
      return { valid: false, mode: 'rejected', algorithm, reason: '泛微 OA Webhook 签名不匹配' };
    }
    return { valid: true, mode: 'verified', algorithm, reason: '泛微 OA Webhook 验签通过' };
  }

  public extractExternalPrimaryKey(payload: Record<string, unknown>, mapped: Record<string, unknown>): string | null {
    const key = mapped.sourceExternalId || payload.requestId || payload.workflowRequestId;
    return key ? String(key) : null;
  }

  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const url = process.env.WEAVER_OA_URL || source.endpoint;
    const body = JSON.stringify({
      requestId: req.entityId,
      remark: `[HAFlow 状态同步: ${req.status}] ${req.summary}`,
      integrationMode: source.protocol || this.defaultProtocol,
      idempotencyKey: req.idempotencyKey,
    });
    return {
      method: 'POST',
      url,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.WEAVER_TOKEN || ''}`,
        'X-Weaver-AppId': process.env.WEAVER_APP_ID || '',
        'X-Integration-Mode': source.protocol || this.defaultProtocol,
        'Idempotency-Key': req.idempotencyKey,
      },
      body,
      protocolUsed: source.protocol || this.defaultProtocol,
      authSchemeUsed: this.authScheme,
    };
  }

  public parseOutboundResponse(httpStatus: number, rawBody: string): ParsedVendorResponse {
    if (httpStatus < 200 || httpStatus >= 300) {
      return { ok: false, message: `泛微 OA 返回 HTTP ${httpStatus}: ${rawBody.slice(0, 160)}` };
    }
    const json = tryParseJson(rawBody);
    if (json && (json.status === false || (json.code !== undefined && String(json.code) !== '0' && String(json.code) !== '200'))) {
      return {
        ok: false,
        vendorCode: String(json.code ?? 'FALSE'),
        message: `泛微 OA 业务拒绝: ${String(json.message || json.msg || '审批流状态回写失败')}`,
      };
    }
    return { ok: true, vendorCode: 'OK', message: '泛微 OA 流程节点回写成功' };
  }
}

// ============================================================================
// 8. 腾讯会议 Tencent Meeting Adapter (Cloud Webhook TC3-HMAC-SHA256 + File Upload)
// ============================================================================
export class TencentMeetingAdapter implements EnterpriseConnectorAdapter {
  public readonly code: ConnectorVendorCode = 'tencent-meeting';
  public readonly sourceId = 'src-meeting';
  public readonly vendorName = '腾讯会议' as const;
  public readonly defaultProtocol = '文件上传' as const;
  public readonly authScheme = 'Tencent Meeting TC3-HMAC-SHA256 (X-TC-Key/Timestamp/Nonce/Signature)';
  public readonly requiredEnvVars = ['TENCENT_MEETING_SECRET_ID', 'TENCENT_MEETING_SECRET_KEY'];
  public readonly webhookSecretEnvVar = 'TENCENT_MEETING_SECRET_KEY';
  public readonly isIntranetSystem = false;

  public checkCredentials(source: Source): AdapterCredentialCheck {
    return standardCredentialCheck(this, source);
  }

  public verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult {
    const webhookToken = process.env.TENCENT_MEETING_WEBHOOK_TOKEN;
    const secretKey = process.env[this.webhookSecretEnvVar];
    const algorithm = 'Tencent Meeting SHA1 / TC3-HMAC-SHA256';
    if (!webhookToken && !secretKey) return missingSecretResult(this.webhookSecretEnvVar, algorithm);

    const sig = readHeader(ctx.headers, 'x-tc-signature') || readHeader(ctx.headers, 'signature');
    const ts = readHeader(ctx.headers, 'x-tc-timestamp') || readHeader(ctx.headers, 'timestamp');
    const nonce = readHeader(ctx.headers, 'x-tc-nonce') || readHeader(ctx.headers, 'nonce');
    if (!sig || !ts || !nonce) {
      return { valid: false, mode: 'rejected', algorithm, reason: '腾讯会议回调缺少 Signature/Timestamp/Nonce' };
    }
    // 1. Official Tencent Meeting Webhook SHA1(sort([token, timestamp, nonce, data]))
    if (webhookToken) {
      const payloadField = typeof ctx.payload?.payload === 'string' ? ctx.payload.payload : '';
      const sha1Raw = crypto.createHash('sha1').update([webhookToken, ts, nonce, ctx.rawBody].sort().join(''), 'utf8').digest('hex');
      const sha1Payload = payloadField
        ? crypto.createHash('sha1').update([webhookToken, ts, nonce, payloadField].sort().join(''), 'utf8').digest('hex')
        : '';
      if (
        safeEqualString(sig.toLowerCase(), sha1Raw.toLowerCase()) ||
        (sha1Payload && safeEqualString(sig.toLowerCase(), sha1Payload.toLowerCase()))
      ) {
        return { valid: true, mode: 'verified', algorithm: 'SHA1(token,timestamp,nonce,data)', reason: '腾讯会议官方 Webhook SHA1 验签通过' };
      }
    }
    // 2. Compatible TC3-HMAC-SHA256 signature verification
    if (secretKey) {
      const stringToSign = `POST\nX-TC-Timestamp=${ts}&X-TC-Nonce=${nonce}\n${ctx.rawBody}`;
      const expected = crypto.createHmac('sha256', secretKey).update(stringToSign).digest('base64');
      if (safeEqualString(sig, expected)) {
        return { valid: true, mode: 'verified', algorithm: 'TC3-HMAC-SHA256', reason: '腾讯会议 Webhook TC3-HMAC-SHA256 验签通过' };
      }
    }
    return { valid: false, mode: 'rejected', algorithm, reason: '腾讯会议 Webhook 签名校验失败' };
  }

  public extractExternalPrimaryKey(payload: Record<string, unknown>, mapped: Record<string, unknown>): string | null {
    const key = mapped.sourceExternalId || payload.meeting_code || payload.meeting_id;
    return key ? String(key) : null;
  }

  public buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest {
    const url = process.env.TENCENT_MEETING_API_URL || source.endpoint;
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = String(Math.floor(Math.random() * 1e9));
    const secretId = process.env.TENCENT_MEETING_SECRET_ID || '';
    const secretKey = process.env.TENCENT_MEETING_SECRET_KEY || '';
    const appId = process.env.TENCENT_MEETING_APP_ID || '';
    const sdkId = process.env.TENCENT_MEETING_SDK_ID || '';
    const body = JSON.stringify({
      meeting_code: req.entityId,
      summary_status: req.status,
      action_summary: req.summary,
    });
    let requestUri = '/v1/meetings';
    try {
      const parsed = new URL(url);
      requestUri = `${parsed.pathname}${parsed.search}`;
    } catch {
      // keep fallback path
    }
    const headerString = `X-TC-Key=${secretId}&X-TC-Nonce=${nonce}&X-TC-Timestamp=${ts}`;
    const signStr = `POST\n${headerString}\n${requestUri}\n${body}`;
    const sigHex = secretKey ? crypto.createHmac('sha256', secretKey).update(signStr, 'utf8').digest('hex') : '';
    const sig = sigHex ? Buffer.from(sigHex, 'utf8').toString('base64') : '';

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-TC-Key': secretId,
      'X-TC-Timestamp': ts,
      'X-TC-Nonce': nonce,
      'X-TC-Registered': '1',
      'X-TC-Signature': sig,
      'Idempotency-Key': req.idempotencyKey,
    };
    if (appId) headers.AppId = appId;
    if (sdkId) headers.SdkId = sdkId;

    return {
      method: 'POST',
      url,
      headers,
      body,
      protocolUsed: source.protocol || this.defaultProtocol,
      authSchemeUsed: this.authScheme,
    };
  }

  public parseOutboundResponse(httpStatus: number, rawBody: string): ParsedVendorResponse {
    if (httpStatus < 200 || httpStatus >= 300) {
      return { ok: false, message: `腾讯会议 API 返回 HTTP ${httpStatus}: ${rawBody.slice(0, 160)}` };
    }
    const json = tryParseJson(rawBody);
    if (json?.error_info) {
      const errInfo = json.error_info as { error_code?: number; message?: string };
      return {
        ok: false,
        vendorCode: errInfo.error_code,
        message: `腾讯会议业务错误 (${String(errInfo.error_code)}): ${String(errInfo.message || '未知错误')}`,
      };
    }
    return { ok: true, vendorCode: 0, message: '腾讯会议纪要状态同步成功' };
  }
}

// ============================================================================
// Adapter Registry
// ============================================================================
const ADAPTER_LIST: EnterpriseConnectorAdapter[] = [
  new DingTalkAdapter(),
  new FeishuAdapter(),
  new WeComAdapter(),
  new SapAdapter(),
  new YonyouAdapter(),
  new KingdeeAdapter(),
  new WeaverOaAdapter(),
  new TencentMeetingAdapter(),
];

export function listConnectorAdapters(): EnterpriseConnectorAdapter[] {
  return ADAPTER_LIST;
}

export function getConnectorAdapter(codeOrId: string): EnterpriseConnectorAdapter | null {
  const key = (codeOrId || '').trim().toLowerCase();
  return (
    ADAPTER_LIST.find(
      (a) =>
        a.code === key ||
        a.sourceId.toLowerCase() === key ||
        a.vendorName.toLowerCase() === key
    ) || null
  );
}
