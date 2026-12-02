import {
  Activity,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  Eye,
  Lock,
  Play,
  Plus,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { FormEvent, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import {
  ConnectorActionAuthMode,
  ConnectorActionHttpMethod,
  ConnectorActionKind,
  ConnectorActionTemplate,
  ConnectorActionTestResult,
  CustomSkillInputField,
  Source,
} from '../../types/domain';
import { NativeDialog } from '../shared/NativeDialog';

interface ConnectorActionTemplatesPanelProps {
  canManage: boolean;
  sources: Source[];
  templates: ConnectorActionTemplate[];
  onRefresh: () => Promise<void>;
  onSuccess: (message: string) => void;
  onError: (err: unknown) => void;
  onNavigateChannels?: () => void;
  onNavigateSkills?: () => void;
}

interface ActionFormState {
  id: string | null;
  connectorId: string;
  slug: string;
  displayName: string;
  description: string;
  actionKind: ConnectorActionKind;
  httpMethod: ConnectorActionHttpMethod;
  pathTemplate: string;
  authMode: ConnectorActionAuthMode;
  authEnvVar: string;
  authHeaderName: string;
  queryParams: CustomSkillInputField[];
  bodyTemplate: string;
  responseExtractPathsText: string;
  timeoutMs: number;
  requiresHumanApproval: boolean;
  enabled: boolean;
}

type PresetKey = 'blank' | 'kingdee_ap' | 'weaver_contract' | 'erp_write';

const HTTP_METHODS: ConnectorActionHttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH'];

const AUTH_MODES: Array<{ value: ConnectorActionAuthMode; label: string; hint: string }> = [
  { value: 'bearer_env', label: 'Bearer 令牌（推荐）', hint: '自动附带 Authorization: Bearer 令牌头' },
  { value: 'api_key_header_env', label: '自定义请求头密钥', hint: '通过指定 Header（如 X-API-Key）传递密钥' },
  { value: 'basic_env', label: 'Basic 账号密码', hint: '环境变量按 用户名:密码 格式填写' },
  { value: 'none', label: '内网免鉴权', hint: '仅当内网网关无需认证时选用' },
];

const QUICK_SCENARIOS: Array<{
  key: PresetKey;
  title: string;
  systemTag: string;
  kindLabel: string;
  summary: string;
}> = [
  {
    key: 'kingdee_ap',
    title: '查供应商应付余额',
    systemTag: '金蝶 ERP',
    kindLabel: '只读查询',
    summary: '按供应商名称或编码实时查询应付账款与超期天数，供合同/付款复核调用。',
  },
  {
    key: 'weaver_contract',
    title: '查合同审批节点',
    systemTag: '泛微 OA',
    kindLabel: '只读查询',
    summary: '按合同编号查询当前审批节点、处理人与停留天数，快速定位跨系统卡单。',
  },
  {
    key: 'erp_write',
    title: '付款单风险冻结申请',
    systemTag: 'ERP 财务',
    kindLabel: '受控写入 · 强制审批',
    summary: '发现红线风险时向 ERP 提交付款冻结申请，强制经人工审批后才执行。',
  },
];

function makeEmptyForm(defaultConnectorId: string): ActionFormState {
  return {
    id: null,
    connectorId: defaultConnectorId,
    slug: '',
    displayName: '',
    description: '',
    actionKind: 'read_query',
    httpMethod: 'GET',
    pathTemplate: '/api/v1/records?keyword={{query}}',
    authMode: 'bearer_env',
    authEnvVar: '',
    authHeaderName: 'X-API-Key',
    queryParams: [
      { key: 'query', label: '查询关键词或单据号', required: true, placeholder: '输入单据号、客户名或项目编码' },
    ],
    bodyTemplate: '',
    responseExtractPathsText: 'data.status\ndata.amount\ndata.updatedAt',
    timeoutMs: 8000,
    requiresHumanApproval: false,
    enabled: true,
  };
}

function findConnectorIdByKeyword(sources: Source[], keywords: string[]): string {
  const lower = keywords.map((k) => k.toLowerCase());
  const matched = sources.find((s) =>
    lower.some((k) => `${s.name} ${s.id}`.toLowerCase().includes(k))
  );
  return matched?.id || sources[0]?.id || '';
}

function buildPresetForm(sources: Source[], presetKey: PresetKey, existingId: string | null = null): ActionFormState {
  const base = makeEmptyForm(sources[0]?.id || '');
  if (presetKey === 'blank') {
    return { ...base, id: existingId };
  }
  if (presetKey === 'kingdee_ap') {
    return {
      ...base,
      id: existingId,
      connectorId: findConnectorIdByKeyword(sources, ['kingdee', '金蝶', 'erp']),
      slug: 'kingdee_supplier_payable',
      displayName: '金蝶 ERP 供应商应付余额实时查询',
      description: '按供应商编码或名称实时查询 ERP 应付账款余额、已开票金额与超期天数，供合同/付款复核技能直接取数。',
      actionKind: 'read_query',
      httpMethod: 'GET',
      pathTemplate: '/api/finance/ap-summary?supplier={{supplierName}}',
      authMode: 'bearer_env',
      authEnvVar: 'KINGDEE_API_TOKEN',
      queryParams: [
        { key: 'supplierName', label: '供应商名称或编码', required: true, placeholder: '输入供应商全称或 ERP 往来编码' },
      ],
      responseExtractPathsText: 'data.payableBalance\ndata.overdueDays\ndata.lastPaymentDate',
    };
  }
  if (presetKey === 'weaver_contract') {
    return {
      ...base,
      id: existingId,
      connectorId: findConnectorIdByKeyword(sources, ['weaver', '泛微', 'oa']),
      slug: 'weaver_contract_approval_status',
      displayName: '泛微 OA 合同审批节点实时查询',
      description: '根据合同编号实时读取 OA 流程当前审批节点、停留天数与当前处理人，排查跨系统卡单。',
      actionKind: 'read_query',
      httpMethod: 'GET',
      pathTemplate: '/api/workflow/contract-status?contractNo={{contractNo}}',
      authMode: 'api_key_header_env',
      authEnvVar: 'WEAVER_OA_API_KEY',
      authHeaderName: 'X-OA-App-Key',
      queryParams: [
        { key: 'contractNo', label: '合同编号', required: true, placeholder: '例如：HT-2026-008' },
      ],
      responseExtractPathsText: 'data.currentNode\ndata.currentApprover\ndata.stalledDays',
    };
  }
  return {
    ...base,
    id: existingId,
    connectorId: findConnectorIdByKeyword(sources, ['kingdee', 'erp', 'weaver', 'oa']),
    slug: 'erp_freeze_payment_request',
    displayName: 'ERP 付款单风险冻结写入动作（需审批）',
    description: '发现合同踩红线或供应商违约时，向 ERP 发起付款冻结申请单；强制人工审批后方可执行。',
    actionKind: 'write_action',
    httpMethod: 'POST',
    pathTemplate: '/api/finance/payment-freeze',
    authMode: 'bearer_env',
    authEnvVar: 'ERP_WRITE_GATEWAY_TOKEN',
    queryParams: [
      { key: 'paymentNo', label: '付款申请单号', required: true, placeholder: '输入付款单号' },
      { key: 'reason', label: '风险冻结原因', required: true, placeholder: '写明命中的红线规则或依据' },
    ],
    bodyTemplate: '{\n  "paymentNo": "{{paymentNo}}",\n  "reason": "{{reason}}"\n}',
    responseExtractPathsText: 'data.ticketId\ndata.status',
    requiresHumanApproval: true,
  };
}

function formatLastStatus(status: ConnectorActionTemplate['lastStatus']): {
  label: string;
  className: string;
} {
  switch (status) {
    case '联调成功':
      return { label: '最近联调通过', className: 'text-emerald-700' };
    case '待配置外部凭据':
      return { label: '待配服务端密钥', className: 'text-amber-700' };
    case '地址受策略拦截':
      return { label: '地址被安全拦截', className: 'text-red-700' };
    case '调用失败':
      return { label: '最近联调失败', className: 'text-red-700' };
    default:
      return { label: '尚未联调', className: 'text-slate-500' };
  }
}

function formatProbeMode(mode: ConnectorActionTestResult['mode']): {
  label: string;
  className: string;
} {
  switch (mode) {
    case 'live_http':
      return { label: '实时联调成功', className: 'text-emerald-700' };
    case 'external_env_required':
      return { label: '待配置环境变量或网关地址', className: 'text-amber-700' };
    case 'url_blocked':
      return { label: '地址受安全白名单拦截', className: 'text-red-700' };
    case 'approval_required':
      return { label: '写入动作已按规则拦截待审', className: 'text-amber-700' };
    default:
      return { label: '外部接口返回异常或超时', className: 'text-red-700' };
  }
}

export function ConnectorActionTemplatesPanel({
  canManage,
  sources,
  templates,
  onRefresh,
  onSuccess,
  onError,
  onNavigateChannels,
  onNavigateSkills,
}: ConnectorActionTemplatesPanelProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState<1 | 2>(1);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [form, setForm] = useState<ActionFormState>(() => makeEmptyForm(sources[0]?.id || ''));

  // Live probe drawer state
  const [probeTemplate, setProbeTemplate] = useState<ConnectorActionTemplate | null>(null);
  const [probeParams, setProbeParams] = useState<Record<string, string>>({});
  const [confirmWriteExecution, setConfirmWriteExecution] = useState(false);
  const [probeResult, setProbeResult] = useState<ConnectorActionTestResult | null>(null);
  const [showRawProbe, setShowRawProbe] = useState(false);

  const openCreateModal = (preset: PresetKey = 'blank') => {
    setForm(buildPresetForm(sources, preset, null));
    setWizardStep(1);
    setShowAdvanced(false);
    setEditorOpen(true);
  };

  const openEditModal = (tpl: ConnectorActionTemplate) => {
    setForm({
      id: tpl.id,
      connectorId: tpl.connectorId,
      slug: tpl.slug,
      displayName: tpl.displayName,
      description: tpl.description,
      actionKind: tpl.actionKind,
      httpMethod: tpl.httpMethod,
      pathTemplate: tpl.pathTemplate,
      authMode: tpl.authMode,
      authEnvVar: tpl.authEnvVar,
      authHeaderName: tpl.authHeaderName || 'X-API-Key',
      queryParams:
        tpl.queryParams.length > 0
          ? tpl.queryParams.map((p) => ({ ...p }))
          : [{ key: 'query', label: '查询参数', required: false, placeholder: '' }],
      bodyTemplate: tpl.bodyTemplate,
      responseExtractPathsText: tpl.responseExtractPaths.join('\n'),
      timeoutMs: tpl.timeoutMs,
      requiresHumanApproval: tpl.requiresHumanApproval,
      enabled: tpl.enabled,
    });
    setWizardStep(1);
    setShowAdvanced(false);
    setEditorOpen(true);
  };

  const canProceedStep1 = Boolean(
    form.connectorId && form.displayName.trim() && form.description.trim()
  );

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    if (wizardStep === 1) {
      if (canProceedStep1) setWizardStep(2);
      return;
    }
    setBusyKey('save-action');
    try {
      const responseExtractPaths = form.responseExtractPathsText
        .split(/[\n,，]+/)
        .map((p) => p.trim())
        .filter(Boolean);

      const payload = {
        connectorId: form.connectorId,
        slug: form.slug.trim() || undefined,
        displayName: form.displayName.trim(),
        description: form.description.trim(),
        actionKind: form.actionKind,
        httpMethod: form.httpMethod,
        pathTemplate: form.pathTemplate.trim(),
        authMode: form.authMode,
        authEnvVar: form.authMode === 'none' ? '' : form.authEnvVar.trim(),
        authHeaderName: form.authMode === 'api_key_header_env' ? form.authHeaderName.trim() : '',
        queryParams: form.queryParams.filter((p) => p.key.trim() && p.label.trim()),
        bodyTemplate: form.httpMethod === 'GET' ? '' : form.bodyTemplate.trim(),
        responseExtractPaths,
        timeoutMs: Number(form.timeoutMs) || 8000,
        requiresHumanApproval: form.actionKind === 'write_action' ? true : form.requiresHumanApproval,
        enabled: form.enabled,
      };

      if (form.id) {
        const updated = await apiRequest<ConnectorActionTemplate>(
          `/admin/platform/action-templates/${form.id}`,
          { method: 'PATCH', body: payload }
        );
        onSuccess(`已保存「${updated.displayName}」的配置`);
      } else {
        const created = await apiRequest<ConnectorActionTemplate>(
          '/admin/platform/action-templates',
          { method: 'POST', body: payload }
        );
        onSuccess(`已创建「${created.displayName}」，现在可去「业务技能配置」中直接勾选使用`);
      }
      setEditorOpen(false);
      await onRefresh();
    } catch (err) {
      onError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleEnabled = async (tpl: ConnectorActionTemplate) => {
    if (!canManage) return;
    setBusyKey(`toggle-${tpl.id}`);
    try {
      await apiRequest(`/admin/platform/action-templates/${tpl.id}`, {
        method: 'PATCH',
        body: { enabled: !tpl.enabled },
      });
      await onRefresh();
      onSuccess(`已${tpl.enabled ? '停用' : '启用'}「${tpl.displayName}」`);
    } catch (err) {
      onError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (tpl: ConnectorActionTemplate) => {
    if (!canManage) return;
    setBusyKey(`delete-${tpl.id}`);
    try {
      await apiRequest(`/admin/platform/action-templates/${tpl.id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      await onRefresh();
      onSuccess(`已删除「${tpl.displayName}」`);
    } catch (err) {
      onError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const openProbeDrawer = (tpl: ConnectorActionTemplate) => {
    setProbeTemplate(tpl);
    setProbeResult(null);
    setShowRawProbe(false);
    setConfirmWriteExecution(false);
    const initial: Record<string, string> = {};
    for (const p of tpl.queryParams) {
      initial[p.key] = '';
    }
    setProbeParams(initial);
  };

  const handleRunProbe = async (e: FormEvent) => {
    e.preventDefault();
    if (!probeTemplate || !canManage) return;
    setBusyKey('probe-run');
    try {
      const res = await apiRequest<ConnectorActionTestResult>(
        `/admin/platform/action-templates/${probeTemplate.id}/test`,
        {
          method: 'POST',
          body: {
            params: probeParams,
            confirmWriteExecution,
          },
        }
      );
      setProbeResult(res);
      await onRefresh();
    } catch (err) {
      const msg =
        err instanceof ApiRequestError
          ? err.message
          : err instanceof Error
            ? err.message
            : '联调失败';
      onError(new Error(msg));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Clear 3-Step Workflow Explainer */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <h3 className="text-base font-semibold text-slate-900">外部取数与受控动作</h3>
            <p className="text-[13px] text-slate-600">
              把金蝶 ERP、泛微 OA 或自研系统的接口配成可复用模板，业务技能即可直接实时查数；密钥只存服务端环境变量名，绝不明文落盘。
            </p>
          </div>
          <button
            type="button"
            disabled={!canManage || sources.length === 0}
            onClick={() => openCreateModal('blank')}
            aria-haspopup="dialog"
            aria-expanded={editorOpen}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            <span>新建取数 / 动作模板</span>
          </button>
        </div>

        {/* 3-step visual chain */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1 border-t border-slate-100">
          <div className="flex items-start gap-2.5 pt-3">
            <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-700 text-[12px] font-semibold flex items-center justify-center shrink-0 tabular-nums mt-0.5">
              1
            </span>
            <div className="text-[13px] min-w-0">
              <div className="font-medium text-slate-900">配好系统网关地址</div>
              <div className="text-slate-600 mt-0.5">
                确保对应系统已配置通道地址。
                {onNavigateChannels && (
                  <button
                    type="button"
                    onClick={onNavigateChannels}
                    className="ml-1 text-blue-700 hover:text-blue-800 font-medium inline-flex items-center gap-0.5"
                  >
                    <span>去查看通道</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-start gap-2.5 pt-3">
            <span className="w-5 h-5 rounded-full bg-blue-50 text-blue-700 text-[12px] font-semibold flex items-center justify-center shrink-0 tabular-nums mt-0.5">
              2
            </span>
            <div className="text-[13px] min-w-0">
              <div className="font-medium text-slate-900">在此配接口并点联调</div>
              <div className="text-slate-600 mt-0.5">
                选下方常见样例或自填接口路径，点「联调测试」确认能拿到真实数据。
              </div>
            </div>
          </div>

          <div className="flex items-start gap-2.5 pt-3">
            <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-700 text-[12px] font-semibold flex items-center justify-center shrink-0 tabular-nums mt-0.5">
              3
            </span>
            <div className="text-[13px] min-w-0">
              <div className="font-medium text-slate-900">挂到业务技能自动调用</div>
              <div className="text-slate-600 mt-0.5">
                保存后可在技能配置中一键勾选。
                {onNavigateSkills && (
                  <button
                    type="button"
                    onClick={onNavigateSkills}
                    className="ml-1 text-blue-700 hover:text-blue-800 font-medium inline-flex items-center gap-0.5"
                  >
                    <span>去配置技能</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Quick-Start Scenario Templates */}
      {canManage && sources.length > 0 && (
        <div className="space-y-2.5">
          <div className="text-[13px] font-medium text-slate-700">
            常用接口样例（点击直接预填，按贵司实际地址微调即可）
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {QUICK_SCENARIOS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => openCreateModal(item.key)}
                className="text-left bg-white border border-slate-200 hover:border-blue-500 rounded-lg p-4 transition-colors space-y-1.5 group"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-slate-900 group-hover:text-blue-700 transition-colors">
                    {item.title}
                  </span>
                  <Plus className="w-4 h-4 text-slate-400 group-hover:text-blue-700 shrink-0" />
                </div>
                <div className="text-[12px] text-slate-500">
                  {item.systemTag} · {item.kindLabel}
                </div>
                <p className="text-[13px] text-slate-600 leading-relaxed">{item.summary}</p>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Configured Templates List */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="text-sm font-semibold text-slate-900">
            已配置的外部取数与动作模板（<span className="tabular-nums">{templates.length}</span> 项）
          </div>
          {templates.length > 0 && (
            <div className="text-[13px] text-slate-500 tabular-nums">
              已启用 {templates.filter((t) => t.enabled).length} 项
            </div>
          )}
        </div>

        {templates.length === 0 ? (
          <div className="px-6 py-10 text-center space-y-2.5">
            <div className="text-sm font-medium text-slate-800">还没有外部取数或动作模板</div>
            <p className="text-[13px] text-slate-600 max-w-lg mx-auto">
              点上方任意一个常用样例即可一键预填表单，或点击右上角「新建取数 / 动作模板」从空白开始配置。
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {templates.map((tpl) => {
              const st = formatLastStatus(tpl.lastStatus);
              const isConfirmingDelete = confirmDeleteId === tpl.id;
              return (
                <div
                  key={tpl.id}
                  className="px-5 py-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="flex items-start gap-3.5 min-w-0 flex-1">
                    {/* Inline Enable Switch */}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={tpl.enabled}
                      aria-label={`${tpl.enabled ? '停用' : '启用'} ${tpl.displayName}`}
                      disabled={!canManage || busyKey === `toggle-${tpl.id}`}
                      onClick={() => void handleToggleEnabled(tpl)}
                      className={`mt-0.5 relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 disabled:opacity-50 ${
                        tpl.enabled ? 'bg-blue-700' : 'bg-slate-300'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                          tpl.enabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                        }`}
                      />
                    </button>

                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="text-sm font-semibold text-slate-900">{tpl.displayName}</span>
                        <span
                          className={`text-[13px] font-medium ${
                            tpl.actionKind === 'write_action' ? 'text-red-700' : 'text-blue-700'
                          }`}
                        >
                          {tpl.actionKind === 'write_action' ? '受控写入（强制审批）' : '只读查询'}
                        </span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span className="text-[13px] text-slate-600">{tpl.connectorName}</span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span className={`text-[13px] font-medium ${st.className}`}>{st.label}</span>
                      </div>
                      <p className="text-[13px] text-slate-600">{tpl.description}</p>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-slate-500">
                        <span>
                          {tpl.httpMethod} {tpl.pathTemplate}
                        </span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span>
                          凭据：
                          {tpl.authMode === 'none'
                            ? '免鉴权'
                            : tpl.authEnvVar
                              ? `${tpl.authEnvVar}（${tpl.envVarConfigured ? '已配好' : '待配环境变量'}）`
                              : '未指定'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0 pl-12 lg:pl-0">
                    <button
                      type="button"
                      disabled={!canManage}
                      onClick={() => openProbeDrawer(tpl)}
                      aria-haspopup="dialog"
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>联调测试</span>
                    </button>
                    <button
                      type="button"
                      disabled={!canManage}
                      onClick={() => openEditModal(tpl)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>编辑</span>
                    </button>
                    {isConfirmingDelete ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busyKey === `delete-${tpl.id}`}
                          onClick={() => void handleDelete(tpl)}
                          className="px-2.5 py-1.5 text-[13px] font-medium text-white bg-red-700 hover:bg-red-800 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2.5 py-1.5 text-[13px] font-medium text-slate-600 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={!canManage}
                        onClick={() => setConfirmDeleteId(tpl.id)}
                        aria-label={`删除模板 ${tpl.displayName}`}
                        className="p-1.5 text-slate-400 hover:text-red-700 rounded-md transition-colors disabled:opacity-50"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 2-Step Guided Action Template Modal */}
      <NativeDialog
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        variant="center"
        closedBy="closerequest"
        ariaLabel={form.id ? '编辑取数/动作模板' : '新建取数/动作模板'}
        className="max-w-2xl max-h-[88dvh] overflow-y-auto rounded-lg bg-white border border-slate-200 p-0"
      >
        <form onSubmit={handleSave} className="divide-y divide-slate-200">
          {/* Modal Header + 2-Step Indicator */}
          <div className="px-6 py-4 sticky top-0 bg-white z-10 border-b border-slate-200 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {form.id ? '编辑外部取数 / 动作模板' : '新建外部取数 / 动作模板'}
                </h3>
                <p className="text-[13px] text-slate-600 mt-0.5">
                  两步完成外部系统接口配置，保存后即可在业务技能中直接选用。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                aria-label="关闭弹窗"
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-2 text-[13px]">
              <button
                type="button"
                onClick={() => setWizardStep(1)}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-md font-medium transition-colors ${
                  wizardStep === 1
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <span className="w-5 h-5 rounded-full bg-blue-700 text-white text-[12px] flex items-center justify-center tabular-nums">
                  1
                </span>
                <span>选系统与用途</span>
              </button>
              <span className="text-slate-300">/</span>
              <button
                type="button"
                disabled={!canProceedStep1 && wizardStep === 1}
                onClick={() => {
                  if (canProceedStep1) setWizardStep(2);
                }}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-md font-medium transition-colors disabled:opacity-40 ${
                  wizardStep === 2
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <span
                  className={`w-5 h-5 rounded-full text-[12px] flex items-center justify-center tabular-nums ${
                    wizardStep === 2 ? 'bg-blue-700 text-white' : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  2
                </span>
                <span>配接口与安全凭据</span>
              </button>
            </div>
          </div>

          <div className="p-6 space-y-5">
            {wizardStep === 1 ? (
              <>
                <div className="space-y-2">
                  <span className="block text-[13px] font-medium text-slate-800">
                    这个接口用来做什么？*
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() =>
                        setForm({
                          ...form,
                          actionKind: 'read_query',
                          httpMethod: 'GET',
                          requiresHumanApproval: false,
                        })
                      }
                      className={`p-3.5 rounded-lg border text-left transition-colors space-y-1 ${
                        form.actionKind === 'read_query'
                          ? 'border-blue-700 bg-blue-50/60'
                          : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2 text-[13px] font-semibold text-slate-900">
                        <Eye className="w-4 h-4 text-blue-700" />
                        <span>只读查询（安全取数）</span>
                      </div>
                      <p className="text-[12px] text-slate-600 leading-relaxed">
                        只读取余额、审批进度、单据状态，不改写对方数据，智能体可直接自动调用。
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setForm({
                          ...form,
                          actionKind: 'write_action',
                          httpMethod: form.httpMethod === 'GET' ? 'POST' : form.httpMethod,
                          requiresHumanApproval: true,
                        })
                      }
                      className={`p-3.5 rounded-lg border text-left transition-colors space-y-1 ${
                        form.actionKind === 'write_action'
                          ? 'border-blue-700 bg-blue-50/60'
                          : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-2 text-[13px] font-semibold text-slate-900">
                        <ShieldAlert className="w-4 h-4 text-amber-700" />
                        <span>受控写入（强制审批）</span>
                      </div>
                      <p className="text-[12px] text-slate-600 leading-relaxed">
                        提交单据、冻结付款等写操作；系统永久强制人工确认，绝不静默写回。
                      </p>
                    </button>
                  </div>
                </div>

                <label className="block space-y-1">
                  <span className="text-[13px] font-medium text-slate-800">对接哪个外部系统？*</span>
                  <select
                    required
                    value={form.connectorId}
                    onChange={(e) => setForm({ ...form, connectorId: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    {sources.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}（{s.endpoint ? '已配网关地址' : '尚未配网关地址'}）
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-[13px] font-medium text-slate-800">给这个模板起个好懂的名字 *</span>
                  <input
                    type="text"
                    required
                    value={form.displayName}
                    onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                    placeholder="例如：金蝶 ERP 查供应商应付余额"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[13px] font-medium text-slate-800">一句话说明业务用途 *</span>
                  <textarea
                    rows={2}
                    required
                    value={form.description}
                    onChange={(e) => setForm({ ...form, description: e.target.value })}
                    placeholder="写清楚能查到或提交什么数据，方便配置技能时一眼看懂"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </label>
              </>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <label className="block space-y-1">
                    <span className="text-[13px] font-medium text-slate-800">请求方式</span>
                    <select
                      value={form.httpMethod}
                      onChange={(e) =>
                        setForm({ ...form, httpMethod: e.target.value as ConnectorActionHttpMethod })
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                    >
                      {HTTP_METHODS.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block space-y-1 sm:col-span-3">
                    <span className="text-[13px] font-medium text-slate-800">
                      接口路径或完整 HTTPS 地址 *
                    </span>
                    <input
                      type="text"
                      required
                      value={form.pathTemplate}
                      onChange={(e) => setForm({ ...form, pathTemplate: e.target.value })}
                      placeholder="/api/v1/contracts/{{contractNo}}"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </label>
                </div>
                <p className="text-[12px] text-slate-500 -mt-3">
                  用 {'{{参数键名}}'} 表示动态查询条件；填相对路径时会自动拼接所属连接器的网关地址。
                </p>

                {/* Security Credential Reference */}
                <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/70 space-y-3">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-slate-900">
                    <Lock className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>安全凭据设置（只填环境变量名，不存明文密钥）</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-[13px] font-medium text-slate-800">鉴权方式</span>
                      <select
                        value={form.authMode}
                        onChange={(e) =>
                          setForm({ ...form, authMode: e.target.value as ConnectorActionAuthMode })
                        }
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        {AUTH_MODES.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    {form.authMode !== 'none' && (
                      <label className="block space-y-1">
                        <span className="text-[13px] font-medium text-slate-800">服务端环境变量名 *</span>
                        <input
                          type="text"
                          required
                          value={form.authEnvVar}
                          onChange={(e) => setForm({ ...form, authEnvVar: e.target.value })}
                          placeholder="例如：KINGDEE_API_TOKEN"
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </label>
                    )}

                    {form.authMode === 'api_key_header_env' && (
                      <label className="block space-y-1 sm:col-span-2">
                        <span className="text-[13px] font-medium text-slate-800">自定义请求头名称</span>
                        <input
                          type="text"
                          value={form.authHeaderName}
                          onChange={(e) => setForm({ ...form, authHeaderName: e.target.value })}
                          placeholder="例如：X-API-Key"
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </label>
                    )}
                  </div>
                </div>

                {/* Parameters */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-semibold text-slate-900">
                      调用时需要传入哪些参数？
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setForm({
                          ...form,
                          queryParams: [
                            ...form.queryParams,
                            {
                              key: `param_${form.queryParams.length + 1}`,
                              label: '',
                              required: false,
                              placeholder: '',
                            },
                          ],
                        })
                      }
                      className="text-[13px] font-medium text-blue-700 hover:text-blue-800"
                    >
                      + 添加参数
                    </button>
                  </div>
                  <div className="space-y-2">
                    {form.queryParams.map((p, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                        <input
                          type="text"
                          value={p.label}
                          onChange={(e) => {
                            const next = form.queryParams.map((item, i) =>
                              i === idx ? { ...item, label: e.target.value } : item
                            );
                            setForm({ ...form, queryParams: next });
                          }}
                          placeholder="中文名称（如：供应商名称）"
                          className="col-span-5 px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-md"
                        />
                        <input
                          type="text"
                          value={p.key}
                          onChange={(e) => {
                            const next = form.queryParams.map((item, i) =>
                              i === idx ? { ...item, key: e.target.value } : item
                            );
                            setForm({ ...form, queryParams: next });
                          }}
                          placeholder="占位符英文名"
                          className="col-span-4 px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-md"
                        />
                        <label className="col-span-2 inline-flex items-center justify-center gap-1 text-[13px] text-slate-600">
                          <input
                            type="checkbox"
                            checked={p.required}
                            onChange={(e) => {
                              const next = form.queryParams.map((item, i) =>
                                i === idx ? { ...item, required: e.target.checked } : item
                              );
                              setForm({ ...form, queryParams: next });
                            }}
                            className="h-3.5 w-3.5 accent-blue-700"
                          />
                          <span>必填</span>
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setForm({
                              ...form,
                              queryParams: form.queryParams.filter((_, i) => i !== idx),
                            })
                          }
                          aria-label="移除该参数"
                          className="col-span-1 p-1.5 text-slate-400 hover:text-red-700 justify-self-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                {form.httpMethod !== 'GET' && (
                  <label className="block space-y-1">
                    <span className="text-[13px] font-medium text-slate-800">
                      提交数据格式（JSON，支持 {'{{参数名}}'} 替换）
                    </span>
                    <textarea
                      rows={3}
                      value={form.bodyTemplate}
                      onChange={(e) => setForm({ ...form, bodyTemplate: e.target.value })}
                      placeholder='{"orderNo": "{{orderNo}}"}'
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </label>
                )}

                {/* Collapsible Advanced Extraction & Timeout */}
                <div className="border-t border-slate-200 pt-3">
                  <button
                    type="button"
                    onClick={() => setShowAdvanced((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-[13px] font-medium text-slate-600 hover:text-slate-900"
                  >
                    {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    <span>高级选项（返回字段提取与超时设置）</span>
                  </button>

                  {showAdvanced && (
                    <div className="mt-3 space-y-3">
                      <label className="block space-y-1">
                        <span className="text-[13px] font-medium text-slate-800">
                          只提取哪些返回字段（每行一条路径，如 data.payableBalance）
                        </span>
                        <textarea
                          rows={3}
                          value={form.responseExtractPathsText}
                          onChange={(e) =>
                            setForm({ ...form, responseExtractPathsText: e.target.value })
                          }
                          placeholder={'data.status\ndata.payableBalance'}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </label>
                      <label className="block space-y-1 max-w-xs">
                        <span className="text-[13px] font-medium text-slate-800">超时上限（毫秒）</span>
                        <input
                          type="number"
                          min={1000}
                          max={30000}
                          step={500}
                          value={form.timeoutMs}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              timeoutMs: Math.min(30000, Math.max(1000, Number(e.target.value) || 8000)),
                            })
                          }
                          className="w-full px-3 py-2 text-sm tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </label>
                    </div>
                  )}
                </div>

                {form.actionKind === 'write_action' && (
                  <div className="flex items-start gap-2.5 p-3 rounded-md border border-amber-200 bg-amber-50 text-[13px] text-amber-900">
                    <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <span>
                      写入类动作永久受人工审批保护：智能体执行时仅会生成审批请求，绝不未经同意写回外部系统。
                    </span>
                  </div>
                )}

                <label className="inline-flex items-center gap-2 text-[13px] text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                    className="h-4 w-4 accent-blue-700"
                  />
                  <span>保存后立即启用，供业务技能勾选使用</span>
                </label>
              </>
            )}
          </div>

          <div className="px-6 py-4 bg-slate-50 flex items-center justify-between gap-2.5 sticky bottom-0 border-t border-slate-200">
            <div>
              {wizardStep === 2 && (
                <button
                  type="button"
                  onClick={() => setWizardStep(1)}
                  className="px-4 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors"
                >
                  上一步
                </button>
              )}
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="px-4 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors"
              >
                取消
              </button>
              {wizardStep === 1 ? (
                <button
                  type="button"
                  disabled={!canProceedStep1}
                  onClick={() => setWizardStep(2)}
                  className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors disabled:opacity-50"
                >
                  下一步：配接口地址
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={busyKey === 'save-action'}
                  className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors disabled:opacity-50"
                >
                  {busyKey === 'save-action' ? '保存中...' : form.id ? '保存修改' : '保存并启用'}
                </button>
              )}
            </div>
          </div>
        </form>
      </NativeDialog>

      {/* Live Probe Sandbox Drawer */}
      <NativeDialog
        open={Boolean(probeTemplate)}
        onClose={() => setProbeTemplate(null)}
        variant="drawer-right"
        closedBy="any"
        ariaLabel="外部接口联调测试"
        className="max-w-xl bg-white border-l border-slate-200 flex flex-col p-0"
      >
        {probeTemplate && (
          <div className="flex flex-col h-dvh">
            <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-slate-900 truncate">
                  联调测试 · {probeTemplate.displayName}
                </h3>
                <p className="text-[13px] text-slate-600 mt-0.5">
                  {probeTemplate.connectorName} · {probeTemplate.httpMethod} {probeTemplate.pathTemplate}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProbeTemplate(null)}
                aria-label="关闭联调抽屉"
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              <form onSubmit={handleRunProbe} className="space-y-4">
                {probeTemplate.queryParams.length > 0 ? (
                  probeTemplate.queryParams.map((p) => (
                    <label key={p.key} className="block space-y-1">
                      <span className="text-[13px] font-medium text-slate-800">
                        {p.label}
                        {p.required ? ' *' : ''}
                      </span>
                      <input
                        type="text"
                        value={probeParams[p.key] || ''}
                        onChange={(e) =>
                          setProbeParams((prev) => ({ ...prev, [p.key]: e.target.value }))
                        }
                        placeholder={p.placeholder || `输入 ${p.label}`}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </label>
                  ))
                ) : (
                  <p className="text-[13px] text-slate-600">无需输入参数，可直接发起联调测试。</p>
                )}

                {probeTemplate.actionKind === 'write_action' && (
                  <label className="flex items-start gap-2.5 p-3 rounded-md border border-amber-200 bg-amber-50 text-[13px] text-amber-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmWriteExecution}
                      onChange={(e) => setConfirmWriteExecution(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-amber-700"
                    />
                    <span>
                      本接口属于「受控写入」。不勾选时仅验证拦截保护；确认目标为测试环境后再勾选发起真实写入。
                    </span>
                  </label>
                )}

                <button
                  type="submit"
                  disabled={busyKey === 'probe-run'}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors disabled:opacity-50"
                >
                  <Play className="w-4 h-4" />
                  <span>{busyKey === 'probe-run' ? '联调请求中...' : '发起联调测试'}</span>
                </button>
              </form>

              {probeResult && (() => {
                const modeInfo = formatProbeMode(probeResult.mode);
                return (
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-200">
                    <div className="px-4 py-3 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                      <span className={`inline-flex items-center gap-1.5 font-semibold ${modeInfo.className}`}>
                        {probeResult.delivered ? (
                          <CheckCircle2 className="w-4 h-4" />
                        ) : (
                          <Activity className="w-4 h-4" />
                        )}
                        <span>{modeInfo.label}</span>
                      </span>
                      <span className="text-slate-600 tabular-nums">
                        耗时 {probeResult.latencyMs}ms
                        {probeResult.httpStatus !== undefined ? ` · HTTP ${probeResult.httpStatus}` : ''}
                      </span>
                    </div>
                    <div className="p-4 space-y-3 text-[13px]">
                      <div>
                        <div className="font-semibold text-slate-800 mb-1">联调结果说明</div>
                        <p className="text-slate-700 leading-relaxed">{probeResult.message}</p>
                      </div>
                      {Object.keys(probeResult.extractedFields || {}).length > 0 && (
                        <div>
                          <div className="font-semibold text-slate-800 mb-1">已提取业务字段</div>
                          <pre className="p-3 bg-slate-50 border border-slate-200 rounded-md text-[13px] text-slate-700 overflow-x-auto whitespace-pre-wrap break-words">
                            {JSON.stringify(probeResult.extractedFields, null, 2)}
                          </pre>
                        </div>
                      )}
                      {(probeResult.resolvedUrl || probeResult.rawPreview) && (
                        <div>
                          <button
                            type="button"
                            onClick={() => setShowRawProbe((v) => !v)}
                            className="inline-flex items-center gap-1 text-[13px] font-medium text-slate-600 hover:text-slate-900"
                          >
                            {showRawProbe ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                            <span>{showRawProbe ? '收起技术详情' : '查看请求地址与原始响应'}</span>
                          </button>
                          {showRawProbe && (
                            <div className="mt-2 space-y-2">
                              {probeResult.resolvedUrl && (
                                <div className="text-[12px] text-slate-600 break-all">
                                  地址：{probeResult.resolvedUrl}
                                </div>
                              )}
                              {probeResult.rawPreview && (
                                <pre className="p-3 bg-slate-50 border border-slate-200 rounded-md text-[12px] text-slate-700 overflow-x-auto whitespace-pre-wrap break-words max-h-60 overflow-y-auto">
                                  {probeResult.rawPreview}
                                </pre>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        )}
      </NativeDialog>
    </div>
  );
}
