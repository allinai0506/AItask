import { Ban, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import type {
  ApprovalDelegationGrant,
  ApprovalTargetKind,
  DelegatedApprovalActionDecision,
  DelegatedApprovalExecutionRecord,
  FenceChannel,
  FenceDecisionLogEntry,
} from '../../types/domain';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, KpiStrip } from '../shared/ui';

type SubTab = 'grants' | 'executions' | 'logs';

const TARGET_KIND_LABELS: Record<ApprovalTargetKind, string> = {
  work_acceptance: 'HAFlow 任务验收',
  workflow_approval: '跨系统工作流审批',
  weaver_e9_workflow: '泛微 E9 流程审批',
  agent_step: 'Agent 高风险步骤（禁自动）',
  discovery: '发现立项审批',
  standalone: '独立预审单据',
};

const GRANT_STATUS_LABELS: Record<ApprovalDelegationGrant['status'], string> = {
  active: '生效中',
  revoked: '已撤销',
  expired: '已过期',
  suspended: '已暂停',
};

const CHANNEL_LABELS: Record<FenceChannel, string> = {
  capability_bus: '统一能力总线',
  delegated_approval: '授权代理审批',
  mcp_rpc: 'MCP RPC',
  dag_runtime: 'DAG 执行引擎',
  goal_agent: '目标驱动 Agent',
  weaver_e9: '泛微 E9 网关',
};

const OUTCOME_LABELS: Record<FenceDecisionLogEntry['outcome'], string> = {
  allow: '放行',
  require_human: '转人工确认',
  deny: '拒绝拦截',
};

const EXEC_STATUS_LABELS: Record<DelegatedApprovalExecutionRecord['executionStatus'], string> = {
  executed: '已执行',
  external_env_required: '外部环境待验证',
  blocked_fence: '围栏拦截',
  failed: '执行失败',
};

function defaultValidUntil(): string {
  const d = new Date(Date.now() + 7 * 86_400_000);
  return d.toISOString().slice(0, 16);
}

