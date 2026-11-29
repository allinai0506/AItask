import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { hasValidSessionState } from '../src/App';
import {
  apiRequest,
  getMemoryAuthToken,
  isSessionUnauthorizedError,
  setMemoryAuthToken,
  setOnUnauthorizedHandler,
} from '../src/services/apiClient';
import { useAppStore } from '../src/store/useAppStore';

const originalFetch = globalThis.fetch;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeBootstrapPayload(userId = 'u-admin', userName = '系统管理员') {
  return {
    organization: {
      id: 'org-1',
      name: '测试企业',
      code: 'TEST',
      industry: '科技',
      strategicGoals: [],
    },
    departments: [],
    roles: [
      {
        id: 'role-admin',
        name: '系统管理员',
        code: 'system_admin',
        permissions: ['workitem:read', 'analytics:enterprise'],
        description: '管理员',
        dataScope: 'enterprise' as const,
        canApproveHighRiskAgent: true,
        canApproveDiscovery: true,
      },
    ],
    users: [
      {
        id: userId,
        name: userName,
        title: '管理员',
        departmentId: 'dept-1',
        roleId: 'role-admin',
        email: 'admin@example.com',
        skills: [],
        weeklyCapacityPoints: 40,
        avatarColor: '#000',
        active: true,
      },
    ],
    agents: [],
    sources: [],
    signals: [],
    workItems: [
      {
        id: 'WI-001',
        title: '敏感业务任务',
        objective: '验证 401 清理',
        type: '任务',
        priority: 'P1',
        status: '执行中',
        ownerId: userId,
        assigneeType: 'human',
        assigneeId: userId,
        departmentId: 'dept-1',
        projectId: null,
        startDate: '2026-01-01',
        dueDate: '2026-01-10',
        acceptanceCriteria: 'ok',
        subtasks: [],
        comments: [],
        evidenceIds: [],
        sourceSignalIds: [],
        estimatedEffortPoints: 5,
        requiredSkills: [],
        complexity: '中',
        createdAt: '2026-01-01 09:00',
        updatedAt: '2026-01-01 09:00',
      },
    ],
    projects: [],
    dependencies: [],
    executions: [],
    evidence: [],
    approvals: [],
    events: [
      {
        id: 'EVT-1',
        timestamp: '2026-01-01 09:00',
        actorType: 'human',
        actorId: userId,
        actorName: userName,
        action: 'LOGIN',
        targetType: 'auth',
        targetId: userId,
        detail: '登录成功',
      },
    ],
    metricDefinitions: [],
    discoveries: [],
    riskAlerts: [],
    workflows: [],
    workflowRuns: [],
    transactions: [],
    llmStatus: {
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      configured: false,
      privateMode: false,
      message: '未配置',
    },
    auditIntegrity: null,
    currentUser: {
      id: userId,
      name: userName,
      title: '管理员',
      departmentId: 'dept-1',
      roleId: 'role-admin',
      email: 'admin@example.com',
      skills: [],
      weeklyCapacityPoints: 40,
      avatarColor: '#000',
      active: true,
    },
    currentRole: {
      id: 'role-admin',
      name: '系统管理员',
      code: 'system_admin',
      permissions: ['workitem:read', 'analytics:enterprise'],
      description: '管理员',
      dataScope: 'enterprise' as const,
      canApproveHighRiskAgent: true,
      canApproveDiscovery: true,
    },
    permissions: ['workitem:read', 'analytics:enterprise'],
    rbacMatrix: [
      {
        roleCode: 'system_admin',
        roleName: '系统管理员',
        dataScope: 'enterprise',
        dataScopeLabel: '全企业',
        resources: {},
      },
    ],
  };
}

async function loginMockSession(token = 'tok-session-1', userId = 'u-admin') {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/api/auth/login')) {
      return jsonResponse(200, {
        token,
        user: makeBootstrapPayload(userId).currentUser,
        role: makeBootstrapPayload(userId).currentRole,
        permissions: ['workitem:read', 'analytics:enterprise'],
      });
    }
    if (url.endsWith('/api/bootstrap')) {
      return jsonResponse(200, makeBootstrapPayload(userId));
    }
    if (url.endsWith('/api/auth/status')) {
      return jsonResponse(200, {
        mode: 'development',
        allowTestAccounts: true,
        requiresAdminClaim: false,
        sessionTtlMinutes: 120,
        sessionIdleMinutes: 30,
      });
    }
    return jsonResponse(404, { error: 'Not Found' });
  }) as typeof fetch;

  const ok = await useAppStore.getState().loginWithPassword('admin@example.com', 'secret');
  assert.equal(ok, true);
}

