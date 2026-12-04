import { Play, Plug, Plus, RefreshCw, RotateCcw, Save, Send, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  ConnectorProtocol,
  ConsistencyCheckReport,
  FieldMapping,
  TransactionRecord,
  WorkflowDefinition,
} from '../../types/domain';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, Field, inputCls, SectionHeader, selectCls, TabStrip } from '../shared/ui';
import { BridgeAndStoragePanel } from './BridgeAndStoragePanel';
import { ConnectorOption, WorkflowCanvas } from './WorkflowCanvas';

export type IntegrationTab = 'connectors' | 'workflows' | 'mapping' | 'transactions' | 'bridge_storage';
const PROTOCOLS: ConnectorProtocol[] = ['REST API', 'Web Service (SOAP)', 'JDBC', '非侵入式 UI 适配', 'Webhook', '文件上传'];

export interface IntegrationsViewProps {
  embedded?: boolean;
  controlledTab?: IntegrationTab;
  onTabChange?: (tab: IntegrationTab) => void;
  onOpenVendorConfig?: (vendor: 'weaver_oa' | 'tencent_meeting') => void;
}

export function IntegrationsView({
  embedded = false,
  controlledTab,
  onTabChange,
  onOpenVendorConfig,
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
    updateConnectorConfig,
    deleteConnector,
    testConnectorMapping,
    ingestConnectorWebhook,
    saveWorkflow,
    publishWorkflow,
    pauseWorkflow,
    resumeWorkflow,
    runWorkflow,
    decideWorkflowApproval,
    showToast,
  } = useAppStore();

  const canManageConnector = permissions.includes('connector:manage');
  const canManageWorkflow = permissions.includes('workflow:manage');

  const [internalTab, setInternalTab] = useState<IntegrationTab>('connectors');
  const tab = controlledTab ?? internalTab;
  const setTab = (next: IntegrationTab) => {
    setInternalTab(next);
    onTabChange?.(next);
  };
  const [selectedSourceId, setSelectedSourceId] = useState(sources[0]?.id || '');
  const selectedSource = sources.find((s) => s.id === selectedSourceId) || sources[0];
  const [catalog, setCatalog] = useState<ConnectorOption[]>([]);
  const [liveTx, setLiveTx] = useState<TransactionRecord[]>(transactions);
  const [consistency, setConsistency] = useState<ConsistencyCheckReport | null>(null);
  const [newConnOpen, setNewConnOpen] = useState(false);
  const [newConn, setNewConn] = useState({ name: '', vendor: '', protocol: 'REST API' as ConnectorProtocol, endpoint: 'https://api.example.com/v1/tasks' });
  const [webhookSample, setWebhookSample] = useState('{"title":"外部系统待办","summary":"来自外部系统推送的业务事件"}');
  const [selectedWfId, setSelectedWfId] = useState(workflows[0]?.id || '');
  const [wfDraft, setWfDraft] = useState<WorkflowDefinition | null>(workflows[0] || null);
  const [mappings, setMappings] = useState<FieldMapping[]>(selectedSource?.fieldMappings || []);

  useEffect(() => {
    setLiveTx(transactions);
  }, [transactions]);

  useEffect(() => {
    if (selectedSource) setMappings(selectedSource.fieldMappings || []);
  }, [selectedSource]);

  useEffect(() => {
    const found = workflows.find((w) => w.id === selectedWfId) || workflows[0] || null;
    if (found) setWfDraft(found);
  }, [workflows, selectedWfId]);

  useEffect(() => {
    void apiRequest<{ connectors: ConnectorOption[] }>('/connectors/catalog')
      .then((r) => setCatalog(r.connectors || []))
      .catch(() => {});
  }, []);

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

  return (
    <div className="space-y-4">
      {!embedded && (
        <Card className="p-4 space-y-3">
          <SectionHeader
            title="系统集成与跨系统流程"
            subtitle="连接企业 IM、OA、ERP 与低代码工作流，严格遵守真实凭据校验与事务幂等补偿"
            icon={<Plug className="w-5 h-5 text-blue-700 shrink-0" />}
          />
          <TabStrip
            active={tab}
            onChange={setTab}
            tabs={[
              { id: 'connectors', label: '连接器管理', count: sources.length },
              { id: 'workflows', label: '低代码工作流', count: workflows.length },
              { id: 'mapping', label: '字段映射', count: mappings.length },
              { id: 'transactions', label: '跨系统事务', count: liveTx.length },
              { id: 'bridge_storage', label: '网桥与存储' },
            ]}
          />
        </Card>
      )}

      {tab === 'connectors' && (
        <div className="space-y-4">
          {canManageConnector && (
            <div className="flex items-center justify-between gap-2">
              <div className="text-[13px] text-[#465B78]">
                共接入 <span className="font-semibold text-[#0D306F] tabular-nums">{sources.length}</span> 个企业外部系统；泛微 OA 与腾讯会议提供专项配置页。
              </div>
              <button type="button" onClick={() => setNewConnOpen((v) => !v)} className={btnPrimary}>
                <Plus className="w-4 h-4" />
                新增自定义连接器
              </button>
            </div>
          )}
          {newConnOpen && (
            <Card className="p-4 space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <Field label="名称"><input value={newConn.name} onChange={(e) => setNewConn({ ...newConn, name: e.target.value })} className={inputCls} /></Field>
                <Field label="厂商/系统"><input value={newConn.vendor} onChange={(e) => setNewConn({ ...newConn, vendor: e.target.value })} className={inputCls} /></Field>
                <Field label="协议">
                  <select value={newConn.protocol} onChange={(e) => setNewConn({ ...newConn, protocol: e.target.value as ConnectorProtocol })} className={`${selectCls} w-full`}>
                    {PROTOCOLS.map((p) => <option key={p} value={p}>{p}</option>)}
                  </select>
                </Field>
                <Field label="端点 URL"><input value={newConn.endpoint} onChange={(e) => setNewConn({ ...newConn, endpoint: e.target.value })} className={inputCls} /></Field>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setNewConnOpen(false)} className={btnSecondary}>取消</button>
                <button
                  type="button"
                  onClick={() => {
                    void createConnector({
                      name: newConn.name.trim(),
                      vendor: newConn.vendor.trim(),
                      protocol: newConn.protocol,
                      endpoint: newConn.endpoint.trim(),
                      supportsWriteback: true,
                      syncIntervalMinutes: 15,
                    }).then(() => setNewConnOpen(false));
                  }}
                  className={btnPrimary}
                >
                  创建连接器
                </button>
              </div>
            </Card>
          )}
          <Card className="divide-y divide-[#DCE5F2]">
            {sources.map((src) => {
              const vendorTarget: 'weaver_oa' | 'tencent_meeting' | null =
                src.id.includes('weaver') || src.name.includes('泛微') || src.vendor.includes('泛微')
                  ? 'weaver_oa'
                  : src.id.includes('meeting') || src.name.includes('腾讯会议') || src.vendor.includes('腾讯会议')
                    ? 'tencent_meeting'
                    : null;

              return (
                <div key={src.id} className="p-4 flex flex-wrap items-center justify-between gap-3 text-[13px]">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-[#0F2544]">
                      {src.name}{' '}
                      <span className="text-xs font-normal text-[#697D9B]">
                        · {src.protocol} · {src.connectionStatus}
                      </span>
                    </div>
                    <div className="text-xs text-[#697D9B] font-mono truncate mt-0.5">{src.endpoint}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {vendorTarget && onOpenVendorConfig && (
                      <button
                        type="button"
                        onClick={() => onOpenVendorConfig(vendorTarget)}
                        className={btnPrimary}
                      >
                        专项配置
                      </button>
                    )}
                    <button type="button" disabled={busyAction !== null} onClick={() => void triggerConnectorSync(src.id)} className={btnSecondary}>
                      <RefreshCw className="w-3.5 h-3.5" />
                      同步拉取
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSourceId(src.id);
                        setTab('mapping');
                      }}
                      className={btnSecondary}
                    >
                      字段映射
                    </button>
                    {canManageConnector && src.id.startsWith('src-custom-') && (
                      <button type="button" onClick={() => void deleteConnector(src.id)} className={btnDanger}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </Card>
          {selectedSource && (
            <Card className="p-4">
              <details open={!embedded} className="space-y-2.5">
                <summary className="cursor-pointer text-[13px] font-semibold text-[#0D306F] select-none">
                  联调工具：Webhook 事件入站测试
                </summary>
                <div className="pt-2 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-[#465B78]">目标连接器：</span>
                    <select
                      value={selectedSource.id}
                      onChange={(e) => setSelectedSourceId(e.target.value)}
                      className={selectCls}
                    >
                      {sources.map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                  </div>
                  <textarea rows={2} value={webhookSample} onChange={(e) => setWebhookSample(e.target.value)} className={`${inputCls} font-mono`} />
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => {
                      try {
                        const parsed = JSON.parse(webhookSample) as Record<string, unknown>;
                        void ingestConnectorWebhook(selectedSource.id, parsed);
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
              </details>
            </Card>
          )}
        </div>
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
              <div className="font-semibold text-slate-900">近期流程运行记录（{workflowRuns.length}）</div>
              <div className="divide-y divide-slate-100">
                {workflowRuns.slice(0, 8).map((r) => (
                  <div key={r.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-medium text-slate-800">{r.workflowName}</span>
                      <span className="text-xs text-slate-500 ml-2">{r.status} · {r.startedAt}</span>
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

      {tab === 'mapping' && selectedSource && (
        <Card className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <select value={selectedSource.id} onChange={(e) => setSelectedSourceId(e.target.value)} className={selectCls}>
              {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <div className="flex gap-2">
              <button type="button" onClick={() => void testConnectorMapping(selectedSource.id, { title: '测试单据', priority: 'high' })} className={btnSecondary}>测试映射</button>
              {canManageConnector && (
                <button type="button" onClick={() => void updateConnectorConfig(selectedSource.id, { fieldMappings: mappings })} className={btnPrimary}>保存映射</button>
              )}
            </div>
          </div>
          {mappings.length === 0 ? (
            <EmptyBox title="暂无字段映射规则" />
          ) : (
            <div className="divide-y divide-slate-100 text-[13px]">
              {mappings.map((m, idx) => (
                <div key={idx} className="py-2 flex items-center justify-between gap-2">
                  <span>{m.externalField} → <strong>{m.internalField}</strong></span>
                  <span className="text-xs text-slate-500">{m.transformRule}{m.required ? ' · 必填' : ''}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {tab === 'transactions' && (
        <Card className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-semibold text-slate-900">跨系统幂等事务账本（{liveTx.length}）</div>
            <div className="flex gap-2">
              <button type="button" onClick={() => void runConsistencyCheck()} className={btnSecondary}>一致性巡检</button>
              <button type="button" onClick={() => void refreshTx()} className={btnSecondary}><RefreshCw className="w-3.5 h-3.5" />刷新</button>
            </div>
          </div>
          {consistency && (
            <div className="p-3 rounded bg-slate-50 border border-slate-200 text-xs text-slate-700">
              巡检完成：共 {consistency.totalTransactions} 条事务，需补偿/异常 {consistency.issues.length} 条
            </div>
          )}
          <div className="divide-y divide-slate-100 text-[13px]">
            {liveTx.slice(0, 20).map((tx) => (
              <div key={tx.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium text-slate-900">{tx.operation} · {tx.status}</div>
                  <div className="text-xs text-slate-500">{tx.sourceSystem} → {tx.targetSystem} · {tx.updatedAt}</div>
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
        </Card>
      )}

      {tab === 'bridge_storage' && <BridgeAndStoragePanel />}
    </div>
  );
}
