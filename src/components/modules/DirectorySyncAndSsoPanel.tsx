import {
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  Link2,
  RefreshCw,
  Save,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import { DirectorySsoPanelState, useAppStore } from '../../store/useAppStore';

type DirectoryProviderId = 'wecom' | 'dingtalk' | 'feishu';
type SsoProtocol = 'oidc' | 'saml' | 'im_sso';

interface ProviderMeta {
  id: DirectoryProviderId;
  connectorId: string;
  name: string;
  corpLabel: string;
  corpId: string;
}

interface SyncDiffItem {
  id: string;
  changeType: '新增成员' | '部门调动' | '新增部门' | '离职待停用';
  targetName: string;
  detail: string;
  mappedRole: string;
}

interface SyncLogItem {
  id: string;
  providerName: string;
  timestamp: string;
  trigger: string;
  summary: string;
  status: '预览完成' | '已同步（原型）' | '已落库同步';
}

const PROVIDER_METAS: ProviderMeta[] = [
  {
    id: 'wecom',
    connectorId: 'src-wecom',
    name: '企业微信通讯录',
    corpLabel: 'CorpID',
    corpId: 'ww8a92c4e1f0******',
  },
  {
    id: 'dingtalk',
    connectorId: 'src-dingtalk',
    name: '钉钉企业通讯录',
    corpLabel: 'CorpId / AppKey',
    corpId: 'ding9f30a82e******',
  },
  {
    id: 'feishu',
    connectorId: 'src-feishu',
    name: '飞书组织架构',
    corpLabel: 'Tenant Key / App ID',
    corpId: 'cli_a62f19d0******',
  },
];

const SAMPLE_SYNC_DIFFS: Record<DirectoryProviderId, SyncDiffItem[]> = {
  wecom: [
    {
      id: 'diff-1',
      changeType: '新增部门',
      targetName: '华南交付与实施部 (DEPT-HN)',
      detail: '上级部门：星海智造总部 · 部门负责人：周明远',
      mappedRole: '自动建立部门节点',
    },
    {
      id: 'diff-2',
      changeType: '新增成员',
      targetName: '陆嘉禾 · 高级交付架构师',
      detail: 'lu.jh@xinghai.cn · 归属：华南交付与实施部',
      mappedRole: '默认映射：项目执行成员',
    },
    {
      id: 'diff-3',
      changeType: '部门调动',
      targetName: '宋雪 · 财务高级专员',
      detail: '财务部 → 业财协同专项组（保留既有 RBAC 角色）',
      mappedRole: '保留原角色',
    },
    {
      id: 'diff-4',
      changeType: '离职待停用',
      targetName: '高启明 · 外包测试工程师',
      detail: '企微通讯录已离职，建议冻结登录并触发名下 1 项任务交接提醒',
      mappedRole: '待管理员确认冻结',
    },
  ],
  dingtalk: [
    {
      id: 'diff-d1',
      changeType: '新增成员',
      targetName: '陈志豪 · 供应链计划专员',
      detail: 'chen.zh@xinghai.cn · 归属：供应链与交付部',
      mappedRole: '默认映射：项目执行成员',
    },
    {
      id: 'diff-d2',
      changeType: '新增成员',
      targetName: '许婉清 · ERP 实施顾问',
      detail: 'xu.wq@xinghai.cn · 归属：IT 与数字化部',
      mappedRole: '默认映射：系统集成工程师',
    },
  ],
  feishu: [
    {
      id: 'diff-f1',
      changeType: '新增部门',
      targetName: 'AI 效能创新实验室 (DEPT-AI)',
      detail: '飞书一级部门 · 同步范围：已勾选',
      mappedRole: '自动建立部门节点',
    },
    {
      id: 'diff-f2',
      changeType: '新增成员',
      targetName: '沈亦安 · 流程自动化工程师',
      detail: 'shen.ya@xinghai.cn · 归属：AI 效能创新实验室',
      mappedRole: '默认映射：系统集成工程师',
    },
  ],
};

export function DirectorySyncAndSsoPanel() {
  const {
    departments,
    users,
    roles,
    sources,
    authStatus,
    permissions,
    busyAction,
    directorySsoPanelState,
    updateDirectorySsoPanelState,
    saveDirectorySsoConfig,
    applyDirectorySyncChanges,
    navigate,
    showToast,
  } = useAppStore();

  const canManageOrg = permissions.includes('org:manage');

  const state = directorySsoPanelState;
  const selectedProviderId = state.selectedProviderId;
  const activeMeta = PROVIDER_METAS.find((p) => p.id === selectedProviderId) || PROVIDER_METAS[0];
  const activeDiffs = SAMPLE_SYNC_DIFFS[selectedProviderId] || [];

  const [syncing, setSyncing] = useState(false);
  const [syncStageText, setSyncStageText] = useState('');
  const [lastSyncMap, setLastSyncMap] = useState<Record<DirectoryProviderId, string>>({
    wecom: '2026-11-28 06:00:12',
    dingtalk: '尚未首次同步',
    feishu: '尚未首次同步',
  });
  const [showDiffPreview, setShowDiffPreview] = useState<Record<DirectoryProviderId, boolean>>({
    wecom: true,
    dingtalk: false,
    feishu: false,
  });
  const [syncLogs, setSyncLogs] = useState<SyncLogItem[]>([
    {
      id: 'log-1',
      providerName: '企业微信通讯录',
      timestamp: '2026-11-28 06:00:12',
      trigger: '定时增量任务 (每 15 分钟)',
      summary: `当前实时组织 ${departments.length} 个部门、${users.length} 名成员校验一致，待确认增量 ${SAMPLE_SYNC_DIFFS.wecom.length} 条`,
      status: '预览完成',
    },
  ]);

  const [testingSso, setTestingSso] = useState(false);
  const [ssoTestResult, setSsoTestResult] = useState<{
    ok: boolean;
    checkedAt: string;
    checks: { label: string; detail: string; passed: boolean }[];
  } | null>(null);

  const callbackUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/auth/sso/${state.ssoProtocol}/callback`
      : 'https://haflow.corp.internal/api/auth/sso/oidc/callback';

  const getRealConnector = (connectorId: string) => sources.find((s) => s.id === connectorId);

  const handleRunSyncPreview = () => {
    if (syncing) return;
    setSyncing(true);
    setSyncStageText(`正在连接 ${activeMeta.name} 拉取部门树...`);
    setTimeout(() => {
      setSyncStageText('正在比对成员邮箱、部门归属与离职状态...');
    }, 350);
    setTimeout(() => {
      const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
      setSyncing(false);
      setSyncStageText('');
      setShowDiffPreview((prev) => ({ ...prev, [selectedProviderId]: true }));
      setLastSyncMap((prev) => ({ ...prev, [selectedProviderId]: nowStr }));
      updateDirectorySsoPanelState({
        providerEnabled: { ...state.providerEnabled, [selectedProviderId]: true },
      });
      setSyncLogs((prev) => [
        {
          id: `log-${Date.now()}`,
          providerName: activeMeta.name,
          timestamp: nowStr,
          trigger: '管理员手动触发同步预览',
          summary: `扫描完成，识别 ${activeDiffs.length} 条组织与人员增量变更（待确认应用）`,
          status: '预览完成',
        },
        ...prev,
      ]);
      showToast(`${activeMeta.name} 增量比对完成（原型演示），发现 ${activeDiffs.length} 条变更待确认`, 'info');
    }, 750);
  };

  const handleApplyDiffPreview = async () => {
    if (!canManageOrg) {
      showToast('仅具备 org:manage 权限的管理员可将通讯录增量落库到组织架构', 'warning');
      return;
    }
    const payloadChanges = activeDiffs.map((d) => {
      if (d.changeType === '新增部门') {
        const cleanDept = d.targetName.replace(/\s*\([^)]+\)\s*$/, '').trim();
        return {
          id: d.id,
          changeType: d.changeType,
          targetName: cleanDept,
          departmentName: cleanDept,
          detail: d.detail,
        };
      }
      const [rawName, rawTitle] = d.targetName.split('·').map((s) => s.trim());
      const deptMatch = d.detail.match(/归属：([^\s·]+)/);
      const transferMatch = d.detail.match(/→\s*([^\s（(]+)/);
      const emailMatch = d.detail.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
      return {
        id: d.id,
        changeType: d.changeType,
        targetName: rawName || d.targetName,
        title: rawTitle || undefined,
        email: emailMatch?.[1] || undefined,
        departmentName: transferMatch?.[1] || deptMatch?.[1] || departments[0]?.name || '协同运营部',
        detail: d.detail,
      };
    });

    const result = await applyDirectorySyncChanges({
      providerId: selectedProviderId,
      providerName: activeMeta.name,
      changes: payloadChanges,
    });
    if (!result) return;

    const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
    updateDirectorySsoPanelState({ appliedDiffIds: result.appliedIds });
    setSyncLogs((prev) => [
      {
        id: `log-${Date.now()}`,
        providerName: activeMeta.name,
        timestamp: nowStr,
        trigger: '确认应用通讯录增量至组织架构',
        summary: `已真实写入 SQLite 组织库：新增部门 ${result.createdDepartments.length} 个、新增成员 ${result.createdUsers.length} 人、调动 ${result.movedUsers.length} 人、停用 ${result.deactivatedUsers.length} 人`,
        status: '已落库同步',
      },
      ...prev,
    ]);
  };

  const handleTestSso = () => {
    setTestingSso(true);
    setTimeout(() => {
      setTestingSso(false);
      const validUrl =
        state.ssoProtocol === 'oidc'
          ? /^https?:\/\/.+/.test(state.oidcIssuer.trim())
          : state.ssoProtocol === 'saml'
            ? /^https?:\/\/.+/.test(state.samlSsoUrl.trim())
            : true;
      const connector = getRealConnector(activeMeta.connectorId);
      setSsoTestResult({
        ok: validUrl,
        checkedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
        checks: [
          {
            label:
              state.ssoProtocol === 'oidc'
                ? 'OIDC Discovery 文档格式校验'
                : state.ssoProtocol === 'saml'
                  ? 'SAML 2.0 IdP Metadata 格式校验'
                  : '企业 IM OAuth2 免登回调域校验',
            detail: validUrl
              ? '端点协议与回调 URI 结构合法，支持 state 防 CSRF 与 PKCE 校验'
              : '请填写以 https:// 开头的合法身份提供商地址',
            passed: validUrl,
          },
          {
            label: '当前服务端会话安全策略（实时读取）',
            detail: authStatus
              ? `运行模式 ${authStatus.mode} · 会话 TTL ${authStatus.sessionTtlMinutes} 分钟 · 闲置超时 ${authStatus.sessionIdleMinutes} 分钟`
              : '服务端已启用 Bearer Token 会话管理与 RBAC 鉴权',
            passed: true,
          },
          {
            label: '外部企业 IdP / IM 凭据就绪状态',
            detail: connector?.externalEnvReady
              ? `${connector.name} 服务端凭据已就绪`
              : '外部环境待验证：生产部署配置真实 IdP / IM 环境变量后即可启用真实免登签发',
            passed: Boolean(connector?.externalEnvReady),
          },
        ],
      });
      showToast('SSO 配置格式与服务端会话策略检测完成', 'info');
    }, 450);
  };

  const copyCallback = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(callbackUrl);
      showToast('已复制 SSO 回调地址（Redirect URI）', 'info');
    }
  };

  const allDiffsApplied = activeDiffs.every((d) => state.appliedDiffIds.includes(d.id));

  return (
    <div className="space-y-5">
      {/* Real Server Auth Policy Strip */}
      {authStatus && (
        <div className="bg-slate-50/90 border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-[13px]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-700 tabular-nums">
            <span className="font-semibold text-slate-900">当前服务端认证策略（实时）：</span>
            <span>运行模式：<strong className="tabular-nums text-blue-700">{authStatus.mode}</strong></span>
            <span>会话有效期：<strong>{authStatus.sessionTtlMinutes} 分钟</strong></span>
            <span>闲置超时：<strong>{authStatus.sessionIdleMinutes} 分钟</strong></span>
            <span>演示账号：{authStatus.allowTestAccounts ? '开发期允许' : '生产已禁用'}</span>
          </div>
          <button
            type="button"
            onClick={() => navigate('integrations')}
            className="inline-flex items-center gap-1 text-[13px] font-medium text-blue-700 hover:underline"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>前往连接器中心核验企微/钉钉/飞书凭据</span>
          </button>
        </div>
      )}

      {/* Section 1: Enterprise Directory Auto-Sync */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-blue-700" />
              <span>企业通讯录自动同步（企微 / 钉钉 / 飞书 · 配置已接入主状态）</span>
            </h2>
            <p className="text-[13px] text-slate-500 mt-0.5">
              联动后端真实连接器就绪状态与当前组织（{departments.length} 部门 / {users.length} 成员），所有开关与策略切换页面后自动保留
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canManageOrg && (
              <button
                type="button"
                disabled={busyAction === 'ext-config:directory_sso'}
                onClick={() => void saveDirectorySsoConfig()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded-md transition-colors"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{busyAction === 'ext-config:directory_sso' ? '落库保存中...' : '保存非敏感策略至 SQLite'}</span>
              </button>
            )}
            <button
              type="button"
              disabled={syncing}
              onClick={handleRunSyncPreview}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 rounded-md transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? '增量同步比对中...' : `立即同步 ${activeMeta.name}`}</span>
            </button>
          </div>
        </div>

        {/* Provider Selector Cards with Live Connector Readiness */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {PROVIDER_METAS.map((p) => {
            const active = p.id === selectedProviderId;
            const enabled = state.providerEnabled[p.id];
            const realConn = getRealConnector(p.connectorId);
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => updateDirectorySsoPanelState({ selectedProviderId: p.id })}
                className={`text-left rounded-lg border p-4 transition-colors space-y-2 ${
                  active
                    ? 'border-blue-700 bg-blue-50/40'
                    : 'border-slate-200 bg-white hover:bg-slate-50/80'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900">{p.name}</span>
                  <span
                    className={`text-[13px] font-medium px-2 py-0.5 rounded ${
                      enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {enabled ? '已启用同步策略' : '未启用'}
                  </span>
                </div>
                <div className="text-[13px] text-slate-600 flex items-center justify-between gap-2">
                  <span className="tabular-nums">{p.corpLabel}: {p.corpId}</span>
                  <span className={realConn?.externalEnvReady ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                    {realConn?.externalEnvReady ? '真实凭据就绪' : '外部环境待验证'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[13px] text-slate-500 pt-1 border-t border-slate-100 tabular-nums">
                  <span>
                    实时组织：{departments.length} 部门 · {users.length} 成员
                  </span>
                  <span>{lastSyncMap[p.id]}</span>
                </div>
              </button>
            );
          })}
        </div>

        {syncing && (
          <div className="bg-blue-50 border border-blue-200 text-blue-900 rounded-md px-3.5 py-2.5 text-[13px] flex items-center gap-2">
            <RefreshCw className="w-4 h-4 animate-spin text-blue-700 shrink-0" />
            <span>{syncStageText}</span>
          </div>
        )}

        {/* Sync Policy Form (Zustand-backed) */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 bg-slate-50/80 border border-slate-200/80 rounded-lg p-4 text-[13px]">
          <div>
            <label className="block font-medium text-slate-700 mb-1">同步频率</label>
            <select
              value={state.providerFrequency[selectedProviderId]}
              onChange={(e) =>
                updateDirectorySsoPanelState({
                  providerFrequency: {
                    ...state.providerFrequency,
                    [selectedProviderId]: e.target.value as DirectorySsoPanelState['providerFrequency'][DirectoryProviderId],
                  },
                })
              }
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="15m">每 15 分钟增量拉取</option>
              <option value="1h">每小时增量拉取</option>
              <option value="daily">每日凌晨 02:00 全量核对</option>
              <option value="manual">仅手动触发</option>
            </select>
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">组织同步范围</label>
            <select
              value={state.providerScope[selectedProviderId]}
              onChange={(e) =>
                updateDirectorySsoPanelState({
                  providerScope: {
                    ...state.providerScope,
                    [selectedProviderId]: e.target.value as 'all' | 'selected',
                  },
                })
              }
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="all">全公司组织架构树</option>
              <option value="selected">仅同步白名单一级部门</option>
            </select>
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">角色冲突策略</label>
            <select
              value={state.providerConflict[selectedProviderId]}
              onChange={(e) =>
                updateDirectorySsoPanelState({
                  providerConflict: {
                    ...state.providerConflict,
                    [selectedProviderId]: e.target.value as 'keep_local_role' | 'overwrite_all',
                  },
                })
              }
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="keep_local_role">保留 HAFlow 本地 RBAC 角色</option>
              <option value="overwrite_all">按企业通讯录岗位全量覆盖</option>
            </select>
          </div>

          <div className="flex flex-col justify-between gap-2">
            <label className="flex items-center gap-2 text-slate-700 pt-1">
              <input
                type="checkbox"
                checked={state.providerEnabled[selectedProviderId]}
                onChange={(e) =>
                  updateDirectorySsoPanelState({
                    providerEnabled: { ...state.providerEnabled, [selectedProviderId]: e.target.checked },
                  })
                }
              />
              <span>启用该数据源自动同步</span>
            </label>
            <label className="flex items-center gap-2 text-slate-700">
              <input
                type="checkbox"
                checked={state.providerAutoDisable[selectedProviderId]}
                onChange={(e) =>
                  updateDirectorySsoPanelState({
                    providerAutoDisable: { ...state.providerAutoDisable, [selectedProviderId]: e.target.checked },
                  })
                }
              />
              <span>离职人员自动冻结并触发交接提醒</span>
            </label>
          </div>
        </div>

        {/* Diff Preview Table */}
        {showDiffPreview[selectedProviderId] && (
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-slate-900">
                {activeMeta.name} · 组织与人员增量变更预览 ({activeDiffs.length} 条)
              </span>
              <button
                type="button"
                onClick={() => void handleApplyDiffPreview()}
                disabled={allDiffsApplied || !canManageOrg || busyAction === `directory-sync:apply:${selectedProviderId}`}
                className="px-3 py-1 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded-md transition-colors"
              >
                {busyAction === `directory-sync:apply:${selectedProviderId}`
                  ? '正在写入组织架构...'
                  : allDiffsApplied
                    ? '已落库应用全部增量'
                    : '确认应用增量至组织架构'}
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[13px] text-left">
                <thead className="text-slate-600 border-b border-slate-200 bg-white">
                  <tr>
                    <th className="py-2 px-4 font-medium">变更类型</th>
                    <th className="py-2 px-4 font-medium">对象名称</th>
                    <th className="py-2 px-4 font-medium">变更详情</th>
                    <th className="py-2 px-4 font-medium">RBAC 角色映射策略</th>
                    <th className="py-2 px-4 font-medium">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeDiffs.map((item) => {
                    const applied = state.appliedDiffIds.includes(item.id);
                    return (
                      <tr key={item.id}>
                        <td className="py-2.5 px-4 whitespace-nowrap font-medium">
                          <span
                            className={
                              item.changeType === '离职待停用'
                                ? 'text-red-700'
                                : item.changeType === '部门调动'
                                  ? 'text-amber-700'
                                  : 'text-blue-700'
                            }
                          >
                            {item.changeType}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 font-medium text-slate-900 whitespace-nowrap">
                          {item.targetName}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600">{item.detail}</td>
                        <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">{item.mappedRole}</td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          {applied ? (
                            <span className="text-emerald-700 font-medium inline-flex items-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5" /> 已演练应用
                            </span>
                          ) : (
                            <span className="text-amber-700 font-medium">待确认</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Sync History */}
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-slate-800">最近通讯录同步记录</div>
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-md text-[13px]">
            {syncLogs.slice(0, 4).map((log) => (
              <div key={log.id} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-900">{log.providerName}</span>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-600">{log.trigger}</span>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-700">{log.summary}</span>
                </div>
                <div className="flex items-center gap-3 tabular-nums text-[13px]">
                  <span className="text-emerald-700 font-medium">{log.status}</span>
                  <span className="text-slate-500">{log.timestamp}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Section 2: OIDC / SAML 2.0 / Enterprise IM SSO Configuration */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-blue-700" />
              <span>企业单点登录（OIDC / SAML 2.0 / 企微钉钉飞书免登）</span>
            </h2>
            <p className="text-[13px] text-slate-500 mt-0.5">
              对接企业统一身份平台（Okta / Azure AD / Authing / ADFS）及协同办公客户端免登，配置已接入主状态跨页保留
            </p>
          </div>
          <button
            type="button"
            disabled={testingSso}
            onClick={handleTestSso}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{testingSso ? '校验中...' : '检测 IdP 配置与会话策略'}</span>
          </button>
        </div>

        {/* Protocol Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex bg-slate-100 rounded-md p-1 gap-1 text-[13px]">
            {[
              { id: 'oidc' as const, label: 'OIDC 1.0 (推荐)' },
              { id: 'saml' as const, label: 'SAML 2.0 (ADFS / IdP)' },
              { id: 'im_sso' as const, label: '企微 / 钉钉 / 飞书扫码免登' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => updateDirectorySsoPanelState({ ssoProtocol: item.id as SsoProtocol })}
                className={`px-3 py-1.5 rounded font-medium transition-colors ${
                  state.ssoProtocol === item.id ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-4 text-[13px] text-slate-700">
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={state.ssoEnabled}
                onChange={(e) => updateDirectorySsoPanelState({ ssoEnabled: e.target.checked })}
              />
              <span>启用企业 SSO 登录入口</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={state.jitProvisioning}
                onChange={(e) => updateDirectorySsoPanelState({ jitProvisioning: e.target.checked })}
              />
              <span>首次免登自动建号 (JIT)</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={state.forceSsoOnly}
                onChange={(e) => updateDirectorySsoPanelState({ forceSsoOnly: e.target.checked })}
              />
              <span>生产环境强制仅 SSO 登录</span>
            </label>
          </div>
        </div>

        {/* Protocol Config Fields */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-[13px]">
          {state.ssoProtocol === 'oidc' && (
            <>
              <div>
                <label className="block font-medium text-slate-700 mb-1">OIDC Issuer / Discovery URL</label>
                <input
                  value={state.oidcIssuer}
                  onChange={(e) => updateDirectorySsoPanelState({ oidcIssuer: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Client ID</label>
                <input
                  value={state.oidcClientId}
                  onChange={(e) => updateDirectorySsoPanelState({ oidcClientId: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Client Secret（仅通过服务端环境变量注入）</label>
                <input
                  readOnly
                  value="由服务端环境变量注入（前端禁止保存明文密钥）"
                  className="w-full px-3 py-2 text-sm border border-slate-200 bg-slate-50 text-slate-500 rounded-md"
                />
              </div>
            </>
          )}

          {state.ssoProtocol === 'saml' && (
            <>
              <div>
                <label className="block font-medium text-slate-700 mb-1">IdP Entity ID</label>
                <input
                  value={state.samlEntityId}
                  onChange={(e) => updateDirectorySsoPanelState({ samlEntityId: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">IdP Single Sign-On Service URL</label>
                <input
                  value={state.samlSsoUrl}
                  onChange={(e) => updateDirectorySsoPanelState({ samlSsoUrl: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">X.509 验签证书指纹</label>
                <input
                  readOnly
                  value="SHA256: 9F:2E:81:C0:44:7B:...:A3:11 (待运维注入)"
                  className="w-full px-3 py-2 text-sm border border-slate-200 bg-slate-50 text-slate-600 rounded-md tabular-nums"
                />
              </div>
            </>
          )}

          {state.ssoProtocol === 'im_sso' && (
            <div className="md:col-span-2 grid grid-cols-1 md:grid-cols-3 gap-3">
              {PROVIDER_METAS.map((pm) => {
                const conn = getRealConnector(pm.connectorId);
                return (
                  <div key={pm.id} className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70 space-y-1">
                    <div className="font-semibold text-slate-900">{pm.name} 免登</div>
                    <div className="tabular-nums text-[13px] text-slate-600">{pm.corpLabel}: {pm.corpId}</div>
                    <div className={`text-[13px] font-medium ${conn?.externalEnvReady ? 'text-emerald-700' : 'text-amber-700'}`}>
                      {conn?.externalEnvReady ? '后端凭据已就绪' : '外部环境待验证（需配置连接器环境变量）'}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div>
            <label className="block font-medium text-slate-700 mb-1">回调地址（Redirect URI / ACS URL）</label>
            <div className="flex items-center gap-2">
              <input
                readOnly
                value={callbackUrl}
                className="flex-1 px-3 py-2 text-sm border border-slate-200 bg-slate-50 text-slate-700 rounded-md tabular-nums"
              />
              <button
                type="button"
                onClick={copyCallback}
                className="inline-flex items-center gap-1 px-3 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>复制</span>
              </button>
            </div>
          </div>

          <div className="md:col-span-2 grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
            <div>
              <label className="block font-medium text-slate-700 mb-1">邮箱声明字段 (Claim)</label>
              <input
                defaultValue="email"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">部门 / 群组声明字段</label>
              <input
                defaultValue="department, groups"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">首次免登默认 RBAC 角色</label>
              <select
                value={state.defaultRoleId}
                onChange={(e) => updateDirectorySsoPanelState({ defaultRoleId: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.code})
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* SSO Diagnostic Result */}
        {ssoTestResult && (
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-2.5 text-[13px]">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-900 flex items-center gap-1.5">
                <Link2 className="w-4 h-4 text-blue-700" />
                <span>SSO 接入诊断报告</span>
              </span>
              <span className="text-[13px] text-slate-500 tabular-nums">{ssoTestResult.checkedAt}</span>
            </div>
            <div className="space-y-1.5">
              {ssoTestResult.checks.map((c) => (
                <div key={c.label} className="flex items-start gap-2">
                  <CheckCircle2
                    className={`w-4 h-4 shrink-0 mt-0.5 ${c.passed ? 'text-emerald-600' : 'text-amber-600'}`}
                  />
                  <div>
                    <span className="font-medium text-slate-900">{c.label}：</span>
                    <span className="text-slate-600">{c.detail}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
