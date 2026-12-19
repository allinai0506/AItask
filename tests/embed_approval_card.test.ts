import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { isEmbedOriginAllowed, resolveEmbedSecurityPolicy } from '../server/security/embedPolicy';

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

async function withServer(
  options: { enabledPacks?: string; embedAllowedOrigins?: string },
  fn: (baseUrl: string, ctx: ReturnType<typeof createHAFlowApp>) => Promise<void>
): Promise<void> {
  const ctx = createHAFlowApp({
    dbPath: ':memory:',
    enabledPacks: options.enabledPacks,
    embedAllowedOrigins: options.embedAllowedOrigins,
    checkStaticAssets: false,
  });
  const server = http.createServer(ctx.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl, ctx);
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
  assert.equal(res.status, 200);
  const data = (await res.json()) as { token: string };
  assert.ok(data.token);
  return data.token;
}

describe('Phase 2: Weaver E9 Embedded Approval Card (/embed/approval-card)', () => {
  it('1. Enforces strict HAFLOW_EMBED_ALLOWED_ORIGINS parsing (rejects wildcards, invalid schemes, paths)', () => {
    const empty = resolveEmbedSecurityPolicy('');
    assert.equal(empty.configured, false);
    assert.deepEqual(empty.allowedOrigins, []);
    assert.equal(empty.frameAncestorsDirective, `'self'`);
    assert.equal(isEmbedOriginAllowed('https://oa.xinghai.internal', empty), false);
    assert.equal(isEmbedOriginAllowed('http://127.0.0.1:3000', empty, 'http://127.0.0.1:3000'), true);

    const mixed = resolveEmbedSecurityPolicy(
      'https://oa.xinghai.internal, *, javascript:alert(1), https://oa2.xinghai.internal/subpath, http://e9.corp.local:8080?x=1, http://e9.corp.local:8080'
    );
    assert.equal(mixed.configured, true);
    assert.deepEqual(mixed.allowedOrigins, ['https://oa.xinghai.internal', 'http://e9.corp.local:8080']);
    assert.deepEqual(mixed.rejectedTokens, [
      '*',
      'javascript:alert(1)',
      'https://oa2.xinghai.internal/subpath',
      'http://e9.corp.local:8080?x=1',
    ]);
    assert.equal(mixed.frameAncestorsDirective, `'self' https://oa.xinghai.internal http://e9.corp.local:8080`);
    assert.equal(isEmbedOriginAllowed('https://oa.xinghai.internal', mixed), true);
    assert.equal(isEmbedOriginAllowed('https://evil.example.com', mixed), false);
  });

  it('2. Scopes Content-Security-Policy frame-ancestors strictly to /embed and /embed/* routes', async () => {
    await withServer(
      { enabledPacks: 'e9-lite', embedAllowedOrigins: 'https://oa.xinghai.internal' },
      async (baseUrl, ctx) => {
        ctx.app.get('/embed/approval-card', (_req, res) => {
          res.type('html').send('<!doctype html><title>Embed</title>');
        });
        ctx.app.get('/', (_req, res) => {
          res.type('html').send('<!doctype html><title>Main</title>');
        });

        const capsRes = await fetch(`${baseUrl}/api/system/capabilities`);
        assert.equal(capsRes.status, 200);
        const caps = (await capsRes.json()) as {
          embed?: {
            configured: boolean;
            allowedOrigins: string[];
            frameAncestorsDirective: string;
          };
        };
        assert.equal(caps.embed?.configured, true);
        assert.deepEqual(caps.embed?.allowedOrigins, ['https://oa.xinghai.internal']);
        assert.equal(caps.embed?.frameAncestorsDirective, `'self' https://oa.xinghai.internal`);

        // /embed/approval-card carries scoped frame-ancestors header
        const embedRes = await fetch(`${baseUrl}/embed/approval-card`);
        assert.equal(embedRes.status, 200);
        const embedCsp = embedRes.headers.get('content-security-policy') || '';
        assert.equal(embedCsp, `frame-ancestors 'self' https://oa.xinghai.internal`);

        // / does NOT carry frame-ancestors header (keeps preview iframe & main app compatible)
        const rootRes = await fetch(`${baseUrl}/`);
        assert.equal(rootRes.status, 200);
        const rootCsp = rootRes.headers.get('content-security-policy') || '';
        assert.ok(!rootCsp.includes('frame-ancestors'), '主站 / 不应附加 frame-ancestors 限制');
      }
    );
  });

  it('3. Pre-reviews external E9 items with auth, validation, guardrails, knowledge citations, and honest AI Fail-Closed', async () => {
    await withServer(
      { enabledPacks: 'e9-lite', embedAllowedOrigins: 'https://oa.xinghai.internal' },
      async (baseUrl) => {
        // Unauthenticated -> 401
        const unauthRes = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: '测试审批单' }),
        });
        assert.equal(unauthRes.status, 401);

        const token = await loginAsExecutive(baseUrl);
        const headers = {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        };

        // Missing title -> 400
        const badRes = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ content: '无标题内容' }),
        });
        assert.equal(badRes.status, 400);

        // Seed an active corporate knowledge review rule for citation matching
        const ruleRes = await fetch(`${baseUrl}/api/knowledge/rules`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            title: '大额合同付款需附比价与免责审查',
            scenario: '采购合同',
            severity: '红线必拦',
            policyRef: '《合同与资金内控管理办法》第 4.2 条',
            checkCriteria: '合同付款超过 10 万元或包含免责协议时，必须核验三方比价单与历史验收纪要。',
            suggestedClause: '请补交三方比价单与法务免责条款评审意见后再提交付款。',
            status: '已启用',
          }),
        });
        assert.equal(ruleRes.status, 201);

        // High-amount contract/payment with useAi: true (LLM unconfigured -> honest not_configured)
        const preRes = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            externalId: 'E9-TEST-0088',
            sourceSystem: 'weaver_oa_e9',
            processName: '合同用印与大额付款审批',
            applicant: '林志远',
            amountWan: 18.5,
            title: '华东数据中心 UPS 维保合同付款审批',
            content: '本次合同金额 18.5 万元，供应商要求签署补充免责协议，未附采购比价单。',
            useAi: true,
          }),
        });
        assert.equal(preRes.status, 200);
        const body = (await preRes.json()) as {
          item: {
            targetId: string;
            decision: string;
            riskFlags: string[];
            reason: string;
          };
          matchedKnowledgeRefs: Array<{ title: string; policyRef: string }>;
          aiStatus: string;
        };
        assert.equal(body.item.targetId, 'E9-TEST-0088');
        assert.equal(body.item.decision, 'must_review');
        assert.ok(body.item.riskFlags.some((f) => f.includes('18.5')), '应标记识别金额风险标签');
        assert.ok(
          body.matchedKnowledgeRefs.some((r) => r.title.includes('大额合同付款')),
          '启用 pack-knowledge 时应引用匹配的启用中审查规则'
        );
        if (!process.env.GEMINI_API_KEY && !process.env.LLM_API_KEY) {
          assert.equal(body.aiStatus, 'not_configured');
        }
      }
    );
  });

  it('4. Gates POST /api/approval-agent/embed-pre-review behind pack-approval', async () => {
    await withServer({ enabledPacks: 'knowledge-only' }, async (baseUrl) => {
      const token = await loginAsExecutive(baseUrl);
      const res = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: '合同审批单' }),
      });
      assert.equal(res.status, 404);
      const body = (await res.json()) as { code?: string; pack?: string };
      assert.equal(body.code, 'CAPABILITY_PACK_DISABLED');
      assert.equal(body.pack, 'pack-approval');
    });
  });

  it('5. Issues single-use 60s embed SSO tickets, enforces purpose/origin binding, prevents replay, and never logs raw ticket', async () => {
    await withServer(
      { enabledPacks: 'e9-lite', embedAllowedOrigins: 'https://oa.xinghai.internal' },
      async (baseUrl, ctx) => {
        // Unauthenticated mint -> 401
        const unauthRes = await fetch(`${baseUrl}/api/auth/embed-ticket`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ purpose: 'embed_approval_card' }),
        });
        assert.equal(unauthRes.status, 401);

        const token = await loginAsExecutive(baseUrl);
        const authHeaders = {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        };

        // Invalid purpose -> 400
        const badPurpose = await fetch(`${baseUrl}/api/auth/embed-ticket`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ purpose: 'admin_takeover' }),
        });
        assert.equal(badPurpose.status, 400);

        // Disallowed targetOrigin -> 403
        const badOrigin = await fetch(`${baseUrl}/api/auth/embed-ticket`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ purpose: 'embed_approval_card', targetOrigin: 'https://evil.example.com' }),
        });
        assert.equal(badOrigin.status, 403);
        const badOriginBody = (await badOrigin.json()) as { code?: string };
        assert.equal(badOriginBody.code, 'EMBED_ORIGIN_NOT_ALLOWED');

        // Happy path: issue ticket bound to allowed origin (attempting spoofed userId in body must be ignored)
        const mintRes = await fetch(`${baseUrl}/api/auth/embed-ticket`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            purpose: 'embed_approval_card',
            targetOrigin: 'https://oa.xinghai.internal',
            externalId: 'E9-SSO-001',
            userId: 'usr-someone-else',
          }),
        });
        assert.equal(mintRes.status, 201);
        assert.equal(mintRes.headers.get('cache-control'), 'no-store');
        const minted = (await mintRes.json()) as { ticket: string; expiresInSeconds: number; embedUrlPath: string };
        assert.ok(minted.ticket.length >= 24);
        assert.equal(minted.expiresInSeconds, 60);
        assert.equal(minted.embedUrlPath, '/embed/approval-card');

        // Exchange succeeds once and returns HttpOnly cookie + real session for the minting user (shen.mz@xinghai.cn)
        const exRes = await fetch(`${baseUrl}/api/auth/embed-exchange`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://oa.xinghai.internal',
          },
          body: JSON.stringify({ ticket: minted.ticket, purpose: 'embed_approval_card' }),
        });
        assert.equal(exRes.status, 200);
        assert.equal(exRes.headers.get('cache-control'), 'no-store');
        const setCookie = exRes.headers.get('set-cookie') || '';
        assert.ok(setCookie.includes('HttpOnly'), '换票响应应下发 HttpOnly 会话 Cookie');
        const exchanged = (await exRes.json()) as {
          token: string;
          authMethod: string;
          user: { email: string };
        };
        assert.equal(exchanged.authMethod, 'embed_ticket');
        assert.equal(exchanged.user.email, 'shen.mz@xinghai.cn');

        // Replay must fail immediately -> 401
        const replayRes = await fetch(`${baseUrl}/api/auth/embed-exchange`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://oa.xinghai.internal' },
          body: JSON.stringify({ ticket: minted.ticket, purpose: 'embed_approval_card' }),
        });
        assert.equal(replayRes.status, 401);

        // Exchanged token can immediately call /api/approval-agent/embed-pre-review
        const preRes = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${exchanged.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            externalId: 'E9-SSO-001',
            title: '免登副驾测试采购合同审批',
            amountWan: 12,
          }),
        });
        assert.equal(preRes.status, 200);

        // Mismatched purpose consumes & rejects ticket -> 403, then replay -> 401
        const mint2 = (await (
          await fetch(`${baseUrl}/api/auth/embed-ticket`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ purpose: 'copilot_sidepanel' }),
          })
        ).json()) as { ticket: string };
        const mismatchPurpose = await fetch(`${baseUrl}/api/auth/embed-exchange`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket: mint2.ticket, purpose: 'embed_approval_card' }),
        });
        assert.equal(mismatchPurpose.status, 403);
        const afterMismatch = await fetch(`${baseUrl}/api/auth/embed-exchange`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket: mint2.ticket, purpose: 'copilot_sidepanel' }),
        });
        assert.equal(afterMismatch.status, 401);

        // Mismatched browser Origin header consumes & rejects ticket -> 403
        const mint3 = (await (
          await fetch(`${baseUrl}/api/auth/embed-ticket`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ purpose: 'embed_approval_card', targetOrigin: 'https://oa.xinghai.internal' }),
          })
        ).json()) as { ticket: string };
        const mismatchOrigin = await fetch(`${baseUrl}/api/auth/embed-exchange`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.com' },
          body: JSON.stringify({ ticket: mint3.ticket, purpose: 'embed_approval_card' }),
        });
        assert.equal(mismatchOrigin.status, 403);

        // Audit logs must NEVER contain raw ticket values
        const logsText = JSON.stringify(ctx.db.getAuditLogs());
        assert.ok(!logsText.includes(minted.ticket), '审计日志严禁泄露明文免登票据');
        assert.ok(!logsText.includes(mint2.ticket), '审计日志严禁泄露明文免登票据');
        assert.ok(!logsText.includes(mint3.ticket), '审计日志严禁泄露明文免登票据');
        assert.ok(logsText.includes('签发一次性嵌入免登票据'), '审计日志应记录票据签发');
        assert.ok(logsText.includes('一次性嵌入免登票据换发会话'), '审计日志应记录票据换发');
      }
    );
  });
});
