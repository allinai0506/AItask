import assert from 'node:assert/strict';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { EnterpriseLLMClient, LLMCallOptions, LLMCallResult, LLMConfigurationError } from '../server/llm/llmClient';

class UnconfiguredDocStudioLLMClient extends EnterpriseLLMClient {
  public override async generateJson<T>(): Promise<never> {
    throw new LLMConfigurationError('测试环境未配置真实大模型密钥，按 Fail-Closed 策略返回 503');
  }
}

class StubDocStudioLLMClient extends EnterpriseLLMClient {
  public lastPrompt = '';
  public override async generateJson<T>(options: LLMCallOptions): Promise<LLMCallResult<T>> {
    this.lastPrompt = options.userPrompt;
    if (options.systemInstruction.includes('合规官')) {
      return {
        model: 'stub-compliance-model',
        provider: 'gemini',
        latencyMs: 12,
        data: {
          riskLevel: '高风险',
          summary: '检测到预付款超红线且违约金未设封顶。',
          findings: [
            {
              ruleId: 'KBR-001',
              ruleTitle: '采购预付款比例上限与质保金保留红线',
              severity: '红线必拦',
              quote: '合同签订后支付 50% 预付款，不预留质保金。',
              riskAnalysis: '预付款超出 30% 上限且缺失质保金。',
              suggestedRewrite: '预付款不超过 20%，保留 5% 质保金。',
              policyRef: '《2026年物资采购与付款红线管理办法》',
            },
          ],
        } as unknown as T,
      };
    }
    return {
      model: 'stub-drafting-model',
      provider: 'gemini',
      latencyMs: 15,
      data: {
        slots: {
          technical_plan: '围绕 90 天并网目标倒排工期，落实屋顶防渗漏双层密封工艺与 2 小时本地运维响应机制。',
          implementation_plan: '按组件到货、支架安装、并网调试三阶段闭环管控。',
        },
      } as unknown as T,
    };
  }
}

async function bootServer(llmClient: EnterpriseLLMClient) {
  const instance = createHAFlowApp({ dbPath: ':memory:', llmClient });
  const server = instance.app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  const demoPassword = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

  const login = async (identifier: string) => {
    const resp = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password: demoPassword }),
    });
    assert.equal(resp.status, 200);
    return (await resp.json()) as { token: string; user: { id: string; departmentId: string } };
  };

  const api = async (method: string, path: string, token?: string, body?: unknown) => {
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
    login,
    api,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      instance.db.close();
    },
  };
}

test('Smart Doc Studio: Fail-Closed 503 when LLM unconfigured, zero-hallucination-only works deterministically without LLM', async () => {
  const ctx = await bootServer(new UnconfiguredDocStudioLLMClient());
  try {
    // 1. Auth required
    assert.equal((await ctx.api('GET', '/doc-studio/overview')).status, 401);

    const exec = await ctx.login('usr-shen');
    const eng = await ctx.login('usr-he');

    // 2. Seeded overview & records present
    const ov = await ctx.api('GET', '/doc-studio/overview', exec.token);
    assert.equal(ov.status, 200);
    assert.ok(Number(ov.data.totalReviews) >= 1);
    assert.ok(Number(ov.data.totalDrafts) >= 1);

    // 3. Compliance review fails closed with 503 when LLM unconfigured
    const revFail = await ctx.api('POST', '/doc-studio/reviews/run', exec.token, {
      scenario: '采购合同',
      title: '无密钥阻断测试合同',
      sourceText: '甲方支付50%预付款，发货前付清全款，不预留质保金，违约金不设上限。',
    });
    assert.equal(revFail.status, 503);
    assert.equal(revFail.data.code, 'LLM_NOT_CONFIGURED');

    // 4. Zero-hallucination-only draft succeeds without calling LLM
    const tpls = await ctx.api('GET', '/knowledge/templates', exec.token);
    const firstTplId = String((tpls.data.templates as Array<{ id: string }>)[0].id);

    const detDraft = await ctx.api('POST', '/doc-studio/drafts/generate', exec.token, {
      templateId: firstTplId,
      projectTitle: '2026年零幻觉直填测试标书',
      mode: 'zero_hallucination_only',
    });
    assert.equal(detDraft.status, 201);
    assert.equal(detDraft.data.generationMode, 'zero_hallucination_only');
    assert.ok(String(detDraft.data.renderedContent).includes('2026年零幻觉直填测试标书'));

    // 5. AI-assisted draft fails closed with 503 when template has llm_generate slots and LLM unconfigured
    const aiDraftFail = await ctx.api('POST', '/doc-studio/drafts/generate', exec.token, {
      templateId: firstTplId,
      projectTitle: '2026年AI起草阻断测试',
      mode: 'ai_assisted',
    });
    assert.equal(aiDraftFail.status, 503);
    assert.equal(aiDraftFail.data.code, 'LLM_NOT_CONFIGURED');

    // 6. Cross-department write blocked with 403
    const crossDept = await ctx.api('POST', '/doc-studio/drafts/generate', eng.token, {
      templateId: firstTplId,
      projectTitle: '跨部门越权生成测试',
      departmentId: 'DEPT-FOREIGN-999',
      mode: 'zero_hallucination_only',
    });
    assert.equal(crossDept.status, 403);
  } finally {
    await ctx.close();
  }
});

