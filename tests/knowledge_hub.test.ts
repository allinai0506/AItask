import assert from 'node:assert/strict';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { EnterpriseLLMClient, LLMConfigurationError } from '../server/llm/llmClient';

class UnconfiguredTestLLMClient extends EnterpriseLLMClient {
  public override async generateJson<T>(): Promise<never> {
    throw new LLMConfigurationError('测试环境未配置真实大模型密钥，按 Fail-Closed 策略返回 503');
  }
}

async function startTestServer() {
  const unconfiguredLlm = new UnconfiguredTestLLMClient();
  const instance = createHAFlowApp({
    dbPath: ':memory:',
    llmClient: unconfiguredLlm,
  });
  const server = instance.app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  const login = async (identifier: string, password: string) => {
    const resp = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password }),
    });
    assert.equal(resp.status, 200, `Expected login 200 for ${identifier}`);
    const data = (await resp.json()) as { token: string; user: { id: string; departmentId: string } };
    return data;
  };

  const api = async (
    method: string,
    path: string,
    token?: string,
    body?: unknown
  ): Promise<{ status: number; data: Record<string, unknown> }> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const resp = await fetch(`${baseUrl}/api${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await resp.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      data = { raw: text };
    }
    return { status: resp.status, data };
  };

  return {
    instance,
    server,
    login,
    api,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      instance.db.close();
    },
  };
}

test('Enterprise Knowledge Hub: auth guard, 4-bucket chunking & obsolete filtering, alias & CSV import, department RBAC, Fail-Closed 503 distillation, zero-hallucination template preview', async () => {
  const ctx = await startTestServer();
  const demoPassword = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';
  try {
    // 1. Unauthenticated requests rejected with 401
    const unauth = await ctx.api('GET', '/knowledge/overview');
    assert.equal(unauth.status, 401);

    // 2. Login as enterprise executive/admin & as a department-scoped user
    const execAuth = await ctx.login('usr-shen', demoPassword);
    const engAuth = await ctx.login('usr-he', demoPassword);

    // 3. Seeded baseline overview loads cleanly
    const ov = await ctx.api('GET', '/knowledge/overview', execAuth.token);
    assert.equal(ov.status, 200);
    assert.ok(Number(ov.data.activeDocumentCount) >= 3);
    assert.ok(Number(ov.data.profileCount) >= 4);
    assert.ok(Number(ov.data.activeRuleCount) >= 4);
    assert.ok(Number(ov.data.activeTemplateCount) >= 2);

    // 4. Document upload with clause-aware chunking + hard 现行有效/已废止 search switch
    const createdDoc = await ctx.api('POST', '/knowledge/documents', execAuth.token, {
      bucket: '制度与红线',
      title: '2026年储能设备采购补充红线',
      version: 'v2026.2',
      tags: ['储能', '质保金'],
      effectiveDate: '2026-12-01',
      rawContent:
        '第一条 质保金底线\n储能电池系统采购合同必须保留不少于10%质保金，质保期不少于36个月。\n\n第二条 违约责任封顶\n我方承担的累计违约金上限不得超过合同总额的10%。',
    });
    assert.equal(createdDoc.status, 201);
    const docId = String(createdDoc.data.id);
    const chunks = createdDoc.data.chunks as Array<{ heading: string; content: string }>;
    assert.ok(Array.isArray(chunks) && chunks.length >= 2, 'Should split into >=2 clause chunks');

    // Search effective-only should find the new document
    const searchActive = await ctx.api(
      'GET',
      `/knowledge/search?q=${encodeURIComponent('储能电池系统')}`,
      execAuth.token
    );
    assert.equal(searchActive.status, 200);
    const activeHits = searchActive.data.hits as Array<{ id: string }>;
    assert.ok(activeHits.some((h) => h.id === docId), 'Active doc should appear in default search');

    // Mark document as 已废止 -> default search must exclude it, includeObsolete=true must include it
    const patchObsolete = await ctx.api('PATCH', `/knowledge/documents/${docId}`, execAuth.token, {
      status: '已废止',
    });
    assert.equal(patchObsolete.status, 200);
    assert.equal(patchObsolete.data.status, '已废止');

    const searchAfterObsolete = await ctx.api(
      'GET',
      `/knowledge/search?q=${encodeURIComponent('储能电池系统')}`,
      execAuth.token
    );
    assert.equal(searchAfterObsolete.status, 200);
    assert.ok(
      !(searchAfterObsolete.data.hits as Array<{ id: string }>).some((h) => h.id === docId),
      'Obsolete document must be strictly excluded from default search'
    );

    const searchWithObsolete = await ctx.api(
      'GET',
      `/knowledge/search?q=${encodeURIComponent('储能电池系统')}&includeObsolete=true`,
      execAuth.token
    );
    assert.ok(
      (searchWithObsolete.data.hits as Array<{ id: string }>).some((h) => h.id === docId),
      'Obsolete document should appear only when includeObsolete=true'
    );

    // 5. Business Profile CSV batch import + Alias resolution
    const csvImport = await ctx.api('POST', '/knowledge/profiles/import-csv', execAuth.token, {
      defaultKind: '客户',
      csvText:
        '名称,别名,简介,关键属性,踩坑提醒\n江苏滨海新能源投资有限公司,滨海新能/JSBH-09,苏北工商业光伏业主,授信额度:600万;账期:月结45天,发票必须附带签收单原件',
    });
    assert.equal(csvImport.status, 201);
    const imported = csvImport.data.imported as Array<{ id: string; name: string }>;
    assert.equal(imported.length, 1);
    assert.equal(imported[0].name, '江苏滨海新能源投资有限公司');

    const aliasRes = await ctx.api('POST', '/knowledge/profiles/resolve-alias', execAuth.token, {
      text: 'JSBH-09',
    });
    assert.equal(aliasRes.status, 200);
    const matches = aliasRes.data.matches as Array<{ profile: { name: string }; matchedAlias: string }>;
    assert.ok(matches.length >= 1 && matches[0].profile.name === '江苏滨海新能源投资有限公司');

    // 6. Department write scope isolation (403 on cross-department write by department-scoped user)
    const crossDeptAttempt = await ctx.api('POST', '/knowledge/profiles', engAuth.token, {
      kind: '客户',
      name: '跨部门越权测试客户',
      departmentId: 'DEPT-OTHER-999',
    });
    assert.equal(crossDeptAttempt.status, 403);

    // 7. Fail-Closed 503 when distilling rules without real LLM key configured
    const distillNoLlm = await ctx.api(
      'POST',
      '/knowledge/rules/distill-from-document',
      execAuth.token,
      {
        scenario: '采购合同',
        sourceTitle: '历史法务批注样本',
        content:
          '第三条 付款条件：【法务批注：严禁全款预付，预付款最高不得超过30%，且必须凭等额发票及到货验收单支付尾款】。',
      }
    );
    assert.equal(distillNoLlm.status, 503);
    assert.equal(distillNoLlm.data.code, 'LLM_NOT_CONFIGURED');

    // 8. Template zero-hallucination slot preview pulls real structured profile + effective knowledge chunks
    const tplList = await ctx.api('GET', '/knowledge/templates', execAuth.token);
    assert.equal(tplList.status, 200);
    const templates = tplList.data.templates as Array<{ id: string; name: string }>;
    assert.ok(templates.length >= 1);

    const preview = await ctx.api(
      'POST',
      `/knowledge/templates/${templates[0].id}/preview-slots`,
      execAuth.token,
      {
        projectTitle: '2026年苏北10MW分布式光伏总包投标',
        targetProfileId: imported[0].id,
      }
    );
    assert.equal(preview.status, 200);
    const renderedDocument = String(preview.data.renderedDocument || '');
    const previewSlots = preview.data.slots as Array<{ zeroHallucination: boolean; provenance: string }>;
    assert.ok(renderedDocument.includes('2026年苏北10MW分布式光伏总包投标'));
    assert.ok(
      previewSlots.some((s) => s.zeroHallucination && s.provenance.includes('真实档案卡直填')),
      'At least one slot should deterministically fill from structured business profiles'
    );

    // 9. Verify append-only hash-chained audit logs captured Knowledge Hub mutations
    const auditRows = ctx.instance.db.db
      .prepare(`SELECT action FROM audit_logs WHERE action LIKE '%知识%' OR action LIKE '%台账%'`)
      .all() as Array<{ action: string }>;
    assert.ok(auditRows.length >= 3, 'Knowledge Hub mutations must write append-only audit logs');
    const integrity = ctx.instance.db.verifyAuditLogIntegrity();
    assert.equal(integrity.chainValid, true, 'Audit log hash chain must remain valid');
  } finally {
    await ctx.close();
  }
});
