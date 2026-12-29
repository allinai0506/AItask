import { ArrowLeft, RefreshCw, Save, Send, Trash2 } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { ConnectorActionTemplate, ConnectorProtocol, FieldMapping, Source } from '../../types/domain';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, Field, inputCls, selectCls } from '../shared/ui';
import { ConnectorActionTemplatesPanel } from './ConnectorActionTemplatesPanel';
import { TencentMeetingConfigPanel } from './TencentMeetingConfigPanel';
import { WeaverOaConfigPanel } from './WeaverOaConfigPanel';
import { E9ImplementationWorkbenchPanel } from './E9ImplementationWorkbenchPanel';

const PROTOCOLS: ConnectorProtocol[] = [
  'REST API',
  'Web Service (SOAP)',
  'JDBC',
  '非侵入式 UI 适配',
  'Webhook',
  '文件上传',
];

type DetailSection = 'auth' | 'workbench' | 'actions' | 'mapping';

export function resolveNativeAdapter(source: Source): 'weaver_oa' | 'tencent_meeting' | null {
  if (
    source.id.includes('weaver') ||
    source.name.includes('泛微') ||
    source.vendor.includes('泛微')
  ) {
    return 'weaver_oa';
  }
  if (
    source.id.includes('meeting') ||
    source.name.includes('腾讯会议') ||
    source.vendor.includes('腾讯会议')
  ) {
    return 'tencent_meeting';
  }
  return null;
}

export interface ConnectorDetailWorkspaceProps {
  source: Source;
  allSources: Source[];
  actionTemplates: ConnectorActionTemplate[];
  canManageAdmin: boolean;
  canManageConnector?: boolean;
  onBack: () => void;
  onRefreshTemplates: () => Promise<void>;
  onSuccess?: (message: string) => void;
  onError?: (err: unknown) => void;
}

