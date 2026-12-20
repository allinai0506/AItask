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

  it('6. Persists embed pre-review ledger rows, computes transparent ROI stats, isolates user ownership (403), and distills rules', async () => {
    await withServer(
      { enabledPacks: 'e9-lite', embedAllowedOrigins: 'https://oa.xinghai.internal' },
      async (baseUrl, ctx) => {
        const execToken = await loginAsExecutive(baseUrl);
        const execHeaders = { Authorization: `Bearer ${execToken}`, 'Content-Type': 'application/json' };

        // Login as a second non-enterprise user (MEMBER) to verify ownership isolation
        const memberLogin = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: 'lin.zy@xinghai.cn', password: DEMO_PASSWORD }),
        });
        assert.equal(memberLogin.status, 200);
        const memberToken = ((await memberLogin.json()) as { token: string }).token;
        const memberHeaders = { Authorization: `Bearer ${memberToken}`, 'Content-Type': 'application/json' };

        // Unauthenticated ledger access -> 401
        const unauthLedger = await fetch(`${baseUrl}/api/approval-agent/embed-ledger`);
        assert.equal(unauthLedger.status, 401);

        // Run 3 external pre-reviews as executive
        const r1 = (await (
          await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
            method: 'POST',
            headers: execHeaders,
            body: JSON.stringify({
              externalId: 'E9-ROI-1',
              processName: '常规采购审批',
              title: '办公耗材采购申请',
              amountWan: 0.8,
              evidenceCount: 2,
            }),
          })
        ).json()) as { ledgerId?: string; item: { suggestedNote: string } };
        const r2 = (await (
          await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
            method: 'POST',
            headers: execHeaders,
            body: JSON.stringify({
              externalId: 'E9-ROI-2',
              processName: '合同用印与大额付款审批',
              title: '逆变器维保大额合同付款',
              amountWan: 22.0,
              evidenceCount: 1,
            }),
          })
        ).json()) as { ledgerId?: string; item: { decision: string } };
        const r3 = (await (
          await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
            method: 'POST',
            headers: execHeaders,
            body: JSON.stringify({
              externalId: 'E9-ROI-3',
              processName: '差旅报销审批',
              title: '临时出差费用报销',
              amountWan: 0.3,
              evidenceCount: 1,
            }),
          })
        ).json()) as { ledgerId?: string };

        assert.ok(r1.ledgerId && r1.ledgerId.startsWith('epl-'));
        assert.ok(r2.ledgerId && r2.ledgerId.startsWith('epl-'));
        assert.ok(r3.ledgerId && r3.ledgerId.startsWith('epl-'));
        assert.equal(r2.item.decision, 'must_review');

        // Invalid feedback action -> 400
        const badAction = await fetch(`${baseUrl}/api/approval-agent/embed-ledger/${r1.ledgerId}/feedback`, {
          method: 'POST',
          headers: execHeaders,
          body: JSON.stringify({ action: 'magic_auto_sign' }),
        });
        assert.equal(badAction.status, 400);

        // Non-existent ledger -> 404
        const missingFb = await fetch(`${baseUrl}/api/approval-agent/embed-ledger/epl-missing/feedback`, {
          method: 'POST',
          headers: execHeaders,
          body: JSON.stringify({ action: 'ignored' }),
        });
        assert.equal(missingFb.status, 404);

        // Cross-user feedback / distill / enterprise scope must be denied with 403
        const crossFb = await fetch(`${baseUrl}/api/approval-agent/embed-ledger/${r1.ledgerId}/feedback`, {
          method: 'POST',
          headers: memberHeaders,
          body: JSON.stringify({ action: 'adopted_direct' }),
        });
        assert.equal(crossFb.status, 403);

        const crossDistill = await fetch(`${baseUrl}/api/approval-agent/embed-ledger/${r2.ledgerId}/distill-rule`, {
          method: 'POST',
          headers: memberHeaders,
          body: JSON.stringify({ name: '越权沉淀' }),
        });
        assert.equal(crossDistill.status, 403);

        const crossEnterprise = await fetch(`${baseUrl}/api/approval-agent/embed-ledger?scope=enterprise`, {
          headers: memberHeaders,
        });
        assert.equal(crossEnterprise.status, 403);

        // Record direct, edited, and ignored feedback as owner
        assert.equal(
          (
            await fetch(`${baseUrl}/api/approval-agent/embed-ledger/${r1.ledgerId}/feedback`, {
              method: 'POST',
              headers: execHeaders,
              body: JSON.stringify({ action: 'adopted_direct', finalOpinion: r1.item.suggestedNote }),
            })
          ).status,
          200
        );
        assert.equal(
          (
            await fetch(`${baseUrl}/api/approval-agent/embed-ledger/${r2.ledgerId}/feedback`, {
              method: 'POST',
              headers: execHeaders,
              body: JSON.stringify({ action: 'adopted_edited', finalOpinion: '请补齐三方比价单后再提交付款会签' }),
            })
          ).status,
          200
        );
        assert.equal(
          (
            await fetch(`${baseUrl}/api/approval-agent/embed-ledger/${r3.ledgerId}/feedback`, {
              method: 'POST',
              headers: execHeaders,
              body: JSON.stringify({ action: 'ignored' }),
            })
          ).status,
          200
        );

        // Verify ROI stats math (direct*3 + edited*1.5 = 4.5 min, adoptionRate = 2/3 = 66.7%)
        const ledgerRes = await fetch(`${baseUrl}/api/approval-agent/embed-ledger`, { headers: execHeaders });
        assert.equal(ledgerRes.status, 200);
        const ledgerData = (await ledgerRes.json()) as {
          canViewEnterprise: boolean;
          stats: {
            totalCount: number;
            adoptedDirectCount: number;
            adoptedEditedCount: number;
            ignoredCount: number;
            feedbackCount: number;
            adoptionRate: number;
            estimatedMinutesSaved: number;
            highRiskCount: number;
            distilledCount: number;
            formulaLabel: string;
          };
          entries: Array<{ id: string; feedbackAction: string | null; finalOpinion: string | null }>;
        };
        assert.equal(ledgerData.canViewEnterprise, true);
        assert.equal(ledgerData.stats.totalCount, 3);
        assert.equal(ledgerData.stats.adoptedDirectCount, 1);
        assert.equal(ledgerData.stats.adoptedEditedCount, 1);
        assert.equal(ledgerData.stats.ignoredCount, 1);
        assert.equal(ledgerData.stats.feedbackCount, 3);
        assert.equal(ledgerData.stats.adoptionRate, 66.7);
        assert.equal(ledgerData.stats.estimatedMinutesSaved, 4.5);
        assert.ok(ledgerData.stats.highRiskCount >= 1);
        assert.ok(ledgerData.stats.formulaLabel.includes('3 分钟'));

        // Distill rule from edited entry r2
        const distillRes = await fetch(`${baseUrl}/api/approval-agent/embed-ledger/${r2.ledgerId}/distill-rule`, {
          method: 'POST',
          headers: execHeaders,
          body: JSON.stringify({
            name: 'E9 维保合同付款必查比价单',
            priority: 20,
            decision: 'must_review',
            conditions: { sourceSystems: ['泛微OA'], keywords: ['维保', '比价'] },
            suggestedNote: '请补齐三方比价单后再提交付款会签',
          }),
        });
        assert.equal(distillRes.status, 201);
        const distilled = (await distillRes.json()) as {
          rule: { id: string; sourceOrigin: string; name: string };
          entry: { id: string; distilledRuleId: string | null };
        };
        assert.equal(distilled.rule.sourceOrigin, 'distilled');
        assert.equal(distilled.entry.distilledRuleId, distilled.rule.id);

        // Confirm distilledCount increments and member cannot see executive's rows
        const afterExec = (await (
          await fetch(`${baseUrl}/api/approval-agent/embed-ledger`, { headers: execHeaders })
        ).json()) as { stats: { distilledCount: number } };
        assert.equal(afterExec.stats.distilledCount, 1);

        const memberSelf = (await (
          await fetch(`${baseUrl}/api/approval-agent/embed-ledger`, { headers: memberHeaders })
        ).json()) as { canViewEnterprise: boolean; stats: { totalCount: number } };
        assert.equal(memberSelf.canViewEnterprise, false);
        assert.equal(memberSelf.stats.totalCount, 0);

        const auditText = JSON.stringify(ctx.db.getAuditLogs());
        assert.ok(auditText.includes('记录外部预审采纳反馈'));
        assert.ok(auditText.includes('越权提交他人预审台账反馈被拦截'));
      }
    );
  });

  it('7. Supports /embed/docstudio CSP isolation, embed_docstudio SSO ticket, deterministic quick-check, and honest AI Fail-Closed', async () => {
    await withServer(
      { enabledPacks: 'e9-lite', embedAllowedOrigins: 'https://oa.xinghai.internal' },
      async (baseUrl, ctx) => {
        ctx.app.get('/embed/docstudio', (_req, res) => {
          res.type('html').send('<!doctype html><title>Embed DocStudio</title>');
        });

        // /embed/docstudio carries scoped CSP frame-ancestors
        const pageRes = await fetch(`${baseUrl}/embed/docstudio`);
        assert.equal(pageRes.status, 200);
        assert.equal(
          pageRes.headers.get('content-security-policy'),
          `frame-ancestors 'self' https://oa.xinghai.internal`
        );

        // Unauthenticated quick-check -> 401
        const unauthRes = await fetch(`${baseUrl}/api/doc-studio/embed-quick-check`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scenario: '采购合同', sourceText: '测试合同正文条款至少十个字' }),
        });
        assert.equal(unauthRes.status, 401);

        const token = await loginAsExecutive(baseUrl);
        const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

        // Issue & exchange embed_docstudio ticket -> returns /embed/docstudio path
        const mintRes = await fetch(`${baseUrl}/api/auth/embed-ticket`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ purpose: 'embed_docstudio', targetOrigin: 'https://oa.xinghai.internal' }),
        });
        assert.equal(mintRes.status, 201);
        const minted = (await mintRes.json()) as { ticket: string; embedUrlPath: string; purpose: string };
        assert.equal(minted.embedUrlPath, '/embed/docstudio');
        assert.equal(minted.purpose, 'embed_docstudio');

        const exRes = await fetch(`${baseUrl}/api/auth/embed-exchange`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://oa.xinghai.internal' },
          body: JSON.stringify({ ticket: minted.ticket, purpose: 'embed_docstudio' }),
        });
        assert.equal(exRes.status, 200);
        const exToken = ((await exRes.json()) as { token: string }).token;
        const exHeaders = { Authorization: `Bearer ${exToken}`, 'Content-Type': 'application/json' };

        // Seed active rule + business profile with alias/pitfalls
        assert.equal(
          (
            await fetch(`${baseUrl}/api/knowledge/rules`, {
              method: 'POST',
              headers: exHeaders,
              body: JSON.stringify({
                title: '预付款比例超 30% 及免责条款必拦',
                scenario: '采购合同',
                severity: '红线必拦',
                policyRef: '《采购合同红线指引》第 2.1 条',
                checkCriteria: '合同预付款不得超过 30%，且严禁免除乙方延期交付违约责任。',
                suggestedClause: '请将预付款调整为 ≤30%，并明确延期违约金标准。',
                status: '已启用',
              }),
            })
          ).status,
          201
        );
        assert.equal(
          (
            await fetch(`${baseUrl}/api/knowledge/profiles`, {
              method: 'POST',
              headers: exHeaders,
              body: JSON.stringify({
                kind: '供应商',
                name: '星辰动力设备有限公司',
                aliases: ['星辰动力'],
                pitfalls: '历史项目曾出现延期交付争议，需补充履约保函。',
              }),
            })
          ).status,
          201
        );

        // Quick-check matches redline rule & business profile alias deterministically
        const qcRes = await fetch(`${baseUrl}/api/doc-studio/embed-quick-check`, {
          method: 'POST',
          headers: exHeaders,
          body: JSON.stringify({
            title: '星辰动力设备采购补充协议',
            scenario: '采购合同',
            sourceText: '甲方支付 50% 预付款给星辰动力，且乙方不承担延期交付违约责任。',
          }),
        });
        assert.equal(qcRes.status, 200);
        const qc = (await qcRes.json()) as {
          riskLevel: string;
          matchedRules: Array<{ title: string }>;
          matchedProfiles: Array<{ name: string; matchedAlias: string }>;
          llmConfigured: boolean;
        };
        assert.equal(qc.riskLevel, '高风险');
        assert.ok(qc.matchedRules.some((r) => r.title.includes('预付款比例')));
        assert.ok(qc.matchedProfiles.some((p) => p.matchedAlias === '星辰动力'));

        // Short text -> 400
        const shortRes = await fetch(`${baseUrl}/api/doc-studio/embed-quick-check`, {
          method: 'POST',
          headers: exHeaders,
          body: JSON.stringify({ scenario: '采购合同', sourceText: '过短' }),
        });
        assert.equal(shortRes.status, 400);

        // Full AI review stays strictly Fail-Closed (503) when no LLM key is configured
        if (!process.env.GEMINI_API_KEY && !process.env.LLM_API_KEY) {
          const aiRes = await fetch(`${baseUrl}/api/doc-studio/reviews/run`, {
            method: 'POST',
            headers: exHeaders,
            body: JSON.stringify({
              title: '星辰动力合同',
              scenario: '采购合同',
              sourceText: '甲方应于签订后支付 50% 预付款给星辰动力，且乙方免除延期交付违约责任。',
            }),
          });
          assert.equal(aiRes.status, 503);
        }
      }
    );

    // Gated behind pack-knowledge
    await withServer({ enabledPacks: 'approval-only' }, async (baseUrl) => {
      const token = await loginAsExecutive(baseUrl);
      const res = await fetch(`${baseUrl}/api/doc-studio/embed-quick-check`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenario: '采购合同', sourceText: '测试合同条款至少十个字以上内容。' }),
      });
      assert.equal(res.status, 404);
      const body = (await res.json()) as { code?: string; pack?: string };
      assert.equal(body.code, 'CAPABILITY_PACK_DISABLED');
      assert.equal(body.pack, 'pack-knowledge');
    });
  });

  it('8. Read-only payment pre-review card: exact 999 vs 1,000 amounts, fail-closed missing processId, tri-state evidence, safe URLs', async () => {
    await withServer({ enabledPacks: 'e9-lite' }, async (baseUrl) => {
      const token = await loginAsExecutive(baseUrl);
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

      // 8a. Control A: 999 元 vs 1,000 元 accuracy (both explicit amountYuan and detailText parsing)
      const amt999Res = (await (
        await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            externalId: 'PAY-999',
            processId: 'wf_expense_pay_001',
            processName: '费用款项支付',
            title: '小额办公维修费支付（999元）',
            detailText: '申请支付维修费 999 元。',
            evidenceCount: 1,
            evidenceStatus: 'available',
            evidenceItems: [
              { id: 'ev-1', name: '项目验收证明_PAY999.pdf', category: '验收证明', readStatus: 'ok', url: 'https://oa.xinghai.internal/doc/999' },
            ],
            contactOwner: '林财务',
            returnUrl: 'https://oa.xinghai.internal/request/PAY-999',
            oaStatus: '待审批',
          }),
        })
      ).json()) as {
        item: { decision: string; extractedAmountWan: number };
        paymentPreReview?: {
          readOnly: boolean;
          verdict: string;
          verdictLabel: string;
          amount: { yuan: number; wan: number; display: string };
          basis: { ruleName: string | null; ruleVersion: string | null; evidenceItems: Array<{ safeUrl: string | null }> };
          nextStep: { confirmedOwnerName: string | null; returnUrl: string | null };
        };
      };
      assert.equal(amt999Res.paymentPreReview?.readOnly, true);
      assert.equal(amt999Res.paymentPreReview?.amount.yuan, 999);
      assert.equal(amt999Res.paymentPreReview?.amount.wan, 0.0999);
      assert.equal(amt999Res.item.extractedAmountWan, 0.0999);
      assert.equal(amt999Res.paymentPreReview?.verdict, 'rule_passed');
      assert.equal(amt999Res.paymentPreReview?.verdictLabel, '规则核验通过');
      assert.ok(!amt999Res.paymentPreReview?.verdictLabel.includes('已审批'));
      assert.ok(amt999Res.paymentPreReview?.basis.ruleVersion && amt999Res.paymentPreReview.basis.ruleVersion.length > 0);
      assert.equal(amt999Res.paymentPreReview?.basis.evidenceItems[0].safeUrl, 'https://oa.xinghai.internal/doc/999');
      assert.equal(amt999Res.paymentPreReview?.nextStep.confirmedOwnerName, '林财务');

      const amt1000Res = (await (
        await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            externalId: 'PAY-1000',
            processId: 'wf_expense_pay_001',
            processName: '费用款项支付',
            title: '小额办公维修费支付（1,000元）',
            amountYuan: 1000,
            evidenceCount: 1,
            evidenceStatus: 'available',
            evidenceItems: [
              { id: 'ev-2', name: '项目验收证明_PAY1000.pdf', category: '验收证明', readStatus: 'ok', url: '/mock-oa/attachments/1000.txt' },
            ],
          }),
        })
      ).json()) as {
        paymentPreReview?: {
          amount: { yuan: number; wan: number; display: string };
          nextStep: { confirmedOwnerName: string | null };
        };
      };
      assert.equal(amt1000Res.paymentPreReview?.amount.yuan, 1000);
      assert.equal(amt1000Res.paymentPreReview?.amount.wan, 0.1);
      // Must NOT invent owner name when contactOwner is omitted
      assert.equal(amt1000Res.paymentPreReview?.nextStep.confirmedOwnerName, null);

      // 8b. Control B: Missing trusted processId must NOT match same-name process rule
      const noProcIdRes = (await (
        await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            externalId: 'PAY-NO-PROC',
            processId: '',
            processName: '费用款项支付',
            title: '费用款项支付测试单',
            amountYuan: 999,
            evidenceStatus: 'available',
            evidenceItems: [{ name: '验收证明.pdf', category: '验收证明', readStatus: 'ok', url: '/mock-oa/ok.txt' }],
          }),
        })
      ).json()) as {
        item: { decision: string; matchedRuleId: string | null };
        paymentPreReview?: {
          processIdTrusted: boolean;
          verdict: string;
          reason: string;
          basis: { ruleId: string | null; ruleName: string | null };
        };
      };
      assert.equal(noProcIdRes.paymentPreReview?.processIdTrusted, false);
      assert.equal(noProcIdRes.paymentPreReview?.verdict, 'unverified');
      assert.equal(noProcIdRes.paymentPreReview?.basis.ruleId, null);
      assert.equal(noProcIdRes.item.matchedRuleId, null);
      assert.equal(noProcIdRes.item.decision, 'must_review');
      assert.ok(noProcIdRes.paymentPreReview?.reason.includes('缺少可信流程 ID'));

      // 8c. Confirmed missing acceptance proof -> 待补验收证明
      const missingRes = (await (
        await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            externalId: 'PAY-MISS',
            processId: 'wf_expense_pay_001',
            processName: '费用款项支付',
            title: '缺验收证明付款单',
            amountYuan: 1000,
            evidenceStatus: 'missing',
            contactOwner: '林财务',
          }),
        })
      ).json()) as {
        item: { decision: string };
        paymentPreReview?: {
          verdict: string;
          verdictLabel: string;
          nextStep: { missingItems: string[] };
        };
      };
      assert.equal(missingRes.paymentPreReview?.verdict, 'missing_material');
      assert.equal(missingRes.paymentPreReview?.verdictLabel, '待补验收证明');
      assert.deepEqual(missingRes.paymentPreReview?.nextStep.missingItems, ['验收证明']);
      assert.equal(missingRes.item.decision, 'must_review');

      // 8d. Unknown evidence status with evidenceCount=0 must NOT be inferred as missing
      const unknownEvRes = (await (
        await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            externalId: 'PAY-UNKNOWN',
            processId: 'wf_expense_pay_001',
            processName: '费用款项支付',
            title: '未知附件状态付款单',
            amountYuan: 999,
            evidenceCount: 0,
          }),
        })
      ).json()) as {
        item: { decision: string; riskFlags: string[] };
        paymentPreReview?: { verdict: string; verdictLabel: string };
      };
      assert.equal(unknownEvRes.paymentPreReview?.verdict, 'unverified');
      assert.equal(unknownEvRes.paymentPreReview?.verdictLabel, '未核验');
      assert.ok(!unknownEvRes.item.riskFlags.includes('未见附件佐证'));
      assert.equal(unknownEvRes.item.decision, 'must_review');

      // 8e. Unauthorized / failed attachment read -> 未核验, never treated as missing, never suggests approve, unsafe URLs stripped
      const unauthEvRes = (await (
        await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            externalId: 'PAY-UNAUTH',
            processId: 'wf_expense_pay_001',
            processName: '费用款项支付',
            title: '无权读取附件付款单',
            amountYuan: 1000,
            evidenceStatus: 'unauthorized',
            evidenceItems: [
              { id: 'u1', name: '受限验收证明.pdf', category: '验收证明', authorized: false, readStatus: 'unauthorized', url: 'javascript:alert(1)' },
            ],
            returnUrl: '//evil.example.com/steal',
          }),
        })
      ).json()) as {
        item: { decision: string };
        paymentPreReview?: {
          verdict: string;
          verdictLabel: string;
          basis: { evidenceItems: Array<{ safeUrl: string | null }> };
          nextStep: { returnUrl: string | null };
        };
      };
      assert.equal(unauthEvRes.paymentPreReview?.verdict, 'unverified');
      assert.equal(unauthEvRes.paymentPreReview?.verdictLabel, '未核验');
      assert.equal(unauthEvRes.item.decision, 'must_review');
      assert.equal(unauthEvRes.paymentPreReview?.basis.evidenceItems[0].safeUrl, null);
      assert.equal(unauthEvRes.paymentPreReview?.nextStep.returnUrl, null);

      const failedEvRes = (await (
        await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            externalId: 'PAY-FAIL',
            processId: 'wf_expense_pay_001',
            processName: '费用款项支付',
            title: '附件读取失败付款单',
            amountYuan: 1000,
            evidenceItems: [{ id: 'f1', name: '接口超时验收证明.pdf', category: '验收证明', readStatus: 'failed', url: 'https://oa.xinghai.internal/fail' }],
          }),
        })
      ).json()) as {
        item: { decision: string };
        paymentPreReview?: { verdict: string; verdictLabel: string; basis: { evidenceItems: Array<{ safeUrl: string | null }> } };
      };
      assert.equal(failedEvRes.paymentPreReview?.verdict, 'unverified');
      assert.equal(failedEvRes.paymentPreReview?.verdictLabel, '未核验');
      assert.equal(failedEvRes.item.decision, 'must_review');
      assert.equal(failedEvRes.paymentPreReview?.basis.evidenceItems[0].safeUrl, null);
    });
  });
});

