import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  evaluateExpensePaymentRules,
} from '../server/agents/weaverE9FormRules.ts';
import {
  E9_RULE_REQUIRED_FIELDS,
  runFiveLayerValidation,
} from '../server/configAssets/configValidationEngine.ts';
import { generatePrefilledEcodeSnippet } from '../server/connectors/weaverE9SetupAssistant.ts';
import type { ConfigAsset } from '../src/types/domain.ts';

test('TDD-01: PAY_CONTRACT_CAP returns unverified when hasContract=true and historicalPaidYuan is missing (never defaults to 0)', () => {
  const report = evaluateExpensePaymentRules({
    paymentType: '含票付款',
    hasContract: true,
    contractAmountYuan: 100000,
    currentPaymentYuan: 40000,
    hasVerifiedInvoice: true,
    // historicalPaidYuan intentionally omitted
  });
  const cap = report.findings.find((f) => f.code === 'PAY_CONTRACT_CAP');
  assert.ok(cap, 'PAY_CONTRACT_CAP finding must be present');
  assert.equal(cap.status, 'unverified', 'missing historicalPaidYuan must fail-closed as unverified');
});

test('TDD-02: Rule dictionary aligns canonical PAY_TYPE_INVOICE (with PAY_INVOICE_MATCH alias) and Layer 5 reads rule.params.threshold', () => {
  assert.ok(Array.isArray(E9_RULE_REQUIRED_FIELDS.PAY_TYPE_INVOICE), 'PAY_TYPE_INVOICE must exist in E9_RULE_REQUIRED_FIELDS');

  const asset: ConfigAsset = {
    assetId: 'ca-test-threshold',
    assetKey: 'rule_bundle.threshold_align',
    assetType: 'rule_bundle',
    name: '阈值对齐测试规则包',
    description: '',
    scopeTier: 'customer_specific',
    tenantKey: 'default',
    owner: 'tester',
    category: 'finance',
    tags: [],
    compatibility: {},
    parameters: [],
    parameterBindings: {},
    sourceTable: null,
    sourceRefId: null,
    isTemplate: false,
    originPackageId: null,
    originTemplateId: null,
    originTemplateVersion: null,
    status: 'draft',
    currentVersion: '1.0.0',
    publishedVersion: null,
    publishedAt: null,
    contentHash: 'abc',
    content: {
      schemaVersion: '1.0.0',
      formKind: 'expense_payment',
      rules: [
        {
          ruleCode: 'PARAM_APPROVAL_THRESHOLD',
          name: '审批金额阈值',
          enabled: true,
          params: { threshold: 50000 },
        },
      ],
      testCases: [
        {
          id: 'TC-TH-1',
          name: '超过 rule.params.threshold 触发预警',
          input: {
            paymentType: '预付款',
            hasContract: false,
            currentPaymentYuan: 65000,
          },
          expectedStatus: 'needs_action',
          expectedCodes: ['PARAM_APPROVAL_THRESHOLD'],
        },
      ],
    },
    createdBy: 'u-1',
    updatedBy: 'u-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  const result = runFiveLayerValidation(
    {
      asset,
      dependencies: [],
      allAssetsById: new Map([[asset.assetId, asset]]),
      sources: [],
      targetEnv: 'staging',
      llmConfigured: false,
    },
    () => [],
    {
      runId: 'CVR-TDD-1',
      actorId: 'u-1',
      actorName: 'tester',
      createdAt: '2026-01-01T00:00:00.000Z',
    }
  );
  const tcRes = result.testCaseResults.find((t) => t.caseId === 'TC-TH-1');
  assert.ok(tcRes, 'Layer 5 test case must run');
  assert.equal(tcRes.passed, true, `Layer 5 must read rule.params.threshold (detail: ${tcRes.detail})`);
});

test('TDD-03: Thin single-version loader v2.0.0 excludes bundled field mappings, graylist, rules, secrets, and full-DOM scan', () => {
  const snippet = generatePrefilledEcodeSnippet({
    haflowBaseUrl: 'https://haflow.example.com',
    grayWorkflowIds: ['101', '102'],
    grayUserIds: ['88'],
    fieldMappings: [
      {
        workflowId: '101',
        workflowName: '测试付款流程',
        processCode: 'pay_01',
        formKind: 'expense_payment',
        fieldMap: { amount: 'field10004', bankAccount: 'field10099' },
        detailTables: { detail1: 'detail_1' },
        attachmentFieldIds: ['field10020'],
        remarkFieldId: 'remark',
        formId: '-42',
        isBill: '1',
        clonedFromWorkflowId: '',
        updatedBy: 'tester',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  });

  assert.match(snippet, /2\.0\.0/, 'loader must advertise version 2.0.0');
  assert.match(snippet, /haflow:locate-request/, 'loader must use minimal-locator postMessage v2 handshake');
  assert.equal(snippet.includes('field10004'), false, 'thin loader must NOT bundle workflow field IDs');
  assert.equal(snippet.includes('WORKFLOW_FIELD_MAPS'), false, 'thin loader must NOT bundle WORKFLOW_FIELD_MAPS');
  assert.equal(snippet.includes('GRAY_RELEASE'), false, 'thin loader must NOT bundle GRAY_RELEASE');
  assert.equal(snippet.includes('scanWholeFormFields'), false, 'thin loader must NOT run full-page DOM scan');
  assert.equal(snippet.includes('VISUAL_FIELD_PICKER'), false, 'thin loader must NOT bundle visual DOM picker');
});

test('TDD-04: PAY_TYPE_INVOICE rejects generic accessible contract PDF when hasVerifiedInvoice is not explicitly true', () => {
  const report = evaluateExpensePaymentRules({
    paymentType: '含票付款',
    hasContract: false,
    invoiceCount: 1,
    // Even if an attachment count exists, without verified invoice status it must NOT pass
  });
  const inv = report.findings.find((f) => f.code === 'PAY_TYPE_INVOICE');
  assert.ok(inv);
  assert.notEqual(inv.status, 'pass', 'unverified attachment count alone must NOT satisfy PAY_TYPE_INVOICE');
});

test('TDD-05: Static sanity — personalApprovalRoutes removes unconditional hasAccessibleAttachment -> hasVerifiedInvoice shortcut', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'server/routes/personalApprovalRoutes.ts'), 'utf8');
  assert.equal(
    /hasVerifiedInvoice\s*:\s*hasAccessibleAttachment\s*===\s*true\s*\?\s*true/.test(src),
    false,
    'must not treat any accessible attachment (e.g. contract PDF) as verified invoice'
  );
  // keep tmpdir import lint-clean
  assert.ok(os.tmpdir().length > 0);
});
