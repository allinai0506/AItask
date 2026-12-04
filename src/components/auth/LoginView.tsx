import { AlertCircle, Building2, Eye, EyeOff, KeyRound, Lock, QrCode, RefreshCw, ShieldCheck } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { NativeDialog } from '../shared/NativeDialog';
import { btnPrimary, btnSecondary, Field, inputCls } from '../shared/ui';

function isTrustedOrigin(origin: string) {
  if (!origin) return false;
  if (typeof window !== 'undefined' && origin === window.location.origin) return true;
  try {
    const u = new URL(origin);
    return u.hostname.endsWith('.run.app') || u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  } catch { return false; }
}

function isWeComOrigin(origin: string) {
  try {
    const h = new URL(origin).hostname;
    return h === 'open.work.weixin.qq.com' || h.endsWith('.work.weixin.qq.com') || h === 'open.wecom.tencent.com';
  } catch { return false; }
}

export function LoginView() {
  const {
    authStatus, authError, busyAction, loginWithPassword, requestWeComOAuthUrl,
    completeWeComCallbackCode, pollWeComOAuthResult, completeWeComOAuthExchange, claimProductionAdmin,
  } = useAppStore();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [claimPwd, setClaimPwd] = useState('');
  const [claimConfirm, setClaimConfirm] = useState('');
  const [claimErr, setClaimErr] = useState<string | null>(null);
  const [wecomOpen, setWecomOpen] = useState(false);
  const [wecomErr, setWecomErr] = useState<string | null>(null);
  const [wecomEmbedUrl, setWecomEmbedUrl] = useState<string | null>(null);
  const [wecomPollToken, setWecomPollToken] = useState<string | null>(null);
  const [wecomLoading, setWecomLoading] = useState(false);
  const consumedRef = useRef<Set<string>>(new Set());
  const handledStatesRef = useRef<Set<string>>(new Set());

  const isLoggingIn = busyAction === 'auth:login' || busyAction === 'auth:wecom';
  const isWeComReady = Boolean(authStatus?.wecomOAuth?.configured);

  const consumeExchangeCode = useCallback((code: string) => {
    const c = code.trim();
    if (!c || consumedRef.current.has(c)) return;
    consumedRef.current.add(c);
    setWecomPollToken(null);
    void completeWeComOAuthExchange(c).then((ok) => { if (ok) setWecomOpen(false); });
  }, [completeWeComOAuthExchange]);

  const loadWeComQr = useCallback(async () => {
    setWecomErr(null); setWecomPollToken(null); setWecomEmbedUrl(null); setWecomLoading(true);
    const res = await requestWeComOAuthUrl();
    setWecomLoading(false);
    if (!res.ok) return setWecomErr(res.error);
    setWecomEmbedUrl(res.embedUrl);
    setWecomPollToken(res.pollToken);
  }, [requestWeComOAuthUrl]);

  useEffect(() => {
    const onPayload = (d: { type?: string; exchangeCode?: string; error?: string } | null) => {
      if (!d || typeof d !== 'object') return;
      if (d.type === 'WECOM_OAUTH_CALLBACK' && d.exchangeCode) consumeExchangeCode(d.exchangeCode);
      else if (d.type === 'WECOM_OAUTH_ERROR') { setWecomPollToken(null); setWecomErr(d.error || '企业微信授权失败'); }
    };
    const onMsg = (ev: MessageEvent) => {
      if (isWeComOrigin(ev.origin) && typeof ev.data === 'string' && /^https?:\/\//i.test(ev.data)) {
        try {
          const u = new URL(ev.data);
          if (u.pathname.startsWith('/api/auth/wecom/callback')) {
            const code = (u.searchParams.get('code') || '').trim();
            const state = (u.searchParams.get('state') || '').trim();
            if (code && state && !handledStatesRef.current.has(state)) {
              handledStatesRef.current.add(state);
              void completeWeComCallbackCode(code, state).then((r) => (r.ok ? consumeExchangeCode(r.exchangeCode) : setWecomErr(r.error)));
            }
          }
        } catch { /* ignore */ }
        return;
      }
      if (isTrustedOrigin(ev.origin)) onPayload(ev.data as { type?: string; exchangeCode?: string; error?: string } | null);
    };
    window.addEventListener('message', onMsg);
    let ch: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        ch = new BroadcastChannel('haflow_wecom_oauth');
        ch.onmessage = (e) => onPayload(e.data as { type?: string; exchangeCode?: string; error?: string } | null);
      }
    } catch { /* ignore */ }
    return () => { window.removeEventListener('message', onMsg); try { ch?.close(); } catch { /* ignore */ } };
  }, [completeWeComCallbackCode, consumeExchangeCode]);

  useEffect(() => {
    if (!wecomPollToken || !wecomOpen) return;
    let dead = false;
    const t = window.setInterval(async () => {
      if (dead) return;
      const r = await pollWeComOAuthResult(wecomPollToken);
      if (dead) return;
      if (r.status === 'success') consumeExchangeCode(r.exchangeCode);
      else if (r.status === 'error' || r.status === 'expired') { setWecomPollToken(null); setWecomErr(r.status === 'error' ? r.error : '二维码已过期，请刷新'); }
    }, 2000);
    return () => { dead = true; window.clearInterval(t); };
  }, [wecomPollToken, wecomOpen, pollWeComOAuthResult, consumeExchangeCode]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) return;
    await loginWithPassword(identifier.trim(), password);
  };

  const handleClaimAdmin = async (e: FormEvent) => {
    e.preventDefault();
    setClaimErr(null);
    if (claimPwd.length < 10) return setClaimErr('管理员初始密码至少 10 位');
    if (claimPwd !== claimConfirm) return setClaimErr('两次输入的密码不一致');
    const res = await claimProductionAdmin(claimPwd);
    if (res.ok) {
      setIdentifier(res.adminEmail || ''); setPassword(''); setClaimPwd(''); setClaimConfirm('');
    } else setClaimErr(res.error || '认领失败');
  };

  return (
    <div className="min-h-dvh bg-canvas flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white border border-[#DCE5F2] rounded-xl p-6 space-y-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-[#21569E] font-semibold text-sm">
            <Building2 className="w-4 h-4" /> HAFlow 企业级 AI 任务中枢
          </div>
          <h1 className="text-xl font-bold text-[#0D306F]">登录企业工作台</h1>
          <p className="text-[13px] text-[#465B78]">服务端 Bearer Token 鉴权 · 角色 RBAC 与审计链实时生效</p>
        </div>

        {authStatus?.requiresAdminClaim && (
          <form onSubmit={handleClaimAdmin} className="bg-amber-50 border border-amber-200 rounded-lg p-4 space-y-2.5">
            <div className="text-sm font-semibold text-amber-800 flex items-center gap-1.5"><KeyRound className="w-4 h-4" /> 生产首次启动：认领系统管理员密码</div>
            <input type="password" value={claimPwd} onChange={(e) => setClaimPwd(e.target.value)} placeholder="设置新管理员密码（至少 10 位）" className={inputCls} required />
            <input type="password" value={claimConfirm} onChange={(e) => setClaimConfirm(e.target.value)} placeholder="确认新密码" className={inputCls} required />
            {claimErr && <div role="alert" className="text-[13px] text-red-700">{claimErr}</div>}
            <button type="submit" disabled={busyAction === 'auth:claim-admin'} className={btnPrimary + ' w-full'}>认领并初始化管理员</button>
          </form>
        )}

        {authError && (
          <div role="alert" aria-live="assertive" className="flex items-start gap-2 text-[13px] text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" /> <span>{authError}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          <Field label="账号 / 企业邮箱">
            <input value={identifier} onChange={(e) => setIdentifier(e.target.value)} placeholder="例如 ceo@xinghai.cn" className={inputCls} autoComplete="username" required />
          </Field>
          <Field label="登录密码">
            <div className="relative">
              <input type={showPwd ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls + ' pr-9'} autoComplete="current-password" required />
              <button type="button" onClick={() => setShowPwd((v) => !v)} aria-label={showPwd ? '隐藏密码' : '显示密码'} className="absolute right-2.5 top-2.5 text-[#697D9B] hover:text-[#0F2544] cursor-pointer">
                {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </Field>
          <button type="submit" disabled={isLoggingIn} className={btnPrimary + ' w-full'}>
            <Lock className="w-4 h-4" /> {isLoggingIn ? '正在验证身份...' : '账号密码登录'}
          </button>
        </form>

        <div className="pt-3 border-t border-[#E8EFF8] space-y-2.5">
          <button
            type="button"
            onClick={() => { setWecomOpen(true); if (isWeComReady) void loadWeComQr(); }}
            className={btnSecondary + ' w-full'}
          >
            <QrCode className="w-4 h-4 text-[#0D9478]" /> 企业微信扫码免登 {isWeComReady ? '' : '（外部凭据待配置）'}
          </button>

          {authStatus?.allowTestAccounts && (authStatus.demoAccounts?.length || 0) > 0 && (
            <div className="space-y-2 pt-1">
              <div className="text-[13px] font-medium text-[#465B78] flex items-center gap-1.5"><ShieldCheck className="w-4 h-4 text-[#21569E]" /> 开发/演示环境快速登录</div>
              <div className="grid grid-cols-2 gap-2">
                {(authStatus.demoAccounts || []).map((acc) => (
                  <button
                    key={acc.id}
                    type="button"
                    disabled={isLoggingIn}
                    onClick={() => void loginWithPassword(acc.email, 'Haflow@2026')}
                    className="px-3 py-2 text-left text-[13px] border border-[#DCE5F2] rounded-lg hover:border-[#21569E] hover:bg-[#EEF4FB] transition-colors cursor-pointer"
                  >
                    <div className="font-semibold text-[#0F2544]">{acc.name}</div>
                    <div className="text-[#465B78] truncate">{acc.roleName}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <NativeDialog open={wecomOpen} onClose={() => { setWecomOpen(false); setWecomPollToken(null); }} title="企业微信扫码登录" maxWidthClass="max-w-md">
        <div className="space-y-3 text-center">
          {!isWeComReady ? (
            <p className="text-[13px] text-[#465B78]">当前服务端尚未配置 WECOM_CORP_ID / WECOM_AGENT_ID / WECOM_SECRET，请配置后重启生效。</p>
          ) : wecomLoading ? (
            <p className="text-[13px] text-[#697D9B] py-8">正在生成企业微信官方扫码会话...</p>
          ) : wecomEmbedUrl ? (
            <iframe src={wecomEmbedUrl} title="WeCom QR" className="w-full h-[380px] border border-[#DCE5F2] rounded-lg" />
          ) : null}
          {wecomErr && <div role="alert" className="text-[13px] text-red-700">{wecomErr}</div>}
          {isWeComReady && (
            <button type="button" onClick={() => void loadWeComQr()} className={btnSecondary}><RefreshCw className="w-3.5 h-3.5" /> 刷新二维码</button>
          )}
        </div>
      </NativeDialog>
    </div>
  );
}
