import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { buildSafeCsv } from '../src/utils/exportData';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

async function apiReq(
  baseUrl: string,
  method: string,
  reqPath: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown>; text: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data, text };
}

async function login(baseUrl: string, userId: string): Promise<string> {
  const res = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
    userId,
    password: DEMO_PASSWORD,
  });
  assert.equal(res.status, 200, `Login failed for ${userId}: ${res.text}`);
  return String(res.data.token);
}

async function startTempApp(dbFile: string) {
  const ctx = createHAFlowApp({ dbPath: dbFile });
  const srv = http.createServer(ctx.app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.address() as net.AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const close = async () => {
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    ctx.db.close();
  };
  return { ctx, baseUrl, close };
}

describe('P2: SQLite Persistence for Governance/Rules, RBAC Scoped Hybrid Search, Project Edit & Safe Export', () => {
  it('1. Persists Agent Distilled Rules across SQLite restarts, enforces RBAC & duplicate guard, and audits mutations', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-p2-rules-'));
    const dbFile = path.join(tmpDir, 'p2-rules.sqlite');

    try {
      // Boot 1
      const boot1 = await startTempApp(dbFile);
      const execToken = await login(boot1.baseUrl, 'usr-shen'); // EXECUTIVE
      const memberToken = await login(boot1.baseUrl, 'usr-he'); // MEMBER
      const leadToken = await login(boot1.baseUrl, 'usr-lin'); // DEPT_LEAD (has execution:control)

      // Unauthenticated -> 401
      assert.equal((await apiReq(boot1.baseUrl, 'GET', '/api/agent-rules')).status, 401);

      // Baseline 3 rules are seeded by migration 012
      const initialList = await apiReq(boot1.baseUrl, 'GET', '/api/agent-rules', execToken);
      assert.equal(initialList.status, 200);
      const baseRules = initialList.data.rules as Array<{ id: string; status: string }>;
      assert.ok(baseRules.length >= 3, 'Should have >= 3 baseline distilled rules');
      assert.ok(baseRules.some((r) => r.id === 'RULE-001'));

      // MEMBER cannot create, update, or delete rules -> 403
      assert.equal(
        (
          await apiReq(boot1.baseUrl, 'POST', '/api/agent-rules', memberToken, {
            title: '越权规则',
            targetAgent: 'agt-exec',
            condition: '测试条件',
            action: '测试动作',
          })
        ).status,
        403
      );
      assert.equal(
        (await apiReq(boot1.baseUrl, 'PATCH', '/api/agent-rules/RULE-001', memberToken, { status: '已停用' })).status,
        403
      );
      assert.equal((await apiReq(boot1.baseUrl, 'DELETE', '/api/agent-rules/RULE-001', memberToken)).status, 403);

      // Invalid payload -> 400
      assert.equal(
        (
          await apiReq(boot1.baseUrl, 'POST', '/api/agent-rules', leadToken, {
            title: '',
            targetAgent: 'agt-exec',
            condition: '条件',
            action: '动作',
          })
        ).status,
        400
      );

      // Authorized DEPT_LEAD creates a new distilled rule
      const createRes = await apiReq(boot1.baseUrl, 'POST', '/api/agent-rules', leadToken, {
        title: '合同金额超 50 万自动挂载法务终审节点',
        targetAgent: 'agt-exec',
        condition: '任务涉及大客户合同且金额超过 50 万元',
        action: '自动追加法务合规复核前置节点，禁止跳过验收',
        confidence: 95,
        status: '待人工审核',
        sourceSampleId: 'SAMPLE-CONTRACT-50W',
        sourceRef: 'CORR-2026-01',
      });
      assert.equal(createRes.status, 201);
      const createdId = String(createRes.data.id);
      assert.equal(createRes.data.status, '待人工审核');

      // Duplicate sourceSampleId must return 409
      const dupRes = await apiReq(boot1.baseUrl, 'POST', '/api/agent-rules', leadToken, {
        title: '重复提炼测试',
        targetAgent: 'agt-exec',
        condition: '条件',
        action: '动作',
        sourceSampleId: 'SAMPLE-CONTRACT-50W',
      });
      assert.equal(dupRes.status, 409);

      // Publish rule via PATCH
      const patchRes = await apiReq(boot1.baseUrl, 'PATCH', `/api/agent-rules/${createdId}`, execToken, {
        status: '已发布生效',
      });
      assert.equal(patchRes.status, 200);
      assert.equal(patchRes.data.status, '已发布生效');

      await boot1.close();

      // Boot 2 against same SQLite file: verify rule persisted and hydrates in /api/bootstrap
      const boot2 = await startTempApp(dbFile);
      const bootData = await apiReq(boot2.baseUrl, 'GET', '/api/bootstrap', execToken);
      assert.equal(bootData.status, 200);
      const hydratedRules = bootData.data.agentDistilledRules as Array<{
        id: string;
        title: string;
        status: string;
        sourceSampleId?: string;
      }>;
      const found = hydratedRules.find((r) => r.id === createdId);
      assert.ok(found, 'Distilled rule must persist in SQLite across restart');
      assert.equal(found.status, '已发布生效');
      assert.equal(found.sourceSampleId, 'SAMPLE-CONTRACT-50W');

      // Delete rule and verify removal
      const delRes = await apiReq(boot2.baseUrl, 'DELETE', `/api/agent-rules/${createdId}`, execToken);
      assert.equal(delRes.status, 200);
      const listAfterDel = await apiReq(boot2.baseUrl, 'GET', '/api/agent-rules', execToken);
      const afterRules = listAfterDel.data.rules as Array<{ id: string }>;
      assert.ok(!afterRules.some((r) => r.id === createdId));

      // Verify audit integrity remains valid
      const integrity = await apiReq(boot2.baseUrl, 'GET', '/api/audit-logs/integrity', execToken);
      assert.equal(integrity.status, 200);
      assert.equal(integrity.data.chainValid, true);

      await boot2.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('2. Persists non-secret extension configs (bridge_storage & directory_sso), rejects secret keys, and enforces RBAC', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-p2-ext-'));
    const dbFile = path.join(tmpDir, 'p2-ext.sqlite');

    try {
      const boot1 = await startTempApp(dbFile);
      const execToken = await login(boot1.baseUrl, 'usr-shen'); // EXECUTIVE (org:manage + connector:manage)
      const intToken = await login(boot1.baseUrl, 'usr-zhao'); // INTEGRATION_ADMIN (connector:manage, no org:manage)
      const memberToken = await login(boot1.baseUrl, 'usr-he'); // MEMBER

      // Unknown config key -> 400
      assert.equal((await apiReq(boot1.baseUrl, 'GET', '/api/extension-configs/unknown_key', execToken)).status, 400);

      // MEMBER cannot read or write either extension config -> 403
      assert.equal((await apiReq(boot1.baseUrl, 'GET', '/api/extension-configs/bridge_storage', memberToken)).status, 403);
      assert.equal((await apiReq(boot1.baseUrl, 'GET', '/api/extension-configs/directory_sso', memberToken)).status, 403);
      assert.equal(
        (
          await apiReq(boot1.baseUrl, 'PUT', '/api/extension-configs/bridge_storage', memberToken, {
            config: { storageTier: 'hybrid' },
          })
        ).status,
        403
      );

      // INTEGRATION_ADMIN cannot read or write directory_sso (requires org:manage) -> 403
      assert.equal((await apiReq(boot1.baseUrl, 'GET', '/api/extension-configs/directory_sso', intToken)).status, 403);
      assert.equal(
        (
          await apiReq(boot1.baseUrl, 'PUT', '/api/extension-configs/directory_sso', intToken, {
            config: { ssoProtocol: 'OIDC' },
          })
        ).status,
        403
      );

      // Secret-like field names must be rejected with 400 (even by EXECUTIVE!)
      const secretReject1 = await apiReq(boot1.baseUrl, 'PUT', '/api/extension-configs/directory_sso', execToken, {
        config: {
          ssoProtocol: 'OIDC',
          oidcClientSecret: 'super-secret-leaked',
        },
      });
      assert.equal(secretReject1.status, 400);
      assert.ok(String(secretReject1.data.error).includes('敏感密钥字段'));

      const secretRejectNested = await apiReq(boot1.baseUrl, 'PUT', '/api/extension-configs/bridge_storage', intToken, {
        config: {
          bridges: [{ name: 'ERP', dbPassword: 'plain-password' }],
        },
      });
      assert.equal(secretRejectNested.status, 400);

      // Valid non-secret bridge_storage config saved by INTEGRATION_ADMIN
      const saveBridge = await apiReq(boot1.baseUrl, 'PUT', '/api/extension-configs/bridge_storage', intToken, {
        config: {
          selectedProtocol: 'jdbc',
          storageMode: 'local_sqlite_plus_archive',
          archiveRetentionDays: 365,
        },
      });
      assert.equal(saveBridge.status, 200);

      // Valid non-secret directory_sso config saved by EXECUTIVE
      const saveSso = await apiReq(boot1.baseUrl, 'PUT', '/api/extension-configs/directory_sso', execToken, {
        config: {
          syncSource: 'feishu',
          ssoProtocol: 'OIDC',
          idpIssuer: 'https://sso.xinghai.example.com',
          autoProvisionUsers: false,
        },
      });
      assert.equal(saveSso.status, 200);

      await boot1.close();

      // Boot 2: verify both configs persist and hydrate properly with RBAC gating in /api/bootstrap
      const boot2 = await startTempApp(dbFile);

      const execBoot = await apiReq(boot2.baseUrl, 'GET', '/api/bootstrap', execToken);
      assert.equal(execBoot.status, 200);
      assert.equal((execBoot.data.bridgePanelConfig as { selectedProtocol: string }).selectedProtocol, 'jdbc');
      assert.equal((execBoot.data.directorySsoConfig as { ssoProtocol: string }).ssoProtocol, 'OIDC');

      const intBoot = await apiReq(boot2.baseUrl, 'GET', '/api/bootstrap', intToken);
      assert.equal(intBoot.status, 200);
      assert.equal((intBoot.data.bridgePanelConfig as { selectedProtocol: string }).selectedProtocol, 'jdbc');
      assert.equal(intBoot.data.directorySsoConfig, null, 'INTEGRATION_ADMIN must not receive directorySsoConfig');

      const memberBoot = await apiReq(boot2.baseUrl, 'GET', '/api/bootstrap', memberToken);
      assert.equal(memberBoot.status, 200);
      assert.equal(memberBoot.data.bridgePanelConfig, null, 'MEMBER must not receive bridgePanelConfig');
      assert.equal(memberBoot.data.directorySsoConfig, null, 'MEMBER must not receive directorySsoConfig');

      await boot2.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('3. Executes server-side hybrid search (GET /api/search) with strict RBAC cross-department isolation', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-p2-search-'));
    const dbFile = path.join(tmpDir, 'p2-search.sqlite');

    try {
      const boot = await startTempApp(dbFile);
      const execToken = await login(boot.baseUrl, 'usr-shen'); // EXECUTIVE (enterprise scope)
      const prodMemberToken = await login(boot.baseUrl, 'usr-he'); // MEMBER (dept-prod)
      const salesLeadToken = await login(boot.baseUrl, 'usr-zhou'); // DEPT_LEAD (dept-sales)

      // Unauthenticated -> 401
      assert.equal((await apiReq(boot.baseUrl, 'GET', '/api/search?q=客户')).status, 401);

      // Get ground-truth department mapping via EXECUTIVE bootstrap
      const execBoot = await apiReq(boot.baseUrl, 'GET', '/api/bootstrap', execToken);
      const allWorkItems = execBoot.data.workItems as Array<{ id: string; title: string; departmentId: string }>;
      const allProjects = execBoot.data.projects as Array<{ id: string; name: string; departmentId: string }>;
      const salesWi = allWorkItems.find((w) => w.departmentId === 'dept-sales');
      const prodWi = allWorkItems.find((w) => w.departmentId === 'dept-prod');
      assert.ok(salesWi && prodWi, 'Expected seed work items in dept-sales and dept-prod');

      // EXECUTIVE searching by exact sales workItem ID finds it
      const execFindSales = await apiReq(
        boot.baseUrl,
        'GET',
        `/api/search?q=${encodeURIComponent(salesWi.id)}&mode=keyword`,
        execToken
      );
      assert.equal(execFindSales.status, 200);
      const execItems = execFindSales.data.results as Array<{
        id: string;
        entityType: string;
        navOpts?: { workItemId?: string; projectId?: string };
      }>;
      assert.ok(
        execItems.some((item) => item.navOpts?.workItemId === salesWi.id),
        'EXECUTIVE should find sales workItem'
      );

      // MEMBER (dept-prod) searching for dept-sales workItem ID or title MUST NOT leak it!
      const memberSearchSalesId = await apiReq(
        boot.baseUrl,
        'GET',
        `/api/search?q=${encodeURIComponent(salesWi.id)}&mode=semantic`,
        prodMemberToken
      );
      assert.equal(memberSearchSalesId.status, 200);
      const memberSalesHits = memberSearchSalesId.data.results as Array<{
        id: string;
        entityType: string;
        navOpts?: { workItemId?: string };
      }>;
      assert.ok(
        !memberSalesHits.some((item) => item.navOpts?.workItemId === salesWi.id),
        'MEMBER (dept-prod) must NEVER see dept-sales workItem in search results'
      );

      // Broad semantic search for MEMBER must ONLY return dept-prod workItems/projects
      const prodDeptWiIds = new Set(allWorkItems.filter((w) => w.departmentId === 'dept-prod').map((w) => w.id));
      const prodDeptPrjIds = new Set(allProjects.filter((p) => p.departmentId === 'dept-prod').map((p) => p.id));
      const memberBroad = await apiReq(
        boot.baseUrl,
        'GET',
        `/api/search?q=${encodeURIComponent('风险 延期 交付 验收')}&mode=semantic&limit=50`,
        prodMemberToken
      );
      assert.equal(memberBroad.status, 200);
      const broadItems = memberBroad.data.results as Array<{
        id: string;
        entityType: string;
        navOpts?: { workItemId?: string; projectId?: string };
      }>;
      assert.ok(broadItems.length > 0, 'Semantic search should recall relevant items in own department');
      for (const hit of broadItems) {
        if (hit.entityType === 'workitem' && hit.navOpts?.workItemId) {
          assert.ok(
            prodDeptWiIds.has(hit.navOpts.workItemId),
            `Leaked out-of-department workitem ${hit.navOpts.workItemId} to prod MEMBER`
          );
        }
        if (hit.entityType === 'project' && hit.navOpts?.projectId) {
          assert.ok(
            prodDeptPrjIds.has(hit.navOpts.projectId),
            `Leaked out-of-department project ${hit.navOpts.projectId} to prod MEMBER`
          );
        }
      }

      // DEPT_LEAD (dept-sales) finds own sales workItem but NOT prod workItem
      const leadFindSales = await apiReq(
        boot.baseUrl,
        'GET',
        `/api/search?q=${encodeURIComponent(salesWi.id)}&mode=keyword`,
        salesLeadToken
      );
      assert.ok(
        (leadFindSales.data.results as Array<{ navOpts?: { workItemId?: string } }>).some(
          (i) => i.navOpts?.workItemId === salesWi.id
        )
      );

      const leadFindProd = await apiReq(
        boot.baseUrl,
        'GET',
        `/api/search?q=${encodeURIComponent(prodWi.id)}&mode=keyword`,
        salesLeadToken
      );
      assert.ok(
        !(leadFindProd.data.results as Array<{ navOpts?: { workItemId?: string } }>).some(
          (i) => i.navOpts?.workItemId === prodWi.id
        )
      );

      await boot.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('4. Supports full project metadata editing (PATCH /api/projects/:id) with validation, RBAC, and SQLite persistence', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-p2-prj-'));
    const dbFile = path.join(tmpDir, 'p2-prj.sqlite');

    try {
      const boot1 = await startTempApp(dbFile);
      const execToken = await login(boot1.baseUrl, 'usr-shen');
      const salesLeadToken = await login(boot1.baseUrl, 'usr-zhou'); // dept-sales
      const prodLeadToken = await login(boot1.baseUrl, 'usr-lin'); // dept-prod
      const memberToken = await login(boot1.baseUrl, 'usr-he'); // MEMBER

      // MEMBER -> 403 (lacks project:write)
      assert.equal(
        (await apiReq(boot1.baseUrl, 'PATCH', '/api/projects/PRJ-101', memberToken, { name: '越权修改' })).status,
        403
      );

      // Cross-department DEPT_LEAD (sales) editing dept-prod project PRJ-101 -> 403
      assert.equal(
        (await apiReq(boot1.baseUrl, 'PATCH', '/api/projects/PRJ-101', salesLeadToken, { name: '跨部门越权修改' })).status,
        403
      );

      // Invalid dates (startDate > endDate) -> 400
      assert.equal(
        (
          await apiReq(boot1.baseUrl, 'PATCH', '/api/projects/PRJ-101', prodLeadToken, {
            startDate: '2026-10-01',
            endDate: '2026-09-01',
          })
        ).status,
        400
      );

      // Invalid ownerId -> 400
      assert.equal(
        (
          await apiReq(boot1.baseUrl, 'PATCH', '/api/projects/PRJ-101', prodLeadToken, {
            ownerId: 'usr-non-existent',
          })
        ).status,
        400
      );

      // Authorized own-dept DEPT_LEAD updates project metadata
      const updateRes = await apiReq(boot1.baseUrl, 'PATCH', '/api/projects/PRJ-101', prodLeadToken, {
        name: '智造交付协同中枢 2.0 升级项目',
        objective: '统一研发、产线与交付的七要素任务闭环并上线自动风险预警',
        priority: 'P0',
        status: '进行中',
        startDate: '2026-04-01',
        endDate: '2026-09-30',
        riskSummary: '需重点监控跨系统联调排期',
      });
      assert.equal(updateRes.status, 200);
      assert.equal(updateRes.data.name, '智造交付协同中枢 2.0 升级项目');
      assert.equal(updateRes.data.priority, 'P0');
      assert.equal(updateRes.data.riskSummary, '需重点监控跨系统联调排期');

      await boot1.close();

      // Boot 2: verify persisted in SQLite and recorded in audit log
      const boot2 = await startTempApp(dbFile);
      const getPrj = await apiReq(boot2.baseUrl, 'GET', '/api/projects/PRJ-101', execToken);
      assert.equal(getPrj.status, 200);
      assert.equal(getPrj.data.name, '智造交付协同中枢 2.0 升级项目');
      assert.equal(getPrj.data.riskSummary, '需重点监控跨系统联调排期');

      const auditRes = await apiReq(boot2.baseUrl, 'GET', '/api/audit-logs?limit=50', execToken);
      assert.equal(auditRes.status, 200);
      const logs = auditRes.data.logs as Array<{ action: string; entityId: string; result: string }>;
      assert.ok(logs.some((l) => l.action === '更新项目详情' && l.entityId === 'PRJ-101' && l.result === '成功'));
      assert.ok(logs.some((l) => l.action === '越权编辑跨部门项目信息被拦截' && l.result === '拒绝'));

      await boot2.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('5. Neutralizes CSV formula-injection prefixes and preserves UTF-8 BOM & RFC 4180 quoting', () => {
    const csv = buildSafeCsv(
      ['标题', '备注', '数值'],
      [
        ['=CMD|" /C calc"!A0', '+SUM(A1:A2)', '-100'],
        ['@HYPERLINK("http://evil")', '普通文本,含逗号与"引号"', '\tleading-tab'],
      ]
    );
    assert.ok(csv.startsWith('\uFEFF'), 'CSV should include UTF-8 BOM for Excel Chinese compatibility');
    assert.ok(csv.includes('"\'=CMD|"" /C calc""!A0"'), 'Leading = must be neutralized with leading apostrophe');
    assert.ok(csv.includes("'+SUM(A1:A2)"), 'Leading + must be neutralized');
    assert.ok(csv.includes("'-100"), 'Leading - must be neutralized');
    assert.ok(csv.includes('"\'@HYPERLINK(""http://evil"")"'), 'Leading @ must be neutralized');
    assert.ok(csv.includes('"普通文本,含逗号与""引号"""'), 'Commas and quotes must be RFC 4180 escaped');
    assert.ok(csv.includes("'\tleading-tab"), 'Leading tab must be neutralized');
  });
});
