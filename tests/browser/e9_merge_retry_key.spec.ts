/**
 * 第三批修复回归（浏览器）：响应丢失后 /drafts 幂等键（Idempotency-Key）生命周期。
 *
 * 1. 合并流响应丢失后内容未变重试：复用原幂等键重放服务端首次结果，零重复写入、不弹验证横幅；
 * 2. 合并流响应丢失后内容变更：先以只读幂等结果查询（GET，零写入）验证服务端结果，显式确认后才换新键提交新内容；
 * 3. 原子流响应丢失后遭遇真实并发修改：内容未变重试复用原键，仍走服务端版本校验，
 *    真实 409 冲突弹窗呈现、保留本地编辑、数据库不被静默覆盖。
 * 4. 合并流请求未达服务端且内容变更：全程仅只读验证（GET not-found），配置/修订/版本/依赖/成功审计/幂等记录零写入，取消或关页后仍无任何副作用；
 * 5. 合并流响应丢失后他人真实写入：只读验证通过（found）后以新键重提，必须撞真实 409 版本冲突，
 *    本地编辑与他人的写入均保留，禁止静默覆盖。
 *
 * 运行：PLAYWRIGHT_CHROMIUM_EXECUTABLE=<chrome> npx playwright test tests/browser/e9_merge_retry_key.spec.ts
 */

import { test, expect, type Page } from '@playwright/test';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';
import { fetchExpectedRevision } from '../helpers/e9RevisionHelper.ts';

const TEST_PWD = process.env.E9_R23_TEST_PWD || 'E9-R23-Playwright-2026!';
const WF_ID = '301';

type UiServer = Awaited<ReturnType<typeof bootUiServer>>;

async function bootUiServer() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-retry-key-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;
  const instance = createHAFlowApp({
    dbPath: join(dir, 'r23-retry-key.sqlite'),
    enabledPacks: 'e9-lite',
    checkStaticAssets: false,
  });
  const distIndex = resolve('dist/index.html');
  instance.app.use(express.static(resolve('dist')));
  instance.app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(distIndex);
  });
  const server = await new Promise<ReturnType<typeof instance.app.listen>>((ready) => {
    const s = instance.app.listen(0, '127.0.0.1', () => ready(s));
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const loginToken = async (identifier: string) => {
    const resp = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password: TEST_PWD }),
    });
    expect(resp.status).toBe(200);
    return ((await resp.json()) as { token: string }).token;
  };
  const cleanup = async () => {
    await new Promise<void>((r) => server.close(() => r()));
    instance.db.close();
    rmSync(dir, { recursive: true, force: true });
    if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
    else process.env.DEMO_USER_PASSWORD = prevPwd;
  };
  return { origin, instance, loginToken, cleanup };
}

