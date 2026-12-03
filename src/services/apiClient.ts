// Memory-only auth token store (never written to localStorage/sessionStorage per security rules)
let memoryAuthToken: string | null = null;
let onUnauthorizedHandler: ((message: string) => void) | null = null;
const unauthorizedListeners = new Set<(message: string) => void>();

// Short-TTL in-memory response cache + in-flight request deduplication
// Protected by a monotonic cacheGeneration counter to eliminate Read-Write-Read cache poisoning (I2a)
// and structuredClone isolation to eliminate shared-reference mutation (I2b).
interface CacheEntry {
  data: unknown;
  expiresAt: number;
}
const responseCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<unknown>>();
let cacheGeneration = 0;

const DEFAULT_GET_CACHE_TTL_MS = 15_000;
const READONLY_PREREVIEW_TTL_MS = 10_000;

function clonePayload<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export function getApiCacheGeneration(): number {
  return cacheGeneration;
}

export function invalidateApiCache() {
  cacheGeneration += 1;
  responseCache.clear();
  inFlightRequests.clear();
}

export function setMemoryAuthToken(token: string | null) {
  if (memoryAuthToken !== token) {
    cacheGeneration += 1;
    responseCache.clear();
    inFlightRequests.clear();
  }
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

function isCacheableGetPath(path: string): boolean {
  const clean = path.split('?')[0];
  if (
    clean.startsWith('/auth/') ||
    clean.startsWith('/health') ||
    clean === '/bootstrap' ||
    clean === '/audit-logs/integrity' ||
    clean === '/admin/audit/integrity'
  ) {
    return false;
  }
  return true;
}

function isReadOnlyPreReviewPost(path: string, method: string, body: unknown): boolean {
  if (method !== 'POST' || path.split('?')[0] !== '/approval-agent/pre-review') {
    return false;
  }
  if (!body || typeof body !== 'object') return false;
  const obj = body as { useAi?: unknown; persistHits?: unknown };
  return obj.useAi === false && obj.persistHits === false;
}

export async function apiRequest<T>(
  path: string,
  options?: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    headers?: Record<string, string>;
    skipCache?: boolean;
  }
): Promise<T> {
  const method = options?.method || 'GET';
  const requestToken = memoryAuthToken;
  const readOnlyPreReview = isReadOnlyPreReviewPost(path, method, options?.body);
  const isMutating = method !== 'GET' && !readOnlyPreReview;
  const canCache =
    !options?.skipCache &&
    !options?.headers?.Authorization &&
    ((method === 'GET' && isCacheableGetPath(path)) || readOnlyPreReview);
  const cacheTtlMs = readOnlyPreReview ? READONLY_PREREVIEW_TTL_MS : DEFAULT_GET_CACHE_TTL_MS;
  const cacheKey = canCache ? `${requestToken || ''}::${method}::${path}` : null;

  if (cacheKey) {
    const cached = responseCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return clonePayload(cached.data) as T;
    }
    const existing = inFlightRequests.get(cacheKey);
    if (existing) {
      return existing.then((res) => clonePayload(res) as T);
    }
  } else if (isMutating) {
    // Advance generation and drop cached & in-flight pre-mutation reads immediately (fixes I2a)
    invalidateApiCache();
  }

  const genAtStart = cacheGeneration;

  const executeFetch = async (): Promise<T> => {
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
      method,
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
          invalidateApiCache();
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

    if (cacheKey && memoryAuthToken === requestToken && genAtStart === cacheGeneration) {
      responseCache.set(cacheKey, {
        data: clonePayload(parsed),
        expiresAt: Date.now() + cacheTtlMs,
      });
    } else if (isMutating) {
      // Advance generation again after mutation commits so any concurrent read started mid-write cannot populate cache
      invalidateApiCache();
    }

    return clonePayload(parsed) as unknown as T;
  };

  if (cacheKey) {
    const promise = executeFetch().finally(() => {
      if (inFlightRequests.get(cacheKey) === promise) {
        inFlightRequests.delete(cacheKey);
      }
    });
    inFlightRequests.set(cacheKey, promise);
    return promise.then((res) => clonePayload(res) as T);
  }

  return executeFetch();
}

export function prefetchApiGet(path: string): void {
  if (!memoryAuthToken || !isCacheableGetPath(path)) return;
  const cacheKey = `${memoryAuthToken}::GET::${path}`;
  const cached = responseCache.get(cacheKey);
  if ((cached && cached.expiresAt > Date.now()) || inFlightRequests.has(cacheKey)) {
    return;
  }
  void apiRequest(path).catch(() => {
    // Silent background prefetch
  });
}
