let memoryAuthToken: string | null = null;
let onUnauthorizedHandler: ((message: string) => void) | null = null;
const unauthorizedListeners = new Set<(message: string) => void>();

interface CacheEntry { data: unknown; expiresAt: number; }
interface EtagEntry { etag: string; data: unknown; }

const responseCache = new Map<string, CacheEntry>();
const etagCache = new Map<string, EtagEntry>();
const inFlightRequests = new Map<string, Promise<unknown>>();
let cacheGeneration = 0;
let authSessionGeneration = 0;

const DEFAULT_GET_CACHE_TTL_MS = 60_000;
const READONLY_PREREVIEW_TTL_MS = 45_000;
const MAX_ETAG_CACHE_ENTRIES = 96;
const UNAUTH_ENDPOINTS = new Set(['/auth/login', '/auth/claim-admin', '/auth/status', '/auth/session', '/auth/logout']);

function clonePayload<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  return typeof structuredClone === 'function' ? structuredClone(value) : (JSON.parse(JSON.stringify(value)) as T);
}

export const getApiCacheGeneration = (): number => cacheGeneration;

export function invalidateApiCache(opts?: { clearEtags?: boolean }) {
  cacheGeneration += 1;
  responseCache.clear();
  inFlightRequests.clear();
  if (opts?.clearEtags) {
    etagCache.clear();
  }
}

export function setMemoryAuthToken(token: string | null) {
  if (memoryAuthToken !== token) invalidateApiCache({ clearEtags: true });
  memoryAuthToken = token;
  authSessionGeneration += 1;
}

export const getMemoryAuthToken = (): string | null => memoryAuthToken;
export function setOnUnauthorizedHandler(handler: ((message: string) => void) | null) { onUnauthorizedHandler = handler; }

export function subscribeUnauthorized(handler: (message: string) => void): () => void {
  unauthorizedListeners.add(handler);
  return () => { unauthorizedListeners.delete(handler); };
}

function notifyUnauthorized(message: string) {
  if (onUnauthorizedHandler) { onUnauthorizedHandler(message); return; }
  for (const listener of unauthorizedListeners) listener(message);
}

export class ApiRequestError extends Error {
  public readonly status: number;
  public readonly payload: Record<string, unknown>;
  public readonly sessionInvalidated: boolean;

  constructor(message: string, status: number, payload: Record<string, unknown> = {}, sessionInvalidated = false) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.payload = payload;
    this.sessionInvalidated = sessionInvalidated;
  }
}

export const isSessionUnauthorizedError = (err: unknown): boolean =>
  err instanceof ApiRequestError && err.status === 401 && err.sessionInvalidated;

function isCacheableGetPath(path: string): boolean {
  const clean = path.split('?')[0];
  return !(
    clean.startsWith('/auth/') || clean.startsWith('/health') || clean === '/bootstrap' ||
    clean === '/audit-logs/integrity' || clean === '/admin/audit/integrity'
  );
}

function isEtagEligibleGetPath(path: string): boolean {
  const clean = path.split('?')[0];
  return !(
    clean.startsWith('/auth/') || clean.startsWith('/health') ||
    clean === '/audit-logs/integrity' || clean === '/admin/audit/integrity'
  );
}

function isReadOnlyPreReviewPost(path: string, method: string, body: unknown): boolean {
  if (method !== 'POST' || path.split('?')[0] !== '/approval-agent/pre-review' || !body || typeof body !== 'object') return false;
  const obj = body as { useAi?: unknown; persistHits?: unknown };
  return obj.useAi === false && obj.persistHits === false;
}

/**
 * Synchronously peeks a fresh cached API response for instant 0ms initial render without loading flashes.
 * Strictly token-scoped and returns a cloned copy (preserving I1 & I2b).
 */
export function peekApiCache<T>(
  path: string,
  options?: { method?: 'GET' | 'POST'; body?: unknown }
): T | null {
  const method = options?.method || 'GET';
  const requestToken = memoryAuthToken;
  const readOnlyPreReview = isReadOnlyPreReviewPost(path, method, options?.body);
  const canCache = (method === 'GET' && isCacheableGetPath(path)) || readOnlyPreReview;
  if (!canCache) return null;
  const cacheKey = `${requestToken || ''}::${method}::${path}`;
  const cached = responseCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return clonePayload(cached.data) as T;
  }
  return null;
}

