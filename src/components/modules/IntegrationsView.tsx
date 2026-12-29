import { ChevronRight, Play, Plug, Plus, RefreshCw, RotateCcw, Save, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  ConnectorActionTemplate,
  ConnectorProtocol,
  ConsistencyCheckReport,
  TransactionRecord,
  WorkflowDefinition,
} from '../../types/domain';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, Field, inputCls, SectionHeader, selectCls, TabStrip } from '../shared/ui';
import { ConnectorActionTemplatesPanel } from './ConnectorActionTemplatesPanel';
import { ConnectorDetailWorkspace, resolveNativeAdapter } from './ConnectorDetailWorkspace';
import { ConnectorOption, WorkflowCanvas } from './WorkflowCanvas';

export type IntegrationTab = 'connectors' | 'action_templates' | 'workflows' | 'transactions';
const PROTOCOLS: ConnectorProtocol[] = ['REST API', 'Web Service (SOAP)', 'JDBC', '非侵入式 UI 适配', 'Webhook', '文件上传'];

export interface IntegrationsViewProps {
  embedded?: boolean;
  controlledTab?: IntegrationTab;
  onTabChange?: (tab: IntegrationTab) => void;
  actionTemplates?: ConnectorActionTemplate[];
  onRefreshTemplates?: () => Promise<void>;
  detailConnectorId?: string | null;
  onDetailConnectorChange?: (id: string | null) => void;
  onSuccess?: (message: string) => void;
  onError?: (err: unknown) => void;
}

