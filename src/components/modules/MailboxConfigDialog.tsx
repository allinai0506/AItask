import {
  AlertCircle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  Lock,
  Mail,
  PlugZap,
  Plus,
  RefreshCw,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  MailboxConfig,
  MailboxProtocol,
  MailboxProviderPreset,
  MailboxProviderPresetId,
  MailboxScope,
  MailboxSyncResult,
  MailboxTestResult,
} from '../../types/domain';
import { NativeDialog } from '../shared/NativeDialog';
import { btnDanger, btnPrimary, btnSecondary, Field, inputCls, selectCls } from '../shared/ui';

interface MailboxConfigPanelProps {
  embedded?: boolean;
  open?: boolean;
  onClose?: () => void;
  onMailboxesChanged?: (count?: number) => void;
  onSignalsSynced?: () => Promise<void>;
}

interface MailboxConfigDialogProps {
  open: boolean;
  onClose: () => void;
  onMailboxesChanged?: (count?: number) => void;
  onSignalsSynced?: () => Promise<void>;
}

interface MailboxFormState {
  id: string | null;
  scope: MailboxScope;
  departmentId: string;
  label: string;
  emailAddress: string;
  providerPreset: MailboxProviderPresetId;
  protocol: MailboxProtocol;
  host: string;
  port: string;
  useTls: boolean;
  username: string;
  authSecret: string;
  folder: string;
  pollIntervalMinutes: string;
  maxFetchPerSync: string;
  enabled: boolean;
}

const DEFAULT_FORM = (scope: MailboxScope = 'personal'): MailboxFormState => ({
  id: null,
  scope,
  departmentId: '',
  label: '',
  emailAddress: '',
  providerPreset: scope === 'company' ? 'exmail' : 'qq',
  protocol: 'imap',
  host: scope === 'company' ? 'imap.exmail.qq.com' : 'imap.qq.com',
  port: '993',
  useTls: true,
  username: '',
  authSecret: '',
  folder: 'INBOX',
  pollIntervalMinutes: '15',
  maxFetchPerSync: '20',
  enabled: true,
});

