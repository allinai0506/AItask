import {
  CheckCircle2,
  Download,
  Edit3,
  KeyRound,
  Layers,
  Play,
  Plus,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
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
import {
  btnDanger,
  btnPrimary,
  btnSecondary,
  Card,
  EmptyBox,
  Field,
  inputCls,
  selectCls,
} from '../shared/ui';

interface PresetActionTemplateItem {
  slug: string;
  preferredConnectorId: string;
  connectorHint: string;
  scenario: string;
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
  responseExtractPaths: string[];
  timeoutMs: number;
  installed: boolean;
  envVarConfigured: boolean;
}

interface ConnectorActionTemplatesPanelProps {
  canManage: boolean;
  sources: Source[];
  templates: ConnectorActionTemplate[];
  lockedConnectorId?: string;
  onRefresh: () => Promise<void>;
  onSuccess: (message: string) => void;
  onError: (err: unknown) => void;
}

interface ActionForm {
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

const makeEmptyForm = (connectorId: string): ActionForm => ({
  id: null,
  connectorId,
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
    { key: 'query', label: '查询关键词', required: true, placeholder: '输入单据号或关键词' },
  ],
  bodyTemplate: '',
  responseExtractPathsText: 'data.status\ndata.amount',
  timeoutMs: 8000,
  requiresHumanApproval: false,
  enabled: true,
});

export function ConnectorActionTemplatesPanel({
  canManage,
  sources,
  templates,
  lockedConnectorId,
  onRefresh,
  onSuccess,
  onError,
}: ConnectorActionTemplatesPanelProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [presets, setPresets] = useState<PresetActionTemplateItem[]>([]);
  const [connectorFilter, setConnectorFilter] = useState<string>(lockedConnectorId || 'all');
  const activeConnectorFilter = lockedConnectorId || connectorFilter;
  const scopedTemplates =
    activeConnectorFilter === 'all'
      ? templates
      : templates.filter((t) => t.connectorId === activeConnectorFilter);
  const scopedPresets =
    activeConnectorFilter === 'all'
      ? presets
      : presets.filter((p) => p.preferredConnectorId === activeConnectorFilter);
  const [showPresetLibrary, setShowPresetLibrary] = useState(() => scopedTemplates.length === 0);
  const [editorOpen, setEditorOpen] = useState(false);
  const [form, setForm] = useState<ActionForm>(() =>
    makeEmptyForm(lockedConnectorId || sources[0]?.id || '')
  );
  const [probeTpl, setProbeTpl] = useState<ConnectorActionTemplate | null>(null);
  const [probeParams, setProbeParams] = useState<Record<string, string>>({});
  const [confirmWrite, setConfirmWrite] = useState(false);
  const [probeResult, setProbeResult] = useState<ConnectorActionTestResult | null>(null);

  const loadPresets = useCallback(async () => {
    try {
      const res = await apiRequest<{ presets?: PresetActionTemplateItem[] }>(
        '/admin/platform/action-templates/presets'
      );
      setPresets(Array.isArray(res.presets) ? res.presets : []);
    } catch {
      setPresets([]);
    }
  }, []);

  useEffect(() => {
    void loadPresets();
  }, [loadPresets, templates.length]);

  const uninstalledPresets = scopedPresets.filter((p) => !p.installed);
  const uninstalledCount = uninstalledPresets.length;
  const lockedSource = lockedConnectorId
    ? sources.find((s) => s.id === lockedConnectorId)
    : undefined;

  const handleInstallPresets = async (slugs?: string[], label?: string) => {
    if (!canManage) return;
    setBusyKey(slugs ? `preset-${slugs[0]}` : 'preset-all');
    try {
      const res = await apiRequest<{
        created: ConnectorActionTemplate[];
        skippedSlugs: string[];
      }>('/admin/platform/action-templates/presets', {
        method: 'POST',
        body: slugs ? { slugs } : {},
      });
      await onRefresh();
      await loadPresets();
      if (res.created.length > 0) {
        onSuccess(
          label
            ? `已导入预置模板「${label}」，可立即联调测试或到技能工厂绑定`
            : `已一键导入 ${res.created.length} 套预置企业动作模板（可直接联调测试或绑定至技能）`
        );
      } else {
        onSuccess('所选预置模板均已存在，无需重复导入');
      }
    } catch (err) {
      onError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const openEdit = (tpl?: ConnectorActionTemplate) => {
    if (!tpl) {
      const defaultConnId =
        lockedConnectorId ||
        (activeConnectorFilter !== 'all' ? activeConnectorFilter : sources[0]?.id || '');
      setForm(makeEmptyForm(defaultConnId));
    } else {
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
        authHeaderName:
          tpl.authHeaderName ||
          (tpl.authMode === 'query_param_env' ? 'key' : 'X-API-Key'),
        queryParams: tpl.queryParams.length
          ? tpl.queryParams
          : [{ key: 'query', label: '查询参数', required: false, placeholder: '' }],
        bodyTemplate: tpl.bodyTemplate,
        responseExtractPathsText: tpl.responseExtractPaths.join('\n'),
        timeoutMs: tpl.timeoutMs,
        requiresHumanApproval: tpl.requiresHumanApproval,
        enabled: tpl.enabled,
      });
    }
    setEditorOpen(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setBusyKey('save');
    try {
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
        authHeaderName:
          form.authMode === 'api_key_header_env' || form.authMode === 'query_param_env'
            ? form.authHeaderName.trim()
            : '',
        queryParams: form.queryParams.filter((p) => p.key.trim() && p.label.trim()),
        bodyTemplate: form.httpMethod === 'GET' ? '' : form.bodyTemplate.trim(),
        responseExtractPaths: form.responseExtractPathsText
          .split(/[\n,，]+/)
          .map((s) => s.trim())
          .filter(Boolean),
        timeoutMs: Number(form.timeoutMs) || 8000,
        requiresHumanApproval:
          form.actionKind === 'write_action' ? true : form.requiresHumanApproval,
        enabled: form.enabled,
      };
      if (form.id) {
        const u = await apiRequest<ConnectorActionTemplate>(
          `/admin/platform/action-templates/${form.id}`,
          { method: 'PATCH', body: payload }
        );
        onSuccess(`已保存「${u.displayName}」`);
      } else {
        const c = await apiRequest<ConnectorActionTemplate>('/admin/platform/action-templates', {
          method: 'POST',
          body: payload,
        });
        onSuccess(`已创建「${c.displayName}」`);
      }
      setEditorOpen(false);
      await onRefresh();
    } catch (err) {
      onError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggle = async (tpl: ConnectorActionTemplate) => {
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
    setBusyKey(`del-${tpl.id}`);
    try {
      await apiRequest(`/admin/platform/action-templates/${tpl.id}`, { method: 'DELETE' });
      await onRefresh();
      onSuccess(`已删除「${tpl.displayName}」`);
    } catch (err) {
      onError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunProbe = async (e: FormEvent) => {
    e.preventDefault();
    if (!probeTpl || !canManage) return;
    setBusyKey('probe');
    try {
      const res = await apiRequest<ConnectorActionTestResult>(
        `/admin/platform/action-templates/${probeTpl.id}/test`,
        {
          method: 'POST',
          body: { params: probeParams, confirmWriteExecution: confirmWrite },
        }
      );
      setProbeResult(res);
      await onRefresh();
    } catch (err) {
      onError(
        new Error(err instanceof ApiRequestError || err instanceof Error ? err.message : '联调失败')
      );
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <h3 className="text-base font-semibold text-[#0D306F]">
              {lockedSource
                ? `${lockedSource.name} · 动作模板（${scopedTemplates.length}）`
                : `AI 动作模板库（${scopedTemplates.length}）`}
            </h3>
            <p className="text-[13px] text-[#465B78] leading-relaxed">
              {lockedSource
                ? '将当前系统的 HTTP 接口封装为标准化只读查询或受控写入动作，供「企业技能工厂」绑定后由智能体自动调用。'
                : '跨系统统一管理可供 AI 智能体调用的外部接口模板：密钥仅引用服务端环境变量，所有写入动作强制人工审批。'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!lockedConnectorId && (
              <select
                aria-label="按外部系统筛选动作模板"
                value={connectorFilter}
                onChange={(e) => setConnectorFilter(e.target.value)}
                className={selectCls}
              >
                <option value="all">全部外部系统 ({templates.length})</option>
                {sources.map((s) => {
                  const cnt = templates.filter((t) => t.connectorId === s.id).length;
                  return (
                    <option key={s.id} value={s.id}>
                      {s.name} ({cnt})
                    </option>
                  );
                })}
              </select>
            )}
            {scopedPresets.length > 0 && (
              <button
                type="button"
                onClick={() => setShowPresetLibrary((v) => !v)}
                className={btnSecondary}
              >
                <Layers className="w-3.5 h-3.5 text-[#21569E]" />
                {showPresetLibrary ? '收起预置模板' : `预置模板 (${scopedPresets.length})`}
              </button>
            )}
            {canManage && (
              <button type="button" onClick={() => openEdit()} className={btnPrimary}>
                <Plus className="w-4 h-4" />
                新建动作模板
              </button>
            )}
          </div>
        </div>

        {!lockedConnectorId && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-[#DCE5F2] text-[13px]">
            <div className="p-3 rounded-lg bg-[#F4F7FB]">
              <div className="font-semibold text-[#0D306F]">1. 导入或编排接口模板</div>
              <p className="text-[#465B78] mt-0.5">
                可一键导入金蝶 / 用友 / SAP / 泛微 OA / 企微预置模板，或按实际网关路径自定义参数与字段提取路径。
              </p>
            </div>
            <div className="p-3 rounded-lg bg-[#F4F7FB]">
              <div className="font-semibold text-[#0D306F]">2. 环境变量鉴权与联调</div>
              <p className="text-[#465B78] mt-0.5">
                在服务端注入对应环境变量后点击「联调测试」发起真实请求；未配凭据时严格 Fail-Closed，绝不伪造数据。
              </p>
            </div>
            <div className="p-3 rounded-lg bg-[#F4F7FB]">
              <div className="font-semibold text-[#0D306F]">3. 绑定技能供智能体调度</div>
              <p className="text-[#465B78] mt-0.5">
                在「企业技能工厂」创建连接器取数技能并勾选模板，「目标自主智能体」排查时即自动实时取数并提取字段。
              </p>
            </div>
          </div>
        )}
      </Card>

      {showPresetLibrary && scopedPresets.length > 0 && (
        <Card className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#DCE5F2]">
            <div>
              <h4 className="text-sm font-semibold text-[#0D306F]">
                {lockedSource
                  ? `${lockedSource.name} 预置接口模板（${scopedPresets.length} 套）`
                  : `行业预置动作模板库（${scopedPresets.length} 套常用 ERP / OA / 协同接口）`}
              </h4>
              <p className="text-[13px] text-[#465B78] mt-0.5">
                导入后写入真实数据库，可按本公司网关地址与环境变量名直接修改、联调或绑定给智能体技能。
              </p>
            </div>
            {canManage && uninstalledCount > 0 && (
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() =>
                  void handleInstallPresets(
                    lockedConnectorId ? uninstalledPresets.map((p) => p.slug) : undefined
                  )
                }
                className={btnPrimary}
              >
                <Download className="w-4 h-4" />
                {busyKey === 'preset-all'
                  ? '正在导入...'
                  : `一键导入未装模板 (${uninstalledCount})`}
              </button>
            )}
          </div>

          <div className="divide-y divide-[#DCE5F2] text-[13px]">
            {scopedPresets.map((p) => (
              <div
                key={p.slug}
                className="py-3 flex flex-wrap items-start justify-between gap-3"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="font-semibold text-[#0F2544]">{p.displayName}</div>
                  <div className="text-[#697D9B] tabular-nums">
                    <span className="font-semibold text-[#21569E]">{p.httpMethod}</span>
                    <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                    <span>{p.connectorHint}</span>
                    <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                    <span className={p.actionKind === 'write_action' ? 'text-amber-700 font-medium' : ''}>
                      {p.actionKind === 'write_action' ? '受控写入（强制人工审批）' : '只读查询'}
                    </span>
                    <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                    <span>适用：{p.scenario}</span>
                  </div>
                  <p className="text-[#465B78] leading-relaxed">{p.description}</p>
                  <div className="text-[#697D9B] truncate">
                    路径：{p.pathTemplate}
                    {p.authEnvVar ? ` · 凭据变量：${p.authEnvVar}` : ''}
                  </div>
                </div>
                <div className="shrink-0 flex items-center gap-2">
                  {p.installed ? (
                    <span className="inline-flex items-center gap-1 text-[#0D9478] font-medium whitespace-nowrap">
                      <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                      已导入
                    </span>
                  ) : canManage ? (
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleInstallPresets([p.slug], p.displayName)}
                      className={btnSecondary}
                    >
                      <Download className="w-3.5 h-3.5 text-[#21569E]" />
                      {busyKey === `preset-${p.slug}` ? '导入中...' : '导入模板'}
                    </button>
                  ) : (
                    <span className="text-[#697D9B]">仅管理员可导入</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {scopedTemplates.length === 0 ? (
        <EmptyBox
          title={lockedSource ? `${lockedSource.name} 暂未配置动作模板` : '尚未配置连接器动作模板'}
          desc={
            lockedSource
              ? '可导入预置接口模板，或点击右上角「新建动作模板」为该系统封装自定义查询/审批接口。'
              : '可点击上方「预置模板」快速加载金蝶、用友、SAP、泛微 OA 与企微标准模板，或点击「新建动作模板」自定义接口。'
          }
          action={
            canManage && uninstalledCount > 0 ? (
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() =>
                  void handleInstallPresets(
                    lockedConnectorId ? uninstalledPresets.map((p) => p.slug) : undefined
                  )
                }
                className={btnPrimary}
              >
                <Download className="w-4 h-4" />
                一键导入 {uninstalledCount} 套预置模板
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {scopedTemplates.map((tpl) => {
            const src = sources.find((s) => s.id === tpl.connectorId);
            return (
              <Card key={tpl.id} className="p-4 space-y-2.5 text-[13px]">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[#697D9B] tabular-nums">
                      <span className="font-semibold text-[#21569E]">{tpl.httpMethod}</span>
                      <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                      <span>{src?.name || tpl.connectorName || tpl.connectorId}</span>
                      <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                      <span className={tpl.actionKind === 'write_action' ? 'text-amber-700 font-medium' : ''}>
                        {tpl.actionKind === 'write_action' ? '受控写入 · 强制审批' : '只读查询'}
                      </span>
                    </div>
                    <div className="text-sm font-semibold text-[#0F2544] mt-0.5">
                      {tpl.displayName}
                    </div>
                  </div>
                  <span
                    className={`font-medium whitespace-nowrap shrink-0 ${
                      tpl.enabled ? 'text-[#0D9478]' : 'text-[#697D9B]'
                    }`}
                  >
                    {tpl.enabled ? '已启用' : '已停用'}
                  </span>
                </div>

                <p className="text-[#465B78] leading-relaxed">{tpl.description}</p>

                <div className="bg-[#F4F7FB] border border-[#DCE5F2] px-2.5 py-1.5 rounded-lg text-[#0F2544] truncate">
                  {tpl.pathTemplate}
                </div>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[#697D9B] tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <KeyRound className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    {tpl.authMode === 'none' ? (
                      '无鉴权'
                    ) : tpl.authMode === 'weaver_e9_rsa_env' ? (
                      tpl.envVarConfigured ? (
                        <span className="text-[#0D9478] font-medium">
                          泛微 E9 RSA 握手已就绪
                        </span>
                      ) : (
                        <span className="text-amber-700">
                          待配泛微 E9 地址与 AppID
                        </span>
                      )
                    ) : tpl.envVarConfigured ? (
                      <span className="text-[#0D9478] font-medium">
                        {tpl.authEnvVar} 已就绪
                      </span>
                    ) : (
                      <span className="text-amber-700">
                        待配环境变量 {tpl.authEnvVar || '未指定'}
                      </span>
                    )}
                  </span>
                  <span aria-hidden="true" className="text-[#B8D0EC]">·</span>
                  <span>累计调用 {tpl.callCount} 次</span>
                  <span aria-hidden="true" className="text-[#B8D0EC]">·</span>
                  <span>最近：{tpl.lastStatus}</span>
                </div>

                {canManage && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#DCE5F2]">
                    <button
                      type="button"
                      onClick={() => {
                        setProbeTpl(tpl);
                        setProbeResult(null);
                        setConfirmWrite(false);
                        setProbeParams(
                          Object.fromEntries(tpl.queryParams.map((p) => [p.key, '']))
                        );
                      }}
                      className={btnSecondary}
                    >
                      <Play className="w-3.5 h-3.5 text-[#21569E]" />
                      联调测试
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(tpl)}
                      className={btnSecondary}
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      编辑
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === `toggle-${tpl.id}`}
                      onClick={() => void handleToggle(tpl)}
                      className={btnSecondary}
                    >
                      {tpl.enabled ? '停用' : '启用'}
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === `del-${tpl.id}`}
                      onClick={() => void handleDelete(tpl)}
                      className={btnDanger}
                      aria-label={`删除动作模板 ${tpl.displayName}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      <NativeDialog
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={form.id ? '编辑连接器动作模板' : '新建连接器动作模板'}
        maxWidthClass="max-w-xl"
        closedBy="closerequest"
      >
        <form onSubmit={handleSave} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="所属连接器 *">
              <select
                value={form.connectorId}
                onChange={(e) => setForm({ ...form, connectorId: e.target.value })}
                className={`${selectCls} w-full`}
                required
              >
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="动作名称 *">
              <input
                value={form.displayName}
                onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                className={inputCls}
                required
              />
            </Field>
            <Field label="动作类型">
              <select
                value={form.actionKind}
                onChange={(e) =>
                  setForm({ ...form, actionKind: e.target.value as ConnectorActionKind })
                }
                className={`${selectCls} w-full`}
              >
                <option value="read_query">只读查询 (read_query)</option>
                <option value="write_action">受控写入 (write_action · 强制审批)</option>
              </select>
            </Field>
            <Field label="HTTP 方法">
              <select
                value={form.httpMethod}
                onChange={(e) =>
                  setForm({ ...form, httpMethod: e.target.value as ConnectorActionHttpMethod })
                }
                className={`${selectCls} w-full`}
              >
                {(['GET', 'POST', 'PUT', 'PATCH'] as ConnectorActionHttpMethod[]).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="业务说明 *">
            <input
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className={inputCls}
              required
            />
          </Field>
          <Field label="请求路径模板 *" hint="支持 {{paramKey}} 占位符，路径可为相对路径或 https:// 完整地址">
            <input
              value={form.pathTemplate}
              onChange={(e) => setForm({ ...form, pathTemplate: e.target.value })}
              className={inputCls}
              required
            />
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="鉴权方式">
              <select
                value={form.authMode}
                onChange={(e) => {
                  const nextMode = e.target.value as ConnectorActionAuthMode;
                  const nextAuthHeaderName =
                    nextMode === 'query_param_env'
                      ? form.authHeaderName === 'X-API-Key' ||
                        form.authHeaderName === 'Authorization' ||
                        !form.authHeaderName
                        ? 'key'
                        : form.authHeaderName
                      : nextMode === 'api_key_header_env'
                        ? form.authHeaderName === 'key' ||
                          form.authHeaderName === 'Authorization' ||
                          !form.authHeaderName
                          ? 'X-API-Key'
                          : form.authHeaderName
                        : form.authHeaderName;
                  setForm({
                    ...form,
                    authMode: nextMode,
                    authHeaderName: nextAuthHeaderName,
                  });
                }}
                className={`${selectCls} w-full`}
              >
                <option value="bearer_env">Bearer 环境变量</option>
                <option value="api_key_header_env">自定义 Header 密钥</option>
                <option value="query_param_env">Query 参数密钥（如企微 key）</option>
                <option value="weaver_e9_rsa_env">泛微 E9 原生 RSA 自动握手（regist → applytoken）</option>
                <option value="basic_env">Basic 认证</option>
                <option value="none">无鉴权</option>
              </select>
            </Field>
            {form.authMode !== 'none' && form.authMode !== 'weaver_e9_rsa_env' && (
              <Field label="服务端凭据环境变量名" hint="仅填环境变量名，禁止填明文密钥">
                <input
                  value={form.authEnvVar}
                  onChange={(e) => setForm({ ...form, authEnvVar: e.target.value })}
                  placeholder={
                    form.authMode === 'query_param_env'
                      ? '例如 WECOM_BOT_KEY'
                      : '例如 KINGDEE_SESSION_ID'
                  }
                  className={inputCls}
                />
              </Field>
            )}
            {form.authMode === 'weaver_e9_rsa_env' && (
              <div className="p-2.5 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] text-[13px] text-[#465B78] self-end">
                自动复用「外部系统 → 泛微 OA → 连接与鉴权」的地址与 AppID，实时完成 RSA 握手并注入 appid/token/userid。
              </div>
            )}
          </div>
          {(form.authMode === 'api_key_header_env' || form.authMode === 'query_param_env') && (
            <Field
              label={form.authMode === 'query_param_env' ? 'Query 参数名' : '认证 Header 名称'}
              hint={
                form.authMode === 'query_param_env'
                  ? '请求发送时自动拼接到 URL Query，返回与日志自动脱敏为 ***'
                  : '如金蝶 kdservice-sessionid 或泛微 token'
              }
            >
              <input
                value={form.authHeaderName}
                onChange={(e) => setForm({ ...form, authHeaderName: e.target.value })}
                placeholder={
                  form.authMode === 'query_param_env'
                    ? '例如 key 或 access_token'
                    : '例如 kdservice-sessionid 或 token'
                }
                className={inputCls}
                required
              />
            </Field>
          )}
          {form.httpMethod !== 'GET' && (
            <Field label="请求体 JSON 模板">
              <textarea
                rows={3}
                value={form.bodyTemplate}
                onChange={(e) => setForm({ ...form, bodyTemplate: e.target.value })}
                className={inputCls}
              />
            </Field>
          )}
          <Field label="响应字段提取路径（每行一条）">
            <textarea
              rows={2}
              value={form.responseExtractPathsText}
              onChange={(e) => setForm({ ...form, responseExtractPathsText: e.target.value })}
              className={inputCls}
            />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setEditorOpen(false)}
              className={btnSecondary}
            >
              取消
            </button>
            <button type="submit" disabled={busyKey === 'save'} className={btnPrimary}>
              保存模板
            </button>
          </div>
        </form>
      </NativeDialog>

      <NativeDialog
        open={Boolean(probeTpl)}
        onClose={() => setProbeTpl(null)}
        title={`联调测试：${probeTpl?.displayName || ''}`}
        maxWidthClass="max-w-lg"
      >
        {probeTpl && (
          <form onSubmit={handleRunProbe} className="space-y-3">
            {probeTpl.queryParams.map((p) => (
              <Field key={p.key} label={`${p.label} (${p.key})`}>
                <input
                  value={probeParams[p.key] || ''}
                  onChange={(e) => setProbeParams({ ...probeParams, [p.key]: e.target.value })}
                  placeholder={p.placeholder}
                  className={inputCls}
                  required={p.required}
                />
              </Field>
            ))}
            {probeTpl.actionKind === 'write_action' && (
              <label className="flex items-center gap-2 text-[13px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmWrite}
                  onChange={(e) => setConfirmWrite(e.target.checked)}
                  className="h-4 w-4 accent-[#21569E]"
                />
                <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
                确认执行受控写入联调测试（不勾选将被治理策略自动拦截）
              </label>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setProbeTpl(null)}
                className={btnSecondary}
              >
                关闭
              </button>
              <button type="submit" disabled={busyKey === 'probe'} className={btnPrimary}>
                <Play className="w-4 h-4" />
                发送测试请求
              </button>
            </div>
            {probeResult && (
              <pre
                role="status"
                className="text-[13px] bg-[#08204D] text-[#EEF4FB] border border-[#174A8D]/40 p-3 rounded-lg overflow-auto max-h-56 whitespace-pre-wrap break-all tabular-nums"
              >
                {JSON.stringify(probeResult, null, 2)}
              </pre>
            )}
          </form>
        )}
      </NativeDialog>
    </div>
  );
}
