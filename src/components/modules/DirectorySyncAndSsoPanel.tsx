import {
  CheckCircle2,
  Copy,
  KeyRound,
  Link2,
  RefreshCw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';

type DirectoryProviderId = 'wecom' | 'dingtalk' | 'feishu';
type SsoProtocol = 'oidc' | 'saml' | 'im_sso';

interface DirectoryProviderConfig {
  id: DirectoryProviderId;
  name: string;
  corpLabel: string;
  corpId: string;
  enabled: boolean;
  frequency: '15m' | '1h' | 'daily' | 'manual';
  scope: 'all' | 'selected';
  conflictStrategy: 'keep_local_role' | 'overwrite_all';
  autoDisableDeparted: boolean;
  lastSyncAt: string;
  syncedDepts: number;
  syncedUsers: number;
}

interface SyncDiffItem {
  id: string;
  changeType: '新增成员' | '部门调动' | '新增部门' | '离职待停用';
  targetName: string;
  detail: string;
  mappedRole: string;
  applied: boolean;
}

interface SyncLogItem {
  id: string;
  providerName: string;
  timestamp: string;
  trigger: string;
  summary: string;
  status: '预览完成' | '已同步（原型）';
}

const INITIAL_PROVIDERS: DirectoryProviderConfig[] = [
  {
    id: 'wecom',
    name: '企业微信通讯录',
    corpLabel: 'CorpID',
    corpId: 'ww8a92c4e1f0******',
    enabled: true,
    frequency: '15m',
    scope: 'all',
    conflictStrategy: 'keep_local_role',
    autoDisableDeparted: true,
    lastSyncAt: '2026-11-28 06:00:12',
    syncedDepts: 6,
    syncedUsers: 12,
  },
  {
    id: 'dingtalk',
    name: '钉钉企业通讯录',
    corpLabel: 'CorpId / AppKey',
    corpId: 'ding9f30a82e******',
    enabled: false,
    frequency: '1h',
    scope: 'all',
    conflictStrategy: 'keep_local_role',
    autoDisableDeparted: true,
    lastSyncAt: '尚未首次同步',
    syncedDepts: 0,
    syncedUsers: 0,
  },
  {
    id: 'feishu',
    name: '飞书组织架构',
    corpLabel: 'Tenant Key / App ID',
    corpId: 'cli_a62f19d0******',
    enabled: false,
    frequency: 'daily',
    scope: 'selected',
    conflictStrategy: 'keep_local_role',
    autoDisableDeparted: false,
    lastSyncAt: '尚未首次同步',
    syncedDepts: 0,
    syncedUsers: 0,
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
      applied: false,
    },
    {
      id: 'diff-2',
      changeType: '新增成员',
      targetName: '陆嘉禾 · 高级交付架构师',
      detail: 'lu.jh@xinghai.cn · 归属：华南交付与实施部',
      mappedRole: '默认映射：项目执行成员',
      applied: false,
    },
    {
      id: 'diff-3',
      changeType: '部门调动',
      targetName: '宋雪 · 财务高级专员',
      detail: '财务部 → 业财协同专项组（保留既有 RBAC 角色）',
      mappedRole: '保留原角色',
      applied: false,
    },
    {
      id: 'diff-4',
      changeType: '离职待停用',
      targetName: '高启明 · 外包测试工程师',
      detail: '企微通讯录已离职，建议冻结登录并触发名下 1 项任务交接提醒',
      mappedRole: '待管理员确认冻结',
      applied: false,
    },
  ],
  dingtalk: [
    {
      id: 'diff-d1',
      changeType: '新增成员',
      targetName: '陈志豪 · 供应链计划专员',
      detail: 'chen.zh@xinghai.cn · 归属：供应链与交付部',
      mappedRole: '默认映射：项目执行成员',
      applied: false,
    },
    {
      id: 'diff-d2',
      changeType: '新增成员',
      targetName: '许婉清 · ERP 实施顾问',
      detail: 'xu.wq@xinghai.cn · 归属：IT 与数字化部',
      mappedRole: '默认映射：系统集成工程师',
      applied: false,
    },
  ],
  feishu: [
    {
      id: 'diff-f1',
      changeType: '新增部门',
      targetName: 'AI 效能创新实验室 (DEPT-AI)',
      detail: '飞书一级部门 · 同步范围：已勾选',
      mappedRole: '自动建立部门节点',
      applied: false,
    },
    {
      id: 'diff-f2',
      changeType: '新增成员',
      targetName: '沈亦安 · 流程自动化工程师',
      detail: 'shen.ya@xinghai.cn · 归属：AI 效能创新实验室',
      mappedRole: '默认映射：系统集成工程师',
      applied: false,
    },
  ],
};