export function ConnectorDetailWorkspace({
  source,
  allSources,
  actionTemplates,
  canManageAdmin,
  canManageConnector: canManageConnectorProp,
  onBack,
  onRefreshTemplates,
  onSuccess,
  onError,
}: ConnectorDetailWorkspaceProps) {
  const {
    permissions,
    busyAction,
    triggerConnectorSync,
    updateConnectorConfig,
    deleteConnector,
    testConnectorMapping,
    ingestConnectorWebhook,
    showToast,
  } = useAppStore();

  const canManageConnector = canManageConnectorProp ?? permissions.includes('connector:manage');
  const canConfigureConnector = canManageAdmin || canManageConnector;
  const nativeAdapter = resolveNativeAdapter(source);
  const scopedTemplates = actionTemplates.filter((t) => t.connectorId === source.id);

  const [section, setSection] = useState<DetailSection>('auth');
  const workbenchLeaveGuardRef = useRef<((proceed: () => void, label?: string) => void) | null>(null);
  const handleLeaveGuardReady = useCallback((guard: ((proceed: () => void, label?: string) => void) | null) => {
    workbenchLeaveGuardRef.current = guard;
  }, []);
  const guardLeaveWorkbench = useCallback((proceed: () => void, label: string) => {
    if (section === 'workbench' && workbenchLeaveGuardRef.current) {
      workbenchLeaveGuardRef.current(proceed, label);
      return;
    }
    proceed();
  }, [section]);
  const [endpoint, setEndpoint] = useState(source.endpoint);
  const [protocol, setProtocol] = useState<ConnectorProtocol>(source.protocol || 'REST API');
  const [syncIntervalMinutes, setSyncIntervalMinutes] = useState(source.syncIntervalMinutes || 15);
  const [supportsWriteback, setSupportsWriteback] = useState(Boolean(source.supportsWriteback));
  const [mappings, setMappings] = useState<FieldMapping[]>(source.fieldMappings || []);
  const [webhookSample, setWebhookSample] = useState(
    '{"title":"外部系统待办","summary":"来自外部系统推送的业务事件"}'
  );

  useEffect(() => {
    setEndpoint(source.endpoint);
    setProtocol(source.protocol || 'REST API');
    setSyncIntervalMinutes(source.syncIntervalMinutes || 15);
    setSupportsWriteback(Boolean(source.supportsWriteback));
    setMappings(source.fieldMappings || []);
  }, [source]);

  const notifySuccess = (msg: string) => {
    if (onSuccess) onSuccess(msg);
    else showToast(msg, 'success');
  };

  const notifyError = (err: unknown) => {
    if (onError) onError(err);
    else showToast(err instanceof Error ? err.message : '操作失败', 'warning');
  };

  const handleSaveGenericConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManageConnector) return;
    await updateConnectorConfig(source.id, {
      endpoint: endpoint.trim(),
      protocol,
      syncIntervalMinutes: Number(syncIntervalMinutes) || 15,
      supportsWriteback,
    });
    notifySuccess(`已保存「${source.name}」连接参数`);
  };

  const handleDeleteCustom = async () => {
    if (!canManageConnector || !source.id.startsWith('src-custom-')) return;
    await deleteConnector(source.id);
    onBack();
  };

  return (
    <div className="space-y-4">
      <Card className="overflow-hidden">
        <div className="px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <button
                type="button"
                onClick={() => guardLeaveWorkbench(onBack, '返回外部系统列表')}
                className="inline-flex items-center gap-1 font-medium text-[#21569E] hover:text-[#0D306F] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                外部系统
              </button>
              <span aria-hidden="true" className="text-[#B8D0EC]">/</span>
              <h3 className="text-[15px] font-semibold text-[#0D306F] truncate">{source.name}</h3>
            </div>
            <div className="text-xs text-[#697D9B] tabular-nums">
              <span>{nativeAdapter ? '原生深度适配' : '标准连接器'}</span>
              <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
              <span>{source.protocol}</span>
              <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
              <span>{source.connectionStatus}</span>
              <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
              <span>动作模板 {scopedTemplates.length} 个</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void triggerConnectorSync(source.id)}
              className={btnSecondary}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              同步拉取
            </button>
            {canManageConnector && source.id.startsWith('src-custom-') && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleDeleteCustom()}
                className={btnDanger}
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除连接器
              </button>
            )}
          </div>
        </div>

        <div
          aria-label={`${source.name} 详情视图切换`}
          className="px-4 py-2 bg-[#F4F7FB] border-t border-[#DCE5F2] flex flex-wrap items-center gap-1.5"
        >
          {(
            [
              { id: 'auth' as const, label: '连接与鉴权' },
              ...(nativeAdapter === 'weaver_oa' ? [{ id: 'workbench' as const, label: '实施工作台' }] : []),
              { id: 'actions' as const, label: '动作模板', count: scopedTemplates.length },
              { id: 'mapping' as const, label: '字段映射与联调', count: mappings.length },
            ] as const
          ).map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id === section) return;
                  guardLeaveWorkbench(() => setSection(item.id), `切换到「${item.label}」`);
                }}
                className={`px-3 py-1.5 rounded-md text-[13px] transition-colors whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                  active
                    ? 'bg-white text-[#0D306F] font-semibold border border-[#C6D8EE] shadow-2xs'
                    : 'text-[#465B78] font-medium border border-transparent hover:text-[#0F2544] hover:bg-white/60'
                }`}
              >
                {item.label}
                {'count' in item && item.count !== undefined ? ` (${item.count})` : ''}
              </button>
            );
          })}
        </div>
      </Card>

      {section === 'auth' && nativeAdapter === 'weaver_oa' && (
        <WeaverOaConfigPanel
          canManage={canConfigureConnector}
          onSuccess={notifySuccess}
          onError={notifyError}
          onNavigateActionTemplates={() => setSection('actions')}
        />
      )}

      {section === 'workbench' && nativeAdapter === 'weaver_oa' && (
        <E9ImplementationWorkbenchPanel
          canManage={canConfigureConnector}
          onSuccess={notifySuccess}
          onError={notifyError}
          onLeaveGuardReady={handleLeaveGuardReady}
        />
      )}

      {section === 'auth' && nativeAdapter === 'tencent_meeting' && (
        <TencentMeetingConfigPanel
          canManage={canConfigureConnector}
          onSuccess={notifySuccess}
          onError={notifyError}
        />
      )}

      {section === 'auth' && !nativeAdapter && (
        <Card className="p-4 space-y-4">
          <div className="space-y-1">
            <div className="text-sm font-semibold text-[#0D306F]">基础连接参数与网关地址</div>
            <p className="text-[13px] text-[#465B78]">
              凭据密钥仅从服务端环境变量读取（严格 Fail-Closed，未配凭据绝不伪造成功）；在此可维护该系统的网关端点与同步周期。
            </p>
          </div>
          <form onSubmit={(e) => void handleSaveGenericConfig(e)} className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Field label="系统端点 URL">
              <input
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                disabled={!canManageConnector}
                className={`${inputCls} font-mono`}
                required
              />
            </Field>
            <Field label="接入协议">
              <select
                value={protocol}
                onChange={(e) => setProtocol(e.target.value as ConnectorProtocol)}
                disabled={!canManageConnector}
                className={`${selectCls} w-full`}
              >
                {PROTOCOLS.map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </Field>
            <Field label="轮询同步周期（分钟）">
              <input
                type="number"
                min={1}
                max={1440}
                value={syncIntervalMinutes}
                onChange={(e) => setSyncIntervalMinutes(Number(e.target.value) || 15)}
                disabled={!canManageConnector}
                className={inputCls}
              />
            </Field>
            <Field label="双向写回能力">
              <label className="inline-flex items-center gap-2 pt-2 text-[13px] text-[#0F2544] cursor-pointer">
                <input
                  type="checkbox"
                  checked={supportsWriteback}
                  onChange={(e) => setSupportsWriteback(e.target.checked)}
                  disabled={!canManageConnector}
                  className="rounded border-[#B8D0EC]"
                />
                允许经人工审批后向该系统写回状态
              </label>
            </Field>
            {canManageConnector && (
              <div className="md:col-span-2 flex justify-end pt-1">
                <button type="submit" disabled={busyAction !== null} className={btnPrimary}>
                  <Save className="w-3.5 h-3.5" />
                  保存连接配置
                </button>
              </div>
            )}
          </form>
        </Card>
      )}

      {section === 'actions' && (
        <ConnectorActionTemplatesPanel
          canManage={canManageAdmin}
          sources={allSources}
          templates={actionTemplates}
          lockedConnectorId={source.id}
          onRefresh={onRefreshTemplates}
          onSuccess={notifySuccess}
          onError={notifyError}
        />
      )}

      {section === 'mapping' && (
        <div className="space-y-4">
          <Card className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-[#0D306F]">入站字段映射规则（{mappings.length}）</div>
                <div className="text-xs text-[#465B78] mt-0.5">
                  定义「{source.name}」推送到本系统的原始 JSON 字段如何转换为标准任务字段。
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void testConnectorMapping(source.id, { title: '测试单据', priority: 'high' })}
                  className={btnSecondary}
                >
                  测试映射
                </button>
                {canManageConnector && (
                  <button
                    type="button"
                    onClick={() => void updateConnectorConfig(source.id, { fieldMappings: mappings })}
                    className={btnPrimary}
                  >
                    保存映射
                  </button>
                )}
              </div>
            </div>
            {mappings.length === 0 ? (
              <EmptyBox title="暂无字段映射规则" />
            ) : (
              <div className="divide-y divide-[#DCE5F2] text-[13px]">
                {mappings.map((m, idx) => (
                  <div key={idx} className="py-2.5 flex items-center justify-between gap-2">
                    <span className="font-mono text-[#0F2544]">
                      {m.externalField} <span className="text-[#697D9B]">→</span> <strong>{m.internalField}</strong>
                    </span>
                    <span className="text-xs text-[#697D9B]">
                      {m.transformRule}
                      {m.required ? ' · 必填' : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card className="p-4 space-y-2.5">
            <div className="text-sm font-semibold text-[#0D306F]">Webhook 事件入站联调（{source.name}）</div>
            <p className="text-xs text-[#465B78]">
              发送一段 JSON 测试报文至当前连接器的入站接收接口，验证字段映射与收件箱落库效果。
            </p>
            <textarea
              rows={3}
              value={webhookSample}
              onChange={(e) => setWebhookSample(e.target.value)}
              className={`${inputCls} font-mono`}
            />
            <div>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => {
                  try {
                    const parsed = JSON.parse(webhookSample) as Record<string, unknown>;
                    void ingestConnectorWebhook(source.id, parsed);
                  } catch {
                    showToast('请输入合法 JSON', 'warning');
                  }
                }}
                className={btnSecondary}
              >
                <Send className="w-3.5 h-3.5" />
                模拟入站推送
              </button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
