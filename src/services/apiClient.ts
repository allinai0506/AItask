// Memory-only auth token store (never written to localStorage/sessionStorage per security rules)
let memoryAuthToken: string | null = null;
let onUnauthorizedHandler: ((message: string) => void) | null = null;

export function setMemoryAuthToken(token: string | null) {
  memoryAuthToken = token;
}

export function getMemoryAuthToken(): string | null {
  return memoryAuthToken;
}

export function setOnUnauthorizedHandler(handler: ((message: string) => void) | null) {
  onUnauthorizedHandler = handler;
}

export class ApiRequestError extends Error {
  public readonly status: number;
  public readonly payload: Record<string, unknown>;

  constructor(message: string, status: number, payload: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.payload = payload;
  }
}

export async function apiRequest<T>(
  path: string,
  options?: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    body?: unknown;
    headers?: Record<string, string>;
  }
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options?.headers || {}),
  };
  if (memoryAuthToken) {
    headers.Authorization = `Bearer ${memoryAuthToken}`;
  }

  const resp = await fetch(`/api${path}`, {
    method: options?.method || 'GET',
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await resp.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { error: text };
    }
  }

  if (!resp.ok) {
    const errMsg = typeof parsed.error === 'string' ? parsed.error : `请求失败 (HTTP ${resp.status})`;
    if (
      resp.status === 401 &&
      path !== '/auth/login' &&
      path !== '/auth/claim-admin' &&
      path !== '/auth/status'
    ) {
      memoryAuthToken = null;
      onUnauthorizedHandler?.(errMsg);
    }
    throw new ApiRequestError(errMsg, resp.status, parsed);
  }

  return parsed as unknown as T;
}
