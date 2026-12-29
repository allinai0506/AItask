import assert from 'node:assert/strict';
import { fetchExpectedConfigurations, fetchExpectedRevision } from './helpers/e9RevisionHelper.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import type { AddressInfo } from 'node:net';
import { createHAFlowApp } from '../server/app';
import {
  E9_MAX_OPINION_LENGTH,
  computeE9PageBaselineHash,
  computeSha256Hex,
  generateThinE9LoaderScript,
} from '../server/connectors/e9LoaderContract';
import {
  E9_MAX_PROBE_ATTACHMENTS,
  E9_MAX_VERIFY_ATTACHMENTS,
} from '../server/connectors/e9WorkbenchService';
import { E9_MAX_OPINION_LENGTH as CLIENT_MAX_OPINION_LENGTH } from '../src/utils/e9Protocol';

const VOIDED_INVOICE_TEXT = [
  '电子发票（增值税专用发票）',
  '发票号码：24312000000099887766',
  '开票日期：2026-12-01',
  '购买方名称：星海科技',
  '销售方名称：示例供应商有限公司',
  '价税合计：1200.00',
  '税额：138.05',
  '发票状态：已作废',
].join('\n');

interface DynamicAttachment {
  fileId: string;
  fileName: string;
  fieldName: string;
  fieldLabel: string;
  content: string;
  httpStatus?: number;
  contentVersion?: string;
}

