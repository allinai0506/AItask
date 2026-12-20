import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  FileSearch,
  KeyRound,
  LogOut,
  Send,
  ShieldAlert,
  Sparkles,
  Upload,
  XCircle,
} from 'lucide-react';
import { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiRequestError, apiRequest, setMemoryAuthToken } from '../../services/apiClient';
import type {
  DocComplianceReview,
  DocFindingDisposition,
  DocMatchedProfileAlert,
  DocRiskLevel,
  KnowledgeRuleScenario,
  KnowledgeRuleSeverity,
  SystemCapabilitiesPayload,
} from '../../types/domain';
import { isPackEnabled } from '../../utils/capabilities';
import { btnPrimary, btnSecondary, inputCls } from '../shared/ui';

const SCENARIOS: KnowledgeRuleScenario[] = ['采购合同', '销售合同', 'EPC工程合同', '招标文件核查', '标书合规检查', '通用文书'];

interface QuickCheckResponse {
  title: string;
  scenario: KnowledgeRuleScenario;
  riskLevel: DocRiskLevel;
  checkedRuleCount: number;
  matchedRules: Array<{
    id: string;
    title: string;
    scenario: KnowledgeRuleScenario;
    severity: KnowledgeRuleSeverity;
    policyRef: string;
    checkCriteria: string;
    suggestedClause: string;
    matchedKeywords: string[];
  }>;
  matchedProfiles: DocMatchedProfileAlert[];
  policyReferences: Array<{ id: string; title: string; version: string }>;
  llmConfigured: boolean;
  summary: string;
}

const RISK_META: Record<DocRiskLevel, { badgeCls: string; toneCls: string; icon: typeof CheckCircle2 }> = {
  高风险: {
    badgeCls: 'bg-[#E11D48] text-white',
    toneCls: 'bg-[#FFF1F2] border-[#FECDD3] text-[#9F1239]',
    icon: XCircle,
  },
  中风险: {
    badgeCls: 'bg-[#D97706] text-white',
    toneCls: 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]',
    icon: AlertTriangle,
  },
  低风险: {
    badgeCls: 'bg-[#21569E] text-white',
    toneCls: 'bg-[#EEF4FB] border-[#C7D9F1] text-[#174A8D]',
    icon: BookOpen,
  },
  合规通过: {
    badgeCls: 'bg-[#0D9478] text-white',
    toneCls: 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]',
    icon: CheckCircle2,
  },
};

function normalizeOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

function readInitialQuery(): {
  title: string;
  scenario: KnowledgeRuleScenario;
  sourceText: string;
  parentOrigin: string | null;
  ticket: string | null;
} {
  const params = new URLSearchParams(window.location.search);
  const rawScenario = (params.get('scenario') || '采购合同').trim() as KnowledgeRuleScenario;
  const scenario = SCENARIOS.includes(rawScenario) ? rawScenario : '采购合同';
  const rawTicket = (params.get('ticket') || '').trim();
  return {
    title: (params.get('title') || '').trim(),
    scenario,
    sourceText: (params.get('sourceText') || params.get('content') || '').trim(),
    parentOrigin: normalizeOrigin(params.get('parentOrigin')),
    ticket: rawTicket.length >= 20 ? rawTicket : null,
  };
}

function formatSummaryForBackfill(quick: QuickCheckResponse | null, aiReview: DocComplianceReview | null): string {
  if (aiReview) {
    const lines = [`【HAFlow 合规审查 · ${aiReview.riskLevel}】${aiReview.summary}`];
    aiReview.findings.slice(0, 5).forEach((f, idx) => {
      lines.push(`${idx + 1}. [${f.severity}] ${f.ruleTitle}：${f.suggestedRewrite || f.riskAnalysis}`);
    });
    return lines.join('\n');
  }
  if (quick) {
    const lines = [`【HAFlow 规则速查 · ${quick.riskLevel}】${quick.summary}`];
    quick.matchedRules.slice(0, 5).forEach((r, idx) => {
      lines.push(`${idx + 1}. [${r.severity}] ${r.title}${r.suggestedClause ? ` — 建议：${r.suggestedClause}` : ''}`);
    });
    quick.matchedProfiles.slice(0, 3).forEach((p) => {
      if (p.pitfalls) lines.push(`- 档案提醒（${p.name}）：${p.pitfalls}`);
    });
    return lines.join('\n');
  }
  return '';
}

