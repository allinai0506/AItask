import { test, expect, type Browser, type Page } from '@playwright/test';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';

const TEST_PWD = process.env.E9_R22_TEST_PWD || 'E9-R22-Playwright-2026!';

async function bootUiServer() {
  const dir = mkdtempSync(join(tmpdir(), 'haflow-e9-r22-e2e-'));
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = TEST_PWD;

  const instance = createHAFlowApp({
    dbPath: join(dir, 'r22-e2e.sqlite'),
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
    const body = (await resp.json()) as { token: string };
    return body.token;
  };

  const cleanup = async () => {
    await new Promise<void>((r) => server.close(() => r()));
    instance.db.close();
    rmSync(dir, { recursive: true, force: true });
    if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
    else process.env.DEMO_USER_PASSWORD = prevPwd;
  };

  return { origin, loginToken, cleanup };
}

async function loginAndOpenWorkbench(page: Page, origin: string, email: string) {
  await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.route('https://fonts.gstatic.com/**', (r) => r.fulfill({ status: 200, contentType: 'font/woff2', body: '' }));
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  const userInput = page.locator('input[autocomplete="username"]');
  const sysBtn = page.getByRole('button', { name: '系统管理与配置中心' }).first();
  const connBtn = page.getByRole('button', { name: /连接器与(系统)?集成/ }).first();
  const wbHeading = page.getByText('泛微 E9 零代码实施工作台');

  await expect(userInput.or(sysBtn).or(connBtn).or(wbHeading)).toBeVisible({ timeout: 15000 });
  if (await userInput.isVisible().catch(() => false)) {
    await userInput.fill(email);
    await page.locator('input[type="password"]').first().fill(TEST_PWD);
    await page.getByRole('button', { name: '账号密码登录' }).click();
    await expect(sysBtn.or(connBtn)).toBeVisible({ timeout: 15000 });
  }
  if (!(await wbHeading.isVisible().catch(() => false))) {
    if (!(await connBtn.isVisible().catch(() => false)) && (await sysBtn.isVisible().catch(() => false))) {
      await sysBtn.click();
    }
    await expect(connBtn).toBeVisible({ timeout: 10000 });
    await connBtn.click();
    const extTab = page.getByRole('button', { name: '外部系统' }).first();
    if (await extTab.isVisible().catch(() => false)) {
      await extTab.click();
    }
    await page.getByRole('button', { name: '配置管理' }).first().click();
    await page.getByRole('button', { name: '实施工作台' }).click();
    await expect(wbHeading).toBeVisible({ timeout: 15000 });
  }
  await page.getByRole('button', { name: '分组、模板与字段映射' }).click();
  await page.getByLabel('选择目标流程').selectOption('301');
  await expect(page.getByLabel('付款金额单位')).toBeVisible({ timeout: 10000 });
}

const extraCases = ['remote-delete', 'keep-local', 'both-delete', 'different-fields', 'same-unit',
  'edit-during-merge', 'swap', 'duplicate', 'merge-duplicate', 'restore', 'restore-one'] as const;

for (const scenario of extraCases) {
  test('301 双窗口字段合并 / ' + scenario, async ({ browser }) => runWindows(browser, scenario));
}

test('Round 22 multi-browser acceptance: isolated baselines (P1-01/P1-02) & explicit conflict selection (P2-01)', async ({
  browser,
}) => {
  await runWindows(browser, 'original');
});

async function runWindows(browser: Browser, scenario: typeof extraCases[number] | 'original') {
  test.setTimeout(180000);
  const { origin, loginToken, cleanup } = await bootUiServer();

  try {
    const tokenA = await loginToken('zhao.kai@xinghai.cn');
    const hdrA = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` };

    const getDetail = async () => {
      const r = await fetch(`${origin}/api/e9-workbench/workflows/301/detail`, { headers: hdrA });
      return (await r.json()) as {
        mappingEntries: Array<{ semanticKey: string; physicalFieldId?: string; unit?: string }>;
        rules: Array<{ ruleCode: string; policyRef?: string; params?: { threshold?: number } }>;
      };
    };

    // Seed workflow 301 with baseline mapping and rules
    await fetch(`${origin}/api/e9-workbench/inventory/import`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        items: [
          {
            workflowId: '301',
            workflowName: '对公付款审批流程301',
            categoryName: '财务资金',
            formId: '-301',
            isBill: '1',
            e9Status: 'active',
            fields: [
              { fieldId: 'field30101', fieldName: 'amount', fieldLabel: '本次付款金额', fieldType: 'currency' },
              { fieldId: 'field30102', fieldName: 'paytype', fieldLabel: '付款类型', fieldType: 'select' },
              { fieldId: 'field30103', fieldName: 'has_contract', fieldLabel: '是否有合同', fieldType: 'boolean' },
              { fieldId: 'field30104', fieldName: 'contract_amt', fieldLabel: '合同总金额', fieldType: 'currency' },
              { fieldId: 'field30105', fieldName: 'hist_paid', fieldLabel: '历史已付金额', fieldType: 'currency' },
              { fieldId: 'field30106', fieldName: 'custom_value', fieldLabel: '备用金额', fieldType: 'currency' },
            ],
            nodes: [{ nodeId: 'n_fin', nodeName: '财务复核', nodeType: 'approve', canFillComment: true, hiddenFieldIds: [] }],
          },
        ],
      }),
    });

    const seedMapping = await fetch(`${origin}/api/e9-workbench/workflows/301/field-mapping`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        expectedRevision: { expectAbsent: true },
        formKind: 'expense_payment',
        remarkFieldId: 'remark',
        entries: [
          { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'amount', semanticLabel: '付款金额', physicalFieldId: 'field30101', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
          { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: 'field30102', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
          { semanticKey: 'hasContract', semanticLabel: '是否有合同', physicalFieldId: 'field30103', fieldType: 'boolean', source: 'wfform_main', visibility: 'visible', required: false },
          { semanticKey: 'contractAmountYuan', semanticLabel: '合同总额', physicalFieldId: 'field30104', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
          { semanticKey: 'historicalPaidYuan', semanticLabel: '历史已付', physicalFieldId: 'field30105', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
        ],
      }),
    });

    const seedRules = await fetch(`${origin}/api/e9-workbench/workflows/301/rules`, {
      method: 'POST',
      headers: hdrA,
      body: JSON.stringify({
        expectedRevision: { expectAbsent: true },
        formKind: 'expense_payment',
        rules: [
          { ruleCode: 'PAY_TYPE_INVOICE', name: '发票核验红线', layer: 'hard_guardrail', enabled: true, immutable: true, action: 'block' },
          { ruleCode: 'PAY_CONTRACT_CAP', name: '合同累计上限', layer: 'workflow_node', enabled: true, action: 'must_review' },
          {
            ruleCode: 'PARAM_APPROVAL_THRESHOLD',
            name: '大额阈值',
            layer: 'global_fallback',
            enabled: true,
            action: 'warn',
            operator: 'gt',
            policyRef: '原制度',
            params: { threshold: 50000 },
          },
        ],
      }),
    });

    expect(seedMapping.status).toBe(200);
    expect(seedRules.status).toBe(200);
    const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    pageA.setDefaultTimeout(15000);
    pageB.setDefaultTimeout(15000);

    await Promise.all([
      loginAndOpenWorkbench(pageA, origin, 'zhao.kai@xinghai.cn'),
      loginAndOpenWorkbench(pageB, origin, 'shen.mz@xinghai.cn'),
    ]);

    if (scenario !== 'original') {
      const contract = (page: Page) => page.getByLabel('合同总额对应字段');
      const paid = (page: Page) => page.getByLabel('历史已付对应字段');
      const amountUnit = (page: Page) => page.getByLabel('付款金额单位');
      const contractUnit = (page: Page) => page.getByLabel('合同总额单位');
      const save = async (page: Page, status: number) => {
        const response = page.waitForResponse(r => r.url().endsWith('/field-mapping') && r.request().method() === 'POST');
        await page.getByRole('button', { name: '保存字段映射草稿' }).click();
        const result = await response;
        expect(result.status()).toBe(status);
        if (status === 200) await expect(page.getByText(/已保存字段映射/).first()).toBeVisible();
        if (status === 422) expect((await result.json()).code).toBe('E9_FINANCIAL_MAPPING_CONFLICT');
      };
      const read = async (key: string) => (await getDetail()).mappingEntries.find(e => e.semanticKey === key);
      try {
        if (scenario === 'restore' || scenario === 'restore-one') {
          await contract(pageB).selectOption('');
          await amountUnit(pageB).selectOption('wan');
          await save(pageB, 200);
          await pageA.reload({ waitUntil: 'domcontentloaded' });
          await loginAndOpenWorkbench(pageA, origin, 'zhao.kai@xinghai.cn');
          await expect(amountUnit(pageA)).toHaveValue('wan');
          if (scenario === 'restore-one') {
            await pageA.getByLabel('补回单个映射').selectOption('contractAmountYuan');
            await pageA.getByLabel(/合同总.*对应字段/).selectOption('field30104');
          } else await pageA.getByRole('button', { name: /智能推荐映射/ }).click();
          await expect(amountUnit(pageA)).toHaveValue('wan');
          await expect(pageA.getByLabel(/合同总.*对应字段/)).toHaveValue('field30104');
          await save(pageA, 200);
          expect((await read('amount'))?.unit).toBe('wan');
          expect((await read('contractAmountYuan'))?.physicalFieldId).toBe('field30104');
          return;
        }
        if (scenario === 'merge-duplicate') {
          // Both edits are valid in isolation. Combining them must not silently alias the two amounts.
          await contract(pageA).selectOption('field30106');
          await paid(pageB).selectOption('field30106');
          await save(pageB, 200);
          await save(pageA, 409);
          await pageA.getByTestId('e9-conflict-reapply-merge').click();
          const pending = pageA.waitForResponse(r => r.url().endsWith('/field-mapping') && r.request().method() === 'POST');
          await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
          expect((await pending).status()).toBe(422);
          await expect(pageA.getByTestId('e9-version-conflict-modal')).toContainText('不能共用字段');
          expect((await read('contractAmountYuan'))?.physicalFieldId).toBe('field30104');
          expect((await read('historicalPaidYuan'))?.physicalFieldId).toBe('field30106');
          return;
        }
        if (scenario === 'swap' || scenario === 'duplicate') {
          // B attempts the first half of a swap while A independently edits the draft.
          if (scenario === 'swap') await contract(pageA).selectOption('field30105');
          else await amountUnit(pageA).selectOption('wan');
          await paid(pageB).selectOption('field30104');
          await save(pageB, 422);
          await expect(pageB.getByText(/历史已付金额.*合同总金额|合同总金额.*历史已付金额/).first()).toBeVisible();
          if (scenario === 'swap') await paid(pageA).selectOption('field30104');
          await save(pageA, scenario === 'swap' ? 422 : 200);
          expect((await read('contractAmountYuan'))?.physicalFieldId).toBe('field30104');
          expect((await read('historicalPaidYuan'))?.physicalFieldId).toBe('field30105');
          return;
        }
        if (scenario === 'both-delete' || scenario === 'edit-during-merge') await contract(pageA).selectOption('');
        else if (scenario === 'different-fields') await amountUnit(pageA).selectOption('wan');
        else await contractUnit(pageA).selectOption('wan');
        if (scenario === 'same-unit' || scenario === 'edit-during-merge') await contractUnit(pageB).selectOption('wan');
        else await contract(pageB).selectOption('');
        await save(pageB, 200);
        await save(pageA, 409);
        await pageA.getByTestId('e9-conflict-reapply-merge').click();
        const confirm = pageA.getByTestId('e9-conflict-confirm-merge-save');
        const choices = pageA.locator('input[name="merge-map:contractAmountYuan:__struct"]');
        if (['remote-delete', 'keep-local', 'edit-during-merge'].includes(scenario)) {
          await expect(confirm).toBeDisabled();
          await (scenario === 'remote-delete' ? choices.last() : choices.first()).check();
        }
        if (scenario === 'edit-during-merge') {
          await amountUnit(pageB).selectOption('wan');
          await save(pageB, 200);
        }
        const response = pageA.waitForResponse(r => r.url().endsWith('/field-mapping') && r.request().method() === 'POST');
        await confirm.click();
        expect((await response).status()).toBe(scenario === 'edit-during-merge' ? 409 : 200);
        if (['keep-local', 'same-unit', 'edit-during-merge'].includes(scenario)) {
          expect(await read('contractAmountYuan')).toMatchObject({ physicalFieldId: 'field30104', unit: 'wan' });
        } else expect((await read('contractAmountYuan'))?.physicalFieldId || '').toBe('');
        if (scenario === 'different-fields' || scenario === 'edit-during-merge') expect((await read('amount'))?.unit).toBe('wan');
      } finally {
        await ctxA.close();
        await ctxB.close();
      }
      return;
    }

    // ===== Scenario 1: P1-01 via "保存并继续" =====
    // A edits rule policyRef='新制度' AND mapping amount.unit='wan' without saving
    await pageA.getByLabel('付款金额单位').selectOption('wan');
    await pageA.getByRole('button', { name: '规则与试跑' }).click();
    await pageA.getByLabel('阈值制度依据').fill('新制度');

    // B saves rules threshold=99000
    await pageB.getByRole('button', { name: '规则与试跑' }).click();
    await pageB.getByLabel('审批阈值(元)').fill('99000');
    await pageB.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageB.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    // A clicks top-level '平台总览' -> '保存并继续'
    await pageA.getByRole('button', { name: '平台总览' }).first().click();
    await expect(pageA.getByTestId('e9-unsaved-switch-modal')).toBeVisible();
    await pageA.getByTestId('e9-switch-save-continue').click();

    // A joint save must leave both drafts unchanged until conflict resolution.
    const conflictModal = pageA.getByTestId('e9-version-conflict-modal');
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await expect(conflictModal).toContainText('业务规则');
    await pageA.getByTestId('e9-conflict-reapply-merge').click();
    await expect(conflictModal).toContainText('新制度');
    await expect(conflictModal).toContainText('99,000');
    await expect(pageA.getByTestId('e9-conflict-confirm-merge-save')).toBeEnabled();

    // Server DB MUST still have B's 99000 BEFORE A confirms merge!
    const mid1 = await getDetail();
    expect(mid1.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold).toBe(99000);
    expect(mid1.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit).toBe('yuan');

    // Confirm auto-merge -> preserves BOTH policyRef='新制度' AND threshold=99000
    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(conflictModal).toBeHidden({ timeout: 10000 });
    await expect(pageA.getByTestId('e9-unsaved-switch-modal')).toBeHidden();
    const after1 = await getDetail();
    expect(after1.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit).toBe('wan');
    expect(after1.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold).toBe(99000);
    expect(after1.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.policyRef).toBe('新制度');

    // ===== Scenario 2: P1-02 reverse order (rules saved first, then mapping) — protect amount.unit='wan'! =====
    // Reset A & B onto fresh detail by refreshing both pages' mapping/rules cleanly
    await pageA.reload({ waitUntil: 'domcontentloaded' });
    await pageB.reload({ waitUntil: 'domcontentloaded' });
    await loginAndOpenWorkbench(pageA, origin, 'zhao.kai@xinghai.cn');
    await loginAndOpenWorkbench(pageB, origin, 'shen.mz@xinghai.cn');

    // Ensure starting state has amount.unit='wan' -> set baseline to amount='yuan', contract='yuan' via B first
    await pageB.getByLabel('付款金额单位').selectOption('yuan');
    await pageB.getByRole('button', { name: '保存字段映射草稿' }).click();
    await expect(pageB.getByText(/已保存字段映射/).first()).toBeVisible({ timeout: 10000 });

    // Re-sync A to baseline amount='yuan', contract='yuan'
    await pageA.reload({ waitUntil: 'domcontentloaded' });
    await loginAndOpenWorkbench(pageA, origin, 'zhao.kai@xinghai.cn');
    await expect(pageA.getByLabel('付款金额单位')).toHaveValue('yuan');

    // A edits contractAmountYuan='wan' (amount stays 'yuan' in A) + rule policyRef='制度R2'
    await pageA.getByLabel('合同总额单位').selectOption('wan');
    await pageA.getByRole('button', { name: '规则与试跑' }).click();
    await pageA.getByLabel('阈值制度依据').fill('制度R2');

    // B switches amount.unit to 'wan' and saves!
    await pageB.getByLabel('付款金额单位').selectOption('wan');
    await pageB.getByRole('button', { name: '保存字段映射草稿' }).click();
    await expect(pageB.getByText(/已保存字段映射/).first()).toBeVisible({ timeout: 10000 });

    // A saves rules FIRST (200), then manually saves mapping -> MUST trigger conflict modal (NOT revert amount to yuan!)
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageA.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    await pageA.getByRole('button', { name: '分组、模板与字段映射' }).click();
    await pageA.getByRole('button', { name: '保存字段映射草稿' }).click();
    await expect(conflictModal).toBeVisible({ timeout: 10000 });
    await expect(conflictModal).toContainText('字段映射');
    await pageA.getByTestId('e9-conflict-reapply-merge').click();

    // Server DB MUST still hold B's amount.unit='wan' BEFORE confirming!
    const mid2 = await getDetail();
    expect(mid2.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit).toBe('wan');

    await pageA.getByTestId('e9-conflict-confirm-merge-save').click();
    await expect(conflictModal).toBeHidden({ timeout: 10000 });
    const after2 = await getDetail();
    expect(after2.mappingEntries.find((e) => e.semanticKey === 'amount')?.unit).toBe('wan');
    expect(after2.mappingEntries.find((e) => e.semanticKey === 'contractAmountYuan')?.unit).toBe('wan');

    // ===== Scenario 3: P2-01 same-field conflict forces explicit choice (zero default selection!) =====
    await pageB.getByRole('button', { name: '规则与试跑' }).click();
    // Refresh B's rules baseline by reloading cleanly
    await pageB.reload({ waitUntil: 'domcontentloaded' });
    await loginAndOpenWorkbench(pageB, origin, 'shen.mz@xinghai.cn');
    await pageB.getByRole('button', { name: '规则与试跑' }).click();

    await pageA.getByRole('button', { name: '规则与试跑' }).click();
    await expect(pageA.getByLabel('审批阈值(元)')).toHaveValue('99000');

    // A sets threshold=80000 (unsaved)
    await pageA.getByLabel('审批阈值(元)').fill('80000');
    // B sets threshold=120000 and saves
    await pageB.getByLabel('审批阈值(元)').fill('120000');
    await pageB.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(pageB.getByText(/已保存 3 层结构化业务规则包/).first()).toBeVisible({ timeout: 10000 });

    // A tries to save -> conflict modal opens with BOTH radios UNCHECKED and Confirm button DISABLED!
    await pageA.getByRole('button', { name: '保存规则包草稿' }).first().click();
    await expect(conflictModal).toBeVisible({ timeout: 10000 });

    const conflictId = 'rule:PARAM_APPROVAL_THRESHOLD:threshold';
    await pageA.getByTestId('e9-conflict-reapply-merge').click();
    const options = conflictModal.locator(`input[name="merge-${conflictId}"]`);
    await expect(options).toHaveCount(2);
    const mineRadio = options.first();
    const latestRadio = options.last();
    await expect(mineRadio).toBeVisible();
    const confirmBtn = pageA.getByTestId('e9-conflict-confirm-merge-save');

    await expect(mineRadio).not.toBeChecked();
    await expect(latestRadio).not.toBeChecked();
    await expect(confirmBtn).toBeDisabled();

    // Explicitly pick 'mine' (80,000 元) -> Confirm button becomes enabled -> saves 80000
    await mineRadio.check();
    await expect(mineRadio).toBeChecked();
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();
    await expect(conflictModal).toBeHidden({ timeout: 10000 });

    const after3 = await getDetail();
    expect(after3.rules.find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD')?.params?.threshold).toBe(80000);

    // Same optional binding: stale window clears it while the other changes only its unit.
    for (const [page, email] of [[pageA, 'zhao.kai@xinghai.cn'], [pageB, 'shen.mz@xinghai.cn']] as const) {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await loginAndOpenWorkbench(page, origin, email);
      await expect(page.getByLabel('合同总额对应字段')).toHaveValue('field30104');
    }
    await pageA.getByLabel('合同总额对应字段').selectOption('');
    await pageB.getByLabel('合同总额单位').selectOption('yuan');
    await pageB.getByRole('button', { name: '保存字段映射草稿' }).click();
    await expect(pageB.getByText(/已保存字段映射/).first()).toBeVisible();
    await pageA.getByRole('button', { name: '保存字段映射草稿' }).click();
    await pageA.getByTestId('e9-conflict-reapply-merge').click();
    const binding = conflictModal.locator('input[name="merge-map:contractAmountYuan:__struct"]');
    await expect(binding).toHaveCount(2);
    await expect(binding.first()).not.toBeChecked();
    await expect(binding.last()).not.toBeChecked();
    await expect(confirmBtn).toBeDisabled();
    const readContract = async () => (await getDetail()).mappingEntries.find(e => e.semanticKey === 'contractAmountYuan');
    expect(await readContract()).toMatchObject({ physicalFieldId: 'field30104', unit: 'yuan' });
    await binding.first().check();
    await confirmBtn.click();
    await expect(conflictModal).toBeHidden();
    expect((await readContract())?.physicalFieldId || '').toBe('');

    await ctxA.close();
    await ctxB.close();
  } finally {
    await cleanup();
  }
}
