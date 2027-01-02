import { useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { btnPrimary, btnSecondary, Card, inputCls } from '../shared/ui';

export interface MappingProofStatus {
  required: boolean;
  confirmed: boolean;
  roles: { key: string; label: string }[];
}

interface Preview {
  ticket: string;
  rows: { key: string; label: string; fieldLabel: string; id: string; raw: string; unit: string; yuan: string }[];
}

export function E9MappingProof({ workflowId, revisionToken, status, disabled, refresh }: {
  workflowId: string;
  revisionToken: string;
  status: MappingProofStatus;
  disabled: boolean;
  refresh: () => Promise<void>;
}) {
  const [requestId, setRequestId] = useState('');
  const [expected, setExpected] = useState<Record<string,string>>({});
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const incomplete = !requestId.trim() || status.roles.some(r => !expected[r.key]?.trim());

  async function submit() {
    setBusy(true);
    setError('');
    try {
      const result = await apiRequest<Preview & {confirmed:boolean}>(
        `/e9-workbench/workflows/${encodeURIComponent(workflowId)}/mapping-proof`,
        { method: 'POST', body: { requestId: requestId.trim(), expected, revisionToken, ticket: preview?.ticket } }
      );
      if (result.confirmed) {
        setPreview(undefined);
        setExpected({});
        setRequestId('');
        await refresh();
      } else setPreview(result);
    } catch (err) {
      setPreview(undefined);
      setError(err instanceof Error ? err.message : '读取失败，请重新核对');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-3 p-4 text-xs" >
      <strong className="text-sm text-[#0D306F]">原单金额核对</strong>
      {status.confirmed ? (
        <p className="text-emerald-700">当前版本已核对原单。请以发布前业务验收结果为准。</p>
      ) : (
        <>
          <p>先保存配置并生成必测用例。打开本人有权查看的同流程历史单据，选择关键金额互不相同的一张，按原单换算为元后独立填写。系统将只读查询泛微，不修改单据。</p>
          {!status.required && <p>当前为离线演练，合成用例无法证明实际字段映射正确。</p>}
          <fieldset disabled={disabled || busy || !!preview} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label>泛微原单编号
              <input className={inputCls + ' w-full'} autoComplete="off" value={requestId} onChange={e => setRequestId(e.target.value)} />
            </label>
            {status.roles.map(role => (
              <label key={role.key}>原单{role.label}（元）
                <input className={inputCls + ' w-full'} inputMode="decimal" autoComplete="off" value={expected[role.key] || ''}
                  onChange={e => setExpected({...expected, [role.key]: e.target.value})} />
              </label>
            ))}
          </fieldset>
          {preview && (
            <div className="space-y-2 rounded border p-3">
              <p>原单 #{requestId} · 请逐项对照来源和单位，10 分钟内确认。确认时会重新读取单据。</p>
              {preview.rows.map(row => (
                <p key={row.key}>{row.label} ← {row.fieldLabel}（{row.id}） · 原值 {row.raw} · 映射单位 {row.unit === 'wan' ? '万元' : '元'} · 折合 {row.yuan} 元</p>
              ))}
              <button type="button" disabled={busy} className={btnSecondary} onClick={() => setPreview(undefined)}>重新录入</button>
            </div>
          )}
          {error && <p role="alert" className="text-red-700">{error}</p>}
          <button type="button" className={btnPrimary} disabled={busy || disabled || incomplete} onClick={() => void submit()}>
            {busy ? '正在核对…' : preview ? '确认原单金额与单位一致' : '读取原单并比对'}
          </button>
        </>
      )}
    </Card>
  );
}