export function DirectorySyncAndSsoPanel() {
  const { departments, users, roles, showToast } = useAppStore();

  const [providers, setProviders] = useState<DirectoryProviderConfig[]>(() =>
    INITIAL_PROVIDERS.map((p) =>
      p.id === 'wecom' ? { ...p, syncedDepts: departments.length, syncedUsers: users.length } : p
    )
  );
  const [selectedProviderId, setSelectedProviderId] = useState<DirectoryProviderId>('wecom');
  const [syncing, setSyncing] = useState(false);
  const [syncStageText, setSyncStageText] = useState('');
  const [diffMap, setDiffMap] = useState<Record<DirectoryProviderId, SyncDiffItem[]>>(SAMPLE_SYNC_DIFFS);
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
      summary: `部门 ${departments.length} 个无变更，成员 ${users.length} 人校验一致，发现 4 条待确认增量`,
      status: '预览完成',
    },
  ]);

  // SSO Configuration State
  const [ssoProtocol, setSsoProtocol] = useState<SsoProtocol>('oidc');
  const [ssoEnabled, setSsoEnabled] = useState(true);
  const [forceSsoOnly, setForceSsoOnly] = useState(false);
  const [jitProvisioning, setJitProvisioning] = useState(true);
  const [oidcIssuer, setOidcIssuer] = useState('https://sso.xinghai.cn/oidc/v1');
  const [oidcClientId, setOidcClientId] = useState('haflow-enterprise-hub');
  const [oidcClientSecret, setOidcClientSecret] = useState('sk_oidc_************************');
  const [samlEntityId, setSamlEntityId] = useState('urn:xinghai:idp:adfs:prod');
  const [samlSsoUrl, setSamlSsoUrl] = useState('https://adfs.xinghai.cn/adfs/ls/saml2');
  const [defaultRoleId, setDefaultRoleId] = useState(roles[roles.length - 1]?.id || 'role-member');
  const [testingSso, setTestingSso] = useState(false);
  const [ssoTestResult, setSsoTestResult] = useState<{
    ok: boolean;
    checkedAt: string;
    checks: { label: string; detail: string; passed: boolean }[];
  } | null>(null);

  const activeProvider = providers.find((p) => p.id === selectedProviderId) || providers[0];
  const activeDiffs = diffMap[selectedProviderId] || [];
  const callbackUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/auth/sso/${ssoProtocol}/callback`
      : 'https://haflow.corp.internal/api/auth/sso/oidc/callback';

  const updateProvider = (patch: Partial<DirectoryProviderConfig>) => {
    setProviders((prev) => prev.map((p) => (p.id === selectedProviderId ? { ...p, ...patch } : p)));
  };

  const handleRunSyncPreview = () => {
    if (syncing) return;
    setSyncing(true);
    setSyncStageText(`正在连接 ${activeProvider.name} 拉取部门树...`);
    setTimeout(() => {
      setSyncStageText('正在比对成员邮箱、部门归属与离职状态...');
    }, 450);
    setTimeout(() => {
      const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
      setSyncing(false);
      setSyncStageText('');
      setShowDiffPreview((prev) => ({ ...prev, [selectedProviderId]: true }));
      updateProvider({
        enabled: true,
        lastSyncAt: nowStr,
        syncedDepts: departments.length + (selectedProviderId === 'wecom' ? 1 : 0),
        syncedUsers: users.length,
      });
      setSyncLogs((prev) => [
        {
          id: `log-${Date.now()}`,
          providerName: activeProvider.name,
          timestamp: nowStr,
          trigger: '管理员手动触发同步预览',
          summary: `扫描完成，识别 ${activeDiffs.length} 条组织与人员增量变更（待确认应用）`,
          status: '预览完成',
        },
        ...prev,
      ]);
      showToast(`${activeProvider.name} 增量比对完成（原型演示），发现 ${activeDiffs.length} 条变更待确认`);
    }, 950);
  };

  const handleApplyDiffPreview = () => {
    const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
    setDiffMap((prev) => ({
      ...prev,
      [selectedProviderId]: prev[selectedProviderId].map((item) => ({ ...item, applied: true })),
    }));
    setSyncLogs((prev) => [
      {
        id: `log-${Date.now()}`,
        providerName: activeProvider.name,
        timestamp: nowStr,
        trigger: '确认应用通讯录增量',
        summary: `已按原型规则演练应用 ${activeDiffs.length} 条变更（未改动后端持久化库）`,
        status: '已同步（原型）',
      },
      ...prev,
    ]);
    showToast(`已完成 ${activeProvider.name} 变更预览应用（原型模式，生产接入真实企业通讯录 API 后自动落库）`);
  };

  const handleTestSso = () => {
    setTestingSso(true);
    setTimeout(() => {
      setTestingSso(false);
      const validUrl =
        ssoProtocol === 'oidc'
          ? /^https?:\/\/.+/.test(oidcIssuer.trim())
          : ssoProtocol === 'saml'
            ? /^https?:\/\/.+/.test(samlSsoUrl.trim())
            : true;
      setSsoTestResult({
        ok: validUrl,
        checkedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
        checks: [
          {
            label:
              ssoProtocol === 'oidc'
                ? 'OIDC Discovery 文档格式校验'
                : ssoProtocol === 'saml'
                  ? 'SAML 2.0 IdP Metadata 格式校验'
                  : '企业 IM OAuth2 免登回调域校验',
            detail: validUrl
              ? '端点协议与回调 URI 结构合法，支持 state 防 CSRF 与 PKCE 校验'
              : '请填写以 https:// 开头的合法身份提供商地址',
            passed: validUrl,
          },
          {
            label: '属性声明与 RBAC 角色映射校验',
            detail: `email / name / department 映射已配置，JIT 首次登录默认角色已绑定`,
            passed: true,
          },
          {
            label: '外部企业 IdP 连通性状态',
            detail: '原型展示模式：生产部署配置真实 IdP 凭据后即可开启真实 SSO 签发与免登跳转',
            passed: true,
          },
        ],
      });
      showToast('SSO 配置格式与声明映射检测完成（原型预览）');
    }, 550);
  };

  const copyCallback = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(callbackUrl);
      showToast('已复制 SSO 回调地址（Redirect URI）');
    }
  };

  return (
    <div className="space-y-5">
      {/* Section 1: Enterprise Directory Auto-Sync */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-blue-700" />
              <span>企业通讯录自动同步（企微 / 钉钉 / 飞书）</span>
            </h2>
            <p className="text-[13px] text-slate-500 mt-0.5">
              支持自动拉取部门树、员工岗位与离职状态，并与 HAFlow 本地 RBAC 角色安全映射（原型演示界面）
            </p>
          </div>
          <button
            type="button"
            disabled={syncing}
            onClick={handleRunSyncPreview}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 rounded-md transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            <span>{syncing ? '增量同步比对中...' : `立即同步 ${activeProvider.name}`}</span>
          </button>
        </div>

        {/* Provider Selector Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {providers.map((p) => {
            const active = p.id === selectedProviderId;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedProviderId(p.id)}
                className={`text-left rounded-lg border p-4 transition-colors space-y-2 ${
                  active
                    ? 'border-blue-700 bg-blue-50/40'
                    : 'border-slate-200 bg-white hover:bg-slate-50/80'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900">{p.name}</span>
                  <span
                    className={`text-[12px] font-medium px-2 py-0.5 rounded ${
                      p.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {p.enabled ? '已启用定时同步' : '未启用'}
                  </span>
                </div>
                <div className="text-[12px] font-mono text-slate-500">
                  {p.corpLabel}: {p.corpId}
                </div>
                <div className="flex items-center justify-between text-[12px] text-slate-500 pt-1 border-t border-slate-100 tabular-nums">
                  <span>
                    {p.syncedDepts} 部门 · {p.syncedUsers} 成员
                  </span>
                  <span>{p.lastSyncAt}</span>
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

        {/* Sync Policy Form */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 bg-slate-50/80 border border-slate-200/80 rounded-lg p-4 text-[13px]">
          <div>
            <label className="block font-medium text-slate-700 mb-1">同步频率</label>
            <select
              value={activeProvider.frequency}
              onChange={(e) =>
                updateProvider({ frequency: e.target.value as DirectoryProviderConfig['frequency'] })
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
              value={activeProvider.scope}
              onChange={(e) =>
                updateProvider({ scope: e.target.value as DirectoryProviderConfig['scope'] })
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
              value={activeProvider.conflictStrategy}
              onChange={(e) =>
                updateProvider({
                  conflictStrategy: e.target.value as DirectoryProviderConfig['conflictStrategy'],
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
                checked={activeProvider.enabled}
                onChange={(e) => updateProvider({ enabled: e.target.checked })}
              />
              <span>启用该数据源自动同步</span>
            </label>
            <label className="flex items-center gap-2 text-slate-700">
              <input
                type="checkbox"
                checked={activeProvider.autoDisableDeparted}
                onChange={(e) => updateProvider({ autoDisableDeparted: e.target.checked })}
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
                {activeProvider.name} · 组织与人员增量变更预览 ({activeDiffs.length} 条)
              </span>
              <button
                type="button"
                onClick={handleApplyDiffPreview}
                disabled={activeDiffs.every((d) => d.applied)}
                className="px-3 py-1 text-[12px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded-md transition-colors"
              >
                {activeDiffs.every((d) => d.applied) ? '已演练应用全部增量' : '确认应用增量预览'}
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
                  {activeDiffs.map((item) => (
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
                        {item.applied ? (
                          <span className="text-emerald-700 font-medium inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5" /> 已演练应用
                          </span>
                        ) : (
                          <span className="text-amber-700 font-medium">待确认</span>
                        )}
                      </td>
                    </tr>
                  ))}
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
                <div className="flex items-center gap-3 tabular-nums text-[12px]">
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
              对接企业统一身份平台（Okta / Azure AD / Authing / ADFS）及协同办公客户端一键免登，并与登录页入口联动
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={testingSso}
              onClick={handleTestSso}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{testingSso ? '校验中...' : '检测 IdP 配置与声明映射'}</span>
            </button>
          </div>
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
                onClick={() => setSsoProtocol(item.id)}
                className={`px-3 py-1.5 rounded font-medium transition-colors ${
                  ssoProtocol === item.id ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-4 text-[13px] text-slate-700">
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={ssoEnabled} onChange={(e) => setSsoEnabled(e.target.checked)} />
              <span>启用企业 SSO 登录入口</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={jitProvisioning} onChange={(e) => setJitProvisioning(e.target.checked)} />
              <span>首次免登自动建号 (JIT)</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={forceSsoOnly} onChange={(e) => setForceSsoOnly(e.target.checked)} />
              <span>生产环境强制仅 SSO 登录</span>
            </label>
          </div>
        </div>

        {/* Protocol Config Fields */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-[13px]">
          {ssoProtocol === 'oidc' && (
            <>
              <div>
                <label className="block font-medium text-slate-700 mb-1">OIDC Issuer / Discovery URL</label>
                <input
                  value={oidcIssuer}
                  onChange={(e) => setOidcIssuer(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Client ID</label>
                <input
                  value={oidcClientId}
                  onChange={(e) => setOidcClientId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Client Secret（服务端环境变量注入）</label>
                <input
                  value={oidcClientSecret}
                  onChange={(e) => setOidcClientSecret(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                />
              </div>
            </>
          )}

          {ssoProtocol === 'saml' && (
            <>
              <div>
                <label className="block font-medium text-slate-700 mb-1">IdP Entity ID</label>
                <input
                  value={samlEntityId}
                  onChange={(e) => setSamlEntityId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">IdP Single Sign-On Service URL</label>
                <input
                  value={samlSsoUrl}
                  onChange={(e) => setSamlSsoUrl(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">X.509 验签证书指纹</label>
                <input
                  readOnly
                  value="SHA256: 9F:2E:81:C0:44:7B:...:A3:11 (待运维注入)"
                  className="w-full px-3 py-2 text-sm border border-slate-200 bg-slate-50 text-slate-600 rounded-md font-mono"
                />
              </div>
            </>
          )}

          {ssoProtocol === 'im_sso' && (
            <>
              <div className="md:col-span-2 grid grid-cols-1 md:grid-cols-3 gap-3">
                {[
                  { name: '企业微信工作台免登', appId: 'AgentId: 1000042', status: '已绑定通讯录数据源' },
                  { name: '钉钉扫码 / H5 免登', appId: 'AppKey: ding9f30***', status: '待配置回调白名单' },
                  { name: '飞书网页 / 客户端免登', appId: 'AppID: cli_a62f***', status: '待配置回调白名单' },
                ].map((im) => (
                  <div key={im.name} className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70 space-y-1">
                    <div className="font-semibold text-slate-900">{im.name}</div>
                    <div className="font-mono text-[12px] text-slate-600">{im.appId}</div>
                    <div className="text-[12px] text-blue-700 font-medium">{im.status}</div>
                  </div>
                ))}
              </div>
            </>
          )}

          <div>
            <label className="block font-medium text-slate-700 mb-1">回调地址（Redirect URI / ACS URL）</label>
            <div className="flex items-center gap-2">
              <input
                readOnly
                value={callbackUrl}
                className="flex-1 px-3 py-2 text-sm border border-slate-200 bg-slate-50 text-slate-700 rounded-md font-mono"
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
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">部门 / 群组声明字段</label>
              <input
                defaultValue="department, groups"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">首次免登默认 RBAC 角色</label>
              <select
                value={defaultRoleId}
                onChange={(e) => setDefaultRoleId(e.target.value)}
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
              <span className="text-[12px] text-slate-500 tabular-nums">{ssoTestResult.checkedAt}</span>
            </div>
            <div className="space-y-1.5">
              {ssoTestResult.checks.map((c) => (
                <div key={c.label} className="flex items-start gap-2">
                  <CheckCircle2
                    className={`w-4 h-4 shrink-0 mt-0.5 ${c.passed ? 'text-emerald-600' : 'text-red-600'}`}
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
