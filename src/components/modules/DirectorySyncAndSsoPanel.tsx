import { CheckCircle2, Copy, KeyRound, RefreshCw, Save, ShieldCheck, Users } from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { btnPrimary, btnSecondary, Card, Field, HelpTip, inputCls, selectCls } from '../shared/ui';

type DirectoryProviderId = 'wecom' | 'dingtalk' | 'feishu';
type SsoProtocol = 'oidc' | 'saml' | 'im_sso';

const PROVIDERS: Array<{ id: DirectoryProviderId; connectorId: string; name: string; corpId: string }> = [
  { id: 'wecom', connectorId: 'src-wecom', name: '企业微信通讯录', corpId: 'ww8a92c4e1f0******' },
  { id: 'dingtalk', connectorId: 'src-dingtalk', name: '钉钉企业通讯录', corpId: 'ding9f30a82e******' },
  { id: 'feishu', connectorId: 'src-feishu', name: '飞书组织架构', corpId: 'cli_a62f19d0******' },
];

const SAMPLE_DIFFS: Record<DirectoryProviderId, Array<{ id: string; changeType: '新增成员' | '部门调动' | '新增部门' | '离职待停用'; targetName: string; detail: string }>> = {
  wecom: [
    { id: 'diff-1', changeType: '新增部门', targetName: '华南交付与实施部 (DEPT-HN)', detail: '上级部门：总部' },
    { id: 'diff-2', changeType: '新增成员', targetName: '陆嘉禾 · 高级交付架构师', detail: 'lu.jh@xinghai.cn · 归属：华南交付与实施部' },
    { id: 'diff-3', changeType: '部门调动', targetName: '宋雪 · 财务高级专员', detail: '财务部 → 业财协同专项组' },
    { id: 'diff-4', changeType: '离职待停用', targetName: '高启明 · 外包测试工程师', detail: '企微通讯录已离职，建议冻结登录' },
  ],
  dingtalk: [
    { id: 'diff-d1', changeType: '新增成员', targetName: '陈志豪 · 供应链计划专员', detail: 'chen.zh@xinghai.cn · 归属：供应链与交付部' },
  ],
  feishu: [
    { id: 'diff-f1', changeType: '新增部门', targetName: 'AI 效能创新实验室 (DEPT-AI)', detail: '飞书一级部门' },
  ],
};