export function MailboxConfigPanel({
  embedded = false,
  open = true,
  onClose,
  onMailboxesChanged,
  onSignalsSynced,
}: MailboxConfigPanelProps) {
  const departments = useAppStore((s) => s.departments);
  const showToast = useAppStore((s) => s.showToast);

  const [loading, setLoading] = useState(false);
  const [presets, setPresets] = useState<MailboxProviderPreset[]>([]);
  const [mailboxes, setMailboxes] = useState<MailboxConfig[]>([]);
  const [canManageCompany, setCanManageCompany] = useState(false);
  const [mode, setMode] = useState<'list' | 'form'>('list');
  const [form, setForm] = useState<MailboxFormState>(DEFAULT_FORM('personal'));
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const onMailboxesChangedRef = useRef(onMailboxesChanged);
  onMailboxesChangedRef.current = onMailboxesChanged;

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [presetRes, listRes] = await Promise.all([
        apiRequest<{ presets: MailboxProviderPreset[] }>('/mailboxes/presets'),
        apiRequest<{ mailboxes: MailboxConfig[]; canManageCompany: boolean }>('/mailboxes'),
      ]);
      const nextMailboxes = Array.isArray(listRes.mailboxes) ? listRes.mailboxes : [];
      setPresets(Array.isArray(presetRes.presets) ? presetRes.presets : []);
      setMailboxes(nextMailboxes);
      setCanManageCompany(Boolean(listRes.canManageCompany));
      onMailboxesChangedRef.current?.(nextMailboxes.length);
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : '加载邮箱配置失败' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (embedded || open) {
      setMode('list');
      setFeedback(null);
      void loadData();
    }
  }, [embedded, open, loadData]);

  const activePreset = useMemo(
    () => presets.find((p) => p.id === form.providerPreset) || null,
    [presets, form.providerPreset]
  );

  const personalMailboxes = useMemo(() => mailboxes.filter((m) => m.scope === 'personal'), [mailboxes]);
  const companyMailboxes = useMemo(() => mailboxes.filter((m) => m.scope === 'company'), [mailboxes]);
  const hasEphemeralKeyWarning = useMemo(
    () => mailboxes.some((m) => m.secretStorageMode === 'ephemeral_key'),
    [mailboxes]
  );

  const applyPresetAndProtocol = (
    nextPresetId: MailboxProviderPresetId,
    nextProtocol: MailboxProtocol,
    nextUseTls: boolean
  ) => {
    const preset = presets.find((p) => p.id === nextPresetId);
    const defaultPort = nextProtocol === 'imap' ? (nextUseTls ? 993 : 143) : nextUseTls ? 995 : 110;
    setForm((prev) => ({
      ...prev,
      providerPreset: nextPresetId,
      protocol: nextProtocol,
      useTls: nextUseTls,
      host: preset
        ? nextPresetId === 'custom'
          ? prev.host
          : nextProtocol === 'imap'
            ? preset.imapHost
            : preset.pop3Host
        : prev.host,
      port: String(
        preset && nextPresetId !== 'custom' && nextUseTls
          ? nextProtocol === 'imap'
            ? preset.imapPort
            : preset.pop3Port
          : defaultPort
      ),
      folder: preset?.defaultFolder || prev.folder || 'INBOX',
    }));
  };

  const openCreateForm = (scope: MailboxScope) => {
    const presetId: MailboxProviderPresetId = scope === 'company' ? 'exmail' : 'qq';
    const preset = presets.find((p) => p.id === presetId);
    setForm({
      ...DEFAULT_FORM(scope),
      providerPreset: presetId,
      host: preset ? preset.imapHost : scope === 'company' ? 'imap.exmail.qq.com' : 'imap.qq.com',
      port: String(preset?.imapPort || 993),
    });
    setFeedback(null);
    setMode('form');
  };

  const openEditForm = (mb: MailboxConfig) => {
    setForm({
      id: mb.id,
      scope: mb.scope,
      departmentId: mb.departmentId || '',
      label: mb.label,
      emailAddress: mb.emailAddress,
      providerPreset: mb.providerPreset,
      protocol: mb.protocol,
      host: mb.host,
      port: String(mb.port),
      useTls: mb.useTls,
      username: mb.username,
      authSecret: '',
      folder: mb.folder || 'INBOX',
      pollIntervalMinutes: String(mb.pollIntervalMinutes),
      maxFetchPerSync: String(mb.maxFetchPerSync),
      enabled: mb.enabled,
    });
    setFeedback(null);
    setMode('form');
  };

  const buildPayload = () => ({
    scope: form.scope,
    departmentId: form.scope === 'company' ? form.departmentId || null : null,
    label: form.label.trim() || undefined,
    emailAddress: form.emailAddress.trim(),
    providerPreset: form.providerPreset,
    protocol: form.protocol,
    host: form.host.trim(),
    port: Number(form.port),
    useTls: form.useTls,
    username: form.username.trim() || form.emailAddress.trim(),
    ...(form.authSecret.trim() ? { authSecret: form.authSecret.trim() } : {}),
    folder: form.protocol === 'imap' ? form.folder.trim() || 'INBOX' : 'INBOX',
    pollIntervalMinutes: Number(form.pollIntervalMinutes || 0),
    maxFetchPerSync: Number(form.maxFetchPerSync || 20),
    enabled: form.enabled,
  });

  const handleTestDraft = async () => {
    setTestingId('draft');
    setFeedback(null);
    try {
      let res: MailboxTestResult;
      if (form.id && !form.authSecret.trim()) {
        res = await apiRequest<MailboxTestResult>(`/mailboxes/${form.id}/test`, { method: 'POST', body: {} });
      } else {
        res = await apiRequest<MailboxTestResult>('/mailboxes/test-draft', {
          method: 'POST',
          body: buildPayload(),
        });
      }
      setFeedback({ ok: res.ok, text: res.message });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : '连接测试失败' });
    } finally {
      setTestingId(null);
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const payload = buildPayload();
      if (form.id) {
        await apiRequest(`/mailboxes/${form.id}`, { method: 'PATCH', body: payload });
        showToast('邮箱配置已更新', 'success');
      } else {
        await apiRequest('/mailboxes', { method: 'POST', body: payload });
        showToast('邮箱绑定成功，授权码已加密保存', 'success');
      }
      await loadData();
      setMode('list');
      setFeedback({ ok: true, text: form.id ? '邮箱配置已保存' : '邮箱绑定成功，可点击「立即同步」拉取邮件' });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : '保存邮箱配置失败' });
    } finally {
      setSaving(false);
    }
  };

  const handleTestSaved = async (mb: MailboxConfig) => {
    setTestingId(mb.id);
    setFeedback(null);
    try {
      const res = await apiRequest<MailboxTestResult>(`/mailboxes/${mb.id}/test`, { method: 'POST', body: {} });
      setFeedback({ ok: res.ok, text: `「${mb.label}」${res.message}` });
    } catch (err) {
      setFeedback({ ok: false, text: `「${mb.label}」${err instanceof Error ? err.message : '连接测试失败'}` });
    } finally {
      setTestingId(null);
    }
  };

  const handleSync = async (mb: MailboxConfig) => {
    setSyncingId(mb.id);
    setFeedback(null);
    try {
      const res = await apiRequest<MailboxSyncResult>(`/mailboxes/${mb.id}/sync`, { method: 'POST', body: {} });
      if (res.ok) {
        const msg = `「${mb.label}」同步完成：拉取 ${res.fetchedCount} 封，新入库 ${res.ingestedCount} 封${
          res.skippedDuplicateCount > 0 ? `，去重跳过 ${res.skippedDuplicateCount} 封` : ''
        }`;
        setFeedback({ ok: true, text: msg });
        showToast(msg, 'success');
        if (onSignalsSynced) await onSignalsSynced();
      } else {
        setFeedback({ ok: false, text: `「${mb.label}」同步失败：${res.error || '未知错误'}` });
      }
      await loadData();
    } catch (err) {
      const text = `「${mb.label}」同步失败：${err instanceof Error ? err.message : '网络或服务端错误'}`;
      setFeedback({ ok: false, text });
      await loadData();
    } finally {
      setSyncingId(null);
    }
  };

  const handleDelete = async (mb: MailboxConfig) => {
    setDeletingId(mb.id);
    setFeedback(null);
    try {
      await apiRequest(`/mailboxes/${mb.id}`, { method: 'DELETE' });
      showToast(`已解绑邮箱「${mb.label}」`, 'info');
      await loadData();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : '解绑失败' });
    } finally {
      setDeletingId(null);
    }
  };

  const renderMailboxRow = (mb: MailboxConfig) => (
    <div
      key={mb.id}
      className="p-3.5 rounded-lg border border-[#DCE5F2] bg-white flex flex-wrap items-start justify-between gap-3"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13.5px] font-semibold text-[#0F2544]">{mb.label}</span>
          <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[#EEF4FB] border border-[#C7D9F1] text-[#174A8D] uppercase tabular-nums">
            {mb.protocol} {mb.port}
          </span>
          <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-[#F4F7FB] border border-[#DCE5F2] text-[#465B78]">
            {mb.useTls ? 'TLS 加密' : 'STARTTLS'}
          </span>
          {!mb.enabled && (
            <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">已暂停</span>
          )}
        </div>
        <div className="text-xs text-[#465B78] break-all">
          {mb.emailAddress} · {mb.host}
          {mb.scope === 'company' ? ` · ${mb.departmentName ? `部门可见：${mb.departmentName}` : '全公司共享'}` : ' · 仅本人可见'}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[#697D9B] tabular-nums">
          <span>
            已去重记录 {mb.totalSeenCount} 封
          </span>
          <span>
            {mb.pollIntervalMinutes > 0 ? `自动轮询：每 ${mb.pollIntervalMinutes} 分钟` : '仅手动同步'}
          </span>
          <span>
            {mb.lastSyncAt
              ? `上次同步：${mb.lastSyncAt}（${mb.lastSyncStatus === 'ok' ? `成功 +${mb.lastSyncCount}` : '失败'}）`
              : '尚未执行同步'}
          </span>
        </div>
        {mb.lastSyncStatus === 'error' && mb.lastSyncError && (
          <div className="mt-1 px-2.5 py-1.5 rounded bg-red-50 border border-red-200 text-[11.5px] text-red-700 leading-relaxed">
            {mb.lastSyncError}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
        {mb.canManage && (
          <button
            type="button"
            disabled={testingId === mb.id || syncingId === mb.id}
            onClick={() => void handleTestSaved(mb)}
            className={`${btnSecondary} py-1 px-2.5 text-xs whitespace-nowrap`}
          >
            <PlugZap className="w-3.5 h-3.5 text-[#21569E]" />
            {testingId === mb.id ? '测试中...' : '测试'}
          </button>
        )}
        <button
          type="button"
          disabled={syncingId === mb.id || testingId === mb.id}
          onClick={() => void handleSync(mb)}
          className={`${btnPrimary} py-1 px-2.5 text-xs whitespace-nowrap`}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncingId === mb.id ? 'animate-spin' : ''}`} />
          {syncingId === mb.id ? '同步中...' : '立即同步'}
        </button>
        {mb.canManage && (
          <>
            <button
              type="button"
              onClick={() => openEditForm(mb)}
              className={`${btnSecondary} py-1 px-2.5 text-xs whitespace-nowrap`}
            >
              编辑
            </button>
            <button
              type="button"
              disabled={deletingId === mb.id}
              onClick={() => void handleDelete(mb)}
              aria-label={`解绑 ${mb.label}`}
              className={`${btnDanger} py-1 px-2 text-xs whitespace-nowrap`}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </>
        )}
      </div>
    </div>
  );

  const panelBody = (
    <div className={`bg-white rounded-xl border border-[#DCE5F2] overflow-hidden flex flex-col ${embedded ? '' : 'max-h-[88vh]'}`}>
      <div className="px-5 py-3.5 border-b border-[#DCE5F2] flex items-center justify-between shrink-0 bg-[#F7FAFE]">
        <div className="flex items-center gap-2 min-w-0">
          {mode === 'form' && (
            <button
              type="button"
              onClick={() => {
                setMode('list');
                setFeedback(null);
              }}
              className="p-1 rounded-md text-[#465B78] hover:text-[#0D306F] hover:bg-[#E8EFF8] cursor-pointer"
              aria-label="返回邮箱列表"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <Mail className="w-4.5 h-4.5 text-[#21569E] shrink-0" />
          <h3 className="text-[14.5px] font-semibold text-[#0D306F] truncate">
            {mode === 'list'
              ? '邮箱收信配置（IMAP / POP3 双协议 · 只读）'
              : form.id
                ? `编辑邮箱：${form.label || form.emailAddress}`
                : form.scope === 'company'
                  ? '配置公司公共邮箱'
                  : '绑定我的个人邮箱'}
          </h3>
        </div>
        {!embedded && onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="p-1 rounded-md text-[#697D9B] hover:text-[#0F2544] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className={`p-5 space-y-4 ${embedded ? '' : 'overflow-y-auto flex-1'}`}>
          {feedback && (
            <div
              role="status"
              className={`px-3.5 py-2.5 rounded-lg border text-[13px] flex items-start gap-2 ${
                feedback.ok
                  ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              {feedback.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span className="leading-relaxed break-words">{feedback.text}</span>
            </div>
          )}

          {mode === 'list' ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#E8EFF8]">
                <p className="text-xs text-[#465B78] leading-relaxed">
                  支持免费直连标准 IMAP (993) 与 POP3 (995) 邮箱，自动解析中文编码与正文并入库收件箱（绝不删信或标记已读）。
                </p>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => openCreateForm('personal')}
                    className={`${btnPrimary} py-1.5 px-3 text-xs whitespace-nowrap`}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    绑定个人邮箱
                  </button>
                  {canManageCompany && (
                    <button
                      type="button"
                      onClick={() => openCreateForm('company')}
                      className={`${btnSecondary} py-1.5 px-3 text-xs whitespace-nowrap`}
                    >
                      <Building2 className="w-3.5 h-3.5 text-[#21569E]" />
                      配置公司邮箱
                    </button>
                  )}
                </div>
              </div>

              {loading ? (
                <div className="py-10 text-center text-xs text-[#697D9B]">正在加载邮箱配置...</div>
              ) : (
                <div className="space-y-5">
                  <section className="space-y-2">
                    <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#0D306F]">
                      <User className="w-4 h-4 text-[#21569E]" />
                      <span>我的个人邮箱（{personalMailboxes.length}）</span>
                      <span className="text-[11.5px] font-normal text-[#697D9B]">· 拉取的邮件仅本人可见</span>
                    </div>
                    {personalMailboxes.length === 0 ? (
                      <div className="p-4 rounded-lg border border-dashed border-[#CBD8EA] bg-[#F7FAFE] text-xs text-[#697D9B] text-center">
                        暂未绑定个人邮箱，支持 QQ、163、126、阿里/腾讯/网易企业邮、Gmail 与自建 POP3/IMAP。
                      </div>
                    ) : (
                      <div className="space-y-2">{personalMailboxes.map(renderMailboxRow)}</div>
                    )}
                  </section>

                  <section className="space-y-2">
                    <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#0D306F]">
                      <Building2 className="w-4 h-4 text-[#21569E]" />
                      <span>公司公共邮箱（{companyMailboxes.length}）</span>
                      <span className="text-[11.5px] font-normal text-[#697D9B]">· 按部门或全公司权限共享</span>
                    </div>
                    {companyMailboxes.length === 0 ? (
                      <div className="p-4 rounded-lg border border-dashed border-[#CBD8EA] bg-[#F7FAFE] text-xs text-[#697D9B] text-center">
                        {canManageCompany
                          ? '暂未配置公司公共邮箱（如 sales@、support@ 等），点击右上角「配置公司邮箱」添加。'
                          : '暂无对你开放的公司公共邮箱。'}
                      </div>
                    ) : (
                      <div className="space-y-2">{companyMailboxes.map(renderMailboxRow)}</div>
                    )}
                  </section>
                </div>
              )}

              <div className="px-3.5 py-2.5 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] flex items-start gap-2 text-[11.5px] text-[#465B78] leading-relaxed">
                <Lock className="w-3.5 h-3.5 text-[#21569E] shrink-0 mt-0.5" />
                <div>
                  授权码使用 AES-256-GCM 加密存库，绝不回传前端或写入日志；POP3 仅允许只读命令（绝不发送删信），IMAP 以只读锁拉取。
                  {hasEphemeralKeyWarning && (
                    <span className="block text-amber-700 mt-0.5">
                      提示：当前服务端未检测到固定加密密钥环境变量（如 SESSION_SECRET），服务重启后需重新填写授权码保存。
                    </span>
                  )}
                </div>
              </div>
            </>
          ) : (
            <form id="mailbox-config-form" onSubmit={(e) => void handleSave(e)} className="space-y-4 text-[13px]">
              {!form.id && canManageCompany && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setForm((prev) => ({ ...prev, scope: 'personal', departmentId: '' }))}
                    className={`flex-1 py-2 px-3 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                      form.scope === 'personal'
                        ? 'bg-[#EEF4FB] border-[#21569E] text-[#0D306F] font-semibold'
                        : 'bg-white border-[#DCE5F2] text-[#465B78] hover:bg-[#F7FAFE]'
                    }`}
                  >
                    <User className="w-3.5 h-3.5" />
                    个人邮箱（仅本人可见）
                  </button>
                  <button
                    type="button"
                    onClick={() => setForm((prev) => ({ ...prev, scope: 'company' }))}
                    className={`flex-1 py-2 px-3 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                      form.scope === 'company'
                        ? 'bg-[#EEF4FB] border-[#21569E] text-[#0D306F] font-semibold'
                        : 'bg-white border-[#DCE5F2] text-[#465B78] hover:bg-[#F7FAFE]'
                    }`}
                  >
                    <Building2 className="w-3.5 h-3.5" />
                    公司公共邮箱（团队共享）
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="邮箱服务商预设">
                  <select
                    value={form.providerPreset}
                    onChange={(e) =>
                      applyPresetAndProtocol(e.target.value as MailboxProviderPresetId, form.protocol, form.useTls)
                    }
                    className={`${selectCls} w-full`}
                  >
                    {presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="收信协议">
                  <select
                    value={form.protocol}
                    onChange={(e) =>
                      applyPresetAndProtocol(form.providerPreset, e.target.value as MailboxProtocol, form.useTls)
                    }
                    className={`${selectCls} w-full`}
                  >
                    <option value="imap">IMAP（推荐 · 精确续传）</option>
                    <option value="pop3">POP3（兼容 · UIDL 去重）</option>
                  </select>
                </Field>
              </div>

              {activePreset?.authTip && (
                <div className="px-3 py-2 rounded-lg bg-[#EEF4FB] border border-[#C7D9F1] text-xs text-[#174A8D] leading-relaxed">
                  {activePreset.authTip}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="邮箱地址 *">
                  <input
                    required
                    type="email"
                    placeholder="name@company.com"
                    value={form.emailAddress}
                    onChange={(e) => {
                      const val = e.target.value;
                      setForm((prev) => ({
                        ...prev,
                        emailAddress: val,
                        username: !prev.username || prev.username === prev.emailAddress ? val : prev.username,
                      }));
                    }}
                    className={inputCls}
                  />
                </Field>
                <Field label="备注名称">
                  <input
                    placeholder={form.scope === 'company' ? '例如：客服公共邮箱' : '例如：我的工作邮箱'}
                    value={form.label}
                    onChange={(e) => setForm((prev) => ({ ...prev, label: e.target.value }))}
                    className={inputCls}
                  />
                </Field>
                <Field label="登录账号（默认同邮箱地址） *">
                  <input
                    required
                    value={form.username}
                    onChange={(e) => setForm((prev) => ({ ...prev, username: e.target.value }))}
                    className={inputCls}
                  />
                </Field>
                <Field label={form.id ? '授权码 / 应用密码（留空不修改）' : '授权码 / 应用密码 *'}>
                  <input
                    required={!form.id}
                    type="password"
                    autoComplete="new-password"
                    placeholder={form.id ? '已加密保存，如需更换请填写新授权码' : '请填客户端授权码（非网页登录密码）'}
                    value={form.authSecret}
                    onChange={(e) => setForm((prev) => ({ ...prev, authSecret: e.target.value }))}
                    className={inputCls}
                  />
                </Field>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-1">
                  <Field label="服务器地址 *">
                    <input
                      required
                      placeholder={form.protocol === 'imap' ? 'imap.example.com' : 'pop.example.com'}
                      value={form.host}
                      onChange={(e) => setForm((prev) => ({ ...prev, host: e.target.value }))}
                      className={`${inputCls} font-mono text-xs`}
                    />
                  </Field>
                </div>
                <Field label="端口 *">
                  <input
                    required
                    type="number"
                    min={1}
                    max={65535}
                    value={form.port}
                    onChange={(e) => setForm((prev) => ({ ...prev, port: e.target.value }))}
                    className={`${inputCls} tabular-nums`}
                  />
                </Field>
                <Field label="连接加密方式">
                  <select
                    value={form.useTls ? 'tls' : 'starttls'}
                    onChange={(e) =>
                      applyPresetAndProtocol(form.providerPreset, form.protocol, e.target.value === 'tls')
                    }
                    className={`${selectCls} w-full`}
                  >
                    <option value="tls">隐式 TLS（推荐 · 993/995）</option>
                    <option value="starttls">STARTTLS 升级（143/110）</option>
                  </select>
                </Field>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {form.protocol === 'imap' ? (
                  <Field label="收信文件夹（IMAP）">
                    <input
                      value={form.folder}
                      onChange={(e) => setForm((prev) => ({ ...prev, folder: e.target.value }))}
                      className={inputCls}
                    />
                  </Field>
                ) : (
                  <Field label="POP3 同步模式">
                    <div className="px-3 py-2 rounded-md border border-[#DCE5F2] bg-[#F4F7FB] text-xs text-[#465B78]">
                      仅 UIDL + RETR 只读
                    </div>
                  </Field>
                )}
                <Field label="自动轮询频率">
                  <select
                    value={form.pollIntervalMinutes}
                    onChange={(e) => setForm((prev) => ({ ...prev, pollIntervalMinutes: e.target.value }))}
                    className={`${selectCls} w-full`}
                  >
                    <option value="0">仅手动同步</option>
                    <option value="5">每 5 分钟</option>
                    <option value="15">每 15 分钟</option>
                    <option value="30">每 30 分钟</option>
                    <option value="60">每 60 分钟</option>
                  </select>
                </Field>
                <Field label="单次最多拉取封数">
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={form.maxFetchPerSync}
                    onChange={(e) => setForm((prev) => ({ ...prev, maxFetchPerSync: e.target.value }))}
                    className={`${inputCls} tabular-nums`}
                  />
                </Field>
              </div>

              {form.scope === 'company' && (
                <Field label="公司邮箱可见范围">
                  <select
                    value={form.departmentId}
                    onChange={(e) => setForm((prev) => ({ ...prev, departmentId: e.target.value }))}
                    className={`${selectCls} w-full`}
                  >
                    <option value="">全公司成员共享（需具备信号查看权限）</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        仅限部门：{d.name}
                      </option>
                    ))}
                  </select>
                </Field>
              )}

              <label className="inline-flex items-center gap-2 text-xs text-[#465B78] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(e) => setForm((prev) => ({ ...prev, enabled: e.target.checked }))}
                />
                启用该邮箱同步
              </label>
            </form>
          )}
        </div>

      {(mode === 'form' || (!embedded && onClose)) && (
        <div className="px-5 py-3 border-t border-[#DCE5F2] bg-[#F7FAFE] flex flex-wrap items-center justify-between gap-2 shrink-0">
          {mode === 'form' ? (
            <>
              <button
                type="button"
                disabled={testingId === 'draft' || saving || !form.host.trim()}
                onClick={() => void handleTestDraft()}
                className={btnSecondary}
              >
                <PlugZap className="w-3.5 h-3.5 text-[#21569E]" />
                {testingId === 'draft' ? '正在测试连接...' : '测试连接'}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMode('list');
                    setFeedback(null);
                  }}
                  className={btnSecondary}
                >
                  取消
                </button>
                <button
                  type="submit"
                  form="mailbox-config-form"
                  disabled={saving}
                  className={btnPrimary}
                >
                  {saving ? '保存中...' : form.id ? '保存修改' : '保存并绑定'}
                </button>
              </div>
            </>
          ) : (
            <div className="w-full flex justify-end">
              <button type="button" onClick={onClose} className={btnSecondary}>
                完成
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );

  return panelBody;
}

export function MailboxConfigDialog({
  open,
  onClose,
  onMailboxesChanged,
  onSignalsSynced,
}: MailboxConfigDialogProps) {
  return (
    <NativeDialog open={open} onClose={onClose} ariaLabel="邮箱收信配置（POP3 / IMAP）" className="max-w-3xl">
      <MailboxConfigPanel
        open={open}
        onClose={onClose}
        onMailboxesChanged={onMailboxesChanged}
        onSignalsSynced={onSignalsSynced}
      />
    </NativeDialog>
  );
}
