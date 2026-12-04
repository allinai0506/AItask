import { Edit3, Play, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import {
  ConnectorActionAuthMode, ConnectorActionHttpMethod, ConnectorActionKind,
  ConnectorActionTemplate, ConnectorActionTestResult, CustomSkillInputField, Source,
} from '../../types/domain';
import { NativeDialog } from '../shared/NativeDialog';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, Field, inputCls, selectCls } from '../shared/ui';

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
  id: null, connectorId, slug: '', displayName: '', description: '', actionKind: 'read_query',
  httpMethod: 'GET', pathTemplate: '/api/v1/records?keyword={{query}}', authMode: 'bearer_env',
  authEnvVar: '', authHeaderName: 'X-API-Key',
  queryParams: [{ key: 'query', label: '查询关键词', required: true, placeholder: '输入单据号或关键词' }],
  bodyTemplate: '', responseExtractPathsText: 'data.status\ndata.amount', timeoutMs: 8000,
  requiresHumanApproval: false, enabled: true,
});

export function ConnectorActionTemplatesPanel({
  canManage, sources, templates, onRefresh, onSuccess, onError, onNavigateChannels, onNavigateSkills,
}: ConnectorActionTemplatesPanelProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [form, setForm] = useState<ActionForm>(() => makeEmptyForm(sources[0]?.id || ''));
  const [probeTpl, setProbeTpl] = useState<ConnectorActionTemplate | null>(null);
  const [probeParams, setProbeParams] = useState<Record<string, string>>({});
  const [confirmWrite, setConfirmWrite] = useState(false);
  const [probeResult, setProbeResult] = useState<ConnectorActionTestResult | null>(null);

  const openEdit = (tpl?: ConnectorActionTemplate) => {
    if (!tpl) {
      setForm(makeEmptyForm(sources[0]?.id || ''));
    } else {
      setForm({
        id: tpl.id, connectorId: tpl.connectorId, slug: tpl.slug, displayName: tpl.displayName,
        description: tpl.description, actionKind: tpl.actionKind, httpMethod: tpl.httpMethod,
        pathTemplate: tpl.pathTemplate, authMode: tpl.authMode, authEnvVar: tpl.authEnvVar,
        authHeaderName: tpl.authHeaderName || 'X-API-Key',
        queryParams: tpl.queryParams.length ? tpl.queryParams : [{ key: 'query', label: '查询参数', required: false, placeholder: '' }],
        bodyTemplate: tpl.bodyTemplate, responseExtractPathsText: tpl.responseExtractPaths.join('\n'),
        timeoutMs: tpl.timeoutMs, requiresHumanApproval: tpl.requiresHumanApproval, enabled: tpl.enabled,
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
        connectorId: form.connectorId, slug: form.slug.trim() || undefined,
        displayName: form.displayName.trim(), description: form.description.trim(),
        actionKind: form.actionKind, httpMethod: form.httpMethod, pathTemplate: form.pathTemplate.trim(),
        authMode: form.authMode, authEnvVar: form.authMode === 'none' ? '' : form.authEnvVar.trim(),
        authHeaderName: form.authMode === 'api_key_header_env' ? form.authHeaderName.trim() : '',
        queryParams: form.queryParams.filter((p) => p.key.trim() && p.label.trim()),
        bodyTemplate: form.httpMethod === 'GET' ? '' : form.bodyTemplate.trim(),
        responseExtractPaths: form.responseExtractPathsText.split(/[\n,，]+/).map((s) => s.trim()).filter(Boolean),
        timeoutMs: Number(form.timeoutMs) || 8000,
        requiresHumanApproval: form.actionKind === 'write_action' ? true : form.requiresHumanApproval,
        enabled: form.enabled,
      };
      if (form.id) {
        const u = await apiRequest<ConnectorActionTemplate>(`/admin/platform/action-templates/${form.id}`, { method: 'PATCH', body: payload });
        onSuccess(`已保存「${u.displayName}」`);
      } else {
        const c = await apiRequest<ConnectorActionTemplate>('/admin/platform/action-templates', { method: 'POST', body: payload });
        onSuccess(`已创建「${c.displayName}」`);
      }
      setEditorOpen(false);
      await onRefresh();
    } catch (err) { onError(err); } finally { setBusyKey(null); }
  };

  const handleToggle = async (tpl: ConnectorActionTemplate) => {
    if (!canManage) return;
    setBusyKey(`toggle-${tpl.id}`);
    try {
      await apiRequest(`/admin/platform/action-templates/${tpl.id}`, { method: 'PATCH', body: { enabled: !tpl.enabled } });
      await onRefresh();
      onSuccess(`已${tpl.enabled ? '停用' : '启用'}「${tpl.displayName}」`);
    } catch (err) { onError(err); } finally { setBusyKey(null); }
  };

  const handleDelete = async (tpl: ConnectorActionTemplate) => {
    if (!canManage) return;
    setBusyKey(`del-${tpl.id}`);
    try {
      await apiRequest(`/admin/platform/action-templates/${tpl.id}`, { method: 'DELETE' });
      await onRefresh();
      onSuccess(`已删除「${tpl.displayName}」`);
    } catch (err) { onError(err); } finally { setBusyKey(null); }
  };

  const handleRunProbe = async (e: FormEvent) => {
    e.preventDefault();
    if (!probeTpl || !canManage) return;
    setBusyKey('probe');
    try {
      const res = await apiRequest<ConnectorActionTestResult>(`/admin/platform/action-templates/${probeTpl.id}/test`, {
        method: 'POST', body: { params: probeParams, confirmWriteExecution: confirmWrite },
      });
      setProbeResult(res);
      await onRefresh();
    } catch (err) {
      onError(new Error(err instanceof ApiRequestError || err instanceof Error ? err.message : '联调失败'));
    } finally { setBusyKey(null); }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm text-slate-600">
          配置外部 ERP / OA 实时取数或受控写入接口模板，供业务技能与智能体调用（写入动作强制人工审批）。
        </div>
        <div className="flex items-center gap-2">
          {onNavigateChannels && <button type="button" onClick={onNavigateChannels} className={btnSecondary}>查看连接器</button>}
          {onNavigateSkills && <button type="button" onClick={onNavigateSkills} className={btnSecondary}>技能绑定</button>}
          {canManage && <button type="button" onClick={() => openEdit()} className={btnPrimary}><Plus className="w-4 h-4" /> 新建动作模板</button>}
        </div>
      </div>

      {templates.length === 0 ? (
        <EmptyBox title="暂无连接器动作模板" desc="可新建只读查询或受控写入模板，统一走安全白名单与环境变量鉴权。" />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {templates.map((tpl) => {
            const src = sources.find((s) => s.id === tpl.connectorId);
            return (
              <Card key={tpl.id} className="p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono font-semibold text-blue-700">{tpl.httpMethod}</span>
                      <span>{src?.name || tpl.connectorId}</span>
                      <span>· {tpl.actionKind === 'write_action' ? '受控写入' : '只读查询'}</span>
                    </div>
                    <div className="text-sm font-semibold text-slate-900 mt-0.5">{tpl.displayName}</div>
                  </div>
                  <span className={`text-xs font-medium ${tpl.enabled ? 'text-emerald-700' : 'text-slate-400'}`}>
                    {tpl.enabled ? '已启用' : '已停用'}
                  </span>
                </div>
                <p className="text-xs text-slate-600">{tpl.description}</p>
                <div className="text-[11px] font-mono text-slate-500 truncate bg-slate-50 px-2 py-1 rounded">{tpl.pathTemplate}</div>
                {canManage && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setProbeTpl(tpl); setProbeResult(null); setConfirmWrite(false);
                        setProbeParams(Object.fromEntries(tpl.queryParams.map((p) => [p.key, ''])));
                      }}
                      className={btnSecondary}
                    >
                      <Play className="w-3.5 h-3.5" /> 联调测试
                    </button>
                    <button type="button" onClick={() => openEdit(tpl)} className={btnSecondary}><Edit3 className="w-3.5 h-3.5" /> 编辑</button>
                    <button type="button" disabled={busyKey === `toggle-${tpl.id}`} onClick={() => void handleToggle(tpl)} className={btnSecondary}>
                      {tpl.enabled ? '停用' : '启用'}
                    </button>
                    <button type="button" disabled={busyKey === `del-${tpl.id}`} onClick={() => void handleDelete(tpl)} className={btnDanger}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      <NativeDialog open={editorOpen} onClose={() => setEditorOpen(false)} title={form.id ? '编辑连接器动作模板' : '新建连接器动作模板'} maxWidthClass="max-w-xl">
        <form onSubmit={handleSave} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="所属连接器 *">
              <select value={form.connectorId} onChange={(e) => setForm({ ...form, connectorId: e.target.value })} className={selectCls + ' w-full'} required>
                {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="动作名称 *"><input value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} className={inputCls} required /></Field>
            <Field label="动作类型">
              <select value={form.actionKind} onChange={(e) => setForm({ ...form, actionKind: e.target.value as ConnectorActionKind })} className={selectCls + ' w-full'}>
                <option value="read_query">只读查询 (read_query)</option>
                <option value="write_action">受控写入 (write_action · 强制审批)</option>
              </select>
            </Field>
            <Field label="HTTP 方法">
              <select value={form.httpMethod} onChange={(e) => setForm({ ...form, httpMethod: e.target.value as ConnectorActionHttpMethod })} className={selectCls + ' w-full'}>
                {(['GET', 'POST', 'PUT', 'PATCH'] as ConnectorActionHttpMethod[]).map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </Field>
          </div>
          <Field label="业务说明 *"><input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className={inputCls} required /></Field>
          <Field label="请求路径模板 *"><input value={form.pathTemplate} onChange={(e) => setForm({ ...form, pathTemplate: e.target.value })} className={inputCls + ' font-mono'} required /></Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="鉴权方式">
              <select value={form.authMode} onChange={(e) => setForm({ ...form, authMode: e.target.value as ConnectorActionAuthMode })} className={selectCls + ' w-full'}>
                <option value="bearer_env">Bearer 环境变量</option>
                <option value="api_key_header_env">自定义 Header 密钥</option>
                <option value="basic_env">Basic 认证</option>
                <option value="none">无鉴权</option>
              </select>
            </Field>
            {form.authMode !== 'none' && (
              <Field label="服务端凭据环境变量名"><input value={form.authEnvVar} onChange={(e) => setForm({ ...form, authEnvVar: e.target.value })} placeholder="例如 KINGDEE_API_TOKEN" className={inputCls + ' font-mono'} /></Field>
            )}
          </div>
          {form.httpMethod !== 'GET' && (
            <Field label="请求体 JSON 模板"><textarea rows={3} value={form.bodyTemplate} onChange={(e) => setForm({ ...form, bodyTemplate: e.target.value })} className={inputCls + ' font-mono text-xs'} /></Field>
          )}
          <Field label="响应字段提取路径（每行一条）"><textarea rows={2} value={form.responseExtractPathsText} onChange={(e) => setForm({ ...form, responseExtractPathsText: e.target.value })} className={inputCls + ' font-mono text-xs'} /></Field>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setEditorOpen(false)} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busyKey === 'save'} className={btnPrimary}>保存模板</button>
          </div>
        </form>
      </NativeDialog>

      <NativeDialog open={Boolean(probeTpl)} onClose={() => setProbeTpl(null)} title={`联调测试：${probeTpl?.displayName || ''}`} maxWidthClass="max-w-lg">
        {probeTpl && (
          <form onSubmit={handleRunProbe} className="space-y-3">
            {probeTpl.queryParams.map((p) => (
              <Field key={p.key} label={`${p.label} (${p.key})`}>
                <input value={probeParams[p.key] || ''} onChange={(e) => setProbeParams({ ...probeParams, [p.key]: e.target.value })} placeholder={p.placeholder} className={inputCls} required={p.required} />
              </Field>
            ))}
            {probeTpl.actionKind === 'write_action' && (
              <label className="flex items-center gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2.5">
                <input type="checkbox" checked={confirmWrite} onChange={(e) => setConfirmWrite(e.target.checked)} />
                <ShieldAlert className="w-4 h-4 shrink-0" /> 确认执行受控写入联调测试
              </label>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setProbeTpl(null)} className={btnSecondary}>关闭</button>
              <button type="submit" disabled={busyKey === 'probe'} className={btnPrimary}><Play className="w-4 h-4" /> 发送测试请求</button>
            </div>
            {probeResult && (
              <pre className="text-[13px] bg-[#08204D] text-[#EEF4FB] border border-[#174A8D]/40 p-3 rounded-lg overflow-auto max-h-56">{JSON.stringify(probeResult, null, 2)}</pre>
            )}
          </form>
        )}
      </NativeDialog>
    </div>
  );
}