function makeTempDb(): { dbPath: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-e9-r8-'));
  return {
    dbPath: path.join(dir, 'haflow.sqlite'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

async function setupRound8Server(attachmentsRef: { items: DynamicAttachment[] }, title = '预付款申请单 #90801') {
  const { dbPath, cleanup } = makeTempDb();
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  process.env.DEMO_USER_PASSWORD = 'Round8-Test-Password-2026!';

  const counters = {
    probeCalls: [] as string[][],
    downloadCalls: [] as string[],
  };

  const instance = createHAFlowApp({
    dbPath,
    enabledPacks: 'e9-lite',
    checkStaticAssets: false,
  });
  const server = await new Promise<ReturnType<typeof instance.app.listen>>((r) => {
    const s = instance.app.listen(0, '127.0.0.1', () => r(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: 'shen.mz@xinghai.cn', password: process.env.DEMO_USER_PASSWORD }),
  });
  const loginBody = (await loginRes.json()) as { token: string; user: { id: string; name: string } };
  const authHeaders = { 'content-type': 'application/json', Authorization: `Bearer ${loginBody.token}` };

  instance.db.upsertWeaverUserMapping(
    {
      haflowUserId: loginBody.user.id,
      e9UserId: 'e9_u_r8',
      e9Workcode: 'W_E9_R8',
      e9LoginId: 'e9_u_r8',
      e9UserName: loginBody.user.name,
      departmentName: '财务',
      active: true,
    },
    loginBody.user.id
  );

  const svc = instance.weaverOaService;
  assert.ok(svc, 'weaverOaService must be initialized');
  (svc as unknown as Record<string, unknown>).getPublicConfigResponse = () => ({
    envStatus: { restApiReady: true },
  });
  (svc as unknown as Record<string, unknown>).getWorkflowRequest = async () => ({
    ok: true,
    workflow: {
      requestId: '90801',
      workflowId: '801',
      formId: '-801',
      isBill: '1',
      workflowName: '预付款审批流',
      currentNodeId: 'node_finance',
      status: '待办',
      requestName: title,
      mainTableFields: [
        { fieldName: 'field8101', fieldLabel: '本次付款金额', fieldValue: '800' },
        { fieldName: 'field8102', fieldLabel: '标题', fieldValue: title },
        { fieldName: 'field8103', fieldLabel: '付款类型', fieldValue: '预付款' },
      ],
      attachments: attachmentsRef.items.map((a) => ({
        fileId: a.fileId,
        fileName: a.fileName,
        fieldName: a.fieldName,
        fieldLabel: a.fieldLabel,
      })),
    },
  });
  (svc as unknown as Record<string, unknown>).probeAttachments = async (args: { fileIds: string[] }) => {
    counters.probeCalls.push([...args.fileIds]);
    return {
      ok: true,
      items: args.fileIds.map((fileId) => {
        const found = attachmentsRef.items.find((a) => a.fileId === fileId);
        if (!found) return { fileId, status: 'unverified', httpStatus: 404 };
        const st = found.httpStatus ?? 200;
        if (st === 403) return { fileId, status: 'forbidden', httpStatus: 403 };
        if (st === 404) return { fileId, status: 'unverified', httpStatus: 404 };
        return { fileId, status: 'accessible', httpStatus: 200 };
      }),
    };
  };
  (svc as unknown as Record<string, unknown>).downloadAttachment = async (args: { fileId: string }) => {
    counters.downloadCalls.push(args.fileId);
    const found = attachmentsRef.items.find((a) => a.fileId === args.fileId);
    if (!found) return { ok: false, status: 404, error: 'Not Found' };
    const st = found.httpStatus ?? 200;
    if (st === 403) return { ok: false, status: 403, error: 'Forbidden' };
    if (st === 404) return { ok: false, status: 404, error: 'Not Found' };
    return {
      ok: true,
      status: 200,
      contentType: 'text/plain; charset=utf-8',
      fileName: found.fileName,
      body: Buffer.from(found.content, 'utf8'),
      contentVersion: found.contentVersion || 'v1',
    };
  };

  const invRes = await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      sourceMode: 'manifest_import',
      items: [
        {
          workflowId: '801',
          workflowName: '预付款审批流',
          categoryName: '财务',
          formId: '-801',
          isBill: '1',
          e9Status: 'active',
          fields: [
            { fieldId: 'field8101', fieldName: 'field8101', fieldLabel: '本次付款金额', fieldType: 'currency' },
            { fieldId: 'field8102', fieldName: 'field8102', fieldLabel: '标题', fieldType: 'text' },
            { fieldId: 'field8103', fieldName: 'field8103', fieldLabel: '付款类型', fieldType: 'text' },
            { fieldId: 'field8105', fieldName: 'field8105', fieldLabel: '补充附件', fieldType: 'attachment' },
          ],
          nodes: [
            {
              nodeId: 'node_finance',
              nodeName: '财务审批',
              nodeType: 'approve',
              canFillComment: true,
              hiddenFieldIds: [],
            },
          ],
        },
      ],
    }),
  });
  assert.equal(invRes.status, 200, await invRes.text());

  const mapRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/801/field-mapping`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      formKind: 'generic',
      remarkFieldId: 'remark',
      expectedRevision: await fetchExpectedRevision(baseUrl, '801', authHeaders, 'mapping'),
      entries: [
        { semanticKey: 'title', semanticLabel: '标题', physicalFieldId: 'field8102', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
        { semanticKey: 'amount', semanticLabel: '本次付款金额', physicalFieldId: 'field8101', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
      ],
    }),
  });
  assert.equal(mapRes.status, 200, await mapRes.text());

  const ruleRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/801/rules`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      formKind: 'generic',
      expectedRevision: await fetchExpectedRevision(baseUrl, '801', authHeaders, 'rules'),
      rules: [
        {
          ruleCode: 'PARAM_APPROVAL_THRESHOLD',
          name: '大额阈值',
          layer: 'global_fallback',
          enabled: true,
          action: 'warn',
          params: { threshold: 50000 },
        },
      ],
    }),
  });
  assert.equal(ruleRes.status, 200, await ruleRes.text());

  const genRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/801/acceptance-cases/generate`, {
    method: 'POST',
    headers: authHeaders,
  });
  assert.equal(genRes.status, 200, await genRes.text());
  const valRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/801/validation/run`, {
    method: 'POST',
    headers: authHeaders,
  });
  assert.equal(valRes.status, 200, await valRes.text());

  const freezeRes = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      batchName: 'R8 验收批次',
      workflowIds: ['801'],
      expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['801'], authHeaders),
      grayScope: { workflowIds: ['801'], userIds: [loginBody.user.id] },
      confirmationNotes: 'round8',
    }),
  });
  const freezeText = await freezeRes.text();
  assert.equal(freezeRes.status, 200, `freeze failed: ${freezeText}`);
  const freezeBody = JSON.parse(freezeText) as { batch: { id: string; concurrencyToken: string } };
  const pubRes = await fetch(`${baseUrl}/api/e9-workbench/batches/${freezeBody.batch.id}/publish`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ expectedConcurrencyToken: freezeBody.batch.concurrencyToken }),
  });
  assert.equal(pubRes.status, 200, await pubRes.text());

  const pageBaseline = {
    main: [
      { semanticKey: 'amount', physicalFieldId: 'field8101', unit: 'yuan' as const, status: 'value' as const, value: '800' },
      { semanticKey: 'title', physicalFieldId: 'field8102', status: 'value' as const, value: title },
    ],
    details: [],
    attachments: [],
  };
  const pageBaselineHash = computeE9PageBaselineHash(pageBaseline);

  const callPreReview = async () => {
    const resp = await fetch(`${baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        externalId: '90801',
        title,
        sourceSystem: 'weaver_oa_e9',
        processId: '801',
        formId: '-801',
        nodeId: 'node_finance',
        formFields: { title, amount: '800', paymentType: '预付款' },
        pageBaseline,
        pageBaselineHash,
        useAi: false,
      }),
    });
    const text = await resp.text();
    assert.equal(resp.status, 200, `embed-pre-review failed: ${text}`);
    return JSON.parse(text) as {
      ledgerId: string;
      snapshotHash: string;
      item: { decision: string; suggestedNote: string; riskFlags: string[] };
      formValidationReport?: { findings: Array<{ code: string; status: string; label: string; detail: string }> };
    };
  };

  const callDryRun = async () => {
    const resp = await fetch(`${baseUrl}/api/e9-workbench/dry-run`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        workflowId: '801',
        mode: 'live_e9_readonly',
        requestId: '90801',
        nodeId: 'node_finance',
      }),
    });
    const text = await resp.text();
    assert.equal(resp.status, 200, `dry-run failed: ${text}`);
    return JSON.parse(text) as {
      result: {
        decision: string;
        overallStatus: string;
        findings: Array<{ code: string; status: string; detail: string }>;
        attachments: Array<{ fileId: string; status: string; reason?: string }>;
      };
    };
  };

  return {
    baseUrl,
    authHeaders,
    userId: loginBody.user.id,
    instance,
    counters,
    callPreReview,
    callDryRun,
    close: async () => {
      await new Promise<void>((r) => server.close(() => r()));
      instance.db.close();
      cleanup();
      if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
      else process.env.DEMO_USER_PASSWORD = prevPwd;
    },
  };
}

function createFakeElement(tagName: string) {
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  return {
    tagName: tagName.toUpperCase(),
    id: '',
    type: '',
    value: '',
    textContent: '',
    title: '',
    src: '',
    readOnly: false,
    disabled: false,
    style: { cssText: '', width: '', display: '', fontWeight: '' },
    children: [] as unknown[],
    parentNode: null as { removeChild: (el: unknown) => void } | null,
    contentWindow: {
      __posted: [] as Array<{ msg: Record<string, unknown>; targetOrigin: string }>,
      postMessage(msg: Record<string, unknown>, targetOrigin: string) {
        this.__posted.push({ msg, targetOrigin });
      },
    },
    appendChild(child: { parentNode: unknown }) {
      this.children.push(child);
      child.parentNode = this;
      return child;
    },
    removeChild(child: unknown) {
      this.children = this.children.filter((c) => c !== child);
    },
    addEventListener(name: string, fn: (ev: unknown) => void) {
      const list = listeners.get(name) || [];
      list.push(fn);
      listeners.set(name, list);
    },
    dispatchEvent() {
      return true;
    },
  };
}

function createMinimalLoaderHarness() {
  let wfCommentModel = '';
  let writeCallCount = 0;
  const domTextarea = {
    tagName: 'TEXTAREA',
    id: 'remark',
    name: 'remark',
    value: '',
    readOnly: false,
    disabled: false,
    dispatchEvent: () => true,
  };
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const body = createFakeElement('body');
  let iframeEl: ReturnType<typeof createFakeElement> | null = null;
  const doc = {
    readyState: 'complete',
    body,
    createElement(tag: string) {
      const el = createFakeElement(tag);
      if (tag === 'iframe') iframeEl = el;
      return el;
    },
    getElementById: (id: string) => (id === 'remark' ? domTextarea : null),
    querySelector: () => domTextarea,
  };
  const baseInfo = {
    requestid: '90801',
    workflowid: '801',
    formid: '-801',
    nodeid: 'node_finance',
    isbill: '1',
    currentuserid: 'e9_u_r8',
    readonly: false,
  };
  const win: Record<string, unknown> = {
    location: {
      origin: 'https://oa.example.com',
      href: 'https://oa.example.com/spa/workflow/static4form/index.html?requestid=90801',
      search: '?requestid=90801',
      hash: '',
    },
    innerWidth: 1440,
    WfForm: {
      getBaseInfo: () => ({ ...baseInfo }),
      getFieldCurViewAttr: () => '1',
      getSelectShowName: () => '',
      getBrowserShowName: () => '',
      getDetailAllRowIndexStr: () => '',
      getFieldValue: (fid: string) => (fid === 'remark' ? wfCommentModel : '800'),
      changeFieldValue: (fid: string, payload: { value?: string }) => {
        writeCallCount += 1;
        if (fid === 'remark') wfCommentModel = String(payload?.value ?? '');
        return true;
      },
    },
    addEventListener(name: string, fn: (ev: unknown) => void) {
      const list = listeners.get(name) || [];
      list.push(fn);
      listeners.set(name, list);
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
  };
  const script = generateThinE9LoaderScript({
    haflowBaseUrl: 'https://haflow.example.com',
    trustedOrigins: ['https://haflow.example.com', 'https://oa.example.com'],
  });
  vm.runInNewContext(script, {
    window: win,
    document: doc,
    URL,
    URLSearchParams,
    Event: class {
      constructor(public type: string) {}
    },
    console,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    parseInt,
    parseFloat,
  });

  const emitFromIframe = (data: Record<string, unknown>) => {
    for (const fn of listeners.get('message') || []) {
      fn({ origin: 'https://haflow.example.com', source: iframeEl!.contentWindow, data });
    }
  };
  const waitForPosted = async (type: string, minCount = 1, timeoutMs = 2000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const list = iframeEl!.contentWindow.__posted.filter((p) => p.msg.type === type);
      if (list.length >= minCount) return list[list.length - 1].msg;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for ${type}`);
  };
  return {
    emitFromIframe,
    waitForPosted,
    getWfComment: () => wfCommentModel,
    getWriteCallCount: () => writeCallCount,
  };
}

