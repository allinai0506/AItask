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

export interface LLMGatewayInterceptor {
  beforePrompt?: (prompt: string) => string;
  resolveGatewayOverride?: () => { mode: 'direct' | 'bifrost' | 'higress'; baseUrl: string } | null;
  onFailClosed?: () => void;
}

export class EnterpriseLLMClient {
  private gatewayInterceptor: LLMGatewayInterceptor | null = null;

  public setGatewayInterceptor(interceptor: LLMGatewayInterceptor | null) {
    this.gatewayInterceptor = interceptor;
  }

  private resolveOpenAICompatibleConfig(): {
    active: boolean;
    isOpenRouter: boolean;
    baseUrl: string;
    model: string;
    apiKey: string;
    configured: boolean;
  } {
    const rawProvider = (process.env.LLM_PROVIDER || '').trim().toLowerCase();
    const rawBaseUrl = (process.env.LLM_BASE_URL || '').trim().replace(/\/$/, '');
    const openRouterKey = readConfiguredSecret('OPENROUTER_API_KEY');
    const llmApiKey = readConfiguredSecret('LLM_API_KEY');
    const geminiKey = readConfiguredSecret('GEMINI_API_KEY');

    const explicitOpenAICompat = rawProvider === 'openai_compatible' || rawProvider === 'openrouter';
    const implicitOpenRouter =
      !explicitOpenAICompat &&
      rawProvider !== 'gemini' &&
      (rawBaseUrl.toLowerCase().includes('openrouter.ai') || (Boolean(openRouterKey) && !geminiKey));

    if (!explicitOpenAICompat && !implicitOpenRouter) {
      return { active: false, isOpenRouter: false, baseUrl: '', model: '', apiKey: '', configured: false };
    }

    const isOpenRouter =
      rawProvider === 'openrouter' ||
      rawBaseUrl.toLowerCase().includes('openrouter.ai') ||
      (!rawBaseUrl && Boolean(openRouterKey));
    const baseUrl = rawBaseUrl || (isOpenRouter ? 'https://openrouter.ai/api/v1' : '');
    const model = (process.env.LLM_MODEL || '').trim() || (isOpenRouter ? 'openai/gpt-4o-mini' : '');
    const apiKey = llmApiKey || (isOpenRouter ? openRouterKey : '');
    const configured = isOpenRouter
      ? Boolean(baseUrl && model && apiKey)
      : Boolean(baseUrl && model);

    return { active: true, isOpenRouter, baseUrl, model, apiKey, configured };
  }

