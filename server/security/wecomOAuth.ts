import crypto from 'node:crypto';
import type { User } from '../../src/types/domain';
import type { HAFlowDatabase } from '../db/database';
import type { SecurityService } from './auditAndRbac';
import { readConfiguredSecret } from './runtimeConfig';

export interface WeComOAuthPublicStatus {
  provider: 'wecom';
  providerName: string;
  configured: boolean;
  missingEnvVars: string[];
  callbackUrl: string;
}

interface PendingStateEntry {
  createdAtMs: number;
  openerOrigin: string | null;
  callbackUrl: string;
  pollToken: string;
}

type PendingPollEntry =
  | {
      status: 'pending';
      createdAtMs: number;
    }
  | {
      status: 'success';
      createdAtMs: number;
      settledAtMs: number;
      exchangeCode: string;
      userName: string;
    }
  | {
      status: 'error';
      createdAtMs: number;
      settledAtMs: number;
      code: string;
      error: string;
    };

interface PendingExchangeEntry {
  createdAtMs: number;
  userId: string;
  wecomUserId: string;
  wecomName: string;
}

const STATE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const EXCHANGE_TTL_MS = 60 * 1000; // 60 seconds
const WECOM_QR_AUTHORIZE_BASE = 'https://open.work.weixin.qq.com/wwopen/sso/qrConnect';
const WECOM_API_BASE = 'https://qyapi.weixin.qq.com/cgi-bin';