export function IntegrationsView({
  embedded = false,
  controlledTab,
  onTabChange,
  actionTemplates: propTemplates,
  onRefreshTemplates,
  detailConnectorId: controlledDetailId,
  onDetailConnectorChange,
  onSuccess,
  onError,
}: IntegrationsViewProps = {}) {
  const {
    sources,
    workflows,
    workflowRuns,
    transactions,
    permissions,
    busyAction,
    triggerConnectorSync,
    createConnector,
    deleteConnector,
    saveWorkflow,
    publishWorkflow,
    pauseWorkflow,
    resumeWorkflow,
    runWorkflow,
    decideWorkflowApproval,
    showToast,
  } = useAppStore();

  const canManageAdmin = permissions.includes('org:manage');
  const canManageConnector = permissions.includes('connector:manage');
  const canManageWorkflow = permissions.includes('workflow:manage');

  const [internalTab, setInternalTab] = useState<IntegrationTab>('connectors');
  const tab = controlledTab ?? internalTab;
  const setTab = (next: IntegrationTab) => {
    setInternalTab(next);
    onTabChange?.(next);
    if (next === 'connectors') {
      setDetailId(null);
    }
  };

  const [internalDetailId, setInternalDetailId] = useState<string | null>(null);
  const activeDetailId = controlledDetailId !== undefined ? controlledDetailId : internalDetailId;
  const setDetailId = (id: string | null) => {
    setInternalDetailId(id);
    onDetailConnectorChange?.(id);
  };

  const [localTemplates, setLocalTemplates] = useState<ConnectorActionTemplate[]>([]);
  const templates = propTemplates ?? localTemplates;

  const loadLocalTemplates = useCallback(async () => {
    if (onRefreshTemplates) {
      await onRefreshTemplates();
      return;
    }
    try {
      const res = await apiRequest<{ items?: ConnectorActionTemplate[] }>('/admin/platform/action-templates');
      setLocalTemplates(Array.isArray(res.items) ? res.items : []);
    } catch {
      setLocalTemplates([]);
    }
  }, [onRefreshTemplates]);

  useEffect(() => {
    if (propTemplates === undefined) {
      void loadLocalTemplates();
    }
  }, [propTemplates, loadLocalTemplates]);

  const [searchQuery, setSearchQuery] = useState('');
  const [txStatusFilter, setTxStatusFilter] = useState<string>('all');
  const [txSystemFilter, setTxSystemFilter] = useState<string>('all');
  const [catalog, setCatalog] = useState<ConnectorOption[]>([]);
  const [liveTx, setLiveTx] = useState<TransactionRecord[]>(transactions);
  const [consistency, setConsistency] = useState<ConsistencyCheckReport | null>(null);
  const [newConnOpen, setNewConnOpen] = useState(false);
  const [newConn, setNewConn] = useState({
    name: '',
    vendor: '',
    protocol: 'REST API' as ConnectorProtocol,
    endpoint: 'https://api.example.com/v1/tasks',
  });
  const [selectedWfId, setSelectedWfId] = useState(workflows[0]?.id || '');
  const [wfDraft, setWfDraft] = useState<WorkflowDefinition | null>(workflows[0] || null);

  useEffect(() => {
    setLiveTx(transactions);
  }, [transactions]);

  useEffect(() => {
    const found = workflows.find((w) => w.id === selectedWfId) || workflows[0] || null;
    if (found) setWfDraft(found);
  }, [workflows, selectedWfId]);

  useEffect(() => {
    void apiRequest<{ connectors: ConnectorOption[] }>('/connectors/catalog')
      .then((r) => setCatalog(r.connectors || []))
      .catch(() => {});
  }, []);

  const filteredSources = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? sources.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.vendor.toLowerCase().includes(q) ||
            (s.protocol || '').toLowerCase().includes(q) ||
            s.endpoint.toLowerCase().includes(q)
        )
      : sources;
    // Place native deep-adapted connectors first for immediate visibility
    return [...list].sort((a, b) => {
      const aNative = resolveNativeAdapter(a) ? 0 : 1;
      const bNative = resolveNativeAdapter(b) ? 0 : 1;
      return aNative - bNative;
    });
  }, [sources, searchQuery]);

  const activeDetailSource = activeDetailId
    ? sources.find((s) => s.id === activeDetailId) || null
    : null;

  const refreshTx = async () => {
    try {
      const r = await apiRequest<{ transactions: TransactionRecord[] }>('/transactions');
      setLiveTx(r.transactions || []);
    } catch {
      // ignore
    }
  };

  const runConsistencyCheck = async () => {
    try {
      const r = await apiRequest<{ report: ConsistencyCheckReport }>('/transactions/consistency-check', { method: 'POST', body: {} });
      setConsistency(r.report);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '一致性校验失败', 'warning');
    }
  };

  const reconcileTx = async (txId: string) => {
    try {
      await apiRequest(`/transactions/${txId}/reconcile-compensation`, { method: 'POST', body: {} });
      showToast('已触发补偿核销', 'success');
      await refreshTx();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '补偿失败', 'warning');
    }
  };

  const handleSuccess = (msg: string) => {
    if (onSuccess) onSuccess(msg);
    else showToast(msg, 'success');
  };

  const handleError = (err: unknown) => {
    if (onError) onError(err);
    else showToast(err instanceof Error ? err.message : '操作失败', 'warning');
  };

  return (
    <div className="space-y-4">
      {!embedded && (
        <Card className="p-4 space-y-3">
          <SectionHeader
            title="连接器与系统集成"
            subtitle="统一管理企业外部系统接入、AI 动作模板库、跨系统低代码工作流与幂等事务"
            icon={<Plug className="w-5 h-5 text-[#21569E] shrink-0" />}
          />
          <TabStrip
            active={tab}
            onChange={setTab}
            tabs={[
              { id: 'connectors', label: '外部系统', count: sources.length },
              { id: 'action_templates', label: '动作模板库', count: templates.length },
              { id: 'workflows', label: '低代码工作流', count: workflows.length },
              { id: 'transactions', label: '跨系统事务', count: liveTx.length },
            ]}
          />
        </Card>
      )}

      {tab === 'connectors' && activeDetailSource && (
        <ConnectorDetailWorkspace
          source={activeDetailSource}
          allSources={sources}
          actionTemplates={templates}
          canManageAdmin={canManageAdmin}
          canManageConnector={canManageConnector}
          onBack={() => setDetailId(null)}
          onRefreshTemplates={loadLocalTemplates}
          onSuccess={handleSuccess}
          onError={handleError}
        />
      )}

      {tab === 'connectors' && !activeDetailSource && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-sm">
              <Search className="w-4 h-4 text-[#697D9B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索系统名称、厂商或协议..."
                className={`${inputCls} pl-9`}
              />
            </div>
            {canManageConnector && (
              <button type="button" onClick={() => setNewConnOpen((v) => !v)} className={btnPrimary}>
                <Plus className="w-4 h-4" />
                新增自定义连接器
              </button>
            )}
          </div>

          {newConnOpen && (
            <Card className="p-4 space-y-3">
              <div className="text-sm font-semibold text-[#0D306F]">新增自定义外部系统连接器</div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <Field label="名称">
                  <input
                    value={newConn.name}
                    onChange={(e) => setNewConn({ ...newConn, name: e.target.value })}
                    placeholder="如：自研 MES 系统"
                    className={inputCls}
                  />
                </Field>
                <Field label="厂商/系统">
                  <input
                    value={newConn.vendor}
                    onChange={(e) => setNewConn({ ...newConn, vendor: e.target.value })}
                    placeholder="如：MES"
                    className={inputCls}
                  />
                </Field>
                <Field label="协议">
                  <select
                    value={newConn.protocol}
                    onChange={(e) => setNewConn({ ...newConn, protocol: e.target.value as ConnectorProtocol })}
                    className={`${selectCls} w-full`}
                  >
                    {PROTOCOLS.map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </Field>
                <Field label="端点 URL">
                  <input
                    value={newConn.endpoint}
                    onChange={(e) => setNewConn({ ...newConn, endpoint: e.target.value })}
                    className={`${inputCls} font-mono`}
                  />
                </Field>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setNewConnOpen(false)} className={btnSecondary}>取消</button>
                <button
                  type="button"
                  onClick={() => {
                    if (!newConn.name.trim()) {
                      showToast('请输入连接器名称', 'warning');
                      return;
                    }
                    void createConnector({
                      name: newConn.name.trim(),
                      vendor: newConn.vendor.trim() || newConn.name.trim(),
                      protocol: newConn.protocol,
                      endpoint: newConn.endpoint.trim(),
                      supportsWriteback: true,
                      syncIntervalMinutes: 15,
                    }).then(() => {
                      setNewConnOpen(false);
                      setNewConn({
                        name: '',
                        vendor: '',
                        protocol: 'REST API',
                        endpoint: 'https://api.example.com/v1/tasks',
                      });
                    });
                  }}
                  className={btnPrimary}
                >
                  创建连接器
                </button>
              </div>
            </Card>
          )}

          {filteredSources.length === 0 ? (
            <EmptyBox title="未找到匹配的外部系统" desc="尝试调整搜索关键词，或点击右上角新增自定义连接器。" />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredSources.map((src) => {
                const native = resolveNativeAdapter(src);
                const tplCount = templates.filter((t) => t.connectorId === src.id).length;
                const mapCount = src.fieldMappings?.length || 0;
                const isConnected = src.connectionStatus === '已连接';

                return (
                  <Card key={src.id} className="p-4 flex flex-col justify-between gap-3 hover:border-[#B8D0EC] transition-colors">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div className="font-semibold text-[15px] text-[#0D306F] truncate">{src.name}</div>
                        <span
                          className={`text-xs font-medium whitespace-nowrap shrink-0 ${
                            isConnected ? 'text-[#0D9478]' : 'text-[#697D9B]'
                          }`}
                        >
                          {src.connectionStatus}
                        </span>
                      </div>

                      <div className="text-xs text-[#697D9B] tabular-nums">
                        <span className={native ? 'text-[#21569E] font-medium' : ''}>
                          {native ? '原生深度适配' : '标准连接器'}
                        </span>
                        <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                        <span>{src.protocol}</span>
                        <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                        <span>动作模板 {tplCount}</span>
                        <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                        <span>映射 {mapCount}</span>
                      </div>

                      <div className="text-xs text-[#697D9B] font-mono truncate">{src.endpoint}</div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[#EEF4FB]">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void triggerConnectorSync(src.id)}
                          className={btnSecondary}
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          同步
                        </button>
                        {canManageConnector && src.id.startsWith('src-custom-') && (
                          <button
                            type="button"
                            onClick={() => void deleteConnector(src.id)}
                            className={btnDanger}
                            aria-label={`删除连接器 ${src.name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => setDetailId(src.id)}
                        className={btnPrimary}
                      >
                        配置管理
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'action_templates' && (
        <ConnectorActionTemplatesPanel
          canManage={canManageAdmin}
          sources={sources}
          templates={templates}
          onRefresh={loadLocalTemplates}
          onSuccess={handleSuccess}
          onError={handleError}
        />
      )}

      {tab === 'workflows' && (
        <div className="space-y-4">
          <Card className="p-4 flex flex-wrap items-center justify-between gap-2">
            <select value={wfDraft?.id || ''} onChange={(e) => setSelectedWfId(e.target.value)} className={selectCls}>
              {workflows.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.status})</option>)}
            </select>
            {wfDraft && (
              <div className="flex flex-wrap gap-2">
                {canManageWorkflow && (
                  <>
                    <button type="button" onClick={() => void saveWorkflow(wfDraft)} className={btnSecondary}><Save className="w-3.5 h-3.5" />保存</button>
                    <button type="button" onClick={() => void publishWorkflow(wfDraft.id)} className={btnSecondary}>发布</button>
                    {wfDraft.status === '已暂停' ? (
                      <button type="button" onClick={() => void resumeWorkflow(wfDraft.id)} className={btnSecondary}>恢复</button>
                    ) : (
                      <button type="button" onClick={() => void pauseWorkflow(wfDraft.id)} className={btnSecondary}>暂停</button>
                    )}
                  </>
                )}
                <button type="button" onClick={() => void runWorkflow(wfDraft.id, {})} className={btnPrimary}><Play className="w-3.5 h-3.5" />运行流程</button>
              </div>
            )}
          </Card>

          {wfDraft && (
            <WorkflowCanvas
              workflow={wfDraft}
              connectors={catalog}
              onChange={(nextWf) => setWfDraft(nextWf)}
            />
          )}

          {workflowRuns.length > 0 && (
            <Card className="p-4 space-y-2 text-[13px]">
              <div className="font-semibold text-[#0D306F]">近期流程运行记录（{workflowRuns.length}）</div>
              <div className="divide-y divide-[#EEF4FB]">
                {workflowRuns.slice(0, 8).map((r) => (
                  <div key={r.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-medium text-[#0F2544]">{r.workflowName}</span>
                      <span className="text-xs text-[#697D9B] ml-2 tabular-nums">{r.status} · {r.startedAt}</span>
                    </div>
                    {r.status === '等待审批' && (
                      <div className="flex gap-2">
                        <button type="button" onClick={() => void decideWorkflowApproval(r.id, true, '审批通过')} className={btnPrimary}>批准放行</button>
                        <button type="button" onClick={() => void decideWorkflowApproval(r.id, false, '审批驳回')} className={btnDanger}>驳回</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>
      )}

      {tab === 'transactions' && (() => {
        const formatOperationLabel = (op: string): string => {
          if (op.endsWith('.reminder_message')) return '催办/升级消息外发';
          if (op.endsWith('.status_writeback')) return '任务状态外部回写';
          if (op.includes('webhook')) return 'Webhook 事件入站';
          if (op.includes('workflow')) return '低代码工作流跨系统执行';
          if (op.includes('action_template')) return '动作模板接口调用';
          return op;
        };
        const statusTone = (status: string): string => {
          if (status === '已完成') return 'text-[#0D9478] font-semibold';
          if (status === '失败') return 'text-red-700 font-semibold';
          if (status === '待外部配置') return 'text-amber-700 font-medium';
          if (status === '已补偿') return 'text-[#21569E] font-medium';
          return 'text-[#465B78] font-medium';
        };
        const targetSystems = Array.from(new Set(liveTx.map((t) => t.targetSystem).filter(Boolean)));
        const filteredTx = liveTx.filter((tx) => {
          if (txStatusFilter !== 'all' && tx.status !== txStatusFilter) return false;
          if (txSystemFilter !== 'all' && tx.targetSystem !== txSystemFilter) return false;
          return true;
        });

        return (
          <Card className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-[#0D306F]">
                  跨系统幂等事务账本（{filteredTx.length}{filteredTx.length !== liveTx.length ? ` / ${liveTx.length}` : ''}）
                </div>
                <div className="text-xs text-[#697D9B] mt-0.5">
                  仅记录真实触发的跨系统外发、状态回写、Webhook 入站与失败补偿对账明细。
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {liveTx.length > 0 && (
                  <>
                    <select
                      aria-label="按事务状态筛选"
                      value={txStatusFilter}
                      onChange={(e) => setTxStatusFilter(e.target.value)}
                      className={selectCls}
                    >
                      <option value="all">全部状态</option>
                      <option value="已完成">已完成</option>
                      <option value="待外部配置">待外部配置</option>
                      <option value="失败">失败</option>
                      <option value="已补偿">已补偿</option>
                      <option value="进行中">进行中</option>
                    </select>
                    <select
                      aria-label="按目标系统筛选"
                      value={txSystemFilter}
                      onChange={(e) => setTxSystemFilter(e.target.value)}
                      className={selectCls}
                    >
                      <option value="all">全部目标系统</option>
                      {targetSystems.map((sys) => (
                        <option key={sys} value={sys}>{sys}</option>
                      ))}
                    </select>
                  </>
                )}
                <button type="button" onClick={() => void runConsistencyCheck()} className={btnSecondary}>一致性巡检</button>
                <button type="button" onClick={() => void refreshTx()} className={btnSecondary}><RefreshCw className="w-3.5 h-3.5" />刷新</button>
              </div>
            </div>

            {consistency && (
              <div className="p-3 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] text-xs text-[#465B78] tabular-nums">
                巡检完成：共 {consistency.totalTransactions} 条事务，需补偿/异常 {consistency.issues.length} 条
              </div>
            )}

            {filteredTx.length === 0 ? (
              <EmptyBox
                title={liveTx.length === 0 ? '暂无跨系统事务记录' : '当前筛选条件下无事务记录'}
                desc={
                  liveTx.length === 0
                    ? '未配置凭据的外部系统不会再在后台产生无效事务；当你配置好企业系统凭据并真实触发状态回写、催办推送、Webhook 入站或工作流写入后，记录会显示在这里。'
                    : '请切换状态或目标系统筛选条件查看其他记录。'
                }
              />
            ) : (
              <div className="divide-y divide-[#DCE5F2] text-[13px]">
                {filteredTx.slice(0, 30).map((tx) => (
                  <div key={tx.id} className="py-3 flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-semibold text-[#0F2544]">{formatOperationLabel(tx.operation)}</span>
                        <span aria-hidden="true" className="text-[#B8D0EC]">·</span>
                        <span className={statusTone(tx.status)}>{tx.status}</span>
                        <span aria-hidden="true" className="text-[#B8D0EC]">·</span>
                        <span className="text-xs font-mono text-[#697D9B]">{tx.operation}</span>
                      </div>
                      <div className="text-xs text-[#465B78] tabular-nums">
                        <span>{tx.sourceSystem} → {tx.targetSystem}</span>
                        <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                        <span className="font-mono">对象 {tx.entityType}:{tx.entityId}</span>
                        <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                        <span className="font-mono">{tx.id}</span>
                        <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                        <span>{tx.updatedAt}</span>
                        {tx.retryCount > 0 && (
                          <>
                            <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                            <span>重试 {tx.retryCount}/{tx.maxRetries}</span>
                          </>
                        )}
                      </div>
                      {tx.externalReceiptId && (
                        <div className="text-xs text-[#0D9478] font-mono">
                          外部回执：{tx.externalReceiptId}
                        </div>
                      )}
                      {tx.errorDetail && (
                        <div className="text-xs text-[#697D9B] leading-relaxed">
                          说明：{tx.errorDetail}
                        </div>
                      )}
                    </div>
                    {tx.status === '失败' && (
                      <button type="button" onClick={() => void reconcileTx(tx.id)} className={btnSecondary}>
                        <RotateCcw className="w-3.5 h-3.5" />
                        触发补偿
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        );
      })()}
    </div>
  );
}