  public getStatus(): LLMProviderStatus {
    const compat = this.resolveOpenAICompatibleConfig();
    if (compat.active) {
      const label = compat.isOpenRouter ? 'OpenRouter' : '私有化/OpenAI兼容';
      return {
        provider: 'openai_compatible',
        model: compat.model || '未配置模型',
        configured: compat.configured,
        privateMode: !compat.isOpenRouter,
        message: compat.configured
          ? `已接入 ${label} 模型端点 (${compat.model})`
          : compat.isOpenRouter
            ? '检测到 OpenRouter 模式但缺少 LLM_API_KEY（或 OPENROUTER_API_KEY）或 LLM_MODEL，请在运行环境 Secrets 中补全'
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
          : '服务端未配置大模型密钥（支持 OpenRouter: LLM_PROVIDER=openai_compatible + LLM_BASE_URL=https://openrouter.ai/api/v1 + LLM_API_KEY + LLM_MODEL，或 GEMINI_API_KEY）',
    };
  }

  public async generateJson<T>(options: LLMCallOptions): Promise<LLMCallResult<T>> {
    const status = this.getStatus();
    if (!status.configured) {
      this.gatewayInterceptor?.onFailClosed?.();
      throw new LLMConfigurationError(status.message);
    }

    const sanitizedOptions: LLMCallOptions = this.gatewayInterceptor?.beforePrompt
      ? { ...options, userPrompt: this.gatewayInterceptor.beforePrompt(options.userPrompt) }
      : options;

    const started = Date.now();
    let lastError: unknown;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const data = status.provider === 'openai_compatible'
          ? await this.callOpenAICompatible<T>(sanitizedOptions, status.model)
          : await this.callGemini<T>(sanitizedOptions, status.model);
        return { data, model: status.model, provider: status.provider, latencyMs: Date.now() - started };
      } catch (err) {
        lastError = err;
        // Never blindly retry a full client-side timeout; doubling 45-75s guarantees proxy 502/504 errors.
        if (isTimeoutError(err)) break;
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
      }
    }
    const reason = isTimeoutError(lastError)
      ? '上游大模型响应超时，请稍后重试或在环境变量中切换响应更快的模型'
      : lastError instanceof Error
        ? lastError.message
        : String(lastError);
    throw new LLMInvocationError(`大模型调用失败（严禁伪造结果）：${reason}`);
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
    const compat = this.resolveOpenAICompatibleConfig();
    const gwOverride = this.gatewayInterceptor?.resolveGatewayOverride?.();
    const baseUrl = gwOverride && gwOverride.mode !== 'direct' && gwOverride.baseUrl ? gwOverride.baseUrl : compat.baseUrl;
    const apiKey = compat.apiKey;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...(gwOverride && gwOverride.mode !== 'direct' ? { 'X-HAFlow-AI-Gateway': gwOverride.mode } : {}),
      ...(compat.isOpenRouter
        ? {
            'HTTP-Referer': (process.env.APP_URL || '').trim() || 'https://haflow.local',
            'X-Title': 'HAFlow Enterprise AI Hub',
          }
        : {}),
    };

    const schemaGuide = options.responseSchema
      ? `\n\n必须严格遵守以下 JSON 字段结构与字段名（严禁自行改名或遗漏必填字段）：\n${renderSchemaContract(options.responseSchema)}`
      : '';

    const messages = [
      {
        role: 'system',
        content: `${options.systemInstruction}${schemaGuide}\n严格输出合法 JSON，不要包含 Markdown 代码块或多余解释。`,
      },
      { role: 'user', content: options.userPrompt },
    ];

    const invoke = async (useOptionalHints: boolean) => {
      const bodyPayload: Record<string, unknown> = { model, messages };
      if (useOptionalHints) {
        bodyPayload.response_format = { type: 'json_object' };
        if (compat.isOpenRouter) {
          bodyPayload.reasoning = { effort: 'low' };
        }
      }
      return fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyPayload),
        signal: AbortSignal.timeout(95_000),
      });
    };

    let resp = await invoke(true);
    if (!resp.ok && (resp.status === 400 || resp.status === 422)) {
      const errBody = await resp.text().catch(() => '');
      // Many OpenRouter upstream models reject response_format=json_object or reasoning hints; retry cleanly without them.
      if (/response_format|json_object|reasoning|unsupported|invalid/i.test(errBody) || compat.isOpenRouter) {
        resp = await invoke(false);
      } else {
        throw new Error(`模型接口返回 HTTP ${resp.status}: ${errBody.slice(0, 200)}`);
      }
    }

    if (!resp.ok) {
      throw new Error(`模型接口返回 HTTP ${resp.status}: ${(await resp.text().catch(() => '')).slice(0, 200)}`);
    }

    const payload = (await resp.json()) as {
      choices?: { message?: { content?: string | Array<{ type?: string; text?: string }> } }[];
    };
    const rawContent = payload.choices?.[0]?.message?.content;
    const content = Array.isArray(rawContent)
      ? rawContent.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('')
      : rawContent;
    if (!content || !content.trim()) throw new Error('模型返回空响应');
    return this.safeParseJson<T>(content);
  }

  private safeParseJson<T>(raw: string): T {
    return parseModelJson<T>(raw);
  }
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === 'TimeoutError' || err.name === 'AbortError' || /aborted due to timeout|timed?\s*out/i.test(err.message);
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

export function renderSchemaContract(schema: Schema, depth = 0): string {
  const indent = '  '.repeat(depth);
  const nextIndent = '  '.repeat(depth + 1);
  const typeName = String(schema.type || 'STRING').toLowerCase();
  const nullable = schema.nullable ? ' | null' : '';
  const desc = schema.description ? ` // ${schema.description}` : '';

  if (typeName === 'object' && schema.properties) {
    const reqSet = new Set(Array.isArray(schema.required) ? schema.required : []);
    const entries = Object.entries(schema.properties).map(([key, prop]) => {
      const optMark = reqSet.size > 0 && !reqSet.has(key) ? '?' : '';
      return `${nextIndent}"${key}"${optMark}: ${renderSchemaContract(prop, depth + 1)}`;
    });
    return `{\n${entries.join(',\n')}\n${indent}}${nullable}`;
  }

  if (typeName === 'array' && schema.items) {
    return `[${renderSchemaContract(schema.items, depth)}]${nullable}${desc}`;
  }

  return `${typeName}${nullable}${desc}`;
}

export const defaultLLMClient = new EnterpriseLLMClient();