test('Round 8 P0-1: prepayment voided invoice losing permission (403) MUST stay must_review and never suggest approve', async () => {
  const attachmentsRef: { items: DynamicAttachment[] } = {
    items: [
      {
        fileId: 'att_generic_void',
        fileName: '补充扫描件.txt',
        fieldName: 'field8105',
        fieldLabel: '补充附件',
        content: VOIDED_INVOICE_TEXT,
        httpStatus: 200,
        contentVersion: 'v1',
      },
    ],
  };
  const env = await setupRound8Server(attachmentsRef);
  try {
    // Pass 1: readable voided invoice in generic attachment field -> must_review
    const r1 = await env.callPreReview();
    assert.equal(r1.item.decision, 'must_review');
    assert.ok(r1.formValidationReport?.findings.some((f) => f.code === 'INVOICE_ABNORMAL_OR_UNVERIFIED'));

    // Pass 2: permission revoked (403) -> MUST NOT clear risk or return suggest_approve!
    attachmentsRef.items[0].httpStatus = 403;
    const r2 = await env.callPreReview();
    assert.equal(r2.item.decision, 'must_review', `expected must_review after 403, got ${r2.item.decision}`);
    assert.ok(
      !r2.item.suggestedNote.includes('同意继续流转'),
      `suggestedNote must not approve after 403: ${r2.item.suggestedNote}`
    );
    assert.ok(
      r2.formValidationReport?.findings.some((f) => f.code === 'ATTACHMENT_EVIDENCE_UNVERIFIED' && f.status === 'unverified'),
      `expected ATTACHMENT_EVIDENCE_UNVERIFIED finding, got ${JSON.stringify(r2.formValidationReport?.findings)}`
    );

    // Dry-run path shares same fail-closed evidence guard
    const dr = await env.callDryRun();
    assert.equal(dr.result.decision, 'must_review', `dry-run must return must_review after 403, got ${dr.result.decision}`);
    assert.ok(
      dr.result.findings.some((f) => f.code === 'ATTACHMENT_EVIDENCE_UNVERIFIED' && f.status === 'unverified'),
      `dry-run must report ATTACHMENT_EVIDENCE_UNVERIFIED: ${JSON.stringify(dr.result.findings)}`
    );
  } finally {
    await env.close();
  }
});

