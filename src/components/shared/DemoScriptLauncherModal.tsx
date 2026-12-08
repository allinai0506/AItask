import { ArrowRight, CheckCircle2, Download, FileText, PackagePlus, Play, RotateCcw, Sparkles, X } from 'lucide-react';
import { useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import type { Signal } from '../../types/domain';
import { downloadTextSampleFile, QUICK_INDUSTRY_TAGS } from '../../utils/demoSampleLibrary';
import type { GeneratedSamplePayload } from './DemoSampleBar';
import { NativeDialog } from './NativeDialog';
import { btnPrimary, btnSecondary, Field, inputCls, TabStrip } from './ui';

interface DemoScriptLauncherModalProps {
  open: boolean;
  onClose: () => void;
}

export function DemoScriptLauncherModal({ open, onClose }: DemoScriptLauncherModalProps) {
  const permissions = useAppStore((s) => s.permissions);
  const llmStatus = useAppStore((s) => s.llmStatus);
  const busyAction = useAppStore((s) => s.busyAction);
  const deployDemoPack = useAppStore((s) => s.deployDemoPack);
  const resetDemoData = useAppStore((s) => s.resetDemoData);
  const refreshBootstrap = useAppStore((s) => s.refreshBootstrap);
  const navigate = useAppStore((s) => s.navigate);
  const showToast = useAppStore((s) => s.showToast);

  const [tab, setTab] = useState<'packs' | 'industry_ai'>('packs');
  const [industry, setIndustry] = useState('');
  const [scenarioHint, setScenarioHint] = useState('');
  const [generatingMode, setGeneratingMode] = useState<'inject' | 'download' | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<{ sample: GeneratedSamplePayload; injectedSignal: Signal | null } | null>(null);

  const canDeployPack = permissions.includes('org:manage');
  const canWriteSignal = permissions.includes('signal:write');

  const handleDeployPlayable = async (packId: 'enterprise_general' | 'solar_pv_ci', goToInbox: boolean) => {
    const res = await deployDemoPack(packId, 'playable');
    if (res) {
      onClose();
      if (goToInbox) {
        navigate('inbox', { signalId: 'SIG-LIVE-01' });
      }
    }
  };

  const handleGenerateIndustryMinutes = async (injectToInbox: boolean) => {
    const clean = industry.trim();
    if (clean.length < 2) {
      setAiError('请先输入目标客户行业名称（至少 2 个字）');
      return;
    }
    setGeneratingMode(injectToInbox ? 'inject' : 'download');
    setAiError(null);
    setAiResult(null);
    try {
      const res = await apiRequest<{ sample: GeneratedSamplePayload; injectedSignal: Signal | null }>('/demo/generate-sample', {
        method: 'POST',
        body: {
          industry: clean,
          sampleType: 'meeting_minutes',
          scenarioHint: scenarioHint.trim() || undefined,
          injectToInbox,
        },
      });
      setAiResult(res);
      if (injectToInbox && res.injectedSignal) {
        await refreshBootstrap();
        showToast(`已生成「${clean}」会议纪要并写入收件箱，可直接演示 AI 拆解`, 'success');
      } else {
        downloadTextSampleFile(res.sample.suggestedFileName, res.sample.content);
        showToast(`已生成并下载「${res.sample.suggestedFileName}」，可现场拖拽上传演示`, 'success');
      }
    } catch (err) {
      setAiError(err instanceof ApiRequestError || err instanceof Error ? err.message : '生成行业演示素材失败');
    } finally {
      setGeneratingMode(null);
    }
  };

  return (
    <NativeDialog open={open} onClose={onClose} ariaLabel="演示剧本与行业素材中心" className="max-w-2xl">
      <div className="bg-white rounded-xl border border-[#DCE5F2] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#DCE5F2] flex items-center justify-between gap-3 bg-[#F8FAFD]">
          <div>
            <h3 className="text-base font-semibold text-[#0D306F] flex items-center gap-2">
              <Play className="w-4 h-4 text-[#21569E]" />
              从零开演 · 演示剧本与行业素材中心
            </h3>
            <p className="text-xs text-[#465B78] mt-0.5">
              解决从零演示无数据痛点：一键装载可操作演示剧本（含待拆解会议纪要），或调用 OpenRouter 按客户行业现场定制
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="p-1.5 text-[#697D9B] hover:text-[#0F2544] rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <TabStrip
            active={tab}
            onChange={setTab}
            tabs={[
              { id: 'packs', label: '一键加载可操作演示剧本' },
              { id: 'industry_ai', label: 'AI 按客户行业现场定制（OpenRouter）' },
            ]}
          />

          {tab === 'packs' ? (
            <div className="space-y-3">
              {!canDeployPack && (
                <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  当前账号缺少「组织管理（org:manage）」权限，暂不可切换全局演示剧本包；你可以切换到「AI 按客户行业现场定制」标签生成单份会议纪要，或使用管理员/高管演示账号登录。
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="border border-[#DCE5F2] rounded-lg p-4 space-y-3 bg-white">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-[#0D306F]">通用企业数字化协同剧本</div>
                      <div className="text-xs text-[#697D9B] mt-0.5">智能制造 · SAP/用友业财 · 企微/腾讯会议</div>
                    </div>
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-[#EAF2FC] text-[#21569E] whitespace-nowrap">
                      含待拆解纪要
                    </span>
                  </div>
                  <ul className="text-xs text-[#465B78] space-y-1">
                    <li>• 3 个跨部门项目 + 5 条已立项任务 + 4 项战略目标</li>
                    <li>• <strong>2 份待操作会议纪要</strong>：1 份完整七要素待 AI 拆解 + 1 份缺项门禁测试</li>
                    <li>• 1 条待验收审批 + 1 条 P0 阻塞风控告警（直接开演全链路）</li>
                  </ul>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      disabled={!canDeployPack || Boolean(busyAction?.startsWith('admin:deploy-demo-pack'))}
                      onClick={() => void handleDeployPlayable('enterprise_general', true)}
                      className={btnPrimary + ' flex-1 justify-center'}
                    >
                      <PackagePlus className="w-3.5 h-3.5" />
                      {busyAction === 'admin:deploy-demo-pack:enterprise_general' ? '正在装载通用企业剧本...' : '一键装载并去拆解纪要'}
                    </button>
                  </div>
                </div>

                <div className="border border-[#DCE5F2] rounded-lg p-4 space-y-3 bg-white">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-[#0D306F]">工商业光伏开发运维剧本</div>
                      <div className="text-xs text-[#697D9B] mt-0.5">宁夏 100MW 并网 · EPC 对账 · 屋顶 PR 运维</div>
                    </div>
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 whitespace-nowrap">
                      纯光伏行业
                    </span>
                  </div>
                  <ul className="text-xs text-[#465B78] space-y-1">
                    <li>• 清空通用种子数据，全站切换为纯新能源光伏经营口径</li>
                    <li>• <strong>3 份待处理信号/纪要</strong>：光伏并网例会待拆解 + 储能缺项门禁 + 18MW 踏勘立项</li>
                    <li>• 2 条跨系统 AI 业务发现 + 光伏 PR/EPC 审批风控闭环</li>
                  </ul>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      disabled={!canDeployPack || Boolean(busyAction?.startsWith('admin:deploy-demo-pack'))}
                      onClick={() => void handleDeployPlayable('solar_pv_ci', true)}
                      className={btnPrimary + ' flex-1 justify-center'}
                    >
                      <PackagePlus className="w-3.5 h-3.5" />
                      {busyAction === 'admin:deploy-demo-pack:solar_pv_ci' ? '正在装载光伏行业剧本...' : '一键装载并去拆解纪要'}
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E8EFF8]">
                <span className="text-xs text-[#697D9B]">
                  所有剧本装载均保留只追加审计日志；生产环境自动禁用此入口。
                </span>
                {canDeployPack && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void resetDemoData().then(() => onClose())}
                    className={btnSecondary}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    恢复初始基准数据
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3.5">
              <div
                className={`rounded-lg border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
                  llmStatus?.configured
                    ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                <div className="font-medium">
                  {llmStatus?.configured
                    ? `大模型已连通：${llmStatus.message}`
                    : '尚未检测到可用的服务端大模型密钥（严格 Fail-Closed，不会伪造生成结果）'}
                </div>
                {!llmStatus?.configured && (
                  <div className="text-[11px] text-amber-800">
                    OpenRouter 配置：LLM_PROVIDER=openai_compatible、LLM_BASE_URL=https://openrouter.ai/api/v1、LLM_API_KEY、LLM_MODEL
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="text-xs font-medium text-[#465B78]">常用客户行业（点选即填）：</div>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_INDUSTRY_TAGS.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => setIndustry(tag)}
                      className={`px-2.5 py-1 text-xs rounded-md border transition-colors cursor-pointer ${
                        industry === tag
                          ? 'bg-[#EAF2FC] border-[#21569E] text-[#0D306F] font-semibold'
                          : 'bg-white border-[#DCE5F2] text-[#465B78] hover:border-[#21569E]'
                      }`}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="目标客户行业 *">
                  <input
                    value={industry}
                    onChange={(e) => setIndustry(e.target.value)}
                    placeholder="例如：汽配制造、医疗器械、跨境电商"
                    className={inputCls}
                  />
                </Field>
                <Field label="演示侧重点（可选）">
                  <input
                    value={scenarioHint}
                    onChange={(e) => setScenarioHint(e.target.value)}
                    placeholder="如：突出产研跨部门延期、财务对账风险"
                    className={inputCls}
                  />
                </Field>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!canWriteSignal || generatingMode !== null || industry.trim().length < 2}
                  onClick={() => void handleGenerateIndustryMinutes(true)}
                  className={btnPrimary}
                >
                  <Sparkles className="w-4 h-4" />
                  {generatingMode === 'inject' ? 'OpenRouter 正在生成并写入...' : '生成会议纪要并写入收件箱'}
                </button>
                <button
                  type="button"
                  disabled={generatingMode !== null || industry.trim().length < 2}
                  onClick={() => void handleGenerateIndustryMinutes(false)}
                  className={btnSecondary}
                >
                  <Download className="w-4 h-4" />
                  {generatingMode === 'download' ? '正在生成文件...' : '仅生成并下载 .md 纪要文件'}
                </button>
              </div>

              {aiError && (
                <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                  {aiError}
                </div>
              )}

              {aiResult && (
                <div className="border border-emerald-200 bg-emerald-50/40 rounded-lg p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                      <CheckCircle2 className="w-4 h-4" />
                      已生成：{aiResult.sample.title}
                    </span>
                    <span className="text-[11px] text-emerald-700">
                      {aiResult.sample.model} · {aiResult.sample.latencyMs}ms
                    </span>
                  </div>
                  <pre className="text-xs text-[#0F2544] whitespace-pre-wrap bg-white border border-[#DCE5F2] rounded p-2.5 max-h-40 overflow-y-auto font-sans">
                    {aiResult.sample.content}
                  </pre>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => downloadTextSampleFile(aiResult.sample.suggestedFileName, aiResult.sample.content)}
                      className={btnSecondary}
                    >
                      <FileText className="w-3.5 h-3.5" />
                      下载为 {aiResult.sample.suggestedFileName}
                    </button>
                    {aiResult.injectedSignal && (
                      <button
                        type="button"
                        onClick={() => {
                          const sigId = aiResult.injectedSignal!.id;
                          onClose();
                          navigate('inbox', { signalId: sigId });
                        }}
                        className={btnPrimary}
                      >
                        立即前往收件箱演示 AI 拆解
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </NativeDialog>
  );
}