export function DelegationGrantsPanel({
  canManage,
  onSuccess,
  onError,
}: {
  canManage: boolean;
  onSuccess: (text: string) => void;
  onError: (err: unknown) => void;
}) {
  const [subTab, setSubTab] = useState<SubTab>('grants');
  const [scope, setScope] = useState<'self' | 'enterprise'>(canManage ? 'enterprise' : 'self');
  const [channelFilter, setChannelFilter] = useState<'all' | FenceChannel>('all');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [grants, setGrants] = useState<ApprovalDelegationGrant[]>([]);
  const [executions, setExecutions] = useState<DelegatedApprovalExecutionRecord[]>([]);
  const [logs, setLogs] = useState<FenceDecisionLogEntry[]>([]);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeReason, setRevokeReason] = useState('');

  const [form, setForm] = useState({
    grantName: '',
    agentId: 'personal-approval-agent',
    allowedTargetKinds: ['work_acceptance', 'weaver_e9_workflow'] as ApprovalTargetKind[],
    allowedSystemKeys: 'haflow,weaver_e9',
    allowedProcessCodes: 'wf_expense_pay_e9',
    allowedDecisions: ['approve'] as DelegatedApprovalActionDecision[],
    maxAmountWan: '3',
    maxDailyActions: '10',
    maxDailyAmountWan: '20',
    requireEvidenceCount: '1',
    minConfidence: '0.85',
    requireZeroRiskFlags: true,
    validUntil: defaultValidUntil(),
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const chQuery = channelFilter === 'all' ? '' : `&channel=${encodeURIComponent(channelFilter)}`;
      const [gRes, eRes, lRes] = await Promise.all([
        apiRequest<{ grants: ApprovalDelegationGrant[] }>(`/approval-agent/delegation-grants?scope=${scope}`),
        apiRequest<{ executions: DelegatedApprovalExecutionRecord[] }>(`/approval-agent/delegated-executions?scope=${scope}&limit=50`),
        apiRequest<{ logs: FenceDecisionLogEntry[] }>(`/approval-agent/fence-logs?scope=${scope}&limit=80${chQuery}`),
      ]);
      setGrants(gRes.grants || []);
      setExecutions(eRes.executions || []);
      setLogs(lRes.logs || []);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [channelFilter, onError, scope]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const toggleTargetKind = (kind: ApprovalTargetKind) => {
    setForm((prev) => {
      const has = prev.allowedTargetKinds.includes(kind);
      const next = has ? prev.allowedTargetKinds.filter((k) => k !== kind) : [...prev.allowedTargetKinds, kind];
      return { ...prev, allowedTargetKinds: next };
    });
  };

  const toggleDecision = (dec: DelegatedApprovalActionDecision) => {
    setForm((prev) => {
      const has = prev.allowedDecisions.includes(dec);
      const next = has ? prev.allowedDecisions.filter((d) => d !== dec) : [...prev.allowedDecisions, dec];
      return { ...prev, allowedDecisions: next };
    });
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.grantName.trim()) {
      onError(new Error('请填写授权书名称'));
      return;
    }
    if (form.allowedTargetKinds.length === 0) {
      onError(new Error('请至少勾选一种允许的审批目标类型'));
      return;
    }
    if (form.allowedDecisions.length === 0) {
      onError(new Error('请至少勾选一种允许的决策动作'));
      return;
    }
    setBusy('create');
    try {
      await apiRequest('/approval-agent/delegation-grants', {
        method: 'POST',
        body: JSON.stringify({
          grantName: form.grantName.trim(),
          agentId: form.agentId.trim() || undefined,
          allowedTargetKinds: form.allowedTargetKinds,
          allowedSystemKeys: form.allowedSystemKeys
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean),
          allowedProcessCodes: form.allowedProcessCodes
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean),
          allowedDecisions: form.allowedDecisions,
          maxAmountWan: Number(form.maxAmountWan),
          maxDailyActions: Number(form.maxDailyActions),
          maxDailyAmountWan: Number(form.maxDailyAmountWan),
          requireEvidenceCount: Number(form.requireEvidenceCount),
          minConfidence: Number(form.minConfidence),
          requireZeroRiskFlags: form.requireZeroRiskFlags,
          validUntil: new Date(form.validUntil).toISOString(),
        }),
      });
      onSuccess(`已签发授权代理授权书「${form.grantName.trim()}」`);
      setForm((prev) => ({ ...prev, grantName: '' }));
      setShowCreateForm(false);
      await loadAll();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleRevoke = async (grantId: string) => {
    setBusy(grantId);
    try {
      await apiRequest(`/approval-agent/delegation-grants/${encodeURIComponent(grantId)}/revoke`, {
        method: 'POST',
        body: JSON.stringify({ reason: revokeReason.trim() || '管理员手动撤回授权' }),
      });
      onSuccess(`已即时撤销授权书 ${grantId}`);
      setRevokingId(null);
      setRevokeReason('');
      await loadAll();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const activeCount = grants.filter((g) => g.status === 'active').length;
  const revokedCount = grants.filter((g) => g.status === 'revoked').length;
  const blockedLogCount = logs.filter((l) => l.outcome === 'deny' || l.outcome === 'require_human').length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-semibold text-[#0D306F]">正式授权代理与统一电子围栏</h3>
          <p className="text-xs text-[#697D9B] mt-0.5">
            管理 <code className="font-mono text-[11px]">delegated_auto</code> 授权书（最长 90 天、三重金额上限、日配额、证据门槛与即时撤回）并审计只追加围栏决策日志
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canManage && (
            <div className="inline-flex items-center p-0.5 rounded-lg bg-[#EEF3F9] border border-[#DCE5F2]">
              <button
                type="button"
                onClick={() => setScope('self')}
                className={`px-2.5 py-1 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  scope === 'self' ? 'bg-white text-[#0D306F] font-semibold shadow-2xs' : 'text-[#465B78] hover:text-[#0F2544]'
                }`}
              >
                仅本人
              </button>
              <button
                type="button"
                onClick={() => setScope('enterprise')}
                className={`px-2.5 py-1 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  scope === 'enterprise' ? 'bg-white text-[#0D306F] font-semibold shadow-2xs' : 'text-[#465B78] hover:text-[#0F2544]'
                }`}
              >
                企业全局
              </button>
            </div>
          )}
          <button type="button" onClick={() => void loadAll()} className={`${btnSecondary} whitespace-nowrap shrink-0`}>
            <RefreshCw className="w-3.5 h-3.5" />
            刷新
          </button>
          <button
            type="button"
            onClick={() => setShowCreateForm((v) => !v)}
            className={`${btnPrimary} whitespace-nowrap shrink-0`}
          >
            <Plus className="w-3.5 h-3.5" />
            {showCreateForm ? '收起表单' : '签发新授权书'}
          </button>
        </div>
      </div>

      <KpiStrip
        items={[
          { label: '生效中授权书', value: activeCount, sub: `共 ${grants.length} 份` },
          { label: '已撤销授权书', value: revokedCount },
          { label: '代理执行记录', value: executions.length, onClick: () => setSubTab('executions') },
          { label: '围栏拦截 / 转人工', value: blockedLogCount, sub: `日志共 ${logs.length} 条`, onClick: () => setSubTab('logs') },
        ]}
      />

      {showCreateForm && (
        <Card className="p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-[#E6EDF6] pb-3">
            <div className="text-sm font-semibold text-[#0D306F]">签发新授权代理授权书</div>
            <span className="text-xs text-[#697D9B]">注：系统严格禁止对 Agent 高风险步骤开启自动授权</span>
          </div>
          <form onSubmit={(e) => void handleCreate(e)} className="space-y-4 text-[13px]">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#465B78]">授权书名称 *</span>
                <input
                  required
                  value={form.grantName}
                  onChange={(e) => setForm((p) => ({ ...p, grantName: e.target.value }))}
                  placeholder="例：泛微 E9 小额付款代理"
                  className="w-full px-3 py-2 rounded-lg border border-[#CBD8EA] bg-white text-[#0F2544] focus:outline-none focus:border-[#21569E]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#465B78]">受权代理 ID</span>
                <input
                  value={form.agentId}
                  onChange={(e) => setForm((p) => ({ ...p, agentId: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-[#CBD8EA] bg-white text-[#0F2544] font-mono text-xs focus:outline-none focus:border-[#21569E]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#465B78]">有效期截止 *（最长 90 天）</span>
                <input
                  required
                  type="datetime-local"
                  value={form.validUntil}
                  onChange={(e) => setForm((p) => ({ ...p, validUntil: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-[#CBD8EA] bg-white text-[#0F2544] tabular-nums focus:outline-none focus:border-[#21569E]"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#465B78]">允许外部系统键（逗号分隔）</span>
                <input
                  value={form.allowedSystemKeys}
                  onChange={(e) => setForm((p) => ({ ...p, allowedSystemKeys: e.target.value }))}
                  placeholder="haflow,weaver_e9"
                  className="w-full px-3 py-2 rounded-lg border border-[#CBD8EA] bg-white font-mono text-xs focus:outline-none focus:border-[#21569E]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#465B78]">允许流程编码（逗号分隔）</span>
                <input
                  value={form.allowedProcessCodes}
                  onChange={(e) => setForm((p) => ({ ...p, allowedProcessCodes: e.target.value }))}
                  placeholder="wf_expense_pay_e9"
                  className="w-full px-3 py-2 rounded-lg border border-[#CBD8EA] bg-white font-mono text-xs focus:outline-none focus:border-[#21569E]"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#465B78]">单笔上限（万元）</span>
                <input
                  type="number"
                  min={0}
                  step="0.1"
                  value={form.maxAmountWan}
                  onChange={(e) => setForm((p) => ({ ...p, maxAmountWan: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-[#CBD8EA] bg-white tabular-nums focus:outline-none focus:border-[#21569E]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#465B78]">日最大次数</span>
                <input
                  type="number"
                  min={1}
                  value={form.maxDailyActions}
                  onChange={(e) => setForm((p) => ({ ...p, maxDailyActions: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-[#CBD8EA] bg-white tabular-nums focus:outline-none focus:border-[#21569E]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#465B78]">日累计上限（万元）</span>
                <input
                  type="number"
                  min={0}
                  step="0.5"
                  value={form.maxDailyAmountWan}
                  onChange={(e) => setForm((p) => ({ ...p, maxDailyAmountWan: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-[#CBD8EA] bg-white tabular-nums focus:outline-none focus:border-[#21569E]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#465B78]">最低证据数</span>
                <input
                  type="number"
                  min={0}
                  value={form.requireEvidenceCount}
                  onChange={(e) => setForm((p) => ({ ...p, requireEvidenceCount: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-[#CBD8EA] bg-white tabular-nums focus:outline-none focus:border-[#21569E]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-[#465B78]">最低置信度 (0–1)</span>
                <input
                  type="number"
                  min={0}
                  max={1}
                  step="0.05"
                  value={form.minConfidence}
                  onChange={(e) => setForm((p) => ({ ...p, minConfidence: e.target.value }))}
                  className="w-full px-3 py-2 rounded-lg border border-[#CBD8EA] bg-white tabular-nums focus:outline-none focus:border-[#21569E]"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-6 pt-1">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xs font-medium text-[#465B78]">允许目标：</span>
                {(['work_acceptance', 'workflow_approval', 'weaver_e9_workflow'] as ApprovalTargetKind[]).map((kind) => (
                  <label key={kind} className="inline-flex items-center gap-1.5 text-xs text-[#0F2544] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.allowedTargetKinds.includes(kind)}
                      onChange={() => toggleTargetKind(kind)}
                    />
                    {TARGET_KIND_LABELS[kind]}
                  </label>
                ))}
              </div>
              <div className="flex items-center gap-3">
                <span className="text-xs font-medium text-[#465B78]">允许动作：</span>
                {(['approve', 'reject'] as DelegatedApprovalActionDecision[]).map((dec) => (
                  <label key={dec} className="inline-flex items-center gap-1.5 text-xs text-[#0F2544] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.allowedDecisions.includes(dec)}
                      onChange={() => toggleDecision(dec)}
                    />
                    {dec === 'approve' ? '同意通过' : '退回驳回'}
                  </label>
                ))}
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs text-[#0F2544] cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.requireZeroRiskFlags}
                  onChange={(e) => setForm((p) => ({ ...p, requireZeroRiskFlags: e.target.checked }))}
                />
                要求零风险标记
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#E6EDF6]">
              <button type="button" onClick={() => setShowCreateForm(false)} className={btnSecondary}>
                取消
              </button>
              <button type="submit" disabled={busy === 'create'} className={btnPrimary}>
                <ShieldCheck className="w-3.5 h-3.5" />
                {busy === 'create' ? '签发中...' : '确认签发授权书'}
              </button>
            </div>
          </form>
        </Card>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center p-1 rounded-lg bg-[#EEF3F9] border border-[#DCE5F2]">
          {([
            ['grants', `授权书清单 (${grants.length})`],
            ['executions', `代理执行流水 (${executions.length})`],
            ['logs', `电子围栏只追加日志 (${logs.length})`],
          ] as Array<[SubTab, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                subTab === id ? 'bg-white text-[#0D306F] font-semibold shadow-2xs' : 'text-[#465B78] hover:text-[#0F2544]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {subTab === 'logs' && (
          <select
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value as 'all' | FenceChannel)}
            aria-label="按调用通道筛选围栏日志"
            className="px-2.5 py-1.5 text-xs rounded-lg border border-[#CBD8EA] bg-white text-[#0F2544]"
          >
            <option value="all">全部调用通道</option>
            {(Object.keys(CHANNEL_LABELS) as FenceChannel[]).map((ch) => (
              <option key={ch} value={ch}>
                {CHANNEL_LABELS[ch]}
              </option>
            ))}
          </select>
        )}
      </div>

      {loading ? (
        <Card className="p-8 text-center text-sm text-[#697D9B]">正在加载授权书与电子围栏数据...</Card>
      ) : subTab === 'grants' ? (
        grants.length === 0 ? (
          <EmptyBox
            title="暂无授权代理授权书"
            desc="点击右上角「签发新授权书」，为受控审批流程配置单笔上限、日配额与证据门槛。"
          />
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full text-left text-[13px] border-collapse">
              <thead>
                <tr className="border-b border-[#DCE5F2] bg-[#F4F7FB] text-xs text-[#465B78]">
                  <th className="py-2.5 px-4 font-semibold">授权书 / ID</th>
                  <th className="py-2.5 px-4 font-semibold">状态</th>
                  <th className="py-2.5 px-4 font-semibold">允许目标与范围</th>
                  <th className="py-2.5 px-4 font-semibold text-right">单笔 / 日配额</th>
                  <th className="py-2.5 px-4 font-semibold text-right">证据 / 置信度</th>
                  <th className="py-2.5 px-4 font-semibold">有效期截止</th>
                  <th className="py-2.5 px-4 font-semibold text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF3F9]">
                {grants.map((g) => (
                  <tr key={g.id} className="hover:bg-[#F8FBFF]">
                    <td className="py-3 px-4">
                      <div className="font-semibold text-[#0F2544]">{g.grantName}</div>
                      <div className="font-mono text-[11px] text-[#697D9B]">{g.id} · {g.agentId}</div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`text-xs font-semibold ${
                          g.status === 'active'
                            ? 'text-[#065F46]'
                            : g.status === 'revoked'
                              ? 'text-[#B91C1C]'
                              : 'text-[#64748B]'
                        }`}
                      >
                        {GRANT_STATUS_LABELS[g.status]}
                      </span>
                      {g.revokeReason && (
                        <div className="text-[11px] text-[#697D9B] truncate max-w-[160px]" title={g.revokeReason}>
                          {g.revokeReason}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-[#465B78]">
                      <div>{g.allowedTargetKinds.map((k) => TARGET_KIND_LABELS[k] || k).join(' · ')}</div>
                      <div className="font-mono text-[11px] text-[#697D9B] mt-0.5">
                        系统: {g.allowedSystemKeys.join(', ') || '*'} · 流程: {g.allowedProcessCodes.join(', ') || '*'}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-xs text-[#0F2544] whitespace-nowrap">
                      <div>≤ {g.maxAmountWan} 万/笔</div>
                      <div className="text-[#697D9B]">{g.maxDailyActions} 次 · {g.maxDailyAmountWan} 万/日</div>
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-xs text-[#0F2544] whitespace-nowrap">
                      <div>≥ {g.requireEvidenceCount} 条 · ≥ {g.minConfidence}</div>
                      <div className="text-[#697D9B]">{g.requireZeroRiskFlags ? '要求零风险标记' : '不限风险标记'}</div>
                    </td>
                    <td className="py-3 px-4 text-xs tabular-nums text-[#465B78] whitespace-nowrap">
                      {g.validUntil.slice(0, 16).replace('T', ' ')}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      {g.status === 'active' ? (
                        revokingId === g.id ? (
                          <div className="inline-flex items-center gap-1.5">
                            <input
                              value={revokeReason}
                              onChange={(e) => setRevokeReason(e.target.value)}
                              placeholder="撤销原因"
                              className="px-2 py-1 text-xs rounded border border-[#CBD8EA] bg-white w-28"
                            />
                            <button
                              type="button"
                              disabled={busy === g.id}
                              onClick={() => void handleRevoke(g.id)}
                              className={btnDanger}
                            >
                              确认撤销
                            </button>
                            <button type="button" onClick={() => setRevokingId(null)} className={btnSecondary}>
                              取消
                            </button>
                          </div>
                        ) : (
                          <button type="button" onClick={() => setRevokingId(g.id)} className={btnDanger}>
                            <Ban className="w-3.5 h-3.5" />
                            撤销
                          </button>
                        )
                      ) : (
                        <span className="text-xs text-[#94A3B8]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )
      ) : subTab === 'executions' ? (
        executions.length === 0 ? (
          <EmptyBox title="暂无授权代理执行流水" desc="通过授权书发起代理审批后，所有执行回执与外部环境状态均会如实留痕。" />
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full text-left text-[13px] border-collapse">
              <thead>
                <tr className="border-b border-[#DCE5F2] bg-[#F4F7FB] text-xs text-[#465B78]">
                  <th className="py-2.5 px-4 font-semibold">时间</th>
                  <th className="py-2.5 px-4 font-semibold">授权书 / 目标</th>
                  <th className="py-2.5 px-4 font-semibold">决策</th>
                  <th className="py-2.5 px-4 font-semibold text-right">金额（万）</th>
                  <th className="py-2.5 px-4 font-semibold text-right">证据 / 置信度</th>
                  <th className="py-2.5 px-4 font-semibold">执行结果</th>
                  <th className="py-2.5 px-4 font-semibold">说明</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF3F9]">
                {executions.map((ex) => (
                  <tr key={ex.id} className="hover:bg-[#F8FBFF]">
                    <td className="py-2.5 px-4 text-xs tabular-nums text-[#697D9B] whitespace-nowrap">
                      {ex.executedAt.slice(0, 19).replace('T', ' ')}
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="text-xs font-medium text-[#0F2544]">{TARGET_KIND_LABELS[ex.targetKind] || ex.targetKind}</div>
                      <div className="font-mono text-[11px] text-[#697D9B]">{ex.targetId} · {ex.grantId}</div>
                    </td>
                    <td className="py-2.5 px-4 text-xs text-[#0F2544] whitespace-nowrap">
                      {ex.decision === 'approve' ? '同意' : '退回'}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-right tabular-nums text-[#0F2544] whitespace-nowrap">
                      {ex.amountWan !== null ? ex.amountWan : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-right tabular-nums text-[#465B78] whitespace-nowrap">
                      {ex.evidenceCount} · {ex.confidence !== null ? ex.confidence : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-xs whitespace-nowrap">
                      <span
                        className={`font-semibold ${
                          ex.executionStatus === 'executed'
                            ? 'text-[#065F46]'
                            : ex.executionStatus === 'external_env_required'
                              ? 'text-[#B45309]'
                              : 'text-[#B91C1C]'
                        }`}
                      >
                        {EXEC_STATUS_LABELS[ex.executionStatus]}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-xs text-[#465B78] max-w-[260px] truncate" title={ex.note}>
                      {ex.note || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )
      ) : logs.length === 0 ? (
        <EmptyBox title="暂无电子围栏决策日志" desc="能力总线、授权代理审批与 MCP/DAG 每次经过电子围栏都会生成不可篡改记录。" />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-[13px] border-collapse">
            <thead>
              <tr className="border-b border-[#DCE5F2] bg-[#F4F7FB] text-xs text-[#465B78]">
                <th className="py-2.5 px-4 font-semibold">时间</th>
                <th className="py-2.5 px-4 font-semibold">通道 / 动作</th>
                <th className="py-2.5 px-4 font-semibold">调用方</th>
                <th className="py-2.5 px-4 font-semibold text-right">金额（万）</th>
                <th className="py-2.5 px-4 font-semibold">判定</th>
                <th className="py-2.5 px-4 font-semibold">触发规则与原因</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF3F9]">
              {logs.map((log) => (
                <tr key={log.id} className="hover:bg-[#F8FBFF]">
                  <td className="py-2.5 px-4 text-xs tabular-nums text-[#697D9B] whitespace-nowrap">
                    {log.createdAt.slice(0, 19).replace('T', ' ')}
                  </td>
                  <td className="py-2.5 px-4">
                    <div className="text-xs font-medium text-[#0F2544]">{log.actionName}</div>
                    <div className="text-[11px] text-[#697D9B]">{CHANNEL_LABELS[log.channel] || log.channel}</div>
                  </td>
                  <td className="py-2.5 px-4 text-xs text-[#465B78] whitespace-nowrap">
                    {log.actorName} · {log.roleCode}
                  </td>
                  <td className="py-2.5 px-4 text-xs text-right tabular-nums text-[#0F2544] whitespace-nowrap">
                    {log.amountWan !== null ? log.amountWan : '—'}
                  </td>
                  <td className="py-2.5 px-4 text-xs whitespace-nowrap">
                    <span
                      className={`font-semibold ${
                        log.outcome === 'allow'
                          ? 'text-[#065F46]'
                          : log.outcome === 'require_human'
                            ? 'text-[#B45309]'
                            : 'text-[#B91C1C]'
                      }`}
                    >
                      {OUTCOME_LABELS[log.outcome]}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-xs text-[#465B78] max-w-[340px]">
                    <div className="truncate" title={log.reason}>{log.reason}</div>
                    {log.triggeredRules.length > 0 && (
                      <div className="font-mono text-[11px] text-[#697D9B] mt-0.5 truncate">
                        {log.triggeredRules.map((r) => r.ruleCode).join(' · ')}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
