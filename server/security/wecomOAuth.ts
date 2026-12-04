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

interface PendingStateEntry { createdAtMs: number; openerOrigin: string | null; callbackUrl: string; pollToken: string; }
type PendingPollEntry =
  | { status: 'pending'; createdAtMs: number }
  | { status: 'success'; createdAtMs: number; settledAtMs: number; exchangeCode: string; userName: string }
  | { status: 'error'; createdAtMs: number; settledAtMs: number; code: string; error: string };
interface PendingExchangeEntry { createdAtMs: number; userId: string; wecomUserId: string; wecomName: string; }

const STATE_TTL_MS = 5 * 60 * 1000;
const EXCHANGE_TTL_MS = 60 * 1000;
const WECOM_QR_AUTHORIZE_BASE = 'https://open.work.weixin.qq.com/wwopen/sso/qrConnect';
const WECOM_API_BASE = 'https://qyapi.weixin.qq.com/cgi-bin';

const normalizeBaseUrl = (raw?: string): string => String(raw || '').trim().replace(/\/+$/, '');
const sanitizeOrigin = (raw?: string): string | null => {
  const s = String(raw || '').trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch { return null; }
};
const escapeHtml = (t: string): string =>
  t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const safeJsonForScript = (v: unknown): string =>
  JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

export class WeComOAuthService {
  private readonly fetchFn: typeof fetch;
  private readonly pendingStates = new Map<string, PendingStateEntry>();
  private readonly pendingPolls = new Map<string, PendingPollEntry>();
  private readonly pendingExchanges = new Map<string, PendingExchangeEntry>();

  constructor(private readonly db: HAFlowDatabase, private readonly security: SecurityService, options?: { fetchImpl?: typeof fetch }) {
    this.fetchFn = options?.fetchImpl || globalThis.fetch.bind(globalThis);
  }

  private getCredentials() {
    const corpId = readConfiguredSecret('WECOM_CORP_ID');
    const agentId = readConfiguredSecret('WECOM_AGENT_ID');
    const agentSecret = readConfiguredSecret('WECOM_AGENT_SECRET');
    const missingEnvVars = [!corpId && 'WECOM_CORP_ID', !agentId && 'WECOM_AGENT_ID', !agentSecret && 'WECOM_AGENT_SECRET'].filter(Boolean) as string[];
    return { corpId, agentId, agentSecret, missingEnvVars };
  }

  public getCallbackUrl(reqOrigin?: string): string {
    return `${normalizeBaseUrl(process.env.APP_URL) || normalizeBaseUrl(reqOrigin) || 'http://localhost:3000'}/api/auth/wecom/callback`;
  }

  public getPublicStatus(reqOrigin?: string): WeComOAuthPublicStatus {
    const { missingEnvVars } = this.getCredentials();
    return { provider: 'wecom', providerName: '企业微信', configured: missingEnvVars.length === 0, missingEnvVars, callbackUrl: this.getCallbackUrl(reqOrigin) };
  }

  private pruneExpired(nowMs = Date.now()) {
    for (const [k, v] of this.pendingStates) if (nowMs - v.createdAtMs > STATE_TTL_MS) this.pendingStates.delete(k);
    for (const [k, v] of this.pendingPolls) {
      if (v.status === 'pending' ? nowMs - v.createdAtMs > STATE_TTL_MS : nowMs - v.settledAtMs > EXCHANGE_TTL_MS) this.pendingPolls.delete(k);
    }
    for (const [k, v] of this.pendingExchanges) if (nowMs - v.createdAtMs > EXCHANGE_TTL_MS) this.pendingExchanges.delete(k);
  }

