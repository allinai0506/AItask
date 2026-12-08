import { Download, Sparkles, Wand2 } from 'lucide-react';
import { useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  ClientDemoSampleType,
  DemoSamplePreset,
  downloadTextSampleFile,
  QUICK_INDUSTRY_TAGS,
} from '../../utils/demoSampleLibrary';

export interface GeneratedSamplePayload {
  industry: string;
  sampleType: ClientDemoSampleType;
  title: string;
  content: string;
  summary: string;
  suggestedFileName: string;
  scenario?: string;
  focusArea?: string;
  model: string;
  provider: 'gemini' | 'openai_compatible';
  latencyMs: number;
}

interface DemoSampleBarProps {
  sampleType: ClientDemoSampleType;
  presets: DemoSamplePreset[];
  onApplyPreset: (preset: DemoSamplePreset) => void;
  onApplyGenerated: (sample: GeneratedSamplePayload) => void;
  allowDownload?: boolean;
  currentTitle?: string;
  currentContent?: string;
  defaultFileName?: string;
}

export function DemoSampleBar({
  sampleType,
  presets,
  onApplyPreset,
  onApplyGenerated,
  allowDownload = false,
  currentTitle,
  currentContent,
  defaultFileName = '演示样例.md',
}: DemoSampleBarProps) {
  const authStatus = useAppStore((s) => s.authStatus);
  const llmStatus = useAppStore((s) => s.llmStatus);
  const showToast = useAppStore((s) => s.showToast);

  const [aiOpen, setAiOpen] = useState(false);
  const [industry, setIndustry] = useState('');
  const [generating, setGenerating] = useState(false);
  const [lastMeta, setLastMeta] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (authStatus && !authStatus.allowTestAccounts) {
    return null;
  }

  const handleGenerate = async (targetIndustry?: string) => {
    const clean = (targetIndustry ?? industry).trim();
    if (clean.length < 2) {
      setErrorMsg('请输入至少 2 个字的客户行业（如：汽配制造、医疗器械）');
      return;
    }
    setGenerating(true);
    setErrorMsg(null);
    setLastMeta(null);
    try {
      const res = await apiRequest<{ sample: GeneratedSamplePayload }>('/demo/generate-sample', {
        method: 'POST',
        body: { industry: clean, sampleType },
      });
      onApplyGenerated(res.sample);
      setIndustry(clean);
      setLastMeta(`已由 ${res.sample.model} 实时生成（${res.sample.latencyMs}ms）`);
      showToast(`已生成「${clean}」行业演示素材并填入表单`, 'success');
    } catch (err) {
      const msg = err instanceof ApiRequestError || err instanceof Error ? err.message : 'AI 生成行业样例失败';
      setErrorMsg(msg);
    } finally {
      setGenerating(false);
    }
  };

  const handleDownloadCurrent = () => {
    const text = (currentContent || '').trim();
    if (!text) {
      const first = presets[0];
      if (!first) return;
      onApplyPreset(first);
      downloadTextSampleFile(first.fileName || defaultFileName, first.content);
      showToast(`已填入并下载样例文件「${first.fileName || defaultFileName}」，可直接拖拽上传演示`, 'info');
      return;
    }
    const base = (currentTitle || '').trim().replace(/[\\/:*?"<>|]+/g, '-').slice(0, 42);
    const fname = base ? `${base}.md` : defaultFileName;
    downloadTextSampleFile(fname, text);
    showToast(`已下载「${fname}」，可用于现场演示文件上传解析`, 'info');
  };

  return (
    <div className="rounded-lg border border-[#D4E1F2] bg-[#F4F8FD] p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0D306F]">
          <Wand2 className="w-3.5 h-3.5 text-[#21569E]" />
          演示快捷样例（点击一键填入）
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {allowDownload && (
            <button
              type="button"
              onClick={handleDownloadCurrent}
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-[#21569E] bg-white border border-[#C6D8F0] rounded-md hover:bg-[#EBF2FB] cursor-pointer"
            >
              <Download className="w-3 h-3" />
              下载 .md 样例文件
            </button>
          )}
          <button
            type="button"
            onClick={() => setAiOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-[#0D306F] bg-white border border-[#C6D8F0] rounded-md hover:bg-[#EBF2FB] cursor-pointer"
          >
            <Sparkles className="w-3 h-3 text-[#21569E]" />
            {aiOpen ? '收起 AI 行业定制' : 'AI 按客户行业定制'}
          </button>
        </div>
      </div>

      {presets.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                onApplyPreset(p);
                setErrorMsg(null);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs bg-white border border-[#D4E1F2] rounded-md text-[#0F2544] hover:border-[#21569E] hover:text-[#0D306F] transition-colors cursor-pointer"
            >
              <span>{p.label}</span>
              {p.badge && (
                <span className="text-[11px] text-[#21569E] bg-[#EAF2FC] px-1.5 py-0.2 rounded">
                  {p.badge}
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {aiOpen && (
        <div className="pt-2 border-t border-[#D4E1F2] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#465B78]">
            <span>输入任意目标客户行业，调用服务端已配置大模型（支持 OpenRouter / Gemini）现场生成真实素材</span>
            <span className={llmStatus?.configured ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
              {llmStatus?.configured ? `已就绪：${llmStatus.model}` : '未配置大模型密钥'}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_INDUSTRY_TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                disabled={generating}
                onClick={() => void handleGenerate(tag)}
                className="px-2 py-0.5 text-[11px] bg-white border border-[#DCE5F2] rounded text-[#465B78] hover:border-[#21569E] hover:text-[#0D306F] cursor-pointer disabled:opacity-50"
              >
                {tag}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleGenerate();
                }
              }}
              placeholder="自定义客户行业（如：汽车零部件、生物医药研发、冷链物流...）"
              className="flex-1 min-w-[200px] px-2.5 py-1.5 text-xs bg-white border border-[#C6D8F0] rounded-md text-[#0F2544] focus:outline-none focus:border-[#21569E]"
            />
            <button
              type="button"
              disabled={generating || industry.trim().length < 2}
              onClick={() => void handleGenerate()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#174A8D] hover:bg-[#0D306F] text-white rounded-md cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {generating ? 'OpenRouter 生成中...' : '实时生成并填入'}
            </button>
          </div>
          {lastMeta && <div className="text-[11px] text-emerald-700">{lastMeta}</div>}
          {errorMsg && <div className="text-[11px] text-rose-700">{errorMsg}</div>}
        </div>
      )}
    </div>
  );
}
