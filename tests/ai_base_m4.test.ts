import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';

async function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-aibase-m4-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const { app, db } = createHAFlowApp({ dbPath });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    db,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

async function loginAs(baseUrl: string, email: string, password: string) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: email, password }),
  });
  assert.equal(res.status, 200, `Login failed for ${email}`);
  const data = (await res.json()) as { token: string };
  assert.ok(data.token, 'Expected session token');
  return data.token;
}

test('M4: Domestic B/S Vendor DOM Adapters, Multi-iframe Penetration & Electron Controlled Browser Shell', async (t) => {
  const ctx = await startTestServer();
  t.after(async () => {
    await ctx.close();
  });

  const demoPassword = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
  const users = ctx.db.getUsers();
  const roles = ctx.db.getRoles();
  const adminUser = users.find((u) => u.id === 'usr-shen') || users[0];
  const nonAdminRoleIds = new Set(roles.filter((r) => !r.permissions.includes('org:manage')).map((r) => r.id));
  const memberUser = users.find((u) => u.id !== adminUser.id && nonAdminRoleIds.has(u.roleId)) || users[users.length - 1];
  assert.ok(adminUser && memberUser, 'Seeded admin and member users must exist');

  const adminToken = await loginAs(ctx.baseUrl, adminUser.email, demoPassword);
  const memberToken = await loginAs(ctx.baseUrl, memberUser.email, demoPassword);

  await t.test('M4.1 Overview exposes seeded domestic vendor adapters, simulation presets, and controlled shell info', async () => {
    const res = await fetch(`${ctx.baseUrl}/api/ai-base/m4/overview`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      adapters: Array<{ vendorCode: string; enabled: boolean }>;
      simulationPresets: Array<{ id: string }>;
      policy: { requireHitlForWrites: boolean; blockPasswordFields: boolean };
      controlledShellPackage: { directory: string };
    };
    const codes = data.adapters.map((a) => a.vendorCode);
    assert.ok(codes.includes('weaver_oa'));
    assert.ok(codes.includes('kingdee_cloud'));
    assert.ok(codes.includes('yonyou_nc'));
    assert.ok(codes.includes('finereport'));
    assert.equal(data.simulationPresets.length, 3);
    assert.equal(data.policy.requireHitlForWrites, true);
    assert.equal(data.policy.blockPasswordFields, true);
    assert.equal(data.controlledShellPackage.directory, 'desktop/haflow-controlled-browser/');
  });

  await t.test('M4.2 Weaver OA multi-level iframe penetration masks passwords, redacts PII, and routes writes to HITL', async () => {
    const res = await fetch(`${ctx.baseUrl}/api/ai-base/m4/simulate-preset`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ presetId: 'sim-weaver-e9-expense', triggerWriteHitl: true }),
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      dehydration: {
        matchedAdapter: { vendorCode: string; fallbackToGeneric: boolean };
        frameCount: number;
        maxDepthObserved: number;
        maskedPasswordCount: number;
        writeControlCount: number;
        piiRedactionCount: number;
        extractedDetailRows: number;
        dehydratedSummary: string;
        controls: Array<{ valuePreview?: string; isPasswordMasked: boolean; framePath: string }>;
      };
      hitlProposal?: { id: string; channel: string; status: string };
    };

    assert.equal(data.dehydration.matchedAdapter.vendorCode, 'weaver_oa');
    assert.equal(data.dehydration.matchedAdapter.fallbackToGeneric, false);
    assert.equal(data.dehydration.frameCount, 3);
    assert.equal(data.dehydration.maxDepthObserved, 2);
    assert.equal(data.dehydration.extractedDetailRows, 2);
    assert.ok(data.dehydration.maskedPasswordCount >= 1);
    assert.ok(data.dehydration.writeControlCount >= 1);
    assert.ok(data.dehydration.piiRedactionCount >= 1);

    // Zero leakage of raw password or raw mobile phone number
    const serialized = JSON.stringify(data);
    assert.equal(serialized.includes('SuperSecret123!'), false, 'Password value must never leak');
    assert.equal(serialized.includes('13812345678'), false, 'Raw mobile phone PII must be redacted');

    // Write button must trigger HITL proposal on controlled_browser channel
    assert.ok(data.hitlProposal, 'HITL proposal must be created for write button');
    assert.equal(data.hitlProposal.channel, 'controlled_browser');
    assert.equal(data.hitlProposal.status, 'pending_confirmation');
  });

  await t.test('M4.3 Kingdee K3 and Yonyou NCC presets match adapters, mask UKey PIN, and trigger HITL', async () => {
    for (const [presetId, expectedVendor] of [
      ['sim-kingdee-k3-po', 'kingdee_cloud'],
      ['sim-yonyou-nc-payment', 'yonyou_nc'],
    ] as const) {
      const res = await fetch(`${ctx.baseUrl}/api/ai-base/m4/simulate-preset`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ presetId, triggerWriteHitl: true }),
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as {
        dehydration: { matchedAdapter: { vendorCode: string }; writeControlCount: number };
        hitlProposal?: { channel: string; status: string };
      };
      assert.equal(data.dehydration.matchedAdapter.vendorCode, expectedVendor);
      assert.ok(data.dehydration.writeControlCount >= 1);
      assert.equal(data.hitlProposal?.channel, 'controlled_browser');
      const serialized = JSON.stringify(data);
      assert.equal(serialized.includes('888888'), false, 'UKey PIN must never leak');
      assert.equal(serialized.includes('6222021001123456789'), false, 'Bank account PII must be redacted');
    }
  });

  await t.test('M4.4 Adapter hot-tuning and controlled browser policy enforce RBAC and scheme safety', async () => {
    // Ordinary member cannot upsert adapter or update policy
    const memberAdapterRes = await fetch(`${ctx.baseUrl}/api/ai-base/m4/adapters`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memberToken}`,
      },
      body: JSON.stringify({ vendorCode: 'custom_erp', vendorName: '非法越权适配器' }),
    });
    assert.equal(memberAdapterRes.status, 403);

    const memberPolicyRes = await fetch(`${ctx.baseUrl}/api/ai-base/m4/browser-policy`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memberToken}`,
      },
      body: JSON.stringify({ allowedLegacyHosts: ['evil.example'] }),
    });
    assert.equal(memberPolicyRes.status, 403);

    // Admin hot-tunes a custom vendor adapter
    const upsertRes = await fetch(`${ctx.baseUrl}/api/ai-base/m4/adapters`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        vendorCode: 'sap_webgui',
        vendorName: 'SAP WebGUI (ITS)',
        productVersions: 'S/4HANA WebGUI',
        urlPatterns: ['/sap/bc/gui/sap/its/webgui'],
        domFingerprints: ['ls-field', 'sap-webgui'],
        fieldAnchorAttrs: ['data-sap-ls-id', 'name'],
        writeButtonKeywords: ['过账', '保存凭证'],
      }),
    });
    assert.equal(upsertRes.status, 201);

    // Reject dangerous non-http(s) defaultStartUrl schemes
    const badSchemeRes = await fetch(`${ctx.baseUrl}/api/ai-base/m4/browser-policy`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        hubOrigin: 'http://127.0.0.1:3000',
        defaultStartUrl: 'file:///etc/passwd',
        allowedLegacyHosts: ['oa.corp.local'],
      }),
    });
    assert.equal(badSchemeRes.status, 400);

    // Valid policy update preserves hard security locks and exports enterprise-policy.json
    const goodPolicyRes = await fetch(`${ctx.baseUrl}/api/ai-base/m4/browser-policy`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        hubOrigin: 'https://haflow.corp.local',
        defaultStartUrl: 'https://oa.corp.local/wui/index.html',
        allowedLegacyHosts: ['oa.corp.local', 'erp.corp.local'],
        maxIframeDepth: 5,
      }),
    });
    assert.equal(goodPolicyRes.status, 200);
    const updated = (await goodPolicyRes.json()) as {
      policy: { requireHitlForWrites: boolean; blockPasswordFields: boolean; maxIframeDepth: number };
    };
    assert.equal(updated.policy.requireHitlForWrites, true);
    assert.equal(updated.policy.blockPasswordFields, true);
    assert.equal(updated.policy.maxIframeDepth, 5);

    const exportRes = await fetch(`${ctx.baseUrl}/api/ai-base/m4/browser-policy/export`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(exportRes.status, 200);
    const exported = (await exportRes.json()) as {
      fileName: string;
      policyConfig: { requireHitlForWrites: boolean; blockPasswordFields: boolean; allowedHosts: string[] };
    };
    assert.equal(exported.fileName, 'enterprise-policy.json');
    assert.equal(exported.policyConfig.requireHitlForWrites, true);
    assert.equal(exported.policyConfig.blockPasswordFields, true);
    assert.deepEqual(exported.policyConfig.allowedHosts, ['oa.corp.local', 'erp.corp.local']);
  });

  await t.test('M4.5 Extension all_frames and Electron Controlled Shell security invariants hold on disk', () => {
    const extManifest = JSON.parse(
      fs.readFileSync(path.resolve('extensions/haflow-bs-copilot/manifest.json'), 'utf8')
    ) as { content_scripts: Array<{ all_frames?: boolean }> };
    assert.equal(extManifest.content_scripts[0]?.all_frames, true, 'MV3 content_scripts must set all_frames: true');

    const electronMain = fs.readFileSync(
      path.resolve('desktop/haflow-controlled-browser/src/main.js'),
      'utf8'
    );
    assert.ok(electronMain.includes('contextIsolation: true'));
    assert.ok(electronMain.includes('nodeIntegration: false'));
    assert.ok(electronMain.includes('sandbox: true'));
    assert.ok(electronMain.includes('webSecurity: true'));
    assert.ok(electronMain.includes('data-haflow-masked'), 'Electron main.js must scrub password attributes client-side');
    assert.equal(/nodeIntegration\s*:\s*true/.test(electronMain), false);
    assert.equal(/contextIsolation\s*:\s*false/.test(electronMain), false);

    const sidecarJs = fs.readFileSync(
      path.resolve('desktop/haflow-controlled-browser/src/sidecar.js'),
      'utf8'
    );
    assert.equal(/\.innerHTML\s*=/.test(sidecarJs), false, 'Sidecar UI must not assign innerHTML');
    assert.ok(sidecarJs.includes('lockedHubBase'), 'Sidecar must pin outbound requests to policy hubBaseUrl');

    const extPanelJs = fs.readFileSync(
      path.resolve('extensions/haflow-bs-copilot/sidepanel/panel.js'),
      'utf8'
    );
    assert.ok(extPanelJs.includes('HAFLOW_AGGREGATE_TAB_FRAMES'), 'Extension sidepanel must aggregate all frames');
    assert.ok(extPanelJs.includes('/ai-base/m4/dehydrate-multiframe'), 'Extension sidepanel must call M4 multi-frame API');
    assert.equal(/storage\.local\.set\([^)]*haflowBearerToken/.test(extPanelJs), false, 'Bearer token must not be written to chrome.storage.local');
  });

  await t.test('M4.6 Regression: rawHtml+nodes deduplication, semanticKey, maxIframeDepth, and credential-in-URL guard', async () => {
    // 1. Credential-in-URL must be rejected
    const credUrlRes = await fetch(`${ctx.baseUrl}/api/ai-base/m4/browser-policy`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        hubOrigin: 'https://admin:pass123@haflow.corp.local',
        allowedLegacyHosts: ['oa.corp.local'],
      }),
    });
    assert.equal(credUrlRes.status, 400);

    // 2. Sending both rawHtml and structured nodes must NOT duplicate controls, and deep frames beyond maxIframeDepth must be skipped
    const multiRes = await fetch(`${ctx.baseUrl}/api/ai-base/m4/dehydrate-multiframe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        frames: [
          {
            framePath: 'top > iframe#bodyiframe',
            frameUrl: 'https://oa.corp.local/spa/workflow/index.html',
            rawHtml:
              '<div class="wea-req-workflow"><table class="excelDetailTable"><tr name="detail_row"><td><input data-fieldid="field1001" value="测试" /></td></tr></table></div>',
            nodes: [
              {
                tag: 'input',
                semanticKey: 'field1001',
                label: '采购金额',
                value: '52000',
                selector: '[data-fieldid="field1001"]',
              },
              {
                tag: 'button',
                semanticKey: 'btn_approve',
                label: '批准并提交',
                selector: '#btn_approve',
              },
            ],
          },
          {
            // Depth 7 exceeds policy maxIframeDepth (5 from M4.4)
            framePath: 'top > f1 > f2 > f3 > f4 > f5 > f6 > f7',
            frameUrl: 'https://oa.corp.local/deep',
            nodes: [{ tag: 'input', label: '过深帧控件', value: 'should_be_skipped', selector: '#deep' }],
          },
        ],
      }),
    });
    assert.equal(multiRes.status, 200);
    const multiData = (await multiRes.json()) as {
      frameCount: number;
      totalControls: number;
      extractedDetailRows: number;
      controls: Array<{ vendorFieldId?: string; label: string }>;
    };
    assert.equal(multiData.frameCount, 1, 'Deep frame exceeding maxIframeDepth must not be counted');
    assert.equal(multiData.totalControls, 2, 'Controls must not be duplicated when both rawHtml and nodes are provided');
    assert.equal(multiData.extractedDetailRows, 1, 'Detail rows from rawHtml must still be counted');
    assert.equal(multiData.controls[0]?.vendorFieldId, 'field1001', 'semanticKey must be preserved as vendorFieldId');
  });
});
