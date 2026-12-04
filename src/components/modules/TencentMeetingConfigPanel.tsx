import { Copy, Download, Play, Save, Video } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { TencentMeetingConfig, TencentMeetingConfigResponse, TencentMeetingPullResult, TencentMeetingTestResult } from '../../types/domain';
import { btnPrimary, btnSecondary, Card, Field, inputCls } from '../shared/ui';

interface TencentMeetingConfigPanelProps {
  canManage: boolean;
  onSuccess?: (message: string) => void;
  onError?: (err: unknown) => void;
}

export function TencentMeetingConfigPanel({ canManage, onSuccess, onError }: TencentMeetingConfigPanelProps) {
  const refreshBootstrap = useAppStore((s) => s.refreshBootstrap);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [data, setData] = useState<TencentMeetingConfigResponse | null>(null);
  const [form, setForm] = useState<Omit<TencentMeetingConfig, 'updatedBy' | 'updatedAt'>>({
    enabled: true, apiBaseUrl: 'https://api.meeting.qq.com', appId: '', sdkId: '', defaultOperatorId: '',
    operatorIdType: 1, defaultLookbackDays: 14, autoPullOnWebhook: true, autoAnalyzeOnSync: true,
  });
  const [testResult, setTestResult] = useState<TencentMeetingTestResult | null>(null);
  const [meetingCode, setMeetingCode] = useState('');
  const [pullOperatorId, setPullOperatorId] = useState('');
  const [pullResult, setPullResult] = useState<TencentMeetingPullResult | null>(null);

  const loadConfig = useCallback(async () => {
    try {
      const resp = await apiRequest<TencentMeetingConfigResponse>('/connectors/tencent-meeting/config');
      setData(resp);
      setForm({
        enabled: resp.config.enabled, apiBaseUrl: resp.config.apiBaseUrl, appId: resp.config.appId, sdkId: resp.config.sdkId,
        defaultOperatorId: resp.config.defaultOperatorId, operatorIdType: resp.config.operatorIdType,
        defaultLookbackDays: resp.config.defaultLookbackDays, autoPullOnWebhook: resp.config.autoPullOnWebhook, autoAnalyzeOnSync: resp.config.autoAnalyzeOnSync,
      });
    } catch (err) { onError?.(err); }
  }, [onError]);

  useEffect(() => { void loadConfig(); }, [loadConfig]);

  const webhookUrl = typeof window !== 'undefined'
    ? `${window.location.origin}${data?.webhookCallbackPath || '/api/webhooks/tencent-meeting'}`
    : '/api/webhooks/tencent-meeting';

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setBusyKey('save');
    try {
      setData(await apiRequest<TencentMeetingConfigResponse>('/connectors/tencent-meeting/config', { method: 'PUT', body: form }));
      onSuccess?.('已保存腾讯会议对接配置');
    } catch (err) { onError?.(err); } finally { setBusyKey(null); }
  };

  const handleTest = async () => {
    if (!canManage) return;
    setBusyKey('test'); setTestResult(null);
    try {
      setTestResult(await apiRequest<TencentMeetingTestResult>('/connectors/tencent-meeting/test-connection', {
        method: 'POST', body: { operatorId: form.defaultOperatorId || undefined },
      }));
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) setTestResult(err.payload as unknown as TencentMeetingTestResult);
      else onError?.(err);
    } finally { setBusyKey(null); }
  };

  const handlePull = async (e: FormEvent) => {
    e.preventDefault();
    setBusyKey('pull'); setPullResult(null);
    try {
      const res = await apiRequest<TencentMeetingPullResult>('/connectors/tencent-meeting/pull-minutes', {
        method: 'POST',
        body: { meetingCode: meetingCode.trim(), operatorId: pullOperatorId.trim() || undefined, daysBack: form.defaultLookbackDays, autoAnalyze: form.autoAnalyzeOnSync },
      });
      setPullResult(res);
      if (res.ok) { await refreshBootstrap(); onSuccess?.(res.message); }
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) setPullResult(err.payload as unknown as TencentMeetingPullResult);
      else onError?.(err);
    } finally { setBusyKey(null); }
  };

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold text-slate-900 flex items-center gap-1.5"><Video className="w-4 h-4 text-blue-700" /> 腾讯会议官方 Open API / Webhook 对接</div>
          <span className="text-xs text-slate-500">服务端凭据：{data?.envStatus?.restApiReady ? '已就绪' : '外部环境待配置'}</span>
        </div>

        <Field label="Webhook 回调地址（复制填至腾讯会议管理后台）">
          <div className="flex gap-2">
            <input value={webhookUrl} readOnly className={inputCls + ' font-mono text-xs bg-slate-50'} />
            <button type="button" onClick={() => { void navigator.clipboard?.writeText(webhookUrl); onSuccess?.('已复制 Webhook 回调地址'); }} className={btnSecondary}><Copy className="w-3.5 h-3.5" /></button>
          </div>
        </Field>

        <form onSubmit={handleSave} className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="API Base URL"><input value={form.apiBaseUrl} onChange={(e) => setForm({ ...form, apiBaseUrl: e.target.value })} className={inputCls} /></Field>
          <Field label="企业 AppId"><input value={form.appId} onChange={(e) => setForm({ ...form, appId: e.target.value })} className={inputCls} /></Field>
          <Field label="默认操作人 UserId"><input value={form.defaultOperatorId} onChange={(e) => setForm({ ...form, defaultOperatorId: e.target.value })} className={inputCls} /></Field>
          <Field label="默认回溯天数"><input type="number" min={1} max={90} value={form.defaultLookbackDays} onChange={(e) => setForm({ ...form, defaultLookbackDays: Number(e.target.value) || 14 })} className={inputCls} /></Field>
          <div className="md:col-span-2 flex flex-wrap gap-2">
            {canManage && <button type="submit" disabled={busyKey === 'save'} className={btnPrimary}><Save className="w-3.5 h-3.5" /> 保存配置</button>}
            {canManage && <button type="button" disabled={busyKey === 'test'} onClick={() => void handleTest()} className={btnSecondary}><Play className="w-3.5 h-3.5" /> 测试连通性</button>}
          </div>
        </form>

        {testResult && <div className="text-xs bg-slate-50 border border-slate-200 rounded p-2.5">{testResult.ok ? '连通成功：' : '检测结果：'}{testResult.message}</div>}
      </Card>

      <Card className="p-4 space-y-3">
        <div className="text-sm font-semibold text-slate-900">按会议号手动拉取云录制/纪要</div>
        <form onSubmit={handlePull} className="flex flex-wrap gap-2">
          <input value={meetingCode} onChange={(e) => setMeetingCode(e.target.value)} placeholder="输入 9 位会议号" className={inputCls + ' max-w-xs'} required />
          <input value={pullOperatorId} onChange={(e) => setPullOperatorId(e.target.value)} placeholder="操作人 UserId（可选）" className={inputCls + ' max-w-xs'} />
          <button type="submit" disabled={busyKey === 'pull'} className={btnPrimary}><Download className="w-3.5 h-3.5" /> 拉取纪要入收件箱</button>
        </form>
        {pullResult && <div className="text-xs bg-slate-50 border border-slate-200 rounded p-2.5">{pullResult.message}</div>}
      </Card>
    </div>
  );
}