test('Round 8 P0-2: voided invoice at #6 vs #7 both block approval (explicitly marking #7+ unverified under bounded limits)', async () => {
  assert.equal(E9_MAX_PROBE_ATTACHMENTS, 12);
  assert.equal(E9_MAX_VERIFY_ATTACHMENTS, 6);

  const makeNormal = (idx: number): DynamicAttachment => ({
    fileId: `normal_${idx}`,
    fileName: `补充材料_${idx}.txt`,
    fieldName: 'field8105',
    fieldLabel: '补充附件',
    content: `项目说明材料编号 ${idx}，用于补充预付款业务背景说明。`,
    httpStatus: 200,
    contentVersion: 'v1',
  });
  const voided: DynamicAttachment = {
    fileId: 'void_inv_7',
    fileName: '补充扫描件.txt',
    fieldName: 'field8105',
    fieldLabel: '补充附件',
    content: VOIDED_INVOICE_TEXT,
    httpStatus: 200,
    contentVersion: 'v1',
  };

  // Case A: voided invoice at position #6 (index 5) -> verified & flagged as abnormal invoice
  const items6 = [makeNormal(1), makeNormal(2), makeNormal(3), makeNormal(4), makeNormal(5), voided, makeNormal(7)];
  const env6 = await setupRound8Server({ items: items6 });
  try {
    const r6 = await env6.callPreReview();
    assert.equal(r6.item.decision, 'must_review');
    assert.ok(r6.formValidationReport?.findings.some((f) => f.code === 'INVOICE_ABNORMAL_OR_UNVERIFIED'));
    assert.ok(
      r6.formValidationReport?.findings.some((f) => f.code === 'ATTACHMENT_VERIFICATION_INCOMPLETE' && f.status === 'unverified')
    );
    assert.equal(env6.counters.downloadCalls.length, E9_MAX_VERIFY_ATTACHMENTS);
  } finally {
    await env6.close();
  }

  // Case B: voided invoice at position #7 (index 6) -> NEVER silently skipped to suggest_approve!
  const items7 = [makeNormal(1), makeNormal(2), makeNormal(3), makeNormal(4), makeNormal(5), makeNormal(6), voided];
  const env7 = await setupRound8Server({ items: items7 });
  try {
    const r7 = await env7.callPreReview();
    assert.equal(r7.item.decision, 'must_review', `position #7 must block approval, got ${r7.item.decision}`);
    assert.ok(!r7.item.suggestedNote.includes('同意继续流转'));
    assert.ok(
      r7.formValidationReport?.findings.some((f) => f.code === 'ATTACHMENT_VERIFICATION_INCOMPLETE' && f.status === 'unverified'),
      `expected ATTACHMENT_VERIFICATION_INCOMPLETE, got ${JSON.stringify(r7.formValidationReport?.findings)}`
    );
    assert.equal(env7.counters.downloadCalls.length, E9_MAX_VERIFY_ATTACHMENTS);

    const dr7 = await env7.callDryRun();
    assert.equal(dr7.result.decision, 'must_review', `dry-run position #7 must return must_review, got ${dr7.result.decision}`);
    assert.ok(
      dr7.result.findings.some((f) => f.code === 'ATTACHMENT_VERIFICATION_INCOMPLETE' && f.status === 'unverified'),
      `dry-run must report ATTACHMENT_VERIFICATION_INCOMPLETE: ${JSON.stringify(dr7.result.findings)}`
    );
  } finally {
    await env7.close();
  }
});

