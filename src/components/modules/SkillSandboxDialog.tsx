import { Play, X } from 'lucide-react';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import {
  ConnectorActionTestResult,
  CustomSkillInputField,
  EnterpriseCustomSkill,
  EnterpriseSkillInfo,
} from '../../types/domain';
import { NativeDialog } from '../shared/NativeDialog';
import { btnPrimary, btnSecondary, Field, inputCls } from '../shared/ui';

interface SandboxRunResponse {
  skillName: string;
  durationMs: number;
  status: 'succeeded' | 'failed';
  summary: string;
  evidenceCount: number;
  evidenceRefs?: string[];
  data?: Record<string, unknown>;
}

const BUILTIN_DEFAULT_FIELDS: Record<string, CustomSkillInputField[]> = {
  'enterprise.cross_system_reconcile': [
    { key: 'keyword', label: '排查关键词（可选）', required: false, placeholder: '例如：光伏 / 华东 / 逾期' },
  ],
  'knowledge.search_and_resolve': [
    { key: 'query', label: '检索关键词或实体简称', required: true, placeholder: '例如：预付款 质保金' },
  ],
  'doc.compliance_review': [
    { key: 'title', label: '审查文书标题', required: false, placeholder: '例如：光伏组件采购合同草案' },
    { key: 'scenario', label: '审查场景', required: false, placeholder: '采购合同 / EPC工程合同 / 标书合规检查' },
    {
      key: 'sourceText',
      label: '待审查合同或标书正文（至少 20 字）',
      required: true,
      placeholder: '甲方应于合同签订后 5 日内支付 40% 预付款，质保金比例为 2%，违约责任不设上限。',
    },
  ],
  'doc.zero_hallucination_draft': [
    { key: 'projectTitle', label: '拟起草项目标题', required: true, placeholder: '例如：华能 100MW 光伏 EPC 投标项目' },
    { key: 'requirementsText', label: '补充要求（可选）', required: false, placeholder: '例如：重点突出近三年 EPC 业绩' },
  ],
  'action.propose_rectification': [
    { key: 'title', label: '整改提案标题', required: true, placeholder: '例如：核查并修订采购合同预付款超标条款' },
    { key: 'detail', label: '异常事实与建议说明', required: true, placeholder: '预付款 40% 超出公司 30% 红线，建议法务复核' },
  ],
};

interface SkillSandboxDialogProps {
  open: boolean;
  onClose: () => void;
  skill: EnterpriseSkillInfo | null;
  customDetail?: EnterpriseCustomSkill;
  onRunCompleted?: () => void;
}

