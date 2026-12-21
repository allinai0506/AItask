import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { acceptsGzipEncoding } from '../server/app';
import {
  UnsafeConditionExpressionError,
  evaluateDagConditionExpression,
  validateConditionExpressionSafety,
} from '../server/agents/dagConditionParser';
import {
  extractAmountInWan,
  normalizeRuleConditions,
} from '../server/agents/personalApprovalAgent';
import {
  BUILTIN_SAFE_INTERNAL_TOOLS,
  isForbiddenArbitraryCommandTool,
} from '../server/agents/toolExecutor';
import { evaluateOutboundUrlPolicy } from '../server/connectors/urlPolicy';
import { HAFlowDatabase } from '../server/db/database';
import { ALL_PERMISSION_ACTIONS } from '../server/security/auditAndRbac';
import { sanitizeDocumentFileName } from '../server/skills/documentParser';
import {
  isValidIsoDate,
  normalizeSevenElementsDraft,
  validateSevenElements,
} from '../server/skills/sevenElements';
import { hasValidSessionState } from '../src/App';
import {
  apiRequest,
  getApiCacheGeneration,
  getMemoryAuthToken,
  invalidateApiCache,
  isSessionUnauthorizedError,
  setMemoryAuthToken,
  setOnUnauthorizedHandler,
} from '../src/services/apiClient';
import { useAppStore } from '../src/store/useAppStore';
import { NavModule, Priority, Project, Role, User, WorkItem } from '../src/types/domain';
import { MODULE_API_PREFETCH, resolveAllowedPrefetchPaths } from '../src/utils/modulePreload';
import { shouldRefreshOnReactivation } from '../src/utils/moduleVisibility';

const ALL_NAV_MODULES: NavModule[] = [
  'dashboard',
  'inbox',
  'discovery',
  'projects',
  'workitems',
  'agents',
  'risks',
  'analytics',
  'integrations',
  'organization',
  'knowledge',
  'docstudio',
  'goalagent',
  'approvalagent',
  'admincenter',
];

const SAMPLE_ROLE: Role = {
  id: 'role-exec',
  name: '企业高管',
  code: 'EXECUTIVE',
  permissions: ['workitem:read', 'org:manage'],
  canApproveHighRiskAgent: true,
  canApproveDiscovery: true,
  description: 'Executive role',
  dataScope: 'enterprise',
};

const SAMPLE_USERS: User[] = [
  {
    id: 'u-active-1',
    name: '张工',
    email: 'zhang@example.com',
    title: '研发经理',
    departmentId: 'dept-1',
    roleId: 'role-exec',
    initials: 'ZG',
    avatarColor: '#21569E',
    weeklyCapacityPoints: 40,
    active: true,
  },
  {
    id: 'u-inactive-1',
    name: '离职成员',
    email: 'left@example.com',
    title: '工程师',
    departmentId: 'dept-1',
    roleId: 'role-exec',
    initials: 'LZ',
    avatarColor: '#64748B',
    weeklyCapacityPoints: 0,
    active: false,
  },
];

const SAMPLE_PROJECTS: Project[] = [
  {
    id: 'PRJ-PROP-1',
    name: '光伏并网专项',
    code: 'PV-01',
    objective: '完成二期并网验收',
    departmentId: 'dept-1',
    ownerId: 'u-active-1',
    memberIds: ['u-active-1'],
    status: '进行中',
    priority: 'P1',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    strategicGoalId: 'SG-1',
    riskSummary: '',
    deliverables: [],
  },
];

function makeBootstrapBody(orgName: string) {
  return {
    organization: { id: 'org-1', name: orgName, code: 'ORG', industry: 'Tech', strategicGoals: [] },
    departments: [],
    roles: [SAMPLE_ROLE],
    users: [SAMPLE_USERS[0]],
    agents: [],
    sources: [],
    signals: [],
    workItems: [],
    projects: [],
    projectMembers: [],
    dependencies: [],
    executions: [],
    evidence: [],
    approvals: [],
    events: [],
    metricDefinitions: [],
    discoveries: [],
    riskAlerts: [],
    workflows: [],
    workflowRuns: [],
    transactions: [],
    llmStatus: { provider: 'gemini', model: 'm', configured: false, privateMode: false, message: 'unset' },
    currentUser: SAMPLE_USERS[0],
    currentRole: SAMPLE_ROLE,
    permissions: ['workitem:read'],
  };
}

function makeMinimalWorkItem(effortPoints: number, priority: Priority): WorkItem {
  return {
    id: 'WI-PROP-1',
    title: '属性测试任务',
    description: '用于验证条件表达式求值一致性的任务',
    sourceSystem: '人工提交',
    sourceExternalId: 'EXT-PROP-1',
    objective: '验证条件表达式求值一致性',
    ownerId: 'u-active-1',
    assigneeType: 'human',
    assigneeId: 'u-active-1',
    departmentId: 'dept-1',
    projectId: 'PRJ-PROP-1',
    startDate: '2026-06-01',
    dueDate: '2026-06-30',
    priority,
    status: '进行中',
    acceptanceCriteria: '全部测试用例通过',
    effortPoints,
    complexity: '中',
    businessValueCategory: '研发效能',
    requiredSkills: [],
    subtasks: [],
    comments: [],
    attachments: [],
    evidenceIds: [],
    lastUpdatedAt: '2026-06-01 09:00:00',
  };
}

function makeTempDbPath(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  return path.join(dir, 'haflow.sqlite');
}