describe('Frontend 401 Session Cleanup & Anti-Drift Suite', () => {
  beforeEach(() => {
    setOnUnauthorizedHandler(null);
    setMemoryAuthToken(null);
    useAppStore.getState().handleUnauthorized();
    useAppStore.setState({ authError: null, authStatus: { mode: 'development', allowTestAccounts: true, requiresAdminClaim: false, sessionTtlMinutes: 120, sessionIdleMinutes: 30 } });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setOnUnauthorizedHandler(null);
    setMemoryAuthToken(null);
  });

  it('clears all user, permission, business, selection, filter, and toast state on API 401 even without App mounted', async () => {
    await loginMockSession('tok-active-1');

    // Populate UI navigation/filter/selection state as an active user
    useAppStore.getState().navigate('workitems', {
      workItemId: 'WI-001',
      filterDeptId: 'dept-1',
      filterOwnerId: 'u-admin',
      filterProjectId: 'prj-1',
    });
    assert.equal(useAppStore.getState().isAuthenticated, true);
    assert.equal(useAppStore.getState().workItems.length, 1);
    assert.equal(getMemoryAuthToken(), 'tok-active-1');

    // Simulate protected API returning 401 (App handler is null -> store fallback subscriber must fire)
    globalThis.fetch = (async () =>
      jsonResponse(401, { error: '登录会话已过期或被吊销，请重新登录', code: 'UNAUTHORIZED' })) as typeof fetch;

    await useAppStore.getState().updateWorkItem('WI-001', { title: '触发 401' });

    const state = useAppStore.getState();
    assert.equal(getMemoryAuthToken(), null);
    assert.equal(state.isAuthenticated, false);
    assert.equal(state.currentUserId, '');
    assert.equal(state.currentRole, null);
    assert.deepEqual(state.permissions, []);
    assert.deepEqual(state.rbacMatrix, []);
    assert.deepEqual(state.workItems, []);
    assert.deepEqual(state.events, []);
    assert.equal(state.activeModule, 'dashboard');
    assert.equal(state.selectedWorkItemId, null);
    assert.equal(state.workItemFilterDeptId, null);
    assert.equal(state.workItemFilterOwnerId, null);
    assert.equal(state.workItemFilterProjectId, null);
    // Catch block must not overwrite cleared toastMessage with a 401 warning toast
    assert.equal(state.toastMessage, null);
    assert.equal(state.authError, '登录会话已过期或被吊销，请重新登录');
  });

  it('prevents stale in-flight refreshBootstrap from re-populating store after a 401', async () => {
    await loginMockSession('tok-race-1');

    let resolveBootstrap!: (resp: Response) => void;
    const bootstrapPromise = new Promise<Response>((resolve) => {
      resolveBootstrap = resolve;
    });

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/bootstrap')) {
        return bootstrapPromise;
      }
      return jsonResponse(401, { error: '会话已失效', code: 'UNAUTHORIZED' });
    }) as typeof fetch;

    const inflightRefresh = useAppStore.getState().refreshBootstrap();

    // Concurrent request hits 401 before bootstrap resolves
    await assert.rejects(
      () => apiRequest('/dashboards/personal'),
      (err: unknown) => isSessionUnauthorizedError(err)
    );
    assert.equal(useAppStore.getState().isAuthenticated, false);

    // Now the stale bootstrap resolves with 200 and full user payload
    resolveBootstrap(jsonResponse(200, makeBootstrapPayload('u-admin')));
    await inflightRefresh;

    const state = useAppStore.getState();
    assert.equal(state.isAuthenticated, false);
    assert.equal(state.currentUserId, '');
    assert.equal(state.currentRole, null);
    assert.deepEqual(state.workItems, []);
  });

  it('prevents a stale 401 from an old session token from logging out a newly authenticated session', async () => {
    await loginMockSession('tok-user-a', 'u-a');

    let resolveOldRequest!: (resp: Response) => void;
    const oldRequestPromise = new Promise<Response>((resolve) => {
      resolveOldRequest = resolve;
    });

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/slow-old')) {
        return oldRequestPromise;
      }
      if (url.endsWith('/api/auth/login')) {
        return jsonResponse(200, {
          token: 'tok-user-b',
          user: makeBootstrapPayload('u-b', '新用户B').currentUser,
          role: makeBootstrapPayload('u-b', '新用户B').currentRole,
          permissions: ['workitem:read'],
        });
      }
      if (url.endsWith('/api/bootstrap')) {
        return jsonResponse(200, makeBootstrapPayload('u-b', '新用户B'));
      }
      return jsonResponse(200, {});
    }) as typeof fetch;

    const oldReq = apiRequest('/slow-old');

    // User B logs in before User A's old request returns 401
    const ok = await useAppStore.getState().loginWithPassword('b@example.com', 'secret');
    assert.equal(ok, true);
    assert.equal(getMemoryAuthToken(), 'tok-user-b');
    assert.equal(useAppStore.getState().currentUserId, 'u-b');

    // Now User A's stale request fails with 401
    resolveOldRequest(jsonResponse(401, { error: '旧会话失效', code: 'UNAUTHORIZED' }));
    await assert.rejects(() => oldReq);

    // User B must remain logged in with intact token and state
    assert.equal(getMemoryAuthToken(), 'tok-user-b');
    assert.equal(useAppStore.getState().isAuthenticated, true);
    assert.equal(useAppStore.getState().currentUserId, 'u-b');
  });

  it('distinguishes non-session 401 responses from expired-session 401 responses', async () => {
    await loginMockSession('tok-active-2');

    // 1. Wrong current password on /auth/change-password (401 without code: 'UNAUTHORIZED') must NOT log user out
    globalThis.fetch = (async () => jsonResponse(401, { error: '当前密码不正确' })) as typeof fetch;
    const pwdRes = await useAppStore.getState().changePassword('wrong-old', 'NewPass123!');
    assert.equal(pwdRes.ok, false);
    assert.equal(useAppStore.getState().isAuthenticated, true);
    assert.equal(getMemoryAuthToken(), 'tok-active-2');

    // 2. Webhook signature failure (401 with code: 'WEBHOOK_SIGNATURE_INVALID') must NOT log user out
    globalThis.fetch = (async () =>
      jsonResponse(401, { error: 'Webhook 签名校验失败', code: 'WEBHOOK_SIGNATURE_INVALID' })) as typeof fetch;
    await useAppStore.getState().ingestConnectorWebhook('feishu', { title: 'test' });
    assert.equal(useAppStore.getState().isAuthenticated, true);
    assert.equal(getMemoryAuthToken(), 'tok-active-2');

    // 3. Expired session on /auth/change-password (401 WITH code: 'UNAUTHORIZED') MUST log user out
    globalThis.fetch = (async () =>
      jsonResponse(401, { error: '登录会话已过期', code: 'UNAUTHORIZED' })) as typeof fetch;
    const expiredRes = await useAppStore.getState().changePassword('old', 'NewPass123!');
    assert.equal(expiredRes.ok, false);
    assert.equal(useAppStore.getState().isAuthenticated, false);
    assert.equal(getMemoryAuthToken(), null);
  });

  it('enforces App session gate invariant so drifted auth states always redirect to LoginView', () => {
    const role = makeBootstrapPayload().currentRole;

    assert.equal(
      hasValidSessionState({ isAuthenticated: true, currentUserId: 'u-admin', currentRole: role, authToken: 'tok-1' }),
      true
    );
    // Drifted: isAuthenticated=true but token was cleared
    assert.equal(
      hasValidSessionState({ isAuthenticated: true, currentUserId: 'u-admin', currentRole: role, authToken: null }),
      false
    );
    // Drifted: isAuthenticated=true but currentUserId is empty
    assert.equal(
      hasValidSessionState({ isAuthenticated: true, currentUserId: '', currentRole: role, authToken: 'tok-1' }),
      false
    );
    // Drifted: isAuthenticated=true but currentRole is null
    assert.equal(
      hasValidSessionState({ isAuthenticated: true, currentUserId: 'u-admin', currentRole: null, authToken: 'tok-1' }),
      false
    );
    // Unauthenticated with leftover fields
    assert.equal(
      hasValidSessionState({ isAuthenticated: false, currentUserId: 'u-admin', currentRole: role, authToken: 'tok-1' }),
      false
    );
  });

  it('restores authenticated session silently on page reload via /api/auth/session without touching web storage', async () => {
    const payload = makeBootstrapPayload('u-cookie', '刷新恢复用户');
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/auth/status')) {
        return jsonResponse(200, {
          mode: 'production',
          allowTestAccounts: false,
          requiresAdminClaim: false,
          sessionTtlMinutes: 480,
          sessionIdleMinutes: 120,
        });
      }
      if (url.endsWith('/api/auth/session')) {
        return jsonResponse(200, {
          authenticated: true,
          token: 'hf1.restored-token.sig',
          user: payload.currentUser,
          role: payload.currentRole,
          permissions: payload.permissions,
        });
      }
      if (url.endsWith('/api/bootstrap')) {
        return jsonResponse(200, payload);
      }
      return jsonResponse(404, { error: 'Not Found' });
    }) as typeof fetch;

    await useAppStore.getState().checkAuthStatus();
    const state = useAppStore.getState();
    assert.equal(state.isBootstrapping, false);
    assert.equal(state.isAuthenticated, true);
    assert.equal(state.currentUserId, 'u-cookie');
    assert.equal(getMemoryAuthToken(), 'hf1.restored-token.sig');
    assert.equal(state.workItems.length, 1);
  });
});
