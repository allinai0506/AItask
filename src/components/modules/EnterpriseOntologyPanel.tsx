import { GitBranch, Link2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import type {
  ConfidentialityLevel,
  OntologyAttributeDataType,
  OntologyCardinality,
  OntologyFederatedValidationResult,
  OntologyGraphSnapshot,
  OntologyObjectType,
  OntologySourceProbeItem,
  OntologyTraversalResult,
  OntologyValidationStatus,
} from '../../types/domain';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, KpiStrip } from '../shared/ui';

const CONF_LABELS: Record<ConfidentialityLevel, string> = {
  public: '公开',
  confidential: '机密',
  top_secret: '绝密',
};

const DATA_TYPE_LABELS: Record<OntologyAttributeDataType, string> = {
  string: '文本',
  number: '数值',
  currency: '金额',
  date: '日期',
  boolean: '布尔',
  enum: '枚举',
};

const VERDICT_LABELS: Record<OntologyValidationStatus, string> = {
  verified: '已校验通过',
  warning: '存在待补证警告',
  violation: '检出业务规则冲突',
  external_env_required: '外部环境待验证',
  unverified: '尚无足够数据',
};

const VERDICT_COLORS: Record<OntologyValidationStatus, string> = {
  verified: 'text-[#065F46]',
  warning: 'text-[#B45309]',
  violation: 'text-[#B91C1C]',
  external_env_required: 'text-[#B45309]',
  unverified: 'text-[#465B78]',
};

const PROBE_STATUS_LABELS: Record<OntologySourceProbeItem['status'], string> = {
  verified: '已实证',
  external_env_required: '外部环境待验证',
  skipped_external: '未启用外探',
  unverified: '未校验',
  blocked: '安全拦截',
  error: '探测异常',
};

