// Memory-only auth token store (never written to localStorage/sessionStorage per security rules)
let memoryAuthToken: string | null = null;
let onUnauthorizedHandler: ((message: string) => void) | null = null;
const unauthorizedListeners = new Set<(message: string) => void>();

export function setMemoryAuthToken(token: string | null) {
  memoryAuthToken = token;
}

export function getMemoryAuthToken(): string | null {
  return memoryAuthToken;
}

export function setOnUnauthorizedHandler(handler: ((message: string) => void) | null) {
  onUnauthorizedHandler = handler;
}

export function subscribeUnauthorized(handler: (message: string) => void): () => void {
  unauthorizedListeners.add(handler);
  return () => {
    unauthorizedListeners.delete(handler);
  };
}

function notifyUnauthorized(message: string) {
  if (onUnauthorizedHandler) {
    onUnauthorizedHandler(message);
    return;
  }
  for (const listener of unauthorizedListeners) {
    listener(message);
  }
}

export class ApiRequestError extends Error {
  public readonly status: number;
  public readonly payload: Record<string, unknown>;
  public readonly sessionInvalidated: boolean;

  constructor(
    message: string,
    status: number,
    payload: Record<string, unknown> = {},
    sessionInvalidated = false
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.payload = payload;
    this.sessionInvalidated = sessionInvalidated;
  }
}

export function isSessionUnauthorizedError(err: unknown): boolean {
  return err instanceof ApiRequestError && err.status === 401 && err.sessionInvalidated;
}

export async function apiRequest<T>(
  path: string,
  options?: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    headers?: Record<string, string>;
  }
): Promise<T> {
  const requestToken = memoryAuthToken;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'HAFlow',
    'X-HAFlow-Proxy-Safe-Errors': '1',
    ...(options?.headers || {}),
  };
  if (requestToken && !headers.Authorization) {
    headers.Authorization = `Bearer ${requestToken}`;
  }

  const resp = await fetch(`/api${path}`, {
    method: options?.method || 'GET',
    credentials: 'same-origin',
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await resp.text();
  let parsed: Record<string, unknown> = {};
  let jsonParseFailed = false;
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      jsonParseFailed = true;
      parsed = { error: text };
    }
  }

  const originalStatusHeader = resp.headers?.get?.('X-HAFlow-Original-Status');
  const effectiveStatus =
    originalStatusHeader && /^\d{3}$/.test(originalStatusHeader)
      ? Number(originalStatusHeader)
      : resp.status;

  if (!resp.ok) {
    const errMsg = typeof parsed.error === 'string' ? parsed.error : `请求失败 (HTTP ${effectiveStatus})`;
    const normalizedPath = path.split('?')[0];
    const errorCode = typeof parsed.code === 'string' ? parsed.code : undefined;

    const isUnauthenticatedAuthEndpoint =
      normalizedPath === '/auth/login' ||
      normalizedPath === '/auth/claim-admin' ||
      normalizedPath === '/auth/status' ||
      normalizedPath === '/auth/session' ||
      normalizedPath === '/auth/logout';

    // Wrong current password on /auth/change-password and invalid webhook signatures return 401
    // without invalidating the active user session (server requireAuth always emits code: 'UNAUTHORIZED').
    const isNonSession401 =
      errorCode === 'WEBHOOK_SIGNATURE_INVALID' ||
      (normalizedPath === '/auth/change-password' && errorCode !== 'UNAUTHORIZED');

    let sessionInvalidated = false;
    if (effectiveStatus === 401 && !isUnauthenticatedAuthEndpoint && !isNonSession401) {
      sessionInvalidated = true;
      const isStaleSessionRequest = memoryAuthToken !== null && memoryAuthToken !== requestToken;
      if (!isStaleSessionRequest) {
        memoryAuthToken = null;
        notifyUnauthorized(errMsg);
      }
    }

    throw new ApiRequestError(errMsg, effectiveStatus, parsed, sessionInvalidated);
  }

  if (jsonParseFailed) {
    throw new ApiRequestError(
      '接口返回了非 JSON 响应，请刷新页面或确认服务端已更新后重试',
      effectiveStatus,
      parsed,
      false
    );
  }

  return parsed as unknown as T;
}
