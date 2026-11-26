import { ConnectorProtocol, Source, SourceSystem } from '../../../src/types/domain';

export type ConnectorVendorCode =
  | 'dingtalk'
  | 'feishu'
  | 'wecom'
  | 'sap'
  | 'yonyou'
  | 'kingdee'
  | 'weaver-oa'
  | 'tencent-meeting';

export interface WebhookVerificationContext {
  headers: Record<string, string | string[] | undefined>;
  query?: Record<string, string | string[] | undefined>;
  rawBody: string;
  payload: Record<string, unknown>;
}

export interface WebhookVerificationResult {
  valid: boolean;
  mode: 'verified' | 'unverified_no_secret' | 'rejected';
  algorithm: string;
  reason: string;
}

export interface AdapterCredentialCheck {
  ready: boolean;
  productionVerified: boolean;
  missingEnvVars: string[];
  hasWebhookSecret: boolean;
  authScheme: string;
  detail: string;
}

export interface OutboundDispatchPayload {
  kind: 'status_writeback' | 'reminder_message';
  entityId: string;
  status: string;
  title?: string;
  summary: string;
  recipient?: string;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
}

export interface OutboundHttpRequest {
  method: 'POST' | 'PUT' | 'PATCH';
  url: string;
  headers: Record<string, string>;
  body: string;
  protocolUsed: ConnectorProtocol;
  authSchemeUsed: string;
}

export interface ParsedVendorResponse {
  ok: boolean;
  vendorCode?: string | number;
  externalReceiptId?: string;
  message: string;
}

export interface EnterpriseConnectorAdapter {
  readonly code: ConnectorVendorCode;
  readonly sourceId: string;
  readonly vendorName: SourceSystem;
  readonly defaultProtocol: ConnectorProtocol;
  readonly authScheme: string;
  readonly requiredEnvVars: string[];
  readonly webhookSecretEnvVar: string;
  readonly isIntranetSystem: boolean;

  checkCredentials(source: Source): AdapterCredentialCheck;
  verifyWebhookSignature(ctx: WebhookVerificationContext): WebhookVerificationResult;
  extractExternalPrimaryKey(
    payload: Record<string, unknown>,
    mapped: Record<string, unknown>
  ): string | null;
  buildOutboundRequest(req: OutboundDispatchPayload, source: Source): OutboundHttpRequest;
  parseOutboundResponse(httpStatus: number, rawBody: string): ParsedVendorResponse;
}