async function seedWorkflow301(origin: string, tokenA: string) {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` };
  expect((await fetch(`${origin}/api/e9-workbench/inventory/import`, {
    method: 'POST', headers,
    body: JSON.stringify({
      items: [{
        workflowId: WF_ID, workflowName: `对公付款审批流程${WF_ID}`, categoryName: '财务资金', formId: `-${WF_ID}`, isBill: '1', e9Status: 'active',
        fields: [
          { fieldId: 'field30101', fieldName: 'amount', fieldLabel: '本次付款金额', fieldType: 'currency' },
          { fieldId: 'field30102', fieldName: 'paytype', fieldLabel: '付款类型', fieldType: 'select' },
          { fieldId: 'field30103', fieldName: 'has_contract', fieldLabel: '是否有合同', fieldType: 'boolean' },
          { fieldId: 'field30104', fieldName: 'contract_amt', fieldLabel: '合同总金额', fieldType: 'currency' },
          { fieldId: 'field30105', fieldName: 'hist_paid', fieldLabel: '历史已付金额', fieldType: 'currency' },
          { fieldId: 'field30106', fieldName: 'attach', fieldLabel: '发票附件', fieldType: 'attachment' },
        ],
        nodes: [{ nodeId: 'n_fin', nodeName: '财务复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
      }],
    }),
  })).status).toBe(200);
  expect((await fetch(`${origin}/api/e9-workbench/workflows/${WF_ID}/field-mapping`, {
    method: 'POST', headers,
    body: JSON.stringify({
      formKind: 'expense_payment', remarkFieldId: 'remark',
      expectedRevision: await fetchExpectedRevision(origin, WF_ID, headers, 'mapping'),
      entries: [
        { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
        { semanticKey: 'amount', semanticLabel: '本次付款金额', physicalFieldId: 'field30101', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
        { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field30102', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
        { semanticKey: 'hasContract', semanticLabel: '是否有合同', physicalFieldId: 'field30103', fieldType: 'boolean', source: 'wfform_main', visibility: 'visible', required: false },
        { semanticKey: 'contractAmountYuan', semanticLabel: '合同总金额', physicalFieldId: 'field30104', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
        { semanticKey: 'historicalPaidYuan', semanticLabel: '历史已付金额', physicalFieldId: 'field30105', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
        { semanticKey: 'attachment', semanticLabel: '附件材料', physicalFieldId: 'field30106', fieldType: 'attachment', source: 'attachment_field', visibility: 'visible', required: false },
      ],
    }),
  })).status).toBe(200);
  expect((await fetch(`${origin}/api/e9-workbench/workflows/${WF_ID}/rules`, {
    method: 'POST', headers,
    body: JSON.stringify({
      formKind: 'expense_payment',
      expectedRevision: await fetchExpectedRevision(origin, WF_ID, headers, 'rules'),
      rules: [
        { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线' },
        { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review', policyRef: '合同付款管理规定' },
        { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 50000 }, policyRef: '2025年财务授权表' },
      ],
    }),
  })).status).toBe(200);
}

async function loginAndOpenWorkbench(page: Page, origin: string, email: string) {
  await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.route('https://fonts.gstatic.com/**', (r) => r.fulfill({ status: 200, contentType: 'font/woff2', body: '' }));
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.locator('input[autocomplete="username"]').fill(email);
  await page.locator('input[type="password"]').first().fill(TEST_PWD);
  await page.getByRole('button', { name: '账号密码登录' }).click();
  const sysBtn = page.getByRole('button', { name: '系统管理与配置中心' }).first();
  const connBtn = page.getByRole('button', { name: /连接器与(系统)?集成/ }).first();
  await expect(sysBtn.or(connBtn)).toBeVisible({ timeout: 15000 });
  if (await sysBtn.isVisible().catch(() => false)) await sysBtn.click();
  await expect(connBtn).toBeVisible({ timeout: 10000 });
  await connBtn.click();
  const extTab = page.getByRole('button', { name: '外部系统' }).first();
  if (await extTab.isVisible().catch(() => false)) await extTab.click();
  await page.getByRole('button', { name: '配置管理' }).first().click();
  await page.getByRole('button', { name: '实施工作台' }).click();
  await expect(page.getByText('泛微 E9 零代码实施工作台')).toBeVisible({ timeout: 15000 });
}

async function selectMappingTab(page: Page) {
  await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
  await page.getByLabel('选择目标流程').selectOption(WF_ID);
  await expect(page.getByLabel('本次付款金额单位')).toBeVisible({ timeout: 10000 });
}
async function selectRulesTab(page: Page) {
  await page.getByRole('button', { name: '规则与试跑' }).click();
  await expect(page.getByLabel('审批阈值(元)')).toBeVisible({ timeout: 10000 });
}
async function saveAndContinue(page: Page) {
  await page.getByRole('navigation', { name: '系统管理一级导航' }).getByRole('button', { name: '平台总览' }).click();
  await expect(page.getByTestId('e9-unsaved-switch-modal')).toBeVisible({ timeout: 10000 });
  await page.getByTestId('e9-switch-save-continue').click();
  const modal = page.getByTestId('e9-version-conflict-modal');
  await expect(modal).toBeVisible({ timeout: 10000 });
  return modal;
}
async function chooseThresholdRemote(panel: ReturnType<Page['getByTestId']>) {
  const radios = panel.locator('input[name="merge-rule:PARAM_APPROVAL_THRESHOLD:threshold"]');
  await expect(radios).toHaveCount(2);
  await radios.nth(1).check();
}
interface ServerDetail {
  mappingEntries?: Array<{ semanticKey?: string; unit?: string }>;
  rules?: Array<{ ruleCode?: string; params?: { threshold?: number }; policyRef?: string }>;
  revision?: { mappingRevisionSeq?: number; ruleRevisionSeq?: number };
}
async function serverDetail(origin: string, token: string): Promise<ServerDetail> {
  const r = await fetch(`${origin}/api/e9-workbench/workflows/${WF_ID}/detail`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(r.ok).toBeTruthy();
  return (await r.json()) as ServerDetail;
}
const unitOf = (d: ServerDetail, key: string) => d.mappingEntries?.find((e) => e.semanticKey === key)?.unit;
const thresholdOf = (d: ServerDetail) => d.rules?.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold;
const policyRefOf = (d: ServerDetail) => d.rules?.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.policyRef;

function dbCounters(ctx: UiServer) {
  const db = ctx.instance.db.db;
  const countAudit = (action: string) =>
    (db.prepare(`SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = ? AND result = '成功'`).get(action) as { cnt: number }).cnt;
  const countVersions = () =>
    (db.prepare(`SELECT COUNT(*) AS cnt FROM config_asset_versions`).get() as { cnt: number }).cnt;
  const countDependencies = () =>
    (db.prepare(`SELECT COUNT(*) AS cnt FROM config_asset_dependencies`).get() as { cnt: number }).cnt;
  const idempotencyRows = () =>
    db.prepare(`SELECT idempotency_key, actor_id, workflow_id, operation FROM e9_drafts_idempotency`).all() as Array<{
      idempotency_key: string; actor_id: string; workflow_id: string; operation: string;
    }>;
  return { countAudit, countDependencies, countVersions, idempotencyRows };
}

/** 捕获实际 /drafts 请求的 Idempotency-Key 与原始请求体。
 *  mode='commitLost'：首个请求真实提交到服务端但中断浏览器响应（服务端已生效、响应丢失）；
 *  mode='neverReach'：首个请求根本不到达服务端（纯网络失败）。后续请求一律放行。 */
async function captureDraftsRoute(page: Page, mode: 'commitLost' | 'neverReach') {
  const calls: Array<{ key: string; body: string }> = [];
  await page.route(`**/api/e9-workbench/workflows/${WF_ID}/drafts`, async (route) => {
    const request = route.request();
    calls.push({ key: request.headers()['idempotency-key'] || '', body: request.postData() || '' });
    if (calls.length === 1) {
      if (mode === 'commitLost') await route.fetch();
      await route.abort('failed');
    } else {
      await route.continue();
    }
  });
  return calls;
}

/** 捕获只读幂等结果查询（GET /drafts/idempotency-result，服务端零写入）：记录 key、真实状态码与响应体后原样放行。
 *  注意：Playwright 的 URL glob 两端锚定，POST 捕获模式（以 /drafts 结尾）不会匹配本子路径，必须独立注册。 */
async function captureIdempotencyGetRoute(page: Page) {
  const gets: Array<{ key: string; status: number; body: unknown }> = [];
  await page.route(`**/api/e9-workbench/workflows/${WF_ID}/drafts/idempotency-result*`, async (route) => {
    const url = new URL(route.request().url());
    const entry = { key: url.searchParams.get('key') || '', status: 0, body: null as unknown };
    gets.push(entry);
    const response = await route.fetch();
    entry.status = response.status();
    entry.body = await response.json().catch(() => null);
    await route.fulfill({ response });
  });
  return gets;
}

/** 双范围冲突 + A 进入合并面板并预选阈值「采用最新」（远端 99000） */
async function prepareRetryKeyMerge(pageA: Page, pageB: Page, ctx: UiServer, tokenA: string) {
  await seedWorkflow301(ctx.origin, tokenA);
  await loginAndOpenWorkbench(pageA, ctx.origin, 'zhao.kai@xinghai.cn');
  await loginAndOpenWorkbench(pageB, ctx.origin, 'shen.mz@xinghai.cn');
  await selectMappingTab(pageA);
  await selectMappingTab(pageB);

  await pageA.getByLabel('合同总金额单位').selectOption('wan');
  await selectRulesTab(pageA);
  await pageA.getByLabel('审批阈值(元)').fill('60000');
  await pageA.getByLabel('阈值制度依据').fill('2026重试键A制度');

  await pageB.getByLabel('本次付款金额单位').selectOption('wan');
  await pageB.getByRole('button', { name: '保存字段映射草稿' }).first().click();
  await expect(pageB.getByText(/已保存字段映射/).first()).toBeVisible({ timeout: 10000 });
  await selectRulesTab(pageB);
  await pageB.getByLabel('审批阈值(元)').fill('99000');
  await pageB.getByRole('button', { name: '保存规则包草稿' }).first().click();
  await expect(pageB.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

  const conflictModal = await saveAndContinue(pageA);
  await expect(conflictModal.getByText(/50,000\s*元\s*→\s*99,000\s*元/)).toBeVisible({ timeout: 5000 });
  await pageA.getByTestId('e9-conflict-reapply-merge').click();
  const panel = await pageA.getByTestId('e9-conflict-merge-panel');
  await expect(panel).toBeVisible({ timeout: 5000 });
  await chooseThresholdRemote(panel);
  return conflictModal;
}

/** 测试一：合并流响应丢失后内容未变重试——必须复用原幂等键重放服务端结果，零重复写入 */
test('合并流响应丢失后内容未变重试: 复用原 Idempotency-Key 重放服务端结果且零重复写入', async ({ browser }) => {
  test.setTimeout(120000);
  const ctx = await bootUiServer();
  try {
    const tokenA = await ctx.loginToken('zhao.kai@xinghai.cn');
    const pageA = await browser.newPage();
    const pageB = await browser.newPage();
    const conflictModal = await prepareRetryKeyMerge(pageA, pageB, ctx, tokenA);

    const { countAudit, countVersions, idempotencyRows } = dbCounters(ctx);
    const mapAudits0 = countAudit('保存泛微 E9 字段映射草稿');
    const ruleAudits0 = countAudit('保存泛微 E9 业务规则草稿');
    const versions0 = countVersions();

    const calls = await captureDraftsRoute(pageA, 'commitLost');
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    // 服务端已提交但响应丢失：冲突弹窗保持打开，提示响应丢失，且不得弹出验证横幅
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await expect(pageA.getByTestId('e9-merge-verify-banner')).toHaveCount(0);
    expect(calls.length).toBe(1);
    expect(calls[0].key).toBeTruthy();

    // 内容未变再次确认：必须复用原幂等键原样重发（服务端按键重放首次结果）
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });
    expect(calls.length).toBe(2);
    expect(calls[1].key).toBe(calls[0].key);
    expect(calls[1].body).toBe(calls[0].body);
    await expect(pageA.getByTestId('e9-merge-verify-banner')).toHaveCount(0);

    // 数据库：恰一条幂等记录（A 的键）；重放不新增修订/审计/版本
    const rows = idempotencyRows();
    expect(rows.length).toBe(1);
    expect(rows[0].idempotency_key).toBe(calls[0].key);
    expect(rows[0].actor_id).toBe('usr-zhao');
    expect(rows[0].workflow_id).toBe('301');
    expect(rows[0].operation).toBe('save_drafts');
    expect(countAudit('保存泛微 E9 字段映射草稿')).toBe(mapAudits0 + 1);
    expect(countAudit('保存泛微 E9 业务规则草稿')).toBe(ruleAudits0 + 1);
    // /drafts 联合保存不新增 config_asset_versions 行（与第二批响应丢失回归同口径），修订推进仅体现在 revision seq
    expect(countVersions()).toBe(versions0);

    const detail = await serverDetail(ctx.origin, tokenA);
    expect(unitOf(detail, 'amount')).toBe('wan');
    expect(unitOf(detail, 'contractAmountYuan')).toBe('wan');
    expect(thresholdOf(detail)).toBe(99000);
    expect(policyRefOf(detail)).toBe('2026重试键A制度');
    expect(detail.revision?.mappingRevisionSeq).toBe(3);
    expect(detail.revision?.ruleRevisionSeq).toBe(3);

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

/** 测试二：合并流响应丢失后变更合并选择——先以只读幂等结果查询验证服务端结果（零写入），显式确认后才换新键提交 */
test('合并流响应丢失后变更内容: 只读验证服务端结果再确认后换新 Idempotency-Key', async ({ browser }) => {
  test.setTimeout(120000);
  const ctx = await bootUiServer();
  try {
    const tokenA = await ctx.loginToken('zhao.kai@xinghai.cn');
    const pageA = await browser.newPage();
    const pageB = await browser.newPage();
    const conflictModal = await prepareRetryKeyMerge(pageA, pageB, ctx, tokenA);

    const { countAudit, countDependencies, countVersions, idempotencyRows } = dbCounters(ctx);
    const mapAudits0 = countAudit('保存泛微 E9 字段映射草稿');
    const ruleAudits0 = countAudit('保存泛微 E9 业务规则草稿');
    const versions0 = countVersions();
    const deps0 = countDependencies();

    const calls = await captureDraftsRoute(pageA, 'commitLost');
    const gets = await captureIdempotencyGetRoute(pageA);
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    expect(calls.length).toBe(1);

    // 不取消冲突弹窗，直接把阈值选择从「采用最新」切到「保留我的」（本地 60000）
    const panel = pageA.getByTestId('e9-conflict-merge-panel');
    await expect(panel).toBeVisible({ timeout: 5000 });
    await panel.locator('input[name="merge-rule:PARAM_APPROVAL_THRESHOLD:threshold"]').nth(0).check();

    // 内容已变再确认：必须先以原键发起只读幂等结果查询（GET，零写入）验证上次保存，禁止重放 POST /drafts
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    const banner = pageA.getByTestId('e9-merge-verify-banner');
    await expect(banner).toBeVisible({ timeout: 10000 });
    await expect(banner).toHaveAttribute('data-phase', 'verified');
    expect(calls.length).toBe(1);
    expect(gets.length).toBe(1);
    expect(gets[0].key).toBe(calls[0].key);
    expect(gets[0].status).toBe(200);
    expect((gets[0].body as { found?: boolean }).found).toBe(true);
    // 只读验证不新增幂等记录
    expect(idempotencyRows().length).toBe(1);

    // 用户显式确认后才铸新键提交新内容（内容已变 → 新键；版本冲突校验仍然生效）
    await pageA.getByTestId('e9-merge-verify-confirm').click();
    await expect(conflictModal).toHaveCount(0, { timeout: 10000 });
    expect(calls.length).toBe(2);
    expect(calls[1].key).toBeTruthy();
    expect(calls[1].key).not.toBe(calls[0].key);
    expect(calls[1].body).not.toBe(calls[0].body);
    // 确认提交后不再触发只读验证
    expect(gets.length).toBe(1);

    // 数据库：两条幂等记录（旧键旧内容 + 新键新内容），只读验证不重复建行
    const rows = idempotencyRows();
    expect(rows.length).toBe(2);
    const keys = rows.map((r) => r.idempotency_key);
    expect(new Set(keys).size).toBe(2);
    expect(keys).toContain(calls[0].key);
    expect(keys).toContain(calls[1].key);
    for (const r of rows) {
      expect(r.actor_id).toBe('usr-zhao');
      expect(r.workflow_id).toBe('301');
      expect(r.operation).toBe('save_drafts');
    }
    expect(countAudit('保存泛微 E9 字段映射草稿')).toBe(mapAudits0 + 2);
    expect(countAudit('保存泛微 E9 业务规则草稿')).toBe(ruleAudits0 + 2);
    // 只读验证与新键提交均不新增 config_asset_versions / 依赖行（与第二批响应丢失回归同口径）
    expect(countVersions()).toBe(versions0);
    expect(countDependencies()).toBe(deps0);

    const detail = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(detail)).toBe(60000);
    expect(unitOf(detail, 'amount')).toBe('wan');
    expect(unitOf(detail, 'contractAmountYuan')).toBe('wan');
    expect(policyRefOf(detail)).toBe('2026重试键A制度');
    expect(detail.revision?.mappingRevisionSeq).toBe(4);
    expect(detail.revision?.ruleRevisionSeq).toBe(4);

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

/** 测试三：原子流响应丢失后真实并发修改——未变重试复用原键，仍须走版本校验，禁止静默覆盖 */
test('原子流响应丢失后真实并发冲突: 未变重试复用原键且真实 409 保留本地编辑', async ({ browser }) => {
  test.setTimeout(120000);
  const ctx = await bootUiServer();
  try {
    const tokenA = await ctx.loginToken('zhao.kai@xinghai.cn');
    await seedWorkflow301(ctx.origin, tokenA);

    const { countAudit, idempotencyRows } = dbCounters(ctx);
    const mapAudits0 = countAudit('保存泛微 E9 字段映射草稿');
    const ruleAudits0 = countAudit('保存泛微 E9 业务规则草稿');

    const pageA = await browser.newPage();
    const pageB = await browser.newPage();
    await loginAndOpenWorkbench(pageA, ctx.origin, 'zhao.kai@xinghai.cn');
    await loginAndOpenWorkbench(pageB, ctx.origin, 'shen.mz@xinghai.cn');
    // A 同时修改映射与规则两个范围，才会触发原子 /drafts 联合保存（携带幂等键）
    await selectMappingTab(pageA);
    await pageA.getByLabel('合同总金额单位').selectOption('wan');
    await selectRulesTab(pageA);
    await pageA.getByLabel('审批阈值(元)').fill('60000');
    await pageA.getByLabel('阈值制度依据').fill('2026重试键并发A制度');

    // A 的首次保存请求根本不到达服务端（纯响应丢失，服务端零副作用）
    const calls = await captureDraftsRoute(pageA, 'neverReach');
    await pageA.getByRole('navigation', { name: '系统管理一级导航' }).getByRole('button', { name: '平台总览' }).click();
    await expect(pageA.getByTestId('e9-unsaved-switch-modal')).toBeVisible({ timeout: 10000 });
    await pageA.getByTestId('e9-switch-save-continue').click();
    await expect(pageA.getByTestId('e9-unsaved-switch-modal')).toBeVisible({ timeout: 10000 });
    await expect(pageA.getByText(/网络响应丢失/).first()).toBeVisible({ timeout: 5000 });
    expect(calls.length).toBe(1);

    // B 并发保存规则（单范围保存，不发幂等键）→ A 的基线修订过期
    await selectMappingTab(pageB);
    await selectRulesTab(pageB);
    await pageB.getByLabel('审批阈值(元)').fill('99000');
    await pageB.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageB.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    // A 内容未变重试：复用原键，真实到达服务端 → 过期 expectedRevision → 真实 409
    await pageA.getByTestId('e9-switch-save-continue').click();
    const conflictModal = pageA.getByTestId('e9-version-conflict-modal');
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    expect(calls.length).toBe(2);
    expect(calls[0].key).toBeTruthy();
    expect(calls[1].key).toBe(calls[0].key);

    // A 的本地编辑完整保留；数据库为 B 的值；A 的请求未产生幂等记录与成功审计
    await expect(pageA.getByLabel('审批阈值(元)')).toHaveValue('60000');
    await expect(pageA.getByLabel('阈值制度依据')).toHaveValue('2026重试键并发A制度');
    await expect(pageA.getByTestId('e9-atomic-verify-banner')).toHaveCount(0);
    expect(idempotencyRows().length).toBe(0);
    expect(countAudit('保存泛微 E9 业务规则草稿')).toBe(ruleAudits0 + 1);
    expect(countAudit('保存泛微 E9 字段映射草稿')).toBe(mapAudits0);

    const detail = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(detail)).toBe(99000);
    expect(unitOf(detail, 'amount')).toBe('yuan');
    // A 的映射编辑（合同总金额单位→wan）随 409 冲突被整体拒绝，服务端绝不允许部分生效
    expect(unitOf(detail, 'contractAmountYuan')).toBe('yuan');
    expect(policyRefOf(detail)).toBe('2025年财务授权表');

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});

/** 测试四：合并流请求未达服务端且内容变更——全程仅只读验证（GET not-found，零写入），取消/关页后仍无任何副作用 */
test('合并流请求未达服务端且内容变更: 只读验证 not-found 全程零写入', async ({ browser }) => {
  test.setTimeout(120000);
  const ctx = await bootUiServer();
  try {
    const tokenA = await ctx.loginToken('zhao.kai@xinghai.cn');
    const pageA = await browser.newPage();
    const pageB = await browser.newPage();
    const conflictModal = await prepareRetryKeyMerge(pageA, pageB, ctx, tokenA);

    const { countAudit, countDependencies, countVersions, idempotencyRows } = dbCounters(ctx);
    const mapAudits0 = countAudit('保存泛微 E9 字段映射草稿');
    const ruleAudits0 = countAudit('保存泛微 E9 业务规则草稿');
    const versions0 = countVersions();
    const deps0 = countDependencies();

    // 基线：B 已保存映射（金额单位 wan）与规则（99000），修订 2/2；A 尚无任何幂等记录
    const detail0 = await serverDetail(ctx.origin, tokenA);
    expect(detail0.revision?.mappingRevisionSeq).toBe(2);
    expect(detail0.revision?.ruleRevisionSeq).toBe(2);
    expect(thresholdOf(detail0)).toBe(99000);
    expect(policyRefOf(detail0)).toBe('2025年财务授权表');
    expect(unitOf(detail0, 'amount')).toBe('wan');
    expect(unitOf(detail0, 'contractAmountYuan')).toBe('yuan');
    expect(idempotencyRows().length).toBe(0);

    const calls = await captureDraftsRoute(pageA, 'neverReach');
    const gets = await captureIdempotencyGetRoute(pageA);

    // 首次确认：请求根本未到达服务端（纯网络失败）→ 提示响应丢失，不得弹出验证横幅
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await expect(conflictModal.getByText(/网络响应丢失/).first()).toBeVisible({ timeout: 5000 });
    await expect(pageA.getByTestId('e9-merge-verify-banner')).toHaveCount(0);
    expect(calls.length).toBe(1);
    expect(calls[0].key).toBeTruthy();

    // 内容变更（阈值切回「保留我的」60000）再次确认：必须先以原键发起只读幂等结果查询（GET not-found），禁止重放 POST /drafts
    const panel = pageA.getByTestId('e9-conflict-merge-panel');
    await expect(panel).toBeVisible({ timeout: 5000 });
    await panel.locator('input[name="merge-rule:PARAM_APPROVAL_THRESHOLD:threshold"]').nth(0).check();
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();

    const banner = pageA.getByTestId('e9-merge-verify-banner');
    await expect(banner).toHaveAttribute('data-phase', 'confirm', { timeout: 10000 });
    expect(calls.length).toBe(1);
    expect(gets.length).toBe(1);
    expect(gets[0].key).toBe(calls[0].key);
    expect(gets[0].status).toBe(200);
    expect((gets[0].body as { found?: boolean }).found).toBe(false);

    // 只读验证期间服务端零写入：成功审计/版本/依赖/幂等记录全部不变，修订仍为 2/2
    expect(countAudit('保存泛微 E9 字段映射草稿')).toBe(mapAudits0);
    expect(countAudit('保存泛微 E9 业务规则草稿')).toBe(ruleAudits0);
    expect(countVersions()).toBe(versions0);
    expect(countDependencies()).toBe(deps0);
    expect(idempotencyRows().length).toBe(0);
    const detailMid = await serverDetail(ctx.origin, tokenA);
    expect(detailMid.revision?.mappingRevisionSeq).toBe(2);
    expect(detailMid.revision?.ruleRevisionSeq).toBe(2);

    // A 的本地编辑完整保留（等待用户确认，确认前不发生任何写入）
    await expect(pageA.getByLabel('审批阈值(元)')).toHaveValue('60000');
    await expect(pageA.getByLabel('阈值制度依据')).toHaveValue('2026重试键A制度');

    // 用户取消（稍后处理）：横幅消失、冲突弹窗保持打开，仍零写入
    await pageA.getByTestId('e9-merge-verify-dismiss').click();
    await expect(banner).toHaveCount(0);
    await expect(conflictModal).toBeVisible();
    expect(countAudit('保存泛微 E9 字段映射草稿')).toBe(mapAudits0);
    expect(countAudit('保存泛微 E9 业务规则草稿')).toBe(ruleAudits0);
    expect(idempotencyRows().length).toBe(0);

    // 关闭页面后仍无任何副作用：零写入、修订与内容停留在基线
    await pageA.close();
    await pageB.close();
    const detailAfterClose = await serverDetail(ctx.origin, tokenA);
    expect(detailAfterClose.revision?.mappingRevisionSeq).toBe(2);
    expect(detailAfterClose.revision?.ruleRevisionSeq).toBe(2);
    expect(thresholdOf(detailAfterClose)).toBe(99000);
    expect(policyRefOf(detailAfterClose)).toBe('2025年财务授权表');
    expect(unitOf(detailAfterClose, 'contractAmountYuan')).toBe('yuan');
    expect(idempotencyRows().length).toBe(0);
    expect(countAudit('保存泛微 E9 字段映射草稿')).toBe(mapAudits0);
    expect(countAudit('保存泛微 E9 业务规则草稿')).toBe(ruleAudits0);
    expect(countVersions()).toBe(versions0);
    expect(countDependencies()).toBe(deps0);
  } finally {
    await ctx.cleanup();
  }
});

/** 测试五：合并流响应丢失后他人真实写入——只读验证 found 后新键重提必须撞真实 409，本地编辑与他人写入均保留，禁止静默覆盖 */
test('合并流响应丢失后他人真实写入: 只读验证通过后重提撞真实 409 且双方写入均保留', async ({ browser }) => {
  test.setTimeout(120000);
  const ctx = await bootUiServer();
  try {
    const tokenA = await ctx.loginToken('zhao.kai@xinghai.cn');
    const pageA = await browser.newPage();
    const pageB = await browser.newPage();
    const conflictModal = await prepareRetryKeyMerge(pageA, pageB, ctx, tokenA);

    const { countAudit, countDependencies, countVersions, idempotencyRows } = dbCounters(ctx);
    const mapAudits0 = countAudit('保存泛微 E9 字段映射草稿');
    const ruleAudits0 = countAudit('保存泛微 E9 业务规则草稿');

    // 自定义捕获：calls[0] 真实提交后中断响应（服务端生效、响应丢失）；calls[1] 记录真实状态码与负载后放行（用于断言真实 409）
    const calls: Array<{ key: string; body: string; status?: number; payload?: unknown }> = [];
    await pageA.route(`**/api/e9-workbench/workflows/${WF_ID}/drafts`, async (route) => {
      const request = route.request();
      const entry: { key: string; body: string; status?: number; payload?: unknown } = {
        key: request.headers()['idempotency-key'] || '',
        body: request.postData() || '',
      };
      calls.push(entry);
      if (calls.length === 1) {
        await route.fetch();
        await route.abort('failed');
      } else {
        const response = await route.fetch();
        entry.status = response.status();
        entry.payload = await response.json().catch(() => null);
        await route.fulfill({ response });
      }
    });
    const gets = await captureIdempotencyGetRoute(pageA);

    // A 首次合并保存：服务端已生效（99000 + A 制度依据 + 合同金额单位 wan），但响应丢失
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await expect(conflictModal.getByText(/网络响应丢失/).first()).toBeVisible({ timeout: 5000 });
    expect(calls.length).toBe(1);
    expect(calls[0].key).toBeTruthy();

    const afterCommit = await serverDetail(ctx.origin, tokenA);
    expect(afterCommit.revision?.mappingRevisionSeq).toBe(3);
    expect(afterCommit.revision?.ruleRevisionSeq).toBe(3);
    expect(thresholdOf(afterCommit)).toBe(99000);
    expect(policyRefOf(afterCommit)).toBe('2026重试键A制度');
    expect(unitOf(afterCommit, 'contractAmountYuan')).toBe('wan');
    const rowsAfterCommit = idempotencyRows();
    expect(rowsAfterCommit.length).toBe(1);
    expect(rowsAfterCommit[0].idempotency_key).toBe(calls[0].key);
    expect(rowsAfterCommit[0].actor_id).toBe('usr-zhao');
    expect(rowsAfterCommit[0].workflow_id).toBe('301');
    expect(rowsAfterCommit[0].operation).toBe('save_drafts');
    expect(countAudit('保存泛微 E9 字段映射草稿')).toBe(mapAudits0 + 1);
    expect(countAudit('保存泛微 E9 业务规则草稿')).toBe(ruleAudits0 + 1);

    // B 不经 UI 直接以 HTTP 写入规则 111000（真实并发修改，规则修订推进至 4）
    const tokenB = await ctx.loginToken('shen.mz@xinghai.cn');
    const headersB = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` };
    const respB = await fetch(`${ctx.origin}/api/e9-workbench/workflows/${WF_ID}/rules`, {
      method: 'POST',
      headers: headersB,
      body: JSON.stringify({
        formKind: 'expense_payment',
        expectedRevision: await fetchExpectedRevision(ctx.origin, WF_ID, headersB, 'rules'),
        rules: [
          { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block', policyRef: '财务内控红线' },
          { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review', policyRef: '合同付款管理规定' },
          { ruleCode: 'PARAM_APPROVAL_THRESHOLD', name: '大额付款升级复核阈值（元）', layer: 'global_fallback', enabled: true, action: 'warn', operator: 'gt', params: { threshold: 111000 }, policyRef: '2025年财务授权表' },
        ],
      }),
    });
    expect(respB.status).toBe(200);
    const afterB = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(afterB)).toBe(111000);
    expect(policyRefOf(afterB)).toBe('2025年财务授权表');
    expect(afterB.revision?.ruleRevisionSeq).toBe(4);
    expect(afterB.revision?.mappingRevisionSeq).toBe(3);

    const versionsAfterB = countVersions();
    const depsAfterB = countDependencies();

    // A 变更合并选择（阈值切回「保留我的」60000）后确认：先只读验证旧键 → found → 推进修订基线，不自动重发
    const panel = pageA.getByTestId('e9-conflict-merge-panel');
    await expect(panel).toBeVisible({ timeout: 5000 });
    await panel.locator('input[name="merge-rule:PARAM_APPROVAL_THRESHOLD:threshold"]').nth(0).check();
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    const banner = pageA.getByTestId('e9-merge-verify-banner');
    await expect(banner).toHaveAttribute('data-phase', 'verified', { timeout: 10000 });
    expect(calls.length).toBe(1);
    expect(gets.length).toBe(1);
    expect(gets[0].key).toBe(calls[0].key);
    expect(gets[0].status).toBe(200);
    expect((gets[0].body as { found?: boolean }).found).toBe(true);
    expect(idempotencyRows().length).toBe(1);

    // 用户显式确认 → 内容已变换新键重提：B 已把规则推进至 4，A 仍按验证到的 3 提交 → 必须撞真实 409
    await pageA.getByTestId('e9-merge-verify-confirm').click();
    await expect(panel).toHaveCount(0, { timeout: 10000 });
    await expect(conflictModal).toBeVisible();
    expect(calls.length).toBe(2);
    expect(calls[1].key).toBeTruthy();
    expect(calls[1].key).not.toBe(calls[0].key);
    expect(calls[1].body).not.toBe(calls[0].body);
    expect(calls[1].status).toBe(409);
    const conflictPayload = calls[1].payload as { code?: string; conflictScope?: string };
    expect(conflictPayload.code).toBe('E9_DRAFT_VERSION_CONFLICT');
    expect(conflictPayload.conflictScope).toBe('rules');
    expect(gets.length).toBe(1);
    await expect(banner).toHaveCount(0);

    // A 的本地编辑与 B 的真实写入均完整保留，禁止静默覆盖
    await expect(pageA.getByLabel('审批阈值(元)')).toHaveValue('60000');
    await expect(pageA.getByLabel('阈值制度依据')).toHaveValue('2026重试键A制度');
    const detailFinal = await serverDetail(ctx.origin, tokenA);
    expect(thresholdOf(detailFinal)).toBe(111000);
    expect(policyRefOf(detailFinal)).toBe('2025年财务授权表');
    expect(unitOf(detailFinal, 'amount')).toBe('wan');
    expect(unitOf(detailFinal, 'contractAmountYuan')).toBe('wan');
    expect(detailFinal.revision?.mappingRevisionSeq).toBe(3);
    expect(detailFinal.revision?.ruleRevisionSeq).toBe(4);

    // 数据库终态：幂等记录仅 A 首次提交的一条（409 不建行）；成功审计 = A 提交(+1/+1) + B 写入(+1 规则)；版本/依赖不被 409 推进
    const rowsFinal = idempotencyRows();
    expect(rowsFinal.length).toBe(1);
    expect(rowsFinal[0].idempotency_key).toBe(calls[0].key);
    expect(countAudit('保存泛微 E9 字段映射草稿')).toBe(mapAudits0 + 1);
    expect(countAudit('保存泛微 E9 业务规则草稿')).toBe(ruleAudits0 + 2);
    expect(countVersions()).toBe(versionsAfterB);
    expect(countDependencies()).toBe(depsAfterB);

    await pageA.close();
    await pageB.close();
  } finally {
    await ctx.cleanup();
  }
});
