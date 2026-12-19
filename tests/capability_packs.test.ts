import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import {
  ALL_CAPABILITY_PACKS,
  isNavModuleEnabled,
  isPackEnabled,
  resolveEnabledCapabilityPacks,
} from '../src/utils/capabilities';
import { resolveAllowedPrefetchPaths } from '../src/utils/modulePreload';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

async function withServer(
  enabledPacks: string | undefined,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const ctx = createHAFlowApp({
    dbPath: ':memory:',
    enabledPacks,
    checkStaticAssets: false,
  });
  const server = http.createServer(ctx.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.db.close();
  }
}

async function loginAsExecutive(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'shen.mz@xinghai.cn', password: DEMO_PASSWORD }),
  });
  assert.equal(res.status, 200, '登录应成功');
  const data = (await res.json()) as { token: string };
  assert.ok(data.token);
  return data.token;
}

describe('Capability Packs (HAFLOW_ENABLED_PACKS)', () => {
  it('1. Resolves presets, custom combinations, and unknown tokens safely (Fail-Closed)', () => {
    const fullDefault = resolveEnabledCapabilityPacks('');
    assert.equal(fullDefault.profileId, 'full');
    assert.equal(fullDefault.isLite, false);
    assert.deepEqual(fullDefault.enabledPacks, [...ALL_CAPABILITY_PACKS]);
    assert.deepEqual(fullDefault.disabledPacks, []);
    assert.equal(fullDefault.defaultModule, 'dashboard');

    const e9Lite = resolveEnabledCapabilityPacks('e9-lite');
    assert.equal(e9Lite.profileId, 'e9-lite');
    assert.equal(e9Lite.isLite, true);
    assert.deepEqual(e9Lite.enabledPacks, ['core', 'pack-approval', 'pack-knowledge']);
    assert.deepEqual(e9Lite.disabledPacks, ['pack-tasks', 'pack-agents', 'pack-aibase']);
    assert.equal(e9Lite.defaultModule, 'approvalagent');
    assert.equal(isPackEnabled(e9Lite.enabledPacks, 'core'), true);
    assert.equal(isPackEnabled(e9Lite.enabledPacks, 'pack-approval'), true);
    assert.equal(isPackEnabled(e9Lite.enabledPacks, 'pack-tasks'), false);
    assert.equal(isNavModuleEnabled(e9Lite.enabledPacks, 'approvalagent'), true);
    assert.equal(isNavModuleEnabled(e9Lite.enabledPacks, 'knowledge'), true);
    assert.equal(isNavModuleEnabled(e9Lite.enabledPacks, 'dashboard'), false);
    assert.equal(isNavModuleEnabled(e9Lite.enabledPacks, 'goalagent'), false);

    assert.equal(resolveEnabledCapabilityPacks('lite').profileId, 'e9-lite');
    assert.equal(resolveEnabledCapabilityPacks('e9_lite').profileId, 'e9-lite');

    const approvalOnly = resolveEnabledCapabilityPacks('approval-only');
    assert.equal(approvalOnly.profileId, 'approval-only');
    assert.deepEqual(approvalOnly.enabledPacks, ['core', 'pack-approval']);
    assert.equal(approvalOnly.defaultModule, 'approvalagent');

    const knowledgeOnly = resolveEnabledCapabilityPacks('knowledge-only');
    assert.equal(knowledgeOnly.profileId, 'knowledge-only');
    assert.deepEqual(knowledgeOnly.enabledPacks, ['core', 'pack-knowledge']);
    assert.equal(knowledgeOnly.defaultModule, 'knowledge');

    const custom = resolveEnabledCapabilityPacks('pack-approval,pack-aibase');
    assert.equal(custom.profileId, 'custom');
    assert.deepEqual(custom.enabledPacks, ['core', 'pack-approval', 'pack-aibase']);
    assert.equal(custom.isLite, true);

    // Unknown tokens must NOT silently unlock all packs
    const unknown = resolveEnabledCapabilityPacks('nonexistent-pack,another-unknown');
    assert.equal(unknown.isLite, true);
    assert.deepEqual(unknown.enabledPacks, ['core']);
    assert.deepEqual(unknown.unknownTokens, ['nonexistent-pack', 'another-unknown']);
    assert.equal(unknown.defaultModule, 'admincenter');

    // Prefetch resolver skips disabled modules and disabled pack endpoints
    const adminPrefetch = resolveAllowedPrefetchPaths('admincenter', ['org:manage'], e9Lite.enabledPacks);
    assert.ok(adminPrefetch.includes('/admin/platform/overview'));
    assert.ok(!adminPrefetch.includes('/admin/platform/skills'));
    assert.ok(!adminPrefetch.includes('/admin/platform/action-templates'));
    assert.deepEqual(resolveAllowedPrefetchPaths('analytics', ['analytics:enterprise'], e9Lite.enabledPacks), []);
  });

  it('2. Enforces e9-lite gating across public capabilities, health, bootstrap, and disabled APIs', async () => {
    await withServer('e9-lite', async (baseUrl) => {
      // Public metadata endpoints
      const capsRes = await fetch(`${baseUrl}/api/system/capabilities`);
      assert.equal(capsRes.status, 200);
      const caps = (await capsRes.json()) as {
        profileId: string;
        isLite: boolean;
        enabledPacks: string[];
        disabledPacks: string[];
        defaultModule: string;
      };
      assert.equal(caps.profileId, 'e9-lite');
      assert.equal(caps.isLite, true);
      assert.deepEqual(caps.enabledPacks, ['core', 'pack-approval', 'pack-knowledge']);
      assert.deepEqual(caps.disabledPacks, ['pack-tasks', 'pack-agents', 'pack-aibase']);
      assert.equal(caps.defaultModule, 'approvalagent');

      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const health = (await healthRes.json()) as {
        capabilities?: { profileId: string; isLite: boolean; enabledPacks: string[] };
      };
      assert.equal(health.capabilities?.profileId, 'e9-lite');
      assert.equal(health.capabilities?.isLite, true);

      // WebMCP manifest gated on pack-aibase
      const webmcpRes = await fetch(`${baseUrl}/.well-known/webmcp.json`);
      assert.equal(webmcpRes.status, 404);
      const webmcpBody = (await webmcpRes.json()) as { code?: string; pack?: string };
      assert.equal(webmcpBody.code, 'CAPABILITY_PACK_DISABLED');
      assert.equal(webmcpBody.pack, 'pack-aibase');

      const token = await loginAsExecutive(baseUrl);
      const headers = { Authorization: `Bearer ${token}` };

      // Enabled endpoints work
      for (const path of [
        '/api/approval-agent/profile',
        '/api/connectors/weaver-oa/config',
        '/api/knowledge/overview',
        '/api/admin/platform/overview',
      ]) {
        const res = await fetch(`${baseUrl}${path}`, { headers });
        assert.equal(res.status, 200, `e9-lite 模式下 ${path} 应返回 200`);
      }

      // Disabled endpoints strictly return 404 CAPABILITY_PACK_DISABLED
      const disabledCases: Array<{ path: string; expectedPack: string }> = [
        { path: '/api/workitems', expectedPack: 'pack-tasks' },
        { path: '/api/projects', expectedPack: 'pack-tasks' },
        { path: '/api/risks/notifications', expectedPack: 'pack-tasks' },
        { path: '/api/dashboards/diagnostics', expectedPack: 'pack-tasks' },
        { path: '/api/goal-agent/missions', expectedPack: 'pack-agents' },
        { path: '/api/executions', expectedPack: 'pack-agents' },
        { path: '/api/workflows', expectedPack: 'pack-agents' },
        { path: '/api/transactions', expectedPack: 'pack-agents' },
        { path: '/api/ai-base/gateway/overview', expectedPack: 'pack-aibase' },
        { path: '/api/ai-base/m2/sandbox/overview', expectedPack: 'pack-aibase' },
        { path: '/api/ai-base/m3/multitenant/overview', expectedPack: 'pack-aibase' },
        { path: '/api/ai-base/m4/overview', expectedPack: 'pack-aibase' },
      ];
      for (const tc of disabledCases) {
        const res = await fetch(`${baseUrl}${tc.path}`, { headers });
        assert.equal(res.status, 404, `e9-lite 模式下 ${tc.path} 应返回 404`);
        const body = (await res.json()) as { code?: string; pack?: string };
        assert.equal(body.code, 'CAPABILITY_PACK_DISABLED');
        assert.equal(body.pack, tc.expectedPack);
      }

      // Bootstrap trims disabled arrays and scopes sources to Weaver OA
      const bootRes = await fetch(`${baseUrl}/api/bootstrap`, { headers });
      assert.equal(bootRes.status, 200);
      const boot = (await bootRes.json()) as {
        capabilities?: { profileId: string };
        sources: Array<{ id: string; code?: string }>;
        workItems: unknown[];
        projects: unknown[];
        signals: unknown[];
        discoveries: unknown[];
        riskAlerts: unknown[];
        executions: unknown[];
        workflows: unknown[];
        workflowRuns: unknown[];
        transactions: unknown[];
      };
      assert.equal(boot.capabilities?.profileId, 'e9-lite');
      assert.ok(boot.sources.length > 0, '应保留泛微 OA 连接器');
      assert.ok(
        boot.sources.every((s) => s.id === 'src-weaver-oa' || s.code === 'weaver-oa'),
        'e9-lite bootstrap 仅应暴露泛微 OA 连接器'
      );
      for (const key of [
        'workItems',
        'projects',
        'signals',
        'discoveries',
        'riskAlerts',
        'executions',
        'workflows',
        'workflowRuns',
        'transactions',
      ] as const) {
        assert.equal(boot[key].length, 0, `e9-lite bootstrap.${key} 应为空数组`);
      }
    });
  });

  it('3. Enforces approval-only mode (disables pack-knowledge while keeping approval + Weaver OA)', async () => {
    await withServer('approval-only', async (baseUrl) => {
      const token = await loginAsExecutive(baseUrl);
      const headers = { Authorization: `Bearer ${token}` };

      const okApproval = await fetch(`${baseUrl}/api/approval-agent/profile`, { headers });
      assert.equal(okApproval.status, 200);

      const okWeaver = await fetch(`${baseUrl}/api/connectors/weaver-oa/config`, { headers });
      assert.equal(okWeaver.status, 200);

      const deniedKnowledge = await fetch(`${baseUrl}/api/knowledge/overview`, { headers });
      assert.equal(deniedKnowledge.status, 404);
      const deniedBody = (await deniedKnowledge.json()) as { code?: string; pack?: string };
      assert.equal(deniedBody.code, 'CAPABILITY_PACK_DISABLED');
      assert.equal(deniedBody.pack, 'pack-knowledge');
    });
  });

  it('4. Keeps default full mode backward-compatible when HAFLOW_ENABLED_PACKS is unset', async () => {
    await withServer(undefined, async (baseUrl) => {
      const capsRes = await fetch(`${baseUrl}/api/system/capabilities`);
      assert.equal(capsRes.status, 200);
      const caps = (await capsRes.json()) as { profileId: string; isLite: boolean; disabledPacks: string[] };
      assert.equal(caps.profileId, 'full');
      assert.equal(caps.isLite, false);
      assert.deepEqual(caps.disabledPacks, []);

      const webmcpRes = await fetch(`${baseUrl}/.well-known/webmcp.json`);
      assert.equal(webmcpRes.status, 200);
    });
  });
});
