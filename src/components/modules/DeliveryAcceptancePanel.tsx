import { AlertTriangle, CheckCircle2, Copy, Download, Layers, Radar, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import type {
  DeliveryAcceptanceCheckItem,
  DeliveryAcceptanceReport,
  DeliveryCheckStatus,
  DeliveryProfileCatalogItem,
  DeliveryReadinessReport,
} from '../../types/domain';
import { btnPrimary, btnSecondary, Card, EmptyBox, KpiStrip } from '../shared/ui';

type DeliverySubTab = 'catalog' | 'probes' | 'checklist';

const STATUS_LABELS: Record<DeliveryCheckStatus, string> = {
  passed: '已通过',
  external_env_required: '外部环境待验证',
  pending: '待验收签收',
  failed: '失败阻断',
  not_applicable: '当前档位不适用',
};

const STATUS_COLORS: Record<DeliveryCheckStatus, string> = {
  passed: 'text-[#065F46]',
  external_env_required: 'text-[#B45309]',
  pending: 'text-[#465B78]',
  failed: 'text-[#B91C1C]',
  not_applicable: 'text-[#697D9B]',
};

const CATEGORY_LABELS: Record<DeliveryAcceptanceCheckItem['category'], string> = {
  deployment: '部署架构',
  security: '安全边界',
  fusion_loop: '能力融合闭环',
  external_env: '外部环境实测',
  governance: '治理与验收',
};

const MODE_LABELS: Record<DeliveryAcceptanceCheckItem['verificationMode'], string> = {
  auto: '自动探测',
  manual: '人工签收',
  external: '外部实证',
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function DeliveryAcceptancePanel({
  canManage,
  onSuccess,
  onError,
}: {
  canManage: boolean;
  onSuccess: (text: string) => void;
  onError: (err: unknown) => void;
}) {
  const [subTab, setSubTab] = useState<DeliverySubTab>('checklist');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const [profiles, setProfiles] = useState<DeliveryProfileCatalogItem[]>([]);
  const [readiness, setReadiness] = useState<DeliveryReadinessReport | null>(null);
  const [checklist, setChecklist] = useState<DeliveryAcceptanceCheckItem[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | DeliveryCheckStatus>('all');

  // Sign-off inline editor state
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftStatus, setDraftStatus] = useState<DeliveryCheckStatus>('passed');
  const [draftOwner, setDraftOwner] = useState('');
  const [draftEvidence, setDraftEvidence] = useState('');
  const [draftNote, setDraftNote] = useState('');
  const [signOffError, setSignOffError] = useState<string | null>(null);

  // Report preview
  const [reportPreview, setReportPreview] = useState<DeliveryAcceptanceReport | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [catRes, readRes, checkRes] = await Promise.all([
        apiRequest<{ activeProfile: DeliveryProfileCatalogItem; profiles: DeliveryProfileCatalogItem[] }>(
          '/admin/platform/delivery/catalog'
        ),
        apiRequest<DeliveryReadinessReport>('/admin/platform/delivery/readiness'),
        apiRequest<{ items: DeliveryAcceptanceCheckItem[] }>('/admin/platform/delivery/checklist'),
      ]);
      setProfiles(catRes.profiles || []);
      setReadiness(readRes);
      setChecklist(checkRes.items || []);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const checklistSummary = useMemo(() => {
    const counts = {
      passed: 0,
      external_env_required: 0,
      pending: 0,
      failed: 0,
      not_applicable: 0,
    };
    for (const item of checklist) {
      counts[item.status] += 1;
    }
    return counts;
  }, [checklist]);

  const filteredChecklist = useMemo(() => {
    if (statusFilter === 'all') return checklist;
    return checklist.filter((item) => item.status === statusFilter);
  }, [checklist, statusFilter]);

  const openSignOff = (item: DeliveryAcceptanceCheckItem) => {
    setEditingKey(item.checkKey);
    setDraftStatus(item.status === 'external_env_required' ? 'external_env_required' : item.status);
    setDraftOwner(item.ownerName || '');
    setDraftEvidence(item.evidenceSummary || '');
    setDraftNote(item.note || '');
    setSignOffError(null);
  };

  const handleSaveSignOff = async (item: DeliveryAcceptanceCheckItem) => {
    if (item.verificationMode === 'external' && draftStatus === 'passed') {
      const evidenceLen = draftEvidence.trim().length;
      const noteLen = draftNote.trim().length;
      if (evidenceLen < 4 && noteLen < 4) {
        setSignOffError('外部环境实证项标记为「已通过」时，必须填写至少 4 字的实测证据摘要或备注。');
        return;
      }
    }
    setSignOffError(null);
    setBusy(`sign_${item.checkKey}`);
    try {
      await apiRequest<DeliveryAcceptanceCheckItem>(
        `/admin/platform/delivery/checklist/${encodeURIComponent(item.checkKey)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            status: draftStatus,
            evidenceSummary: draftEvidence.trim(),
            ownerName: draftOwner.trim(),
            note: draftNote.trim(),
          }),
        }
      );
      setEditingKey(null);
      onSuccess(`已更新验收项「${item.title}」签收状态为：${STATUS_LABELS[draftStatus]}`);
      await loadAll();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleExportReport = async () => {
    setBusy('export_report');
    try {
      const report = await apiRequest<DeliveryAcceptanceReport>('/admin/platform/delivery/report');
      setReportPreview(report);
      const blob = new Blob([report.markdownSummary], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `haflow-delivery-acceptance-${report.activeProfile.profileId}-${new Date().toISOString().slice(0, 10)}.md`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onSuccess('已生成并下载客户验收报告（Markdown），下方同步提供在线预览。');
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleCopyMarkdown = async () => {
    if (!reportPreview?.markdownSummary) return;
    try {
      await navigator.clipboard?.writeText(reportPreview.markdownSummary);
      onSuccess('已复制验收报告 Markdown 内容到剪贴板');
    } catch {
      onError(new Error('浏览器未允许写入剪贴板，请直接查看下方预览内容'));
    }
  };

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-[15px] font-semibold text-[#0D306F]">标准化客户交付与验收签收中心</div>
            <p className="text-xs text-[#697D9B] mt-0.5">
              对齐 E9 Lite 审批副驾与完整 AI 智能中枢分层定位，聚合实时就绪探针、Phase 1–4 真实资产指标与 12 项验收签收单。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => void loadAll()} disabled={loading} className={btnSecondary}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新探针
            </button>
            <button type="button" onClick={() => void handleExportReport()} disabled={busy === 'export_report'} className={btnPrimary}>
              <Download className="w-3.5 h-3.5" />
              {busy === 'export_report' ? '生成中...' : '导出验收报告'}
            </button>
          </div>
        </div>

        {readiness && (
          <div className="text-xs text-[#465B78] flex flex-wrap items-center gap-x-2 gap-y-1 pt-2 border-t border-[#E4EBF5] tabular-nums">
            <span className="font-semibold text-[#0F2544]">当前档位：{readiness.profileLabel}</span>
            <span className="font-mono">({readiness.profileId})</span>
            <span className="text-[#CBD8EA]">·</span>
            <span className={readiness.aiHubComplete ? 'text-[#065F46] font-semibold' : 'text-[#B45309] font-semibold'}>
              {readiness.aiHubComplete ? '完整 AI 智能中枢' : '场景副驾（非完整中枢）'}
            </span>
            <span className="text-[#CBD8EA]">·</span>
            <span>试点就绪：{readiness.readyForPilot ? '是' : '否'}</span>
            <span className="text-[#CBD8EA]">·</span>
            <span>生产就绪：{readiness.readyForProduction ? '是' : '待补齐外部实证/门禁'}</span>
            <span className="text-[#CBD8EA]">·</span>
            <span>最新迁移：{readiness.metrics.latestMigration || '—'}</span>
          </div>
        )}
      </Card>

      {readiness && !readiness.aiHubComplete && readiness.positioningGapWarning && (
        <div className="p-3.5 rounded-lg border border-amber-300 bg-amber-50 flex items-start gap-2.5 text-[13px] text-amber-900">
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-semibold">交付定位差异提醒</div>
            <div className="text-xs leading-relaxed">{readiness.positioningGapWarning}</div>
            <div className="text-xs font-mono text-amber-950">
              升级命令提示：HAFLOW_ENABLED_PACKS={readiness.upgradeTargetProfile || 'ai-hub'}
            </div>
          </div>
        </div>
      )}

      <KpiStrip
        items={[
          { label: '探针通过', value: readiness?.summary.passedCount ?? 0, sub: `总探针 ${readiness?.summary.totalProbes ?? 0}` },
          { label: '外部待验证', value: checklistSummary.external_env_required, sub: `探针待验 ${readiness?.summary.externalEnvRequiredCount ?? 0}` },
          { label: '待签收', value: checklistSummary.pending },
          { label: '失败阻断', value: checklistSummary.failed },
          { label: '不适用', value: checklistSummary.not_applicable },
        ]}
      />

      <Card className="overflow-hidden">
        <div className="bg-[#F4F7FB] border-b border-[#DCE5F2] px-4 py-2 flex flex-wrap items-center gap-1.5">
          {[
            { id: 'checklist' as const, label: `客户验收签收清单 (${checklist.length})`, icon: CheckCircle2 },
            { id: 'probes' as const, label: `实时就绪探针 (${readiness?.probes.length ?? 0})`, icon: Radar },
            { id: 'catalog' as const, label: `交付分层矩阵 (${profiles.length})`, icon: Layers },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[13px] transition-colors whitespace-nowrap tabular-nums cursor-pointer ${
                  active
                    ? 'bg-white text-[#0D306F] font-semibold border border-[#C6D8EE] shadow-2xs'
                    : 'text-[#465B78] font-medium border border-transparent hover:text-[#0F2544] hover:bg-white/60'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="p-4 space-y-4">
          {subTab === 'catalog' && (
            <>
              {profiles.length === 0 ? (
                <EmptyBox title="未加载到交付分层目录" />
              ) : (
                <div className="overflow-x-auto border border-[#DCE5F2] rounded-lg">
                  <table className="w-full text-xs border-collapse">
                    <thead className="bg-[#F4F7FB] text-left text-[#697D9B] border-b border-[#DCE5F2]">
                      <tr>
                        <th className="py-2.5 px-3 font-medium">交付档位</th>
                        <th className="py-2.5 px-3 font-medium">启用能力包</th>
                        <th className="py-2.5 px-3 font-medium">完整中枢</th>
                        <th className="py-2.5 px-3 font-medium">核心能力与定位</th>
                        <th className="py-2.5 px-3 font-medium">边界与升级目标</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E4EBF5] bg-white align-top">
                      {profiles.map((p) => (
                        <tr key={p.profileId} className={p.active ? 'bg-[#F4F8FE]' : ''}>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <div className="font-semibold text-[13px] text-[#0F2544]">
                              {p.profileLabel}
                              {p.active && <span className="ml-2 text-xs text-[#21569E]">当前运行</span>}
                            </div>
                            <div className="font-mono text-[#697D9B] mt-0.5">{p.profileId}</div>
                          </td>
                          <td className="py-3 px-3 font-mono text-[#465B78] max-w-[190px]">
                            {p.enabledPacks.join(', ')}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap font-semibold">
                            <span className={p.aiHubComplete ? 'text-[#065F46]' : 'text-[#B45309]'}>
                              {p.aiHubComplete ? '是' : '否（场景包）'}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-[#465B78] max-w-xs space-y-1">
                            <div className="text-[#0F2544] font-medium">{p.positioning}</div>
                            <div>适用：{p.recommendedFor}</div>
                            {p.highlights.length > 0 && (
                              <div className="text-[#697D9B]">亮点：{p.highlights.join('；')}</div>
                            )}
                          </td>
                          <td className="py-3 px-3 text-[#465B78] max-w-xs space-y-1">
                            {p.limitations.length > 0 ? (
                              <div>边界：{p.limitations.join('；')}</div>
                            ) : (
                              <div>无功能裁剪边界（外部凭据按实配置）</div>
                            )}
                            {p.upgradeTargetProfile && (
                              <div className="text-[#21569E] font-medium font-mono">
                                建议升级：{p.upgradeTargetProfile}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}

          {subTab === 'probes' && readiness && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 text-xs tabular-nums">
                {[
                  { label: '自定义技能', value: readiness.metrics.customSkillCount },
                  { label: '技能版本快照', value: readiness.metrics.skillVersionCount },
                  { label: '评估用例数', value: readiness.metrics.skillEvalCaseCount },
                  { label: '评估运行数', value: readiness.metrics.skillEvalRunCount },
                  { label: '技能执行轨迹', value: readiness.metrics.skillTraceCount },
                  { label: '本体对象类型', value: readiness.metrics.ontologyObjectCount },
                  { label: '本体有向关系', value: readiness.metrics.ontologyRelationCount },
                  { label: '授权代理授权书', value: readiness.metrics.delegationGrantCount },
                  { label: '电子围栏日志', value: readiness.metrics.fenceLogCount },
                ].map((m) => (
                  <div key={m.label} className="p-3 rounded-lg border border-[#DCE5F2] bg-[#F7FAFE]">
                    <div className="text-[#697D9B]">{m.label}</div>
                    <div className="text-[18px] font-semibold text-[#0D306F] mt-1">{m.value}</div>
                  </div>
                ))}
              </div>

              <div className="overflow-x-auto border border-[#DCE5F2] rounded-lg">
                <table className="w-full text-xs border-collapse">
                  <thead className="bg-[#F4F7FB] text-left text-[#697D9B] border-b border-[#DCE5F2]">
                    <tr>
                      <th className="py-2 px-3 font-medium">探测项</th>
                      <th className="py-2 px-3 font-medium">状态</th>
                      <th className="py-2 px-3 font-medium">依赖能力包</th>
                      <th className="py-2 px-3 font-medium">实测明细</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E4EBF5] bg-white">
                    {readiness.probes.map((probe) => (
                      <tr key={probe.key}>
                        <td className="py-2.5 px-3 font-medium text-[#0F2544] whitespace-nowrap">
                          {probe.label}
                          {probe.requiresExternalEnv && (
                            <span className="ml-1.5 text-[11px] text-[#B45309] font-normal">需外部环境</span>
                          )}
                        </td>
                        <td className={`py-2.5 px-3 font-semibold whitespace-nowrap ${STATUS_COLORS[probe.status]}`}>
                          {STATUS_LABELS[probe.status]}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[#697D9B] whitespace-nowrap">
                          {probe.requiredPacks.join(', ') || 'core'}
                        </td>
                        <td className="py-2.5 px-3 text-[#465B78]">{probe.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {subTab === 'checklist' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[#697D9B]">按状态筛选：</span>
                  <select
                    aria-label="按验收状态筛选"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as 'all' | DeliveryCheckStatus)}
                    className="h-8 px-2.5 rounded-lg border border-[#C6D8EE] bg-white text-[13px]"
                  >
                    <option value="all">全部 ({checklist.length})</option>
                    <option value="passed">已通过 ({checklistSummary.passed})</option>
                    <option value="external_env_required">外部环境待验证 ({checklistSummary.external_env_required})</option>
                    <option value="pending">待验收签收 ({checklistSummary.pending})</option>
                    <option value="failed">失败阻断 ({checklistSummary.failed})</option>
                    <option value="not_applicable">不适用 ({checklistSummary.not_applicable})</option>
                  </select>
                </div>
                <span className="text-[#697D9B]">
                  注：外部环境实证项标记为「已通过」时须填写实测证据摘要或备注（严禁空口签收）。
                </span>
              </div>

              {filteredChecklist.length === 0 ? (
                <EmptyBox title="当前筛选条件下无验收条目" />
              ) : (
                <div className="divide-y divide-[#E4EBF5] border border-[#DCE5F2] rounded-lg bg-white overflow-hidden">
                  {filteredChecklist.map((item) => {
                    const isEditing = editingKey === item.checkKey;
                    return (
                      <div key={item.checkKey} className="p-3.5 space-y-2.5">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1 min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
                              <span className="font-mono text-xs text-[#697D9B]">{item.phase}</span>
                              <span className="font-semibold text-[#0F2544]">{item.title}</span>
                              <span className="text-[#CBD8EA]">·</span>
                              <span className={`font-semibold ${STATUS_COLORS[item.status]}`}>
                                {STATUS_LABELS[item.status]}
                              </span>
                              <span className="text-[#CBD8EA]">·</span>
                              <span className="text-xs text-[#697D9B]">
                                {CATEGORY_LABELS[item.category]} / {MODE_LABELS[item.verificationMode]}
                              </span>
                            </div>
                            <p className="text-xs text-[#465B78] leading-relaxed">{item.description}</p>
                            <div className="text-xs text-[#697D9B] flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                              {item.ownerName && <span>签收人：{item.ownerName}</span>}
                              {item.signedAt && <span>签收时间：{formatDateTime(item.signedAt)}</span>}
                              {item.evidenceSummary && <span className="text-[#0F2544]">证据：{item.evidenceSummary}</span>}
                              {item.note && <span>备注：{item.note}</span>}
                            </div>
                          </div>
                          {canManage && (
                            <button
                              type="button"
                              onClick={() => (isEditing ? setEditingKey(null) : openSignOff(item))}
                              className={btnSecondary}
                            >
                              {isEditing ? '收起' : '签收 / 更新'}
                            </button>
                          )}
                        </div>

                        {isEditing && canManage && (
                          <div className="p-3 rounded-lg border border-[#C6D8EE] bg-[#F7FAFE] space-y-2.5 text-xs">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              <label className="space-y-1 block">
                                <span className="text-[#465B78] font-medium">签收结论</span>
                                <select
                                  value={draftStatus}
                                  onChange={(e) => setDraftStatus(e.target.value as DeliveryCheckStatus)}
                                  className="w-full h-9 px-3 rounded-lg border border-[#C6D8EE] bg-white text-[13px]"
                                >
                                  <option value="passed">已通过 (passed)</option>
                                  <option value="external_env_required">外部环境待验证</option>
                                  <option value="pending">待验收签收</option>
                                  <option value="failed">失败阻断</option>
                                  <option value="not_applicable">当前档位不适用</option>
                                </select>
                              </label>
                              <label className="space-y-1 block">
                                <span className="text-[#465B78] font-medium">验收责任人</span>
                                <input
                                  value={draftOwner}
                                  onChange={(e) => setDraftOwner(e.target.value)}
                                  placeholder="如：张伟（交付项目经理）"
                                  className="w-full h-9 px-3 rounded-lg border border-[#C6D8EE] bg-white text-[13px]"
                                />
                              </label>
                            </div>
                            <label className="space-y-1 block">
                              <span className="text-[#465B78] font-medium">
                                实测证据摘要 {item.verificationMode === 'external' && draftStatus === 'passed' ? '（必填 ≥ 4 字）' : ''}
                              </span>
                              <input
                                value={draftEvidence}
                                onChange={(e) => setDraftEvidence(e.target.value)}
                                placeholder="如：2026-12-21 现场泛微 E9 测试环境实测 3 笔报销单审批通过，回执 ID..."
                                className="w-full h-9 px-3 rounded-lg border border-[#C6D8EE] bg-white text-[13px]"
                              />
                            </label>
                            <label className="space-y-1 block">
                              <span className="text-[#465B78] font-medium">备注说明</span>
                              <textarea
                                rows={2}
                                value={draftNote}
                                onChange={(e) => setDraftNote(e.target.value)}
                                placeholder="记录遗留问题、边界或整改计划"
                                className="w-full p-2.5 rounded-lg border border-[#C6D8EE] bg-white text-[13px]"
                              />
                            </label>
                            {signOffError && (
                              <div className="text-[#B91C1C] font-medium">{signOffError}</div>
                            )}
                            <div className="flex items-center justify-end gap-2">
                              <button type="button" onClick={() => setEditingKey(null)} className={btnSecondary}>
                                取消
                              </button>
                              <button
                                type="button"
                                disabled={busy === `sign_${item.checkKey}`}
                                onClick={() => void handleSaveSignOff(item)}
                                className={btnPrimary}
                              >
                                {busy === `sign_${item.checkKey}` ? '保存中...' : '保存签收'}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </Card>

      {reportPreview && (
        <Card className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[14px] font-semibold text-[#0D306F]">验收报告预览（Markdown）</div>
              <div className="text-xs text-[#697D9B] tabular-nums">
                生成时间：{formatDateTime(reportPreview.generatedAt)} · 档位：{reportPreview.activeProfile.profileLabel}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => void handleCopyMarkdown()} className={btnSecondary}>
                <Copy className="w-3.5 h-3.5" />
                复制 Markdown
              </button>
              <button type="button" onClick={() => setReportPreview(null)} className={btnSecondary}>
                关闭预览
              </button>
            </div>
          </div>
          {reportPreview.honestBoundaries.length > 0 && (
            <div className="p-3 rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] text-xs text-[#465B78] space-y-1">
              <div className="font-semibold text-[#0D306F]">诚实边界声明</div>
              {reportPreview.honestBoundaries.map((line, i) => (
                <div key={i}>• {line}</div>
              ))}
            </div>
          )}
          <pre className="p-3.5 rounded-lg border border-[#DCE5F2] bg-[#0F1E36] text-[#E6EEF9] text-xs leading-relaxed overflow-x-auto max-h-96 whitespace-pre-wrap font-mono">
            {reportPreview.markdownSummary}
          </pre>
        </Card>
      )}
    </div>
  );
}