export async function apiRequest<T>(
  path: string,
  options?: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    headers?: Record<string, string>;
    skipCache?: boolean;
    signal?: AbortSignal;
    requireJsonBody?: boolean;
  }
): Promise<T> {
  const method = options?.method || 'GET';
  const requestToken = memoryAuthToken;
  const readOnlyPreReview = isReadOnlyPreReviewPost(path, method, options?.body);
  const isMutating = method !== 'GET' && !readOnlyPreReview;
  const canCache = !options?.skipCache && !options?.headers?.Authorization && ((method === 'GET' && isCacheableGetPath(path)) || readOnlyPreReview);
  const canUseEtag = !options?.skipCache && method === 'GET' && !options?.headers?.Authorization && isEtagEligibleGetPath(path);
  const cacheTtlMs = readOnlyPreReview ? READONLY_PREREVIEW_TTL_MS : DEFAULT_GET_CACHE_TTL_MS;
  const cacheKey = canCache ? `${requestToken || ''}::${method}::${path}` : null;
  const etagKey = canUseEtag ? `${requestToken || ''}::GET::${path}` : null;

  if (cacheKey) {
    const cached = responseCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return clonePayload(cached.data) as T;
    const existing = inFlightRequests.get(cacheKey);
    if (existing) return existing.then((res) => clonePayload(res) as T);
  } else if (isMutating) {
    invalidateApiCache();
  }

  const genAtStart = cacheGeneration;
  const sessionGenAtStart = authSessionGeneration;
  const executeFetch = async (): Promise<T> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'HAFlow',
      'X-HAFlow-Proxy-Safe-Errors': '1',
      ...(options?.headers || {}),
    };
    if (requestToken && !headers.Authorization) headers.Authorization = `Bearer ${requestToken}`;

    const cachedEtagEntry = etagKey ? etagCache.get(etagKey) : undefined;
    if (cachedEtagEntry && !headers['If-None-Match']) {
      headers['If-None-Match'] = cachedEtagEntry.etag;
    }

    const resp = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers,
      signal: options?.signal,
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    if (resp.status === 304 && cachedEtagEntry) {
      if (cacheKey && memoryAuthToken === requestToken && genAtStart === cacheGeneration) {
        responseCache.set(cacheKey, { data: clonePayload(cachedEtagEntry.data), expiresAt: Date.now() + cacheTtlMs });
      }
      return clonePayload(cachedEtagEntry.data) as T;
    }

    const text = await resp.text();
    let parsed: Record<string, unknown> = {};
    let jsonParseFailed = false;
    if (text) {
      try { parsed = JSON.parse(text) as Record<string, unknown>; }
      catch { jsonParseFailed = true; parsed = { error: text }; }
    }

    const originalStatusHeader = resp.headers?.get?.('X-HAFlow-Original-Status');
    const effectiveStatus = originalStatusHeader && /^\d{3}$/.test(originalStatusHeader) ? Number(originalStatusHeader) : resp.status;

    if (!resp.ok) {
      const errMsg = typeof parsed.error === 'string' ? parsed.error : `请求失败 (HTTP ${effectiveStatus})`;
      const normalizedPath = path.split('?')[0];
      const errorCode = typeof parsed.code === 'string' ? parsed.code : undefined;
      const isNonSession401 =
        errorCode === 'WEBHOOK_SIGNATURE_INVALID' ||
        (normalizedPath === '/auth/change-password' && errorCode !== 'UNAUTHORIZED');

      let sessionInvalidated = false;
      if (effectiveStatus === 401 && !UNAUTH_ENDPOINTS.has(normalizedPath) && !isNonSession401) {
        const isSameAuthSession =
          sessionGenAtStart === authSessionGeneration && memoryAuthToken === requestToken;
        if (isSameAuthSession) {
          sessionInvalidated = true;
          memoryAuthToken = null;
          invalidateApiCache({ clearEtags: true });
          notifyUnauthorized(errMsg);
        }
      }
      throw new ApiRequestError(errMsg, effectiveStatus, parsed, sessionInvalidated);
    }

    if (options?.requireJsonBody && (resp.status === 204 || !text.trim())) {
      throw new ApiRequestError(
        `接口返回空响应（HTTP ${effectiveStatus}），缺少有效回执`,
        effectiveStatus,
        { code: 'EMPTY_RESPONSE' },
        false
      );
    }

    if (jsonParseFailed) {
      throw new ApiRequestError('接口返回了非 JSON 响应，请刷新页面或确认服务端已更新后重试', effectiveStatus, parsed, false);
    }

    const respEtag = resp.headers?.get?.('ETag');
    if (etagKey && respEtag && memoryAuthToken === requestToken) {
      if (etagCache.size >= MAX_ETAG_CACHE_ENTRIES) etagCache.clear();
      etagCache.set(etagKey, { etag: respEtag, data: clonePayload(parsed) });
    }

    if (cacheKey && memoryAuthToken === requestToken && genAtStart === cacheGeneration) {
      responseCache.set(cacheKey, { data: clonePayload(parsed), expiresAt: Date.now() + cacheTtlMs });
    } else if (isMutating) {
      invalidateApiCache();
    }
    return clonePayload(parsed) as unknown as T;
  };

  if (cacheKey) {
    const promise = executeFetch().finally(() => {
      if (inFlightRequests.get(cacheKey) === promise) inFlightRequests.delete(cacheKey);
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
  if ((cached && cached.expiresAt > Date.now()) || inFlightRequests.has(cacheKey)) return;
  void apiRequest(path).catch(() => {});
}

export function prefetchReadOnlyPreReview(): void {
  if (!memoryAuthToken) return;
  const cacheKey = `${memoryAuthToken}::POST::/approval-agent/pre-review`;
  const cached = responseCache.get(cacheKey);
  if ((cached && cached.expiresAt > Date.now()) || inFlightRequests.has(cacheKey)) return;
  void apiRequest('/approval-agent/pre-review', {
    method: 'POST',
    body: { useAi: false, persistHits: false },
  }).catch(() => {});
}