  public createAuthorizationUrl(params?: { reqOrigin?: string; openerOrigin?: string }):
    | { ok: true; url: string; embedUrl: string; state: string; pollToken: string; callbackUrl: string }
    | { ok: false; status: number; code: 'WECOM_OAUTH_NOT_CONFIGURED'; error: string; missingEnvVars: string[]; callbackUrl: string } {
    this.pruneExpired();
    const { corpId, agentId, missingEnvVars } = this.getCredentials();
    const callbackUrl = this.getCallbackUrl(params?.reqOrigin);
    if (missingEnvVars.length > 0) {
      return { ok: false, status: 503, code: 'WECOM_OAUTH_NOT_CONFIGURED', error: `企业微信 OAuth2 未完成服务端配置，缺少环境变量：${missingEnvVars.join(', ')}`, missingEnvVars, callbackUrl };
    }
    const nowMs = Date.now();
    const state = crypto.randomBytes(24).toString('hex');
    const pollToken = crypto.randomBytes(24).toString('hex');
    const openerOrigin = sanitizeOrigin(params?.openerOrigin) || sanitizeOrigin(process.env.APP_URL) || sanitizeOrigin(params?.reqOrigin);
    this.pendingStates.set(state, { createdAtMs: nowMs, openerOrigin, callbackUrl, pollToken });
    this.pendingPolls.set(pollToken, { status: 'pending', createdAtMs: nowMs });
    const base = { appid: corpId, agentid: agentId, redirect_uri: callbackUrl, state };
    const query = new URLSearchParams(base);
    const embedQuery = new URLSearchParams({ ...base, version: '1.2.7', login_type: 'jssdk', self_redirect: 'true' });
    return { ok: true, url: `${WECOM_QR_AUTHORIZE_BASE}?${query}`, embedUrl: `${WECOM_QR_AUTHORIZE_BASE}?${embedQuery}`, state, pollToken, callbackUrl };
  }

  public pollAuthorizationResult(pollToken: string):
    | { status: 'pending' } | { status: 'success'; exchangeCode: string; userName: string }
    | { status: 'error'; code: string; error: string } | { status: 'expired' } {
    this.pruneExpired();
    const key = String(pollToken || '').trim();
    const entry = key ? this.pendingPolls.get(key) : undefined;
    if (!entry) return { status: 'expired' };
    if (entry.status === 'pending') return { status: 'pending' };
    this.pendingPolls.delete(key);
    return entry.status === 'success'
      ? { status: 'success', exchangeCode: entry.exchangeCode, userName: entry.userName }
      : { status: 'error', code: entry.code, error: entry.error };
  }

  private settlePollError(pollToken: string, code: string, error: string) {
    const existing = this.pendingPolls.get(pollToken);
    this.pendingPolls.set(pollToken, { status: 'error', createdAtMs: existing?.createdAtMs ?? Date.now(), settledAtMs: Date.now(), code, error });
  }

  private matchLocalUser(profile: { userid: string; email?: string; biz_mail?: string; name?: string }): User | null {
    const active = this.db.getUsers().filter((u) => u.active);
    const emails = [profile.email, profile.biz_mail].map((e) => String(e || '').trim().toLowerCase()).filter(Boolean);
    if (emails.length > 0) {
      const byEmail = active.find((u) => emails.includes(u.email.trim().toLowerCase()));
      if (byEmail) return byEmail;
    }
    const wid = profile.userid.trim().toLowerCase();
    if (wid) {
      const byId = active.find((u) => u.id.toLowerCase() === wid || u.id.toLowerCase() === `wecom:${wid}` || u.email.split('@')[0].toLowerCase() === wid);
      if (byId) return byId;
    }
    const name = String(profile.name || '').trim();
    if (name) {
      const matches = active.filter((u) => u.name.trim() === name);
      if (matches.length === 1) return matches[0];
    }
    return null;
  }