test('Round 8 Ledger-1 & Ledger-2: duplicate rejected (409), explicit revision updates same row with audit, ignore blocked after adoption (409)', async () => {
  const env = await setupRound8Server({
    items: [
      {
        fileId: 'normal_1',
        fileName: '业务说明.txt',
        fieldName: 'field8105',
        fieldLabel: '补充附件',
        content: '常规业务背景说明材料，不含发票或异常条款。',
        httpStatus: 200,
      },
    ],
  });
  try {
    const pr = await env.callPreReview();
    const firstText = '同意继续流转';
    const firstRes = await fetch(`${env.baseUrl}/api/approval-agent/embed-ledger/${pr.ledgerId}/feedback`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({
        action: 'adopted_direct',
        finalOpinion: firstText,
        verifiedReadBack: true,
        attemptId: 'att-r8-1',
        opinionHash: computeSha256Hex(firstText),
        requestId: '90801',
      }),
    });
    assert.equal(firstRes.status, 200, await firstRes.text());

    // Plain duplicate with new attemptId WITHOUT reviseAfterAdoption MUST still return 409 DUPLICATE_ADOPTION
    const dupRes = await fetch(`${env.baseUrl}/api/approval-agent/embed-ledger/${pr.ledgerId}/feedback`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({
        action: 'adopted_edited',
        finalOpinion: '请暂缓付款',
        verifiedReadBack: true,
        attemptId: 'att-r8-dup',
        opinionHash: computeSha256Hex('请暂缓付款'),
        requestId: '90801',
      }),
    });
    assert.equal(dupRes.status, 409);
    const dupBody = (await dupRes.json()) as { code?: string };
    assert.equal(dupBody.code, 'DUPLICATE_ADOPTION');

    // Explicit verified revision updates the SAME ledger row and logs immutable audit entry
    const revText = '请暂缓付款，需补充确认交期';
    const revRes = await fetch(`${env.baseUrl}/api/approval-agent/embed-ledger/${pr.ledgerId}/feedback`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({
        action: 'adopted_edited',
        finalOpinion: revText,
        verifiedReadBack: true,
        attemptId: 'att-r8-2',
        opinionHash: computeSha256Hex(revText),
        requestId: '90801',
        reviseAfterAdoption: true,
      }),
    });
    assert.equal(revRes.status, 200, await revRes.text());
    const revRow = env.instance.db.getEmbedPreReviewLedgerById(pr.ledgerId);
    assert.equal(revRow?.feedbackAction, 'adopted_edited');
    assert.equal(revRow?.finalOpinion, revText);
    assert.equal(revRow?.adoptedAttemptId, 'att-r8-2');

    // Ledger row count stays 1 (no double-counting)
    const rows = env.instance.db.listEmbedPreReviewLedger({ userId: env.userId, limit: 50 });
    assert.equal(rows.length, 1);

    // Immutable audit log recorded the revision
    const auditLogs = env.instance.db.getAuditLogs(20);
    assert.ok(auditLogs.some((a) => a.action.includes('修订外部预审采纳意见') && a.entityId === pr.ledgerId));

    // Ledger-2: trying to overwrite an already-adopted row with 'ignored' MUST return 409 ALREADY_ADOPTED
    const ignoreRes = await fetch(`${env.baseUrl}/api/approval-agent/embed-ledger/${pr.ledgerId}/feedback`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({
        action: 'ignored',
        finalOpinion: '想改成忽略',
      }),
    });
    assert.equal(ignoreRes.status, 409);
    const ignoreBody = (await ignoreRes.json()) as { code?: string };
    assert.equal(ignoreBody.code, 'ALREADY_ADOPTED');
    const afterIgnoreRow = env.instance.db.getEmbedPreReviewLedgerById(pr.ledgerId);
    assert.equal(afterIgnoreRow?.feedbackAction, 'adopted_edited');
    assert.equal(afterIgnoreRow?.finalOpinion, revText);
  } finally {
    await env.close();
  }
});

