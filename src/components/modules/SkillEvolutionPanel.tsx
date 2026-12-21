import {
  ArrowUpRight,
  CheckCircle2,
  FlaskConical,
  History,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import type {
  EnterpriseCustomSkill,
  EnterpriseSkillInfo,
  SkillEvalCase,
  SkillEvalExpectedStatus,
  SkillEvalRunRecord,
  SkillEvolutionOverview,
  SkillExecutionTraceRecord,
  SkillTraceFeedbackLabel,
  SkillVersionSnapshot,
} from '../../types/domain';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, KpiStrip } from '../shared/ui';

type EvoSubTab = 'evals' | 'versions' | 'traces' | 'replay';

const RUN_MODE_LABELS: Record<SkillEvalRunRecord['runMode'], string> = {
  eval_suite: '评估套件',
  historical_replay: '历史回放',
  candidate_compare: '候选对比',
};

const FEEDBACK_LABELS: Record<SkillTraceFeedbackLabel, string> = {
  helpful: '有帮助',
  unhelpful: '无帮助',
  corrected: '已人工修正',
};

const VERSION_STATUS_LABELS: Record<SkillVersionSnapshot['status'], string> = {
  active: '当前生效',
  draft: '草稿',
  archived: '已归档',
};

const SEVERITY_TEXT: Record<'high' | 'medium' | 'low', string> = {
  high: 'text-[#B91C1C]',
  medium: 'text-[#B45309]',
  low: 'text-[#174A8D]',
};

const SEVERITY_LABEL: Record<'high' | 'medium' | 'low', string> = {
  high: '高优先级',
  medium: '建议关注',
  low: '提示',
};

function parseCsvList(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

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

function formatPercent(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || Number.isNaN(rate)) return '—';
  return `${Math.round(rate * 100)}%`;
}