test('Smart Doc Studio: End-to-end compliance review with alias detection, finding disposition, seven-elements todo gate, AI draft & send-to-review loop, and hash-chained audit logs', async () => {
  const stubLlm = new StubDocStudioLLMClient();
  const ctx = await bootServer(stubLlm);
  try {
    const exec = await ctx.login('usr-shen');

    // 1. Run compliance review mentioning a known alias ("隆基乐叶" / "国网华北")
    const revRes = await ctx.api('POST', '/doc-studio/reviews/run', exec.token, {
      scenario: '采购合同',
      title: '隆基组件采购协议审查',
      sourceText:
        '卖方为隆基乐叶光伏科技有限公司。合同签订后支付 50% 预付款，不预留质保金，争议提交卖方所在地法院。',
    });
    assert.equal(revRes.status, 201);
    assert.equal(revRes.data.riskLevel, '高风险');
    assert.equal(revRes.data.llmModel, 'stub-compliance-model');
    const findings = revRes.data.findings as Array<{ id: string; severity: string }>;
    assert.equal(findings.length, 1);
    assert.equal(findings[0].severity, '红线必拦');
    // Keep this independent of prompt headings; verify the actual scoped rule and its criterion.
    assert.match(stubLlm.lastPrompt, /\[规则:KBR-001\]\[红线必拦\][^\n]*预付款比例不得超过合同含税总价的 30%/);
    assert.doesNotMatch(stubLlm.lastPrompt, /\[规则:KBR-002\]/);

    const reviewId = String(revRes.data.id);
    const findingId = findings[0].id;

    // 2. Update finding disposition
    const dispRes = await ctx.api(
      'PATCH',
      `/doc-studio/reviews/${reviewId}/findings/${findingId}`,
      exec.token,
      { disposition: '已采纳改写' }
    );
    assert.equal(dispRes.status, 200);
    const updatedFindings = dispRes.data.findings as Array<{ id: string; disposition: string }>;
    assert.equal(updatedFindings[0].disposition, '已采纳改写');

    // 3. Convert review to rectification todo WITHOUT owner/dates/project -> MUST obey Seven Elements Gate (status = '待确认', no fabricated owner!)
    const todoDraftRes = await ctx.api('POST', `/doc-studio/reviews/${reviewId}/create-todo`, exec.token, {});
    assert.equal(todoDraftRes.status, 201);
    assert.equal(todoDraftRes.data.sevenElementsComplete, false);
    const createdWi = todoDraftRes.data.workItem as { status: string; ownerId: string; dueDate: string };
    assert.equal(createdWi.status, '待确认');
    assert.equal(createdWi.ownerId, '');
    assert.equal(createdWi.dueDate, '');

    // 4. Generate AI-assisted draft + edit + send directly to compliance review
    const tpls = await ctx.api('GET', '/knowledge/templates', exec.token);
    const firstTplId = String((tpls.data.templates as Array<{ id: string }>)[0].id);

    const aiDraft = await ctx.api('POST', '/doc-studio/drafts/generate', exec.token, {
      templateId: firstTplId,
      projectTitle: '2026年华东15MW分布式EPC标书',
      requirementsText: '工期90天，强调屋顶防水与2小时运维响应。',
      mode: 'ai_assisted',
    });
    assert.equal(aiDraft.status, 201);
    const draftId = String(aiDraft.data.id);

    const savedDraft = await ctx.api('PATCH', `/doc-studio/drafts/${draftId}`, exec.token, {
      renderedContent: `${String(aiDraft.data.renderedContent)}\n\n补充承诺：严格执行企业红线标准。`,
      status: '已定稿',
    });
    assert.equal(savedDraft.status, 200);
    assert.equal(savedDraft.data.status, '已定稿');

    // Send generated draft to compliance review -> auto links draft status to 已送审
    const loopReview = await ctx.api('POST', '/doc-studio/reviews/run', exec.token, {
      title: '标书成稿送审',
      scenario: '标书合规检查',
      sourceText: String(savedDraft.data.renderedContent),
      sourceDraftId: draftId,
    });
    assert.equal(loopReview.status, 201);

    const draftsAfter = await ctx.api('GET', '/doc-studio/drafts', exec.token);
    const linkedDraft = (draftsAfter.data.drafts as Array<{ id: string; status: string; linkedReviewId: string }>).find(
      (d) => d.id === draftId
    );
    assert.equal(linkedDraft?.status, '已送审');
    assert.equal(linkedDraft?.linkedReviewId, loopReview.data.id);

    // 5. Hash-chained append-only audit log integrity remains valid
    const integrity = ctx.instance.db.verifyAuditLogIntegrity();
    assert.equal(integrity.chainValid, true);
  } finally {
    await ctx.close();
  }
});