export function SkillSandboxDialog({
  open,
  onClose,
  skill,
  customDetail,
  onRunCompleted,
}: SkillSandboxDialogProps) {
  const fields = useMemo<CustomSkillInputField[]>(() => {
    if (!skill) return [];
    if (customDetail?.inputFields?.length) return customDetail.inputFields;
    if (skill.inputFields?.length) return skill.inputFields;
    return BUILTIN_DEFAULT_FIELDS[skill.name] || [
      { key: 'query', label: '测试输入内容（可选）', required: false, placeholder: '输入关键词或测试场景' },
    ];
  }, [skill, customDetail]);

  const [inputMode, setInputMode] = useState<'form' | 'json'>('form');
  const [values, setValues] = useState<Record<string, string>>({});
  const [rawJson, setRawJson] = useState('{}');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SandboxRunResponse | null>(null);

  useEffect(() => {
    if (!open || !skill) return;
    const initial: Record<string, string> = {};
    for (const f of fields) {
      initial[f.key] = (f.placeholder || '').replace(/^例如[：:]\s*/, '');
    }
    setValues(initial);
    setRawJson(JSON.stringify(initial, null, 2));
    setInputMode('form');
    setError(null);
    setResult(null);
  }, [open, skill, fields]);

  const parsedPayload = useMemo<Record<string, unknown> | null>(() => {
    if (inputMode === 'form') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(values)) {
        if (v.trim() !== '') out[k] = v.trim();
      }
      return out;
    }
    try {
      const parsed = JSON.parse(rawJson);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }, [inputMode, values, rawJson]);

  const runSandbox = async (e: FormEvent) => {
    e.preventDefault();
    if (!skill) return;
    if (!parsedPayload) {
      setError('JSON 入参格式无效，请检查语法');
      return;
    }
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const res = await apiRequest<SandboxRunResponse>('/admin/platform/skills/test', {
        method: 'POST',
        body: { skillName: skill.name, input: parsedPayload },
      });
      setResult(res);
      onRunCompleted?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '沙箱执行失败');
    } finally {
      setRunning(false);
    }
  };

  if (!skill) return null;

  const externalResults = Array.isArray(result?.data?.externalActionResults)
    ? (result?.data?.externalActionResults as ConnectorActionTestResult[])
    : [];

  return (
    <NativeDialog
      open={open}
      onClose={onClose}
      closedBy="closerequest"
      ariaLabel={`沙箱评测 ${skill.displayName}`}
      className="max-w-4xl"
    >
      <div className="bg-white rounded-xl border border-[#DCE5F2] overflow-hidden flex flex-col max-h-[88dvh]">
        <div className="px-5 py-3.5 border-b border-[#DCE5F2] flex items-center justify-between gap-3 bg-[#F4F7FB]">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-[#0D306F] truncate">
              技能沙箱评测 · {skill.displayName}
            </h3>
            <div className="text-[12px] text-[#465B78] font-mono mt-0.5">
              {skill.name} · {skill.category}
              {customDetail?.executionMode ? ` · ${customDetail.executionMode}` : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭沙箱弹窗"
            className="p-1.5 text-[#697D9B] hover:text-[#0F2544] rounded-md hover:bg-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
          {/* Left: Parameterized Eval Input */}
          <form
            onSubmit={(e) => void runSandbox(e)}
            className="lg:col-span-5 p-5 overflow-y-auto space-y-4 border-b lg:border-b-0 lg:border-r border-[#DCE5F2]"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="text-[13px] font-semibold text-[#0D306F]">测试入参（Eval Case）</div>
              <div className="flex items-center gap-1 p-0.5 bg-[#F4F7FB] rounded-md border border-[#DCE5F2] text-[12px]">
                <button
                  type="button"
                  onClick={() => setInputMode('form')}
                  className={`px-2 py-0.5 rounded cursor-pointer ${
                    inputMode === 'form' ? 'bg-white text-[#0D306F] font-medium' : 'text-[#465B78]'
                  }`}
                >
                  表单模式
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRawJson(JSON.stringify(parsedPayload || values, null, 2));
                    setInputMode('json');
                  }}
                  className={`px-2 py-0.5 rounded cursor-pointer ${
                    inputMode === 'json' ? 'bg-white text-[#0D306F] font-medium' : 'text-[#465B78]'
                  }`}
                >
                  JSON 模式
                </button>
              </div>
            </div>

            {inputMode === 'form' ? (
              <div className="space-y-3">
                {fields.map((f) => (
                  <Field
                    key={f.key}
                    label={`${f.label} (${f.key})${f.required ? ' *' : ''}`}
                  >
                    {f.key === 'sourceText' || f.key === 'detail' ? (
                      <textarea
                        rows={3}
                        required={f.required}
                        value={values[f.key] || ''}
                        onChange={(e) => setValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                        placeholder={f.placeholder || ''}
                        className={inputCls}
                      />
                    ) : (
                      <input
                        required={f.required}
                        value={values[f.key] || ''}
                        onChange={(e) => setValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                        placeholder={f.placeholder || ''}
                        className={inputCls}
                      />
                    )}
                  </Field>
                ))}
              </div>
            ) : (
              <Field label="原始 JSON 入参">
                <textarea
                  rows={8}
                  value={rawJson}
                  onChange={(e) => setRawJson(e.target.value)}
                  className={`${inputCls} font-mono text-[12px]`}
                />
              </Field>
            )}

            <div className="space-y-1">
              <div className="text-[12px] font-medium text-[#465B78]">实际工具调用载荷预览</div>
              <pre className="p-2.5 rounded-lg bg-[#0F2544] text-[#E6EEF9] font-mono text-[11px] overflow-x-auto">
                {JSON.stringify({ skillName: skill.name, input: parsedPayload ?? {} }, null, 2)}
              </pre>
            </div>

            <button type="submit" disabled={running} className={`${btnPrimary} w-full justify-center`}>
              <Play className="w-3.5 h-3.5" />
              {running ? '沙箱执行中...' : '运行真实沙箱评测'}
            </button>
          </form>

          {/* Right: Structured Trace & Evidence Output */}
          <div className="lg:col-span-7 p-5 overflow-y-auto bg-[#F4F7FB] space-y-3 text-[13px]">
            <div className="font-semibold text-[#0D306F]">执行轨迹与证据溯源结果</div>

            {error && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-[#B91C1C]">
                {error}
              </div>
            )}

            {!result && !error && (
              <div className="p-4 rounded-lg bg-white border border-[#DCE5F2] text-[#465B78] leading-relaxed">
                填写左侧业务测试参数并点击「运行真实沙箱评测」，将调用后端真实技能执行器（读写 SQLite 知识库、外部连接器或大模型，并写入审计留痕）。
              </div>
            )}

            {result && (
              <div className="space-y-3">
                <div className="p-3.5 rounded-lg bg-white border border-[#DCE5F2] space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                    <span
                      className={`font-semibold ${
                        result.status === 'succeeded' ? 'text-[#0D9478]' : 'text-[#DC2626]'
                      }`}
                    >
                      {result.status === 'succeeded' ? '执行成功' : '执行拦截 / 失败'}
                    </span>
                    <span className="text-[#465B78] font-mono tabular-nums">
                      耗时 {result.durationMs}ms · 命中证据 {result.evidenceCount} 条
                    </span>
                  </div>
                  <div className="text-[#0F2544] leading-relaxed">{result.summary}</div>
                </div>

                {result.evidenceRefs && result.evidenceRefs.length > 0 && (
                  <div className="p-3.5 rounded-lg bg-white border border-[#DCE5F2] space-y-1.5">
                    <div className="text-[12px] font-semibold text-[#0D306F]">证据溯源清单</div>
                    <ul className="list-disc pl-4 space-y-1 text-[12px] text-[#465B78]">
                      {result.evidenceRefs.map((ref, idx) => (
                        <li key={idx}>{ref}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {externalResults.length > 0 && (
                  <div className="p-3.5 rounded-lg bg-white border border-[#DCE5F2] space-y-2">
                    <div className="text-[12px] font-semibold text-[#0D306F]">外部连接器调用轨迹</div>
                    {externalResults.map((er, idx) => (
                      <div key={idx} className="p-2.5 rounded bg-[#F4F7FB] border border-[#DCE5F2] text-[12px] space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[#0F2544]">{er.displayName}</span>
                          <span className={er.delivered ? 'text-[#0D9478]' : 'text-amber-700'}>
                            {er.delivered ? '实时返回' : er.mode} · {er.latencyMs}ms
                          </span>
                        </div>
                        <div className="text-[#465B78]">{er.message}</div>
                      </div>
                    ))}
                  </div>
                )}

                {result.data && (
                  <details open className="p-3.5 rounded-lg bg-white border border-[#DCE5F2]">
                    <summary className="cursor-pointer text-[12px] font-semibold text-[#0D306F] select-none">
                      结构化返回数据（JSON）
                    </summary>
                    <pre className="mt-2 p-2.5 rounded bg-[#0F2544] text-[#E6EEF9] font-mono text-[11px] overflow-x-auto max-h-64">
                      {JSON.stringify(result.data, null, 2)}
                    </pre>
                  </details>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-3 border-t border-[#DCE5F2] flex justify-end bg-[#F4F7FB]">
          <button type="button" onClick={onClose} className={btnSecondary}>
            关闭
          </button>
        </div>
      </div>
    </NativeDialog>
  );
}