export function SkillEvolutionPanel({
  canManage,
  onSuccess,
  onError,
}: {
  canManage: boolean;
  onSuccess: (text: string) => void;
  onError: (err: unknown) => void;
}) {
  const [subTab, setSubTab] = useState<EvoSubTab>('evals');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const [catalog, setCatalog] = useState<EnterpriseSkillInfo[]>([]);
  const [customSkills, setCustomSkills] = useState<EnterpriseCustomSkill[]>([]);
  const [selectedSkillName, setSelectedSkillName] = useState<string>('');

  const [overview, setOverview] = useState<SkillEvolutionOverview | null>(null);
  const [cases, setCases] = useState<SkillEvalCase[]>([]);
  const [runs, setRuns] = useState<SkillEvalRunRecord[]>([]);
  const [traces, setTraces] = useState<SkillExecutionTraceRecord[]>([]);
  const [versions, setVersions] = useState<SkillVersionSnapshot[]>([]);

  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [baselineRunId, setBaselineRunId] = useState<string>('');
  const [minPassRate, setMinPassRate] = useState<number>(0.8);
  const [replayLimit, setReplayLimit] = useState<number>(10);

  // Case create / edit form
  const [showCaseForm, setShowCaseForm] = useState(false);
  const [editingCaseId, setEditingCaseId] = useState<string | null>(null);
  const [caseTitle, setCaseTitle] = useState('');
  const [caseDescription, setCaseDescription] = useState('');
  const [caseInputText, setCaseInputText] = useState('{}');
  const [caseExpectedStatus, setCaseExpectedStatus] = useState<SkillEvalExpectedStatus>('succeeded');
  const [caseExpectedKeywords, setCaseExpectedKeywords] = useState('');
  const [caseForbiddenKeywords, setCaseForbiddenKeywords] = useState('');
  const [caseMinEvidence, setCaseMinEvidence] = useState<number>(0);
  const [confirmDeleteCaseId, setConfirmDeleteCaseId] = useState<string | null>(null);

  // Version snapshot / rollback state
  const [snapshotVersion, setSnapshotVersion] = useState('');
  const [snapshotSummary, setSnapshotSummary] = useState('');
  const [confirmRollbackId, setConfirmRollbackId] = useState<string | null>(null);

  // Trace filters / inline feedback
  const [traceStatusFilter, setTraceStatusFilter] = useState<'all' | 'succeeded' | 'failed'>('all');
  const [traceFeedbackFilter, setTraceFeedbackFilter] = useState<'all' | SkillTraceFeedbackLabel>('all');
  const [feedbackDraftId, setFeedbackDraftId] = useState<string | null>(null);
  const [feedbackNoteDraft, setFeedbackNoteDraft] = useState('');

  const selectedCustomSkill = useMemo(
    () => customSkills.find((s) => s.skillName === selectedSkillName) || null,
    [customSkills, selectedSkillName]
  );

  const selectedSkillInfo = useMemo(
    () => catalog.find((s) => s.name === selectedSkillName) || null,
    [catalog, selectedSkillName]
  );

  const loadCatalog = useCallback(async () => {
    const res = await apiRequest<{
      catalog: EnterpriseSkillInfo[];
      customSkills: EnterpriseCustomSkill[];
    }>('/admin/platform/skills');
    const nextCatalog = res.catalog || [];
    const nextCustom = res.customSkills || [];
    setCatalog(nextCatalog);
    setCustomSkills(nextCustom);
    setSelectedSkillName((prev) => {
      if (prev && (nextCatalog.some((s) => s.name === prev) || nextCustom.some((s) => s.skillName === prev))) {
        return prev;
      }
      if (nextCustom.length > 0) return nextCustom[0].skillName;
      if (nextCatalog.length > 0) return nextCatalog[0].name;
      return '';
    });
  }, []);

  const loadSkillData = useCallback(
    async (skillName: string, customId: string | null) => {
      if (!skillName) {
        setOverview(null);
        setCases([]);
        setRuns([]);
        setTraces([]);
        setVersions([]);
        return;
      }
      const q = `skillName=${encodeURIComponent(skillName)}`;
      const traceParams = new URLSearchParams({ skillName, limit: '50' });
      if (traceStatusFilter !== 'all') traceParams.set('status', traceStatusFilter);
      if (traceFeedbackFilter !== 'all') traceParams.set('feedbackLabel', traceFeedbackFilter);

      const [ovRes, casesRes, runsRes, tracesRes, verRes] = await Promise.all([
        apiRequest<SkillEvolutionOverview>(`/admin/platform/skill-evals/overview?${q}`),
        apiRequest<{ items: SkillEvalCase[] }>(`/admin/platform/skill-evals/cases?${q}`),
        apiRequest<{ items: SkillEvalRunRecord[] }>(`/admin/platform/skill-evals/runs?${q}&limit=30`),
        apiRequest<{ items: SkillExecutionTraceRecord[] }>(`/admin/platform/skill-traces?${traceParams.toString()}`),
        customId
          ? apiRequest<{ items: SkillVersionSnapshot[] }>(`/admin/platform/skills/${encodeURIComponent(customId)}/versions`)
          : Promise.resolve({ items: [] as SkillVersionSnapshot[] }),
      ]);
      setOverview(ovRes);
      setCases(casesRes.items || []);
      setRuns(runsRes.items || []);
      setTraces(tracesRes.items || []);
      setVersions(verRes.items || []);
      setBaselineRunId((prev) => {
        if (prev && (runsRes.items || []).some((r) => r.id === prev)) return prev;
        return '';
      });
    },
    [traceStatusFilter, traceFeedbackFilter]
  );

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      await loadCatalog();
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [loadCatalog, onError]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (!selectedSkillName) return;
    let cancelled = false;
    void (async () => {
      try {
        await loadSkillData(selectedSkillName, selectedCustomSkill?.id || null);
      } catch (err) {
        if (!cancelled) onError(err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedSkillName, selectedCustomSkill?.id, loadSkillData, onError]);

  const resetCaseForm = () => {
    setEditingCaseId(null);
    setCaseTitle('');
    setCaseDescription('');
    setCaseInputText('{}');
    setCaseExpectedStatus('succeeded');
    setCaseExpectedKeywords('');
    setCaseForbiddenKeywords('');
    setCaseMinEvidence(0);
    setShowCaseForm(false);
  };

  const openEditCase = (item: SkillEvalCase) => {
    setEditingCaseId(item.id);
    setCaseTitle(item.title);
    setCaseDescription(item.description || '');
    setCaseInputText(JSON.stringify(item.input || {}, null, 2));
    setCaseExpectedStatus(item.expectedStatus);
    setCaseExpectedKeywords((item.expectedKeywords || []).join(', '));
    setCaseForbiddenKeywords((item.forbiddenKeywords || []).join(', '));
    setCaseMinEvidence(item.minEvidenceCount || 0);
    setShowCaseForm(true);
  };

  const handleSaveCase = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedSkillName) return;
    let parsedInput: Record<string, unknown> = {};
    try {
      const val = JSON.parse(caseInputText || '{}');
      if (!val || typeof val !== 'object' || Array.isArray(val)) {
        onError(new Error('用例输入必须是 JSON 对象'));
        return;
      }
      parsedInput = val as Record<string, unknown>;
    } catch {
      onError(new Error('用例输入 JSON 格式无效'));
      return;
    }

    setBusy('save_case');
    try {
      const payload = {
        skillName: selectedSkillName,
        title: caseTitle.trim(),
        description: caseDescription.trim(),
        input: parsedInput,
        expectedStatus: caseExpectedStatus,
        expectedKeywords: parseCsvList(caseExpectedKeywords),
        forbiddenKeywords: parseCsvList(caseForbiddenKeywords),
        minEvidenceCount: Number.isFinite(caseMinEvidence) ? Math.max(0, Math.floor(caseMinEvidence)) : 0,
      };
      if (editingCaseId) {
        await apiRequest<SkillEvalCase>(`/admin/platform/skill-evals/cases/${encodeURIComponent(editingCaseId)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        onSuccess(`已更新评估用例「${payload.title}」`);
      } else {
        await apiRequest<SkillEvalCase>('/admin/platform/skill-evals/cases', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onSuccess(`已新增评估用例「${payload.title}」`);
      }
      resetCaseForm();
      await loadSkillData(selectedSkillName, selectedCustomSkill?.id || null);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleToggleCase = async (item: SkillEvalCase) => {
    setBusy(`toggle_${item.id}`);
    try {
      await apiRequest<SkillEvalCase>(`/admin/platform/skill-evals/cases/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !item.enabled }),
      });
      onSuccess(`已${item.enabled ? '停用' : '启用'}用例「${item.title}」`);
      await loadSkillData(selectedSkillName, selectedCustomSkill?.id || null);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteCase = async (item: SkillEvalCase) => {
    setBusy(`del_${item.id}`);
    try {
      await apiRequest(`/admin/platform/skill-evals/cases/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
      });
      setConfirmDeleteCaseId(null);
      onSuccess(`已删除评估用例「${item.title}」`);
      await loadSkillData(selectedSkillName, selectedCustomSkill?.id || null);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleRunEvalSuite = async () => {
    if (!selectedSkillName) return;
    setBusy('run_eval');
    try {
      const run = await apiRequest<SkillEvalRunRecord>('/admin/platform/skill-evals/run', {
        method: 'POST',
        body: JSON.stringify({
          skillName: selectedSkillName,
          baselineRunId: baselineRunId || undefined,
          minPassRate,
        }),
      });
      setExpandedRunId(run.id);
      onSuccess(
        `评估完成：${run.passedCases}/${run.totalCases} 通过（${formatPercent(run.passRate)}），门禁${run.passedGate ? '通过' : '未通过'}`
      );
      await loadSkillData(selectedSkillName, selectedCustomSkill?.id || null);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleReplay = async () => {
    if (!selectedSkillName) return;
    setBusy('replay');
    try {
      const run = await apiRequest<SkillEvalRunRecord>('/admin/platform/skill-evals/replay', {
        method: 'POST',
        body: JSON.stringify({
          skillName: selectedSkillName,
          limit: replayLimit,
          minPassRate,
        }),
      });
      setExpandedRunId(run.id);
      onSuccess(
        `历史回放完成：共 ${run.totalCases} 条轨迹，通过 ${run.passedCases} 条（${formatPercent(run.passRate)}），回归 ${run.regressionCount} 条`
      );
      await loadSkillData(selectedSkillName, selectedCustomSkill?.id || null);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleCreateSnapshot = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedCustomSkill) return;
    setBusy('snapshot');
    try {
      const snap = await apiRequest<SkillVersionSnapshot>(
        `/admin/platform/skills/${encodeURIComponent(selectedCustomSkill.id)}/versions/snapshot`,
        {
          method: 'POST',
          body: JSON.stringify({
            version: snapshotVersion.trim() || undefined,
            changeSummary: snapshotSummary.trim() || '管理员手动创建版本快照',
            markActive: true,
          }),
        }
      );
      setSnapshotVersion('');
      setSnapshotSummary('');
      onSuccess(`已为「${selectedCustomSkill.displayName}」创建版本快照 ${snap.version}`);
      await loadCatalog();
      await loadSkillData(selectedSkillName, selectedCustomSkill.id);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleRollback = async (ver: SkillVersionSnapshot) => {
    if (!selectedCustomSkill) return;
    setBusy(`rollback_${ver.id}`);
    try {
      const res = await apiRequest<{ restoredFromVersion: string; activeSnapshot: SkillVersionSnapshot }>(
        `/admin/platform/skills/${encodeURIComponent(selectedCustomSkill.id)}/versions/${encodeURIComponent(ver.id)}/rollback`,
        { method: 'POST' }
      );
      setConfirmRollbackId(null);
      onSuccess(`已回滚至版本 ${res.restoredFromVersion}，并生成新当前快照 ${res.activeSnapshot.version}`);
      await loadCatalog();
      await loadSkillData(selectedSkillName, selectedCustomSkill.id);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleSubmitFeedback = async (trace: SkillExecutionTraceRecord, label: SkillTraceFeedbackLabel) => {
    setBusy(`fb_${trace.id}`);
    try {
      await apiRequest<SkillExecutionTraceRecord>(
        `/admin/platform/skill-traces/${encodeURIComponent(trace.id)}/feedback`,
        {
          method: 'POST',
          body: JSON.stringify({
            label,
            note: feedbackDraftId === trace.id ? feedbackNoteDraft.trim() : '',
          }),
        }
      );
      setFeedbackDraftId(null);
      setFeedbackNoteDraft('');
      onSuccess(`已标记执行轨迹反馈：${FEEDBACK_LABELS[label]}`);
      await loadSkillData(selectedSkillName, selectedCustomSkill?.id || null);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handlePromoteTrace = async (trace: SkillExecutionTraceRecord) => {
    setBusy(`promote_${trace.id}`);
    try {
      const created = await apiRequest<SkillEvalCase>(
        `/admin/platform/skill-traces/${encodeURIComponent(trace.id)}/promote-eval`,
        {
          method: 'POST',
          body: JSON.stringify({
            title: `轨迹沉淀：${trace.skillName} (${trace.id.slice(-6)})`,
            expectedStatus: trace.status,
            minEvidenceCount: Math.max(0, trace.evidenceCount),
          }),
        }
      );
      onSuccess(`已沉淀为评估用例「${created.title}」`);
      await loadSkillData(selectedSkillName, selectedCustomSkill?.id || null);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const replayRuns = useMemo(() => runs.filter((r) => r.runMode === 'historical_replay'), [runs]);
  const evalRuns = useMemo(() => runs.filter((r) => r.runMode !== 'historical_replay'), [runs]);

  const skillOptions = useMemo(() => {
    const map = new Map<string, { name: string; label: string; isCustom: boolean }>();
    for (const s of customSkills) {
      map.set(s.skillName, { name: s.skillName, label: `${s.displayName}（自定义）`, isCustom: true });
    }
    for (const s of catalog) {
      if (!map.has(s.name)) {
        map.set(s.name, { name: s.name, label: `${s.displayName}（内置）`, isCustom: false });
      }
    }
    return Array.from(map.values());
  }, [catalog, customSkills]);

  const renderRunList = (list: SkillEvalRunRecord[], emptyText: string) => {
    if (list.length === 0) {
      return <EmptyBox title={emptyText} />;
    }
    return (
      <div className="divide-y divide-[#E4EBF5] border border-[#DCE5F2] rounded-lg bg-white overflow-hidden">
        {list.map((run) => {
          const isOpen = expandedRunId === run.id;
          return (
            <div key={run.id}>
              <button
                type="button"
                onClick={() => setExpandedRunId(isOpen ? null : run.id)}
                className="w-full text-left px-4 py-3 hover:bg-[#F7FAFE] transition-colors flex flex-wrap items-center justify-between gap-3 cursor-pointer"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2 text-[13px]">
                    <span className="font-semibold text-[#0F2544]">{RUN_MODE_LABELS[run.runMode]}</span>
                    <span className="font-mono text-xs text-[#465B78]">{run.skillVersion}</span>
                    <span className="text-[#CBD8EA]">·</span>
                    <span className={`font-semibold ${run.passedGate ? 'text-[#065F46]' : 'text-[#B91C1C]'}`}>
                      {run.passedGate ? '门禁通过' : '门禁未通过'}
                    </span>
                    {run.regressionCount > 0 && (
                      <>
                        <span className="text-[#CBD8EA]">·</span>
                        <span className="text-[#B91C1C] font-medium tabular-nums">
                          回归 {run.regressionCount}
                        </span>
                      </>
                    )}
                    {run.improvementCount > 0 && (
                      <>
                        <span className="text-[#CBD8EA]">·</span>
                        <span className="text-[#065F46] font-medium tabular-nums">
                          改进 {run.improvementCount}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="text-xs text-[#697D9B] tabular-nums">
                    {formatDateTime(run.createdAt)} · 执行人 {run.actorName} · 平均耗时 {Math.round(run.avgDurationMs)}ms · 平均证据 {run.avgEvidenceCount.toFixed(1)}
                    {run.summary?.baselineVersion ? ` · 对比基线 ${run.summary.baselineVersion}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-4 text-[13px] tabular-nums shrink-0">
                  <span className="text-[#0F2544] font-semibold">
                    {run.passedCases}/{run.totalCases} ({formatPercent(run.passRate)})
                  </span>
                  <span className="text-xs text-[#21569E] font-medium">{isOpen ? '收起明细' : '查看明细'}</span>
                </div>
              </button>
              {isOpen && (
                <div className="border-t border-[#E4EBF5] bg-[#F8FAFD] px-4 py-3 space-y-2">
                  {run.summary?.passRateDelta !== null && run.summary?.passRateDelta !== undefined && (
                    <div className="text-xs text-[#465B78] tabular-nums">
                      对比基线变化：通过率 {run.summary.passRateDelta >= 0 ? '+' : ''}
                      {(run.summary.passRateDelta * 100).toFixed(1)}% · 平均证据变化{' '}
                      {(run.summary.avgEvidenceDelta ?? 0) >= 0 ? '+' : ''}
                      {(run.summary.avgEvidenceDelta ?? 0).toFixed(2)} · 平均耗时变化{' '}
                      {(run.summary.avgDurationDeltaMs ?? 0) >= 0 ? '+' : ''}
                      {Math.round(run.summary.avgDurationDeltaMs ?? 0)}ms
                    </div>
                  )}
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs border-collapse">
                      <thead>
                        <tr className="text-left text-[#697D9B] border-b border-[#DCE5F2]">
                          <th className="py-1.5 pr-3 font-medium">用例 / 轨迹</th>
                          <th className="py-1.5 px-2 font-medium">结果</th>
                          <th className="py-1.5 px-2 font-medium">变化</th>
                          <th className="py-1.5 px-2 font-medium">状态 / 证据</th>
                          <th className="py-1.5 px-2 font-medium">耗时</th>
                          <th className="py-1.5 pl-2 font-medium">失败原因 / 摘要</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E4EBF5]">
                        {run.caseResults.map((cr) => (
                          <tr key={cr.caseId} className="align-top">
                            <td className="py-2 pr-3 font-medium text-[#0F2544]">{cr.title}</td>
                            <td className={`py-2 px-2 font-semibold whitespace-nowrap ${cr.passed ? 'text-[#065F46]' : 'text-[#B91C1C]'}`}>
                              {cr.passed ? '通过' : '未通过'}
                            </td>
                            <td className="py-2 px-2 whitespace-nowrap text-[#465B78]">
                              {cr.changeType === 'regression' ? (
                                <span className="text-[#B91C1C] font-semibold">回归</span>
                              ) : cr.changeType === 'improvement' ? (
                                <span className="text-[#065F46] font-semibold">改进</span>
                              ) : cr.changeType === 'new' ? (
                                '新增'
                              ) : (
                                '持平'
                              )}
                            </td>
                            <td className="py-2 px-2 whitespace-nowrap tabular-nums text-[#465B78]">
                              {cr.actualStatus} · 证据 {cr.actualEvidenceCount}/{cr.minEvidenceCount}
                            </td>
                            <td className="py-2 px-2 whitespace-nowrap tabular-nums text-[#465B78]">
                              {Math.round(cr.durationMs)}ms
                            </td>
                            <td className="py-2 pl-2 text-[#465B78] max-w-md">
                              {cr.reasons.length > 0 ? (
                                <div className="text-[#B91C1C]">{cr.reasons.join('；')}</div>
                              ) : (
                                <div className="truncate" title={cr.summary}>{cr.summary || '—'}</div>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-[15px] font-semibold text-[#0D306F]">技能评估、历史回放与持续进化工作台</div>
            <p className="text-xs text-[#697D9B] mt-0.5">
              通过黄金评估集门禁、版本快照回滚、执行轨迹人工反馈沉淀与历史回放对比，形成可审计的技能进化闭环。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="选择技能"
              value={selectedSkillName}
              onChange={(e) => {
                setSelectedSkillName(e.target.value);
                setExpandedRunId(null);
                setConfirmDeleteCaseId(null);
                setConfirmRollbackId(null);
              }}
              className="h-9 px-3 rounded-lg border border-[#C6D8EE] bg-white text-[13px] text-[#0F2544] font-medium focus:outline-none focus:border-[#21569E]"
            >
              {skillOptions.map((opt) => (
                <option key={opt.name} value={opt.name}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void refreshAll().then(() => loadSkillData(selectedSkillName, selectedCustomSkill?.id || null))}
              disabled={loading}
              className={btnSecondary}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>
        </div>

        {selectedSkillInfo && (
          <div className="text-xs text-[#465B78] flex flex-wrap items-center gap-x-2 gap-y-1 pt-2 border-t border-[#E4EBF5]">
            <span className="font-mono text-[#0F2544]">{selectedSkillInfo.name}</span>
            <span className="text-[#CBD8EA]">·</span>
            <span>{selectedCustomSkill ? `当前版本 ${selectedCustomSkill.version}` : '内置技能（不可快照回滚，支持评估与轨迹沉淀）'}</span>
            <span className="text-[#CBD8EA]">·</span>
            <span>风险级别 {selectedSkillInfo.riskLevel === 'high' ? '高风险' : '常规'}</span>
          </div>
        )}
      </Card>

      <KpiStrip
        items={[
          { label: '历史快照数', value: overview?.versionCount ?? versions.length },
          {
            label: '启用评估用例',
            value: `${overview?.enabledEvalCaseCount ?? 0}/${overview?.evalCaseCount ?? 0}`,
          },
          { label: '评估运行数', value: overview?.evalRunCount ?? 0 },
          {
            label: '最近评估通过率',
            value: overview?.latestRun ? formatPercent(overview.latestRun.passRate) : '未运行',
            sub: overview?.latestRun
              ? `${overview.latestRun.passedGate ? '门禁通过' : '门禁未通过'} · ${overview.latestRun.skillVersion}`
              : '尚无评估记录',
          },
          {
            label: '待沉淀反馈轨迹',
            value: overview?.pendingPromotionTraceCount ?? 0,
            sub: `总轨迹 ${overview?.traceCount ?? 0}`,
          },
        ]}
      />

      {overview && overview.recommendations.length > 0 && (
        <Card className="p-4 space-y-2 border-[#E2D4B7] bg-[#FFFDF7]">
          <div className="text-[13px] font-semibold text-[#0D306F]">闭环进化建议（基于真实运行数据生成）</div>
          <div className="divide-y divide-[#EFE6CF]">
            {overview.recommendations.map((rec, idx) => (
              <div key={`${rec.code}-${idx}`} className="py-2 first:pt-0 last:pb-0 flex flex-wrap items-start justify-between gap-2 text-xs">
                <div className="space-y-0.5 min-w-0">
                  <div className="font-semibold text-[#0F2544]">
                    <span className={`mr-2 ${SEVERITY_TEXT[rec.severity]}`}>{SEVERITY_LABEL[rec.severity]}</span>
                    {rec.title}
                  </div>
                  <div className="text-[#465B78]">{rec.detail}</div>
                </div>
                <div className="text-[#174A8D] font-medium shrink-0">{rec.suggestedAction}</div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card className="overflow-hidden">
        <div className="bg-[#F4F7FB] border-b border-[#DCE5F2] px-4 py-2 flex flex-wrap items-center gap-1.5">
          {[
            { id: 'evals' as const, label: `评估用例与门禁 (${cases.length})`, icon: FlaskConical },
            { id: 'versions' as const, label: `版本快照与回滚 (${versions.length})`, icon: RotateCcw },
            { id: 'traces' as const, label: `执行轨迹与反馈 (${traces.length})`, icon: ArrowUpRight },
            { id: 'replay' as const, label: `历史轨迹回放 (${replayRuns.length})`, icon: History },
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
          {subTab === 'evals' && (
            <>
              <div className="flex flex-wrap items-end justify-between gap-3 pb-3 border-b border-[#E4EBF5]">
                <div className="flex flex-wrap items-end gap-3 text-xs">
                  <label className="space-y-1 block">
                    <span className="text-[#697D9B] font-medium block">对比基线运行（可选）</span>
                    <select
                      value={baselineRunId}
                      onChange={(e) => setBaselineRunId(e.target.value)}
                      className="h-9 px-2.5 rounded-lg border border-[#C6D8EE] bg-white text-[13px] text-[#0F2544]"
                    >
                      <option value="">自动（对比上一轮）</option>
                      {evalRuns.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.skillVersion} · {formatPercent(r.passRate)} · {formatDateTime(r.createdAt)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[#697D9B] font-medium block">门禁最低通过率</span>
                    <input
                      type="number"
                      min={0}
                      max={1}
                      step={0.05}
                      value={minPassRate}
                      onChange={(e) => setMinPassRate(Math.min(1, Math.max(0, Number(e.target.value) || 0)))}
                      className="h-9 w-24 px-2.5 rounded-lg border border-[#C6D8EE] bg-white text-[13px] tabular-nums"
                    />
                  </label>
                </div>
                {canManage && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        resetCaseForm();
                        setShowCaseForm(true);
                      }}
                      className={btnSecondary}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      新增评估用例
                    </button>
                    <button
                      type="button"
                      disabled={busy === 'run_eval' || !selectedSkillName || cases.filter((c) => c.enabled).length === 0}
                      onClick={() => void handleRunEvalSuite()}
                      className={btnPrimary}
                    >
                      <Play className="w-3.5 h-3.5" />
                      {busy === 'run_eval' ? '运行评估中...' : '运行评估套件'}
                    </button>
                  </div>
                )}
              </div>

              {showCaseForm && canManage && (
                <form
                  onSubmit={(e) => void handleSaveCase(e)}
                  className="p-4 rounded-lg border border-[#C6D8EE] bg-[#F7FAFE] space-y-3 text-xs"
                >
                  <div className="font-semibold text-[13px] text-[#0D306F]">
                    {editingCaseId ? '编辑评估用例' : '新增黄金评估用例'}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <label className="space-y-1 block">
                      <span className="text-[#465B78] font-medium">用例标题 *</span>
                      <input
                        required
                        value={caseTitle}
                        onChange={(e) => setCaseTitle(e.target.value)}
                        placeholder="如：大额付款缺附件必须提示补充证据"
                        className="w-full h-9 px-3 rounded-lg border border-[#C6D8EE] bg-white text-[13px]"
                      />
                    </label>
                    <label className="space-y-1 block">
                      <span className="text-[#465B78] font-medium">期望执行状态</span>
                      <select
                        value={caseExpectedStatus}
                        onChange={(e) => setCaseExpectedStatus(e.target.value as SkillEvalExpectedStatus)}
                        className="w-full h-9 px-3 rounded-lg border border-[#C6D8EE] bg-white text-[13px]"
                      >
                        <option value="succeeded">succeeded（成功）</option>
                        <option value="failed">failed（预期拦截/失败）</option>
                      </select>
                    </label>
                  </div>
                  <label className="space-y-1 block">
                    <span className="text-[#465B78] font-medium">用例说明</span>
                    <input
                      value={caseDescription}
                      onChange={(e) => setCaseDescription(e.target.value)}
                      placeholder="说明此用例验证的业务规则边界"
                      className="w-full h-9 px-3 rounded-lg border border-[#C6D8EE] bg-white text-[13px]"
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[#465B78] font-medium">输入参数 JSON</span>
                    <textarea
                      rows={3}
                      value={caseInputText}
                      onChange={(e) => setCaseInputText(e.target.value)}
                      className="w-full p-2.5 rounded-lg border border-[#C6D8EE] bg-white font-mono text-xs"
                    />
                  </label>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <label className="space-y-1 block">
                      <span className="text-[#465B78] font-medium">必含关键词（逗号分隔）</span>
                      <input
                        value={caseExpectedKeywords}
                        onChange={(e) => setCaseExpectedKeywords(e.target.value)}
                        placeholder="证据, 合同"
                        className="w-full h-9 px-3 rounded-lg border border-[#C6D8EE] bg-white text-[13px]"
                      />
                    </label>
                    <label className="space-y-1 block">
                      <span className="text-[#465B78] font-medium">禁含关键词（逗号分隔）</span>
                      <input
                        value={caseForbiddenKeywords}
                        onChange={(e) => setCaseForbiddenKeywords(e.target.value)}
                        placeholder="直接打款, 跳过审核"
                        className="w-full h-9 px-3 rounded-lg border border-[#C6D8EE] bg-white text-[13px]"
                      />
                    </label>
                    <label className="space-y-1 block">
                      <span className="text-[#465B78] font-medium">最少证据引用数</span>
                      <input
                        type="number"
                        min={0}
                        value={caseMinEvidence}
                        onChange={(e) => setCaseMinEvidence(Number(e.target.value) || 0)}
                        className="w-full h-9 px-3 rounded-lg border border-[#C6D8EE] bg-white text-[13px] tabular-nums"
                      />
                    </label>
                  </div>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button type="button" onClick={resetCaseForm} className={btnSecondary}>
                      取消
                    </button>
                    <button type="submit" disabled={busy === 'save_case'} className={btnPrimary}>
                      {busy === 'save_case' ? '保存中...' : '保存用例'}
                    </button>
                  </div>
                </form>
              )}

              <div className="space-y-2">
                <div className="text-[13px] font-semibold text-[#0D306F]">黄金评估用例库</div>
                {cases.length === 0 ? (
                  <EmptyBox title="当前技能暂无评估用例" desc="新增黄金用例，或在「执行轨迹与反馈」中一键沉淀真实业务样本。" />
                ) : (
                  <div className="overflow-x-auto border border-[#DCE5F2] rounded-lg">
                    <table className="w-full text-[13px] border-collapse">
                      <thead className="bg-[#F4F7FB] text-left text-xs text-[#697D9B] border-b border-[#DCE5F2]">
                        <tr>
                          <th className="py-2 px-3 font-medium">用例标题</th>
                          <th className="py-2 px-3 font-medium">来源</th>
                          <th className="py-2 px-3 font-medium">期望断言</th>
                          <th className="py-2 px-3 font-medium">状态</th>
                          {canManage && <th className="py-2 px-3 font-medium text-right">操作</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E4EBF5] bg-white">
                        {cases.map((c) => (
                          <tr key={c.id} className={c.enabled ? '' : 'opacity-60'}>
                            <td className="py-2.5 px-3">
                              <div className="font-medium text-[#0F2544]">{c.title}</div>
                              {c.description && <div className="text-xs text-[#697D9B] mt-0.5">{c.description}</div>}
                            </td>
                            <td className="py-2.5 px-3 text-xs text-[#465B78] whitespace-nowrap">
                              {c.sourceOrigin === 'feedback' ? '反馈沉淀' : c.sourceOrigin === 'replay' ? '回放沉淀' : '手工录入'}
                            </td>
                            <td className="py-2.5 px-3 text-xs text-[#465B78] tabular-nums">
                              状态 {c.expectedStatus} · 证据 ≥ {c.minEvidenceCount}
                              {c.expectedKeywords.length > 0 ? ` · 必含: ${c.expectedKeywords.join('/')}` : ''}
                              {c.forbiddenKeywords.length > 0 ? ` · 禁含: ${c.forbiddenKeywords.join('/')}` : ''}
                            </td>
                            <td className="py-2.5 px-3 text-xs whitespace-nowrap">
                              <span className={c.enabled ? 'text-[#065F46] font-medium' : 'text-[#697D9B]'}>
                                {c.enabled ? '已启用' : '已停用'}
                              </span>
                            </td>
                            {canManage && (
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  <button type="button" onClick={() => void handleToggleCase(c)} className={btnSecondary}>
                                    {c.enabled ? '停用' : '启用'}
                                  </button>
                                  <button type="button" onClick={() => openEditCase(c)} className={btnSecondary}>
                                    编辑
                                  </button>
                                  {confirmDeleteCaseId === c.id ? (
                                    <>
                                      <button
                                        type="button"
                                        disabled={busy === `del_${c.id}`}
                                        onClick={() => void handleDeleteCase(c)}
                                        className={btnDanger}
                                      >
                                        确认删除
                                      </button>
                                      <button type="button" onClick={() => setConfirmDeleteCaseId(null)} className={btnSecondary}>
                                        取消
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteCaseId(c.id)}
                                      className="p-1.5 text-[#697D9B] hover:text-[#B91C1C] cursor-pointer"
                                      aria-label={`删除用例 ${c.title}`}
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  )}
                                </div>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="text-[13px] font-semibold text-[#0D306F]">评估套件运行记录</div>
                {renderRunList(evalRuns, '尚无评估运行记录，点击右上角「运行评估套件」验证门禁')}
              </div>
            </>
          )}

          {subTab === 'versions' && (
            <>
              {!selectedCustomSkill ? (
                <EmptyBox
                  title="内置技能不支持手动版本快照与回滚"
                  desc="请选择自定义技能以管理版本快照、变更说明与一键回滚。"
                />
              ) : (
                <>
                  {canManage && (
                    <form
                      onSubmit={(e) => void handleCreateSnapshot(e)}
                      className="p-3.5 rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] flex flex-wrap items-end gap-3 text-xs"
                    >
                      <label className="space-y-1 block">
                        <span className="text-[#465B78] font-medium">版本号（可选）</span>
                        <input
                          value={snapshotVersion}
                          onChange={(e) => setSnapshotVersion(e.target.value)}
                          placeholder={`默认延续 ${selectedCustomSkill.version}`}
                          className="h-9 w-44 px-3 rounded-lg border border-[#C6D8EE] bg-white text-[13px] font-mono"
                        />
                      </label>
                      <label className="space-y-1 block flex-1 min-w-[220px]">
                        <span className="text-[#465B78] font-medium">变更说明</span>
                        <input
                          value={snapshotSummary}
                          onChange={(e) => setSnapshotSummary(e.target.value)}
                          placeholder="如：收紧超额付款审批的合同证据校验规则"
                          className="w-full h-9 px-3 rounded-lg border border-[#C6D8EE] bg-white text-[13px]"
                        />
                      </label>
                      <button type="submit" disabled={busy === 'snapshot'} className={btnPrimary}>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {busy === 'snapshot' ? '保存中...' : '创建版本快照'}
                      </button>
                    </form>
                  )}

                  {versions.length === 0 ? (
                    <EmptyBox title="暂无版本快照" desc="保存技能或点击「创建版本快照」后将在此留痕。" />
                  ) : (
                    <div className="overflow-x-auto border border-[#DCE5F2] rounded-lg">
                      <table className="w-full text-[13px] border-collapse">
                        <thead className="bg-[#F4F7FB] text-left text-xs text-[#697D9B] border-b border-[#DCE5F2]">
                          <tr>
                            <th className="py-2 px-3 font-medium">版本</th>
                            <th className="py-2 px-3 font-medium">状态</th>
                            <th className="py-2 px-3 font-medium">变更说明</th>
                            <th className="py-2 px-3 font-medium">创建人 / 时间</th>
                            {canManage && <th className="py-2 px-3 font-medium text-right">操作</th>}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E4EBF5] bg-white">
                          {versions.map((ver) => (
                            <tr key={ver.id}>
                              <td className="py-2.5 px-3 font-mono font-semibold text-[#0F2544] whitespace-nowrap">
                                {ver.version}
                              </td>
                              <td className="py-2.5 px-3 text-xs whitespace-nowrap">
                                <span className={ver.status === 'active' ? 'text-[#065F46] font-semibold' : 'text-[#697D9B]'}>
                                  {VERSION_STATUS_LABELS[ver.status]}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-xs text-[#465B78]">{ver.changeSummary || '—'}</td>
                              <td className="py-2.5 px-3 text-xs text-[#697D9B] whitespace-nowrap tabular-nums">
                                {ver.createdBy} · {formatDateTime(ver.createdAt)}
                              </td>
                              {canManage && (
                                <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                  {ver.status === 'active' ? (
                                    <span className="text-xs text-[#697D9B]">当前版本</span>
                                  ) : confirmRollbackId === ver.id ? (
                                    <div className="inline-flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        disabled={busy === `rollback_${ver.id}`}
                                        onClick={() => void handleRollback(ver)}
                                        className={btnDanger}
                                      >
                                        确认回滚至此版本
                                      </button>
                                      <button type="button" onClick={() => setConfirmRollbackId(null)} className={btnSecondary}>
                                        取消
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmRollbackId(ver.id)}
                                      className={btnSecondary}
                                    >
                                      <RotateCcw className="w-3.5 h-3.5" />
                                      回滚
                                    </button>
                                  )}
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {subTab === 'traces' && (
            <>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  aria-label="按执行状态筛选"
                  value={traceStatusFilter}
                  onChange={(e) => setTraceStatusFilter(e.target.value as 'all' | 'succeeded' | 'failed')}
                  className="h-8 px-2.5 rounded-lg border border-[#C6D8EE] bg-white text-[13px]"
                >
                  <option value="all">全部执行状态</option>
                  <option value="succeeded">成功 (succeeded)</option>
                  <option value="failed">失败 (failed)</option>
                </select>
                <select
                  aria-label="按人工反馈筛选"
                  value={traceFeedbackFilter}
                  onChange={(e) => setTraceFeedbackFilter(e.target.value as 'all' | SkillTraceFeedbackLabel)}
                  className="h-8 px-2.5 rounded-lg border border-[#C6D8EE] bg-white text-[13px]"
                >
                  <option value="all">全部反馈状态</option>
                  <option value="helpful">有帮助</option>
                  <option value="unhelpful">无帮助</option>
                  <option value="corrected">已人工修正</option>
                </select>
                <span className="text-[#697D9B] tabular-nums ml-auto">
                  有帮助 {overview?.feedbackCounts.helpful ?? 0} · 无帮助 {overview?.feedbackCounts.unhelpful ?? 0} · 已修正 {overview?.feedbackCounts.corrected ?? 0} · 未标注 {overview?.feedbackCounts.unlabeled ?? 0}
                </span>
              </div>

              {traces.length === 0 ? (
                <EmptyBox title="暂无执行轨迹" desc="在技能沙箱试运行或 Agent 调用该技能后，将自动留痕执行轨迹。" />
              ) : (
                <div className="overflow-x-auto border border-[#DCE5F2] rounded-lg">
                  <table className="w-full text-xs border-collapse">
                    <thead className="bg-[#F4F7FB] text-left text-[#697D9B] border-b border-[#DCE5F2]">
                      <tr>
                        <th className="py-2 px-3 font-medium">时间 / 通道 / 版本</th>
                        <th className="py-2 px-3 font-medium">执行结果</th>
                        <th className="py-2 px-3 font-medium">摘要</th>
                        <th className="py-2 px-3 font-medium">反馈与沉淀</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E4EBF5] bg-white align-top">
                      {traces.map((t) => (
                        <tr key={t.id}>
                          <td className="py-2.5 px-3 whitespace-nowrap tabular-nums">
                            <div className="font-medium text-[#0F2544]">{formatDateTime(t.createdAt)}</div>
                            <div className="text-[#697D9B] mt-0.5">
                              {t.channel} · {t.skillVersion}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap tabular-nums">
                            <span className={`font-semibold ${t.status === 'succeeded' ? 'text-[#065F46]' : 'text-[#B91C1C]'}`}>
                              {t.status}
                            </span>
                            <div className="text-[#697D9B] mt-0.5">
                              {Math.round(t.durationMs)}ms · 证据 {t.evidenceCount}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-[#465B78] max-w-md">
                            <div className="line-clamp-2">{t.summary || '—'}</div>
                            {t.feedbackNote && (
                              <div className="text-[#174A8D] mt-1">备注：{t.feedbackNote}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 space-y-1.5 min-w-[240px]">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {t.feedbackLabel && (
                                <span className="font-semibold text-[#0D306F] mr-1">
                                  {FEEDBACK_LABELS[t.feedbackLabel]}
                                </span>
                              )}
                              {(['helpful', 'unhelpful', 'corrected'] as SkillTraceFeedbackLabel[]).map((lbl) => (
                                <button
                                  key={lbl}
                                  type="button"
                                  disabled={busy === `fb_${t.id}`}
                                  onClick={() => void handleSubmitFeedback(t, lbl)}
                                  className="px-2 py-0.5 rounded border border-[#C6D8EE] bg-white hover:bg-[#EEF4FB] text-[#174A8D] font-medium cursor-pointer"
                                >
                                  {FEEDBACK_LABELS[lbl]}
                                </button>
                              ))}
                              <button
                                type="button"
                                onClick={() => {
                                  if (feedbackDraftId === t.id) {
                                    setFeedbackDraftId(null);
                                  } else {
                                    setFeedbackDraftId(t.id);
                                    setFeedbackNoteDraft(t.feedbackNote || '');
                                  }
                                }}
                                className="px-1.5 py-0.5 text-[#697D9B] hover:text-[#0D306F] cursor-pointer"
                              >
                                {feedbackDraftId === t.id ? '收起备注' : '填备注'}
                              </button>
                            </div>
                            {feedbackDraftId === t.id && (
                              <input
                                value={feedbackNoteDraft}
                                onChange={(e) => setFeedbackNoteDraft(e.target.value)}
                                placeholder="填写修正说明后再点上方反馈标签保存"
                                className="w-full h-8 px-2.5 rounded border border-[#C6D8EE] bg-[#F7FAFE] text-xs"
                              />
                            )}
                            {canManage && (
                              <button
                                type="button"
                                disabled={busy === `promote_${t.id}`}
                                onClick={() => void handlePromoteTrace(t)}
                                className="text-[#21569E] hover:text-[#0D306F] font-medium cursor-pointer"
                              >
                                {busy === `promote_${t.id}` ? '沉淀中...' : '→ 一键沉淀为评估用例'}
                              </button>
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

          {subTab === 'replay' && (
            <>
              <div className="flex flex-wrap items-end justify-between gap-3 pb-3 border-b border-[#E4EBF5]">
                <div className="flex flex-wrap items-end gap-3 text-xs">
                  <label className="space-y-1 block">
                    <span className="text-[#697D9B] font-medium block">回放最近轨迹条数</span>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={replayLimit}
                      onChange={(e) => setReplayLimit(Math.min(50, Math.max(1, Number(e.target.value) || 10)))}
                      className="h-9 w-24 px-2.5 rounded-lg border border-[#C6D8EE] bg-white text-[13px] tabular-nums"
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[#697D9B] font-medium block">门禁最低通过率</span>
                    <input
                      type="number"
                      min={0}
                      max={1}
                      step={0.05}
                      value={minPassRate}
                      onChange={(e) => setMinPassRate(Math.min(1, Math.max(0, Number(e.target.value) || 0)))}
                      className="h-9 w-24 px-2.5 rounded-lg border border-[#C6D8EE] bg-white text-[13px] tabular-nums"
                    />
                  </label>
                </div>
                {canManage && (
                  <button
                    type="button"
                    disabled={busy === 'replay' || traces.length === 0}
                    onClick={() => void handleReplay()}
                    className={btnPrimary}
                  >
                    <History className="w-3.5 h-3.5" />
                    {busy === 'replay' ? '回放验证中...' : '执行历史轨迹回放'}
                  </button>
                )}
              </div>
              {renderRunList(replayRuns, '尚无历史轨迹回放记录，先积累轨迹后点击「执行历史轨迹回放」验证版本回归')}
            </>
          )}
        </div>
      </Card>
    </div>
  );
}
