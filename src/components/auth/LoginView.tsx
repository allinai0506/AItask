import {
  AlertCircle,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  QrCode,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { NativeDialog } from '../shared/NativeDialog';

type SsoProviderType = 'wecom' | 'dingtalk' | 'feishu' | 'oidc';

const SSO_PROVIDERS: {
  id: SsoProviderType;
  label: string;
  shortLabel: string;
  protocol: string;
  endpointHint: string;
  accentClass: string;
}[] = [
  {
    id: 'wecom',
    label: '企业微信扫码免登',
    shortLabel: '企业微信',
    protocol: 'WeCom OAuth2 / 真实扫码认证',
    endpointHint: 'https://open.work.weixin.qq.com/wwopen/sso/qrConnect',
    accentClass: 'text-emerald-700 bg-emerald-50 border-emerald-200',
  },
  {
    id: 'dingtalk',
    label: '钉钉扫码免登',
    shortLabel: '钉钉',
    protocol: 'DingTalk OAuth2 / 组织免登',
    endpointHint: 'https://login.dingtalk.com/oauth2/auth',
    accentClass: 'text-blue-700 bg-blue-50 border-blue-200',
  },
  {
    id: 'feishu',
    label: '飞书扫码免登',
    shortLabel: '飞书',
    protocol: 'Feishu OIDC / 租户免登',
    endpointHint: 'https://passport.feishu.cn/suite/passport/oauth/authorize',
    accentClass: 'text-indigo-700 bg-indigo-50 border-indigo-200',
  },
  {
    id: 'oidc',
    label: 'OIDC / SAML 2.0 企业统一身份认证',
    shortLabel: 'OIDC / SAML SSO',
    protocol: 'OIDC 1.0 + PKCE / SAML 2.0',
    endpointHint: 'https://sso.xinghai.cn/oidc/v1/authorize',
    accentClass: 'text-slate-700 bg-slate-100 border-slate-300',
  },
];

function isTrustedOAuthOrigin(origin: string): boolean {
  if (!origin) return false;
  if (typeof window !== 'undefined' && origin === window.location.origin) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.hostname.endsWith('.run.app')) return true;
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true;
  } catch {
    return false;
  }
  return false;
}

function isWeComProviderOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    return (
      parsed.hostname === 'open.work.weixin.qq.com' ||
      parsed.hostname.endsWith('.work.weixin.qq.com') ||
      parsed.hostname === 'open.wecom.tencent.com'
    );
  } catch {
    return false;
  }
}