  public async handleCallback(params: { code: string; state: string; clientIp?: string }): Promise<
    | { ok: true; exchangeCode: string; openerOrigin: string | null; userName: string }
    | { ok: false; code: string; error: string; openerOrigin: string | null }
  > {
    this.pruneExpired();
    const state = String(params.state || '').trim();
    const code = String(params.code || '').trim();
    const clientIp = params.clientIp || 'unknown';
    if (!state) return { ok: false, code: 'INVALID_STATE', error: '缺少 OAuth 状态校验参数（state），请重新发起扫码登录', openerOrigin: null };

    const stateEntry = this.pendingStates.get(state);
    this.pendingStates.delete(state);
    if (!stateEntry || Date.now() - stateEntry.createdAtMs > STATE_TTL_MS) {
      const msg = '授权会话已失效或已被使用，请关闭窗口后重新点击企业微信登录';
      if (stateEntry?.pollToken) this.settlePollError(stateEntry.pollToken, 'INVALID_OR_EXPIRED_STATE', msg);
      this.security.recordAudit({
        actorType: 'human', actorId: 'wecom-oauth', actorName: '企业微信 OAuth 回调', category: '权限变更',
        entityType: 'Auth', entityId: 'WECOM_OAUTH', action: '企业微信 OAuth state 校验失败', result: '拒绝',
        detail: `来源 ${clientIp} 回调携带无效或已过期的 state 参数，已拦截以防范 CSRF/重放攻击。`,
      });
      return { ok: false, code: 'INVALID_OR_EXPIRED_STATE', error: msg, openerOrigin: stateEntry?.openerOrigin ?? null };
    }

    const fail = (errCode: string, errMsg: string) => {
      this.settlePollError(stateEntry.pollToken, errCode, errMsg);
      return { ok: false as const, code: errCode, error: errMsg, openerOrigin: stateEntry.openerOrigin };
    };
    if (!code) return fail('MISSING_AUTH_CODE', '未收到企业微信授权码（code），可能您已取消授权');
    const { corpId, agentSecret, missingEnvVars } = this.getCredentials();
    if (missingEnvVars.length > 0) return fail('WECOM_OAUTH_NOT_CONFIGURED', `服务端未配置企业微信凭据（缺少 ${missingEnvVars.join(', ')}）`);

    try {
      const tokenRes = await this.fetchFn(`${WECOM_API_BASE}/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(agentSecret)}`, { method: 'GET' });
      if (!tokenRes.ok) return fail('WECOM_TOKEN_HTTP_ERROR', `无法连接企业微信认证接口（HTTP ${tokenRes.status}）`);
      const tokenData = (await tokenRes.json()) as { errcode?: number; errmsg?: string; access_token?: string };
      if ((tokenData.errcode ?? 0) !== 0 || !tokenData.access_token) {
        return fail('WECOM_TOKEN_API_ERROR', `获取企业微信 access_token 失败：${tokenData.errmsg || `errcode=${tokenData.errcode}`}`);
      }

      const infoRes = await this.fetchFn(`${WECOM_API_BASE}/auth/getuserinfo?access_token=${encodeURIComponent(tokenData.access_token)}&code=${encodeURIComponent(code)}`, { method: 'GET' });
      if (!infoRes.ok) return fail('WECOM_USERINFO_HTTP_ERROR', `查询企业微信扫码身份失败（HTTP ${infoRes.status}）`);
      const info = (await infoRes.json()) as { errcode?: number; errmsg?: string; userid?: string; UserId?: string; openid?: string; OpenId?: string };
      const wecomUserId = String(info.userid || info.UserId || '').trim();
      if ((info.errcode ?? 0) !== 0 || !wecomUserId) {
        const isExt = Boolean(info.openid || info.OpenId);
        return fail(isExt ? 'WECOM_EXTERNAL_USER_FORBIDDEN' : 'WECOM_USERINFO_API_ERROR',
          isExt ? '仅限本企业内部通讯录成员使用企业微信登录，外部联系人无法访问' : `企业微信校验授权码失败：${info.errmsg || `errcode=${info.errcode}`}`);
      }

      let profile: { userid: string; email?: string; biz_mail?: string; name?: string; status?: number } = { userid: wecomUserId };
      const detailRes = await this.fetchFn(`${WECOM_API_BASE}/user/get?access_token=${encodeURIComponent(tokenData.access_token)}&userid=${encodeURIComponent(wecomUserId)}`, { method: 'GET' });
      if (detailRes.ok) {
        const d = (await detailRes.json()) as { errcode?: number; userid?: string; name?: string; email?: string; biz_mail?: string; status?: number };
        if ((d.errcode ?? 0) === 0) profile = { userid: d.userid || wecomUserId, email: d.email, biz_mail: d.biz_mail, name: d.name, status: d.status };
      }

      if (profile.status === 2) {
        this.security.recordAudit({
          actorType: 'human', actorId: `wecom:${wecomUserId}`, actorName: profile.name || wecomUserId, category: '权限变更',
          entityType: 'Auth', entityId: wecomUserId, action: '企业微信已禁用账号登录被拦截', result: '拒绝',
          detail: `企业微信成员 ${profile.name || wecomUserId} 在企微侧处于禁用状态，已拒绝签发会话。`,
        });
        return fail('WECOM_USER_DISABLED', '您的企业微信账号已被禁用，请联系企业管理员');
      }

      const matched = this.matchLocalUser(profile);
      if (!matched) {
        this.security.recordAudit({
          actorType: 'human', actorId: `wecom:${wecomUserId}`, actorName: profile.name || wecomUserId, category: '权限变更',
          entityType: 'Auth', entityId: wecomUserId, action: '企业微信成员未绑定本地启用账号', result: '拒绝',
          detail: `企业微信成员 ${profile.name || wecomUserId}（userid=${wecomUserId}，来源 ${clientIp}）未匹配到系统内已启用的员工邮箱/账号，已拒绝登录。`,
        });
        return fail('WECOM_USER_NOT_MAPPED', `未在 HAFlow 组织通讯录中找到与企业微信成员「${profile.name || wecomUserId}」匹配的启用账号，请联系管理员先同步通讯录或核对企业邮箱`);
      }

      const nowMs = Date.now();
      const exchangeCode = crypto.randomBytes(24).toString('hex');
      this.pendingExchanges.set(exchangeCode, { createdAtMs: nowMs, userId: matched.id, wecomUserId, wecomName: profile.name || matched.name });
      this.pendingPolls.set(stateEntry.pollToken, { status: 'success', createdAtMs: stateEntry.createdAtMs, settledAtMs: nowMs, exchangeCode, userName: matched.name });
      return { ok: true, exchangeCode, openerOrigin: stateEntry.openerOrigin, userName: matched.name };
    } catch (err) {
      return fail('WECOM_OAUTH_NETWORK_ERROR', `企业微信认证通信异常：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  public exchangeCodeForSession(exchangeCode: string, clientIp = 'unknown') {
    this.pruneExpired();
    const key = String(exchangeCode || '').trim();
    if (!key) return { ok: false as const, status: 400, code: 'EXCHANGE_CODE_REQUIRED', error: '缺少企业微信一次性的授权交换码' };
    const entry = this.pendingExchanges.get(key);
    this.pendingExchanges.delete(key);
    if (!entry || Date.now() - entry.createdAtMs > EXCHANGE_TTL_MS) {
      return { ok: false as const, status: 401, code: 'INVALID_OR_EXPIRED_EXCHANGE_CODE', error: '企业微信授权交换码无效或已过期，请重新扫码登录' };
    }
    const user = this.db.getUsers().find((u) => u.id === entry.userId && u.active);
    if (!user) return { ok: false as const, status: 403, code: 'USER_INACTIVE_OR_MISSING', error: '目标员工账号已被停用或不存在，无法建立会话' };
    return this.security.createSessionForUser(user, {
      authMethod: '企业微信 OAuth2 扫码登录签发服务端会话',
      clientIp,
      detail: `${user.name} 通过企业微信 OAuth2（userid=${entry.wecomUserId}，来源 ${clientIp}）完成扫码验签并建立服务端会话。`,
    });
  }

  public renderCallbackHtml(result: { ok: true; exchangeCode: string; openerOrigin: string | null; userName: string } | { ok: false; code: string; error: string; openerOrigin: string | null }): string {
    const payload = result.ok ? { type: 'WECOM_OAUTH_CALLBACK', exchangeCode: result.exchangeCode } : { type: 'WECOM_OAUTH_ERROR', code: result.code, error: result.error };
    const title = result.ok ? '企业微信授权成功' : '企业微信授权失败';
    const message = result.ok ? `欢迎回来，${result.userName}！主窗口正在自动完成登录，您可以安全关闭此窗口。` : result.error;
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${escapeHtml(title)}</title><style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}.card{max-width:420px;width:100%;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:24px;box-shadow:0 4px 16px rgba(15,23,42,.06)}h1{font-size:16px;margin:0 0 8px;color:${result.ok ? '#047857' : '#b91c1c'}}p{font-size:13px;color:#475569;line-height:1.6;margin:0}</style></head><body><div class="card"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></div><script>(function(){var p=${safeJsonForScript(payload)};try{if(typeof BroadcastChannel!=='undefined'){var c=new BroadcastChannel('haflow_wecom_oauth');c.postMessage(p);c.close();}}catch(e){}try{if(window.parent&&window.parent!==window)window.parent.postMessage(p,'*');}catch(e){}try{if(window.opener&&!window.opener.closed)window.opener.postMessage(p,'*');}catch(e){}if(p.type==='WECOM_OAUTH_CALLBACK'&&window.opener)setTimeout(function(){try{window.close();}catch(e){}},400);})();</script></body></html>`;
  }
}
