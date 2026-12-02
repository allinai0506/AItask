import {
  Activity,
  CheckCircle2,
  Edit3,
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

const HTTP_METHODS: ConnectorActionHttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH'];

const AUTH_MODES: Array<{ value: ConnectorActionAuthMode; label: string; hint: string }> = [
  { value: 'bearer_env', label: 'Bearer 令牌（读取服务端环境变量）', hint: '自动发送 Authorization: Bearer <环境变量值>' },
  { value: 'api_key_header_env', label: '自定义请求头密钥（读取服务端环境变量）', hint: '自动发送指定 Header（如 X-API-Key）' },
  { value: 'basic_env', label: 'Basic 认证（读取服务端环境变量）', hint: '环境变量值格式为 username:password，自动 Base64 编码' },
  { value: 'none', label: '无额外认证（公开或内网免鉴权网关）', hint: '仅当目标网关无鉴权要求时选择' },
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
    queryParams: [{ key: 'query', label: '查询关键词或单据编号', required: true, placeholder: '输入单据号、客户名或项目编码' }],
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

function formatLastStatus(status: ConnectorActionTemplate['lastStatus']): {
  label: string;
  className: string;
} {
  switch (status) {
    case '联调成功':
      return { label: '最近联调成功', className: 'text-emerald-700' };
    case '待配置外部凭据':
      return { label: '待配置外部环境变量', className: 'text-amber-700' };
    case '地址受策略拦截':
      return { label: '地址受安全策略拦截', className: 'text-red-700' };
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
      return { label: '实时 HTTP 联调成功', className: 'text-emerald-700' };
    case 'external_env_required':
      return { label: 'Fail-Closed · 缺少服务端环境变量或网关地址', className: 'text-amber-700' };
    case 'url_blocked':
      return { label: '安全拦截 · SSRF / 未列入内网白名单', className: 'text-red-700' };
    case 'approval_required':
      return { label: '受控写入拦截 · 需人工明确审批确认', className: 'text-amber-700' };
    default:
      return { label: '外部接口返回错误或超时', className: 'text-red-700' };
  }
}

export function ConnectorActionTemplatesPanel({
  canManage,
  sources,
  templates,
  onRefresh,
  onSuccess,
  onError,
}: ConnectorActionTemplatesPanelProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [form, setForm] = useState<ActionFormState>(() => makeEmptyForm(sources[0]?.id || ''));

  // Live probe drawer state
  const [probeTemplate, setProbeTemplate] = useState<ConnectorActionTemplate | null>(null);
  const [probeParams, setProbeParams] = useState<Record<string, string>>({});
  const [confirmWriteExecution, setConfirmWriteExecution] = useState(false);
  const [probeResult, setProbeResult] = useState<ConnectorActionTestResult | null>(null);

  const openCreateModal = () => {
    setForm(makeEmptyForm(sources[0]?.id || ''));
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
    setEditorOpen(true);
  };

  const applyPreset = (presetKey: 'blank' | 'kingdee_ap' | 'weaver_contract' | 'erp_write') => {
    const base = makeEmptyForm(sources[0]?.id || '');
    if (presetKey === 'blank') {
      setForm((prev) => ({ ...base, id: prev.id }));
      return;
    }
    if (presetKey === 'kingdee_ap') {
      setForm((prev) => ({
        ...base,
        id: prev.id,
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
      }));
      return;
    }
    if (presetKey === 'weaver_contract') {
      setForm((prev) => ({
        ...base,
        id: prev.id,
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
      }));
      return;
    }
    setForm((prev) => ({
      ...base,
      id: prev.id,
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
    }));
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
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
        onSuccess(`已更新连接器模板「${updated.displayName}」`);
      } else {
        const created = await apiRequest<ConnectorActionTemplate>(
          '/admin/platform/action-templates',
          { method: 'POST', body: payload }
        );
        onSuccess(`已创建连接器模板「${created.displayName}」，现可在业务技能工厂中直接绑定取数`);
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
      onSuccess(`已${tpl.enabled ? '停用' : '启用'}连接器模板「${tpl.displayName}」`);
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
      await onRefresh();
      onSuccess(`已删除连接器模板「${tpl.displayName}」`);
    } catch (err) {
      onError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const openProbeDrawer = (tpl: ConnectorActionTemplate) => {
    setProbeTemplate(tpl);
    setProbeResult(null);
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
      const msg = err instanceof ApiRequestError ? err.message : err instanceof Error ? err.message : '联调失败';
      onError(new Error(msg));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <h3 className="text-sm font-semibold text-slate-900">
              外部系统只读查询与受控写入动作模板（零代码配置）
            </h3>
            <p className="text-[13px] text-slate-600">
              无需写代码即可为金蝶 ERP、泛微 OA 或自研系统定义 HTTP 取数/写入接口，并在「业务技能工厂」直接绑定；系统仅保存服务端环境变量名，绝不明文落盘密钥，严格校验出站 URL 防 SSRF。
            </p>
          </div>
          <button
            type="button"
            disabled={!canManage || sources.length === 0}
            onClick={openCreateModal}
            aria-haspopup="dialog"
            aria-expanded={editorOpen}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            <span>新建查询 / 动作模板</span>
          </button>
        </div>

        {templates.length === 0 ? (
          <div className="px-6 py-10 text-center space-y-3">
            <div className="text-sm font-medium text-slate-800">
              暂未配置外部查询或动作模板
            </div>
            <p className="text-[13px] text-slate-600 max-w-xl mx-auto">
              可在此按本公司 ERP、OA 或业务中台的真实 REST 接口配置只读查询模板（如应付余额、合同审批进度、项目回款状态），保存后可在技能工厂一键挂载给任意自定义技能。
            </p>
            {canManage && sources.length > 0 && (
              <button
                type="button"
                onClick={openCreateModal}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>创建第一个外部查询模板</span>
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {templates.map((tpl) => {
              const st = formatLastStatus(tpl.lastStatus);
              return (
                <div
                  key={tpl.id}
                  className="px-5 py-4 flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <span className="text-sm font-semibold text-slate-900">{tpl.displayName}</span>
                      <span
                        className={`text-[13px] font-medium ${
                          tpl.enabled ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {tpl.enabled ? '已启用' : '已停用'}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span
                        className={`text-[13px] font-medium ${
                          tpl.actionKind === 'write_action' ? 'text-red-700' : 'text-blue-700'
                        }`}
                      >
                        {tpl.actionKind === 'write_action' ? '受控写入（强制人工审批）' : '只读查询'}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="text-[13px] text-slate-700">
                        {tpl.connectorName}（{tpl.httpMethod}）
                      </span>
                    </div>
                    <p className="text-[13px] text-slate-700">{tpl.description}</p>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-slate-500">
                      <span>路径：{tpl.pathTemplate}</span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span>
                        凭据：{tpl.authMode === 'none'
                          ? '免鉴权'
                          : tpl.authEnvVar
                          ? `${tpl.authEnvVar}（${tpl.envVarConfigured ? '服务端已配置' : '待配置环境变量'}）`
                          : '未指定环境变量'}
                      </span>
                      {tpl.responseExtractPaths.length > 0 && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span>提取字段：{tpl.responseExtractPaths.join('、')}</span>
                        </>
                      )}
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className={st.className}>{st.label}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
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
                    <button
                      type="button"
                      disabled={!canManage || busyKey === `toggle-${tpl.id}`}
                      onClick={() => void handleToggleEnabled(tpl)}
                      className="px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                    >
                      {tpl.enabled ? '停用' : '启用'}
                    </button>
                    <button
                      type="button"
                      disabled={!canManage || busyKey === `delete-${tpl.id}`}
                      onClick={() => void handleDelete(tpl)}
                      aria-label={`删除模板 ${tpl.displayName}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[13px] font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>删除</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Action Template Modal */}
      <NativeDialog
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        variant="center"
        closedBy="closerequest"
        ariaLabel={form.id ? '编辑连接器查询/动作模板' : '新建连接器查询/动作模板'}
        className="max-w-3xl max-h-[88dvh] overflow-y-auto rounded-lg bg-white border border-slate-200 p-0"
      >
        <form onSubmit={handleSave} className="divide-y divide-slate-200">
          <div className="px-6 py-4 flex items-center justify-between gap-4 sticky top-0 bg-white z-10 border-b border-slate-200">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                {form.id ? '编辑连接器查询/动作模板' : '新建连接器查询/动作模板'}
              </h3>
              <p className="text-[13px] text-slate-600 mt-0.5">
                声明式配置外部接口路径、参数占位符与返回字段提取规则；严禁在此输入真实密钥，仅填写服务端环境变量名。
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

          <div className="p-6 space-y-5">
            {!form.id && (
              <div className="space-y-2">
                <div className="text-[13px] font-medium text-slate-700">
                  快速参考接口样例（一键预填，可按贵司真实网关接口修改）：
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => applyPreset('blank')}
                    className="px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                  >
                    空白模板
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPreset('kingdee_ap')}
                    className="px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                  >
                    样例：金蝶应付余额只读查询
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPreset('weaver_contract')}
                    className="px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                  >
                    样例：泛微 OA 合同审批进度查询
                  </button>
                  <button
                    type="button"
                    onClick={() => applyPreset('erp_write')}
                    className="px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                  >
                    样例：ERP 付款冻结受控写入
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-[13px] font-medium text-slate-800">所属连接器 *</span>
                <select
                  required
                  value={form.connectorId}
                  onChange={(e) => setForm({ ...form, connectorId: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  {sources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}（{s.endpoint ? '已配网关地址' : '待配网关地址'}）
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[13px] font-medium text-slate-800">模板名称 *</span>
                <input
                  type="text"
                  required
                  value={form.displayName}
                  onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                  placeholder="例如：金蝶供应商应付余额实时查询"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[13px] font-medium text-slate-800">动作类型 *</span>
                <select
                  value={form.actionKind}
                  onChange={(e) => {
                    const kind = e.target.value as ConnectorActionKind;
                    setForm({
                      ...form,
                      actionKind: kind,
                      httpMethod: kind === 'write_action' && form.httpMethod === 'GET' ? 'POST' : form.httpMethod,
                      requiresHumanApproval: kind === 'write_action' ? true : form.requiresHumanApproval,
                    });
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="read_query">只读查询（智能体可直接调用取数）</option>
                  <option value="write_action">受控写入动作（永久强制人工审批，绝不自动写回）</option>
                </select>
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-[13px] font-medium text-slate-800">HTTP 方法</span>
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

                <label className="block space-y-1">
                  <span className="text-[13px] font-medium text-slate-800">超时上限（毫秒）</span>
                  <input
                    type="number"
                    min={1000}
                    max={30000}
                    step={500}
                    value={form.timeoutMs}
                    onChange={(e) =>
                      setForm({ ...form, timeoutMs: Math.min(30000, Math.max(1000, Number(e.target.value) || 8000)) })
                    }
                    className="w-full px-3 py-2 text-sm tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </label>
              </div>
            </div>

            <label className="block space-y-1">
              <span className="text-[13px] font-medium text-slate-800">业务用途说明 *</span>
              <input
                type="text"
                required
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="写明这个接口查询或写入什么业务数据，供技能与管理员理解"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[13px] font-medium text-slate-800">
                相对路径或完整 HTTPS 地址模板（支持 {'{{参数键名}}'} 占位符）*
              </span>
              <input
                type="text"
                required
                value={form.pathTemplate}
                onChange={(e) => setForm({ ...form, pathTemplate: e.target.value })}
                placeholder="/api/v1/contracts/{{contractNo}} 或 https://gateway.example.com/api/orders?q={{query}}"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <span className="block text-[13px] text-slate-500">
                填写相对路径时自动拼接所属连接器的网关地址；所有出站请求均受 SSRF 与内网白名单策略强制校验。
              </span>
            </label>

            {/* Auth Reference (Env Var Name Only — Zero Plaintext Secrets) */}
            <div className="p-4 rounded-md border border-slate-200 bg-slate-50/70 space-y-3">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-slate-900">
                <Lock className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>服务端凭据引用（仅填写环境变量名称，严禁输入明文密钥）</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-[13px] font-medium text-slate-800">认证方式</span>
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
                    <span className="text-[13px] font-medium text-slate-800">
                      服务端环境变量名（仅限大写字母、数字与下划线）*
                    </span>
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
                  <label className="block space-y-1 md:col-span-2">
                    <span className="text-[13px] font-medium text-slate-800">自定义请求头名称</span>
                    <input
                      type="text"
                      value={form.authHeaderName}
                      onChange={(e) => setForm({ ...form, authHeaderName: e.target.value })}
                      placeholder="例如：X-API-Key 或 X-OA-App-Key"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </label>
                )}
              </div>
            </div>

            {/* Parameters Definition */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-900">输入参数定义</span>
                <button
                  type="button"
                  onClick={() =>
                    setForm({
                      ...form,
                      queryParams: [
                        ...form.queryParams,
                        { key: `param_${form.queryParams.length + 1}`, label: '', required: false, placeholder: '' },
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
                      value={p.key}
                      onChange={(e) => {
                        const next = form.queryParams.map((item, i) =>
                          i === idx ? { ...item, key: e.target.value } : item
                        );
                        setForm({ ...form, queryParams: next });
                      }}
                      placeholder="占位符键名"
                      className="col-span-3 px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-md"
                    />
                    <input
                      type="text"
                      value={p.label}
                      onChange={(e) => {
                        const next = form.queryParams.map((item, i) =>
                          i === idx ? { ...item, label: e.target.value } : item
                        );
                        setForm({ ...form, queryParams: next });
                      }}
                      placeholder="中文名称"
                      className="col-span-4 px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-md"
                    />
                    <input
                      type="text"
                      value={p.placeholder || ''}
                      onChange={(e) => {
                        const next = form.queryParams.map((item, i) =>
                          i === idx ? { ...item, placeholder: e.target.value } : item
                        );
                        setForm({ ...form, queryParams: next });
                      }}
                      placeholder="填写提示"
                      className="col-span-3 px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-md"
                    />
                    <label className="col-span-1 inline-flex items-center justify-center gap-1 text-[13px] text-slate-600">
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
                  请求体 JSON 模板（支持 {'{{参数键名}}'} 替换）
                </span>
                <textarea
                  rows={4}
                  value={form.bodyTemplate}
                  onChange={(e) => setForm({ ...form, bodyTemplate: e.target.value })}
                  placeholder='{"orderNo": "{{orderNo}}"}'
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </label>
            )}

            <label className="block space-y-1">
              <span className="text-[13px] font-medium text-slate-800">
                返回 JSON 字段提取路径（每行一条点分路径，如 data.payableBalance）
              </span>
              <textarea
                rows={3}
                value={form.responseExtractPathsText}
                onChange={(e) => setForm({ ...form, responseExtractPathsText: e.target.value })}
                placeholder={'data.status\ndata.payableBalance\ndata.overdueDays'}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </label>

            {form.actionKind === 'write_action' && (
              <div className="flex items-start gap-2.5 p-3.5 rounded-md border border-amber-200 bg-amber-50 text-[13px] text-amber-900">
                <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  受控写入动作默认永久开启「强制人工审批」：在智能体自主规划与只读技能执行时将被自动拦截并仅记录审批请求，严禁静默写回外部系统。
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
              <span>保存后立即启用并允许业务技能绑定</span>
            </label>
          </div>

          <div className="px-6 py-4 bg-slate-50 flex items-center justify-end gap-2.5 sticky bottom-0 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setEditorOpen(false)}
              className="px-4 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busyKey === 'save-action'}
              className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors disabled:opacity-50"
            >
              {busyKey === 'save-action' ? '保存中...' : form.id ? '保存模板配置' : '创建查询/动作模板'}
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* Live Probe Sandbox Drawer */}
      <NativeDialog
        open={Boolean(probeTemplate)}
        onClose={() => setProbeTemplate(null)}
        variant="drawer-right"
        closedBy="any"
        ariaLabel="连接器模板联调测试"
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
                        {p.label}（{p.key}）{p.required ? ' *' : ''}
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
                  <p className="text-[13px] text-slate-600">该模板无需输入参数，可直接发起联调探测。</p>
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
                      本模板属于「受控写入动作」。默认勾选前将验证拦截状态；仅当您确认目标为测试环境且同意发起真实写入请求时再勾选此项。
                    </span>
                  </label>
                )}

                <button
                  type="submit"
                  disabled={busyKey === 'probe-run'}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors disabled:opacity-50"
                >
                  <Play className="w-4 h-4" />
                  <span>{busyKey === 'probe-run' ? '联调请求中...' : '立即执行联调探测'}</span>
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
                        <div className="font-semibold text-slate-800 mb-1">联调结论</div>
                        <p className="text-slate-700 leading-relaxed">{probeResult.message}</p>
                      </div>
                      {probeResult.resolvedUrl && (
                        <div>
                          <div className="font-semibold text-slate-800 mb-1">实际解析目标地址</div>
                          <div className="text-slate-600 break-all">{probeResult.resolvedUrl}</div>
                        </div>
                      )}
                      {Object.keys(probeResult.extractedFields || {}).length > 0 && (
                        <div>
                          <div className="font-semibold text-slate-800 mb-1">结构化提取字段</div>
                          <pre className="p-3 bg-slate-50 border border-slate-200 rounded-md text-[13px] text-slate-700 overflow-x-auto whitespace-pre-wrap break-words">
                            {JSON.stringify(probeResult.extractedFields, null, 2)}
                          </pre>
                        </div>
                      )}
                      {probeResult.rawPreview && (
                        <div>
                          <div className="font-semibold text-slate-800 mb-1">原始响应预览</div>
                          <pre className="p-3 bg-slate-50 border border-slate-200 rounded-md text-[13px] text-slate-700 overflow-x-auto whitespace-pre-wrap break-words max-h-64 overflow-y-auto">
                            {probeResult.rawPreview}
                          </pre>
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