test('Round 8 Ledger-3: unified E9_MAX_OPINION_LENGTH=4000 preserves 1004-char opinion verbatim and rejects >4000 before WfForm write', async () => {
  assert.equal(E9_MAX_OPINION_LENGTH, 4000);
  assert.equal(CLIENT_MAX_OPINION_LENGTH, 4000);

  const opinion1004 = '拟请财务复核付款条款并核对合同交期。'.repeat(58).slice(0, 1004);
  assert.equal(opinion1004.length, 1004);
  const opinion4001 = '测'.repeat(4001);

  // Loader check
  const loader = createMinimalLoaderHarness();
  loader.emitFromIframe({ type: 'haflow:embed-ready', protocolVersion: '2.0' });
  const loc = await loader.waitForPosted('haflow:locate-request');
  const corrId = String(loc.correlationId);
  loader.emitFromIframe({
    type: 'haflow:field-read-plan',
    protocolVersion: '2.0',
    correlationId: corrId,
    payload: {
      allowed: true,
      configVersion: 'cfg-v1',
      remarkFieldId: 'remark',
      commentWritable: true,
      allowedFieldReadPlan: [{ physicalFieldId: 'field8101', source: 'wfform_main' }],
    },
  });
  const fv = await loader.waitForPosted('haflow:field-values');
  const pageHash = String((fv.payload as Record<string, unknown>).pageBaselineHash || '');

  // 4001 chars -> rejected BEFORE calling WfForm.changeFieldValue
  loader.emitFromIframe({
    type: 'haflow:fill-opinion-request',
    protocolVersion: '2.0',
    correlationId: corrId,
    payload: {
      attemptId: 'att-too-long',
      ledgerId: 'led-1',
      requestId: '90801',
      workflowId: '801',
      formId: '-801',
      nodeId: 'node_finance',
      userId: 'e9_u_r8',
      configVersion: 'cfg-v1',
      remarkFieldId: 'remark',
      opinion: opinion4001,
      opinionHash: computeSha256Hex(opinion4001),
      expectedPageBaselineHash: pageHash,
    },
  });
  const tooLongRes = await loader.waitForPosted('haflow:fill-opinion-result', 1);
  assert.equal((tooLongRes.payload as Record<string, unknown>).ok, false);
  assert.equal((tooLongRes.payload as Record<string, unknown>).code, 'OPINION_TOO_LONG');
  assert.equal(loader.getWriteCallCount(), 0);

  // 1004 chars -> written & read back verbatim
  loader.emitFromIframe({
    type: 'haflow:fill-opinion-request',
    protocolVersion: '2.0',
    correlationId: corrId,
    payload: {
      attemptId: 'att-1004',
      ledgerId: 'led-1',
      requestId: '90801',
      workflowId: '801',
      formId: '-801',
      nodeId: 'node_finance',
      userId: 'e9_u_r8',
      configVersion: 'cfg-v1',
      remarkFieldId: 'remark',
      opinion: opinion1004,
      opinionHash: computeSha256Hex(opinion1004),
      expectedPageBaselineHash: pageHash,
    },
  });
  const okRes = await loader.waitForPosted('haflow:fill-opinion-result', 2);
  assert.equal((okRes.payload as Record<string, unknown>).ok, true);
  assert.equal((okRes.payload as Record<string, unknown>).verifiedReadBack, true);
  assert.equal(loader.getWfComment().length, 1004);
  assert.equal(loader.getWfComment(), opinion1004);

  // Server check
  const env = await setupRound8Server({ items: [] });
  try {
    const pr = await env.callPreReview();
    const save1004 = await fetch(`${env.baseUrl}/api/approval-agent/embed-ledger/${pr.ledgerId}/feedback`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({
        action: 'adopted_edited',
        finalOpinion: opinion1004,
        verifiedReadBack: true,
        attemptId: 'att-srv-1004',
        opinionHash: computeSha256Hex(opinion1004),
        requestId: '90801',
      }),
    });
    assert.equal(save1004.status, 200, await save1004.text());
    const stored = env.instance.db.getEmbedPreReviewLedgerById(pr.ledgerId);
    assert.equal(stored?.finalOpinion?.length, 1004);
    assert.equal(stored?.finalOpinion, opinion1004);

    // Server rejects 4001 chars cleanly with 400 OPINION_TOO_LONG
    const pr2 = await env.callPreReview();
    const save4001 = await fetch(`${env.baseUrl}/api/approval-agent/embed-ledger/${pr2.ledgerId}/feedback`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({
        action: 'adopted_edited',
        finalOpinion: opinion4001,
        verifiedReadBack: true,
        attemptId: 'att-srv-4001',
        opinionHash: computeSha256Hex(opinion4001),
        requestId: '90801',
      }),
    });
    assert.equal(save4001.status, 400);
    const body4001 = (await save4001.json()) as { code?: string };
    assert.equal(body4001.code, 'OPINION_TOO_LONG');
  } finally {
    await env.close();
  }
});

