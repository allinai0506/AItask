import {
  Building2,
  CheckCircle2,
  Download,
  KeyRound,
  Play,
  RefreshCw,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  WeaverAttachmentProbeResult,
  WeaverFieldMappingProfile,
  WeaverOaConfig,
  WeaverOaConfigResponse,
  WeaverOaTestResult,
  WeaverRsaEncoding,
  WeaverTodoPullResult,
  WeaverUserMapping,
  WeaverWorkflowDetailResult,
  WeaverWorkflowLogsResult,
} from '../../types/domain';
import { btnPrimary, btnSecondary, Card, Field, inputCls, selectCls } from '../shared/ui';

interface WeaverOaConfigPanelProps {
  canManage: boolean;
  onSuccess?: (message: string) => void;
  onError?: (err: unknown) => void;
  onNavigateActionTemplates?: () => void;
}

export function WeaverOaConfigPanel({
  canManage,
  onSuccess,
  onError,
  onNavigateActionTemplates,
}: WeaverOaConfigPanelProps) {
  const refreshBootstrap = useAppStore((s) => s.refreshBootstrap);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [data, setData] = useState<WeaverOaConfigResponse | null>(null);
  const [form, setForm] = useState<Omit<WeaverOaConfig, 'updatedBy' | 'updatedAt'>>({
    enabled: true,
    apiBaseUrl: '',
    appId: '',
    defaultUserId: '1',
    rsaEncoding: 'hex',
    tokenTtlSeconds: 1800,
    skipSession: true,
    sendSpkHeader: false,
    strictUserMapping: false,
    autoIngestTodos: false,
    autoAnalyzeOnSync: false,
  });

  const [testResult, setTestResult] = useState<WeaverOaTestResult | null>(null);
  const [queryRequestId, setQueryRequestId] = useState('');
  const [queryUserId, setQueryUserId] = useState('');
  const [queryResult, setQueryResult] = useState<WeaverWorkflowDetailResult | null>(null);
  const [logsResult, setLogsResult] = useState<WeaverWorkflowLogsResult | null>(null);
  const [probeFileIds, setProbeFileIds] = useState('');
  const [probeResult, setProbeResult] = useState<WeaverAttachmentProbeResult | null>(null);

  const [todoUserId, setTodoUserId] = useState('');
  const [todoWorkflowId, setTodoWorkflowId] = useState('');
  const [todoPageSize, setTodoPageSize] = useState(10);
  const [todoIngest, setTodoIngest] = useState(false);
  const [todoResult, setTodoResult] = useState<WeaverTodoPullResult | null>(null);

  const [userMappings, setUserMappings] = useState<WeaverUserMapping[]>([]);
  const [newUserMap, setNewUserMap] = useState({ haflowUserId: '', e9UserId: '', e9Workcode: '', e9LoginId: '', e9UserName: '' });
  const [fieldMappings, setFieldMappings] = useState<WeaverFieldMappingProfile[]>([]);
  const [newFieldMap, setNewFieldMap] = useState({
    workflowId: '',
    workflowName: '',
    formKind: 'expense_payment' as 'employee_expense' | 'expense_payment' | 'generic',
    remarkFieldId: 'remark',
    fieldMapJson: '{"amount":"field10004","paymentType":"field10005"}',
    attachmentFieldIds: '',
  });

  const loadConfig = useCallback(async () => {
    try {
      const [resp, uRes, fRes] = await Promise.all([
        apiRequest<WeaverOaConfigResponse>('/connectors/weaver-oa/config'),
        apiRequest<{ items: WeaverUserMapping[] }>('/connectors/weaver-oa/user-mappings').catch(() => ({ items: [] })),
        apiRequest<{ items: WeaverFieldMappingProfile[] }>('/connectors/weaver-oa/field-mappings').catch(() => ({ items: [] })),
      ]);
      setData(resp);
      setUserMappings(uRes.items || []);
      setFieldMappings(fRes.items || []);
      setForm({
        enabled: resp.config.enabled,
        apiBaseUrl: resp.config.apiBaseUrl,
        appId: resp.config.appId,
        defaultUserId: resp.config.defaultUserId,
        rsaEncoding: resp.config.rsaEncoding,
        tokenTtlSeconds: resp.config.tokenTtlSeconds,
        skipSession: resp.config.skipSession,
        sendSpkHeader: Boolean(resp.config.sendSpkHeader),
        strictUserMapping: Boolean(resp.config.strictUserMapping),
        autoIngestTodos: resp.config.autoIngestTodos,
        autoAnalyzeOnSync: resp.config.autoAnalyzeOnSync,
      });
    } catch (err) {
      onError?.(err);
    }
  }, [onError]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setBusyKey('save');
    try {
      const saved = await apiRequest<WeaverOaConfigResponse>('/connectors/weaver-oa/config', {
        method: 'PUT',
        body: form,
      });
      setData(saved);
      onSuccess?.('已保存泛微 Ecology 9 原生对接配置');
    } catch (err) {
      onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleTest = async (forceReRegister = false) => {
    if (!canManage) return;
    setBusyKey(forceReRegister ? 'retest' : 'test');
    setTestResult(null);
    try {
      const res = await apiRequest<WeaverOaTestResult>('/connectors/weaver-oa/test-connection', {
        method: 'POST',
        body: { userId: form.defaultUserId || undefined, forceReRegister },
      });
      setTestResult(res);
      await loadConfig();
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) {
        setTestResult(err.payload as unknown as WeaverOaTestResult);
      } else {
        onError?.(err);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleQueryWorkflow = async (e: FormEvent) => {
    e.preventDefault();
    setBusyKey('query');
    setQueryResult(null);
    try {
      const res = await apiRequest<WeaverWorkflowDetailResult>(
        '/connectors/weaver-oa/workflow-request',
        {
          method: 'POST',
          body: {
            requestId: queryRequestId.trim(),
            userId: queryUserId.trim() || undefined,
          },
        }
      );
      setQueryResult(res);
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) {
        setQueryResult(err.payload as unknown as WeaverWorkflowDetailResult);
      } else {
        onError?.(err);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handlePullTodos = async (e: FormEvent) => {
    e.preventDefault();
    setBusyKey('todos');
    setTodoResult(null);
    try {
      const res = await apiRequest<WeaverTodoPullResult>('/connectors/weaver-oa/pull-todos', {
        method: 'POST',
        body: {
          userId: todoUserId.trim() || undefined,
          workflowId: todoWorkflowId.trim() || undefined,
          pageNo: 1,
          pageSize: todoPageSize,
          ingestToInbox: todoIngest,
          autoAnalyze: form.autoAnalyzeOnSync,
        },
      });
      setTodoResult(res);
      if (res.ok && todoIngest) {
        await refreshBootstrap();
        onSuccess?.(res.message);
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) {
        setTodoResult(err.payload as unknown as WeaverTodoPullResult);
      } else {
        onError?.(err);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleQueryLogs = async () => {
    if (!queryRequestId.trim()) return;
    setBusyKey('logs');
    setLogsResult(null);
    try {
      const res = await apiRequest<WeaverWorkflowLogsResult>('/connectors/weaver-oa/workflow-logs', {
        method: 'POST',
        body: { requestId: queryRequestId.trim(), userId: queryUserId.trim() || undefined },
      });
      setLogsResult(res);
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) {
        setLogsResult(err.payload as unknown as WeaverWorkflowLogsResult);
      } else onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleProbeAttachments = async (e: FormEvent) => {
    e.preventDefault();
    const ids = probeFileIds.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
    if (ids.length === 0) return;
    setBusyKey('probe');
    setProbeResult(null);
    try {
      const res = await apiRequest<WeaverAttachmentProbeResult>('/connectors/weaver-oa/attachments/probe', {
        method: 'POST',
        body: { fileIds: ids, userId: queryUserId.trim() || undefined },
      });
      setProbeResult(res);
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) {
        setProbeResult(err.payload as unknown as WeaverAttachmentProbeResult);
      } else onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveUserMapping = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setBusyKey('usermap');
    try {
      const res = await apiRequest<{ items: WeaverUserMapping[] }>('/connectors/weaver-oa/user-mappings', {
        method: 'PUT',
        body: { ...newUserMap, active: true },
      });
      setUserMappings(res.items || []);
      setNewUserMap({ haflowUserId: '', e9UserId: '', e9Workcode: '', e9LoginId: '', e9UserName: '' });
      onSuccess?.('已保存泛微 E9 用户身份映射');
    } catch (err) {
      onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteUserMapping = async (haflowUserId: string) => {
    if (!canManage) return;
    try {
      const res = await apiRequest<{ items: WeaverUserMapping[] }>(
        `/connectors/weaver-oa/user-mappings/${encodeURIComponent(haflowUserId)}`,
        { method: 'DELETE' }
      );
      setUserMappings(res.items || []);
    } catch (err) {
      onError?.(err);
    }
  };

  const handleSaveFieldMapping = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setBusyKey('fieldmap');
    try {
      const parsedMap = JSON.parse(newFieldMap.fieldMapJson || '{}') as Record<string, string>;
      const res = await apiRequest<{ items: WeaverFieldMappingProfile[] }>('/connectors/weaver-oa/field-mappings', {
        method: 'PUT',
        body: {
          workflowId: newFieldMap.workflowId.trim(),
          workflowName: newFieldMap.workflowName.trim(),
          formKind: newFieldMap.formKind,
          remarkFieldId: newFieldMap.remarkFieldId.trim() || 'remark',
          fieldMap: parsedMap,
          attachmentFieldIds: newFieldMap.attachmentFieldIds.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean),
        },
      });
      setFieldMappings(res.items || []);
      setNewFieldMap({ ...newFieldMap, workflowId: '', workflowName: '' });
      onSuccess?.('已保存流程字段 ID 映射');
    } catch (err) {
      onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteFieldMapping = async (workflowId: string) => {
    if (!canManage) return;
    try {
      const res = await apiRequest<{ items: WeaverFieldMappingProfile[] }>(
        `/connectors/weaver-oa/field-mappings/${encodeURIComponent(workflowId)}`,
        { method: 'DELETE' }
      );
      setFieldMappings(res.items || []);
    } catch (err) {
      onError?.(err);
    }
  };

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-4 text-[13px]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <h3 className="text-base font-semibold text-[#0D306F] flex items-center gap-2">
              <Building2 className="w-4 h-4 text-[#21569E] shrink-0" aria-hidden="true" />
              泛微 Ecology 9 原生 REST OpenAPI 对接
            </h3>
            <p className="text-[#465B78] leading-relaxed">
              内置泛微 E9 官方三步动态鉴权：自动执行 <span className="font-medium text-[#0F2544]">regist</span> 换取动态公钥 <span className="font-medium text-[#0F2544]">spk</span> 与 <span className="font-medium text-[#0F2544]">secrit</span> → RSA/PKCS1 加密换取 <span className="font-medium text-[#0F2544]">applytoken</span> 并内存缓存刷新 → 调用业务接口时自动注入 <span className="font-medium text-[#0F2544]">appid / token / 加密 userid</span> 请求头。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onNavigateActionTemplates && (
              <button type="button" onClick={onNavigateActionTemplates} className={btnSecondary}>
                前往动作模板
              </button>
            )}
            <span
              className={`inline-flex items-center gap-1 font-medium whitespace-nowrap ${
                data?.envStatus.restApiReady ? 'text-[#0D9478]' : 'text-amber-700'
              }`}
            >
              {data?.envStatus.restApiReady ? (
                <>
                  <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                  基础参数已就绪
                </>
              ) : (
                <>
                  <KeyRound className="w-4 h-4" aria-hidden="true" />
                  待配置地址与 AppID
                </>
              )}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-2 border-t border-[#DCE5F2]">
          <div className="p-3 rounded-lg bg-[#F4F7FB]">
            <div className="text-[#697D9B]">当前生效地址</div>
            <div className="font-medium text-[#0F2544] mt-0.5 truncate">
              {data?.effective.apiBaseUrl || '未配置（可填下方或配 WEAVER_OA_URL）'}
            </div>
          </div>
          <div className="p-3 rounded-lg bg-[#F4F7FB]">
            <div className="text-[#697D9B]">许可证 AppID</div>
            <div className="font-medium text-[#0F2544] mt-0.5 truncate">
              {data?.effective.appId || '未配置（可填下方或配 WEAVER_APP_ID）'}
            </div>
          </div>
          <div className="p-3 rounded-lg bg-[#F4F7FB]">
            <div className="text-[#697D9B]">动态 Token 与加密落盘状态</div>
            <div className="font-medium text-[#0F2544] mt-0.5 tabular-nums">
              {data?.envStatus.tokenCached
                ? '已缓存有效令牌（401 自动续期）'
                : data?.envStatus.authStatePersisted
                  ? `已加密持久化（${data.envStatus.authStateKeyMode === 'env_key' ? '环境变量主密钥' : '进程临时密钥'}）`
                  : data?.envStatus.preRegisteredKeyPairConfigured
                    ? '已挂载预注册 spk/secret'
                    : '待首次握手换取（AES-256-GCM 加密）'}
            </div>
          </div>
        </div>

        <form onSubmit={handleSave} className="space-y-3 pt-1">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Field
              label="泛微 E9 服务地址 (API Base URL)"
              hint="内网地址需加入服务端环境变量 CONNECTOR_INTRANET_ALLOWLIST"
            >
              <input
                value={form.apiBaseUrl}
                onChange={(e) => setForm({ ...form, apiBaseUrl: e.target.value })}
                placeholder="例如 https://oa.company.com 或 http://10.20.1.8:8080"
                className={inputCls}
              />
            </Field>
            <Field
              label="泛微许可证 AppID"
              hint="需已在泛微数据库 ECOLOGY_BIZ_EC 表中登记（也可配 WEAVER_APP_ID）"
            >
              <input
                value={form.appId}
                onChange={(e) => setForm({ ...form, appId: e.target.value })}
                placeholder="例如 EEAA5436-7577-4BE0-8C6C-89E9D88805EA"
                className={inputCls}
              />
            </Field>
            <Field
              label="默认 OA 操作人 UserID"
              hint="调用 paService 时将用 spk 自动 RSA 加密放入 userid 请求头"
            >
              <input
                value={form.defaultUserId}
                onChange={(e) => setForm({ ...form, defaultUserId: e.target.value })}
                placeholder="例如 1 或 14720"
                className={inputCls}
              />
            </Field>
            <Field
              label="RSA 密文编码格式"
              hint="泛微 E9 官方 Hutool 示例默认 hex，部分定制环境为 base64"
            >
              <select
                value={form.rsaEncoding}
                onChange={(e) =>
                  setForm({ ...form, rsaEncoding: e.target.value as WeaverRsaEncoding })
                }
                className={`${selectCls} w-full`}
              >
                <option value="hex">Hex 十六进制（官方默认 encryptHex）</option>
                <option value="base64">Base64（encryptBase64）</option>
              </select>
            </Field>
            <Field label="Token 有效期（秒）" hint="向 applytoken 申请的缓存时长（300~86400 秒）">
              <input
                type="number"
                min={300}
                max={86400}
                value={form.tokenTtlSeconds}
                onChange={(e) =>
                  setForm({ ...form, tokenTtlSeconds: Number(e.target.value) || 1800 })
                }
                className={inputCls}
              />
            </Field>
            <div className="flex flex-col justify-end gap-2 pb-1">
              <label className="flex items-center gap-2 text-[#0F2544] cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                  className="h-4 w-4 accent-[#21569E]"
                />
                启用泛微 E9 原生 REST 对接
              </label>
              <label className="flex items-center gap-2 text-[#0F2544] cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.skipSession}
                  onChange={(e) => setForm({ ...form, skipSession: e.target.checked })}
                  className="h-4 w-4 accent-[#21569E]"
                />
                业务请求自动携带 skipsession=1（绕过网页登录态拦截）
              </label>
              <label className="flex items-center gap-2 text-[#0F2544] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(form.sendSpkHeader)}
                  onChange={(e) => setForm({ ...form, sendSpkHeader: e.target.checked })}
                  className="h-4 w-4 accent-[#21569E]"
                />
                兼容老补丁：业务请求头同时附带 spk
              </label>
              <label className="flex items-center gap-2 text-[#0F2544] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(form.strictUserMapping)}
                  onChange={(e) => setForm({ ...form, strictUserMapping: e.target.checked })}
                  className="h-4 w-4 accent-[#21569E]"
                />
                严格用户映射：禁止未绑定账号回退默认管理员 userid=1
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {canManage && (
              <>
                <button type="submit" disabled={busyKey !== null} className={btnPrimary}>
                  <Save className="w-4 h-4" />
                  {busyKey === 'save' ? '保存中...' : '保存配置'}
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleTest(false)}
                  className={btnSecondary}
                >
                  <Play className="w-3.5 h-3.5 text-[#21569E]" />
                  {busyKey === 'test' ? '正在握手探测...' : '测试 RSA 握手与连通性'}
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleTest(true)}
                  className={btnSecondary}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  {busyKey === 'retest' ? '重新注册中...' : '强制重新注册 (regist)'}
                </button>
              </>
            )}
          </div>
        </form>

        {testResult && (
          <div
            role="status"
            className={`p-3 rounded-lg border leading-relaxed ${
              testResult.ok
                ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                : 'bg-amber-50/80 border-amber-200 text-amber-900'
            }`}
          >
            <div className="font-semibold">
              {testResult.ok ? '泛微 E9 握手与业务探测通过' : '连通性检测未通过'}
              <span className="font-normal text-[#465B78] ml-2 tabular-nums">
                耗时 {testResult.latencyMs}ms
                {testResult.registMode ? ` · 密钥来源：${testResult.registMode}` : ''}
              </span>
            </div>
            <div className="mt-1">{testResult.message}</div>
          </div>
        )}

        <details className="pt-2 border-t border-[#DCE5F2]">
          <summary className="cursor-pointer font-medium text-[#21569E] hover:text-[#174A8D] select-none">
            泛微 E9 服务器侧前置放行核对清单（IT 实施参考）
          </summary>
          <div className="mt-2 p-3 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] text-[#465B78] space-y-1.5 leading-relaxed">
            <div>1. 在泛微数据库表 ECOLOGY_BIZ_EC 登记当前 AppID，并刷新后台缓存。</div>
            <div>
              2. 在 ecology/WEB-INF/prop/weaver_session_filter.properties 的 unchecksessionurl 放行
              /api/ec/dev/auth/regist;/api/ec/dev/auth/applytoken;。
            </div>
            <div>
              3. 如启用了 IP 白名单，在 weaver_rest_token.properties 的 allowIp 中加入本服务出口 IP；如泛微部署在内网，请将泛微主机/网段加入本系统环境变量 CONNECTOR_INTRANET_ALLOWLIST。
            </div>
            <div>
              4. 若企业已完成一次性 regist，也可直接通过服务端环境变量 WEAVER_OA_SPK 与 WEAVER_OA_SECRET 注入已注册密钥对，避免重复注册导致既有 Token 失效。
            </div>
          </div>
        </details>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4 space-y-3 text-[13px]">
          <div>
            <h4 className="text-sm font-semibold text-[#0D306F]">
              实时查询流程审批进度 (getWorkflowRequest)
            </h4>
            <p className="text-[#465B78] mt-0.5">
              自动完成 RSA 鉴权并实时调用 /api/workflow/paService/getWorkflowRequest 读取当前节点、审批状态与表单主表字段。
            </p>
          </div>
          <form onSubmit={handleQueryWorkflow} className="space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <Field label="流程请求 ID (requestId) *">
                <input
                  value={queryRequestId}
                  onChange={(e) => setQueryRequestId(e.target.value)}
                  placeholder="例如 289303"
                  className={inputCls}
                  required
                />
              </Field>
              <Field label="OA 操作人 UserID（可选）">
                <input
                  value={queryUserId}
                  onChange={(e) => setQueryUserId(e.target.value)}
                  placeholder={`默认使用 ${form.defaultUserId || '1'}`}
                  className={inputCls}
                />
              </Field>
            </div>
            <button type="submit" disabled={busyKey !== null} className={btnPrimary}>
              <Search className="w-4 h-4" />
              {busyKey === 'query' ? '查询中...' : '实时查询流程'}
            </button>
          </form>

          {queryResult && (
            <div className="p-3 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] space-y-2">
              <div className={queryResult.ok ? 'text-[#0D9478] font-semibold' : 'text-amber-800 font-semibold'}>
                {queryResult.message}
              </div>
              {queryResult.workflow && (
                <div className="space-y-1 text-[#0F2544]">
                  <div>流程名称：{queryResult.workflow.requestName}</div>
                  <div className="text-[#465B78]">
                    当前节点：{queryResult.workflow.currentNodeName || '未返回'} · 状态：
                    {queryResult.workflow.status || '未返回'} · 发起人：
                    {queryResult.workflow.creatorName || queryResult.workflow.creatorId || '未返回'}
                  </div>
                  {queryResult.workflow.mainTableFields && queryResult.workflow.mainTableFields.length > 0 && (
                    <div className="pt-1.5 border-t border-[#DCE5F2] space-y-1">
                      <div className="text-[#697D9B] font-medium">主表关键字段</div>
                      {queryResult.workflow.mainTableFields.slice(0, 8).map((f) => (
                        <div key={f.fieldName} className="text-[#465B78]">
                          {f.fieldLabel || f.fieldName}：{f.fieldValue}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </Card>

        <Card className="p-4 space-y-3 text-[13px]">
          <div>
            <h4 className="text-sm font-semibold text-[#0D306F]">
              实时拉取待办流程 (getToDoWorkflowRequestList)
            </h4>
            <p className="text-[#465B78] mt-0.5">
              拉取指定 OA 用户的待办审批单据，并支持一键幂等同步至「统一收件箱」供 AI 拆解与督办跟踪。
            </p>
          </div>
          <form onSubmit={handlePullTodos} className="space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <Field label="OA UserID（可选）">
                <input
                  value={todoUserId}
                  onChange={(e) => setTodoUserId(e.target.value)}
                  placeholder={`默认 ${form.defaultUserId || '1'}`}
                  className={inputCls}
                />
              </Field>
              <Field label="流程类型 ID（可选）">
                <input
                  value={todoWorkflowId}
                  onChange={(e) => setTodoWorkflowId(e.target.value)}
                  placeholder="留空查全部"
                  className={inputCls}
                />
              </Field>
              <Field label="拉取条数">
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={todoPageSize}
                  onChange={(e) => setTodoPageSize(Number(e.target.value) || 10)}
                  className={inputCls}
                />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-[#0F2544] cursor-pointer">
              <input
                type="checkbox"
                checked={todoIngest}
                onChange={(e) => setTodoIngest(e.target.checked)}
                className="h-4 w-4 accent-[#21569E]"
              />
              将拉取到的待办流程幂等写入「统一收件箱」（按 requestId 自动防重）
            </label>
            <button type="submit" disabled={busyKey !== null} className={btnPrimary}>
              <Download className="w-4 h-4" />
              {busyKey === 'todos'
                ? '拉取中...'
                : todoIngest
                  ? '拉取并写入统一收件箱'
                  : '实时查询待办列表'}
            </button>
          </form>

          {todoResult && (
            <div className="p-3 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] space-y-2">
              <div className={todoResult.ok ? 'text-[#0D9478] font-semibold' : 'text-amber-800 font-semibold'}>
                {todoResult.message}
              </div>
              {todoResult.items.length > 0 && (
                <div className="divide-y divide-[#DCE5F2]">
                  {todoResult.items.slice(0, 6).map((item) => (
                    <div key={item.requestId} className="py-1.5">
                      <div className="font-medium text-[#0F2544]">{item.requestName}</div>
                      <div className="text-[#697D9B] tabular-nums">
                        ID: {item.requestId}
                        {item.currentNodeName ? ` · 节点：${item.currentNodeName}` : ''}
                        {item.creatorName ? ` · 发起人：${item.creatorName}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4 space-y-3 text-[13px]">
          <div>
            <h4 className="text-sm font-semibold text-[#0D306F]">审批流转意见与附件状态探测</h4>
            <p className="text-[#465B78] mt-0.5">
              基于上方 requestId 查询历史审批意见（getWorkflowRequestLogs），或按 fileId 探测泛微附件真实可读性。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={busyKey !== null || !queryRequestId.trim()} onClick={() => void handleQueryLogs()} className={btnSecondary}>
              {busyKey === 'logs' ? '查询意见中...' : '查询当前流程流转意见'}
            </button>
          </div>
          {logsResult && (
            <div className="p-2.5 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] space-y-1 text-[#0F2544]">
              <div className={logsResult.ok ? 'text-[#0D9478] font-medium' : 'text-amber-800 font-medium'}>{logsResult.message}</div>
              {logsResult.logs.slice(0, 6).map((lg, idx) => (
                <div key={lg.logId || idx} className="text-[#465B78]">
                  {lg.nodeName || '-'} · {lg.operatorName || lg.operatorId || '-'} · {lg.remark || '无意见'}
                </div>
              ))}
            </div>
          )}
          <form onSubmit={handleProbeAttachments} className="flex flex-wrap items-end gap-2 pt-2 border-t border-[#DCE5F2]">
            <div className="flex-1 min-w-[180px]">
              <Field label="泛微附件 fileId（逗号或空格分隔）">
                <input
                  value={probeFileIds}
                  onChange={(e) => setProbeFileIds(e.target.value)}
                  placeholder="例如 12041, 12042"
                  className={inputCls}
                />
              </Field>
            </div>
            <button type="submit" disabled={busyKey !== null} className={btnSecondary}>
              {busyKey === 'probe' ? '探测中...' : '探测附件权限'}
            </button>
          </form>
          {probeResult && (
            <div className="p-2.5 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] space-y-1">
              <div className="font-medium text-[#0F2544]">{probeResult.message}</div>
              {probeResult.items.map((it) => (
                <div key={it.fileId} className="text-[#465B78]">
                  #{it.fileId}：{it.status === 'accessible' ? '可访问' : it.status === 'missing' ? '确认缺失' : '未核验'}
                  {it.reason ? `（${it.reason}）` : ''}
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-4 space-y-3 text-[13px]">
          <div>
            <h4 className="text-sm font-semibold text-[#0D306F]">用户身份映射（HAFlow ↔ 泛微 E9）</h4>
            <p className="text-[#465B78] mt-0.5">
              用于按真实审批人透传加密 userid，并支撑入站 SSO 断言安全换票（{data?.envStatus.mappedUserCount ?? 0} 条启用）。
            </p>
          </div>
          {canManage && (
            <form onSubmit={handleSaveUserMapping} className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <input value={newUserMap.haflowUserId} onChange={(e) => setNewUserMap({ ...newUserMap, haflowUserId: e.target.value })} placeholder="HAFlow ID*" className={inputCls} required />
              <input value={newUserMap.e9UserId} onChange={(e) => setNewUserMap({ ...newUserMap, e9UserId: e.target.value })} placeholder="E9 UserID*" className={inputCls} required />
              <input value={newUserMap.e9Workcode} onChange={(e) => setNewUserMap({ ...newUserMap, e9Workcode: e.target.value })} placeholder="工号 workcode" className={inputCls} />
              <button type="submit" disabled={busyKey !== null} className={btnPrimary}>绑定</button>
            </form>
          )}
          <div className="divide-y divide-[#DCE5F2] max-h-40 overflow-y-auto">
            {userMappings.length === 0 ? (
              <div className="text-[#697D9B] py-2">暂无映射记录</div>
            ) : userMappings.map((m) => (
              <div key={m.haflowUserId} className="py-1.5 flex items-center justify-between gap-2">
                <span className="text-[#0F2544] truncate">{m.haflowUserId} ↔ E9 #{m.e9UserId} {m.e9Workcode ? `(${m.e9Workcode})` : ''}</span>
                {canManage && (
                  <button type="button" onClick={() => void handleDeleteUserMapping(m.haflowUserId)} className="text-[#697D9B] hover:text-rose-600" aria-label="删除映射">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Card className="p-4 space-y-3 text-[13px]">
        <div>
          <h4 className="text-sm font-semibold text-[#0D306F]">流程字段 ID 映射（对接客户真实 fieldXXXX）</h4>
          <p className="text-[#465B78] mt-0.5">
            保存各流程的 E9 物理字段 ID 与语义字段映射，可配合 e9-field-probe.js 与 e9-ecode-snippet.js 使用。
          </p>
        </div>
        {canManage && (
          <form onSubmit={handleSaveFieldMapping} className="grid grid-cols-1 md:grid-cols-4 gap-2">
            <input value={newFieldMap.workflowId} onChange={(e) => setNewFieldMap({ ...newFieldMap, workflowId: e.target.value })} placeholder="workflowId*" className={inputCls} required />
            <input value={newFieldMap.workflowName} onChange={(e) => setNewFieldMap({ ...newFieldMap, workflowName: e.target.value })} placeholder="流程名称" className={inputCls} />
            <select value={newFieldMap.formKind} onChange={(e) => setNewFieldMap({ ...newFieldMap, formKind: e.target.value as 'employee_expense' | 'expense_payment' | 'generic' })} className={selectCls}>
              <option value="expense_payment">费用款项支付</option>
              <option value="employee_expense">员工通用费用报销</option>
              <option value="generic">通用审批流程</option>
            </select>
            <input value={newFieldMap.remarkFieldId} onChange={(e) => setNewFieldMap({ ...newFieldMap, remarkFieldId: e.target.value })} placeholder="意见字段 ID (remark)" className={inputCls} />
            <div className="md:col-span-3">
              <input value={newFieldMap.fieldMapJson} onChange={(e) => setNewFieldMap({ ...newFieldMap, fieldMapJson: e.target.value })} placeholder='{"amount":"field10004","paymentType":"field10005"}' className={inputCls} />
            </div>
            <button type="submit" disabled={busyKey !== null} className={btnPrimary}>保存字段映射</button>
          </form>
        )}
        <div className="divide-y divide-[#DCE5F2]">
          {fieldMappings.length === 0 ? (
            <div className="text-[#697D9B] py-2">暂无流程字段映射</div>
          ) : fieldMappings.map((fm) => (
            <div key={fm.workflowId} className="py-1.5 flex items-center justify-between gap-2">
              <div className="min-w-0 truncate text-[#0F2544]">
                WF #{fm.workflowId} {fm.workflowName || ''} · {fm.formKind} · {Object.keys(fm.fieldMap).length} 个字段
              </div>
              {canManage && (
                <button type="button" onClick={() => void handleDeleteFieldMapping(fm.workflowId)} className="text-[#697D9B] hover:text-rose-600" aria-label="删除字段映射">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
