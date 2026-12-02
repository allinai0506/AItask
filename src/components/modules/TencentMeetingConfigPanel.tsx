import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Lock,
  Play,
  RefreshCw,
  Save,
  Video,
  XCircle,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  TencentMeetingConfig,
  TencentMeetingConfigResponse,
  TencentMeetingPullResult,
  TencentMeetingTestResult,
} from '../../types/domain';

interface TencentMeetingConfigPanelProps {
  canManage: boolean;
  onSuccess?: (message: string) => void;
  onError?: (err: unknown) => void;
}

const ENV_SNIPPET = `# 腾讯会议官方 Open API 与 Webhook 服务端环境变量（仅放服务端，严禁前端明文保存）
TENCENT_MEETING_API_URL=https://api.meeting.qq.com
TENCENT_MEETING_APP_ID=你的企业AppId
TENCENT_MEETING_SDK_ID=
TENCENT_MEETING_OPERATOR_ID=你的企业用户userid
TENCENT_MEETING_SECRET_ID=你的SecretId
TENCENT_MEETING_SECRET_KEY=你的SecretKey
TENCENT_MEETING_WEBHOOK_TOKEN=你在腾讯会议后台填写的WebhookToken
TENCENT_MEETING_WEBHOOK_AES_KEY=`;

export function TencentMeetingConfigPanel({
  canManage,
  onSuccess,
  onError,
}: TencentMeetingConfigPanelProps) {
  const navigate = useAppStore((s) => s.navigate);
  const refreshBootstrap = useAppStore((s) => s.refreshBootstrap);

  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [data, setData] = useState<TencentMeetingConfigResponse | null>(null);
  const [form, setForm] = useState<Omit<TencentMeetingConfig, 'updatedBy' | 'updatedAt'>>({
    enabled: true,
    apiBaseUrl: 'https://api.meeting.qq.com',
    appId: '',
    sdkId: '',
    defaultOperatorId: '',
    operatorIdType: 1,
    defaultLookbackDays: 14,
    autoPullOnWebhook: true,
    autoAnalyzeOnSync: true,
  });

  const [copiedKey, setCopiedKey] = useState<'webhook' | 'env' | null>(null);
  const [testResult, setTestResult] = useState<TencentMeetingTestResult | null>(null);

  // Quick pull by meeting code state
  const [meetingCode, setMeetingCode] = useState('');
  const [pullOperatorId, setPullOperatorId] = useState('');
  const [pullDaysBack, setPullDaysBack] = useState(14);
  const [pullAutoAnalyze, setPullAutoAnalyze] = useState(true);
  const [showPullAdvanced, setShowPullAdvanced] = useState(false);
  const [pullMeetingId, setPullMeetingId] = useState('');
  const [pullRecordFileId, setPullRecordFileId] = useState('');
  const [pullResult, setPullResult] = useState<TencentMeetingPullResult | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await apiRequest<TencentMeetingConfigResponse>(
        '/connectors/tencent-meeting/config'
      );
      setData(resp);
      setForm({
        enabled: resp.config.enabled,
        apiBaseUrl: resp.config.apiBaseUrl,
        appId: resp.config.appId,
        sdkId: resp.config.sdkId,
        defaultOperatorId: resp.config.defaultOperatorId,
        operatorIdType: resp.config.operatorIdType,
        defaultLookbackDays: resp.config.defaultLookbackDays,
        autoPullOnWebhook: resp.config.autoPullOnWebhook,
        autoAnalyzeOnSync: resp.config.autoAnalyzeOnSync,
      });
      setPullDaysBack(resp.config.defaultLookbackDays);
      setPullAutoAnalyze(resp.config.autoAnalyzeOnSync);
    } catch (err) {
      onError?.(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const webhookFullUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${data?.webhookCallbackPath || '/api/webhooks/tencent-meeting'}`
      : data?.webhookCallbackPath || '/api/webhooks/tencent-meeting';

  const handleCopy = async (text: string, key: 'webhook' | 'env') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      onError?.(new Error('复制失败，请手动选中复制'));
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setBusyKey('save');
    try {
      const saved = await apiRequest<TencentMeetingConfigResponse>(
        '/connectors/tencent-meeting/config',
        { method: 'PUT', body: form }
      );
      setData(saved);
      onSuccess?.('已保存腾讯会议对接配置，后续拉取纪要与 Webhook 回调将按新参数运行');
    } catch (err) {
      onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestConnection = async () => {
    if (!canManage) return;
    setBusyKey('test');
    setTestResult(null);
    try {
      const res = await apiRequest<TencentMeetingTestResult>(
        '/connectors/tencent-meeting/test-connection',
        {
          method: 'POST',
          body: { operatorId: form.defaultOperatorId || undefined },
        }
      );
      setTestResult(res);
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) {
        setTestResult(err.payload as unknown as TencentMeetingTestResult);
      } else {
        onError?.(err);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handlePullMinutes = async (e: FormEvent) => {
    e.preventDefault();
    setBusyKey('pull');
    setPullResult(null);
    try {
      const res = await apiRequest<TencentMeetingPullResult>(
        '/connectors/tencent-meeting/pull-minutes',
        {
          method: 'POST',
          body: {
            meetingCode: meetingCode.trim(),
            meetingId: pullMeetingId.trim() || undefined,
            recordFileId: pullRecordFileId.trim() || undefined,
            operatorId: pullOperatorId.trim() || undefined,
            daysBack: pullDaysBack,
            autoAnalyze: pullAutoAnalyze,
          },
        }
      );
      setPullResult(res);
      if (res.ok) {
        await refreshBootstrap();
        onSuccess?.(res.message);
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) {
        setPullResult(err.payload as unknown as TencentMeetingPullResult);
      } else {
        onError?.(err);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const envStatus = data?.envStatus;

  return (
    <div className="space-y-5">
      {/* Header Card */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Video className="w-4 h-4 text-blue-700 shrink-0" />
              <h2 className="text-base font-semibold text-slate-900">
                腾讯会议云纪要对接（官方 Open API + Webhook）
              </h2>
              {envStatus && (
                <span
                  className={`text-[12px] font-medium ${
                    envStatus.restApiReady ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  · {envStatus.restApiReady ? 'API 凭据已就绪' : '待填服务端密钥'}
                </span>
              )}
            </div>
            <p className="text-[13px] text-slate-600">
              已按腾讯会议开放平台官方签名规范（HMAC-SHA256）与两段式 Webhook 协议（GET 校验 + POST 自动回拉逐字稿）完成真实对接。填入服务端环境变量即可直接拉取真实会议纪要并自动拆解七要素任务。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadConfig()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>刷新检测</span>
          </button>
        </div>

        {/* Step 1: Server-side Secret Env Var Checklist */}
        <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/70 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-slate-900">
              <Lock className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>第一步：服务端密钥环境变量（绝不明文存前端或数据库）</span>
            </div>
            <button
              type="button"
              onClick={() => void handleCopy(ENV_SNIPPET, 'env')}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium text-blue-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
            >
              {copiedKey === 'env' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedKey === 'env' ? '已复制 .env 模板' : '复制环境变量模板'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[13px]">
            {[
              {
                name: 'TENCENT_MEETING_SECRET_ID',
                label: '应用凭证 SecretId（拉取必填）',
                ok: Boolean(envStatus?.secretIdConfigured),
              },
              {
                name: 'TENCENT_MEETING_SECRET_KEY',
                label: '应用凭证 SecretKey（签名必填）',
                ok: Boolean(envStatus?.secretKeyConfigured),
              },
              {
                name: 'TENCENT_MEETING_WEBHOOK_TOKEN',
                label: 'Webhook 验签 Token（自动回调必填）',
                ok: Boolean(envStatus?.webhookTokenConfigured),
              },
              {
                name: 'TENCENT_MEETING_WEBHOOK_AES_KEY',
                label: 'Webhook EncodingAESKey（加密模式选填）',
                ok: Boolean(envStatus?.webhookAesKeyConfigured),
                optional: true,
              },
            ].map((item) => (
              <div
                key={item.name}
                className="flex items-center justify-between gap-2 px-3 py-2 bg-white border border-slate-200 rounded-md"
              >
                <div className="min-w-0">
                  <div className="font-medium text-slate-900 text-[12px] truncate">{item.name}</div>
                  <div className="text-[12px] text-slate-500">{item.label}</div>
                </div>
                <span
                  className={`text-[12px] font-medium whitespace-nowrap shrink-0 ${
                    item.ok
                      ? 'text-emerald-700'
                      : item.optional
                        ? 'text-slate-500'
                        : 'text-amber-700'
                  }`}
                >
                  {item.ok ? '已配置' : item.optional ? '未配置（可选）' : '待配置'}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Step 2: Real Persistent Configuration Form */}
      <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
        <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">第二步：业务对接参数配置（持久化保存）</h3>
            <p className="text-[12px] text-slate-500 mt-0.5">
              这里填写企业 AppId、默认查询人及自动化策略，修改保存后立即生效且重启不丢失。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!canManage || busyKey === 'test'}
              onClick={() => void handleTestConnection()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{busyKey === 'test' ? '测试中...' : '测试 API 连通性'}</span>
            </button>
            <button
              type="submit"
              disabled={!canManage || busyKey === 'save'}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{busyKey === 'save' ? '保存中...' : '保存配置'}</span>
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4">
          {testResult && (
            <div
              className={`p-3.5 rounded-lg border text-[13px] flex items-start gap-2.5 ${
                testResult.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              )}
              <div className="space-y-1 min-w-0">
                <div className="font-medium">{testResult.message}</div>
                <div className="text-[12px] opacity-80 tabular-nums">
                  耗时 {testResult.latencyMs}ms
                  {testResult.httpStatus ? ` · HTTP ${testResult.httpStatus}` : ''}
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block space-y-1">
              <span className="text-[13px] font-medium text-slate-800">企业 AppId *</span>
              <input
                type="text"
                disabled={!canManage}
                value={form.appId}
                onChange={(e) => setForm({ ...form, appId: e.target.value })}
                placeholder="腾讯会议管理后台 → 企业自建应用中的 AppId"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
              />
              {data?.effective.appId && !form.appId && (
                <span className="text-[12px] text-emerald-700">
                  当前已从环境变量 TENCENT_MEETING_APP_ID 自动读取
                </span>
              )}
            </label>

            <label className="block space-y-1">
              <span className="text-[13px] font-medium text-slate-800">应用 SdkId（选填）</span>
              <input
                type="text"
                disabled={!canManage}
                value={form.sdkId}
                onChange={(e) => setForm({ ...form, sdkId: e.target.value })}
                placeholder="若应用分配了 SdkId 请填入，否则留空"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[13px] font-medium text-slate-800">
                默认操作人账号（operator_id）*
              </span>
              <input
                type="text"
                disabled={!canManage}
                value={form.defaultOperatorId}
                onChange={(e) => setForm({ ...form, defaultOperatorId: e.target.value })}
                placeholder="具有录制查看权限的企业用户 userid（如超管或领导本人）"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[13px] font-medium text-slate-800">操作人 ID 类型</span>
                <select
                  disabled={!canManage}
                  value={form.operatorIdType}
                  onChange={(e) =>
                    setForm({ ...form, operatorIdType: Number(e.target.value) as 1 | 2 | 3 })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
                >
                  <option value={1}>企业用户 userid (1)</option>
                  <option value={2}>OAuth openid (2)</option>
                  <option value={3}>会议室 rooms_id (3)</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[13px] font-medium text-slate-800">默认回溯天数（1–31）</span>
                <input
                  type="number"
                  min={1}
                  max={31}
                  disabled={!canManage}
                  value={form.defaultLookbackDays}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      defaultLookbackDays: Math.min(31, Math.max(1, Number(e.target.value) || 14)),
                    })
                  }
                  className="w-full px-3 py-2 text-sm tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
                />
              </label>
            </div>

            <label className="block space-y-1 md:col-span-2">
              <span className="text-[13px] font-medium text-slate-800">API 网关地址</span>
              <input
                type="url"
                required
                disabled={!canManage}
                value={form.apiBaseUrl}
                onChange={(e) => setForm({ ...form, apiBaseUrl: e.target.value })}
                placeholder="https://api.meeting.qq.com"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
              />
              <span className="block text-[12px] text-slate-500">
                官方公网默认 https://api.meeting.qq.com；如走企业内网代理网关，需同步加入 CONNECTOR_INTRANET_ALLOWLIST。
              </span>
            </label>
          </div>

          {/* 3 Toggle Switches */}
          <div className="pt-2 border-t border-slate-100 divide-y divide-slate-100">
            {[
              {
                key: 'enabled' as const,
                title: '启用腾讯会议云端对接',
                desc: '关闭后将暂停按会议号拉取与 Webhook 自动回拉。',
                checked: form.enabled,
              },
              {
                key: 'autoPullOnWebhook' as const,
                title: '收到转写完成 Webhook 时自动回拉完整逐字稿',
                desc: '散会后腾讯会议推送 recording.trans-completed 事件时，自动调用官方接口拉取全文。',
                checked: form.autoPullOnWebhook,
              },
              {
                key: 'autoAnalyzeOnSync' as const,
                title: '拉取纪要后自动调用大模型拆解任务并校验七要素',
                desc: '未配置大模型密钥时仍会完整保存会议逐字稿，可稍后在待办收件箱手动拆解。',
                checked: form.autoAnalyzeOnSync,
              },
            ].map((item) => (
              <div key={item.key} className="py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-slate-900">{item.title}</div>
                  <div className="text-[12px] text-slate-500">{item.desc}</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={item.checked}
                  aria-label={item.title}
                  disabled={!canManage}
                  onClick={() => setForm({ ...form, [item.key]: !item.checked })}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 disabled:opacity-50 ${
                    item.checked ? 'bg-blue-700' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                      item.checked ? 'translate-x-[18px]' : 'translate-x-[3px]'
                    }`}
                  />
                </button>
              </div>
            ))}
          </div>

          {/* Webhook Callback Address */}
          <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] font-medium text-slate-900">
                Webhook 自动回调地址（复制到腾讯会议后台 → 事件订阅）
              </span>
              <button
                type="button"
                onClick={() => void handleCopy(webhookFullUrl, 'webhook')}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md whitespace-nowrap"
              >
                {copiedKey === 'webhook' ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedKey === 'webhook' ? '已复制地址' : '复制回调地址'}</span>
              </button>
            </div>
            <div className="text-[13px] text-slate-700 bg-white border border-slate-200 rounded px-3 py-2 break-all select-all">
              {webhookFullUrl}
            </div>
            <p className="text-[12px] text-slate-500">
              已内置 GET 握手校验（check_str 自动验签与解码）及 POST 回调自动回拉；建议订阅事件 <span className="font-medium text-slate-700">recording.trans-completed</span>（云录制转写完成）。
            </p>
          </div>
        </div>
      </form>

      {/* Step 3: Quick Pull by Meeting Code Verification */}
      <form
        onSubmit={handlePullMinutes}
        className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
      >
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-slate-900">
            第三步：按会议号直接拉取云端纪要（随时验证）
          </h3>
          <p className="text-[13px] text-slate-600">
            无需等 Webhook，输入任意一场已开启云录制/转写的 9 位腾讯会议号，即可立刻从官方接口拉取逐字稿并转入待办收件箱。
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <label className="block space-y-1">
            <span className="text-[13px] font-medium text-slate-800">腾讯会议号 *</span>
            <input
              type="text"
              required={!pullMeetingId || !pullRecordFileId}
              value={meetingCode}
              onChange={(e) => setMeetingCode(e.target.value)}
              placeholder="例如：123-456-789 或 123456789"
              className="w-full px-3 py-2 text-sm tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[13px] font-medium text-slate-800">查询操作人（留空用默认值）</span>
            <input
              type="text"
              value={pullOperatorId}
              onChange={(e) => setPullOperatorId(e.target.value)}
              placeholder={data?.effective.defaultOperatorId || '输入企业 userid'}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[13px] font-medium text-slate-800">查询时间范围</span>
            <select
              value={pullDaysBack}
              onChange={(e) => setPullDaysBack(Number(e.target.value))}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value={7}>最近 7 天</option>
              <option value={14}>最近 14 天</option>
              <option value={31}>最近 31 天（接口上限）</option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2 text-[13px] text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={pullAutoAnalyze}
                onChange={(e) => setPullAutoAnalyze(e.target.checked)}
                className="h-4 w-4 accent-blue-700"
              />
              <span>拉取后自动 AI 拆解任务并校验七要素</span>
            </label>

            <button
              type="button"
              onClick={() => setShowPullAdvanced((v) => !v)}
              className="inline-flex items-center gap-1 text-[13px] font-medium text-slate-600 hover:text-slate-900"
            >
              {showPullAdvanced ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              <span>高级：指定 meeting_id / record_file_id</span>
            </button>
          </div>

          <button
            type="submit"
            disabled={busyKey === 'pull'}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>{busyKey === 'pull' ? '正在向腾讯会议拉取...' : '立即拉取云端纪要'}</span>
          </button>
        </div>

        {showPullAdvanced && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
            <label className="block space-y-1">
              <span className="text-[12px] font-medium text-slate-700">会议 ID（meeting_id，选填）</span>
              <input
                type="text"
                value={pullMeetingId}
                onChange={(e) => setPullMeetingId(e.target.value)}
                placeholder="已知 meeting_id 时可直接填写"
                className="w-full px-3 py-1.5 text-[13px] border border-slate-300 rounded-md"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[12px] font-medium text-slate-700">录制文件 ID（record_file_id，选填）</span>
              <input
                type="text"
                value={pullRecordFileId}
                onChange={(e) => setPullRecordFileId(e.target.value)}
                placeholder="已知 record_file_id 时可直接填写"
                className="w-full px-3 py-1.5 text-[13px] border border-slate-300 rounded-md"
              />
            </label>
          </div>
        )}

        {pullResult && (
          <div
            className={`p-4 rounded-lg border text-[13px] space-y-2 ${
              pullResult.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                : 'bg-amber-50 border-amber-200 text-amber-950'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold flex items-center gap-1.5">
                {pullResult.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                ) : (
                  <XCircle className="w-4 h-4 text-amber-700 shrink-0" />
                )}
                <span>{pullResult.message}</span>
              </span>
              <span className="text-[12px] opacity-75 tabular-nums">耗时 {pullResult.latencyMs}ms</span>
            </div>

            {pullResult.missingItems && pullResult.missingItems.length > 0 && (
              <ul className="list-disc pl-5 text-[12px] space-y-0.5">
                {pullResult.missingItems.map((m, idx) => (
                  <li key={idx}>{m}</li>
                ))}
              </ul>
            )}

            {pullResult.llmMessage && (
              <div className="text-[12px] text-slate-700">{pullResult.llmMessage}</div>
            )}

            {pullResult.ok && pullResult.signal && (
              <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12px] text-emerald-800 tabular-nums">
                  信号编号：{pullResult.signal.id} · 转写 {pullResult.paragraphCount || 0} 段 · 拆解草稿{' '}
                  {pullResult.extractedDraftCount || 0} 条
                </span>
                <button
                  type="button"
                  onClick={() => navigate('inbox', { signalId: pullResult.signal!.id })}
                  className="inline-flex items-center gap-1 px-3 py-1 text-[12px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md transition-colors whitespace-nowrap"
                >
                  <span>前往收件箱确认下发任务</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