export function EmbedDocStudioCardView() {
  const initialQuery = useMemo(() => readInitialQuery(), []);
  const isInIframe = useMemo(() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  }, []);

  const [booting, setBooting] = useState(true);
  const [capabilities, setCapabilities] = useState<SystemCapabilitiesPayload | null>(null);
  const [userName, setUserName] = useState<string | null>(null);
  const [roleName, setRoleName] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  const [title, setTitle] = useState(initialQuery.title);
  const [scenario, setScenario] = useState<KnowledgeRuleScenario>(initialQuery.scenario);
  const [sourceText, setSourceText] = useState(initialQuery.sourceText);
  const [uploadedFileName, setUploadedFileName] = useState('');
  const [uploadedBase64, setUploadedBase64] = useState('');

  const [quickBusy, setQuickBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info' | 'warning'; text: string } | null>(null);
  const [quickResult, setQuickResult] = useState<QuickCheckResponse | null>(null);
  const [aiReview, setAiReview] = useState<DocComplianceReview | null>(null);
  const [trustedParentOrigin, setTrustedParentOrigin] = useState<string | null>(initialQuery.parentOrigin);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const trustedOriginRef = useRef<string | null>(initialQuery.parentOrigin);
  trustedOriginRef.current = trustedParentOrigin;

  const knowledgePackEnabled = capabilities ? isPackEnabled(capabilities.enabledPacks, 'pack-knowledge') : true;

  const isTrustedHostOrigin = useCallback(
    (origin: string): boolean => {
      const normalized = normalizeOrigin(origin);
      if (!normalized) return false;
      if (normalized === window.location.origin) return true;
      const allowed = capabilities?.embed?.allowedOrigins || [];
      if (allowed.length > 0) return allowed.includes(normalized);
      if (initialQuery.parentOrigin && normalized === initialQuery.parentOrigin) return true;
      return false;
    },
    [capabilities, initialQuery.parentOrigin]
  );

  const resolveReplyOrigin = useCallback((): string | null => {
    const candidate = trustedOriginRef.current || initialQuery.parentOrigin || window.location.origin;
    return isTrustedHostOrigin(candidate) ? candidate : null;
  }, [initialQuery.parentOrigin, isTrustedHostOrigin]);

  const showNotice = useCallback((text: string, tone: 'success' | 'info' | 'warning' = 'success') => {
    setNotice({ tone, text });
    window.setTimeout(() => setNotice((prev) => (prev?.text === text ? null : prev)), 3600);
  }, []);

  const exchangeEmbedTicket = useCallback(
    async (rawTicket: string, isMounted: () => boolean = () => true) => {
      const ticket = rawTicket.trim();
      if (ticket.length < 20) return false;
      try {
        const res = await apiRequest<{
          token: string;
          user: { name: string };
          role: { name: string };
        }>('/auth/embed-exchange', {
          method: 'POST',
          skipCache: true,
          body: { ticket, purpose: 'embed_docstudio' },
        });
        if (!isMounted()) return false;
        setMemoryAuthToken(res.token);
        setUserName(res.user.name);
        setRoleName(res.role.name);
        setAuthError(null);
        showNotice('已通过一次性免登票据安全登录', 'success');
        return true;
      } catch (err) {
        if (!isMounted()) return false;
        setAuthError(err instanceof Error ? err.message : '免登票据无效或已过期，请使用账号密码登录');
        return false;
      }
    },
    [showNotice]
  );

  useEffect(() => {
    let active = true;
    const isMounted = () => active;
    (async () => {
      try {
        if (initialQuery.ticket) {
          try {
            const cleanUrl = new URL(window.location.href);
            cleanUrl.searchParams.delete('ticket');
            window.history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
          } catch {
            // ignore in restricted iframes
          }
        }
        const capsRes = await apiRequest<SystemCapabilitiesPayload>('/system/capabilities').catch(() => null);
        if (!active) return;
        if (capsRes) setCapabilities(capsRes);

        if (initialQuery.ticket) {
          const ok = await exchangeEmbedTicket(initialQuery.ticket, isMounted);
          if (ok || !active) return;
        }
        const sessRes = await apiRequest<
          | { authenticated: false }
          | { authenticated: true; token: string; user: { name: string }; role: { name: string } }
        >('/auth/session').catch(() => null);
        if (!active) return;
        if (sessRes && sessRes.authenticated && sessRes.token) {
          setMemoryAuthToken(sessRes.token);
          setUserName(sessRes.user.name);
          setRoleName(sessRes.role.name);
        }
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [exchangeEmbedTicket, initialQuery.ticket]);

  useEffect(() => {
    if (booting) return;
    const replyOrigin = resolveReplyOrigin();
    if (isInIframe && replyOrigin) {
      window.parent.postMessage(
        { type: 'haflow:embed-ready', route: 'docstudio', version: '1.0', packEnabled: knowledgePackEnabled },
        replyOrigin
      );
    }

    const onMessage = (event: MessageEvent) => {
      if (!event.data || typeof event.data !== 'object') return;
      if (!isTrustedHostOrigin(event.origin)) return;
      const msg = event.data as { type?: string; payload?: Record<string, unknown> };
      if (msg.type === 'haflow:auth-ticket' && msg.payload) {
        const ticket = String(msg.payload.ticket ?? '').trim();
        if (ticket) {
          setTrustedParentOrigin(event.origin);
          void exchangeEmbedTicket(ticket);
        }
        return;
      }
      if (msg.type === 'haflow:doc-context' && msg.payload) {
        const p = msg.payload;
        setTrustedParentOrigin(event.origin);
        if (typeof p.title === 'string') setTitle(p.title.trim());
        if (typeof p.scenario === 'string' && SCENARIOS.includes(p.scenario as KnowledgeRuleScenario)) {
          setScenario(p.scenario as KnowledgeRuleScenario);
        }
        if (typeof p.sourceText === 'string') setSourceText(p.sourceText.trim());
        else if (typeof p.content === 'string') setSourceText(p.content.trim());
        setQuickResult(null);
        setAiReview(null);
        showNotice('已接收宿主页面推送的待审文书内容', 'info');
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [booting, isInIframe, knowledgePackEnabled, exchangeEmbedTicket, isTrustedHostOrigin, resolveReplyOrigin, showNotice]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setAuthError(null);
    try {
      const res = await apiRequest<{
        token: string;
        user: { name: string };
        role: { name: string };
      }>('/auth/login', {
        method: 'POST',
        body: { identifier: identifier.trim(), password },
      });
      setMemoryAuthToken(res.token);
      setUserName(res.user.name);
      setRoleName(res.role.name);
      setPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : '登录失败，请检查账号和密码');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setMemoryAuthToken(null);
    setUserName(null);
    setRoleName(null);
    setQuickResult(null);
    setAiReview(null);
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 6 * 1024 * 1024) {
      setErrorMsg('上传文件不能超过 6 MB');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const base64 = res.includes(',') ? res.split(',')[1] : '';
      setUploadedFileName(file.name);
      setUploadedBase64(base64);
      if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, ''));
      setErrorMsg(null);
      showNotice(`已挂载待审文档：${file.name}`, 'info');
    };
    reader.readAsDataURL(file);
  };

  const runQuickCheck = async () => {
    if (!uploadedBase64 && sourceText.trim().length < 10) {
      setErrorMsg('请粘贴至少 10 字合同/标书正文条款，或上传文档（.docx/.pdf/.txt）');
      return;
    }
    setQuickBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<QuickCheckResponse>('/doc-studio/embed-quick-check', {
        method: 'POST',
        skipCache: true,
        body: {
          title: title.trim() || undefined,
          scenario,
          sourceText: sourceText.trim(),
          fileName: uploadedFileName || undefined,
          fileBase64: uploadedBase64 || undefined,
        },
      });
      setQuickResult(res);
      showNotice('规则与业务档案速查完成', 'success');
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401 && err.sessionInvalidated) {
        setMemoryAuthToken(null);
        setUserName(null);
      } else {
        setErrorMsg(err instanceof Error ? err.message : '速查失败，请稍后重试');
      }
    } finally {
      setQuickBusy(false);
    }
  };

  const runAiReview = async () => {
    if (!uploadedBase64 && sourceText.trim().length < 20) {
      setErrorMsg('深度 AI 逐条审查需粘贴至少 20 字正文，或上传文档（.docx/.pdf/.txt）');
      return;
    }
    setAiBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<DocComplianceReview>('/doc-studio/reviews/run', {
        method: 'POST',
        skipCache: true,
        body: {
          title: title.trim() || undefined,
          scenario,
          sourceText: sourceText.trim(),
          fileName: uploadedFileName || undefined,
          fileBase64: uploadedBase64 || undefined,
        },
      });
      setAiReview(res);
      showNotice('已完成深度 AI 合规逐条审查并存档', 'success');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AI 审查调用失败');
    } finally {
      setAiBusy(false);
    }
  };

  const handleFindingDisposition = async (findingId: string, disposition: DocFindingDisposition) => {
    if (!aiReview) return;
    try {
      const updated = await apiRequest<DocComplianceReview>(
        `/doc-studio/reviews/${encodeURIComponent(aiReview.id)}/findings/${encodeURIComponent(findingId)}`,
        {
          method: 'PATCH',
          skipCache: true,
          body: { disposition },
        }
      );
      setAiReview(updated);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '更新条款状态失败');
    }
  };

  const handleSendBackToHost = async () => {
    const opinion = formatSummaryForBackfill(quickResult, aiReview);
    if (!opinion) return;
    const targetOrigin = resolveReplyOrigin();
    if (isInIframe && targetOrigin) {
      window.parent.postMessage(
        {
          type: 'haflow:fill-review-opinion',
          version: '1.0',
          payload: {
            title: aiReview?.title || quickResult?.title || title,
            scenario,
            riskLevel: aiReview?.riskLevel || quickResult?.riskLevel || '中风险',
            opinion,
            reviewId: aiReview?.id || null,
          },
        },
        targetOrigin
      );
      showNotice('已发送合规审查意见至宿主页面', 'success');
      return;
    }
    try {
      await navigator.clipboard.writeText(opinion);
      showNotice('已复制合规审查意见汇总', 'success');
    } catch {
      showNotice('浏览器未授予剪贴板权限，请手动复制', 'warning');
    }
  };

  const activeRiskLevel = aiReview?.riskLevel || quickResult?.riskLevel || null;
  const riskMeta = activeRiskLevel ? RISK_META[activeRiskLevel] : null;
  const RiskIcon = riskMeta?.icon || FileSearch;

  return (
    <div className="min-h-dvh bg-[#F4F7FB] text-[#0F2544] p-3 flex flex-col">
      <div className="w-full max-w-lg mx-auto bg-white border border-[#DCE5F2] rounded-xl shadow-xs overflow-hidden flex flex-col flex-1">
        <header className="px-3.5 py-2.5 bg-white border-b border-[#DCE5F2] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2.5 h-2.5 rounded-sm bg-gradient-to-br from-[#21569E] to-[#0D306F] shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="text-[13.5px] font-bold text-[#0D306F] truncate">HAFlow 合规审查</h1>
                <span className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-[#EEF4FB] border border-[#C7D9F1] text-[#174A8D] shrink-0">
                  Embed
                </span>
              </div>
              <div className="text-[11px] text-[#697D9B] truncate">{scenario} · 条款红线与档案踩坑核查</div>
            </div>
          </div>

          {userName && (
            <button
              type="button"
              title={`退出登录（${userName}）`}
              onClick={() => void handleLogout()}
              className="p-1.5 rounded-lg text-[#697D9B] hover:bg-red-50 hover:text-red-700 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          )}
        </header>

        <div className="p-3.5 space-y-3 flex-1 overflow-y-auto">
          {notice && (
            <div
              role="status"
              className={`px-3 py-2 rounded-lg border text-[12px] font-medium ${
                notice.tone === 'success'
                  ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]'
                  : notice.tone === 'warning'
                    ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                    : 'bg-[#EEF4FB] border-[#C7D9F1] text-[#174A8D]'
              }`}
            >
              {notice.text}
            </div>
          )}

          {booting ? (
            <div className="py-10 text-center text-[12.5px] text-[#697D9B]">正在连接 HAFlow 合规审查引擎...</div>
          ) : !knowledgePackEnabled ? (
            <div className="p-4 rounded-lg bg-[#FFF1F2] border border-[#FECDD3] text-[12.5px] text-[#9F1239] space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>能力包未启用（pack-knowledge）</span>
              </div>
              <p>请在服务端设置 <code>HAFLOW_ENABLED_PACKS=e9-lite</code> 或 <code>knowledge-only</code> 后重启。</p>
            </div>
          ) : !userName ? (
            <form onSubmit={(e) => void handleLogin(e)} className="space-y-3 py-2">
              <div className="p-3 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] text-[12px] text-[#465B78] leading-relaxed">
                <div className="font-semibold text-[#0D306F] mb-0.5 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-[#21569E]" />
                  <span>登录以加载企业制度规则与业务档案</span>
                </div>
                审查结果仅作法务/审批参考，支持将修订建议一键回填至宿主流程表单。
              </div>
              {authError && (
                <div role="alert" className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-[12px] text-red-700">
                  {authError}
                </div>
              )}
              <input
                type="text"
                required
                aria-label="邮箱或账号"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="邮箱或账号，例如 shen.mz@xinghai.cn"
                className={inputCls}
              />
              <input
                type="password"
                required
                aria-label="密码"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入 HAFlow 登录密码"
                className={inputCls}
              />
              <button type="submit" disabled={loginBusy} className={`${btnPrimary} w-full justify-center`}>
                {loginBusy ? '登录中...' : '登录并开始合规审查'}
              </button>
            </form>
          ) : (
            <>
              <div className="space-y-2 text-[12px]">
                <div className="grid grid-cols-5 gap-2">
                  <input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="文书标题（可选）"
                    className={`${inputCls} col-span-3`}
                  />
                  <select
                    aria-label="审查场景"
                    value={scenario}
                    onChange={(e) => setScenario(e.target.value as KnowledgeRuleScenario)}
                    className={`${inputCls} col-span-2`}
                  >
                    {SCENARIOS.map((sc) => (
                      <option key={sc} value={sc}>
                        {sc}
                      </option>
                    ))}
                  </select>
                </div>

                <textarea
                  rows={4}
                  value={sourceText}
                  onChange={(e) => setSourceText(e.target.value)}
                  placeholder="粘贴合同/标书关键条款正文，或点击下方上传文档（.docx / .pdf / .txt）..."
                  className={inputCls}
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".docx,.pdf,.txt,.md"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className={btnSecondary}
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>上传附件</span>
                    </button>
                    {uploadedFileName && (
                      <span className="text-[11px] text-[#465B78] truncate max-w-[160px]" title={uploadedFileName}>
                        {uploadedFileName}
                      </span>
                    )}
                  </div>

                  {!isInIframe && (
                    <button
                      type="button"
                      onClick={() => {
                        setTitle('华东储能设备采购补充合同');
                        setScenario('采购合同');
                        setSourceText('甲方应于合同签订后支付 50% 预付款，合同总额 28 万元。乙方不承担延期交付违约责任，免除一切间接损失赔偿。争议由乙方所在地仲裁委处理。');
                      }}
                      className="text-[11px] text-[#21569E] hover:underline cursor-pointer"
                    >
                      填入示例条款
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    disabled={quickBusy}
                    onClick={() => void runQuickCheck()}
                    className={`${btnPrimary} flex-1 justify-center`}
                  >
                    <FileSearch className="w-3.5 h-3.5" />
                    <span>{quickBusy ? '速查中...' : '规则与档案速查'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={aiBusy}
                    onClick={() => void runAiReview()}
                    className={`${btnSecondary} flex-1 justify-center`}
                  >
                    <Sparkles className={`w-3.5 h-3.5 ${aiBusy ? 'animate-pulse' : ''}`} />
                    <span>{aiBusy ? 'AI 审查中...' : '深度 AI 审查'}</span>
                  </button>
                </div>
              </div>

              {errorMsg && (
                <div role="alert" className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-[12px] text-red-700">
                  {errorMsg}
                </div>
              )}

              {(quickResult || aiReview) && riskMeta && (
                <div className="space-y-2.5 pt-1">
                  <div className={`p-3 rounded-xl border space-y-1.5 ${riskMeta.toneCls}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11.5px] font-bold ${riskMeta.badgeCls}`}>
                        <RiskIcon className="w-3.5 h-3.5" />
                        <span>{activeRiskLevel}</span>
                      </span>
                      <span className="text-[11px] opacity-80">
                        {aiReview ? `AI 审查 · ${aiReview.llmModel}` : `确定性速查 · 校验 ${quickResult?.checkedRuleCount || 0} 条规则`}
                      </span>
                    </div>
                    <p className="text-[12px] leading-relaxed">{aiReview?.summary || quickResult?.summary}</p>
                  </div>

                  {/* AI Findings */}
                  {aiReview && aiReview.findings.length > 0 && (
                    <div className="space-y-2">
                      {aiReview.findings.map((f) => (
                        <div key={f.id} className="p-2.5 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] space-y-1.5 text-[11.5px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#0D306F]">{f.ruleTitle}</span>
                            <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-white border border-[#DCE5F2] text-[#465B78] shrink-0">
                              {f.severity}
                            </span>
                          </div>
                          {f.quote && <div className="text-[#697D9B] border-l-2 border-[#C7D9F1] pl-2">原文：{f.quote}</div>}
                          <div className="text-[#465B78]">{f.riskAnalysis}</div>
                          {f.suggestedRewrite && (
                            <div className="p-2 rounded bg-[#ECFDF5] border border-[#A7F3D0] text-[#065F46]">
                              建议改写：{f.suggestedRewrite}
                            </div>
                          )}
                          <div className="flex items-center justify-end gap-1.5 pt-0.5">
                            <button
                              type="button"
                              onClick={() => void handleFindingDisposition(f.id, '已采纳改写')}
                              className={`px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                                f.disposition === '已采纳改写'
                                  ? 'bg-[#0D9478] border-[#0D9478] text-white'
                                  : 'bg-white border-[#DCE5F2] text-[#465B78] hover:border-[#0D9478]'
                              }`}
                            >
                              采纳改写
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleFindingDisposition(f.id, '已忽略说明')}
                              className={`px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                                f.disposition === '已忽略说明'
                                  ? 'bg-[#475569] border-[#475569] text-white'
                                  : 'bg-white border-[#DCE5F2] text-[#465B78] hover:border-[#475569]'
                              }`}
                            >
                              忽略说明
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Quick Rule Matches */}
                  {!aiReview && quickResult && quickResult.matchedRules.length > 0 && (
                    <div className="space-y-1.5">
                      {quickResult.matchedRules.map((r) => (
                        <div key={r.id} className="p-2.5 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] space-y-1 text-[11.5px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#0D306F]">{r.title}</span>
                            <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-white border border-[#DCE5F2] text-[#465B78] shrink-0">
                              {r.severity}
                            </span>
                          </div>
                          {r.policyRef && <div className="text-[#697D9B] text-[11px]">依据：{r.policyRef}</div>}
                          {r.suggestedClause && <div className="text-[#065F46]">建议条款：{r.suggestedClause}</div>}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Profile Alias Alerts */}
                  {!aiReview && quickResult && quickResult.matchedProfiles.length > 0 && (
                    <div className="p-2.5 rounded-lg bg-[#FFFBEB] border border-[#FDE68A] space-y-1 text-[11.5px] text-[#92400E]">
                      <div className="font-semibold">命中业务档案提醒（{quickResult.matchedProfiles.length}）</div>
                      {quickResult.matchedProfiles.map((p) => (
                        <div key={p.profileId}>
                          <strong>{p.name}</strong>（{p.matchedAlias}）：{p.pitfalls || '请核对历史履约记录'}
                        </div>
                      ))}
                    </div>
                  )}

                  <button type="button" onClick={() => void handleSendBackToHost()} className={`${btnPrimary} w-full justify-center`}>
                    {isInIframe ? <Send className="w-3.5 h-3.5" /> : <ClipboardCheck className="w-3.5 h-3.5" />}
                    <span>{isInIframe ? '回填审查意见至宿主 OA' : '复制审查意见汇总'}</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        <footer className="px-3.5 py-2 bg-[#F4F7FB] border-t border-[#DCE5F2] flex items-center justify-between text-[11px] text-[#697D9B] shrink-0">
          <span className="truncate">{userName ? `${userName} · ${roleName || '成员'}` : 'HAFlow · 原位合规审查'}</span>
          <a
            href="/?module=docstudio"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 text-[#21569E] hover:underline shrink-0"
          >
            <span>打开完整工作台</span>
            <ArrowUpRight className="w-3 h-3" />
          </a>
        </footer>
      </div>
    </div>
  );
}