describe('Property-Based Bug Regression Suite (fast-check)', () => {
  // ============================================================================
  // P1 (I2a): Read-Write-Read Stale Cache Poisoning under arbitrary interleavings
  // ============================================================================
  it('P1 [I2a]: arbitrary interleaved GET/mutation schedules never poison apiClient cache with pre-mutation reads', async () => {
    const originalFetch = globalThis.fetch;
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom('/knowledge/rules', '/doc-studio/reviews', '/goal-agent/missions', '/connectors/catalog'),
          fc.array(
            fc.constantFrom('start_get', 'settle_oldest_get', 'settle_newest_get', 'mutate'),
            { minLength: 4, maxLength: 18 }
          ),
          fc.constantFrom<'POST' | 'PUT' | 'PATCH' | 'DELETE'>('POST', 'PUT', 'PATCH', 'DELETE'),
          async (endpoint, ops, mutateMethod) => {
            setMemoryAuthToken('prop-tok-i2a');
            invalidateApiCache();

            let serverVersion = 0;
            const pendingGets: Array<{ snapshotVersion: number; resolve: (r: Response) => void }> = [];

            globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
              const method = (init?.method || 'GET').toUpperCase();
              if (method === 'GET') {
                const capturedVersion = serverVersion;
                return new Promise<Response>((resolve) => {
                  pendingGets.push({ snapshotVersion: capturedVersion, resolve });
                });
              }
              serverVersion += 1;
              return new Response(JSON.stringify({ ok: true, version: serverVersion }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              });
            }) as typeof fetch;

            const inFlightPromises: Array<Promise<{ version: number }>> = [];

            for (const op of ops) {
              if (op === 'start_get') {
                const genBefore = getApiCacheGeneration();
                const p = apiRequest<{ version: number }>(endpoint);
                inFlightPromises.push(p);
                // If it didn't hit cache, yield one microtask so fetch registers in pendingGets
                if (getApiCacheGeneration() === genBefore) {
                  await Promise.resolve();
                }
              } else if (op === 'settle_oldest_get' && pendingGets.length > 0) {
                const item = pendingGets.shift()!;
                item.resolve(
                  new Response(JSON.stringify({ version: item.snapshotVersion }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                  })
                );
                await Promise.resolve();
              } else if (op === 'settle_newest_get' && pendingGets.length > 0) {
                const item = pendingGets.pop()!;
                item.resolve(
                  new Response(JSON.stringify({ version: item.snapshotVersion }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                  })
                );
                await Promise.resolve();
              } else if (op === 'mutate') {
                await apiRequest(endpoint, { method: mutateMethod, body: { delta: 1 } });
              }
            }

            // Drain any remaining delayed pre-mutation GETs AFTER all mutations have settled
            while (pendingGets.length > 0) {
              const item = pendingGets.shift()!;
              item.resolve(
                new Response(JSON.stringify({ version: item.snapshotVersion }), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                })
              );
            }
            await Promise.all(inFlightPromises);

            // Now issue a fresh GET (immediately resolved by server at current serverVersion)
            globalThis.fetch = (async () =>
              new Response(JSON.stringify({ version: serverVersion }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              })) as typeof fetch;

            const finalRead = await apiRequest<{ version: number }>(endpoint);
            assert.equal(
              finalRead.version,
              serverVersion,
              `Cache poisoned! Expected latest version ${serverVersion}, got stale ${finalRead.version}`
            );
          }
        ),
        { numRuns: 60 }
      );
    } finally {
      globalThis.fetch = originalFetch;
      setMemoryAuthToken(null);
      invalidateApiCache();
    }
  });

  // ============================================================================
  // P2 (I2b): Shared-Reference Cache Mutation Isolation
  // ============================================================================
  it('P2 [I2b]: arbitrary caller mutations to cached API objects never corrupt subsequent cached reads', async () => {
    const originalFetch = globalThis.fetch;
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.record({
            items: fc.array(fc.record({ id: fc.string({ minLength: 1, maxLength: 12 }), count: fc.integer() }), {
              minLength: 1,
              maxLength: 8,
            }),
            meta: fc.record({
              tag: fc.string({ maxLength: 16 }),
              nested: fc.record({ flag: fc.boolean(), score: fc.integer({ min: -100, max: 100 }) }),
            }),
          }),
          fc.string({ minLength: 1, maxLength: 10 }),
          async (serverPayload, poisonTag) => {
            setMemoryAuthToken('prop-tok-i2b');
            invalidateApiCache();

            const expectedPayload = JSON.parse(JSON.stringify(serverPayload)) as typeof serverPayload;
            let fetchCount = 0;
            globalThis.fetch = (async () => {
              fetchCount += 1;
              return new Response(JSON.stringify(expectedPayload), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              });
            }) as typeof fetch;

            const first = await apiRequest<typeof serverPayload>('/knowledge/overview');
            // Caller destructively mutates returned object in place
            first.items.push({ id: `POISON-${poisonTag}`, count: -999999 });
            first.items[0].id = 'CORRUPTED';
            first.meta.tag = 'MUTATED';
            first.meta.nested.flag = !first.meta.nested.flag;

            const second = await apiRequest<typeof serverPayload>('/knowledge/overview');
            assert.equal(fetchCount, 1, 'Second read must be served from cache');
            assert.deepEqual(second, expectedPayload, 'Cached payload must remain completely isolated from caller edits');
          }
        ),
        { numRuns: 80 }
      );
    } finally {
      globalThis.fetch = originalFetch;
      setMemoryAuthToken(null);
      invalidateApiCache();
    }
  });

  // ============================================================================
  // P3 (I1): Cross-User Session Token Cache Isolation
  // ============================================================================
  it('P3 [I1]: switching auth tokens across arbitrary sequences never leaks cached responses between users', async () => {
    const originalFetch = globalThis.fetch;
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.array(
            fc.record({
              token: fc.constantFrom('tok-alice', 'tok-bob', 'tok-carol', 'tok-dave'),
              endpoint: fc.constantFrom('/knowledge/rules', '/goal-agent/missions', '/approval-agent/profile'),
            }),
            { minLength: 2, maxLength: 15 }
          ),
          async (sequence) => {
            invalidateApiCache();
            let seqNonce = 0;
            globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
              const headers = (init?.headers || {}) as Record<string, string>;
              const auth = headers.Authorization || '';
              const ownerToken = auth.replace(/^Bearer\s+/i, '');
              seqNonce += 1;
              return new Response(JSON.stringify({ ownerToken, nonce: seqNonce }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              });
            }) as typeof fetch;

            for (const step of sequence) {
              setMemoryAuthToken(step.token);
              const res = await apiRequest<{ ownerToken: string; nonce: number }>(step.endpoint);
              assert.equal(
                res.ownerToken,
                step.token,
                `Cross-user cache leak! Active token ${step.token} received data owned by ${res.ownerToken}`
              );
            }
          }
        ),
        { numRuns: 60 }
      );
    } finally {
      globalThis.fetch = originalFetch;
      setMemoryAuthToken(null);
      invalidateApiCache();
    }
  });

  // ============================================================================
  // P4 (I3): refreshBootstrap Happens-Before Linearizability under concurrent waves
  // ============================================================================
  it('P4 [I3]: refreshBootstrap always converges to a snapshot >= the version committed before the latest caller', async () => {
    const originalFetch = globalThis.fetch;
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.integer({ min: 1, max: 4 }), { minLength: 1, maxLength: 4 }),
          async (waveCallerCounts) => {
            setMemoryAuthToken('prop-tok-i3');
            invalidateApiCache();

            let serverVersion = 0;
            let totalFetches = 0;
            const pendingReleases: Array<() => void> = [];

            globalThis.fetch = (async (input: RequestInfo | URL) => {
              assert.equal(String(input), '/api/bootstrap');
              totalFetches += 1;
              const captured = serverVersion;
              await new Promise<void>((resolve) => {
                pendingReleases.push(resolve);
              });
              return new Response(JSON.stringify(makeBootstrapBody(`SNAP_V${captured}`)), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              });
            }) as typeof fetch;

            const allPromises: Array<Promise<void>> = [];
            let settledCount = 0;
            const track = (p: Promise<void>) => {
              allPromises.push(
                p.finally(() => {
                  settledCount += 1;
                })
              );
            };
            const flushTick = () => new Promise<void>((resolve) => setImmediate(resolve));

            // Wave 0 starts first in-flight bootstrap at V0
            track(useAppStore.getState().refreshBootstrap());
            await flushTick();

            // Subsequent waves mutate serverVersion while earlier bootstrap is in flight, then spawn N callers
            for (const callers of waveCallerCounts) {
              serverVersion += 1;
              for (let c = 0; c < callers; c += 1) {
                track(useAppStore.getState().refreshBootstrap());
              }
              // Release currently blocked fetches so the coalesced trailing fetch runs next
              while (pendingReleases.length > 0) {
                pendingReleases.shift()!();
              }
              await flushTick();
            }

            // Drain any remaining trailing fetch until all refreshBootstrap callers have settled
            for (let guard = 0; guard < 50 && settledCount < allPromises.length; guard += 1) {
              while (pendingReleases.length > 0) {
                pendingReleases.shift()!();
              }
              await flushTick();
            }

            await Promise.all(allPromises);

            const finalOrg = useAppStore.getState().organization.name;
            const match = /^SNAP_V(\d+)$/.exec(finalOrg);
            assert.ok(match, `Unexpected org name: ${finalOrg}`);
            const observedVersion = Number(match[1]);
            assert.equal(
              observedVersion,
              serverVersion,
              `Happens-Before violated: expected SNAP_V${serverVersion}, got ${finalOrg}`
            );
            assert.ok(
              totalFetches <= 1 + waveCallerCounts.length,
              `Expected coalesced fetches <= ${1 + waveCallerCounts.length}, got ${totalFetches}`
            );
          }
        ),
        { numRuns: 30 }
      );
    } finally {
      globalThis.fetch = originalFetch;
      setMemoryAuthToken(null);
      invalidateApiCache();
    }
  });

  // ============================================================================
  // P5 (I4a): Keep-Alive Module Reactivation Freshness Predicate
  // ============================================================================
  it('P5 [I4a]: shouldRefreshOnReactivation triggers iff hidden->active transition coincides with generation or domain drift', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.nat({ max: 100 }),
        fc.nat({ max: 100 }),
        fc.option(fc.string({ maxLength: 12 }), { nil: undefined }),
        fc.option(fc.string({ maxLength: 12 }), { nil: undefined }),
        (wasActive, isActive, lastSeenGen, currentGen, lastSeenExtra, currentExtra) => {
          const actual = shouldRefreshOnReactivation({
            wasActive,
            isActive,
            lastSeenGen,
            currentGen,
            lastSeenExtra,
            currentExtra,
          });
          const expected =
            !wasActive && isActive && (currentGen !== lastSeenGen || currentExtra !== lastSeenExtra);
          assert.equal(actual, expected);
        }
      ),
      { numRuns: 300 }
    );
  });

  // ============================================================================
  // P6 (I5): Audit Log Integrity Cache vs Force-Recompute Oracle under arbitrary external tampering
  // ============================================================================
  it('P6 [I5]: verifyAuditLogIntegrity cache always matches forceRecompute under arbitrary non-tail tampering and trigger drops', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 6 }),
        fc.integer({ min: 0, max: 5 }),
        fc.constantFrom<'tamper_keep_trigger' | 'tamper_drop_trigger' | 'drop_delete_trigger' | 'clean'>(
          'tamper_keep_trigger',
          'tamper_drop_trigger',
          'drop_delete_trigger',
          'clean'
        ),
        fc.string({ minLength: 1, maxLength: 24 }),
        (rowCount, rawIdx, scenario, tamperedText) => {
          const dbPath = makeTempDbPath('haflow-prop-i5');
          const db = new HAFlowDatabase(dbPath);
          try {
            const ids: string[] = [];
            for (let i = 0; i < rowCount; i += 1) {
              const id = `AUD-PROP-${i}`;
              ids.push(id);
              db.insertAuditLog({
                id,
                timestamp: `2026-12-03 10:0${i}:00`,
                actorType: 'human',
                actorId: 'u-exec',
                actorName: 'Exec',
                category: '权限变更',
                entityType: 'System',
                entityId: `SYS-${i}`,
                action: `ACT_${i}`,
                result: '成功',
                detail: `original-${i}`,
              });
            }

            // Warm cache
            const warm = db.verifyAuditLogIntegrity();
            assert.equal(warm.chainValid, true);
            assert.equal(warm.appendOnlyProtected, true);

            const targetId = ids[rawIdx % ids.length];
            const safeTamper = `TAMPERED-${tamperedText}`;

            if (scenario === 'tamper_keep_trigger' || scenario === 'tamper_drop_trigger') {
              const ext = new DatabaseSync(dbPath);
              try {
                const trigRow = ext
                  .prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_audit_logs_prevent_update'")
                  .get() as { sql: string };
                ext.exec('DROP TRIGGER trg_audit_logs_prevent_update;');
                ext.prepare('UPDATE audit_logs SET detail = ? WHERE id = ?').run(safeTamper, targetId);
                if (scenario === 'tamper_keep_trigger') {
                  ext.exec(trigRow.sql);
                }
              } finally {
                ext.close();
              }
            } else if (scenario === 'drop_delete_trigger') {
              db.db.exec('DROP TRIGGER trg_audit_logs_prevent_delete;');
            }

            // Oracle Equivalence: cached path MUST equal forceRecompute path!
            const cachedResult = db.verifyAuditLogIntegrity();
            const oracleResult = db.verifyAuditLogIntegrity({ forceRecompute: true });

            assert.equal(cachedResult.chainValid, oracleResult.chainValid);
            assert.equal(cachedResult.appendOnlyProtected, oracleResult.appendOnlyProtected);
            assert.deepEqual(cachedResult.brokenIds, oracleResult.brokenIds);

            if (scenario === 'tamper_keep_trigger' || scenario === 'tamper_drop_trigger') {
              assert.equal(cachedResult.chainValid, false);
              assert.ok(cachedResult.brokenIds.includes(targetId));
            }
            if (scenario === 'drop_delete_trigger' || scenario === 'tamper_drop_trigger') {
              assert.equal(cachedResult.appendOnlyProtected, false);
            }
          } finally {
            db.close();
            fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
          }
        }
      ),
      { numRuns: 12 }
    );
  });

  // ============================================================================
  // P7 (I6b): RFC 9110 Accept-Encoding Content Negotiation
  // ============================================================================
  it('P7 [I6b]: acceptsGzipEncoding strictly obeys RFC 9110 quality values including q=0 refusal over wildcards', () => {
    const otherCodingArb = fc.constantFrom('br', 'deflate', 'zstd', 'identity');
    const qZeroArb = fc.constantFrom('0', '0.0', '0.00', '0.000');
    const qPosArb = fc.constantFrom('0.1', '0.5', '0.999', '1', '1.0', '1.000');
    const gzipTokenArb = fc.constantFrom('gzip', 'GZIP', 'Gzip', 'x-gzip', 'X-GZIP');

    // Sub-property A: Explicit gzip;q=0 (with optional other codings and wildcard *) MUST return false
    fc.assert(
      fc.property(
        fc.array(otherCodingArb, { maxLength: 4 }),
        gzipTokenArb,
        qZeroArb,
        fc.boolean(),
        (others, gzipTok, qZero, includeWildcard) => {
          const parts = [...others, `${gzipTok} ; q = ${qZero}`];
          if (includeWildcard) parts.push('*;q=1');
          assert.equal(acceptsGzipEncoding(parts.join(', ')), false);
        }
      ),
      { numRuns: 200 }
    );

    // Sub-property B: Explicit gzip with positive q (or omitted q -> default 1) MUST return true
    fc.assert(
      fc.property(
        fc.array(otherCodingArb, { maxLength: 4 }),
        gzipTokenArb,
        fc.option(qPosArb, { nil: undefined }),
        (others, gzipTok, qPos) => {
          const token = qPos ? `${gzipTok};q=${qPos}` : gzipTok;
          const parts = [...others, token];
          assert.equal(acceptsGzipEncoding(parts.join(', ')), true);
        }
      ),
      { numRuns: 200 }
    );

    // Sub-property C: Wildcard without explicit gzip obeys wildcard q > 0
    fc.assert(
      fc.property(
        fc.array(otherCodingArb, { maxLength: 3 }),
        fc.boolean(),
        qPosArb,
        qZeroArb,
        (others, allowWildcard, qPos, qZero) => {
          const star = allowWildcard ? `*;q=${qPos}` : `*;q=${qZero}`;
          const parts = [...others, star];
          assert.equal(acceptsGzipEncoding(parts.join(', ')), allowWildcard);
        }
      ),
      { numRuns: 150 }
    );
  });

  // ============================================================================
  // P8 (I8): RBAC-Gated Prefetch Soundness & Completeness
  // ============================================================================
  it('P8 [I8]: resolveAllowedPrefetchPaths never returns any RBAC-restricted path unless the user holds its permission', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_NAV_MODULES),
        fc.subarray(ALL_PERMISSION_ACTIONS),
        (mod, perms) => {
          const allowed = resolveAllowedPrefetchPaths(mod, perms);
          const specs = MODULE_API_PREFETCH[mod] || [];
          const permSet = new Set<string>(perms);

          const expected = specs
            .filter((s) => !s.requiredPermission || permSet.has(s.requiredPermission))
            .map((s) => s.path);

          assert.deepEqual(allowed, expected);

          // Explicit soundness invariant: no returned path may require an unheld permission
          for (const p of allowed) {
            const spec = specs.find((s) => s.path === p);
            assert.ok(spec, `Unknown path ${p} returned for module ${mod}`);
            if (spec.requiredPermission) {
              assert.ok(
                permSet.has(spec.requiredPermission),
                `Unauthorized prefetch leak: ${p} requires ${spec.requiredPermission}`
              );
            }
          }
        }
      ),
      { numRuns: 250 }
    );
  });

  // ============================================================================
  // P9 (I7): Fail-Closed Session Gate Invariant
  // ============================================================================
  it('P9 [I7]: hasValidSessionState returns true iff all four auth fields are simultaneously valid', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.oneof(fc.constant(''), fc.string({ minLength: 1, maxLength: 20 })),
        fc.option(fc.constant(SAMPLE_ROLE), { nil: null }),
        fc.option(fc.oneof(fc.constant(''), fc.string({ minLength: 1, maxLength: 32 })), { nil: null }),
        (isAuthenticated, currentUserId, currentRole, authToken) => {
          const valid = hasValidSessionState({
            isAuthenticated,
            currentUserId,
            currentRole,
            authToken,
          });
          const expected =
            isAuthenticated &&
            currentUserId.length > 0 &&
            currentRole !== null &&
            authToken !== null &&
            authToken.length > 0;
          assert.equal(valid, expected);
        }
      ),
      { numRuns: 300 }
    );
  });

  // ============================================================================
  // P10: Frontend 401 Anti-Drift & Non-Session 401 Classification
  // ============================================================================
  it('P10: apiClient never logs out active sessions on non-session 401s or stale-token 401s', async () => {
    const originalFetch = globalThis.fetch;
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom<'non_session_webhook' | 'non_session_changepwd' | 'unauth_endpoint' | 'stale_token_401' | 'real_session_401'>(
            'non_session_webhook',
            'non_session_changepwd',
            'unauth_endpoint',
            'stale_token_401',
            'real_session_401'
          ),
          fc.string({ minLength: 6, maxLength: 16 }),
          async (kind, suffix) => {
            let unauthorizedFired = 0;
            setOnUnauthorizedHandler(() => {
              unauthorizedFired += 1;
            });
            const tokA = `tok-A-${suffix}`;
            const tokB = `tok-B-${suffix}`;
            setMemoryAuthToken(tokA);
            invalidateApiCache();

            if (kind === 'non_session_webhook') {
              globalThis.fetch = (async () =>
                new Response(JSON.stringify({ error: 'bad sig', code: 'WEBHOOK_SIGNATURE_INVALID' }), {
                  status: 401,
                  headers: { 'Content-Type': 'application/json' },
                })) as typeof fetch;
              await assert.rejects(
                () => apiRequest('/connectors/feishu/webhook', { method: 'POST', body: {} }),
                (err: unknown) => !isSessionUnauthorizedError(err)
              );
              assert.equal(getMemoryAuthToken(), tokA);
              assert.equal(unauthorizedFired, 0);
            } else if (kind === 'non_session_changepwd') {
              globalThis.fetch = (async () =>
                new Response(JSON.stringify({ error: '旧密码错误' }), {
                  status: 401,
                  headers: { 'Content-Type': 'application/json' },
                })) as typeof fetch;
              await assert.rejects(
                () => apiRequest('/auth/change-password', { method: 'POST', body: {} }),
                (err: unknown) => !isSessionUnauthorizedError(err)
              );
              assert.equal(getMemoryAuthToken(), tokA);
              assert.equal(unauthorizedFired, 0);
            } else if (kind === 'unauth_endpoint') {
              globalThis.fetch = (async () =>
                new Response(JSON.stringify({ error: 'login failed', code: 'UNAUTHORIZED' }), {
                  status: 401,
                  headers: { 'Content-Type': 'application/json' },
                })) as typeof fetch;
              await assert.rejects(
                () => apiRequest('/auth/login', { method: 'POST', body: {} }),
                (err: unknown) => !isSessionUnauthorizedError(err)
              );
              assert.equal(getMemoryAuthToken(), tokA);
              assert.equal(unauthorizedFired, 0);
            } else if (kind === 'stale_token_401') {
              let resolveOld!: (r: Response) => void;
              globalThis.fetch = (async () =>
                new Promise<Response>((resolve) => {
                  resolveOld = resolve;
                })) as typeof fetch;
              const p = apiRequest('/work-items', { skipCache: true });
              await Promise.resolve();
              // Switch to a brand-new user session tokB before tokA's request returns 401
              setMemoryAuthToken(tokB);
              resolveOld(
                new Response(JSON.stringify({ error: 'expired', code: 'UNAUTHORIZED' }), {
                  status: 401,
                  headers: { 'Content-Type': 'application/json' },
                })
              );
              await assert.rejects(() => p);
              assert.equal(getMemoryAuthToken(), tokB, 'Stale 401 must never clear newer session token');
              assert.equal(unauthorizedFired, 0, 'Stale 401 must never trigger logout handler');
            } else {
              globalThis.fetch = (async () =>
                new Response(JSON.stringify({ error: 'expired', code: 'UNAUTHORIZED' }), {
                  status: 401,
                  headers: { 'Content-Type': 'application/json' },
                })) as typeof fetch;
              await assert.rejects(
                () => apiRequest('/work-items', { skipCache: true }),
                (err: unknown) => isSessionUnauthorizedError(err)
              );
              assert.equal(getMemoryAuthToken(), null);
              assert.equal(unauthorizedFired, 1);
            }
          }
        ),
        { numRuns: 50 }
      );
    } finally {
      globalThis.fetch = originalFetch;
      setOnUnauthorizedHandler(null);
      setMemoryAuthToken(null);
      invalidateApiCache();
    }
  });

  // ============================================================================
  // P11: Strict Seven-Elements Gate & Calendar Date Validation (Zero Silent Defaults)
  // ============================================================================
  it('P11: validateSevenElements & isValidIsoDate reject invalid dates, reversed ranges, placeholders, and missing fields without fabricating defaults', () => {
    // Sub-property A: Gregorian calendar correctness for isValidIsoDate
    fc.assert(
      fc.property(
        fc.integer({ min: 1990, max: 2050 }),
        fc.integer({ min: 0, max: 15 }),
        fc.integer({ min: 0, max: 35 }),
        (y, m, d) => {
          const iso = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
          const dt = new Date(Date.UTC(y, m - 1, d));
          const actuallyValid =
            m >= 1 &&
            m <= 12 &&
            d >= 1 &&
            dt.getUTCFullYear() === y &&
            dt.getUTCMonth() + 1 === m &&
            dt.getUTCDate() === d;
          assert.equal(isValidIsoDate(iso), actuallyValid);
        }
      ),
      { numRuns: 300 }
    );

    // Sub-property B: Corrupting ANY of the 7 elements MUST fail validateSevenElements & never fabricate defaults in normalizeSevenElementsDraft
    const uncertainTokens = ['待定', '待确认', '未知', '不确定', 'TBD', 'TODO', '暂定', '未明确', '待补充', '??'];
    fc.assert(
      fc.property(
        fc.constantFrom<
          | 'blank_objective'
          | 'uncertain_objective'
          | 'short_objective'
          | 'inactive_owner'
          | 'unknown_owner'
          | 'reversed_dates'
          | 'bad_priority'
          | 'blank_criteria'
          | 'unknown_project'
          | 'all_valid'
        >(
          'blank_objective',
          'uncertain_objective',
          'short_objective',
          'inactive_owner',
          'unknown_owner',
          'reversed_dates',
          'bad_priority',
          'blank_criteria',
          'unknown_project',
          'all_valid'
        ),
        fc.constantFrom(...uncertainTokens),
        fc.constantFrom<Priority>('P0', 'P1', 'P2', 'P3'),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 8 }),
        (mutation, uncertain, priority, dayA, deltaDays) => {
          const d1 = `2026-07-${String(dayA).padStart(2, '0')}`;
          const d2 = `2026-07-${String(dayA + deltaDays).padStart(2, '0')}`;
          const draft = {
            objective: '完成电站二期逆变器并网调试',
            ownerId: 'u-active-1',
            startDate: d1,
            dueDate: d2,
            priority: priority as string,
            acceptanceCriteria: '通过电网公司正式并网验收单',
            projectId: 'PRJ-PROP-1',
          };

          if (mutation === 'blank_objective') draft.objective = '   ';
          if (mutation === 'uncertain_objective') draft.objective = `计划方案 ${uncertain}`;
          if (mutation === 'short_objective') draft.objective = '核对';
          if (mutation === 'inactive_owner') draft.ownerId = 'u-inactive-1';
          if (mutation === 'unknown_owner') draft.ownerId = 'u-ghost-999';
          if (mutation === 'reversed_dates') {
            draft.startDate = d2;
            draft.dueDate = d1;
          }
          if (mutation === 'bad_priority') draft.priority = 'URGENT';
          if (mutation === 'blank_criteria') draft.acceptanceCriteria = '';
          if (mutation === 'unknown_project') draft.projectId = 'PRJ-NONEXISTENT';

          const ctx = { users: SAMPLE_USERS, projects: SAMPLE_PROJECTS };
          const res = validateSevenElements(draft, ctx);
          if (mutation === 'all_valid') {
            assert.equal(res.valid, true);
          } else {
            assert.equal(res.valid, false, `Expected failure for mutation=${mutation}`);
          }

          // Anti-fabrication: normalizeSevenElementsDraft never invents missing priority/dates/owner/project
          const normalized = normalizeSevenElementsDraft(
            { objective: '', ownerId: '', startDate: '', dueDate: '', priority: 'INVALID' as Priority, acceptanceCriteria: '', projectId: null },
            ctx
          );
          assert.equal(normalized.ownerId, '');
          assert.equal(normalized.startDate, '');
          assert.equal(normalized.dueDate, '');
          assert.equal(normalized.priority, '');
          assert.equal(normalized.projectId, null);
          assert.equal(normalized.missingFields.length, 6); // all except priority which is non-empty invalid
        }
      ),
      { numRuns: 200 }
    );
  });

  // ============================================================================
  // P12: Safe DAG Condition Parser — Injection Rejection & Reference Oracle Equivalence
  // ============================================================================
  it('P12: dagConditionParser blocks all code injection / prototype pollution payloads and matches reference evaluator on valid ASTs', () => {
    const workItem = makeMinimalWorkItem(10, 'P1');

    // Sub-property A: Arbitrary injection payloads are ALWAYS rejected safely
    const poisonPayloads = [
      '__proto__',
      'constructor',
      'prototype',
      'process.exit(1)',
      'globalThis.fetch',
      'require("fs")',
      'eval("1+1")',
      'Function("return 1")()',
      'workItem.priority = P0',
      'workItem.priority == P0; process.exit()',
      'workItem.id == `${process.env}`',
      'steps.STEP1.output.constructor.prototype',
      'alert(1)',
    ];

    fc.assert(
      fc.property(
        fc.constantFrom(...poisonPayloads),
        fc.constantFrom('', 'workItem.effortPoints > 0 && ', '  '),
        (poison, prefix) => {
          const expr = `${prefix}${poison}`;
          const safety = validateConditionExpressionSafety(expr);
          assert.equal(safety.valid, false, `Unsafe payload must be rejected: ${expr}`);
          assert.throws(
            () => evaluateDagConditionExpression(expr, [], workItem, {}),
            UnsafeConditionExpressionError
          );
        }
      ),
      { numRuns: 120 }
    );

    // Sub-property B: Differential equivalence on generated numeric & boolean expressions
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 0, max: 100 }),
        fc.constantFrom<'==' | '!=' | '>' | '>=' | '<' | '<='>('==', '!=', '>', '>=', '<', '<='),
        fc.constantFrom<Priority>('P0', 'P1', 'P2', 'P3'),
        fc.constantFrom<Priority>('P0', 'P1', 'P2', 'P3'),
        fc.constantFrom<'&&' | '||'>('&&', '||'),
        fc.boolean(),
        (effort, threshold, op, itemPriority, targetPriority, comb, negate) => {
          const wi = makeMinimalWorkItem(effort, itemPriority);
          const coreExpr = `(workItem.effortPoints ${op} ${threshold} ${comb} workItem.priority == '${targetPriority}')`;
          const expr = negate ? `!(${coreExpr})` : coreExpr;

          const cmpOracle =
            op === '=='
              ? effort === threshold
              : op === '!='
                ? effort !== threshold
                : op === '>'
                  ? effort > threshold
                  : op === '>='
                    ? effort >= threshold
                    : op === '<'
                      ? effort < threshold
                      : effort <= threshold;
          const prioOracle = itemPriority === targetPriority;
          const combinedOracle = comb === '&&' ? cmpOracle && prioOracle : cmpOracle || prioOracle;
          const expected = negate ? !combinedOracle : combinedOracle;

          const result = evaluateDagConditionExpression(expr, [], wi, {});
          assert.equal(result.mode, 'ast');
          assert.equal(result.matched, expected, `Mismatch for expr=${expr} with effort=${effort}, prio=${itemPriority}`);
        }
      ),
      { numRuns: 250 }
    );
  });

  // ============================================================================
  // P13: Agent Tool Sandbox — Forbidden Arbitrary Command Blocking
  // ============================================================================
  it('P13: isForbiddenArbitraryCommandTool always blocks dangerous command tokens and allows built-in safe tools', () => {
    const dangerousTokens = [
      'shell',
      'bash',
      'sh',
      'zsh',
      'cmd',
      'powershell',
      'pwsh',
      'exec',
      'execsync',
      'spawn',
      'child_process',
      'eval',
      'function',
      'terminal',
      'cli',
      'sudo',
      'rm',
      'raw_sql',
      'os_system',
      'system_cmd',
    ];
    const separators = ['.', '_', ':', '/', '-'];

    fc.assert(
      fc.property(
        fc.constantFrom(...dangerousTokens),
        fc.constantFrom(...separators),
        fc.stringMatching(/^[a-z]{1,6}$/),
        fc.boolean(),
        fc.boolean(),
        (tok, sep, pad, addPrefix, upperCase) => {
          const core = upperCase ? tok.toUpperCase() : tok;
          const toolName = addPrefix ? `${pad}${sep}${core}` : `${core}${sep}${pad}`;
          assert.equal(
            isForbiddenArbitraryCommandTool(toolName),
            true,
            `Dangerous tool name must be blocked: ${toolName}`
          );
        }
      ),
      { numRuns: 200 }
    );

    for (const safeTool of BUILTIN_SAFE_INTERNAL_TOOLS) {
      assert.equal(isForbiddenArbitraryCommandTool(safeTool), false);
    }
  });

  // ============================================================================
  // P14: Outbound SSRF URL Policy — Cloud Metadata & Unlisted Private IP Protection
  // ============================================================================
  it('P14: evaluateOutboundUrlPolicy unconditionally blocks cloud metadata / non-HTTP schemes / unlisted private IPs even with wildcard allowlists', () => {
    // Sub-property A: Link-local 169.254.x.y and cloud metadata endpoints are UNCONDITIONALLY blocked regardless of allowlist
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
        fc.constantFrom('http', 'https'),
        fc.constantFrom<string[]>([], ['*'], ['*.*'], ['169.254.0.0/16'], ['169.254.169.254']),
        (c, d, scheme, allowlist) => {
          const url = `${scheme}://169.254.${c}.${d}/latest/meta-data/`;
          const res = evaluateOutboundUrlPolicy(url, allowlist);
          assert.equal(res.allowed, false, `SSRF metadata IP must NEVER be allowed: ${url}`);
          assert.equal(res.targetType, 'blocked');
        }
      ),
      { numRuns: 150 }
    );

    // Sub-property B: RFC1918 & loopback IPs are blocked when allowlist is empty or wildcard-only
    fc.assert(
      fc.property(
        fc.oneof(
          fc.tuple(fc.constant(10), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 1, max: 254 })),
          fc.tuple(fc.constant(172), fc.integer({ min: 16, max: 31 }), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 1, max: 254 })),
          fc.tuple(fc.constant(192), fc.constant(168), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 1, max: 254 })),
          fc.tuple(fc.constant(127), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 1, max: 254 }))
        ),
        fc.constantFrom<string[]>([], ['*'], ['*.*']),
        ([a, b, c, d], allowlist) => {
          const url = `http://${a}.${b}.${c}.${d}:8080/api`;
          const res = evaluateOutboundUrlPolicy(url, allowlist);
          assert.equal(res.allowed, false, `Unlisted private IP must be blocked: ${url}`);
          assert.equal(res.targetType, 'blocked');
        }
      ),
      { numRuns: 200 }
    );

    // Sub-property C: Non-HTTP(S) schemes are always rejected
    fc.assert(
      fc.property(
        fc.constantFrom('file:///etc/passwd', 'ftp://example.com/a', 'gopher://127.0.0.1:6379/_INFO', 'javascript:alert(1)', 'data:text/plain;base64,SGk='),
        (badUrl) => {
          const res = evaluateOutboundUrlPolicy(badUrl, ['*']);
          assert.equal(res.allowed, false);
          assert.equal(res.targetType, 'blocked');
        }
      ),
      { numRuns: 50 }
    );
  });

  // ============================================================================
  // P15: Document Filename Sanitization — Zero Path Traversal & Safe Character Bounds
  // ============================================================================
  it('P15: sanitizeDocumentFileName eliminates path traversal, separators, null bytes, and respects length bounds', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ maxLength: 300 }),
          fc.constantFrom(
            '../../etc/passwd',
            '..\\..\\windows\\system32\\cmd.exe',
            'foo/..',
            '..',
            '.',
            '....',
            '/etc/shadow',
            'a\u0000b.pdf',
            '../../../合同(终稿) 2026.docx'
          )
        ),
        (rawName) => {
          const safe = sanitizeDocumentFileName(rawName);
          assert.ok(safe.length >= 1 && safe.length <= 160, `Length out of bounds: ${safe.length}`);
          assert.ok(!safe.includes('/'), `Forward slash leaked: ${safe}`);
          assert.ok(!safe.includes('\\'), `Backslash leaked: ${safe}`);
          assert.ok(!safe.includes('\u0000'), `Null byte leaked: ${safe}`);
          assert.ok(!safe.includes('..'), `Parent traversal segment leaked: ${safe}`);
          assert.notEqual(safe, '.');
          assert.match(safe, /^[a-zA-Z0-9._\-\u4e00-\u9fa5]+$/);
        }
      ),
      { numRuns: 300 }
    );
  });

  // ============================================================================
  // P16: Personal Approval Amount Extractor & Rule Condition Sanitizer
  // ============================================================================
  it('P16: extractAmountInWan accurately extracts monetary maxima in 万元 and normalizeRuleConditions enforces strict schema bounds', () => {
    // Sub-property A: 万元 amounts embedded in arbitrary non-numeric text
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 99999 }),
        fc.integer({ min: 0, max: 99 }),
        fc.constantFrom('万', '万元', '万RMB', '万CNY'),
        fc.constantFrom('采购合同审批 ', '请批准设备预算：', '项目付款申请 '),
        (whole, frac, unit, prefix) => {
          const numStr = frac === 0 ? `${whole}` : `${whole}.${String(frac).padStart(2, '0')}`;
          const expected = Number(numStr);
          const text = `${prefix}${numStr}${unit}，请尽快审批`;
          const extracted = extractAmountInWan(text);
          assert.ok(extracted !== null);
          assert.ok(Math.abs(extracted - expected) < 1e-6, `Expected ${expected}, got ${extracted} for "${text}"`);
        }
      ),
      { numRuns: 150 }
    );

    // Sub-property B: 元 amounts (>= 100) convert accurately to 万元 (rounded to 3 decimals)
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 50_000_000 }),
        fc.constantFrom('¥', '￥', 'RMB ', 'CNY '),
        (yuan, symbol) => {
          const formatted = yuan.toLocaleString('en-US');
          const extracted = extractAmountInWan(`报销费用 ${symbol}${formatted} 请审核`);
          const expected = Math.round((yuan / 10000) * 10000) / 10000;
          assert.equal(extracted, expected);
        }
      ),
      { numRuns: 150 }
    );

    // Sub-property C: Non-monetary text always returns null
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-zA-Z\u4e00-\u9fa5 ]{0,40}$/).filter((s) => !/[0-9]/.test(s)),
        (noNumberText) => {
          assert.equal(extractAmountInWan(noNumberText), null);
        }
      ),
      { numRuns: 100 }
    );

    // Sub-property D: normalizeRuleConditions strips invalid enums, negative amounts, duplicates, and overlong strings
    fc.assert(
      fc.property(
        fc.record({
          approvalKinds: fc.array(fc.oneof(fc.constantFrom('work_acceptance', 'agent_step', 'discovery', 'INVALID_KIND'), fc.string({ maxLength: 12 })), { maxLength: 15 }),
          priorities: fc.array(fc.constantFrom('P0', 'P1', 'P2', 'P3', 'P99', ''), { maxLength: 10 }),
          titleKeywords: fc.array(fc.string({ maxLength: 60 }), { maxLength: 30 }),
          amountMinWan: fc.oneof(fc.double({ min: -500, max: 500, noNaN: false }), fc.constant(null), fc.constant('')),
          amountMaxWan: fc.oneof(fc.double({ min: -500, max: 500, noNaN: false }), fc.constant(null), fc.constant('')),
        }),
        (raw) => {
          const norm = normalizeRuleConditions(raw);
          const validKinds = new Set(['work_acceptance', 'agent_step', 'workflow_approval', 'discovery', 'standalone']);
          const validPrios = new Set(['P0', 'P1', 'P2', 'P3']);

          if (norm.approvalKinds) {
            assert.ok(norm.approvalKinds.length <= 10);
            assert.equal(new Set(norm.approvalKinds).size, norm.approvalKinds.length);
            for (const k of norm.approvalKinds) assert.ok(validKinds.has(k));
          }
          if (norm.priorities) {
            assert.ok(norm.priorities.length <= 5);
            for (const p of norm.priorities) assert.ok(validPrios.has(p));
          }
          if (norm.titleKeywords) {
            assert.ok(norm.titleKeywords.length <= 20);
            assert.equal(new Set(norm.titleKeywords).size, norm.titleKeywords.length);
            for (const kw of norm.titleKeywords) assert.ok(kw.length >= 1 && kw.length <= 40);
          }
          if (norm.amountMinWan !== undefined && norm.amountMinWan !== null) {
            assert.ok(Number.isFinite(norm.amountMinWan) && norm.amountMinWan >= 0);
          }
          if (norm.amountMaxWan !== undefined && norm.amountMaxWan !== null) {
            assert.ok(Number.isFinite(norm.amountMaxWan) && norm.amountMaxWan >= 0);
          }
        }
      ),
      { numRuns: 150 }
    );
  });
});
