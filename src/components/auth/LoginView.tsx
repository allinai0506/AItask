import { AlertCircle, Eye, EyeOff, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';

export function LoginView() {
  const { authStatus, authError, busyAction, loginWithPassword, claimProductionAdmin } = useAppStore();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Production first-run admin password claim state
  const [claimPassword, setClaimPassword] = useState('');
  const [claimConfirm, setClaimConfirm] = useState('');
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimDoneEmail, setClaimDoneEmail] = useState<string | null>(null);

  const isLoggingIn = busyAction === 'auth:login';
  const isClaiming = busyAction === 'auth:claim-admin';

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

  return (
    <div className="min-h-screen bg-[#F7F8FA] flex flex-col justify-center items-center px-4 py-10">
      <div className="w-full max-w-[460px] space-y-6">
        <div className="text-center space-y-2">
          <div className="inline-flex items-center justify-center w-11 h-11 rounded-lg bg-blue-700 text-white mb-1">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <h1 className="text-2xl font-bold tracking-[-0.025em] text-slate-900">HAFlow 企业级任务调度中枢</h1>
          <p className="text-sm text-slate-600">
            请使用企业邮箱或员工账号密码完成服务端身份认证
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
              <div className="bg-red-50 border border-red-200 text-red-700 text-[13px] rounded-md px-3.5 py-2.5 flex items-start gap-2">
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
              <div className="bg-red-50 border border-red-200 text-red-700 text-[13px] rounded-md px-3.5 py-2.5 flex items-start gap-2">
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

            <div className="pt-3.5 border-t border-slate-200/80 flex items-center justify-between gap-2 text-[13px] text-slate-500">
              <span>独立随机盐哈希校验 · 失败锁定保护</span>
              <span className="tabular-nums shrink-0">
                空闲超时 {authStatus?.sessionIdleMinutes ?? 120} 分钟
              </span>
            </div>
          </div>
        )}

        {/* Dev/Test reference directory — ONLY rendered when backend confirms non-production */}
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
    </div>
  );
}
