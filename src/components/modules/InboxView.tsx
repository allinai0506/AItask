import { FileUp, Inbox, Mail, Plus, RefreshCw, Sparkles, Video, X } from 'lucide-react';
import { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { MailboxConfig, MailboxSyncResult, Priority, Signal } from '../../types/domain';
import { getManualSignalSamples, getMeetingMinutesSamples } from '../../utils/demoSampleLibrary';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
import { DemoSampleBar } from '../shared/DemoSampleBar';
import { NativeDialog } from '../shared/NativeDialog';
import { SignalStatusBadge } from '../shared/StatusLabels';
import { btnPrimary, btnSecondary, Card, EmptyBox, Field, inputCls, SectionHeader, selectCls, TabStrip } from '../shared/ui';
import { MailboxConfigDialog } from './MailboxConfigDialog';

type InboxFilter = 'all' | 'pending' | 'email' | 'done';

export function InboxView() {
  const {
    signals,
    projects,
    users,
    selectedSignalId,
    busyAction,
    navigate,
    showToast,
    parseDocumentFile,
    runAiAnalysisOnSignal,
    uploadMeetingMinutes,
    convertSignalToWorkItem,
    ignoreSignal,
    transferSignalToHuman,
    submitManualSignal,
    refreshBootstrap,
  } = useAppStore();

  const [filter, setFilter] = useState<InboxFilter>('all');
  const [selectedId, setSelectedId] = useState<string>(selectedSignalId || signals[0]?.id || '');
  const [minutesModal, setMinutesModal] = useState(false);
  const [minutesTitle, setMinutesTitle] = useState('');
  const [minutesBody, setMinutesBody] = useState('');
  const [meetingCode, setMeetingCode] = useState('');
  const [tmConfigured, setTmConfigured] = useState(false);
  const [pullingTm, setPullingTm] = useState(false);
  const [manualModal, setManualModal] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualSummary, setManualSummary] = useState('');
  const [mailboxModalOpen, setMailboxModalOpen] = useState(false);
  const [mailboxes, setMailboxes] = useState<MailboxConfig[]>([]);
  const [syncingAllMail, setSyncingAllMail] = useState(false);

  const minutesSamples = useMemo(() => getMeetingMinutesSamples(), []);
  const manualSamples = useMemo(() => getManualSignalSamples(), []);
  const [draftIdx, setDraftIdx] = useState(0);
  const [convertForm, setConvertForm] = useState({
    title: '',
    objective: '',
    ownerId: '',
    startDate: '',
    dueDate: '',
    priority: 'P1' as Priority,
    acceptanceCriteria: '',
    projectId: '',
  });
  const [transferUserId, setTransferUserId] = useState(users[0]?.id || '');

  const todayLocalIso = useMemo(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }, []);

  const checkTmConfig = useCallback(async () => {
    try {
      const r = await apiRequest<{ configured?: boolean }>('/connectors/tencent-meeting/config');
      setTmConfigured(Boolean(r?.configured));
    } catch {
      // ignore
    }
  }, []);

  const loadMailboxes = useCallback(async () => {
    try {
      const r = await apiRequest<{ mailboxes?: MailboxConfig[] }>('/mailboxes');
      setMailboxes(Array.isArray(r?.mailboxes) ? r.mailboxes : []);
    } catch {
      // ignore if disabled or unavailable
    }
  }, []);

  useEffect(() => {
    void checkTmConfig();
    void loadMailboxes();
  }, [checkTmConfig, loadMailboxes]);

  useRefreshOnModuleReactivated(() => {
    void checkTmConfig();
    void loadMailboxes();
  });

  useEffect(() => {
    if (selectedSignalId) setSelectedId(selectedSignalId);
  }, [selectedSignalId]);

  const handleSyncAllMailboxes = async () => {
    const enabled = mailboxes.filter((m) => m.enabled);
    if (enabled.length === 0) {
      setMailboxModalOpen(true);
      return;
    }
    setSyncingAllMail(true);
    let totalIngested = 0;
    let failedCount = 0;
    let lastError = '';
    try {
      for (const mb of enabled) {
        try {
          const res = await apiRequest<MailboxSyncResult>(`/mailboxes/${mb.id}/sync`, { method: 'POST', body: {} });
          if (res.ok) totalIngested += res.ingestedCount;
          else {
            failedCount += 1;
            lastError = res.error || '同步失败';
          }
        } catch (err) {
          failedCount += 1;
          lastError = err instanceof Error ? err.message : '同步失败';
        }
      }
      if (failedCount === 0) {
        showToast(`已完成 ${enabled.length} 个邮箱同步，新入库 ${totalIngested} 封邮件`, 'success');
      } else {
        showToast(`同步完成：新入库 ${totalIngested} 封，${failedCount} 个邮箱失败（${lastError}）`, 'warning');
      }
      await Promise.all([refreshBootstrap(), loadMailboxes()]);
    } finally {
      setSyncingAllMail(false);
    }
  };

  const emailSignalsCount = useMemo(
    () => signals.filter((s) => s.sourceSystem === '邮件' || s.sourceId.startsWith('mailbox:')).length,
    [signals]
  );

  const filtered = signals.filter((s) => {
    if (filter === 'pending') return s.status === '待 AI 处理' || s.status === '待人工确认';
    if (filter === 'email') return s.sourceSystem === '邮件' || s.sourceId.startsWith('mailbox:');
    if (filter === 'done') return s.status !== '待 AI 处理' && s.status !== '待人工确认';
    return true;
  });
  const activeSig: Signal | undefined = filtered.find((s) => s.id === selectedId) || filtered[0];

  const activeDrafts = useMemo(() => {
    if (!activeSig) return [];
    if (Array.isArray(activeSig.extractedDrafts) && activeSig.extractedDrafts.length > 0) {
      return activeSig.extractedDrafts;
    }
    return activeSig.sevenElementsDraft ? [activeSig.sevenElementsDraft] : [];
  }, [activeSig]);

  const safeDraftIdx = draftIdx < activeDrafts.length ? draftIdx : 0;
  const activeDraft = activeDrafts[safeDraftIdx];

  useEffect(() => {
    setDraftIdx(0);
  }, [activeSig?.id]);

  const draftSyncKey = useMemo(
    () =>
      JSON.stringify({
        sigId: activeSig?.id || '',
        idx: safeDraftIdx,
        status: activeSig?.status || '',
        draft: activeDraft || null,
        suggestedProjectId: activeSig?.suggestedTargetProjectId || '',
      }),
    [activeSig?.id, activeSig?.status, activeSig?.suggestedTargetProjectId, safeDraftIdx, activeDraft]
  );

  useEffect(() => {
    if (!activeSig) return;
    const d = activeDraft;
    setConvertForm({
      title: d?.title || activeSig.title,
      objective: d?.objective || activeSig.summary,
      ownerId: d?.ownerId || activeSig.assignedReviewerId || '',
      startDate: d?.startDate || '',
      dueDate: d?.dueDate || '',
      priority: (d?.priority as Priority) || 'P1',
      acceptanceCriteria: d?.acceptanceCriteria || '',
      projectId: d?.projectId || activeSig.suggestedTargetProjectId || '',
    });
  }, [draftSyncKey]);

  const handleUploadFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const res = String(reader.result || '');
      const b64 = res.includes(',') ? res.split(',')[1] : res;
      const parsed = await parseDocumentFile(f.name, b64);
      if (parsed?.text) {
        setMinutesTitle(f.name.replace(/\.[^.]+$/, ''));
        setMinutesBody(parsed.text);
      }
    };
    reader.readAsDataURL(f);
  };

  const handlePullTencentMeeting = async (e: FormEvent) => {
    e.preventDefault();
    if (!meetingCode.trim()) return;
    setPullingTm(true);
    try {
      await apiRequest('/connectors/tencent-meeting/pull-minutes', {
        method: 'POST',
        body: { meetingCode: meetingCode.trim() },
      });
      setMeetingCode('');
      showToast('已拉取腾讯会议纪要并生成待办信号', 'success');
      await refreshBootstrap();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '拉取腾讯会议纪要失败', 'warning');
    } finally {
      setPullingTm(false);
    }
  };

  const handleConvert = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeSig) return;
    await convertSignalToWorkItem(
      activeSig.id,
      {
        title: convertForm.title.trim(),
        objective: convertForm.objective.trim(),
        ownerId: convertForm.ownerId || '',
        assigneeType: 'human',
        assigneeId: convertForm.ownerId || '',
        startDate: convertForm.startDate || '',
        dueDate: convertForm.dueDate || '',
        priority: convertForm.priority,
        acceptanceCriteria: convertForm.acceptanceCriteria.trim(),
        projectId: convertForm.projectId || null,
        missingFields: [],
      },
      convertForm.projectId || null,
      true
    );
  };

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <SectionHeader
          title="会议与消息待办中心"
          subtitle="汇总腾讯会议、企微、钉钉、OA 与邮件信号，严格遵循七要素门禁转化为正式任务"
          icon={<Inbox className="w-5 h-5 text-blue-700 shrink-0" />}
          actions={
            <>
              {mailboxes.some((m) => m.enabled) && (
                <button
                  type="button"
                  disabled={syncingAllMail}
                  onClick={() => void handleSyncAllMailboxes()}
                  className={btnSecondary}
                >
                  <RefreshCw className={`w-4 h-4 text-[#21569E] ${syncingAllMail ? 'animate-spin' : ''}`} />
                  {syncingAllMail ? '同步中...' : '同步邮件'}
                </button>
              )}
              <button type="button" onClick={() => setMailboxModalOpen(true)} className={btnSecondary}>
                <Mail className="w-4 h-4 text-[#21569E]" />
                {mailboxes.length > 0 ? `邮箱配置 (${mailboxes.length})` : '配置邮箱'}
              </button>
              <button type="button" onClick={() => setManualModal(true)} className={btnSecondary}>
                <Plus className="w-4 h-4" />
                手工录入信号
              </button>
              <button type="button" onClick={() => setMinutesModal(true)} className={btnPrimary}>
                <FileUp className="w-4 h-4" />
                上传会议纪要
              </button>
            </>
          }
        />
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <TabStrip
            active={filter}
            onChange={setFilter}
            tabs={[
              { id: 'all', label: '全部信号', count: signals.length },
              { id: 'pending', label: '待处理', count: signals.filter((s) => s.status === '待 AI 处理' || s.status === '待人工确认').length },
              { id: 'email', label: '仅邮件', count: emailSignalsCount },
              { id: 'done', label: '已处理' },
            ]}
          />
          <form onSubmit={(e) => void handlePullTencentMeeting(e)} className="flex items-center gap-2">
            <Video className="w-4 h-4 text-blue-600 shrink-0" />
            <input
              value={meetingCode}
              onChange={(e) => setMeetingCode(e.target.value)}
              placeholder="输入 9 位腾讯会议号拉取纪要"
              className="px-3 py-1.5 text-[13px] border border-slate-300 rounded-md w-52"
            />
            <button type="submit" disabled={pullingTm || !meetingCode.trim()} className={btnSecondary}>
              {pullingTm ? '拉取中...' : '拉取纪要'}
            </button>
            {!tmConfigured && (
              <button type="button" onClick={() => navigate('admincenter')} className="text-xs text-blue-700 hover:underline whitespace-nowrap">
                去配置凭据
              </button>
            )}
          </form>
        </div>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <Card className="lg:col-span-5 divide-y divide-slate-200 max-h-[70vh] overflow-y-auto">
          {filtered.length === 0 ? (
            <div className="p-6 space-y-3 text-center">
              <EmptyBox title="当前分组暂无待处理信号" />
              <div className="flex flex-wrap justify-center gap-2">
                <button type="button" onClick={() => setMinutesModal(true)} className={btnPrimary}>
                  <FileUp className="w-3.5 h-3.5" />
                  上传会议纪要
                </button>
              </div>
            </div>
          ) : (
            filtered.map((sig) => (
              <button
                key={sig.id}
                type="button"
                onClick={() => setSelectedId(sig.id)}
                className={`w-full text-left p-3.5 space-y-1 transition-colors cursor-pointer ${
                  activeSig?.id === sig.id ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-slate-900 truncate">{sig.title}</span>
                  <SignalStatusBadge status={sig.status} />
                </div>
                <p className="text-xs text-slate-600 line-clamp-2">{sig.summary}</p>
                <div className="text-xs text-slate-400">{sig.sourceSystem} · {sig.receivedAt}</div>
              </button>
            ))
          )}
        </Card>

        <Card className="lg:col-span-7 p-4 space-y-4">
          {!activeSig ? (
            <EmptyBox title="请选择左侧信号查看详情" />
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-slate-200">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">{activeSig.title}</h3>
                  <div className="text-xs text-slate-500 mt-0.5">{activeSig.sourceSystem} · {activeSig.receivedAt}</div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busyAction !== null} onClick={() => void runAiAnalysisOnSignal(activeSig.id)} className={btnSecondary}>
                    <Sparkles className={`w-3.5 h-3.5 ${busyAction === `analyze:${activeSig.id}` ? 'animate-spin text-blue-600' : ''}`} />
                    {busyAction === `analyze:${activeSig.id}` ? 'AI 解析拆解中...' : 'AI 解析拆解'}
                  </button>
                  <button type="button" disabled={busyAction !== null} onClick={() => void ignoreSignal(activeSig.id, '经确认无需立项')} className={btnSecondary}>
                    忽略
                  </button>
                </div>
              </div>

              <div className="text-[13px] text-slate-700 whitespace-pre-wrap bg-slate-50 p-3 rounded border border-slate-200 max-h-40 overflow-y-auto">
                {activeSig.rawContent || activeSig.summary}
              </div>

              {activeDrafts.length > 0 && (
                <div className="p-2.5 bg-blue-50/50 border border-blue-200/80 rounded-lg space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800">
                      AI 已提取 {activeDrafts.length} 条任务草案
                    </span>
                    {activeDraft && Array.isArray(activeDraft.missingFields) && activeDraft.missingFields.length > 0 ? (
                      <span className="text-amber-700 font-medium">
                        原文缺失要素（按红线留空待人工补全）：{activeDraft.missingFields.join('、')}
                      </span>
                    ) : (
                      <span className="text-emerald-700 font-medium">七要素已齐备，可直接转正</span>
                    )}
                  </div>
                  {activeDrafts.length > 1 && (
                    <div className="flex flex-wrap gap-1.5">
                      {activeDrafts.map((d, idx) => {
                        const draftTitle = d?.title || '未命名草案';
                        return (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => setDraftIdx(idx)}
                            className={`px-2.5 py-1 rounded border text-xs transition cursor-pointer ${
                              safeDraftIdx === idx
                                ? 'bg-blue-600 text-white border-blue-600 font-medium'
                                : 'bg-white text-slate-700 border-slate-200 hover:border-blue-300'
                            }`}
                          >
                            草案 {idx + 1}：{draftTitle.slice(0, 18)}{draftTitle.length > 18 ? '…' : ''}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              <form onSubmit={(e) => void handleConvert(e)} className="space-y-3">
                <div className="text-[13px] font-semibold text-slate-900">转正为任务（七要素核验：缺项将暂存「待确认」）</div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <Field label="任务标题 *"><input required value={convertForm.title} onChange={(e) => setConvertForm({ ...convertForm, title: e.target.value })} className={inputCls} /></Field>
                  <Field label="责任人">
                    <select value={convertForm.ownerId} onChange={(e) => setConvertForm({ ...convertForm, ownerId: e.target.value })} className={`${selectCls} w-full`}>
                      <option value="">待指定（将暂存待确认）</option>
                      {users.map((u) => <option key={u.id} value={u.id}>{u.name}（{u.title}）</option>)}
                    </select>
                  </Field>
                  <Field label="开始日期">
                    <input type="date" value={convertForm.startDate} onChange={(e) => setConvertForm({ ...convertForm, startDate: e.target.value })} className={inputCls} />
                    {!convertForm.startDate && activeDraft?.missingFields?.includes('开始时间') && (
                      <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-amber-700">
                        <span>原文未提开始时间，按红线留空</span>
                        <button
                          type="button"
                          onClick={() => setConvertForm((prev) => ({ ...prev, startDate: todayLocalIso }))}
                          className="text-blue-700 hover:underline font-medium shrink-0 cursor-pointer"
                        >
                          填入今日 ({todayLocalIso})
                        </button>
                      </div>
                    )}
                  </Field>
                  <Field label="截止日期"><input type="date" value={convertForm.dueDate} onChange={(e) => setConvertForm({ ...convertForm, dueDate: e.target.value })} className={inputCls} /></Field>
                  <Field label="优先级">
                    <select value={convertForm.priority} onChange={(e) => setConvertForm({ ...convertForm, priority: e.target.value as Priority })} className={`${selectCls} w-full`}>
                      {(['P0', 'P1', 'P2', 'P3'] as Priority[]).map((p) => <option key={p} value={p}>{p}</option>)}
                    </select>
                  </Field>
                  <Field label="所属项目">
                    <select value={convertForm.projectId} onChange={(e) => setConvertForm({ ...convertForm, projectId: e.target.value })} className={`${selectCls} w-full`}>
                      <option value="">不挂接项目</option>
                      {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </Field>
                </div>
                <Field label="目标与交付物">
                  <textarea
                    rows={3}
                    value={convertForm.objective}
                    onChange={(e) => setConvertForm({ ...convertForm, objective: e.target.value })}
                    className={`${inputCls} resize-y leading-relaxed`}
                  />
                </Field>
                <Field label="验收标准"><input value={convertForm.acceptanceCriteria} onChange={(e) => setConvertForm({ ...convertForm, acceptanceCriteria: e.target.value })} className={inputCls} /></Field>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                  <div className="flex items-center gap-2">
                    <select value={transferUserId} onChange={(e) => setTransferUserId(e.target.value)} className={selectCls}>
                      {users.map((u) => <option key={u.id} value={u.id}>转交：{u.name}</option>)}
                    </select>
                    <button type="button" onClick={() => void transferSignalToHuman(activeSig.id, transferUserId, '请核验补全要素')} className={btnSecondary}>转交</button>
                  </div>
                  <button type="submit" disabled={busyAction !== null} className={btnPrimary}>确认转为任务</button>
                </div>
              </form>
            </>
          )}
        </Card>
      </div>

      <NativeDialog open={minutesModal} onClose={() => setMinutesModal(false)} ariaLabel="上传会议纪要" className="max-w-2xl">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void uploadMeetingMinutes({ fileName: `${minutesTitle.trim() || '会议纪要'}.md`, title: minutesTitle.trim() || '会议纪要', content: minutesBody.trim(), sourceSystem: '会议纪要', autoAnalyze: true }).then(() => {
              setMinutesModal(false);
              setMinutesTitle('');
              setMinutesBody('');
            });
          }}
          className="bg-white rounded-lg border border-slate-200 overflow-hidden"
        >
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">上传或粘贴会议纪要</h3>
            <button type="button" onClick={() => setMinutesModal(false)} className="p-1 text-slate-400 cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
          <div className="p-5 space-y-3">
            <DemoSampleBar
              sampleType="meeting_minutes"
              presets={minutesSamples}
              allowDownload
              currentTitle={minutesTitle}
              currentContent={minutesBody}
              defaultFileName="会议纪要样例.md"
              onApplyPreset={(p) => {
                setMinutesTitle(p.title);
                setMinutesBody(p.content);
              }}
              onApplyGenerated={(s) => {
                setMinutesTitle(s.title);
                setMinutesBody(s.content);
              }}
            />
            <Field label="从本地上传文件（支持 .txt/.md/.docx/.pdf/.csv）">
              <input type="file" accept=".txt,.md,.docx,.pdf,.csv" onChange={(e) => void handleUploadFile(e)} className="text-xs text-slate-600" />
            </Field>
            <Field label="会议主题"><input required value={minutesTitle} onChange={(e) => setMinutesTitle(e.target.value)} className={inputCls} /></Field>
            <Field label="纪要正文"><textarea required rows={7} value={minutesBody} onChange={(e) => setMinutesBody(e.target.value)} className={inputCls} /></Field>
          </div>
          <div className="px-5 py-3 border-t border-slate-200 flex justify-end gap-2 bg-slate-50">
            <button type="button" onClick={() => setMinutesModal(false)} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busyAction !== null} className={btnPrimary}>提交拆解</button>
          </div>
        </form>
      </NativeDialog>

      <NativeDialog open={manualModal} onClose={() => setManualModal(false)} ariaLabel="手工录入信号" className="max-w-xl">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitManualSignal(manualTitle.trim(), manualSummary.trim(), 'P1', '人工提交').then(() => {
              setManualModal(false);
              setManualTitle('');
              setManualSummary('');
            });
          }}
          className="bg-white rounded-lg border border-slate-200 overflow-hidden"
        >
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">手工录入待办信号</h3>
            <button type="button" onClick={() => setManualModal(false)} className="p-1 text-slate-400 cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
          <div className="p-5 space-y-3">
            <DemoSampleBar
              sampleType="manual_signal"
              presets={manualSamples}
              onApplyPreset={(p) => {
                setManualTitle(p.title);
                setManualSummary(p.content);
              }}
              onApplyGenerated={(s) => {
                setManualTitle(s.title);
                setManualSummary(s.content);
              }}
            />
            <Field label="标题"><input required value={manualTitle} onChange={(e) => setManualTitle(e.target.value)} className={inputCls} /></Field>
            <Field label="详细内容"><textarea required rows={4} value={manualSummary} onChange={(e) => setManualSummary(e.target.value)} className={inputCls} /></Field>
          </div>
          <div className="px-5 py-3 border-t border-slate-200 flex justify-end gap-2 bg-slate-50">
            <button type="button" onClick={() => setManualModal(false)} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busyAction !== null} className={btnPrimary}>保存</button>
          </div>
        </form>
      </NativeDialog>
      <MailboxConfigDialog
        open={mailboxModalOpen}
        onClose={() => setMailboxModalOpen(false)}
        onMailboxesChanged={() => void loadMailboxes()}
        onSignalsSynced={async () => {
          await refreshBootstrap();
        }}
      />
    </div>
  );
}