export function EnterpriseOntologyPanel({
  canManage,
  onSuccess,
  onError,
}: {
  canManage: boolean;
  onSuccess: (text: string) => void;
  onError: (err: unknown) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [graph, setGraph] = useState<OntologyGraphSnapshot | null>(null);
  const [selectedKey, setSelectedKey] = useState<string>('contract');
  const [traversal, setTraversal] = useState<OntologyTraversalResult | null>(null);
  const [validation, setValidation] = useState<OntologyFederatedValidationResult | null>(null);
  const [invokeExternal, setInvokeExternal] = useState<boolean>(false);
  const [traverseDepth, setTraverseDepth] = useState<number>(2);
  const [traverseEntityId, setTraverseEntityId] = useState<string>('');
  const [showObjForm, setShowObjForm] = useState(false);
  const [showRelForm, setShowRelForm] = useState(false);
  const [showLinkForm, setShowLinkForm] = useState(false);

  const [objForm, setObjForm] = useState({
    objectKey: '',
    displayName: '',
    category: '业务对象',
    description: '',
    primaryKeyField: 'id',
    confidentialityLevel: 'public' as ConfidentialityLevel,
    lifecycleStates: '草稿,审批中,生效,已关闭',
    attrKey: 'code',
    attrLabel: '单据编号',
    attrType: 'string' as OntologyAttributeDataType,
  });

  const [relForm, setRelForm] = useState({
    relationKey: '',
    displayName: '',
    fromObjectKey: 'contract',
    toObjectKey: 'invoice',
    cardinality: '1:N' as OntologyCardinality,
    joinHint: '',
    description: '',
  });

  const [linkForm, setLinkForm] = useState({
    relationKey: '',
    fromObjectKey: 'contract',
    fromEntityId: '',
    toObjectKey: 'invoice',
    toEntityId: '',
    sourceSystem: 'weaver_e9',
  });

  const loadGraph = useCallback(async () => {
    setLoading(true);
    try {
      const snap = await apiRequest<OntologyGraphSnapshot>('/ai-base/m2/ontology/graph');
      setGraph(snap);
      if (snap.objects.length > 0 && !snap.objects.some((o) => o.objectKey === selectedKey)) {
        setSelectedKey(snap.objects[0].objectKey);
      }
      if (snap.relations.length > 0 && !linkForm.relationKey) {
        const first = snap.relations[0];
        setLinkForm((p) => ({
          ...p,
          relationKey: first.relationKey,
          fromObjectKey: first.fromObjectKey,
          toObjectKey: first.toObjectKey,
        }));
      }
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [linkForm.relationKey, onError, selectedKey]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  const runTraversal = useCallback(
    async (rootKey: string, depth: number, entityId?: string) => {
      setBusy('traverse');
      try {
        const res = await apiRequest<OntologyTraversalResult>('/ai-base/m2/ontology/traverse', {
          method: 'POST',
          body: JSON.stringify({
            objectKey: rootKey,
            maxDepth: depth,
            entityId: entityId?.trim() || undefined,
          }),
        });
        setTraversal(res);
      } catch (err) {
        onError(err);
      } finally {
        setBusy(null);
      }
    },
    [onError]
  );

  const selectedObj: OntologyObjectType | undefined = graph?.objects.find((o) => o.objectKey === selectedKey);

  const handleSaveObject = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('save_obj');
    try {
      const attributes = objForm.attrKey.trim()
        ? [
            {
              key: objForm.attrKey.trim(),
              label: objForm.attrLabel.trim() || objForm.attrKey.trim(),
              dataType: objForm.attrType,
              required: true,
            },
          ]
        : [];
      await apiRequest('/ai-base/m2/ontology/objects', {
        method: 'POST',
        body: JSON.stringify({
          objectKey: objForm.objectKey.trim(),
          displayName: objForm.displayName.trim(),
          category: objForm.category.trim() || '业务对象',
          description: objForm.description.trim(),
          primaryKeyField: objForm.primaryKeyField.trim() || 'id',
          confidentialityLevel: objForm.confidentialityLevel,
          lifecycleStates: objForm.lifecycleStates
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean),
          attributes,
        }),
      });
      onSuccess(`已保存企业本体对象「${objForm.displayName.trim()}」`);
      setSelectedKey(objForm.objectKey.trim());
      setShowObjForm(false);
      setObjForm((p) => ({ ...p, objectKey: '', displayName: '', description: '' }));
      await loadGraph();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteObject = async (objectKey: string) => {
    setBusy(`del_${objectKey}`);
    try {
      await apiRequest(`/ai-base/m2/ontology/objects/${encodeURIComponent(objectKey)}`, { method: 'DELETE' });
      onSuccess(`已删除自定义对象 ${objectKey}`);
      await loadGraph();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleSaveRelation = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('save_rel');
    try {
      await apiRequest('/ai-base/m2/ontology/relations', {
        method: 'POST',
        body: JSON.stringify({
          relationKey: relForm.relationKey.trim(),
          displayName: relForm.displayName.trim(),
          fromObjectKey: relForm.fromObjectKey,
          toObjectKey: relForm.toObjectKey,
          cardinality: relForm.cardinality,
          joinHint: relForm.joinHint.trim(),
          description: relForm.description.trim(),
        }),
      });
      onSuccess(`已保存关系「${relForm.displayName.trim()}」`);
      setShowRelForm(false);
      setRelForm((p) => ({ ...p, relationKey: '', displayName: '', joinHint: '', description: '' }));
      await loadGraph();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteRelation = async (relationKey: string) => {
    setBusy(`del_rel_${relationKey}`);
    try {
      await apiRequest(`/ai-base/m2/ontology/relations/${encodeURIComponent(relationKey)}`, { method: 'DELETE' });
      onSuccess(`已删除自定义关系 ${relationKey}`);
      await loadGraph();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleSaveLink = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('save_link');
    try {
      await apiRequest('/ai-base/m2/ontology/links', {
        method: 'POST',
        body: JSON.stringify(linkForm),
      });
      onSuccess(`已关联实例 ${linkForm.fromEntityId} → ${linkForm.toEntityId}`);
      setShowLinkForm(false);
      setLinkForm((p) => ({ ...p, fromEntityId: '', toEntityId: '' }));
      await loadGraph();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-semibold text-[#0D306F]">轻量企业业务对象与关系目录</h3>
          <p className="text-xs text-[#697D9B] mt-0.5">
            统一建模业务对象、关系与数据源映射，支持多跳实例图 BFS、可执行联邦校验（基数/发票防重/金额勾稽/只读数据源探测），并自动注入自定义技能、MCP（<code className="font-mono text-[11px]">haflow.ontology.inspect</code>）与 Goal Agent（非重型 OWL 推理机）
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void loadGraph()} className={`${btnSecondary} whitespace-nowrap shrink-0`}>
            <RefreshCw className="w-3.5 h-3.5" />
            刷新
          </button>
          <button type="button" onClick={() => setShowLinkForm((v) => !v)} className={`${btnSecondary} whitespace-nowrap shrink-0`}>
            <Link2 className="w-3.5 h-3.5" />
            绑定实例关联
          </button>
          {canManage && (
            <>
              <button type="button" onClick={() => setShowRelForm((v) => !v)} className={`${btnSecondary} whitespace-nowrap shrink-0`}>
                <GitBranch className="w-3.5 h-3.5" />
                新增关系
              </button>
              <button type="button" onClick={() => setShowObjForm((v) => !v)} className={`${btnPrimary} whitespace-nowrap shrink-0`}>
                <Plus className="w-3.5 h-3.5" />
                新增业务对象
              </button>
            </>
          )}
        </div>
      </div>

      {graph && (
        <KpiStrip
          items={[
            { label: '业务对象总数', value: graph.stats.objectCount, sub: `内置 ${graph.stats.builtinObjectCount} · 自定义 ${graph.stats.customObjectCount}` },
            { label: '有向关系数', value: graph.stats.relationCount },
            { label: '实例关联数', value: graph.stats.instanceLinkCount },
          ]}
        />
      )}

      {showObjForm && canManage && (
        <Card className="p-4 space-y-3 text-[13px]">
          <div className="font-semibold text-[#0D306F]">新增 / 更新自定义业务对象</div>
          <form onSubmit={(e) => void handleSaveObject(e)} className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">对象键（小写英文）*</span>
              <input
                required
                value={objForm.objectKey}
                onChange={(e) => setObjForm((p) => ({ ...p, objectKey: e.target.value }))}
                placeholder="warranty_claim"
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] font-mono text-xs"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">中文显示名 *</span>
              <input
                required
                value={objForm.displayName}
                onChange={(e) => setObjForm((p) => ({ ...p, displayName: e.target.value }))}
                placeholder="质保索赔单"
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] text-xs"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">密级上限</span>
              <select
                value={objForm.confidentialityLevel}
                onChange={(e) => setObjForm((p) => ({ ...p, confidentialityLevel: e.target.value as ConfidentialityLevel }))}
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] text-xs bg-white"
              >
                {(Object.keys(CONF_LABELS) as ConfidentialityLevel[]).map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {CONF_LABELS[lvl]} ({lvl})
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 md:col-span-2">
              <span className="text-xs text-[#465B78]">业务说明</span>
              <input
                value={objForm.description}
                onChange={(e) => setObjForm((p) => ({ ...p, description: e.target.value }))}
                placeholder="描述该对象的业务含义与与泛微 E9/ERP 的对应关系"
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] text-xs"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">生命周期状态（逗号分隔）</span>
              <input
                value={objForm.lifecycleStates}
                onChange={(e) => setObjForm((p) => ({ ...p, lifecycleStates: e.target.value }))}
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] text-xs"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">首个属性键</span>
              <input
                value={objForm.attrKey}
                onChange={(e) => setObjForm((p) => ({ ...p, attrKey: e.target.value }))}
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] font-mono text-xs"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">首个属性名</span>
              <input
                value={objForm.attrLabel}
                onChange={(e) => setObjForm((p) => ({ ...p, attrLabel: e.target.value }))}
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] text-xs"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">属性类型</span>
              <select
                value={objForm.attrType}
                onChange={(e) => setObjForm((p) => ({ ...p, attrType: e.target.value as OntologyAttributeDataType }))}
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] text-xs bg-white"
              >
                {(Object.keys(DATA_TYPE_LABELS) as OntologyAttributeDataType[]).map((t) => (
                  <option key={t} value={t}>
                    {DATA_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </label>
            <div className="md:col-span-3 flex justify-end gap-2 pt-2 border-t border-[#E6EDF6]">
              <button type="button" onClick={() => setShowObjForm(false)} className={btnSecondary}>取消</button>
              <button type="submit" disabled={busy === 'save_obj'} className={btnPrimary}>保存对象</button>
            </div>
          </form>
        </Card>
      )}

      {showRelForm && canManage && graph && (
        <Card className="p-4 space-y-3 text-[13px]">
          <div className="font-semibold text-[#0D306F]">新增有向业务关系</div>
          <form onSubmit={(e) => void handleSaveRelation(e)} className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">关系键 *</span>
              <input
                required
                value={relForm.relationKey}
                onChange={(e) => setRelForm((p) => ({ ...p, relationKey: e.target.value }))}
                placeholder="contract_has_warranty"
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] font-mono text-xs"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">中文名称 *</span>
              <input
                required
                value={relForm.displayName}
                onChange={(e) => setRelForm((p) => ({ ...p, displayName: e.target.value }))}
                placeholder="关联质保索赔"
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] text-xs"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">基数</span>
              <select
                value={relForm.cardinality}
                onChange={(e) => setRelForm((p) => ({ ...p, cardinality: e.target.value as OntologyCardinality }))}
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] text-xs bg-white"
              >
                {(['1:1', '1:N', 'N:1', 'N:M'] as OntologyCardinality[]).map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">起点对象</span>
              <select
                value={relForm.fromObjectKey}
                onChange={(e) => setRelForm((p) => ({ ...p, fromObjectKey: e.target.value }))}
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] text-xs bg-white"
              >
                {graph.objects.map((o) => (
                  <option key={o.objectKey} value={o.objectKey}>{o.displayName} ({o.objectKey})</option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">终点对象</span>
              <select
                value={relForm.toObjectKey}
                onChange={(e) => setRelForm((p) => ({ ...p, toObjectKey: e.target.value }))}
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] text-xs bg-white"
              >
                {graph.objects.map((o) => (
                  <option key={o.objectKey} value={o.objectKey}>{o.displayName} ({o.objectKey})</option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">关联字段提示</span>
              <input
                value={relForm.joinHint}
                onChange={(e) => setRelForm((p) => ({ ...p, joinHint: e.target.value }))}
                placeholder="contract.id = warranty.contract_id"
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] font-mono text-xs"
              />
            </label>
            <div className="md:col-span-3 flex justify-end gap-2 pt-2 border-t border-[#E6EDF6]">
              <button type="button" onClick={() => setShowRelForm(false)} className={btnSecondary}>取消</button>
              <button type="submit" disabled={busy === 'save_rel'} className={btnPrimary}>保存关系</button>
            </div>
          </form>
        </Card>
      )}

      {showLinkForm && graph && (
        <Card className="p-4 space-y-3 text-[13px]">
          <div className="font-semibold text-[#0D306F]">绑定具体业务实例关联</div>
          <form onSubmit={(e) => void handleSaveLink(e)} className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">关系类型</span>
              <select
                value={linkForm.relationKey}
                onChange={(e) => {
                  const found = graph.relations.find((r) => r.relationKey === e.target.value);
                  setLinkForm((p) => ({
                    ...p,
                    relationKey: e.target.value,
                    fromObjectKey: found?.fromObjectKey || p.fromObjectKey,
                    toObjectKey: found?.toObjectKey || p.toObjectKey,
                  }));
                }}
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] text-xs bg-white"
              >
                {graph.relations.map((r) => (
                  <option key={r.relationKey} value={r.relationKey}>
                    {r.displayName} ({r.fromObjectKey} → {r.toObjectKey})
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">起点实例 ID ({linkForm.fromObjectKey}) *</span>
              <input
                required
                value={linkForm.fromEntityId}
                onChange={(e) => setLinkForm((p) => ({ ...p, fromEntityId: e.target.value }))}
                placeholder="HT-2026-001"
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] font-mono text-xs"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-[#465B78]">终点实例 ID ({linkForm.toObjectKey}) *</span>
              <input
                required
                value={linkForm.toEntityId}
                onChange={(e) => setLinkForm((p) => ({ ...p, toEntityId: e.target.value }))}
                placeholder="FP-2026-009"
                className="w-full px-3 py-1.5 rounded-lg border border-[#CBD8EA] font-mono text-xs"
              />
            </label>
            <div className="md:col-span-3 flex justify-end gap-2 pt-2 border-t border-[#E6EDF6]">
              <button type="button" onClick={() => setShowLinkForm(false)} className={btnSecondary}>取消</button>
              <button type="submit" disabled={busy === 'save_link'} className={btnPrimary}>保存实例关联</button>
            </div>
          </form>
        </Card>
      )}

      {loading || !graph ? (
        <Card className="p-8 text-center text-sm text-[#697D9B]">正在加载企业本体图谱...</Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <Card className="lg:col-span-4 divide-y divide-[#EEF3F9]">
            <div className="px-4 py-3 bg-[#F4F7FB] text-xs font-semibold text-[#465B78]">
              业务对象模型 ({graph.objects.length})
            </div>
            {graph.objects.map((obj) => (
              <button
                key={obj.objectKey}
                type="button"
                onClick={() => setSelectedKey(obj.objectKey)}
                className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                  selectedKey === obj.objectKey ? 'bg-[#EEF4FB]' : 'hover:bg-[#F8FBFF]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-[#0F2544]">{obj.displayName}</span>
                  <span className="text-[11px] text-[#697D9B]">
                    {obj.isBuiltin ? '核心' : '自定义'} · {CONF_LABELS[obj.confidentialityLevel]}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-[#697D9B] mt-0.5">
                  {obj.objectKey} · {obj.attributes.length} 字段
                </div>
              </button>
            ))}
          </Card>

          <div className="lg:col-span-8 space-y-4">
            {selectedObj ? (
              <Card className="p-4 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#E6EDF6] pb-3">
                  <div>
                    <div className="text-[15px] font-semibold text-[#0D306F]">
                      {selectedObj.displayName}
                      <span className="ml-2 font-mono text-xs font-normal text-[#697D9B]">{selectedObj.objectKey}</span>
                    </div>
                    <p className="text-xs text-[#465B78] mt-1">{selectedObj.description || '暂无描述'}</p>
                    <div className="text-xs text-[#697D9B] mt-1">
                      主键: <code className="font-mono">{selectedObj.primaryKeyField}</code> · 密级: {CONF_LABELS[selectedObj.confidentialityLevel]} · 版本: {selectedObj.version}
                    </div>
                  </div>
                  {canManage && !selectedObj.isBuiltin && (
                    <button
                      type="button"
                      disabled={busy === `del_${selectedObj.objectKey}`}
                      onClick={() => void handleDeleteObject(selectedObj.objectKey)}
                      className={btnDanger}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      删除对象
                    </button>
                  )}
                </div>

                <div>
                  <div className="text-xs font-semibold text-[#465B78] mb-2">生命周期状态</div>
                  <div className="text-xs text-[#0F2544]">
                    {selectedObj.lifecycleStates.length > 0 ? selectedObj.lifecycleStates.join(' → ') : '未定义'}
                  </div>
                </div>

                <div>
                  <div className="text-xs font-semibold text-[#465B78] mb-2">属性定义 ({selectedObj.attributes.length})</div>
                  {selectedObj.attributes.length === 0 ? (
                    <div className="text-xs text-[#697D9B]">暂无字段定义</div>
                  ) : (
                    <div className="overflow-x-auto border border-[#E6EDF6] rounded-lg">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr className="bg-[#F4F7FB] border-b border-[#E6EDF6] text-[#465B78]">
                            <th className="py-2 px-3 font-semibold">字段键</th>
                            <th className="py-2 px-3 font-semibold">字段名</th>
                            <th className="py-2 px-3 font-semibold">类型</th>
                            <th className="py-2 px-3 font-semibold">约束</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#EEF3F9]">
                          {selectedObj.attributes.map((a) => (
                            <tr key={a.key}>
                              <td className="py-2 px-3 font-mono text-[#0F2544]">{a.key}</td>
                              <td className="py-2 px-3 text-[#0F2544]">{a.label}</td>
                              <td className="py-2 px-3 text-[#465B78]">{DATA_TYPE_LABELS[a.dataType] || a.dataType}{a.unit ? ` (${a.unit})` : ''}</td>
                              <td className="py-2 px-3 text-[#697D9B]">
                                {a.required ? '必填' : '可选'}
                                {a.piiMasked ? ' · 脱敏' : ''}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-[#E6EDF6] space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-[#465B78]">多跳实例图 BFS 与可执行联邦校验</div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        value={traverseEntityId}
                        onChange={(e) => setTraverseEntityId(e.target.value)}
                        placeholder="可选：实例 ID"
                        className="px-2.5 py-1 text-xs rounded border border-[#CBD8EA] font-mono w-32"
                      />
                      <select
                        value={traverseDepth}
                        onChange={(e) => setTraverseDepth(Number(e.target.value))}
                        className="px-2 py-1 text-xs rounded border border-[#CBD8EA] bg-white"
                      >
                        <option value={1}>1 跳</option>
                        <option value={2}>2 跳</option>
                        <option value={3}>3 跳</option>
                      </select>
                      <label className="inline-flex items-center gap-1 text-[11px] text-[#465B78] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={invokeExternal}
                          onChange={(e) => setInvokeExternal(e.target.checked)}
                        />
                        探测外部只读连接器
                      </label>
                      <button
                        type="button"
                        disabled={busy === 'traverse'}
                        onClick={() => void runTraversal(selectedObj.objectKey, traverseDepth, traverseEntityId)}
                        className={btnSecondary}
                      >
                        多跳遍历
                      </button>
                      <button
                        type="button"
                        disabled={busy === 'validate'}
                        onClick={() => {
                          setBusy('validate');
                          void apiRequest<OntologyFederatedValidationResult>('/ai-base/m2/ontology/validate', {
                            method: 'POST',
                            body: JSON.stringify({
                              objectKey: selectedObj.objectKey,
                              entityId: traverseEntityId.trim() || undefined,
                              maxDepth: traverseDepth,
                              invokeExternalBindings: invokeExternal,
                            }),
                          })
                            .then((res) => {
                              setValidation(res);
                              setTraversal(res.traversal);
                              onSuccess(res.summary);
                            })
                            .catch((err) => onError(err))
                            .finally(() => setBusy(null));
                        }}
                        className={btnPrimary}
                      >
                        {busy === 'validate' ? '校验中...' : '执行联邦校验'}
                      </button>
                    </div>
                  </div>
                  {traversal && traversal.rootObjectKey === selectedObj.objectKey && (
                    <div className="p-3 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] space-y-2 text-xs">
                      <div className="text-[#0D306F] font-medium">
                        Schema 可达对象 ({traversal.reachableObjects.length})：
                        <span className="font-normal text-[#465B78] ml-1">
                          {traversal.reachableObjects.map((o) => `${o.displayName}(${o.objectKey})`).join(' · ')}
                        </span>
                      </div>
                      <div className="space-y-1 text-[#465B78] font-mono text-[11px]">
                        {traversal.paths.map((p, idx) => (
                          <div key={`${p.relationKey}-${idx}`}>
                            [Schema 跳{p.depth}] {p.fromObjectKey} {p.direction === 'outbound' ? '→' : '←'} ({p.relationLabel}, {p.cardinality}) {p.toObjectKey}
                          </div>
                        ))}
                      </div>
                      <div className="pt-2 border-t border-[#DCE5F2] space-y-1">
                        <div className="text-[#0F2544] font-medium tabular-nums">
                          多跳实例图：{traversal.instanceNodes?.length ?? 0} 个节点 · {traversal.instanceLinks.length} 条关联边
                          {traversal.traversalTruncated ? '（已达安全上限截断）' : ''}
                        </div>
                        {(traversal.instanceNodes?.length ?? 0) > 0 && (
                          <div className="text-[#465B78] font-mono text-[11px]">
                            节点：{traversal.instanceNodes!.map((n) => `[跳${n.depth}] ${n.objectKey}:${n.entityId}`).join(' · ')}
                          </div>
                        )}
                        {(traversal.instancePaths?.length ?? 0) > 0 && (
                          <div className="space-y-0.5 text-[#0F2544] font-mono text-[11px]">
                            {traversal.instancePaths!.map((ip) => (
                              <div key={`${ip.linkId}-${ip.depth}`}>
                                [实例跳{ip.depth}] {ip.fromObjectKey}:{ip.fromEntityId} → ({ip.relationLabel} · {ip.sourceSystem}) → {ip.toObjectKey}:{ip.toEntityId}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  {validation && validation.rootObjectKey === selectedObj.objectKey && (
                    <div className="p-3 rounded-lg bg-white border border-[#C6D8EE] space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-semibold text-[#0F2544]">
                          联邦校验结论：
                          <span className={`ml-1 ${VERDICT_COLORS[validation.verdict]}`}>
                            {VERDICT_LABELS[validation.verdict]}
                          </span>
                        </div>
                        <span className="text-[#697D9B] tabular-nums">
                          通过 {validation.counts.passedChecks} · 警告 {validation.counts.warningChecks} · 违规 {validation.counts.violationChecks} · 未校验 {validation.counts.unverifiedChecks}
                        </span>
                      </div>
                      <div className="divide-y divide-[#EEF3F9]">
                        {validation.checks.map((chk) => (
                          <div key={chk.code} className="py-1.5 flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <span className="font-medium text-[#0F2544]">{chk.title}</span>
                              <div className="text-[#465B78] mt-0.5">{chk.detail}</div>
                            </div>
                            <span
                              className={`font-semibold whitespace-nowrap ${
                                chk.status === 'passed'
                                  ? 'text-[#065F46]'
                                  : chk.status === 'violation'
                                    ? 'text-[#B91C1C]'
                                    : chk.status === 'warning'
                                      ? 'text-[#B45309]'
                                      : 'text-[#697D9B]'
                              }`}
                            >
                              {chk.status === 'passed'
                                ? '通过'
                                : chk.status === 'violation'
                                  ? '冲突违规'
                                  : chk.status === 'warning'
                                    ? '待补证'
                                    : '未校验'}
                            </span>
                          </div>
                        ))}
                      </div>
                      {validation.sourceProbes.length > 0 && (
                        <div className="pt-2 border-t border-[#E6EDF6] space-y-1">
                          <div className="font-medium text-[#0D306F]">数据源绑定探测 ({validation.sourceProbes.length})</div>
                          {validation.sourceProbes.map((sp, i) => (
                            <div key={`${sp.objectKey}-${sp.refKey}-${i}`} className="flex flex-wrap items-start justify-between gap-2 text-[11px] text-[#465B78]">
                              <div className="min-w-0 flex-1">
                                <span className="font-mono text-[#0F2544]">{sp.objectKey} → {sp.systemKey}:{sp.refKey}</span>
                                <span className="ml-1.5">{sp.message}</span>
                              </div>
                              <span className={`font-semibold whitespace-nowrap ${sp.status === 'verified' ? 'text-[#065F46]' : sp.status === 'external_env_required' ? 'text-[#B45309]' : sp.status === 'blocked' || sp.status === 'error' ? 'text-[#B91C1C]' : 'text-[#697D9B]'}`}>
                                {PROBE_STATUS_LABELS[sp.status]}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </Card>
            ) : (
              <EmptyBox title="未选择业务对象" desc="请从左侧列表选择需要查看或遍历的企业本体对象。" />
            )}

            <Card className="overflow-x-auto">
              <div className="px-4 py-3 bg-[#F4F7FB] border-b border-[#DCE5F2] text-xs font-semibold text-[#465B78]">
                全部有向关系 ({graph.relations.length})
              </div>
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#EEF3F9] text-[#697D9B]">
                    <th className="py-2 px-4 font-medium">关系名 / 键</th>
                    <th className="py-2 px-4 font-medium">方向与基数</th>
                    <th className="py-2 px-4 font-medium">来源</th>
                    <th className="py-2 px-4 font-medium text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF3F9]">
                  {graph.relations.map((r) => (
                    <tr key={r.relationKey}>
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-[#0F2544]">{r.displayName}</div>
                        <div className="font-mono text-[11px] text-[#697D9B]">{r.relationKey}</div>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-[#465B78]">
                        {r.fromObjectKey} → {r.toObjectKey} ({r.cardinality})
                      </td>
                      <td className="py-2.5 px-4 text-[#697D9B]">{r.isBuiltin ? '核心内置' : '自定义'}</td>
                      <td className="py-2.5 px-4 text-right">
                        {canManage && !r.isBuiltin ? (
                          <button
                            type="button"
                            disabled={busy === `del_rel_${r.relationKey}`}
                            onClick={() => void handleDeleteRelation(r.relationKey)}
                            className="text-xs text-[#B91C1C] hover:underline cursor-pointer"
                          >
                            删除
                          </button>
                        ) : (
                          <span className="text-[#94A3B8]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