function normalizeBaseUrl(raw?: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

function sanitizeOrigin(raw?: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export class WeComOAuthService {
  private readonly fetchFn: typeof fetch;
  private readonly pendingStates = new Map<string, PendingStateEntry>();
  private readonly pendingPolls = new Map<string, PendingPollEntry>();
  private readonly pendingExchanges = new Map<string, PendingExchangeEntry>();

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    options?: { fetchImpl?: typeof fetch }
  ) {
    this.fetchFn = options?.fetchImpl || globalThis.fetch.bind(globalThis);
  }

  private getCredentials(): { corpId: string; agentId: string; agentSecret: string; missingEnvVars: string[] } {
    const corpId = readConfiguredSecret('WECOM_CORP_ID');
    const agentId = readConfiguredSecret('WECOM_AGENT_ID');
    const agentSecret = readConfiguredSecret('WECOM_AGENT_SECRET');
    const missingEnvVars: string[] = [];
    if (!corpId) missingEnvVars.push('WECOM_CORP_ID');
    if (!agentId) missingEnvVars.push('WECOM_AGENT_ID');
    if (!agentSecret) missingEnvVars.push('WECOM_AGENT_SECRET');
    return { corpId, agentId, agentSecret, missingEnvVars };
  }

  public getCallbackUrl(reqOrigin?: string): string {
    const appUrl = normalizeBaseUrl(process.env.APP_URL);
    const base = appUrl || normalizeBaseUrl(reqOrigin) || 'http://localhost:3000';
    return `${base}/api/auth/wecom/callback`;
  }

  public getPublicStatus(reqOrigin?: string): WeComOAuthPublicStatus {
    const { missingEnvVars } = this.getCredentials();
    return {
      provider: 'wecom',
      providerName: '企业微信',
      configured: missingEnvVars.length === 0,
      missingEnvVars,
      callbackUrl: this.getCallbackUrl(reqOrigin),
    };
  }

  private pruneExpired(nowMs = Date.now()) {
    for (const [key, entry] of this.pendingStates.entries()) {
      if (nowMs - entry.createdAtMs > STATE_TTL_MS) {
        this.pendingStates.delete(key);
      }
    }
    for (const [key, entry] of this.pendingPolls.entries()) {
      if (entry.status === 'pending') {
        if (nowMs - entry.createdAtMs > STATE_TTL_MS) {
          this.pendingPolls.delete(key);
        }
      } else if (nowMs - entry.settledAtMs > EXCHANGE_TTL_MS) {
        this.pendingPolls.delete(key);
      }
    }
    for (const [key, entry] of this.pendingExchanges.entries()) {
      if (nowMs - entry.createdAtMs > EXCHANGE_TTL_MS) {
        this.pendingExchanges.delete(key);
      }
    }
  }

  public createAuthorizationUrl(params?: {
    reqOrigin?: string;
    openerOrigin?: string;
  }):
    | { ok: true; url: string; embedUrl: string; state: string; pollToken: string; callbackUrl: string }
    | { ok: false; status: number; code: 'WECOM_OAUTH_NOT_CONFIGURED'; error: string; missingEnvVars: string[]; callbackUrl: string } {
    this.pruneExpired();
    const { corpId, agentId, missingEnvVars } = this.getCredentials();
    const callbackUrl = this.getCallbackUrl(params?.reqOrigin);

    if (missingEnvVars.length > 0) {
      return {
        ok: false,
        status: 503,
        code: 'WECOM_OAUTH_NOT_CONFIGURED',
        error: `企业微信 OAuth2 未完成服务端配置，缺少环境变量：${missingEnvVars.join(', ')}`,
        missingEnvVars,
        callbackUrl,
      };
    }

    const nowMs = Date.now();
    const state = crypto.randomBytes(24).toString('hex');
    const pollToken = crypto.randomBytes(24).toString('hex');
    const openerOrigin = sanitizeOrigin(params?.openerOrigin) || sanitizeOrigin(process.env.APP_URL) || sanitizeOrigin(params?.reqOrigin);

    this.pendingStates.set(state, {
      createdAtMs: nowMs,
      openerOrigin,
      callbackUrl,
      pollToken,
    });
    this.pendingPolls.set(pollToken, {
      status: 'pending',
      createdAtMs: nowMs,
    });

    const query = new URLSearchParams({
      appid: corpId,
      agentid: agentId,
      redirect_uri: callbackUrl,
      state,
    });

    const embedQuery = new URLSearchParams({
      appid: corpId,
      agentid: agentId,
      redirect_uri: callbackUrl,
      state,
      version: '1.2.7',
      login_type: 'jssdk',
      self_redirect: 'true',
    });

    return {
      ok: true,
      url: `${WECOM_QR_AUTHORIZE_BASE}?${query.toString()}`,
      embedUrl: `${WECOM_QR_AUTHORIZE_BASE}?${embedQuery.toString()}`,
      state,
      pollToken,
      callbackUrl,
    };
  }

  public pollAuthorizationResult(pollToken: string):
    | { status: 'pending' }
    | { status: 'success'; exchangeCode: string; userName: string }
    | { status: 'error'; code: string; error: string }
    | { status: 'expired' } {
    this.pruneExpired();
    const trimmed = String(pollToken || '').trim();
    if (!trimmed) return { status: 'expired' };
    const entry = this.pendingPolls.get(trimmed);
    if (!entry) return { status: 'expired' };
    if (entry.status === 'pending') {
      return { status: 'pending' };
    }
    // Single-use once settled
    this.pendingPolls.delete(trimmed);
    if (entry.status === 'success') {
      return { status: 'success', exchangeCode: entry.exchangeCode, userName: entry.userName };
    }
    return { status: 'error', code: entry.code, error: entry.error };
  }

  private settlePollError(pollToken: string, code: string, error: string) {
    const existing = this.pendingPolls.get(pollToken);
    this.pendingPolls.set(pollToken, {
      status: 'error',
      createdAtMs: existing?.createdAtMs ?? Date.now(),
      settledAtMs: Date.now(),
      code,
      error,
    });
  }

  private matchLocalUser(profile: {
    userid: string;
    email?: string;
    biz_mail?: string;
    name?: string;
  }): User | null {
    const activeUsers = this.db.getUsers().filter((u) => u.active);
    const candidateEmails = [profile.email, profile.biz_mail]
      .map((e) => String(e || '').trim().toLowerCase())
      .filter(Boolean);

    // 1. Primary match: enterprise email / biz_mail (case-insensitive)
    if (candidateEmails.length > 0) {
      const byEmail = activeUsers.find((u) => candidateEmails.includes(u.email.trim().toLowerCase()));
      if (byEmail) return byEmail;
    }

    // 2. Secondary match: exact user id or email local-part matching WeCom userid
    const normalizedWeComId = profile.userid.trim().toLowerCase();
    if (normalizedWeComId) {
      const byId = activeUsers.find(
        (u) =>
          u.id.toLowerCase() === normalizedWeComId ||
          u.id.toLowerCase() === `wecom:${normalizedWeComId}` ||
          u.email.split('@')[0].toLowerCase() === normalizedWeComId
      );
      if (byId) return byId;
    }

    // 3. Fallback match: exact full name ONLY when unique among active users
    const normalizedName = String(profile.name || '').trim();
    if (normalizedName) {
      const nameMatches = activeUsers.filter((u) => u.name.trim() === normalizedName);
      if (nameMatches.length === 1) return nameMatches[0];
    }

    return null;
  }

  public async handleCallback(params: {
    code: string;
    state: string;
    clientIp?: string;
  }): Promise<
    | { ok: true; exchangeCode: string; openerOrigin: string | null; userName: string }
    | { ok: false; code: string; error: string; openerOrigin: string | null }
  > {
    this.pruneExpired();
    const state = String(params.state || '').trim();
    const code = String(params.code || '').trim();
    const clientIp = params.clientIp || 'unknown';

    if (!state) {
      return { ok: false, code: 'INVALID_STATE', error: '缺少 OAuth 状态校验参数（state），请重新发起扫码登录', openerOrigin: null };
    }

    const stateEntry = this.pendingStates.get(state);
    this.pendingStates.delete(state); // Strictly single-use

    if (!stateEntry || Date.now() - stateEntry.createdAtMs > STATE_TTL_MS) {
      if (stateEntry?.pollToken) {
        this.settlePollError(
          stateEntry.pollToken,
          'INVALID_OR_EXPIRED_STATE',
          '授权会话已失效或已被使用，请关闭窗口后重新点击企业微信登录'
        );
      }
      this.security.recordAudit({
        actorType: 'human',
        actorId: 'wecom-oauth',
        actorName: '企业微信 OAuth 回调',
        category: '权限变更',
        entityType: 'Auth',
        entityId: 'WECOM_OAUTH',
        action: '企业微信 OAuth state 校验失败',
        result: '拒绝',
        detail: `来源 ${clientIp} 回调携带无效或已过期的 state 参数，已拦截以防范 CSRF/重放攻击。`,
      });
      return {
        ok: false,
        code: 'INVALID_OR_EXPIRED_STATE',
        error: '授权会话已失效或已被使用，请关闭窗口后重新点击企业微信登录',
        openerOrigin: stateEntry?.openerOrigin ?? null,
      };
    }

    const fail = (errCode: string, errMsg: string) => {
      this.settlePollError(stateEntry.pollToken, errCode, errMsg);
      return {
        ok: false as const,
        code: errCode,
        error: errMsg,
        openerOrigin: stateEntry.openerOrigin,
      };
    };

    if (!code) {
      return fail('MISSING_AUTH_CODE', '未收到企业微信授权码（code），可能您已取消授权');
    }

    const { corpId, agentSecret, missingEnvVars } = this.getCredentials();
    if (missingEnvVars.length > 0) {
      return fail('WECOM_OAUTH_NOT_CONFIGURED', `服务端未配置企业微信凭据（缺少 ${missingEnvVars.join(', ')}）`);
    }

    try {
      // Step 1: Exchange corpId + agentSecret for access_token
      const tokenUrl = `${WECOM_API_BASE}/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(agentSecret)}`;
      const tokenRes = await this.fetchFn(tokenUrl, { method: 'GET' });
      if (!tokenRes.ok) {
        return fail('WECOM_TOKEN_HTTP_ERROR', `无法连接企业微信认证接口（HTTP ${tokenRes.status}）`);
      }
      const tokenData = (await tokenRes.json()) as { errcode?: number; errmsg?: string; access_token?: string };
      if ((tokenData.errcode ?? 0) !== 0 || !tokenData.access_token) {
        return fail(
          'WECOM_TOKEN_API_ERROR',
          `获取企业微信 access_token 失败：${tokenData.errmsg || `errcode=${tokenData.errcode}`}`
        );
      }

      // Step 2: Resolve authorized member userid via auth/getuserinfo
      const userInfoUrl = `${WECOM_API_BASE}/auth/getuserinfo?access_token=${encodeURIComponent(tokenData.access_token)}&code=${encodeURIComponent(code)}`;
      const userInfoRes = await this.fetchFn(userInfoUrl, { method: 'GET' });
      if (!userInfoRes.ok) {
        return fail('WECOM_USERINFO_HTTP_ERROR', `查询企业微信扫码身份失败（HTTP ${userInfoRes.status}）`);
      }
      const userInfo = (await userInfoRes.json()) as {
        errcode?: number;
        errmsg?: string;
        userid?: string;
        UserId?: string;
        openid?: string;
        OpenId?: string;
      };
      const wecomUserId = String(userInfo.userid || userInfo.UserId || '').trim();
      if ((userInfo.errcode ?? 0) !== 0 || !wecomUserId) {
        const isExternal = Boolean(userInfo.openid || userInfo.OpenId);
        return fail(
          isExternal ? 'WECOM_EXTERNAL_USER_FORBIDDEN' : 'WECOM_USERINFO_API_ERROR',
          isExternal
            ? '仅限本企业内部通讯录成员使用企业微信登录，外部联系人无法访问'
            : `企业微信校验授权码失败：${userInfo.errmsg || `errcode=${userInfo.errcode}`}`
        );
      }

      // Step 3: Fetch member profile (email / biz_mail / name / status) via user/get
      const detailUrl = `${WECOM_API_BASE}/user/get?access_token=${encodeURIComponent(tokenData.access_token)}&userid=${encodeURIComponent(wecomUserId)}`;
      const detailRes = await this.fetchFn(detailUrl, { method: 'GET' });
      let profile: { userid: string; email?: string; biz_mail?: string; name?: string; status?: number } = {
        userid: wecomUserId,
      };
      if (detailRes.ok) {
        const detailData = (await detailRes.json()) as {
          errcode?: number;
          userid?: string;
          name?: string;
          email?: string;
          biz_mail?: string;
          status?: number;
        };
        if ((detailData.errcode ?? 0) === 0) {
          profile = {
            userid: detailData.userid || wecomUserId,
            email: detailData.email,
            biz_mail: detailData.biz_mail,
            name: detailData.name,
            status: detailData.status,
          };
        }
      }

      if (profile.status === 2) {
        this.security.recordAudit({
          actorType: 'human',
          actorId: `wecom:${wecomUserId}`,
          actorName: profile.name || wecomUserId,
          category: '权限变更',
          entityType: 'Auth',
          entityId: wecomUserId,
          action: '企业微信已禁用账号登录被拦截',
          result: '拒绝',
          detail: `企业微信成员 ${profile.name || wecomUserId} 在企微侧处于禁用状态，已拒绝签发会话。`,
        });
        return fail('WECOM_USER_DISABLED', '您的企业微信账号已被禁用，请联系企业管理员');
      }

      const matchedUser = this.matchLocalUser(profile);
      if (!matchedUser) {
        this.security.recordAudit({
          actorType: 'human',
          actorId: `wecom:${wecomUserId}`,
          actorName: profile.name || wecomUserId,
          category: '权限变更',
          entityType: 'Auth',
          entityId: wecomUserId,
          action: '企业微信成员未绑定本地启用账号',
          result: '拒绝',
          detail: `企业微信成员 ${profile.name || wecomUserId}（userid=${wecomUserId}，来源 ${clientIp}）未匹配到系统内已启用的员工邮箱/账号，已拒绝登录。`,
        });
        return fail(
          'WECOM_USER_NOT_MAPPED',
          `未在 HAFlow 组织通讯录中找到与企业微信成员「${profile.name || wecomUserId}」匹配的启用账号，请联系管理员先同步通讯录或核对企业邮箱`
        );
      }

      // Issue short-lived single-use opaque exchange code (never pass raw Bearer token through postMessage HTML)
      const nowMs = Date.now();
      const exchangeCode = crypto.randomBytes(24).toString('hex');
      this.pendingExchanges.set(exchangeCode, {
        createdAtMs: nowMs,
        userId: matchedUser.id,
        wecomUserId,
        wecomName: profile.name || matchedUser.name,
      });
      this.pendingPolls.set(stateEntry.pollToken, {
        status: 'success',
        createdAtMs: stateEntry.createdAtMs,
        settledAtMs: nowMs,
        exchangeCode,
        userName: matchedUser.name,
      });

      return {
        ok: true,
        exchangeCode,
        openerOrigin: stateEntry.openerOrigin,
        userName: matchedUser.name,
      };
    } catch (err) {
      return fail(
        'WECOM_OAUTH_NETWORK_ERROR',
        `企业微信认证通信异常：${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  public exchangeCodeForSession(exchangeCode: string, clientIp = 'unknown') {
    this.pruneExpired();
    const trimmed = String(exchangeCode || '').trim();
    if (!trimmed) {
      return {
        ok: false as const,
        status: 400,
        code: 'EXCHANGE_CODE_REQUIRED',
        error: '缺少企业微信一次性的授权交换码',
      };
    }

    const entry = this.pendingExchanges.get(trimmed);
    this.pendingExchanges.delete(trimmed); // Strictly single-use

    if (!entry || Date.now() - entry.createdAtMs > EXCHANGE_TTL_MS) {
      return {
        ok: false as const,
        status: 401,
        code: 'INVALID_OR_EXPIRED_EXCHANGE_CODE',
        error: '企业微信授权交换码无效或已过期，请重新扫码登录',
      };
    }

    const user = this.db.getUsers().find((u) => u.id === entry.userId && u.active);
    if (!user) {
      return {
        ok: false as const,
        status: 403,
        code: 'USER_INACTIVE_OR_MISSING',
        error: '目标员工账号已被停用或不存在，无法建立会话',
      };
    }

    return this.security.createSessionForUser(user, {
      authMethod: '企业微信 OAuth2 扫码登录签发服务端会话',
      clientIp,
      detail: `${user.name} 通过企业微信 OAuth2（userid=${entry.wecomUserId}，来源 ${clientIp}）完成扫码验签并建立服务端会话。`,
    });
  }

  public renderCallbackHtml(
    result:
      | { ok: true; exchangeCode: string; openerOrigin: string | null; userName: string }
      | { ok: false; code: string; error: string; openerOrigin: string | null }
  ): string {
    const payload = result.ok
      ? { type: 'WECOM_OAUTH_CALLBACK', exchangeCode: result.exchangeCode }
      : { type: 'WECOM_OAUTH_ERROR', code: result.code, error: result.error };

    const title = result.ok ? '企业微信授权成功' : '企业微信授权失败';
    const message = result.ok
      ? `欢迎回来，${result.userName}！主窗口正在自动完成登录，您可以安全关闭此窗口。`
      : result.error;

    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8fafc; color: #0f172a; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; }
    .card { max-width: 420px; width: 100%; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px; box-shadow: 0 4px 16px rgba(15, 23, 42, 0.06); }
    h1 { font-size: 16px; margin: 0 0 8px; color: ${result.ok ? '#047857' : '#b91c1c'}; }
    p { font-size: 13px; color: #475569; line-height: 1.6; margin: 0; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </div>
  <script>
    (function () {
      var payload = ${safeJsonForScript(payload)};
      try {
        if (typeof BroadcastChannel !== 'undefined') {
          var ch = new BroadcastChannel('haflow_wecom_oauth');
          ch.postMessage(payload);
          ch.close();
        }
      } catch (e) {}
      try {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage(payload, '*');
        }
      } catch (e) {}
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(payload, '*');
        }
      } catch (e) {}
      if (payload.type === 'WECOM_OAUTH_CALLBACK' && window.opener) {
        setTimeout(function () {
          try { window.close(); } catch (e) {}
        }, 400);
      }
    })();
  </script>
</body>
</html>`;
  }
}
