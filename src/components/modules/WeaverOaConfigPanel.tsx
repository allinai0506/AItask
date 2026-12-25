import {
  AlertCircle,
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Download,
  FileSpreadsheet,
  FlaskConical,
  Link2,
  Play,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Users,
  Wand2,
} from 'lucide-react';
import { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import type {
  WeaverAttachmentProbeResult,
  WeaverAutoMatchResponse,
  WeaverBodyFormat,
  WeaverDiagnosticsResponse,
  WeaverFieldMappingProfile,
  WeaverFieldPresetItem,
  WeaverFormValidationReportView,
  WeaverOaConfig,
  WeaverOaConfigResponse,
  WeaverOaTestResult,
  WeaverRsaEncoding,
  WeaverSetupKitResponse,
  WeaverSmartConnectResult,
  WeaverTodoPullResult,
  WeaverUserMapping,
  WeaverWorkflowDetailResult,
  WeaverWorkflowFieldValue,
  WeaverWorkflowLogsResult,
} from '../../types/domain';
import { btnPrimary, btnSecondary, Card, Field, inputCls, selectCls } from '../shared/ui';

interface WeaverOaConfigPanelProps {
  canManage: boolean;
  onSuccess?: (message: string) => void;
  onError?: (err: unknown) => void;
  onNavigateActionTemplates?: () => void;
}

interface HaflowUserOption {
  id: string;
  name: string;
  email: string;
  departmentId: string;
}

interface SamplePreviewResponse {
  scenario: string;
  title: string;
  isOfflineSample: boolean;
  report: WeaverFormValidationReportView;
}

type WizardStep = 0 | 1 | 2 | 3 | 4;

const STEP_META: Array<{ id: WizardStep; title: string; subtitle: string; owner: 'it' | 'consultant' }> = [
  { id: 0, title: 'IT 前提放行', subtitle: 'DB / 白名单 / 重启', owner: 'it' },
  { id: 1, title: '连上泛微', subtitle: '网址与编码适配', owner: 'consultant' },
  { id: 2, title: '同步人员', subtitle: '探测或 CSV 导入', owner: 'consultant' },
  { id: 3, title: '选流程与字段', subtitle: '下拉选，免写代码', owner: 'consultant' },
  { id: 4, title: '装进泛微', subtitle: '复制脚本与试跑', owner: 'consultant' },
];

const STEP0_ITEMS: Array<{ id: string; title: string; detail: string; required: boolean }> = [
  {
    id: 'ec_biz_ec',
    title: '登记 AppID（ECOLOGY_BIZ_EC）',
    detail: '客户 DBA 在泛微数据库表 ECOLOGY_BIZ_EC 中登记 AppID 并刷新缓存。',
    required: true,
  },
  {
    id: 'session_filter',
    title: '放行鉴权白名单并重启 E9 服务',
    detail: '在 ecology/WEB-INF/prop/weaver_session_filter.properties 的 unchecksessionurl 追加 /api/ec/dev/auth/regist;/api/ec/dev/auth/applytoken; 后重启 Resin/Tomcat。',
    required: true,
  },
  {
    id: 'rest_allow_ip',
    title: '核对 IP 白名单（如已开启）',
    detail: '在 ecology/WEB-INF/prop/weaver_rest_token.properties 的 allowIp 中加入 HAFlow 出口 IP。',
    required: false,
  },
  {
    id: 'cors_iframe',
    title: '确认跨域 / iframe 嵌入与安全策略',
    detail: '如需把审批副驾嵌入 E9 流程页，确认 E9 访问地址与 HAFLOW_EMBED_ALLOWED_ORIGINS 匹配并放行安全防火墙。',
    required: false,
  },
  {
    id: 'hrm_optional',
    title: '确认人员同步方式（可选）',
    detail: '/api/hrm/resful/getHrmResource 并非所有 E9 补丁自带；无此接口无需强开，第 2 步直接用 CSV / Excel 批量导入（或后续接 HrmService WebService / ESB）。',
    required: false,
  },
];

const STEP0_STORAGE_PREFIX = 'haflow_e9_step0_checks_v1:';
const USER_IMPORT_CSV_TEMPLATE =
  'e9UserId,name,workcode,loginId,email,departmentName,haflowEmail\n' +
  '101,张三,EMP001,zhangsan,zhangsan@company.com,财务部,zhangsan@company.com\n' +
  '102,李四,EMP002,lisi,lisi@company.com,采购部,\n';

export function WeaverOaConfigPanel({
  canManage,
  onSuccess,
  onError,
  onNavigateActionTemplates,
}: WeaverOaConfigPanelProps) {
  const refreshBootstrap = useAppStore((s) => s.refreshBootstrap);
  const [step, setStep] = useState<WizardStep>(1);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [data, setData] = useState<WeaverOaConfigResponse | null>(null);
  const [diagnostics, setDiagnostics] = useState<WeaverDiagnosticsResponse | null>(null);
  const [setupKit, setSetupKit] = useState<WeaverSetupKitResponse | null>(null);
  const [visualPickerEnabled, setVisualPickerEnabled] = useState(true);
  const [mobileAdaptive, setMobileAdaptive] = useState(true);
  const [grayWorkflowIds, setGrayWorkflowIds] = useState('');
  const [grayUserIds, setGrayUserIds] = useState('');
  const [ssoProviderUrl, setSsoProviderUrl] = useState('');

  const [form, setForm] = useState<Omit<WeaverOaConfig, 'updatedBy' | 'updatedAt'>>({
    enabled: true,
    apiBaseUrl: '',
    appId: '',
    defaultUserId: '1',
    rsaEncoding: 'hex',
    paServiceBodyFormat: 'form',
    tokenTtlSeconds: 1800,
    skipSession: true,
    sendSpkHeader: false,
    strictUserMapping: false,
    autoIngestTodos: false,
    autoAnalyzeOnSync: false,
  });

  const [step0Checks, setStep0Checks] = useState<Record<string, boolean>>({});
  const [smartResult, setSmartResult] = useState<WeaverSmartConnectResult | null>(null);
  const [testResult, setTestResult] = useState<WeaverOaTestResult | null>(null);

  // Step 2: Org users & auto-match + CSV/Excel import fallback
  const [userMappings, setUserMappings] = useState<WeaverUserMapping[]>([]);
  const [haflowUsers, setHaflowUsers] = useState<HaflowUserOption[]>([]);
  const [autoMatchReport, setAutoMatchReport] = useState<WeaverAutoMatchResponse | null>(null);
  const [userImportText, setUserImportText] = useState('');
  const [manualMap, setManualMap] = useState({ haflowUserId: '', e9UserId: '', e9Workcode: '', e9UserName: '' });

  // Step 3: Visual zero-JSON field mapping
  const [fieldMappings, setFieldMappings] = useState<WeaverFieldMappingProfile[]>([]);
  const [fieldWorkflowId, setFieldWorkflowId] = useState('');
  const [fieldWorkflowName, setFieldWorkflowName] = useState('');
  const [fieldFormId, setFieldFormId] = useState('');
  const [fieldIsBill, setFieldIsBill] = useState('');
  const [fieldFormKind, setFieldFormKind] = useState<'expense_payment' | 'employee_expense' | 'generic'>('expense_payment');
  const [fieldRemarkId, setFieldRemarkId] = useState('remark');
  const [fieldAttachIds, setFieldAttachIds] = useState('');
  const [fieldMapDraft, setFieldMapDraft] = useState<Record<string, string>>({});
  const [sampleRequestIdForFields, setSampleRequestIdForFields] = useState('');
  const [discoveredFields, setDiscoveredFields] = useState<WeaverWorkflowFieldValue[]>([]);
  const [discoveredTodos, setDiscoveredTodos] = useState<Array<{ workflowId?: string; workflowName?: string; requestId: string; requestName: string }>>([]);
  const [importScanText, setImportScanText] = useState('');
  const [cloneSourceId, setCloneSourceId] = useState<string | null>(null);
  const [cloneTargetId, setCloneTargetId] = useState('');
  const [cloneTargetName, setCloneTargetName] = useState('');

  // Step 4: Sandbox preview
  const [sandboxScenario, setSandboxScenario] = useState<'payment_missing_invoice' | 'payment_pass' | 'expense_over_standard'>('payment_missing_invoice');
  const [sandboxResult, setSandboxResult] = useState<SamplePreviewResponse | null>(null);

  // Collapsible live diagnostics tools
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

  const loadAll = useCallback(async () => {
    try {
      const [cfgRes, diagRes, uRes, fRes, kitRes] = await Promise.all([
        apiRequest<WeaverOaConfigResponse>('/connectors/weaver-oa/config'),
        apiRequest<WeaverDiagnosticsResponse>('/connectors/weaver-oa/diagnostics').catch(() => null),
        apiRequest<{ items: WeaverUserMapping[]; haflowUsers?: HaflowUserOption[] }>('/connectors/weaver-oa/user-mappings').catch(() => ({ items: [], haflowUsers: [] })),
        apiRequest<{ items: WeaverFieldMappingProfile[] }>('/connectors/weaver-oa/field-mappings').catch(() => ({ items: [] })),
        apiRequest<WeaverSetupKitResponse>(`/connectors/weaver-oa/setup-kit?visualPicker=${visualPickerEnabled ? '1' : '0'}`).catch(() => null),
      ]);
      setData(cfgRes);
      if (diagRes) setDiagnostics(diagRes);
      setUserMappings(uRes.items || []);
      setHaflowUsers(uRes.haflowUsers || []);
      setFieldMappings(fRes.items || []);
      if (kitRes) setSetupKit(kitRes);
      setForm({
        enabled: cfgRes.config.enabled,
        apiBaseUrl: cfgRes.config.apiBaseUrl,
        appId: cfgRes.config.appId,
        defaultUserId: cfgRes.config.defaultUserId,
        rsaEncoding: cfgRes.config.rsaEncoding,
        paServiceBodyFormat: cfgRes.config.paServiceBodyFormat === 'json' ? 'json' : 'form',
        tokenTtlSeconds: cfgRes.config.tokenTtlSeconds,
        skipSession: cfgRes.config.skipSession,
        sendSpkHeader: Boolean(cfgRes.config.sendSpkHeader),
        strictUserMapping: Boolean(cfgRes.config.strictUserMapping),
        autoIngestTodos: cfgRes.config.autoIngestTodos,
        autoAnalyzeOnSync: cfgRes.config.autoAnalyzeOnSync,
      });
    } catch (err) {
      onError?.(err);
    }
  }, [onError, visualPickerEnabled]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const step0StorageKey = `${STEP0_STORAGE_PREFIX}${(data?.effective.appId || 'default').trim() || 'default'}`;

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(step0StorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, boolean>;
        setStep0Checks(parsed && typeof parsed === 'object' ? parsed : {});
      } else {
        setStep0Checks({});
      }
    } catch {
      setStep0Checks({});
    }
  }, [step0StorageKey]);

  const toggleStep0Check = (id: string) => {
    setStep0Checks((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        window.localStorage.setItem(step0StorageKey, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  const refreshKit = useCallback(async (opts?: {
    visualPicker?: boolean;
    mobileAdaptive?: boolean;
    grayWorkflowIds?: string;
    grayUserIds?: string;
    ssoProviderUrl?: string;
  }) => {
    try {
      const qs = new URLSearchParams({
        visualPicker: (opts?.visualPicker ?? visualPickerEnabled) ? '1' : '0',
        mobileAdaptive: (opts?.mobileAdaptive ?? mobileAdaptive) ? '1' : '0',
      });
      const gWf = (opts?.grayWorkflowIds ?? grayWorkflowIds).trim();
      const gUser = (opts?.grayUserIds ?? grayUserIds).trim();
      const sso = (opts?.ssoProviderUrl ?? ssoProviderUrl).trim();
      if (gWf) qs.set('grayWorkflowIds', gWf);
      if (gUser) qs.set('grayUserIds', gUser);
      if (sso) qs.set('ssoProviderUrl', sso);
      const kitRes = await apiRequest<WeaverSetupKitResponse>(`/connectors/weaver-oa/setup-kit?${qs.toString()}`);
      setSetupKit(kitRes);
    } catch (err) {
      onError?.(err);
    }
  }, [grayUserIds, grayWorkflowIds, mobileAdaptive, onError, ssoProviderUrl, visualPickerEnabled]);

  const copyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onSuccess?.(`已复制${label}`);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2200);
    } catch {
      onError?.(new Error('当前浏览器限制剪贴板访问，请手动选中复制'));
    }
  };

  const visiblePresets: WeaverFieldPresetItem[] = useMemo(() => {
    const all = setupKit?.fieldPresets || [];
    if (fieldFormKind === 'employee_expense') {
      return all.filter((p) => p.group === 'common' || p.group === 'employee_expense');
    }
    if (fieldFormKind === 'expense_payment') {
      return all.filter((p) => p.group === 'common' || p.group === 'expense_payment');
    }
    return all.filter((p) => p.group === 'common');
  }, [fieldFormKind, setupKit?.fieldPresets]);

  const requiredStep0Done = useMemo(
    () => STEP0_ITEMS.filter((it) => it.required).every((it) => Boolean(step0Checks[it.id])),
    [step0Checks]
  );

  const stepDone = useMemo(() => ({
    0: requiredStep0Done,
    1: Boolean(data?.envStatus.restApiReady),
    2: userMappings.length > 0,
    3: fieldMappings.length > 0,
    4: Boolean(diagnostics?.embedOriginAllowed && fieldMappings.length > 0),
  }), [data?.envStatus.restApiReady, diagnostics?.embedOriginAllowed, fieldMappings.length, requiredStep0Done, userMappings.length]);

  const handleSmartConnect = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setBusyKey('smart');
    setSmartResult(null);
    setTestResult(null);
    try {
      const res = await apiRequest<WeaverSmartConnectResult>('/connectors/weaver-oa/smart-connect', {
        method: 'POST',
        body: {
          apiBaseUrl: form.apiBaseUrl.trim(),
          appId: form.appId.trim(),
          defaultUserId: form.defaultUserId.trim() || '1',
        },
      });
      setSmartResult(res);
      await loadAll();
      if (res.ok) onSuccess?.(res.message);
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) {
        setSmartResult(err.payload as unknown as WeaverSmartConnectResult);
        await loadAll();
      } else {
        onError?.(err);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveAdvanced = async () => {
    if (!canManage) return;
    setBusyKey('save');
    try {
      await apiRequest<WeaverOaConfigResponse>('/connectors/weaver-oa/config', {
        method: 'PUT',
        body: form,
      });
      await loadAll();
      onSuccess?.('已保存泛微连接高级参数');
    } catch (err) {
      onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleForceReRegister = async () => {
    if (!canManage) return;
    setBusyKey('retest');
    setTestResult(null);
    try {
      const res = await apiRequest<WeaverOaTestResult>('/connectors/weaver-oa/test-connection', {
        method: 'POST',
        body: { userId: form.defaultUserId || undefined, forceReRegister: true },
      });
      setTestResult(res);
      await loadAll();
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) {
        setTestResult(err.payload as unknown as WeaverOaTestResult);
      } else onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunDiagnostics = async () => {
    setBusyKey('diag');
    try {
      const diagRes = await apiRequest<WeaverDiagnosticsResponse>('/connectors/weaver-oa/diagnostics');
      setDiagnostics(diagRes);
      onSuccess?.(`体检完成：${diagRes.readyCount}/${diagRes.totalCount} 项已就绪`);
    } catch (err) {
      onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleAutoMatchUsers = async (applyMatched: boolean) => {
    if (!canManage) return;
    setBusyKey(applyMatched ? 'matchApply' : 'matchPreview');
    try {
      const res = await apiRequest<WeaverAutoMatchResponse>('/connectors/weaver-oa/org-users/auto-match', {
        method: 'POST',
        body: { applyMatched },
      });
      setAutoMatchReport(res);
      setUserMappings(res.mappings || []);
      await handleRunDiagnosticsSilently();
      if (applyMatched && res.appliedCount > 0) {
        onSuccess?.(res.message);
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) {
        setAutoMatchReport(err.payload as unknown as WeaverAutoMatchResponse);
      } else onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleImportOrgUsers = async (applyMatched: boolean) => {
    if (!canManage || !userImportText.trim()) return;
    setBusyKey(applyMatched ? 'userImportApply' : 'userImportPreview');
    try {
      const res = await apiRequest<WeaverAutoMatchResponse>('/connectors/weaver-oa/org-users/import', {
        method: 'POST',
        body: { rawInput: userImportText, applyMatched },
      });
      setAutoMatchReport(res);
      setUserMappings(res.mappings || []);
      await handleRunDiagnosticsSilently();
      if (res.ok) {
        onSuccess?.(res.message);
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) {
        setAutoMatchReport(err.payload as unknown as WeaverAutoMatchResponse);
      } else onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleUserImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      setUserImportText(text);
      onSuccess?.(`已读取文件「${file.name}」，请点击「预览匹配」或「导入并绑定」`);
    } catch {
      onError?.(new Error('读取导入文件失败，请确认文件为 UTF-8 CSV / TSV / JSON 文本'));
    }
  };

  const handleDownloadUserTemplate = () => {
    const blob = new Blob([`\uFEFF${USER_IMPORT_CSV_TEMPLATE}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'weaver-e9-user-mapping-template.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleRunDiagnosticsSilently = async () => {
    try {
      const diagRes = await apiRequest<WeaverDiagnosticsResponse>('/connectors/weaver-oa/diagnostics');
      setDiagnostics(diagRes);
    } catch {
      // ignore
    }
  };

  const handleBindSingleUser = async (payload: {
    haflowUserId: string;
    e9UserId: string;
    e9Workcode?: string;
    e9UserName?: string;
  }) => {
    if (!canManage) return;
    setBusyKey('usermap');
    try {
      const res = await apiRequest<{ items: WeaverUserMapping[] }>('/connectors/weaver-oa/user-mappings', {
        method: 'PUT',
        body: { ...payload, active: true },
      });
      setUserMappings(res.items || []);
      setManualMap({ haflowUserId: '', e9UserId: '', e9Workcode: '', e9UserName: '' });
      await handleRunDiagnosticsSilently();
      onSuccess?.('已绑定人员账号');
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
      await handleRunDiagnosticsSilently();
    } catch (err) {
      onError?.(err);
    }
  };

  const handleLoadTodosForPicker = async () => {
    setBusyKey('pickTodos');
    try {
      const res = await apiRequest<WeaverTodoPullResult>('/connectors/weaver-oa/pull-todos', {
        method: 'POST',
        body: { pageNo: 1, pageSize: 15, ingestToInbox: false },
      });
      if (res.ok) {
        setDiscoveredTodos(
          res.items.map((it) => ({
            workflowId: it.workflowId,
            workflowName: it.workflowName,
            requestId: it.requestId,
            requestName: it.requestName,
          }))
        );
        if (res.items.length === 0) onSuccess?.('已连通泛微，但当前账号暂无待办单据可采样');
      } else {
        onError?.(new Error(res.message));
      }
    } catch (err) {
      onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDiscoverFieldsFromSample = async () => {
    const reqId = sampleRequestIdForFields.trim();
    if (!reqId) return;
    setBusyKey('discoverFields');
    try {
      const res = await apiRequest<WeaverWorkflowDetailResult>('/connectors/weaver-oa/workflow-request', {
        method: 'POST',
        body: { requestId: reqId },
      });
      if (!res.ok || !res.workflow) {
        onError?.(new Error(res.message || '未读取到流程字段'));
        return;
      }
      const wf = res.workflow;
      if (wf.workflowId) setFieldWorkflowId(wf.workflowId);
      if (wf.workflowName) setFieldWorkflowName(wf.workflowName);
      const fields = wf.mainTableFields || [];
      setDiscoveredFields(fields);
      if (fields.length > 0) {
        const inferred = await apiRequest<{ suggestions: Record<string, string> }>(
          '/connectors/weaver-oa/field-mappings/infer',
          { method: 'POST', body: { formKind: fieldFormKind, fields } }
        );
        setFieldMapDraft((prev) => ({ ...inferred.suggestions, ...prev }));
        onSuccess?.(`已读出 ${fields.length} 个字段并完成智能推荐，请核对后保存`);
      }
    } catch (err) {
      onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveFieldMapping = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    if (!fieldWorkflowId.trim()) {
      onError?.(new Error('请先填写或从待办选择流程编号'));
      return;
    }
    setBusyKey('fieldmap');
    try {
      const cleanedMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(fieldMapDraft)) {
        if (v && v.trim()) cleanedMap[k] = v.trim();
      }
      const res = await apiRequest<{ items: WeaverFieldMappingProfile[] }>('/connectors/weaver-oa/field-mappings', {
        method: 'PUT',
        body: {
          workflowId: fieldWorkflowId.trim(),
          workflowName: fieldWorkflowName.trim(),
          formId: fieldFormId.trim(),
          isBill: fieldIsBill.trim(),
          formKind: fieldFormKind,
          remarkFieldId: fieldRemarkId.trim() || 'remark',
          fieldMap: cleanedMap,
          attachmentFieldIds: fieldAttachIds.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean),
        },
      });
      setFieldMappings(res.items || []);
      await refreshKit();
      await handleRunDiagnosticsSilently();
      onSuccess?.('已保存流程字段对应关系，并自动更新第 4 步专属脚本');
    } catch (err) {
      onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleImportFieldScan = async () => {
    if (!canManage || !importScanText.trim()) return;
    setBusyKey('importScan');
    try {
      const res = await apiRequest<{
        fields: WeaverWorkflowFieldValue[];
        suggestions: Record<string, string>;
      }>('/connectors/weaver-oa/field-mappings/import', {
        method: 'POST',
        body: { rawInput: importScanText, formKind: fieldFormKind },
      });
      setDiscoveredFields(res.fields || []);
      setFieldMapDraft((prev) => ({ ...(res.suggestions || {}), ...prev }));
      onSuccess?.(`已导入 ${res.fields.length} 个字段（已跳过密码与密钥）并更新智能推荐`);
    } catch (err) {
      onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleCloneFieldMapping = async (sourceWorkflowId: string) => {
    if (!canManage) return;
    if (!cloneTargetId.trim()) {
      onError?.(new Error('请填写新版本流程编号'));
      return;
    }
    setBusyKey('cloneMap');
    try {
      const res = await apiRequest<{ items: WeaverFieldMappingProfile[] }>('/connectors/weaver-oa/field-mappings/clone', {
        method: 'POST',
        body: {
          sourceWorkflowId,
          targetWorkflowId: cloneTargetId.trim(),
          targetWorkflowName: cloneTargetName.trim() || undefined,
        },
      });
      setFieldMappings(res.items || []);
      setCloneSourceId(null);
      setCloneTargetId('');
      setCloneTargetName('');
      await refreshKit();
      await handleRunDiagnosticsSilently();
      onSuccess?.('已克隆至新版本流程并同步更新专属脚本');
    } catch (err) {
      onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleLoadMappingIntoEditor = (fm: WeaverFieldMappingProfile) => {
    setFieldWorkflowId(fm.workflowId);
    setFieldWorkflowName(fm.workflowName || '');
    setFieldFormId(fm.formId || '');
    setFieldIsBill(fm.isBill || '');
    setFieldFormKind(fm.formKind);
    setFieldRemarkId(fm.remarkFieldId || 'remark');
    setFieldAttachIds((fm.attachmentFieldIds || []).join(', '));
    setFieldMapDraft({ ...fm.fieldMap });
  };

  const handleDeleteFieldMapping = async (workflowId: string) => {
    if (!canManage) return;
    try {
      const res = await apiRequest<{ items: WeaverFieldMappingProfile[] }>(
        `/connectors/weaver-oa/field-mappings/${encodeURIComponent(workflowId)}`,
        { method: 'DELETE' }
      );
      setFieldMappings(res.items || []);
      await refreshKit();
      await handleRunDiagnosticsSilently();
    } catch (err) {
      onError?.(err);
    }
  };

  const handleRunSandboxPreview = async (scenarioOverride?: 'payment_missing_invoice' | 'payment_pass' | 'expense_over_standard') => {
    const scenario = scenarioOverride || sandboxScenario;
    setSandboxScenario(scenario);
    setBusyKey('sandbox');
    try {
      const res = await apiRequest<SamplePreviewResponse>('/connectors/weaver-oa/sample-preview', {
        method: 'POST',
        body: { scenario },
      });
      setSandboxResult(res);
    } catch (err) {
      onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleQueryWorkflow = async (e: FormEvent) => {
    e.preventDefault();
    setBusyKey('query');
    setQueryResult(null);
    try {
      const res = await apiRequest<WeaverWorkflowDetailResult>('/connectors/weaver-oa/workflow-request', {
        method: 'POST',
        body: { requestId: queryRequestId.trim(), userId: queryUserId.trim() || undefined },
      });
      setQueryResult(res);
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) {
        setQueryResult(err.payload as unknown as WeaverWorkflowDetailResult);
      } else onError?.(err);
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
      } else onError?.(err);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header + One-Click Diagnostics Strip */}
      <Card className="p-4 space-y-4 text-[13px]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <h3 className="text-base font-semibold text-[#0D306F] flex items-center gap-2">
              <Building2 className="w-4 h-4 text-[#21569E] shrink-0" aria-hidden="true" />
              泛微 E9 接入向导
            </h3>
            <p className="text-[#465B78] leading-relaxed">
              分工清晰：<strong className="text-[#0F2544]">客户 IT 先一次性完成第 0 步放行</strong>（DB 登记 AppID、鉴权白名单与重启服务），随后由实施顾问按第 1–4 步完成配置化对接。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button type="button" onClick={() => void handleRunDiagnostics()} disabled={busyKey !== null} className={btnSecondary}>
              <RefreshCw className={`w-3.5 h-3.5 ${busyKey === 'diag' ? 'animate-spin' : ''}`} />
              一键体检
            </button>
            <button
              type="button"
              onClick={() => {
                setStep(4);
                void handleRunSandboxPreview('payment_missing_invoice');
              }}
              className={btnSecondary}
            >
              <FlaskConical className="w-3.5 h-3.5 text-[#21569E]" />
              离线示例试跑
            </button>
            {onNavigateActionTemplates && (
              <button type="button" onClick={onNavigateActionTemplates} className={btnSecondary}>
                动作模板
              </button>
            )}
          </div>
        </div>

        {/* Green-light Diagnostics Board */}
        {diagnostics && (
          <div className="space-y-2 pt-2 border-t border-[#DCE5F2]">
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-semibold text-[#0F2544]">
                当前就绪度：<span className="tabular-nums text-[#0D306F]">{diagnostics.readyCount} / {diagnostics.totalCount}</span> 项已亮绿灯
              </span>
              <span
                className={
                  diagnostics.overallStatus === 'pass'
                    ? 'text-[#0D9478] font-medium'
                    : diagnostics.overallStatus === 'fail'
                      ? 'text-rose-700 font-medium'
                      : 'text-amber-700 font-medium'
                }
              >
                {diagnostics.overallStatus === 'pass'
                  ? '全部关键项已通过'
                  : diagnostics.overallStatus === 'fail'
                    ? '有必改项待处理'
                    : '基础可用，建议完善提醒项'}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {diagnostics.checks.map((chk) => {
                const isPass = chk.status === 'pass';
                const isFail = chk.status === 'fail';
                const tone = isPass
                  ? 'bg-[#ECFDF5]/80 border-[#A7F3D0] text-[#065F46]'
                  : isFail
                    ? 'bg-[#FFF1F2]/80 border-[#FECDD3] text-[#9F1239]'
                    : 'bg-[#FFFBEB]/80 border-[#FDE68A] text-[#92400E]';
                const Icon = isPass ? CheckCircle2 : isFail ? AlertCircle : AlertTriangle;
                return (
                  <div key={chk.id} className={`rounded-lg border p-2.5 space-y-1 text-[12px] ${tone}`}>
                    <div className="flex items-center gap-1.5 font-semibold">
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span>{chk.title}</span>
                    </div>
                    <div className="opacity-90 leading-snug">{chk.summary}</div>
                    {chk.fixHint && <div className="text-[11px] opacity-80">{chk.fixHint}</div>}
                    {chk.copyValue && (
                      <button
                        type="button"
                        onClick={() => void copyText(`diag-${chk.id}`, chk.copyValue!, chk.copyLabel || '配置值')}
                        className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/90 border border-current/25 text-[11px] font-medium hover:bg-white cursor-pointer"
                      >
                        {copiedKey === `diag-${chk.id}` ? <Check className="w-3 h-3" /> : <ClipboardCopy className="w-3 h-3" />}
                        {copiedKey === `diag-${chk.id}` ? '已复制' : (chk.copyLabel || '复制值')}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Step 0 + 4-Step Progress Bar */}
        <nav aria-label="泛微 E9 接入步骤" className="grid grid-cols-2 lg:grid-cols-5 gap-2 pt-2 border-t border-[#DCE5F2]">
          {STEP_META.map((s) => {
            const active = step === s.id;
            const done = stepDone[s.id];
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setStep(s.id)}
                className={`text-left rounded-lg border px-3 py-2.5 transition cursor-pointer ${
                  active
                    ? 'bg-[#0D306F] border-[#0D306F] text-white'
                    : done
                      ? 'bg-[#F0FDF9] border-[#A7F3D0] text-[#065F46] hover:bg-[#ECFDF5]'
                      : s.owner === 'it'
                        ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E] hover:bg-[#FEF3C7]/70'
                        : 'bg-[#F7FAFE] border-[#DCE5F2] text-[#0F2544] hover:bg-[#EEF4FB]'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5 text-[12px] font-semibold">
                  <span className="truncate">第 {s.id} 步 · {s.title}</span>
                  {done && <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-emerald-300' : 'text-[#0D9478]'}`} />}
                </div>
                <div className={`text-[11px] mt-0.5 flex items-center justify-between gap-1 ${active ? 'text-blue-100' : 'opacity-80'}`}>
                  <span className="truncate">{s.subtitle}</span>
                  <span className="shrink-0 font-medium">{s.owner === 'it' ? '客户IT' : '顾问'}</span>
                </div>
              </button>
            );
          })}
        </nav>

        {!requiredStep0Done && step !== 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E]">
            <div className="flex items-center gap-1.5 min-w-0">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>开始探测前，请先确认客户 IT 已完成「第 0 步」的 AppID 登记与鉴权白名单放行（修改后需重启 E9）。</span>
            </div>
            <button type="button" onClick={() => setStep(0)} className="font-semibold underline hover:text-[#78350F] cursor-pointer shrink-0">
              查看第 0 步清单 →
            </button>
          </div>
        )}
      </Card>

      {/* STEP 0: Customer IT Prerequisites Checklist */}
      {step === 0 && (
        <Card className="p-4 space-y-4 text-[13px]">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <h4 className="text-sm font-semibold text-[#0D306F] flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#21569E]" />
                第 0 步：客户 IT / DBA 一次性前提放行（实施开始前核对）
              </h4>
              <p className="text-[#465B78]">
                以下服务器与数据库放行无法在 HAFlow 向导内自动跳过，需客户 IT 完成一次后，实施顾问即可在后续 4 步内完成配置化接入。
              </p>
            </div>
            <span className="text-[11.5px] px-2 py-0.5 rounded bg-[#F4F7FB] border border-[#DCE5F2] text-[#465B78] shrink-0">
              勾选仅作现场自检记录，不替代真实连通性体检
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 space-y-2">
              <div className="text-[12px] font-semibold text-[#0F2544]">一、客户 IT / DBA 负责（必做项优先）</div>
              <div className="divide-y divide-[#DCE5F2] rounded-lg border border-[#DCE5F2] bg-white">
                {STEP0_ITEMS.map((item) => {
                  const checked = Boolean(step0Checks[item.id]);
                  return (
                    <label
                      key={item.id}
                      className={`flex items-start gap-2.5 px-3 py-2.5 cursor-pointer transition ${
                        checked ? 'bg-[#F0FDF9]/70' : 'hover:bg-[#F7FAFE]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleStep0Check(item.id)}
                        className="mt-0.5 h-4 w-4 accent-[#21569E] shrink-0"
                      />
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5 font-medium text-[#0F2544]">
                          <span>{item.title}</span>
                          <span
                            className={`text-[10.5px] font-semibold px-1.5 py-0.5 rounded border ${
                              item.required
                                ? 'bg-[#FFF1F2] text-[#9F1239] border-[#FECDD3]'
                                : 'bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]'
                            }`}
                          >
                            {item.required ? '必做' : '按需'}
                          </span>
                        </div>
                        <div className="text-[12px] text-[#465B78] leading-relaxed">{item.detail}</div>
                      </div>
                    </label>
                  );
                })}
              </div>
              {form.appId.trim() && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] px-3 py-2 text-[12px]">
                  <span className="text-[#465B78] truncate">
                    当前待登记 AppID：<code className="font-mono text-[#0D306F] font-semibold">{form.appId.trim()}</code>
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyText('step0-appid', form.appId.trim(), 'AppID')}
                    className={btnSecondary}
                  >
                    {copiedKey === 'step0-appid' ? <Check className="w-3.5 h-3.5" /> : <ClipboardCopy className="w-3.5 h-3.5" />}
                    复制 AppID
                  </button>
                </div>
              )}
            </div>

            <div className="space-y-3">
              <div className="rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] p-3 space-y-2 text-[12px]">
                <div className="font-semibold text-[#0D306F]">二、实施顾问负责（第 1–4 步）</div>
                <ol className="list-decimal list-inside space-y-1 text-[#465B78] leading-relaxed">
                  <li>填写 OA 网址与 AppID，自动试配 RSA 编码并按补丁版切换 <code className="font-mono">form/json</code>。</li>
                  <li>尝试探测人员接口；无该接口时改用 CSV / Excel 批量导入映射。</li>
                  <li>读取或导入表单字段，下拉完成映射并支持克隆新版流程。</li>
                  <li>生成挂载脚本与灰度名单（由 E9 管理员粘贴到 <code className="font-mono">ecode</code> 挂载点）。</li>
                </ol>
              </div>

              <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] p-3 space-y-1.5 text-[12px] text-[#92400E] leading-relaxed">
                <div className="font-semibold">联调与回写边界声明</div>
                <p>1. <strong>实机口径</strong>：本向导基于泛微 E9 公开 Open API 规范实现，自动化测试运行于本地模拟网关；接入具体客户前需用真实 E9 测试机校准一次。</p>
                <p>2. <strong>回写范围</strong>：当前 <code className="font-mono">submitRequest / rejectRequest</code> 仅传基础 <code className="font-mono">requestId</code> 与 <code className="font-mono">remark</code>，遇到节点必填字段、分支或指定节点退回（<code className="font-mono">otherParams</code>）需按流程定制。</p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#DCE5F2]">
            <button
              type="button"
              onClick={() => void copyText('it-handoff-step0', setupKit?.itHandoffText || '', '给 IT 的放行说明')}
              disabled={!setupKit}
              className={btnPrimary}
            >
              {copiedKey === 'it-handoff-step0' ? <Check className="w-4 h-4" /> : <ClipboardCopy className="w-4 h-4" />}
              一键复制给 IT 的放行清单
            </button>
            <button type="button" onClick={() => setStep(1)} className={btnSecondary}>
              已核对前提，进入第 1 步 →
            </button>
          </div>
        </Card>
      )}

      {/* STEP 1: Connect */}
      {step === 1 && (
        <Card className="p-4 space-y-4 text-[13px]">
          <div className="space-y-1">
            <h4 className="text-sm font-semibold text-[#0D306F] flex items-center gap-1.5">
              <Link2 className="w-4 h-4 text-[#21569E]" />
              第 1 步：填写两项信息，系统自动适配泛微版本
            </h4>
            <p className="text-[#465B78]">
              只需要贵司的泛微 OA 网址和管理员分配的授权码。点击「一键自动测通」后，系统会自动试配加密方式与兼容参数，不用自己猜。
            </p>
          </div>

          <form onSubmit={handleSmartConnect} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Field label="泛微 OA 网址" hint="平时员工打开泛微的地址，例如 https://oa.company.com">
                <input
                  value={form.apiBaseUrl}
                  onChange={(e) => setForm({ ...form, apiBaseUrl: e.target.value })}
                  placeholder="https://oa.company.com"
                  className={inputCls}
                  required
                />
              </Field>
              <Field label="泛微授权码（AppID）" hint="向贵司泛微 IT 管理员获取的一串许可证编号">
                <input
                  value={form.appId}
                  onChange={(e) => setForm({ ...form, appId: e.target.value })}
                  placeholder="例如 EEAA5436-7577-4BE0-8C6C-89E9D88805EA"
                  className={inputCls}
                  required
                />
              </Field>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canManage && (
                <button type="submit" disabled={busyKey !== null} className={btnPrimary}>
                  <Sparkles className="w-4 h-4" />
                  {busyKey === 'smart' ? '正在自动适配并测通...' : '保存并一键自动测通'}
                </button>
              )}
              <button
                type="button"
                onClick={() => void copyText('it-handoff-top', setupKit?.itHandoffText || '', '给 IT 的放行说明')}
                disabled={!setupKit}
                className={btnSecondary}
              >
                {copiedKey === 'it-handoff-top' ? <Check className="w-3.5 h-3.5" /> : <ClipboardCopy className="w-3.5 h-3.5" />}
                复制给 IT 的放行说明
              </button>
              <button type="button" onClick={() => setStep(2)} className={btnSecondary}>
                下一步：同步人员 →
              </button>
            </div>
          </form>

          {smartResult && (
            <div
              role="status"
              className={`p-3 rounded-lg border space-y-1.5 ${
                smartResult.ok ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]' : 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
              }`}
            >
              <div className="font-semibold">
                {smartResult.ok ? '连接成功！' : '暂时还未连上泛微'}
                <span className="font-normal ml-2 text-[12px] opacity-80 tabular-nums">耗时 {smartResult.latencyMs}ms</span>
              </div>
              <div>{smartResult.message}</div>
              {smartResult.attempts.length > 1 && (
                <div className="text-[11.5px] opacity-80">
                  已自动尝试：{smartResult.attempts.map((a) => `${a.rsaEncoding}${a.sendSpkHeader ? '+公钥头' : ''}(${a.ok ? '通' : '未通'})`).join(' → ')}
                </div>
              )}
            </div>
          )}

          {testResult && (
            <div
              role="status"
              className={`p-3 rounded-lg border ${
                testResult.ok ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]' : 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
              }`}
            >
              {testResult.message}
            </div>
          )}

          <details className="pt-2 border-t border-[#DCE5F2]">
            <summary className="cursor-pointer text-[12.5px] font-medium text-[#21569E] select-none">
              高级连接参数（通常不用改，留给 IT 排查用）
            </summary>
            <div className="mt-3 space-y-3 p-3 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2]">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                <Field label="默认 OA 操作人编号">
                  <input
                    value={form.defaultUserId}
                    onChange={(e) => setForm({ ...form, defaultUserId: e.target.value })}
                    className={inputCls}
                  />
                </Field>
                <Field label="加密编码方式">
                  <select
                    value={form.rsaEncoding}
                    onChange={(e) => setForm({ ...form, rsaEncoding: e.target.value as WeaverRsaEncoding })}
                    className={`${selectCls} w-full`}
                  >
                    <option value="hex">Hex（官方默认）</option>
                    <option value="base64">Base64（部分定制补丁）</option>
                  </select>
                </Field>
                <Field label="paService 请求体格式" hint="仅作用于 /api/workflow/paService/* POST 接口">
                  <select
                    value={form.paServiceBodyFormat || 'form'}
                    onChange={(e) => setForm({ ...form, paServiceBodyFormat: e.target.value as WeaverBodyFormat })}
                    className={`${selectCls} w-full`}
                  >
                    <option value="form">form-urlencoded（默认兼容）</option>
                    <option value="json">application/json（部分补丁版）</option>
                  </select>
                </Field>
                <Field label="令牌缓存时长（秒）">
                  <input
                    type="number"
                    min={300}
                    max={86400}
                    value={form.tokenTtlSeconds}
                    onChange={(e) => setForm({ ...form, tokenTtlSeconds: Number(e.target.value) || 1800 })}
                    className={inputCls}
                  />
                </Field>
              </div>
              <div className="rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] leading-relaxed">
                流程回写边界说明：当前 <code className="font-mono">submitRequest / rejectRequest</code> 支持<strong>基础同意 / 标准退回</strong>（仅传 <code className="font-mono">requestId</code> 与 <code className="font-mono">remark</code>）；若目标流程存在当前节点必填字段、条件分支或需指定退回节点（<code className="font-mono">otherParams</code>），需按流程定制参数并在实机校准。
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[#0F2544]">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} className="h-4 w-4 accent-[#21569E]" />
                  启用泛微 E9 对接
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={form.skipSession} onChange={(e) => setForm({ ...form, skipSession: e.target.checked })} className="h-4 w-4 accent-[#21569E]" />
                  自动绕过泛微网页登录拦截（skipsession=1）
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={Boolean(form.sendSpkHeader)} onChange={(e) => setForm({ ...form, sendSpkHeader: e.target.checked })} className="h-4 w-4 accent-[#21569E]" />
                  兼容老补丁（请求头附带公钥）
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={Boolean(form.strictUserMapping)} onChange={(e) => setForm({ ...form, strictUserMapping: e.target.checked })} className="h-4 w-4 accent-[#21569E]" />
                  严格人员配对（未配对账号不允许借用默认管理员）
                </label>
              </div>
              {canManage && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => void handleSaveAdvanced()} disabled={busyKey !== null} className={btnSecondary}>
                    <Save className="w-3.5 h-3.5" />
                    保存高级参数
                  </button>
                  <button type="button" onClick={() => void handleForceReRegister()} disabled={busyKey !== null} className={btnSecondary}>
                    <RefreshCw className="w-3.5 h-3.5" />
                    重新向泛微注册密钥
                  </button>
                </div>
              )}
            </div>
          </details>
        </Card>
      )}

      {/* STEP 2: Auto-match Users */}
      {step === 2 && (
        <Card className="p-4 space-y-4 text-[13px]">
          <div className="space-y-1">
            <h4 className="text-sm font-semibold text-[#0D306F] flex items-center gap-1.5">
              <Users className="w-4 h-4 text-[#21569E]" />
              第 2 步：把泛微人员与本系统账号对应起来
            </h4>
            <p className="text-[#465B78]">
              配对后，审批人看到的附件权限和单据信息都会按本人身份查询，不会串号。点一下自动拉取，系统会按工号、账号、邮箱和唯一姓名自动配对。
            </p>
          </div>

          <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2.5 text-[12px] text-[#92400E] leading-relaxed">
            <strong>接口可用性说明（可选探测）</strong>：上方自动拉取调用的 <code className="font-mono">/api/hrm/resful/getHrmResource</code> <strong>并非所有泛微 E9 补丁版自带或默认开放</strong>。若返回 404 / 401，可直接使用下方「<strong>CSV / Excel 批量导入</strong>」兜底；后续可按客户现场需要对接泛微标准 <code className="font-mono">HrmService</code> WebService 或 ESB 接口。
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canManage && (
              <>
                <button type="button" onClick={() => void handleAutoMatchUsers(true)} disabled={busyKey !== null} className={btnPrimary}>
                  <Wand2 className="w-4 h-4" />
                  {busyKey === 'matchApply' ? '正在拉取并配对...' : '尝试探测接口并自动绑定'}
                </button>
                <button type="button" onClick={() => void handleAutoMatchUsers(false)} disabled={busyKey !== null} className={btnSecondary}>
                  仅探测预览
                </button>
              </>
            )}
            <button type="button" onClick={() => setStep(3)} className={btnSecondary}>
              下一步：选流程与字段 →
            </button>
          </div>

          {/* Bulk CSV / Excel TSV / JSON User Mapping Import Fallback */}
          {canManage && (
            <div className="rounded-lg border border-[#C7D9F1] bg-[#F7FAFE] p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-[#0D306F]">
                  <FileSpreadsheet className="w-4 h-4 text-[#21569E]" />
                  <span>兜底方式：CSV / Excel 批量导入人员映射（推荐无 HRM REST 接口时使用）</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={handleDownloadUserTemplate} className={btnSecondary}>
                    <Download className="w-3.5 h-3.5" />
                    下载 CSV 模板
                  </button>
                  <label className={`${btnSecondary} cursor-pointer`}>
                    <Upload className="w-3.5 h-3.5" />
                    上传 CSV / TXT / JSON
                    <input
                      type="file"
                      accept=".csv,.tsv,.txt,.json"
                      onChange={(e) => void handleUserImportFile(e)}
                      className="sr-only"
                    />
                  </label>
                </div>
              </div>
              <textarea
                rows={4}
                value={userImportText}
                onChange={(e) => setUserImportText(e.target.value)}
                placeholder={'直接从 Excel 复制粘贴（制表符分隔）、粘贴 CSV 或 JSON：\ne9UserId,name,workcode,loginId,email,departmentName,haflowEmail\n101,张三,EMP001,zhangsan,zhangsan@company.com,财务部,zhangsan@company.com'}
                className={`${inputCls} font-mono text-[11.5px] bg-white`}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11.5px] text-[#697D9B]">
                  重名人员不会自动猜测，会归入下方人工确认区；如填写 haflowEmail / haflowUserId 可精准直绑。
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleImportOrgUsers(false)}
                    disabled={busyKey !== null || !userImportText.trim()}
                    className={btnSecondary}
                  >
                    {busyKey === 'userImportPreview' ? '解析中...' : '预览匹配结果'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleImportOrgUsers(true)}
                    disabled={busyKey !== null || !userImportText.trim()}
                    className={btnPrimary}
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    {busyKey === 'userImportApply' ? '导入中...' : '导入并绑定唯一匹配'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {autoMatchReport && (
            <div className={`p-3 rounded-lg border space-y-2 ${autoMatchReport.ok ? 'bg-[#F7FAFE] border-[#C7D9F1]' : 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'}`}>
              <div className="font-semibold">{autoMatchReport.message}</div>
              {autoMatchReport.ambiguous.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-[#DCE5F2]">
                  <div className="text-[12px] font-medium text-amber-800">以下人员在泛微中出现重名，请人工确认一次：</div>
                  {autoMatchReport.ambiguous.map((amb) => (
                    <div key={amb.haflowUserId} className="flex flex-wrap items-center justify-between gap-2 bg-white rounded border border-[#DCE5F2] px-3 py-2">
                      <div>
                        <span className="font-medium text-[#0F2544]">{amb.haflowUserName}</span>
                        <span className="text-[#697D9B] ml-2 text-[12px]">{amb.haflowEmail}</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {amb.candidates.map((cand) => (
                          <button
                            key={cand.e9UserId}
                            type="button"
                            onClick={() =>
                              void handleBindSingleUser({
                                haflowUserId: amb.haflowUserId,
                                e9UserId: cand.e9UserId,
                                e9Workcode: cand.workcode,
                                e9UserName: cand.name,
                              })
                            }
                            className={btnSecondary}
                          >
                            选 {cand.name}（{cand.departmentName || cand.workcode || `#${cand.e9UserId}`}）
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Friendly Manual Add using real HAFlow user dropdown */}
          {canManage && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!manualMap.haflowUserId || !manualMap.e9UserId.trim()) return;
                void handleBindSingleUser({
                  haflowUserId: manualMap.haflowUserId,
                  e9UserId: manualMap.e9UserId.trim(),
                  e9Workcode: manualMap.e9Workcode.trim(),
                  e9UserName: manualMap.e9UserName.trim(),
                });
              }}
              className="grid grid-cols-1 md:grid-cols-4 gap-2 p-3 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2]"
            >
              <select
                value={manualMap.haflowUserId}
                onChange={(e) => setManualMap({ ...manualMap, haflowUserId: e.target.value })}
                className={selectCls}
                required
              >
                <option value="">选择本系统人员…</option>
                {haflowUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}（{u.email}）
                  </option>
                ))}
              </select>
              <input
                value={manualMap.e9UserId}
                onChange={(e) => setManualMap({ ...manualMap, e9UserId: e.target.value })}
                placeholder="泛微人员编号 *"
                className={inputCls}
                required
              />
              <input
                value={manualMap.e9Workcode}
                onChange={(e) => setManualMap({ ...manualMap, e9Workcode: e.target.value })}
                placeholder="工号（可选）"
                className={inputCls}
              />
              <button type="submit" disabled={busyKey !== null} className={btnPrimary}>
                手动添加绑定
              </button>
            </form>
          )}

          <div className="space-y-1.5">
            <div className="text-[12px] font-semibold text-[#465B78]">已绑定的账号（{userMappings.length}）</div>
            <div className="divide-y divide-[#DCE5F2] rounded-lg border border-[#DCE5F2] max-h-56 overflow-y-auto">
              {userMappings.length === 0 ? (
                <div className="text-[#697D9B] p-3 text-center">暂无绑定记录，可先点击上方「一键拉取」或手动添加</div>
              ) : (
                userMappings.map((m) => {
                  const hu = haflowUsers.find((u) => u.id === m.haflowUserId);
                  return (
                    <div key={m.haflowUserId} className="px-3 py-2 flex items-center justify-between gap-2">
                      <span className="text-[#0F2544] truncate">
                        {hu ? hu.name : m.haflowUserId} ↔ 泛微 {m.e9UserName || `#${m.e9UserId}`}
                        {m.e9Workcode ? `（工号 ${m.e9Workcode}）` : ''}
                      </span>
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteUserMapping(m.haflowUserId)}
                          className="text-[#697D9B] hover:text-rose-600 cursor-pointer"
                          aria-label="删除绑定"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </Card>
      )}

      {/* STEP 3: Zero-JSON Visual Field Mapping */}
      {step === 3 && (
        <Card className="p-4 space-y-4 text-[13px]">
          <div className="space-y-1">
            <h4 className="text-sm font-semibold text-[#0D306F]">
              第 3 步：告诉系统表单里哪一格是金额、附件和备注
            </h4>
            <p className="text-[#465B78]">
              不需要手写 JSON。你可以从待办里挑一张真实单据自动读出全部字段，然后直接下拉选择；也可以在第 4 步开启「页面点选识别」，在泛微里点一下输入框就自动复制编号。
            </p>
          </div>

          {/* Optional Auto-Discover from real todo / request */}
          <div className="p-3 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] space-y-2.5">
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex-1 min-w-[200px]">
                <Field label="从一张真实泛微单据自动读取字段（可选）">
                  <input
                    value={sampleRequestIdForFields}
                    onChange={(e) => setSampleRequestIdForFields(e.target.value)}
                    placeholder="输入流程单号，例如 289303"
                    className={inputCls}
                  />
                </Field>
              </div>
              <button
                type="button"
                onClick={() => void handleDiscoverFieldsFromSample()}
                disabled={busyKey !== null || !sampleRequestIdForFields.trim()}
                className={btnPrimary}
              >
                <Sparkles className="w-4 h-4" />
                {busyKey === 'discoverFields' ? '读取中...' : '读取字段并智能推荐'}
              </button>
              <button type="button" onClick={() => void handleLoadTodosForPicker()} disabled={busyKey !== null} className={btnSecondary}>
                从待办中挑一张
              </button>
            </div>
            {discoveredTodos.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {discoveredTodos.slice(0, 6).map((t) => (
                  <button
                    key={t.requestId}
                    type="button"
                    onClick={() => {
                      setSampleRequestIdForFields(t.requestId);
                      if (t.workflowId) setFieldWorkflowId(t.workflowId);
                      if (t.workflowName) setFieldWorkflowName(t.workflowName);
                    }}
                    className="px-2 py-1 rounded bg-white border border-[#C7D9F1] text-[11.5px] text-[#0D306F] hover:bg-[#EEF4FB] cursor-pointer"
                  >
                    #{t.requestId} {t.workflowName || t.requestName}
                  </button>
                ))}
              </div>
            )}
            <details className="pt-2 border-t border-[#DCE5F2]">
              <summary className="cursor-pointer text-[12px] font-medium text-[#21569E] select-none">
                批量导入扫描 JSON / CSV 字段清单（可配合第 4 步「扫描全表字段」按钮使用）
              </summary>
              <div className="mt-2 space-y-2">
                <textarea
                  rows={4}
                  value={importScanText}
                  onChange={(e) => setImportScanText(e.target.value)}
                  placeholder={'粘贴 JSON 数组（如 [{"fieldName":"field10004","fieldLabel":"本次付款金额"}]）或 CSV（fieldName,fieldLabel），系统自动跳过密码/密钥字段'}
                  className={`${inputCls} font-mono text-[11px]`}
                />
                {canManage && (
                  <button
                    type="button"
                    onClick={() => void handleImportFieldScan()}
                    disabled={busyKey !== null || !importScanText.trim()}
                    className={btnSecondary}
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    {busyKey === 'importScan' ? '解析中...' : '导入字段并智能推荐'}
                  </button>
                )}
              </div>
            </details>
          </div>

          <form onSubmit={handleSaveFieldMapping} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
              <Field label="泛微流程编号 *">
                <input
                  value={fieldWorkflowId}
                  onChange={(e) => setFieldWorkflowId(e.target.value)}
                  placeholder="例如 105"
                  className={inputCls}
                  required
                />
              </Field>
              <Field label="流程中文名称">
                <input
                  value={fieldWorkflowName}
                  onChange={(e) => setFieldWorkflowName(e.target.value)}
                  placeholder="例如 费用款项支付"
                  className={inputCls}
                />
              </Field>
              <Field label="套用审核模板">
                <select
                  value={fieldFormKind}
                  onChange={(e) => setFieldFormKind(e.target.value as 'expense_payment' | 'employee_expense' | 'generic')}
                  className={`${selectCls} w-full`}
                >
                  <option value="expense_payment">费用款项支付（合同/发票/账号规则）</option>
                  <option value="employee_expense">员工通用费用报销（超标/备用金/去重）</option>
                  <option value="generic">通用审批流程</option>
                </select>
              </Field>
              <Field label="签批意见栏编号">
                <input
                  value={fieldRemarkId}
                  onChange={(e) => setFieldRemarkId(e.target.value)}
                  placeholder="默认 remark"
                  className={inputCls}
                />
              </Field>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <Field label="表单编号 formId（推荐填写）" hint="泛微流程「另存为新版本」后 workflowId 会变，但 formId 不变，可自动回退匹配">
                <input
                  value={fieldFormId}
                  onChange={(e) => setFieldFormId(e.target.value)}
                  placeholder="例如 -42"
                  className={inputCls}
                />
              </Field>
              <Field label="表单类型 isBill（可选）" hint="泛微常用 0=老表单，1=新建模表单">
                <input
                  value={fieldIsBill}
                  onChange={(e) => setFieldIsBill(e.target.value)}
                  placeholder="例如 1"
                  className={inputCls}
                />
              </Field>
            </div>

            <div className="rounded-lg border border-[#DCE5F2] overflow-hidden">
              <div className="grid grid-cols-12 bg-[#F4F7FB] px-3 py-2 text-[12px] font-semibold text-[#465B78] border-b border-[#DCE5F2]">
                <div className="col-span-5">业务含义（中文）</div>
                <div className="col-span-7">对应的泛微表单字段（{discoveredFields.length > 0 ? '已自动读取，可直接下拉选' : '填入或粘贴点选复制的编号'}）</div>
              </div>
              <div className="divide-y divide-[#E6EDF7]">
                {visiblePresets.map((preset) => {
                  const currentVal = fieldMapDraft[preset.key] || '';
                  return (
                    <div key={preset.key} className="grid grid-cols-12 gap-2 items-center px-3 py-2">
                      <div className="col-span-5 min-w-0">
                        <div className="font-medium text-[#0F2544]">
                          {preset.label}
                          {preset.required && <span className="text-rose-600 ml-0.5">*</span>}
                        </div>
                        <div className="text-[11px] text-[#697D9B] truncate">{preset.hint}</div>
                      </div>
                      <div className="col-span-7">
                        {discoveredFields.length > 0 ? (
                          <select
                            value={currentVal}
                            onChange={(e) => setFieldMapDraft({ ...fieldMapDraft, [preset.key]: e.target.value })}
                            className={`${selectCls} w-full`}
                          >
                            <option value="">（暂不绑定）</option>
                            {discoveredFields.map((df) => (
                              <option key={df.fieldName} value={df.fieldName}>
                                {df.fieldLabel || df.fieldName}（{df.fieldName}）
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            value={currentVal}
                            onChange={(e) => setFieldMapDraft({ ...fieldMapDraft, [preset.key]: e.target.value })}
                            placeholder="留空则暂不绑定"
                            className={inputCls}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
                <div className="grid grid-cols-12 gap-2 items-center px-3 py-2 bg-[#FAFCFF]">
                  <div className="col-span-5">
                    <div className="font-medium text-[#0F2544]">附件上传字段</div>
                    <div className="text-[11px] text-[#697D9B]">多个字段用逗号隔开</div>
                  </div>
                  <div className="col-span-7">
                    <input
                      value={fieldAttachIds}
                      onChange={(e) => setFieldAttachIds(e.target.value)}
                      placeholder="例如 field10020, field10021"
                      className={inputCls}
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canManage && (
                <button type="submit" disabled={busyKey !== null} className={btnPrimary}>
                  <Save className="w-4 h-4" />
                  {busyKey === 'fieldmap' ? '保存中...' : '保存字段映射'}
                </button>
              )}
              <button type="button" onClick={() => setStep(4)} className={btnSecondary}>
                下一步：装进泛微与试跑 →
              </button>
            </div>
          </form>

          <div className="space-y-1.5 pt-2 border-t border-[#DCE5F2]">
            <div className="text-[12px] font-semibold text-[#465B78]">已保存的流程（{fieldMappings.length}）</div>
            {fieldMappings.length === 0 ? (
              <div className="text-[#697D9B] py-1">暂未保存流程字段映射</div>
            ) : (
              <div className="divide-y divide-[#DCE5F2] rounded-lg border border-[#DCE5F2]">
                {fieldMappings.map((fm) => (
                  <div key={fm.workflowId} className="px-3 py-2 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 truncate text-[#0F2544]">
                        <span className="font-medium">{fm.workflowName || `流程 #${fm.workflowId}`}</span>
                        <span className="text-[#697D9B] ml-2 text-[12px]">
                          #{fm.workflowId}
                          {fm.formId ? ` · formId ${fm.formId}` : ''}
                          {fm.clonedFromWorkflowId ? ` · 克隆自 #${fm.clonedFromWorkflowId}` : ''}
                          {' · '}
                          {fm.formKind === 'expense_payment' ? '费用款项支付' : fm.formKind === 'employee_expense' ? '员工通用费用报销' : '通用流程'}
                          {' · '}已配 {Object.keys(fm.fieldMap).length} 个字段
                        </span>
                      </div>
                      {canManage && (
                        <div className="flex items-center gap-2.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setCloneSourceId(cloneSourceId === fm.workflowId ? null : fm.workflowId);
                              setCloneTargetId('');
                              setCloneTargetName(`${fm.workflowName || `流程 #${fm.workflowId}`}（新版）`);
                            }}
                            className="text-[12px] text-[#0D306F] hover:underline cursor-pointer"
                          >
                            克隆到新版本
                          </button>
                          <button type="button" onClick={() => handleLoadMappingIntoEditor(fm)} className="text-[12px] text-[#21569E] hover:underline cursor-pointer">
                            编辑
                          </button>
                          <button type="button" onClick={() => void handleDeleteFieldMapping(fm.workflowId)} className="text-[#697D9B] hover:text-rose-600 cursor-pointer" aria-label="删除流程映射">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                    {cloneSourceId === fm.workflowId && (
                      <div className="flex flex-wrap items-center gap-2 p-2 rounded bg-[#F7FAFE] border border-[#DCE5F2]">
                        <input
                          value={cloneTargetId}
                          onChange={(e) => setCloneTargetId(e.target.value)}
                          placeholder="新版本 workflowId *"
                          className={`${inputCls} w-44`}
                        />
                        <input
                          value={cloneTargetName}
                          onChange={(e) => setCloneTargetName(e.target.value)}
                          placeholder="新版本名称（可选）"
                          className={`${inputCls} flex-1 min-w-[160px]`}
                        />
                        <button
                          type="button"
                          onClick={() => void handleCloneFieldMapping(fm.workflowId)}
                          disabled={busyKey !== null || !cloneTargetId.trim()}
                          className={btnPrimary}
                        >
                          {busyKey === 'cloneMap' ? '克隆中...' : '确认克隆'}
                        </button>
                        <button type="button" onClick={() => setCloneSourceId(null)} className={btnSecondary}>
                          取消
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      )}

      {/* STEP 4: Ready-to-paste Ecode Snippet + IT Handoff + Offline Sandbox */}
      {step === 4 && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="p-4 space-y-3 text-[13px]">
              <div className="space-y-1">
                <h4 className="text-sm font-semibold text-[#0D306F]">1. 专属挂载脚本（整段复制即用）</h4>
                <p className="text-[#465B78]">
                  已自动填入当前服务地址和第 3 步保存的全部流程字段映射，直接贴进泛微 E9 的「Ecode 开发平台 / 自定义代码块」即可。
                </p>
              </div>
              <div className="space-y-2 text-[12.5px]">
                <label className="flex items-center gap-2 text-[#0F2544] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={visualPickerEnabled}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setVisualPickerEnabled(next);
                      void refreshKit({ visualPicker: next });
                    }}
                    className="h-4 w-4 accent-[#21569E]"
                  />
                  附带「点选识别」与「扫描全表字段」调试按钮（调试完可关掉）
                </label>
                <label className="flex items-center gap-2 text-[#0F2544] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mobileAdaptive}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setMobileAdaptive(next);
                      void refreshKit({ mobileAdaptive: next });
                    }}
                    className="h-4 w-4 accent-[#21569E]"
                  />
                  开启移动端（EM7 / 窄屏 ≤ 640px）底部抽屉自适应
                </label>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
                  <Field label="仅对指定流程编号显示（灰度，留空=全量）">
                    <input
                      value={grayWorkflowIds}
                      onChange={(e) => setGrayWorkflowIds(e.target.value)}
                      placeholder="例如 105, 108"
                      className={inputCls}
                    />
                  </Field>
                  <Field label="仅对指定人员编号显示（灰度，留空=全量）">
                    <input
                      value={grayUserIds}
                      onChange={(e) => setGrayUserIds(e.target.value)}
                      placeholder="例如 1, 128"
                      className={inputCls}
                    />
                  </Field>
                </div>
                <Field label="可选：免登换票接口地址（SSO 桥接）" hint="详见 deploy/e9-lite/e9-sso-ticket-bridge.jsp.example">
                  <div className="flex gap-2">
                    <input
                      value={ssoProviderUrl}
                      onChange={(e) => setSsoProviderUrl(e.target.value)}
                      placeholder="/custom/haflow/embed-ticket-bridge.jsp"
                      className={`${inputCls} flex-1`}
                    />
                    <button type="button" onClick={() => void refreshKit()} className={btnSecondary}>
                      应用并重生成
                    </button>
                  </div>
                </Field>
                <div className="rounded-md bg-[#F7FAFE] border border-[#DCE5F2] px-2.5 py-1.5 text-[11.5px] text-[#465B78]">
                  10 秒应急回滚：把脚本顶部 <code className="font-mono text-[#0D306F]">CONFIG.ENABLED</code> 改为 <code className="font-mono text-[#0D306F]">false</code> 保存即可全站立即隐藏。更多 EM7 与 Nginx 说明见 <code className="font-mono text-[#0D306F]">deploy/e9-lite/E9_EM7_AND_NGINX_GUIDE.md</code>。
                </div>
              </div>
              <textarea
                readOnly
                rows={9}
                value={setupKit?.prefilledSnippet || '正在生成专属脚本...'}
                className={`${inputCls} font-mono text-[11px] bg-[#F4F7FB]`}
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!setupKit}
                  onClick={() => void copyText('snippet', setupKit?.prefilledSnippet || '', '专属挂载脚本')}
                  className={btnPrimary}
                >
                  {copiedKey === 'snippet' ? <Check className="w-4 h-4" /> : <ClipboardCopy className="w-4 h-4" />}
                  {copiedKey === 'snippet' ? '已复制脚本' : '一键复制专属脚本'}
                </button>
              </div>
            </Card>

            <Card className="p-4 space-y-3 text-[13px]">
              <div className="space-y-1">
                <h4 className="text-sm font-semibold text-[#0D306F]">2. 给泛微 IT 的放行说明（一键转发）</h4>
                <p className="text-[#465B78]">
                  如果你没有泛微后台权限，直接复制这段发给贵司 IT 同事，里面已经帮你把网址和授权码都填好了。
                </p>
              </div>
              <textarea
                readOnly
                rows={10}
                value={setupKit?.itHandoffText || '正在生成 IT 放行说明...'}
                className={`${inputCls} text-[12px] leading-relaxed bg-[#F4F7FB]`}
              />
              <button
                type="button"
                disabled={!setupKit}
                onClick={() => void copyText('handoff', setupKit?.itHandoffText || '', 'IT 放行说明')}
                className={btnPrimary}
              >
                {copiedKey === 'handoff' ? <Check className="w-4 h-4" /> : <ClipboardCopy className="w-4 h-4" />}
                {copiedKey === 'handoff' ? '已复制说明' : '一键复制发给 IT'}
              </button>
            </Card>
          </div>

          {/* Offline Sandbox Preview */}
          <Card className="p-4 space-y-3 text-[13px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-semibold text-[#0D306F] flex items-center gap-1.5">
                  <FlaskConical className="w-4 h-4 text-[#21569E]" />
                  3. 离线示例试跑（无需真实泛微权限也能提前看效果）
                </h4>
                <p className="text-[#465B78] mt-0.5">调用真实的报销与付款校验规则引擎，直观预览审批人将会看到的核验清单。</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void handleRunSandboxPreview('payment_missing_invoice')} className={btnSecondary}>
                  缺发票付款单
                </button>
                <button type="button" onClick={() => void handleRunSandboxPreview('payment_pass')} className={btnSecondary}>
                  齐全付款单
                </button>
                <button type="button" onClick={() => void handleRunSandboxPreview('expense_over_standard')} className={btnSecondary}>
                  超标报销单
                </button>
              </div>
            </div>

            {sandboxResult && (
              <div className="rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[#0F2544]">{sandboxResult.title}</span>
                  <span className="text-[11px] px-2 py-0.5 rounded bg-white border border-[#C7D9F1] text-[#174A8D]">
                    离线示例演示 · 非真实客户单据
                  </span>
                </div>
                <div className="text-[#465B78]">{sandboxResult.report.summary}</div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {sandboxResult.report.findings.map((f) => (
                    <div key={f.code} className="rounded-md bg-white border border-[#DCE5F2] p-2.5 space-y-0.5 text-[12px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#0F2544]">{f.label}</span>
                        <span
                          className={`text-[10.5px] font-semibold px-1.5 py-0.5 rounded border ${
                            f.status === 'pass'
                              ? 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]'
                              : f.status === 'missing'
                                ? 'bg-[#FFF1F2] text-[#9F1239] border-[#FECDD3]'
                                : f.status === 'warning'
                                  ? 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]'
                                  : 'bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]'
                          }`}
                        >
                          {f.status === 'pass' ? '通过' : f.status === 'missing' ? '待补项' : f.status === 'warning' ? '需核对' : '未核验'}
                        </span>
                      </div>
                      <div className="text-[#465B78]">{f.detail}</div>
                      {f.nextAction && <div className="text-[#92400E] text-[11px]">下一步：{f.nextAction}</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Collapsible Live Troubleshooting Tools (preserves all existing power-user actions cleanly) */}
      <details className="rounded-xl border border-[#DCE5F2] bg-white px-4 py-3 text-[13px]">
        <summary className="cursor-pointer font-semibold text-[#0D306F] select-none">
          实时单据联调与排查工具（查单据详情、拉待办、查审批意见、测附件权限）
        </summary>
        <div className="mt-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-3 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] p-3">
            <div className="font-semibold text-[#0D306F]">查询单据详情与历史意见</div>
            <form onSubmit={handleQueryWorkflow} className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <input value={queryRequestId} onChange={(e) => setQueryRequestId(e.target.value)} placeholder="流程单号 requestId*" className={inputCls} required />
                <input value={queryUserId} onChange={(e) => setQueryUserId(e.target.value)} placeholder="指定 OA 编号（可选）" className={inputCls} />
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="submit" disabled={busyKey !== null} className={btnPrimary}>
                  <Search className="w-3.5 h-3.5" />
                  查单据详情
                </button>
                <button type="button" disabled={busyKey !== null || !queryRequestId.trim()} onClick={() => void handleQueryLogs()} className={btnSecondary}>
                  查流转意见
                </button>
              </div>
            </form>
            {queryResult && <div className="text-[12px] text-[#465B78]">{queryResult.message}</div>}
            {logsResult && <div className="text-[12px] text-[#465B78]">{logsResult.message}</div>}
            <form onSubmit={handleProbeAttachments} className="flex flex-wrap gap-2 pt-2 border-t border-[#DCE5F2]">
              <input value={probeFileIds} onChange={(e) => setProbeFileIds(e.target.value)} placeholder="附件 fileId，逗号分隔" className={`${inputCls} flex-1 min-w-[160px]`} />
              <button type="submit" disabled={busyKey !== null} className={btnSecondary}>测附件权限</button>
            </form>
            {probeResult && (
              <div className="text-[12px] space-y-1 text-[#465B78]">
                <div className="font-medium text-[#0F2544]">{probeResult.message}</div>
                {probeResult.items.map((it) => (
                  <div key={it.fileId}>
                    #{it.fileId}：{it.status === 'accessible' ? '可读取' : it.status === 'missing' ? '确认缺失' : '未核验'}
                    {it.reason ? `（${it.reason}）` : ''}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] p-3">
            <div className="font-semibold text-[#0D306F]">拉取泛微待办流程</div>
            <form onSubmit={handlePullTodos} className="space-y-2">
              <div className="grid grid-cols-3 gap-2">
                <input value={todoUserId} onChange={(e) => setTodoUserId(e.target.value)} placeholder="OA 编号" className={inputCls} />
                <input value={todoWorkflowId} onChange={(e) => setTodoWorkflowId(e.target.value)} placeholder="流程编号" className={inputCls} />
                <input type="number" min={1} max={50} value={todoPageSize} onChange={(e) => setTodoPageSize(Number(e.target.value) || 10)} className={inputCls} />
              </div>
              <label className="flex items-center gap-2 text-[#0F2544] cursor-pointer text-[12px]">
                <input type="checkbox" checked={todoIngest} onChange={(e) => setTodoIngest(e.target.checked)} className="h-4 w-4 accent-[#21569E]" />
                同步写入统一收件箱（自动去重）
              </label>
              <button type="submit" disabled={busyKey !== null} className={btnPrimary}>
                <Download className="w-3.5 h-3.5" />
                拉取待办
              </button>
            </form>
            {todoResult && (
              <div className="text-[12px] text-[#465B78] space-y-1">
                <div className="font-medium text-[#0F2544]">{todoResult.message}</div>
                {todoResult.items.slice(0, 5).map((item) => (
                  <div key={item.requestId}>#{item.requestId} · {item.requestName}</div>
                ))}
              </div>
            )}
          </div>
        </div>
      </details>

      {/* Quick link back to live E9 form preview page */}
      <div className="flex items-center justify-end text-[12px] text-[#697D9B]">
        <a href="/e9-forms" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[#21569E] hover:underline">
          <Play className="w-3 h-3" />
          打开泛微 E9 真实表单体验页
        </a>
      </div>
    </div>
  );
}