export function LoginView() {
  const {
    authStatus,
    authError,
    busyAction,
    loginWithPassword,
    requestWeComOAuthUrl,
    completeWeComCallbackCode,
    pollWeComOAuthResult,
    completeWeComOAuthExchange,
    claimProductionAdmin,
  } = useAppStore();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Production first-run admin password claim state
  const [claimPassword, setClaimPassword] = useState('');
  const [claimConfirm, setClaimConfirm] = useState('');
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimDoneEmail, setClaimDoneEmail] = useState<string | null>(null);

  // Enterprise SSO / IM 免登 modal state
  const [activeSso, setActiveSso] = useState<SsoProviderType | null>(null);
  const [ssoDomain, setSsoDomain] = useState('xinghai.cn');
  const [ssoSelectedEmail, setSsoSelectedEmail] = useState('');
  const [ssoStep, setSsoStep] = useState<'ready' | 'verifying'>('ready');
  const [wecomError, setWecomError] = useState<string | null>(null);
  const [wecomPollToken, setWecomPollToken] = useState<string | null>(null);
  const [wecomEmbedUrl, setWecomEmbedUrl] = useState<string | null>(null);
  const [wecomPopupUrl, setWecomPopupUrl] = useState<string | null>(null);
  const [wecomQrLoading, setWecomQrLoading] = useState(false);
  const [copiedCallback, setCopiedCallback] = useState(false);

  const wecomIframeRef = useRef<HTMLIFrameElement | null>(null);
  const consumedExchangeCodesRef = useRef<Set<string>>(new Set());
  const handledCallbackStatesRef = useRef<Set<string>>(new Set());

  const isLoggingIn = busyAction === 'auth:login' || busyAction === 'auth:wecom';
  const isClaiming = busyAction === 'auth:claim-admin';
  const wecomStatus = authStatus?.wecomOAuth;
  const isWeComRealConfigured = Boolean(wecomStatus?.configured);

  const consumeWeComExchangeCode = useCallback(
    (exchangeCode: string) => {
      const code = exchangeCode.trim();
      if (!code || consumedExchangeCodesRef.current.has(code)) return;
      consumedExchangeCodesRef.current.add(code);
      setWecomPollToken(null);
      setWecomError(null);
      setSsoStep('verifying');
      void completeWeComOAuthExchange(code).then((ok) => {
        setSsoStep('ready');
        if (ok) {
          setActiveSso(null);
        }
      });
    },
    [completeWeComOAuthExchange]
  );

  const loadWeComQrSession = useCallback(async () => {
    setWecomError(null);
    setWecomPollToken(null);
    setWecomEmbedUrl(null);
    setWecomPopupUrl(null);
    setWecomQrLoading(true);
    const res = await requestWeComOAuthUrl();
    setWecomQrLoading(false);
    if (!res.ok) {
      setWecomError(res.error);
      return;
    }
    setWecomEmbedUrl(res.embedUrl);
    setWecomPopupUrl(res.url);
    setWecomPollToken(res.pollToken);
  }, [requestWeComOAuthUrl]);

  // Channel 1 & 2: postMessage (both WeCom official jssdk redirect message & callback page) + BroadcastChannel
  useEffect(() => {
    const handlePayload = (data: { type?: string; exchangeCode?: string; error?: string } | null) => {
      if (!data || typeof data !== 'object') return;
      if (data.type === 'WECOM_OAUTH_CALLBACK' && typeof data.exchangeCode === 'string' && data.exchangeCode) {
        consumeWeComExchangeCode(data.exchangeCode);
      } else if (data.type === 'WECOM_OAUTH_ERROR') {
        setWecomPollToken(null);
        setSsoStep('ready');
        setWecomError(data.error || '企业微信授权失败，请重试');
      }
    };

    const handleMessage = (event: MessageEvent) => {
      // Official WeCom wwLogin iframe sends callback URL string when ask_usePostMessage handshake is enabled
      if (isWeComProviderOrigin(event.origin) && typeof event.data === 'string' && /^https?:\/\//i.test(event.data)) {
        try {
          const parsed = new URL(event.data);
          if (parsed.pathname.startsWith('/api/auth/wecom/callback')) {
            const code = (parsed.searchParams.get('code') || '').trim();
            const state = (parsed.searchParams.get('state') || '').trim();
            if (code && state && !handledCallbackStatesRef.current.has(state)) {
              handledCallbackStatesRef.current.add(state);
              setWecomPollToken(null);
              setWecomError(null);
              setSsoStep('verifying');
              void completeWeComCallbackCode(code, state).then((res) => {
                if (res.ok) {
                  consumeWeComExchangeCode(res.exchangeCode);
                } else {
                  setSsoStep('ready');
                  setWecomError(res.error);
                }
              });
            }
          }
        } catch {
          // Ignore malformed provider messages
        }
        return;
      }

      if (!isTrustedOAuthOrigin(event.origin)) return;
      handlePayload(event.data as { type?: string; exchangeCode?: string; error?: string } | null);
    };

    window.addEventListener('message', handleMessage);

    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel('haflow_wecom_oauth');
        channel.onmessage = (ev) => {
          handlePayload(ev.data as { type?: string; exchangeCode?: string; error?: string } | null);
        };
      }
    } catch {
      // BroadcastChannel unavailable in restricted browser contexts
    }

    return () => {
      window.removeEventListener('message', handleMessage);
      try {
        channel?.close();
      } catch {
        // ignore
      }
    };
  }, [completeWeComCallbackCode, consumeWeComExchangeCode]);

  // Channel 3: Server-side single-use pollToken bridge (works even when COOP severs window.opener & Chrome partitions iframe storage)
  useEffect(() => {
    if (!wecomPollToken || activeSso !== 'wecom') return;
    let cancelled = false;
    let inFlight = false;
    const startedAt = Date.now();

    const tick = async () => {
      if (cancelled || inFlight) return;
      if (Date.now() - startedAt > 4 * 60 * 1000) {
        setWecomPollToken(null);
        setWecomError('企业微信扫码授权已超时，请重新点击按钮发起扫码');
        return;
      }
      inFlight = true;
      try {
        const result = await pollWeComOAuthResult(wecomPollToken);
        if (cancelled) return;
        if (result.status === 'success') {
          consumeWeComExchangeCode(result.exchangeCode);
        } else if (result.status === 'error') {
          setWecomPollToken(null);
          setSsoStep('ready');
          setWecomError(result.error || '企业微信授权失败，请重试');
        } else if (result.status === 'expired') {
          setWecomPollToken(null);
          setSsoStep('ready');
        }
      } finally {
        inFlight = false;
      }
    };

    const timer = window.setInterval(() => {
      void tick();
    }, 1000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [wecomPollToken, activeSso, pollWeComOAuthResult, consumeWeComExchangeCode]);

  const handleLoginSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) return;
    await loginWithPassword(identifier.trim(), password);
  };

  const handleClaimSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setClaimError(null);
    if (claimPassword.length < 12) {
      setClaimError('生产环境管理员密码至少需要 12 位，且包含字母与数字');
      return;
    }
    if (claimPassword !== claimConfirm) {
      setClaimError('两次输入的密码不一致');
      return;
    }
    const res = await claimProductionAdmin(claimPassword);
    if (res.ok && res.adminEmail) {
      setClaimDoneEmail(res.adminEmail);
      setIdentifier(res.adminEmail);
      setClaimPassword('');
      setClaimConfirm('');
    } else if (!res.ok) {
      setClaimError(res.error || '初始化管理员密码失败');
    }
  };

  const openSsoModal = (provider: SsoProviderType) => {
    setActiveSso(provider);
    setSsoStep('ready');
    setWecomError(null);
    setWecomPollToken(null);
    setWecomEmbedUrl(null);
    setWecomPopupUrl(null);
    setCopiedCallback(false);
    const firstDemo = authStatus?.demoAccounts?.[0]?.email || '';
    setSsoSelectedEmail(firstDemo);
    if (provider === 'wecom' && isWeComRealConfigured) {
      void loadWeComQrSession();
    }
  };

  const closeSsoModal = () => {
    setActiveSso(null);
    setWecomPollToken(null);
    setWecomEmbedUrl(null);
    setWecomPopupUrl(null);
    setSsoStep('ready');
  };

  const handleOpenWeComPopupFallback = async () => {
    setWecomError(null);
    let targetUrl = wecomPopupUrl;
    if (!targetUrl) {
      const res = await requestWeComOAuthUrl();
      if (!res.ok) {
        setWecomError(res.error);
        return;
      }
      targetUrl = res.url;
      setWecomEmbedUrl(res.embedUrl);
      setWecomPopupUrl(res.url);
      setWecomPollToken(res.pollToken);
    }
    const popup = window.open(
      targetUrl,
      'haflow_wecom_oauth_popup',
      'width=620,height=720,menubar=no,toolbar=no,location=yes,status=no'
    );
    if (!popup) {
      setWecomError('浏览器拦截了弹出窗口，请直接使用上方内嵌二维码扫码，或允许弹窗后重试');
    }
  };

  const handleCopyCallbackUrl = async () => {
    const url = wecomStatus?.callbackUrl;
    if (!url || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCallback(true);
      setTimeout(() => setCopiedCallback(false), 1800);
    } catch {
      // Clipboard unavailable in restricted iframe
    }
  };

  const handlePrototypeSsoLogin = async () => {
    if (!authStatus?.allowTestAccounts || !ssoSelectedEmail) return;
    setSsoStep('verifying');
    await new Promise((r) => setTimeout(r, 450));
    await loginWithPassword(ssoSelectedEmail, 'Haflow@2026');
    setSsoStep('ready');
  };

  const activeSsoMeta = SSO_PROVIDERS.find((p) => p.id === activeSso) || null;

  return (
    <div className="min-h-dvh bg-[#F7F8FA] flex flex-col justify-center items-center px-4 py-10">
      <div className="w-full max-w-[460px] space-y-6">
        <div className="text-center space-y-2">
          <div className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-blue-700 text-white mb-1">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <h1 className="text-2xl font-bold tracking-[-0.025em] text-slate-900">HAFlow 企业级任务调度中枢</h1>
          <p className="text-sm text-slate-600">
            请使用企业邮箱密码或企业单点登录（SSO / 免登）完成服务端身份认证
          </p>
        </div>

        {authStatus?.requiresAdminClaim ? (
          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
            <div className="border-b border-slate-200/80 pb-3.5">
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-blue-700" />
                <span>生产环境首次启动 · 初始化系统管理员密码</span>
              </h2>
              <p className="text-[13px] text-slate-600 mt-1.5 leading-relaxed">
                生产环境已禁用默认演示密码。请为初始企业管理者账号设置高强度密码（至少 12 位，包含字母与数字）。
              </p>
            </div>

            {claimError && (
              <div
                role="alert"
                aria-live="assertive"
                className="bg-red-50 border border-red-200 text-red-700 text-[13px] rounded-md px-3.5 py-2.5 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{claimError}</span>
              </div>
            )}

            <form onSubmit={handleClaimSubmit} className="space-y-4">
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1.5">设置新密码</label>
                <input
                  type="password"
                  value={claimPassword}
                  onChange={(e) => setClaimPassword(e.target.value)}
                  placeholder="至少 12 位，包含字母与数字"
                  autoComplete="new-password"
                  required
                  className="w-full px-3.5 py-2.5 text-sm text-slate-900 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700 focus:border-blue-700"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1.5">确认新密码</label>
                <input
                  type="password"
                  value={claimConfirm}
                  onChange={(e) => setClaimConfirm(e.target.value)}
                  placeholder="再次输入管理员密码"
                  autoComplete="new-password"
                  required
                  className="w-full px-3.5 py-2.5 text-sm text-slate-900 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700 focus:border-blue-700"
                />
              </div>
              <button
                type="submit"
                disabled={isClaiming}
                className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md transition-colors"
              >
                {isClaiming ? '正在初始化...' : '完成管理员初始化'}
              </button>
            </form>
          </div>
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
            {claimDoneEmail && (
              <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-[13px] rounded-md px-3.5 py-2.5">
                管理员账号（{claimDoneEmail}）密码已设置成功，请使用新密码登录。
              </div>
            )}

            {authError && (
              <div
                role="alert"
                aria-live="assertive"
                className="bg-red-50 border border-red-200 text-red-700 text-[13px] rounded-md px-3.5 py-2.5 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{authError}</span>
              </div>
            )}

            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label htmlFor="login-identifier" className="block text-[13px] font-medium text-slate-700 mb-1.5">
                  企业邮箱 / 账号
                </label>
                <input
                  id="login-identifier"
                  type="text"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="例如：lin.zy@xinghai.cn"
                  autoComplete="username"
                  required
                  className="w-full px-3.5 py-2.5 text-sm text-slate-900 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700 focus:border-blue-700"
                />
              </div>

              <div>
                <label htmlFor="login-password" className="block text-[13px] font-medium text-slate-700 mb-1.5">
                  登录密码
                </label>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="请输入登录密码"
                    autoComplete="current-password"
                    required
                    className="w-full pl-3.5 pr-10 py-2.5 text-sm text-slate-900 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700 focus:border-blue-700"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-700"
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={isLoggingIn || !identifier.trim() || !password}
                className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md transition-colors inline-flex items-center justify-center gap-2"
              >
                <Lock className="w-4 h-4" />
                <span>{isLoggingIn ? '正在验证身份...' : '登录系统'}</span>
              </button>
            </form>

            {/* Enterprise SSO & IM 免登 Entries */}
            <div className="space-y-3 pt-1">
              <div className="relative flex items-center">
                <div className="flex-1 border-t border-slate-200" />
                <span className="px-3 text-[13px] font-medium text-slate-500">企业单点登录（SSO / 免登）</span>
                <div className="flex-1 border-t border-slate-200" />
              </div>

              <div className="grid grid-cols-3 gap-2">
                {SSO_PROVIDERS.slice(0, 3).map((provider) => {
                  const isWeComReady = provider.id === 'wecom' && isWeComRealConfigured;
                  return (
                    <button
                      key={provider.id}
                      type="button"
                      onClick={() => openSsoModal(provider.id)}
                      className={`py-2 px-2.5 text-[13px] font-medium border rounded-md transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                        isWeComReady
                          ? 'text-emerald-800 bg-emerald-50/70 hover:bg-emerald-50 border-emerald-300'
                          : 'text-slate-700 bg-slate-50 hover:bg-blue-50/60 hover:text-blue-700 border-slate-200 hover:border-blue-200'
                      }`}
                    >
                      <QrCode className="w-3.5 h-3.5 shrink-0" />
                      <span>{provider.shortLabel}</span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => openSsoModal('oidc')}
                className="w-full py-2 px-3 text-[13px] font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-md transition-colors inline-flex items-center justify-center gap-2"
              >
                <Building2 className="w-4 h-4 text-blue-700 shrink-0" />
                <span>使用 OIDC / SAML 2.0 企业统一身份认证登录</span>
              </button>
            </div>

            <div className="pt-3.5 border-t border-slate-200/80 flex items-center justify-between gap-2 text-[13px] text-slate-500">
              <span>独立随机盐哈希校验 · 失败锁定保护</span>
              <span className="tabular-nums shrink-0">
                空闲超时 {authStatus?.sessionIdleMinutes ?? 120} 分钟
              </span>
            </div>
          </div>
        )}

        {/* Dev/Test reference directory: ONLY rendered when backend confirms non-production */}
        {authStatus?.allowTestAccounts && authStatus.demoAccounts && authStatus.demoAccounts.length > 0 && (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-slate-800">开发与测试环境账号</span>
              <span className="text-[13px] tabular-nums text-slate-600">默认密码：Haflow@2026</span>
            </div>
            <div className="divide-y divide-slate-200/80">
              {authStatus.demoAccounts.map((acc) => (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => {
                    setIdentifier(acc.email);
                    setPassword('');
                  }}
                  className="w-full text-left px-4 py-2.5 hover:bg-blue-50/50 transition-colors flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-slate-900 truncate">
                      {acc.name} · {acc.title}
                    </div>
                    <div className="text-[13px] tabular-nums text-slate-500 truncate">{acc.email}</div>
                  </div>
                  <span className="text-[13px] text-slate-600 font-medium shrink-0">{acc.roleName}</span>
                </button>
              ))}
            </div>
            <p className="px-4 py-2.5 bg-slate-50/60 border-t border-slate-200/80 text-[13px] text-slate-500">
              点击上方账号仅自动填入邮箱，仍需输入密码并通过服务端校验后登录。
            </p>
          </div>
        )}
      </div>

      {/* Enterprise SSO / IM 免登 Modal */}
      <NativeDialog
        open={Boolean(activeSso && activeSsoMeta)}
        onClose={closeSsoModal}
        variant="center"
        closedBy="any"
        ariaLabel={activeSsoMeta?.label || '企业单点登录'}
        className="max-w-md"
      >
        {activeSso && activeSsoMeta && (
          <div className="bg-white border border-slate-200 rounded-xl w-full shadow-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-blue-700" />
                <h2 className="text-base font-semibold text-slate-900">{activeSsoMeta.label}</h2>
              </div>
              <button
                type="button"
                aria-label="关闭 SSO 弹窗"
                onClick={closeSsoModal}
                className="text-slate-500 hover:text-slate-800 p-1 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-[13px]">
              {!(activeSso === 'wecom' && isWeComRealConfigured) && (
                <div className={`rounded-md border px-3 py-2 flex items-center justify-between ${activeSsoMeta.accentClass}`}>
                  <span className="font-medium">{activeSsoMeta.protocol}</span>
                  <span className="text-[13px] font-medium">
                    {activeSso === 'wecom' ? '真实通道已实现 · 待配凭据' : '原型流转预览'}
                  </span>
                </div>
              )}

              {activeSso === 'wecom' ? (
                <div className="space-y-3">
                  {wecomError && (
                    <div className="bg-red-50 border border-red-200 text-red-700 rounded-md px-3.5 py-2.5 flex items-start gap-2 text-[13px] leading-relaxed">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{wecomError}</span>
                    </div>
                  )}

                  {isWeComRealConfigured ? (
                    <div className="space-y-2.5">
                      <div className="relative flex items-center justify-center bg-white border border-slate-200 rounded-lg overflow-hidden h-[360px]">
                        {ssoStep === 'verifying' || isLoggingIn ? (
                          <div className="flex flex-col items-center gap-2 text-slate-600">
                            <RefreshCw className="w-5 h-5 animate-spin text-emerald-700" />
                            <span className="text-[13px] font-medium text-slate-800">正在完成身份验签并进入系统...</span>
                          </div>
                        ) : wecomQrLoading || !wecomEmbedUrl ? (
                          <div className="flex flex-col items-center gap-2 text-slate-500">
                            <RefreshCw className="w-5 h-5 animate-spin text-slate-400" />
                            <span className="text-[13px]">正在加载企业微信二维码...</span>
                          </div>
                        ) : (
                          <iframe
                            ref={wecomIframeRef}
                            src={wecomEmbedUrl}
                            title="企业微信扫码登录"
                            width="300"
                            height="356"
                            frameBorder="0"
                            scrolling="no"
                            className="w-[300px] h-[356px] border-0"
                            onLoad={() => {
                              try {
                                wecomIframeRef.current?.contentWindow?.postMessage('ask_usePostMessage', '*');
                              } catch {
                                // Fallback to self_redirect + pollToken
                              }
                            }}
                          />
                        )}
                      </div>
                      <div className="flex items-center justify-between text-[13px] text-slate-500 px-0.5">
                        <span>请使用企业微信手机端扫码确认</span>
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => void loadWeComQrSession()}
                            disabled={wecomQrLoading || isLoggingIn || ssoStep === 'verifying'}
                            className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 disabled:opacity-50"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            <span>刷新二维码</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleOpenWeComPopupFallback()}
                            disabled={wecomQrLoading || isLoggingIn || ssoStep === 'verifying'}
                            className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 disabled:opacity-50"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>新窗口打开</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
                      <div className="font-semibold text-slate-900">
                        真实企业微信 OAuth2 接口已就绪，填入凭据即可直接扫码登录
                      </div>
                      <div className="text-[13px] text-slate-600 space-y-1.5 leading-relaxed">
                        <div>
                          当前服务端尚未配置以下环境变量（严格 Fail-Closed，未配凭据时不会伪造企微验签）：
                        </div>
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {(wecomStatus?.missingEnvVars || ['WECOM_CORP_ID', 'WECOM_AGENT_ID', 'WECOM_AGENT_SECRET']).map(
                            (envKey) => (
                              <code
                                key={envKey}
                                className="px-2 py-0.5 bg-white border border-slate-300 rounded text-[13px] tabular-nums text-slate-800"
                              >
                                {envKey}
                              </code>
                            )
                          )}
                        </div>
                      </div>
                      {wecomStatus?.callbackUrl && (
                        <div className="space-y-1">
                          <div className="text-[13px] font-medium text-slate-700">
                            企业微信后台「授权回调域 / 回调地址」：
                          </div>
                          <div className="flex items-center gap-1.5">
                            <code className="flex-1 min-w-0 truncate px-2.5 py-1.5 bg-white border border-slate-300 rounded text-[13px] tabular-nums text-slate-800">
                              {wecomStatus.callbackUrl}
                            </code>
                            <button
                              type="button"
                              onClick={() => void handleCopyCallbackUrl()}
                              className="px-2.5 py-1.5 text-[13px] font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded inline-flex items-center gap-1 shrink-0"
                            >
                              {copiedCallback ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                              <span>{copiedCallback ? '已复制' : '复制'}</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : activeSso !== 'oidc' ? (
                <div className="flex flex-col items-center justify-center py-5 bg-slate-50 rounded-lg space-y-2.5">
                  <div className="w-36 h-36 bg-white rounded-lg p-3 flex flex-col items-center justify-center gap-2">
                    <QrCode className="w-20 h-20 text-slate-800 stroke-[1.5]" />
                    <span className="text-[13px] tabular-nums text-slate-500">STATE: HF-2026-SSO</span>
                  </div>
                  <div className="text-slate-700 font-medium">
                    请使用手机端 {activeSsoMeta.shortLabel} 扫描二维码完成免登授权
                  </div>
                  <div className="text-[13px] text-slate-500 text-center px-4">
                    工作台内打开时将自动静默换取 OAuth2 Code 并签发服务端 Bearer Token
                  </div>
                </div>
              ) : (
                <div className="space-y-3 bg-slate-50 border border-slate-200/80 rounded-lg p-4">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">企业域名 / 租户标识</label>
                    <input
                      value={ssoDomain}
                      onChange={(e) => setSsoDomain(e.target.value)}
                      placeholder="例如：xinghai.cn"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    />
                  </div>
                  <div className="text-[13px] text-slate-600 space-y-1">
                    <div>
                      已发现企业 IdP：<span className="tabular-nums text-slate-900">{activeSsoMeta.endpointHint}</span>
                    </div>
                    <div className="text-emerald-700 flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>已开启 PKCE + 部门与 RBAC 角色声明自动映射</span>
                    </div>
                  </div>
                </div>
              )}

              {/* In non-production mode, allow testing seamless login through real backend auth */}
              {authStatus?.allowTestAccounts && authStatus.demoAccounts && authStatus.demoAccounts.length > 0 ? (
                <div className="border-t border-slate-200 pt-4 space-y-3">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      开发测试环境模拟预览：选择测试员工身份（走真实服务端鉴权）
                    </label>
                    <select
                      value={ssoSelectedEmail}
                      onChange={(e) => setSsoSelectedEmail(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      {authStatus.demoAccounts.map((acc) => (
                        <option key={acc.id} value={acc.email}>
                          {acc.name}（{acc.roleName} · {acc.email}）
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    disabled={isLoggingIn || ssoStep === 'verifying' || !ssoSelectedEmail}
                    onClick={() => void handlePrototypeSsoLogin()}
                    className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md transition-colors"
                  >
                    {ssoStep === 'verifying' || isLoggingIn
                      ? `正在完成 ${activeSsoMeta.shortLabel} 身份验签并登录...`
                      : `模拟 ${activeSsoMeta.shortLabel} 授权并免登进入系统`}
                  </button>
                </div>
              ) : activeSso !== 'wecom' || !isWeComRealConfigured ? (
                <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-md px-3.5 py-2.5 text-[13px] leading-relaxed">
                  当前为生产安全模式，已禁用演示快捷登录。请联系管理员在服务端配置真实企业 IdP 凭据后启用免登。
                </div>
              ) : null}
            </div>
          </div>
        )}
      </NativeDialog>
    </div>
  );
}


