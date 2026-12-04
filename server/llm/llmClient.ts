import { GoogleGenAI, Schema } from '@google/genai';
import { isPlaceholderSecretValue, readConfiguredSecret } from '../security/runtimeConfig';

export interface LLMCallOptions {
  systemInstruction: string;
  userPrompt: string;
  responseSchema?: Schema;
  jsonMode?: boolean;
}

export interface LLMCallResult<T> {
  data: T;
  model: string;
  provider: 'gemini' | 'openai_compatible';
  latencyMs: number;
}

export class LLMConfigurationError extends Error {
  public readonly statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = 'LLMConfigurationError';
  }
}

export class LLMInvocationError extends Error {
  public readonly statusCode = 502;
  constructor(message: string) {
    super(message);
    this.name = 'LLMInvocationError';
  }
}

export interface LLMProviderStatus {
  provider: 'gemini' | 'openai_compatible';
  model: string;
  configured: boolean;
  privateMode: boolean;
  message: string;
}

export class EnterpriseLLMClient {
  public getStatus(): LLMProviderStatus {
    const provider = (process.env.LLM_PROVIDER || 'gemini') as 'gemini' | 'openai_compatible';
    if (provider === 'openai_compatible') {
      const configured = Boolean((process.env.LLM_BASE_URL || '').trim() && (process.env.LLM_MODEL || '').trim());
      return {
        provider: 'openai_compatible',
        model: process.env.LLM_MODEL || '未配置私有模型',
        configured,
        privateMode: true,
        message: configured
          ? `已接入私有化/OpenAI兼容模型端点 (${process.env.LLM_MODEL})`
          : 'LLM_PROVIDER=openai_compatible 但未配置 LLM_BASE_URL 或 LLM_MODEL',
      };
    }

    const model = process.env.LLM_MODEL || 'gemini-4-hydrogen';
    const rawKey = (process.env.GEMINI_API_KEY || '').trim();
    const configured = Boolean(readConfiguredSecret('GEMINI_API_KEY'));
    return {
      provider: 'gemini',
      model,
      configured,
      privateMode: false,
      message: configured
        ? `已配置服务端 Gemini 模型 (${model})`
        : isPlaceholderSecretValue(rawKey)
          ? '检测到 GEMINI_API_KEY 仍为示例占位符，请在运行环境 Secrets 中替换为真实密钥'
          : '服务端未配置 GEMINI_API_KEY，请在运行环境 Secrets 中配置后启用真实 AI 能力',
    };
  }

  public async generateJson<T>(options: LLMCallOptions): Promise<LLMCallResult<T>> {
    const status = this.getStatus();
    if (!status.configured) throw new LLMConfigurationError(status.message);

    const started = Date.now();
    let lastError: unknown;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const data = status.provider === 'openai_compatible'
          ? await this.callOpenAICompatible<T>(options, status.model)
          : await this.callGemini<T>(options, status.model);
        return { data, model: status.model, provider: status.provider, latencyMs: Date.now() - started };
      } catch (err) {
        lastError = err;
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
      }
    }
    throw new LLMInvocationError(`大模型调用失败（严禁伪造结果）：${lastError instanceof Error ? lastError.message : String(lastError)}`);
  }

  private async callGemini<T>(options: LLMCallOptions, model: string): Promise<T> {
    const apiKey = readConfiguredSecret('GEMINI_API_KEY');
    if (!apiKey) throw new LLMConfigurationError('服务端未配置有效的 GEMINI_API_KEY');
    const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
    const config: Record<string, unknown> = {
      systemInstruction: options.systemInstruction,
      responseMimeType: 'application/json',
      ...(options.responseSchema ? { responseSchema: options.responseSchema } : {}),
    };
    const response = await ai.models.generateContent({ model, contents: options.userPrompt, config });
    if (!response.text) throw new Error('模型返回空内容');
    return this.safeParseJson<T>(response.text);
  }

  private async callOpenAICompatible<T>(options: LLMCallOptions, model: string): Promise<T> {
    const baseUrl = (process.env.LLM_BASE_URL || '').trim().replace(/\/$/, '');
    const apiKey = readConfiguredSecret('LLM_API_KEY');
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    };
    const resp = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: `${options.systemInstruction}\n严格输出合法 JSON，不要包含 Markdown 代码块。` },
          { role: 'user', content: options.userPrompt },
        ],
      }),
    });
    if (!resp.ok) throw new Error(`私有模型接口返回 HTTP ${resp.status}: ${(await resp.text().catch(() => '')).slice(0, 200)}`);
    const payload = (await resp.json()) as { choices?: { message?: { content?: string } }[] };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) throw new Error('私有模型返回空响应');
    return this.safeParseJson<T>(content);
  }

  private safeParseJson<T>(raw: string): T {
    return parseModelJson<T>(raw);
  }
}

export function stripReasoningThinkTags(raw: string): string {
  let cleaned = raw.replace(/<(think|thinking)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const danglingClose = /<\/(?:think|thinking)>/gi;
  let lastCloseEnd = -1;
  let match: RegExpExecArray | null;
  while ((match = danglingClose.exec(cleaned)) !== null) {
    lastCloseEnd = match.index + match[0].length;
  }
  if (lastCloseEnd !== -1) cleaned = cleaned.slice(lastCloseEnd);
  return cleaned.trim();
}

export function parseModelJson<T>(raw: string): T {
  const withoutThink = stripReasoningThinkTags(raw);
  const cleaned = withoutThink
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch (e) {
    const objStart = cleaned.indexOf('{');
    const objEnd = cleaned.lastIndexOf('}');
    const arrStart = cleaned.indexOf('[');
    const arrEnd = cleaned.lastIndexOf(']');
    const useArray = arrStart !== -1 && arrEnd > arrStart && (objStart === -1 || arrStart < objStart);
    const start = useArray ? arrStart : objStart;
    const end = useArray ? arrEnd : objEnd;
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as T;
      } catch {
        // Fall through to original parse error
      }
    }
    throw new Error(`模型输出非合法 JSON: ${(e as Error).message}`);
  }
}

export const defaultLLMClient = new EnterpriseLLMClient();