export function DirectorySyncAndSsoPanel() {
  const {
    departments, users, sources, authStatus, permissions, busyAction,
    directorySsoPanelState: state, updateDirectorySsoPanelState, saveDirectorySsoConfig, applyDirectorySyncChanges, showToast,
  } = useAppStore();

  const canManageOrg = permissions.includes('org:manage');
  const activeMeta = PROVIDERS.find((p) => p.id === state.selectedProviderId) || PROVIDERS[0];
  const activeDiffs = SAMPLE_DIFFS[state.selectedProviderId] || [];
  const connector = sources.find((s) => s.id === activeMeta.connectorId);
  const [ssoResult, setSsoResult] = useState<string | null>(null);

  const callbackUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/auth/sso/${state.ssoProtocol}/callback`
      : 'https://haflow.corp.internal/api/auth/sso/oidc/callback';

  const handleApplyDiff = async () => {
    if (!canManageOrg) return showToast('需要 org:manage 权限', 'warning');
    const changes = activeDiffs.map((d) => {
      if (d.changeType === '新增部门') {
        const cleanDept = d.targetName.replace(/\s*\([^)]+\)\s*$/, '').trim();
        return { id: d.id, changeType: d.changeType, targetName: cleanDept, departmentName: cleanDept, detail: d.detail };
      }
      const [rawName, rawTitle] = d.targetName.split('·').map((s) => s.trim());
      const deptMatch = d.detail.match(/归属：([^\s·]+)/);
      const transferMatch = d.detail.match(/→\s*([^\s（(]+)/);
      const emailMatch = d.detail.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
      return {
        id: d.id, changeType: d.changeType, targetName: rawName || d.targetName, title: rawTitle || undefined,
        email: emailMatch?.[1] || undefined, departmentName: transferMatch?.[1] || deptMatch?.[1] || departments[0]?.name || '协同运营部',
        detail: d.detail,
      };
    });
    const res = await applyDirectorySyncChanges({ providerId: state.selectedProviderId, providerName: activeMeta.name, changes });
    if (res) updateDirectorySsoPanelState({ appliedDiffIds: res.appliedIds });
  };

  return (
    <div className="space-y-5">
      {authStatus && (
        <Card className="p-3.5 text-[13px] text-slate-700 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70">
          <span>服务端认证策略：模式 <strong className="text-blue-700">{authStatus.mode}</strong> · 会话 TTL {authStatus.sessionTtlMinutes} 分钟 · 闲置超时 {authStatus.sessionIdleMinutes} 分钟</span>
          <span className="text-xs text-slate-500">当前组织：{departments.length} 部门 / {users.length} 成员</span>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-900 flex items-center gap-1.5"><Users className="w-4 h-4 text-blue-700" /> 企业通讯录同步</span>
            <span className="text-xs text-slate-500">{connector?.externalEnvReady ? '凭据就绪' : '外部环境待验证'}</span>
          </div>
          <div className="flex gap-2">
            {PROVIDERS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => updateDirectorySsoPanelState({ selectedProviderId: p.id })}
                className={`px-3 py-1.5 text-xs rounded-md border cursor-pointer ${state.selectedProviderId === p.id ? 'bg-blue-700 text-white border-blue-700' : 'bg-white text-slate-700 border-slate-200'}`}
              >
                {p.name}
              </button>
            ))}
          </div>
          <div className="text-xs text-slate-500">同步源：{activeMeta.name} ({activeMeta.corpId})</div>
          <div className="space-y-2">
            {activeDiffs.map((d) => {
              const applied = state.appliedDiffIds.includes(d.id);
              return (
                <div key={d.id} className="text-xs border border-slate-200 rounded p-2.5 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-blue-700 mr-1.5">[{d.changeType}]</span>
                    <span className="font-medium text-slate-900">{d.targetName}</span>
                    <div className="text-slate-500 mt-0.5">{d.detail}</div>
                  </div>
                  {applied && <span className="text-emerald-700 flex items-center gap-1 shrink-0"><CheckCircle2 className="w-3.5 h-3.5" /> 已落库</span>}
                </div>
              );
            })}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={Boolean(busyAction) || !canManageOrg} onClick={() => void handleApplyDiff()} className={btnPrimary}>
              <RefreshCw className="w-3.5 h-3.5" />
              <span>应用增量到 SQLite 组织库</span>
              <HelpTip
                invert
                title="应用企业通讯录增量变更"
                content="将上述新增部门、成员调动与离职停用差异原子写入本地 SQLite 组织库，并记录操作审计日志。"
              />
            </button>
          </div>
        </Card>

        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <KeyRound className="w-4 h-4 text-blue-700" />
              <span>企业 SSO 单点登录配置</span>
            </div>
            <HelpTip terms={['SSO', 'OIDC', 'SAML']} title="企业单点登录（SSO）说明" />
          </div>
          <Field
            label="SSO 协议"
            tooltip="支持 OIDC（现代 OAuth 2.0 身份协议）、SAML 2.0（政企标准单点登录协议）以及企微/钉钉/飞书免登。"
          >
            <select value={state.ssoProtocol} onChange={(e) => updateDirectorySsoPanelState({ ssoProtocol: e.target.value as SsoProtocol })} className={selectCls + ' w-full'}>
              <option value="oidc">OIDC / OAuth 2.0</option>
              <option value="saml">SAML 2.0</option>
              <option value="im_sso">企业微信 / 钉钉 / 飞书免登</option>
            </select>
          </Field>
          {state.ssoProtocol === 'oidc' && (
            <>
              <Field label="OIDC Issuer URL"><input value={state.oidcIssuer} onChange={(e) => updateDirectorySsoPanelState({ oidcIssuer: e.target.value })} className={inputCls} /></Field>
              <Field label="Client ID"><input value={state.oidcClientId} onChange={(e) => updateDirectorySsoPanelState({ oidcClientId: e.target.value })} className={inputCls} /></Field>
            </>
          )}
          {state.ssoProtocol === 'saml' && (
            <Field label="SAML IdP SSO URL"><input value={state.samlSsoUrl} onChange={(e) => updateDirectorySsoPanelState({ samlSsoUrl: e.target.value })} className={inputCls} /></Field>
          )}
          <Field label="Redirect Callback URI">
            <div className="flex gap-2">
              <input value={callbackUrl} readOnly className={inputCls + ' font-mono text-xs bg-slate-50'} />
              <button type="button" onClick={() => { void navigator.clipboard?.writeText(callbackUrl); showToast('已复制回调地址', 'info'); }} className={btnSecondary}><Copy className="w-3.5 h-3.5" /></button>
            </div>
          </Field>
          <div className="flex flex-wrap gap-2 pt-1">
            <button type="button" disabled={Boolean(busyAction) || !canManageOrg} onClick={() => void saveDirectorySsoConfig()} className={btnPrimary}>
              <Save className="w-3.5 h-3.5" /> 保存配置
            </button>
            <button
              type="button"
              onClick={() => {
                const ok = state.ssoProtocol === 'im_sso' || /^https?:\/\/.+/.test((state.ssoProtocol === 'oidc' ? state.oidcIssuer : state.samlSsoUrl).trim());
                setSsoResult(ok ? '格式校验通过；生产环境配置真实 IdP 凭据后即可启用免登。' : '请填写以 https:// 开头的合法地址。');
              }}
              className={btnSecondary}
            >
              <ShieldCheck className="w-3.5 h-3.5" /> 校验配置
            </button>
          </div>
          {ssoResult && <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded p-2.5">{ssoResult}</div>}
        </Card>
      </div>
    </div>
  );
}