test('Round 8 P0-3 & Ledger-2/3/4 UI contracts in EmbedApprovalCardView.tsx', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/components/embed/EmbedApprovalCardView.tsx'), 'utf8');

  // P0-3: textarea disabled during backfillBusy + opinionDraftRef re-checked after both async awaits
  assert.match(src, /id="embed-opinion"[\s\S]{0,120}disabled=\{backfillBusy\}/);
  const recheckMatches = src.match(/if \(normalizeOpinionText\(opinionDraftRef\.current\) !== text\)/g) || [];
  assert.ok(recheckMatches.length >= 2, `expected >= 2 post-await opinionDraftRef guards, found ${recheckMatches.length}`);

  // Ledger-1: sends reviseAfterAdoption flag on verified revision
  assert.match(src, /reviseAfterAdoption:\s*opSnapshot\.isRevision === true/);

  // Ledger-2: Ignore button disabled when any confirmed or pending backfill exists on the current ledger
  assert.match(src, /disabled=\{backfillBusy \|\| currentHasBackfill\}/);

  // Ledger-3: pre-write client-side E9_MAX_OPINION_LENGTH check
  assert.match(src, /if \(text\.length > E9_MAX_OPINION_LENGTH\)/);

  // Ledger-4: all 3 auto re-review paths (+ manual re-review) go through scheduleAutoReReview + inFlightReviewKeyRef dedup
  const autoMatches = src.match(/scheduleAutoReReview\(freshCtx\)/g) || [];
  assert.ok(autoMatches.length >= 3, `expected >= 3 re-review sites to use scheduleAutoReReview, found ${autoMatches.length}`);
  assert.match(src, /lastReviewedKeyRef\.current = computeReviewContextKey\(freshCtx\);\s*(?:contextRef\.current = freshCtx;\s*)?setContext\(freshCtx\);/);
  assert.match(src, /if \(!useAi && inFlightReviewKeyRef\.current === reviewKey(?: && reviewAbortRef\.current)?\)/);
});
