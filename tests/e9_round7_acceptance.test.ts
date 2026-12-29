import assert from 'node:assert/strict';
import { fetchExpectedConfigurations, fetchExpectedRevision } from './helpers/e9RevisionHelper.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import type { AddressInfo } from 'node:net';
import { createHAFlowApp } from '../server/app';
import {
  E9_LOADER_VERSION,
  E9_PROTOCOL_REVISION,
  E9_PROTOCOL_VERSION,
  E9_REQUIRED_BACKFILL_CAPABILITIES,
  computeE9PageBaselineHash,
  computeSha256Hex,
  generateThinE9LoaderScript,
  normalizeOpinionText,
  normalizePageValueForBaseline,
} from '../server/connectors/e9LoaderContract';

function makeTempDb(): { dbPath: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-e9-r7-'));
  return {
    dbPath: path.join(dir, 'haflow.sqlite'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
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

interface LoaderHarnessOptions {
  requestId?: string;
  workflowId?: string;
  formId?: string;
  nodeId?: string;
  userId?: string;
  readonly?: boolean;
  initialWfFields?: Record<string, string | null | undefined>;
  detailRows?: Record<string, string[]>;
  hiddenFields?: Set<string>;
  errorFields?: Set<string>;
  initialWfComment?: string;
  initialDomComment?: string;
  wfWriteBehavior?: 'ok' | 'reject_false' | 'reject_obj' | 'throw' | 'partial_3' | 'empty_readback' | 'async_delay' | 'missing_api' | 'missing_getter' | 'crlf_echo';
  asyncDelayMs?: number;
}

function createLoaderHarness(opts: LoaderHarnessOptions = {}) {
  const wfFields = new Map<string, string | null | undefined>(Object.entries(opts.initialWfFields || {}));
  const detailRows = new Map<string, string[]>(Object.entries(opts.detailRows || {}));
  const hiddenFields = opts.hiddenFields || new Set<string>();
  const errorFields = opts.errorFields || new Set<string>();
  const remarkFieldId = 'remark';
  let wfCommentModel = opts.initialWfComment ?? '';
  let writeCallCount = 0;
  let lastWrittenValue: string | null = null;
  let domInputWriteCount = 0;

  const domTextarea = {
    tagName: 'TEXTAREA',
    id: remarkFieldId,
    name: remarkFieldId,
    value: opts.initialDomComment ?? '',
    readOnly: false,
    disabled: false,
    dispatchEvent() {
      domInputWriteCount += 1;
      return true;
    },
  };

  Object.defineProperty(domTextarea, 'value', {
    get() {
      return this._val;
    },
    set(v: string) {
      this._val = v;
      domInputWriteCount += 1;
    },
    enumerable: true,
    configurable: true,
  });
  (domTextarea as Record<string, unknown>)._val = opts.initialDomComment ?? '';
  domInputWriteCount = 0; // reset after init

  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const elementsById = new Map<string, unknown>([[remarkFieldId, domTextarea]]);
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
    getElementById(id: string) {
      return elementsById.get(id) || null;
    },
    querySelector() {
      return domTextarea;
    },
  };

  const baseInfo = {
    requestid: opts.requestId ?? '90301',
    workflowid: opts.workflowId ?? '301',
    formid: opts.formId ?? '-101',
    nodeid: opts.nodeId ?? 'node_finance',
    isbill: '1',
    currentuserid: opts.userId ?? 'e9_u_1',
    readonly: Boolean(opts.readonly),
  };

  const wfForm: Record<string, unknown> = {
    getBaseInfo: () => ({ ...baseInfo }),
    getFieldCurViewAttr: (fid: string) => (hiddenFields.has(fid) ? '4' : '1'),
    getSelectShowName: () => '',
    getBrowserShowName: () => '',
    getDetailAllRowIndexStr: (mark: string) => (detailRows.get(mark) || []).join(','),
    getFieldValue: (fid: string) => {
      if (errorFields.has(fid)) throw new Error('FIELD_READ_ERR');
      if (fid === remarkFieldId) {
        if (opts.wfWriteBehavior === 'missing_getter') return undefined;
        return wfCommentModel;
      }
      if (!wfFields.has(fid)) return undefined;
      return wfFields.get(fid);
    },
    changeFieldValue: (fid: string, payload: { value?: string }) => {
      writeCallCount += 1;
      const val = String(payload?.value ?? '');
      lastWrittenValue = val;
      if (fid !== remarkFieldId) return true;
      const mode = opts.wfWriteBehavior || 'ok';
      if (mode === 'reject_false') return false;
      if (mode === 'reject_obj') return { ok: false };
      if (mode === 'throw') throw new Error('WFFORM_DENIED');
      if (mode === 'partial_3') {
        wfCommentModel = val.slice(0, 3);
        return true;
      }
      if (mode === 'empty_readback') {
        wfCommentModel = '';
        return true;
      }
      if (mode === 'crlf_echo') {
        wfCommentModel = val.replace(/\n/g, '\r\n');
        return true;
      }
      if (mode === 'async_delay') {
        setTimeout(() => {
          wfCommentModel = val;
        }, opts.asyncDelayMs ?? 120);
        return true;
      }
      wfCommentModel = val;
      return true;
    },
  };

  if (opts.wfWriteBehavior === 'missing_api') {
    delete wfForm.changeFieldValue;
  }
  if (opts.wfWriteBehavior === 'missing_getter') {
    delete wfForm.getFieldValue;
  }

  const win: Record<string, unknown> = {
    location: {
      origin: 'https://oa.example.com',
      href: 'https://oa.example.com/spa/workflow/static4form/index.html?requestid=' + baseInfo.requestid,
      search: '?requestid=' + baseInfo.requestid,
      hash: '',
    },
    innerWidth: 1440,
    WfForm: wfForm,
    addEventListener(name: string, fn: (ev: unknown) => void) {
      const list = listeners.get(name) || [];
      list.push(fn);
      listeners.set(name, list);
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
  };

  const sandbox = {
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
  };

  const script = generateThinE9LoaderScript({
    haflowBaseUrl: 'https://haflow.example.com',
    trustedOrigins: ['https://haflow.example.com', 'https://oa.example.com'],
  });
  vm.runInNewContext(script, sandbox, { filename: 'e9-ecode-snippet.js' });

  const emitFromIframe = (data: Record<string, unknown>) => {
    const fns = listeners.get('message') || [];
    for (const fn of fns) {
      fn({ origin: 'https://haflow.example.com', source: iframeEl!.contentWindow, data });
    }
  };
  const getPosted = () => iframeEl!.contentWindow.__posted;
  const getLastPosted = (type: string) => {
    const list = getPosted().filter((p) => p.msg.type === type);
    return list.length > 0 ? list[list.length - 1].msg : null;
  };
  const waitForPosted = async (type: string, minCount = 1, timeoutMs = 2000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const list = getPosted().filter((p) => p.msg.type === type);
      if (list.length >= minCount) return list[list.length - 1].msg;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for ${type} (count >= ${minCount})`);
  };

  return {
    script,
    baseInfo,
    wfFields,
    detailRows,
    hiddenFields,
    errorFields,
    domTextarea,
    emitFromIframe,
    getPosted,
    getLastPosted,
    waitForPosted,
    getWfComment: () => wfCommentModel,
    setWfComment: (v: string) => { wfCommentModel = v; },
    getDomComment: () => String((domTextarea as Record<string, unknown>)._val ?? ''),
    getWriteCallCount: () => writeCallCount,
    getDomInputWriteCount: () => domInputWriteCount,
    getLastWrittenValue: () => lastWrittenValue,
  };
}

async function setupLiveE9Server(options?: {
  attachmentState?: {
    fileId: string;
    fileName: string;
    content: string;
    httpStatus?: number;
    timedOut?: boolean;
    contentVersion?: string;
    removed?: boolean;
  };
  attachmentFieldLabel?: string;
  hiddenAttachment?: {
    fileId: string;
    fileName: string;
    fieldName: string;
  };
}) {
  const { dbPath, cleanup } = makeTempDb();
  const prevPwd = process.env.DEMO_USER_PASSWORD;
  const prevKey = process.env.WEAVER_OA_APP_KEY;
  process.env.DEMO_USER_PASSWORD = 'Round7-Test-Password-2026!';

  const counters = {
    getWorkflowCalls: 0,
    probeCalls: [] as string[][],
    downloadCalls: [] as string[],
  };
  const liveDoc = {
    requestId: '90301',
    workflowId: '301',
    formId: '-101',
    currentNodeId: 'node_finance',
    status: '待办',
    amount: '100',
    title: '日常办公用品零星申领单 #90301',
  };
  const attState = options?.attachmentState ?? {
    fileId: '561',
    fileName: 'invoice_561.txt',
    content: '电子发票（增值税专用发票）\n发票号码：24312000000012345678\n开票日期：2026-12-01\n购买方名称：星海科技\n销售方名称：示例办公用品公司\n价税合计：100.00\n税额：11.50\n开票状态：正常',
    httpStatus: 200,
    timedOut: false,
    contentVersion: 'etag-v1',
    removed: false,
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

  // Login admin
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: 'shen.mz@xinghai.cn', password: process.env.DEMO_USER_PASSWORD }),
  });
  const loginBody = (await loginRes.json()) as { token: string; user: { id: string; name: string } };
  const token = loginBody.token;
  const authHeaders = { 'content-type': 'application/json', Authorization: `Bearer ${token}` };

  // Bind admin to unique active E9 user mapping
  instance.db.upsertWeaverUserMapping(
    {
      haflowUserId: loginBody.user.id,
      e9UserId: 'e9_u_1',
      e9Workcode: 'W_E9_U_1',
      e9LoginId: 'e9_u_1',
      e9UserName: loginBody.user.name,
      departmentName: '财务',
      active: true,
    },
    loginBody.user.id
  );

  // Stub WeaverOaService live REST methods against dynamic liveDoc/attState
  const svc = instance.weaverOaService;
  assert.ok(svc, 'weaverOaService must be initialized');
  (svc as unknown as Record<string, unknown>).getPublicConfigResponse = () => ({
    envStatus: { restApiReady: true },
  });
  (svc as unknown as Record<string, unknown>).getWorkflowRequest = async () => {
    counters.getWorkflowCalls += 1;
    const attachments: Array<{ fileId: string; fileName: string; fieldName: string; fieldLabel: string }> = [];
    if (!attState.removed) {
      attachments.push({
        fileId: attState.fileId,
        fileName: attState.fileName,
        fieldName: 'field9105',
        fieldLabel: options?.attachmentFieldLabel || '发票附件',
      });
    }
    if (options?.hiddenAttachment) {
      attachments.push({
        fileId: options.hiddenAttachment.fileId,
        fileName: options.hiddenAttachment.fileName,
        fieldName: options.hiddenAttachment.fieldName,
        fieldLabel: '隐藏保密合同',
      });
    }
    return {
      ok: true,
      workflow: {
        requestId: liveDoc.requestId,
        workflowId: liveDoc.workflowId,
        formId: liveDoc.formId,
        isBill: '1',
        workflowName: '费用支付审批流',
        currentNodeId: liveDoc.currentNodeId,
        status: liveDoc.status,
        requestName: liveDoc.title,
        mainTableFields: [
          { fieldName: 'field9101', fieldLabel: '本次付款金额', fieldValue: liveDoc.amount },
          { fieldName: 'field9102', fieldLabel: '标题', fieldValue: liveDoc.title },
        ],
        attachments,
      },
    };
  };
  (svc as unknown as Record<string, unknown>).probeAttachments = async (args: { fileIds: string[] }) => {
    counters.probeCalls.push([...args.fileIds]);
    if (attState.timedOut) {
      return {
        ok: true,
        items: args.fileIds.map((fileId) => ({ fileId, status: 'unverified', reason: 'timeout' })),
      };
    }
    return {
      ok: true,
      items: args.fileIds.map((fileId) => {
        if (fileId === attState.fileId) {
          const st = attState.httpStatus ?? 200;
          if (st === 403) return { fileId, status: 'forbidden', httpStatus: 403 };
          if (st === 404) return { fileId, status: 'unverified', httpStatus: 404 };
          return { fileId, status: 'accessible', httpStatus: 200 };
        }
        return { fileId, status: 'forbidden', httpStatus: 403 };
      }),
    };
  };
  (svc as unknown as Record<string, unknown>).downloadAttachment = async (args: { fileId: string }) => {
    counters.downloadCalls.push(args.fileId);
    if (attState.timedOut) {
      return { ok: false, status: 504, error: 'ETIMEDOUT' };
    }
    if (args.fileId === attState.fileId) {
      const st = attState.httpStatus ?? 200;
      if (st === 403) return { ok: false, status: 403, error: 'Forbidden' };
      if (st === 404) return { ok: false, status: 404, error: 'Not Found' };
      return {
        ok: true,
        status: 200,
        contentType: 'text/plain; charset=utf-8',
        fileName: attState.fileName,
        body: Buffer.from(attState.content, 'utf8'),
        contentVersion: attState.contentVersion,
      };
    }
    return { ok: false, status: 403, error: 'Forbidden' };
  };

  // Ensure inventory + mapping + rules + publish locked binding
  const invRes = await fetch(`${baseUrl}/api/e9-workbench/inventory/import`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      sourceMode: 'manifest_import',
      items: [
        {
          workflowId: '301',
          workflowName: '费用支付审批流',
          categoryName: '财务',
          formId: '-101',
          isBill: '1',
          e9Status: 'active',
          fields: [
            { fieldId: 'field9101', fieldName: 'field9101', fieldLabel: '本次付款金额', fieldType: 'currency' },
            { fieldId: 'field9102', fieldName: 'field9102', fieldLabel: '标题', fieldType: 'text' },
            { fieldId: 'field9105', fieldName: 'field9105', fieldLabel: options?.attachmentFieldLabel || '发票附件', fieldType: 'attachment' },
            ...(options?.hiddenAttachment
              ? [{ fieldId: options.hiddenAttachment.fieldName, fieldName: options.hiddenAttachment.fieldName, fieldLabel: '隐藏保密合同', fieldType: 'attachment' }]
              : []),
          ],
          nodes: [
            {
              nodeId: 'node_finance',
              nodeName: '财务审批',
              nodeType: 'approve',
              canFillComment: true,
              hiddenFieldIds: options?.hiddenAttachment ? [options.hiddenAttachment.fieldName] : [],
            },
          ],
        },
      ],
    }),
  });
  const invText = await invRes.text();
  assert.equal(invRes.status, 200, `inventory import failed: ${invText}`);

  const mapRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/301/field-mapping`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      formKind: 'generic',
      remarkFieldId: 'remark',
      expectedRevision: await fetchExpectedRevision(baseUrl, '301', authHeaders, 'mapping'),
      entries: [
        { semanticKey: 'title', semanticLabel: '标题', physicalFieldId: 'field9102', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
        { semanticKey: 'amount', semanticLabel: '本次付款金额', physicalFieldId: 'field9101', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
      ],
    }),
  });
  const mapText = await mapRes.text();
  assert.equal(mapRes.status, 200, `field-mapping failed: ${mapText}`);

  const ruleRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/301/rules`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      formKind: 'generic',
      expectedRevision: await fetchExpectedRevision(baseUrl, '301', authHeaders, 'rules'),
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
  const ruleText = await ruleRes.text();
  assert.equal(ruleRes.status, 200, `rules save failed: ${ruleText}`);

  const genRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/301/acceptance-cases/generate`, {
    method: 'POST',
    headers: authHeaders,
  });
  assert.equal(genRes.status, 200, `acceptance-cases generate failed: ${await genRes.text()}`);
  const valRes = await fetch(`${baseUrl}/api/e9-workbench/workflows/301/validation/run`, {
    method: 'POST',
    headers: authHeaders,
  });
  assert.equal(valRes.status, 200, `validation/run failed: ${await valRes.text()}`);

  const freezeRes = await fetch(`${baseUrl}/api/e9-workbench/batches/freeze`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      batchName: 'R7 验收批次',
      workflowIds: ['301'],
      expectedConfigurations: await fetchExpectedConfigurations(baseUrl, ['301'], authHeaders),
      grayScope: { workflowIds: ['301'], userIds: [loginBody.user.id] },
      confirmationNotes: 'round7',
    }),
  });
  const freezeText = await freezeRes.text();
  if (freezeRes.status !== 200) {
    server.close();
    instance.db.close();
    cleanup();
    assert.equal(freezeRes.status, 200, `freeze failed: ${freezeText}`);
  }
  const freezeBody = JSON.parse(freezeText) as { batch: { id: string; concurrencyToken: string } };
  const pubRes = await fetch(`${baseUrl}/api/e9-workbench/batches/${freezeBody.batch.id}/publish`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ expectedConcurrencyToken: freezeBody.batch.concurrencyToken }),
  });
  const pubText = await pubRes.text();
  if (pubRes.status !== 200) {
    server.close();
    instance.db.close();
    cleanup();
    assert.equal(pubRes.status, 200, `publish failed: ${pubText}`);
  }

  // Ensure seeded admin has no keyword rule tripping '日常办公用品零星申领单'
  return {
    baseUrl,
    authHeaders,
    userId: loginBody.user.id,
    instance,
    liveDoc,
    attState,
    counters,
    async teardown() {
      await new Promise<void>((r) => server.close(() => r()));
      instance.db.close();
      cleanup();
      if (prevPwd === undefined) delete process.env.DEMO_USER_PASSWORD;
      else process.env.DEMO_USER_PASSWORD = prevPwd;
      if (prevKey === undefined) delete process.env.WEAVER_OA_APP_KEY;
      else process.env.WEAVER_OA_APP_KEY = prevKey;
    },
  };
}

test('Round 7 parity: generated loader v2.1.0 matches deploy/e9-lite/e9-ecode-snippet.js verbatim and SHA-256 matches Node crypto', () => {
  const expected = generateThinE9LoaderScript({
    haflowBaseUrl: 'https://haflow.example.com',
    trustedOrigins: ['https://haflow.example.com', 'https://oa.example.com'],
  });
  const staticSnippet = fs.readFileSync(path.resolve('deploy/e9-lite/e9-ecode-snippet.js'), 'utf8');
  assert.equal(staticSnippet, expected, 'static snippet must match generator verbatim');
  assert.equal(E9_LOADER_VERSION, '2.1.0');
  assert.equal(E9_PROTOCOL_VERSION, '2.0');
  assert.equal(E9_PROTOCOL_REVISION, '2026-12-e9-r7');
  assert.ok(!staticSnippet.includes('el.value = opinion'), 'loader must contain ZERO DOM textarea write fallback');
  assert.ok(staticSnippet.includes('PAGE_STATE_CHANGED'));
  assert.ok(staticSnippet.includes('OVERWRITE_BASELINE_CHANGED'));
  assert.ok(staticSnippet.includes('haflow:reread-page-request'));

  const text = '同意继续流转\n第二行测试 🚀 123';
  assert.equal(computeSha256Hex(text), crypto.createHash('sha256').update(text).digest('hex'));
  assert.equal(normalizePageValueForBaseline('80,000.01', 'yuan'), 'fen:8000001');
  assert.equal(normalizePageValueForBaseline('6', 'wan'), 'fen:6000000');
});

test('Round 7 [01-05] P0-1: unsaved page value binding, explicit missing/empty/error/0 states, detail row change, and sync pre-write reread', async () => {
  const env = await setupLiveE9Server({
    attachmentFieldLabel: '补充说明附件',
    attachmentState: {
      fileId: '561',
      fileName: 'note.txt',
      content: '日常办公用品零星申领补充说明文档',
      httpStatus: 200,
      contentVersion: 'etag-1',
    },
  });
  try {
    const manifestRes = await fetch(`${env.baseUrl}/api/e9-workbench/runtime/resolve-manifest`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({ workflowId: '301', nodeId: 'node_finance', formId: '-101' }),
    });
    const manifest = await manifestRes.json() as {
      allowed: boolean;
      configVersion: string;
      protocolRevision: string;
      loaderVersion: string;
      requiredBackfillCapabilities: string[];
      allowedFieldReadPlan: Array<{ semanticKey: string; physicalFieldId: string; source: string; unit?: 'yuan' | 'wan' | 'unknown' }>;
    };
    assert.equal(manifest.protocolRevision, E9_PROTOCOL_REVISION);
    assert.equal(manifest.loaderVersion, E9_LOADER_VERSION);
    assert.deepEqual(manifest.requiredBackfillCapabilities, Array.from(E9_REQUIRED_BACKFILL_CAPABILITIES));

    const harness = createLoaderHarness({
      initialWfFields: { field9101: '100', field9102: '日常办公用品零星申领单 #90301', field9105: '561' },
      detailRows: { detail_1: ['0'] },
    });
    harness.emitFromIframe({ type: 'haflow:embed-ready' });
    const locateMsg = await harness.waitForPosted('haflow:locate-request');
    const corrId = String(locateMsg.correlationId);
    const locatePayload = locateMsg.payload as Record<string, unknown>;
    assert.deepEqual(Array.from(locatePayload.capabilities as string[]), Array.from(E9_REQUIRED_BACKFILL_CAPABILITIES));

    // Include a detail field in read plan to verify detail row mutation invalidates baseline
    const planWithDetail = [
      ...manifest.allowedFieldReadPlan,
      { semanticKey: 'detailAmt', physicalFieldId: 'field9201', source: 'wfform_detail', tableMark: 'detail_1', unit: 'yuan' as const },
    ];
    harness.wfFields.set('field9201_0', '100');

    harness.emitFromIframe({
      type: 'haflow:field-read-plan',
      protocolVersion: '2.0',
      correlationId: corrId,
      payload: { ...manifest, allowedFieldReadPlan: planWithDetail },
    });
    const fvMsg = await harness.waitForPosted('haflow:field-values');
    const fvPayload = fvMsg.payload as {
      formFields: Record<string, unknown>;
      pageBaseline: { main: Array<{ semanticKey: string; status: string; value: string }>; details: unknown[] };
      pageBaselineHash: string;
    };
    assert.ok(fvPayload.pageBaselineHash.length === 32, 'loader must emit pageBaselineHash');

    // [01] Pre-review captures snapshot v2 with pageBaselineHash
    const preRes = await fetch(`${env.baseUrl}/api/approval-agent/embed-pre-review`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({
        externalId: '90301',
        title: '日常办公用品零星申领单 #90301',
        sourceSystem: 'weaver_oa_e9',
        processId: '301',
        formId: '-101',
        nodeId: 'node_finance',
        formFields: fvPayload.formFields,
        pageBaseline: fvPayload.pageBaseline,
        pageBaselineHash: fvPayload.pageBaselineHash,
      }),
    });
    const pre = (await preRes.json()) as {
      ledgerId: string;
      snapshotHash: string;
      snapshotVersion: string;
      pageBaselineHash: string;
      item: { decision: string; suggestedNote: string };
    };
    assert.equal(pre.snapshotVersion, 'v2');
    assert.equal(pre.pageBaselineHash, fvPayload.pageBaselineHash);
    assert.equal(pre.item.decision, 'suggest_approve', `unexpected decision: ${JSON.stringify(pre)}`);

    // [01] Normal unchanged check-backfill succeeds
    const okCheck = (await (
      await fetch(`${env.baseUrl}/api/e9-workbench/runtime/check-backfill`, {
        method: 'POST',
        headers: env.authHeaders,
        body: JSON.stringify({
          requestId: '90301',
          workflowId: '301',
          formId: '-101',
          nodeId: 'node_finance',
          configVersion: manifest.configVersion,
          ledgerId: pre.ledgerId,
          snapshotHash: pre.snapshotHash,
          pageBaselineHash: fvPayload.pageBaselineHash,
          pageBaseline: fvPayload.pageBaseline,
        }),
      })
    ).json()) as { allowed: boolean; attachmentCheck?: { phase: string; readableCount: number } };
    assert.equal(okCheck.allowed, true);
    assert.equal(okCheck.attachmentCheck?.phase, 'confirm_recheck');
    assert.equal(okCheck.attachmentCheck?.readableCount, 1);

    // [02] Unsaved page-only amount changed 100 -> 90000 while REST stays 100
    harness.wfFields.set('field9101', '90000');
    harness.emitFromIframe({
      type: 'haflow:reread-page-request',
      protocolVersion: '2.0',
      correlationId: corrId,
      payload: { rereadId: 'rr-1' },
    });
    const rr1 = (await harness.waitForPosted('haflow:reread-page-result', 1)).payload as {
      formFields: Record<string, unknown>;
      pageBaseline: Record<string, unknown>;
      pageBaselineHash: string;
    };
    assert.notEqual(rr1.pageBaselineHash, fvPayload.pageBaselineHash, 'page 100->90000 must change hash');

    const staleCheck = (await (
      await fetch(`${env.baseUrl}/api/e9-workbench/runtime/check-backfill`, {
        method: 'POST',
        headers: env.authHeaders,
        body: JSON.stringify({
          requestId: '90301',
          workflowId: '301',
          formId: '-101',
          nodeId: 'node_finance',
          configVersion: manifest.configVersion,
          ledgerId: pre.ledgerId,
          snapshotHash: pre.snapshotHash,
          pageBaselineHash: rr1.pageBaselineHash,
          pageBaseline: rr1.pageBaseline,
        }),
      })
    ).json()) as { allowed: boolean; code: string; shouldReReview: boolean };
    assert.equal(staleCheck.allowed, false);
    assert.equal(staleCheck.code, 'PAGE_STATE_CHANGED');
    assert.equal(staleCheck.shouldReReview, true);

    // Re-review with fresh page value (90000) vs REST (100) surfaces DATA_SOURCE_CONFLICT -> must_review!
    const rePre = (await (
      await fetch(`${env.baseUrl}/api/approval-agent/embed-pre-review`, {
        method: 'POST',
        headers: env.authHeaders,
        body: JSON.stringify({
          externalId: '90301',
          title: '日常办公用品零星申领单 #90301',
          sourceSystem: 'weaver_oa_e9',
          processId: '301',
          formId: '-101',
          nodeId: 'node_finance',
          formFields: rr1.formFields,
          pageBaseline: rr1.pageBaseline,
          pageBaselineHash: rr1.pageBaselineHash,
        }),
      })
    ).json()) as { item: { decision: string }; dataConflicts?: Array<{ field: string; pageValue: number; serverValue: number }> };
    assert.equal(rePre.item.decision, 'must_review');
    assert.ok(rePre.dataConflicts?.some((c) => c.pageValue === 90000 && c.serverValue === 100));

    // [03] Explicit distinction: missing vs empty vs read_error vs '0'
    const hZero = computeE9PageBaselineHash({ main: [{ semanticKey: 'amount', physicalFieldId: 'field9101', unit: 'yuan', status: 'value', value: '0' }], details: [], attachments: [] });
    const hEmpty = computeE9PageBaselineHash({ main: [{ semanticKey: 'amount', physicalFieldId: 'field9101', unit: 'yuan', status: 'empty', value: '' }], details: [], attachments: [] });
    const hMissing = computeE9PageBaselineHash({ main: [{ semanticKey: 'amount', physicalFieldId: 'field9101', unit: 'yuan', status: 'missing', value: '' }], details: [], attachments: [] });
    const hErr = computeE9PageBaselineHash({ main: [{ semanticKey: 'amount', physicalFieldId: 'field9101', unit: 'yuan', status: 'read_error', value: '' }], details: [], attachments: [] });
    assert.equal(new Set([hZero, hEmpty, hMissing, hErr]).size, 4, '0/empty/missing/read_error must never collide');

    // [04] Detail row change caught by pageBaselineHash
    harness.wfFields.set('field9101', '100');
    harness.wfFields.set('field9201_0', '50000.01');
    harness.emitFromIframe({
      type: 'haflow:reread-page-request',
      protocolVersion: '2.0',
      correlationId: corrId,
      payload: { rereadId: 'rr-detail' },
    });
    const rrDetail = (await harness.waitForPosted('haflow:reread-page-result', 2)).payload as { pageBaselineHash: string };
    assert.notEqual(rrDetail.pageBaselineHash, fvPayload.pageBaselineHash, 'detail row edit must change pageBaselineHash');

    // [05] Mutation during async check-backfill HTTP round-trip caught synchronously right BEFORE WfForm write!
    harness.wfFields.set('field9201_0', '100');
    harness.wfFields.set('field9101', '90000'); // changed right after HTTP approved 100!
    const opinion = normalizeOpinionText(pre.item.suggestedNote);
    harness.emitFromIframe({
      type: 'haflow:fill-opinion-request',
      protocolVersion: '2.0',
      correlationId: corrId,
      payload: {
        attemptId: 'att-sync-catch-1',
        ledgerId: pre.ledgerId,
        requestId: '90301',
        workflowId: '301',
        formId: '-101',
        nodeId: 'node_finance',
        userId: 'e9_u_1',
        configVersion: manifest.configVersion,
        remarkFieldId: 'remark',
        opinion,
        opinionHash: computeSha256Hex(opinion),
        expectedPageBaselineHash: fvPayload.pageBaselineHash,
        overwriteConfirmed: false,
      },
    });
    const syncRes = (await harness.waitForPosted('haflow:fill-opinion-result')).payload as {
      ok: boolean;
      code: string;
      shouldReReview: boolean;
      verifiedReadBack: boolean;
    };
    assert.equal(syncRes.ok, false);
    assert.equal(syncRes.code, 'PAGE_STATE_CHANGED');
    assert.equal(syncRes.shouldReReview, true);
    assert.equal(syncRes.verifiedReadBack, false);
    assert.equal(harness.getWriteCallCount(), 0, 'must NOT call WfForm.changeFieldValue when sync reread detects change');
  } finally {
    await env.teardown();
  }
});

test('Round 7 [06-12] P0-2: attachment content swap, 403 loss, removal, timeout, hidden 0-probe/0-download, and honest dry-run 403 summary', async () => {
  const validInvoice = '电子发票（增值税专用发票）\n发票号码：24312000000012345678\n开票日期：2026-12-01\n购买方名称：星海科技\n销售方名称：示例办公用品公司\n价税合计：100.00\n税额：11.50\n开票状态：正常';
  const voidInvoiceSameSize = '电子发票（增值税专用发票）\n发票号码：24312000000012345678\n开票日期：2026-12-01\n购买方名称：星海科技\n销售方名称：示例办公用品公司\n价税合计：100.00\n税额：11.50\n开票状态：作废';
  assert.equal(Buffer.byteLength(validInvoice), Buffer.byteLength(voidInvoiceSameSize), 'test swap uses identical byte length');

  const env = await setupLiveE9Server({
    attachmentState: {
      fileId: '561',
      fileName: 'invoice_561.txt',
      content: validInvoice,
      httpStatus: 200,
      contentVersion: 'v1',
    },
    hiddenAttachment: {
      fileId: '999',
      fileName: 'secret_contract.txt',
      fieldName: 'field9199',
    },
  });
  try {
    const manifest = (await (
      await fetch(`${env.baseUrl}/api/e9-workbench/runtime/resolve-manifest`, {
        method: 'POST',
        headers: env.authHeaders,
        body: JSON.stringify({ workflowId: '301', nodeId: 'node_finance', formId: '-101' }),
      })
    ).json()) as { configVersion: string };

    const pre = (await (
      await fetch(`${env.baseUrl}/api/approval-agent/embed-pre-review`, {
        method: 'POST',
        headers: env.authHeaders,
        body: JSON.stringify({
          externalId: '90301',
          title: '日常办公用品零星申领单 #90301',
          sourceSystem: 'weaver_oa_e9',
          processId: '301',
          formId: '-101',
          nodeId: 'node_finance',
        }),
      })
    ).json()) as { ledgerId: string; snapshotHash: string; attachmentCheck: { readableCount: number; hiddenBlockedCount: number } };
    assert.equal(pre.attachmentCheck.readableCount, 1);
    assert.equal(pre.attachmentCheck.hiddenBlockedCount, 1);
    assert.equal(env.counters.downloadCalls.filter((f) => f === '999').length, 0, '[11] hidden attachment 0 download at pre-review');
    assert.equal(env.counters.probeCalls.flat().filter((f) => f === '999').length, 0, '[11] hidden attachment 0 probe at pre-review');
    const dlAfterPre = env.counters.downloadCalls.filter((f) => f === '561').length;
    assert.equal(dlAfterPre, 1);

    // [06] Unchanged attachment re-verifies cleanly with live re-download
    const checkOk = (await (
      await fetch(`${env.baseUrl}/api/e9-workbench/runtime/check-backfill`, {
        method: 'POST',
        headers: env.authHeaders,
        body: JSON.stringify({
          requestId: '90301',
          workflowId: '301',
          formId: '-101',
          nodeId: 'node_finance',
          configVersion: manifest.configVersion,
          ledgerId: pre.ledgerId,
          snapshotHash: pre.snapshotHash,
        }),
      })
    ).json()) as { allowed: boolean; attachmentCheck: { phase: string; readableCount: number } };
    assert.equal(checkOk.allowed, true, `checkOk denied: ${JSON.stringify(checkOk)}`);
    assert.equal(checkOk.attachmentCheck.phase, 'confirm_recheck');
    assert.ok(env.counters.downloadCalls.filter((f) => f === '561').length > dlAfterPre, 'confirm MUST re-read attachment content');

    // [07] Same fileId/fileName/size swapped to void invoice -> blocked by SHA-256!
    env.attState.content = voidInvoiceSameSize;
    const checkSwap = (await (
      await fetch(`${env.baseUrl}/api/e9-workbench/runtime/check-backfill`, {
        method: 'POST',
        headers: env.authHeaders,
        body: JSON.stringify({
          requestId: '90301',
          workflowId: '301',
          formId: '-101',
          nodeId: 'node_finance',
          configVersion: manifest.configVersion,
          ledgerId: pre.ledgerId,
          snapshotHash: pre.snapshotHash,
        }),
      })
    ).json()) as { allowed: boolean; code: string; shouldReReview: boolean };
    assert.equal(checkSwap.allowed, false);
    assert.equal(checkSwap.code, 'ATTACHMENT_EVIDENCE_CHANGED');
    assert.equal(checkSwap.shouldReReview, true);

    // [08] Same fileId changed to HTTP 403 -> ATTACHMENT_ACCESS_LOST
    env.attState.content = validInvoice;
    env.attState.httpStatus = 403;
    const check403 = (await (
      await fetch(`${env.baseUrl}/api/e9-workbench/runtime/check-backfill`, {
        method: 'POST',
        headers: env.authHeaders,
        body: JSON.stringify({
          requestId: '90301',
          workflowId: '301',
          formId: '-101',
          nodeId: 'node_finance',
          configVersion: manifest.configVersion,
          ledgerId: pre.ledgerId,
          snapshotHash: pre.snapshotHash,
        }),
      })
    ).json()) as { allowed: boolean; code: string; attachmentCheck: { unauthorizedCount: number; readableCount: number } };
    assert.equal(check403.allowed, false);
    assert.equal(check403.code, 'ATTACHMENT_ACCESS_LOST');
    assert.equal(check403.attachmentCheck.unauthorizedCount, 1);
    assert.equal(check403.attachmentCheck.readableCount, 0);

    // [12] Dry-run summary on 403 attachment must report honest unauthorized count (never "成功核验 1 份")
    const dryRes = (await (
      await fetch(`${env.baseUrl}/api/e9-workbench/dry-run`, {
        method: 'POST',
        headers: env.authHeaders,
        body: JSON.stringify({
          workflowId: '301',
          mode: 'live_e9_readonly',
          requestId: '90301',
          nodeId: 'node_finance',
        }),
      })
    ).json()) as { result: { diff: { evidenceSummary: string }; overallStatus: string } };
    assert.match(dryRes.result.diff.evidenceSummary, /尝试 1 份，成功读取 0 份，无权 1 份/);
    assert.match(dryRes.result.diff.evidenceSummary, /已识别发票结构：否/);
    assert.notEqual(dryRes.result.overallStatus, 'pass');

    // [09] Attachment removed -> blocked
    env.attState.httpStatus = 200;
    env.attState.removed = true;
    const checkRemoved = (await (
      await fetch(`${env.baseUrl}/api/e9-workbench/runtime/check-backfill`, {
        method: 'POST',
        headers: env.authHeaders,
        body: JSON.stringify({
          requestId: '90301',
          workflowId: '301',
          formId: '-101',
          nodeId: 'node_finance',
          configVersion: manifest.configVersion,
          ledgerId: pre.ledgerId,
          snapshotHash: pre.snapshotHash,
        }),
      })
    ).json()) as { allowed: boolean; code: string };
    assert.equal(checkRemoved.allowed, false);
    assert.equal(checkRemoved.code, 'ATTACHMENT_EVIDENCE_CHANGED');

    // [10] Attachment timeout -> blocked
    env.attState.removed = false;
    env.attState.timedOut = true;
    const checkTimeout = (await (
      await fetch(`${env.baseUrl}/api/e9-workbench/runtime/check-backfill`, {
        method: 'POST',
        headers: env.authHeaders,
        body: JSON.stringify({
          requestId: '90301',
          workflowId: '301',
          formId: '-101',
          nodeId: 'node_finance',
          configVersion: manifest.configVersion,
          ledgerId: pre.ledgerId,
          snapshotHash: pre.snapshotHash,
        }),
      })
    ).json()) as { allowed: boolean; code: string };
    assert.equal(checkTimeout.allowed, false);
    assert.equal(checkTimeout.code, 'ATTACHMENT_EVIDENCE_CHANGED');

    // Confirm hidden attachment STILL had 0 probe and 0 download across ALL checks!
    assert.equal(env.counters.downloadCalls.filter((f) => f === '999').length, 0, '[11] hidden 0 download across confirm checks');
    assert.equal(env.counters.probeCalls.flat().filter((f) => f === '999').length, 0, '[11] hidden 0 probe across confirm checks');
  } finally {
    await env.teardown();
  }
});

test('Round 7 [13-20] P0-3: authoritative WfForm read-back only, ZERO DOM fallback, async retry with single write, CRLF normalization', async () => {
  const opinion = '同意继续流转\n第二行复核完成';
  const sendFill = async (h: ReturnType<typeof createLoaderHarness>, attemptId = 'att-wfform-1') => {
    h.emitFromIframe({ type: 'haflow:embed-ready' });
    const loc = await h.waitForPosted('haflow:locate-request');
    const corrId = String(loc.correlationId);
    h.emitFromIframe({
      type: 'haflow:field-read-plan',
      protocolVersion: '2.0',
      correlationId: corrId,
      payload: {
        allowed: true,
        configVersion: 'v1@s1',
        remarkFieldId: 'remark',
        commentWritable: true,
        allowedFieldReadPlan: [{ semanticKey: 'amount', physicalFieldId: 'field9101', source: 'wfform_main', unit: 'yuan' }],
      },
    });
    const fv = (await h.waitForPosted('haflow:field-values')).payload as { pageBaselineHash: string };
    h.emitFromIframe({
      type: 'haflow:fill-opinion-request',
      protocolVersion: '2.0',
      correlationId: corrId,
      payload: {
        attemptId,
        ledgerId: 'epl-1',
        requestId: '90301',
        workflowId: '301',
        formId: '-101',
        nodeId: 'node_finance',
        userId: 'e9_u_1',
        configVersion: 'v1@s1',
        remarkFieldId: 'remark',
        opinion,
        opinionHash: computeSha256Hex(normalizeOpinionText(opinion)),
        expectedPageBaselineHash: fv.pageBaselineHash,
        overwriteConfirmed: false,
      },
    });
    return (await h.waitForPosted('haflow:fill-opinion-result', 1, 2500)).payload as Record<string, unknown>;
  };

  // [13] Authoritative ok
  const hOk = createLoaderHarness({ initialWfFields: { field9101: '100' }, wfWriteBehavior: 'ok' });
  const rOk = await sendFill(hOk, 'att-13');
  assert.equal(rOk.ok, true);
  assert.equal(rOk.verifiedReadBack, true);
  assert.equal(rOk.attemptId, 'att-13');
  assert.equal(rOk.opinionHash, computeSha256Hex(normalizeOpinionText(opinion)));
  assert.equal(hOk.getWfComment(), opinion);

  // [14] WfForm returns false + editable DOM textarea -> ZERO DOM write, NOT verified
  const hFalse = createLoaderHarness({ initialWfFields: { field9101: '100' }, wfWriteBehavior: 'reject_false' });
  const rFalse = await sendFill(hFalse, 'att-14');
  assert.equal(rFalse.ok, false);
  assert.equal(rFalse.verifiedReadBack, false);
  assert.equal(rFalse.code, 'WFFORM_WRITE_REJECTED');
  assert.equal(hFalse.getDomInputWriteCount(), 0, 'ZERO DOM write fallback');
  assert.equal(hFalse.getDomComment(), '');

  // [15] WfForm writes partial 3 chars + editable DOM textarea -> ZERO DOM write, NO rollback, NOT verified
  const hPart = createLoaderHarness({ initialWfFields: { field9101: '100' }, wfWriteBehavior: 'partial_3' });
  const rPart = await sendFill(hPart, 'att-15');
  assert.equal(rPart.ok, false);
  assert.equal(rPart.verifiedReadBack, false);
  assert.equal(rPart.code, 'WRITE_NOT_VERIFIED');
  assert.equal(hPart.getWfComment(), opinion.slice(0, 3), 'must not auto-clear/rollback partial text');
  assert.equal(hPart.getDomInputWriteCount(), 0);

  // [16] WfForm throws -> rejected, ZERO DOM write
  const hThrow = createLoaderHarness({ initialWfFields: { field9101: '100' }, wfWriteBehavior: 'throw' });
  const rThrow = await sendFill(hThrow, 'att-16');
  assert.equal(rThrow.ok, false);
  assert.equal(rThrow.code, 'WFFORM_WRITE_REJECTED');
  assert.equal(hThrow.getDomInputWriteCount(), 0);

  // [17] WfForm read-back remains empty -> rejected, ZERO DOM write
  const hEmpty = createLoaderHarness({ initialWfFields: { field9101: '100' }, wfWriteBehavior: 'empty_readback' });
  const rEmpty = await sendFill(hEmpty, 'att-17');
  assert.equal(rEmpty.ok, false);
  assert.equal(rEmpty.code, 'WRITE_NOT_VERIFIED');
  assert.equal(hEmpty.getDomInputWriteCount(), 0);

  // [18] WfForm missing changeFieldValue / getFieldValue -> WFFORM_UNAVAILABLE
  const hNoApi = createLoaderHarness({ initialWfFields: { field9101: '100' }, wfWriteBehavior: 'missing_api' });
  const rNoApi = await sendFill(hNoApi, 'att-18');
  assert.equal(rNoApi.ok, false);
  assert.equal(rNoApi.code, 'WFFORM_UNAVAILABLE');
  assert.equal(hNoApi.getDomInputWriteCount(), 0);

  const hNoGet = createLoaderHarness({ initialWfFields: { field9101: '100' }, wfWriteBehavior: 'missing_getter' });
  const rNoGet = await sendFill(hNoGet, 'att-18b');
  assert.equal(rNoGet.ok, false);
  assert.equal(rNoGet.code, 'WFFORM_UNAVAILABLE');

  // [19] CRLF vs LF normalized exact match succeeds
  const hCrlf = createLoaderHarness({ initialWfFields: { field9101: '100' }, wfWriteBehavior: 'crlf_echo' });
  const rCrlf = await sendFill(hCrlf, 'att-19');
  assert.equal(rCrlf.ok, true);
  assert.equal(rCrlf.verifiedReadBack, true);

  // [20] Async delayed WfForm model sync succeeds on bounded read-only retry with EXACTLY 1 write!
  const hAsync = createLoaderHarness({ initialWfFields: { field9101: '100' }, wfWriteBehavior: 'async_delay', asyncDelayMs: 140 });
  const rAsync = await sendFill(hAsync, 'att-20');
  assert.equal(rAsync.ok, true);
  assert.equal(rAsync.verifiedReadBack, true);
  assert.equal(hAsync.getWriteCallCount(), 1, 'must NEVER double-write on delayed async sync');
});

test('Round 7 [21-24] P0-4 & receipt/feedback hardening: capability negotiation downgrade, legacy ledger rejection, idempotency & duplicate guard', async () => {
  const cardSrc = fs.readFileSync(path.resolve('src/components/embed/EmbedApprovalCardView.tsx'), 'utf8');
  // [21] Card enforces capability negotiation BEFORE sending any write message
  assert.ok(cardSrc.includes('hasRequiredE9BackfillCapabilities'), 'card must verify all 4 required caps');
  assert.ok(cardSrc.includes('!v2CapabilitiesRef.current.hasFullBackfillCaps'), 'card must block incapable loaders before write');
  assert.ok(!cardSrc.includes("type: 'haflow:fill-opinion'"), 'v1 fill-opinion bypass must be completely removed');
  assert.ok(cardSrc.includes('草稿已写入并经 WfForm 回读确认，但采纳记录保存失败'), 'feedback failure must be clearly distinguished from E9 write');
  assert.ok(cardSrc.includes('人工复制不计为自动回填采纳'), 'manual copy must never count as adoption');
  assert.ok(cardSrc.includes('res.ok === true && res.verifiedReadBack === true'), 'card must require strict boolean true verifiedReadBack');
  assert.ok(
    cardSrc.includes("String(res.attemptId || '') !== attempt.attemptId") ||
      (cardSrc.includes('dispatchedAttemptsRef.current.get(incomingAttemptId)') &&
        cardSrc.includes('incomingAttemptId !== attempt.attemptId')),
    'card must bind receipt to attemptId'
  );
  assert.ok(cardSrc.includes('String(res.opinionHash || \'\') !== attempt.opinionHash'), 'card must bind receipt to opinionHash');

  const env = await setupLiveE9Server();
  try {
    // [22] Simulated legacy 062e8ef4 & 3b539cc2 loaders claim protocolVersion 2.0 / loader 2.0.0 without caps
    // Verify via EmbedApprovalCardView helper contract that both are downgraded to non-capable
    const { hasRequiredE9BackfillCapabilities } = await import('../src/utils/e9Protocol');
    assert.equal(hasRequiredE9BackfillCapabilities(undefined), false, 'simulated 062e8ef4 downgraded');
    assert.equal(hasRequiredE9BackfillCapabilities(['page_state_reread']), false, 'partial caps downgraded');
    assert.equal(hasRequiredE9BackfillCapabilities(Array.from(E9_REQUIRED_BACKFILL_CAPABILITIES)), true, 'v2.1.0 accepted');

    // [23] Create real v2 ledger row and verify feedback endpoint enforces verifiedReadBack/attemptId/opinionHash/idempotency
    const pre = (await (
      await fetch(`${env.baseUrl}/api/approval-agent/embed-pre-review`, {
        method: 'POST',
        headers: env.authHeaders,
        body: JSON.stringify({
          externalId: '90301',
          title: '日常办公用品零星申领单 #90301',
          sourceSystem: 'weaver_oa_e9',
          processId: '301',
          formId: '-101',
          nodeId: 'node_finance',
        }),
      })
    ).json()) as { ledgerId: string; snapshotHash: string; item: { suggestedNote: string } };
    const finalOpinion = normalizeOpinionText(pre.item.suggestedNote);
    const opHash = computeSha256Hex(finalOpinion);

    // Reject missing verifiedReadBack
    const rMiss = await fetch(`${env.baseUrl}/api/approval-agent/embed-ledger/${pre.ledgerId}/feedback`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({ action: 'adopted_direct', finalOpinion, attemptId: 'att-fb-1', opinionHash: opHash }),
    });
    assert.equal(rMiss.status, 400);

    // Reject explicit verifiedReadBack: false
    const rFalse = await fetch(`${env.baseUrl}/api/approval-agent/embed-ledger/${pre.ledgerId}/feedback`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({ action: 'adopted_direct', finalOpinion, verifiedReadBack: false, attemptId: 'att-fb-1', opinionHash: opHash }),
    });
    assert.equal(rFalse.status, 400);

    // Reject missing attemptId
    const rNoAtt = await fetch(`${env.baseUrl}/api/approval-agent/embed-ledger/${pre.ledgerId}/feedback`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({ action: 'adopted_direct', finalOpinion, verifiedReadBack: true, opinionHash: opHash }),
    });
    assert.equal(rNoAtt.status, 400);

    // Reject mismatched opinionHash
    const rBadHash = await fetch(`${env.baseUrl}/api/approval-agent/embed-ledger/${pre.ledgerId}/feedback`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({ action: 'adopted_direct', finalOpinion, verifiedReadBack: true, attemptId: 'att-fb-1', opinionHash: '0'.repeat(64) }),
    });
    assert.equal(rBadHash.status, 400);

    // Accept valid receipt once
    const rGood = await fetch(`${env.baseUrl}/api/approval-agent/embed-ledger/${pre.ledgerId}/feedback`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({ action: 'adopted_direct', finalOpinion, verifiedReadBack: true, attemptId: 'att-fb-1', opinionHash: opHash, requestId: '90301' }),
    });
    assert.equal(rGood.status, 200);

    // Same attemptId + hash is idempotent (200, unchanged)
    const rIdem = await fetch(`${env.baseUrl}/api/approval-agent/embed-ledger/${pre.ledgerId}/feedback`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({ action: 'adopted_direct', finalOpinion, verifiedReadBack: true, attemptId: 'att-fb-1', opinionHash: opHash, requestId: '90301' }),
    });
    assert.equal(rIdem.status, 200);

    // Different attemptId is rejected as duplicate adoption (409)
    const rDup = await fetch(`${env.baseUrl}/api/approval-agent/embed-ledger/${pre.ledgerId}/feedback`, {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({ action: 'adopted_edited', finalOpinion: finalOpinion + ' 追加', verifiedReadBack: true, attemptId: 'att-fb-2', opinionHash: computeSha256Hex(finalOpinion + ' 追加'), requestId: '90301' }),
    });
    assert.equal(rDup.status, 409);

    // [24] Outdated legacy ledger row (snapshot_version='') rejected by check-backfill
    env.instance.db.insertEmbedPreReviewLedger({
      id: 'epl-legacy-r6',
      userId: env.userId,
      sourceSystem: 'weaver_oa_e9',
      externalId: '90301',
      title: '旧版记录',
      processType: '费用支付审批流',
      amountWan: 0.01,
      decision: 'suggest_approve',
      confidence: 0.9,
      riskFlags: [],
      matchedRuleIds: [],
      knowledgeRefsCount: 0,
      suggestedNote: '旧建议',
      reason: '旧原因',
      feedbackAction: null,
      finalOpinion: null,
      feedbackAt: null,
      distilledRuleId: null,
      snapshotHash: 'legacyhash1234',
      snapshotVersion: '',
      snapshotPayloadJson: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const oldCheck = (await (
      await fetch(`${env.baseUrl}/api/e9-workbench/runtime/check-backfill`, {
        method: 'POST',
        headers: env.authHeaders,
        body: JSON.stringify({
          requestId: '90301',
          workflowId: '301',
          formId: '-101',
          nodeId: 'node_finance',
          ledgerId: 'epl-legacy-r6',
          snapshotHash: 'legacyhash1234',
        }),
      })
    ).json()) as { allowed: boolean; code: string; shouldReReview: boolean };
    assert.equal(oldCheck.allowed, false);
    assert.equal(oldCheck.code, 'SNAPSHOT_VERSION_OUTDATED');
    assert.equal(oldCheck.shouldReReview, true);
  } finally {
    await env.teardown();
  }
});

test('Round 7 [25-28] P1-5: exact overwrite original-text binding (change/equal-length/clear/draft-edit/cancel-and-reconfirm)', async () => {
  const targetOpinion = '同意继续流转';
  const targetHash = computeSha256Hex(targetOpinion);

  const initHarness = async (existing: string) => {
    const h = createLoaderHarness({
      initialWfFields: { field9101: '100' },
      initialWfComment: existing,
    });
    h.emitFromIframe({ type: 'haflow:embed-ready' });
    const loc = await h.waitForPosted('haflow:locate-request');
    const corrId = String(loc.correlationId);
    h.emitFromIframe({
      type: 'haflow:field-read-plan',
      protocolVersion: '2.0',
      correlationId: corrId,
      payload: {
        allowed: true,
        configVersion: 'v1@s1',
        remarkFieldId: 'remark',
        commentWritable: true,
        allowedFieldReadPlan: [{ semanticKey: 'amount', physicalFieldId: 'field9101', source: 'wfform_main', unit: 'yuan' }],
      },
    });
    const fv = (await h.waitForPosted('haflow:field-values')).payload as { pageBaselineHash: string };
    return { h, corrId, pageHash: fv.pageBaselineHash };
  };

  const requestChallenge = async (h: ReturnType<typeof createLoaderHarness>, corrId: string, pageHash: string, idx: number, op = targetOpinion) => {
    h.emitFromIframe({
      type: 'haflow:fill-opinion-request',
      protocolVersion: '2.0',
      correlationId: corrId,
      payload: {
        attemptId: `att-ow-ask-${idx}`,
        ledgerId: 'epl-ow',
        requestId: '90301',
        workflowId: '301',
        formId: '-101',
        nodeId: 'node_finance',
        userId: 'e9_u_1',
        configVersion: 'v1@s1',
        remarkFieldId: 'remark',
        opinion: op,
        opinionHash: computeSha256Hex(op),
        expectedPageBaselineHash: pageHash,
        overwriteConfirmed: false,
      },
    });
    const msg = await h.waitForPosted('haflow:fill-opinion-result', idx);
    return msg.payload as {
      ok: boolean;
      code: string;
      overwriteChallengeId: string;
      overwriteBaselineHash: string;
      existingLength: number;
    };
  };

  // [25] First fill prompts with challengeId + hash (NO raw original comment text leaked)
  const s1 = await initHarness('12345');
  const ch1 = await requestChallenge(s1.h, s1.corrId, s1.pageHash, 1);
  assert.equal(ch1.ok, false);
  assert.equal(ch1.code, 'OVERWRITE_CONFIRM_REQUIRED');
  assert.ok(ch1.overwriteChallengeId);
  assert.equal(ch1.overwriteBaselineHash, computeSha256Hex('12345'));
  assert.ok(!JSON.stringify(ch1).includes('12345'), 'raw comment text must NEVER be sent in receipt');

  // [26] Equal-length replacement '12345' -> '54321' MUST reject!
  s1.h.setWfComment('54321');
  s1.h.emitFromIframe({
    type: 'haflow:fill-opinion-request',
    protocolVersion: '2.0',
    correlationId: s1.corrId,
    payload: {
      attemptId: 'att-ow-eq',
      ledgerId: 'epl-ow',
      requestId: '90301',
      workflowId: '301',
      formId: '-101',
      nodeId: 'node_finance',
      userId: 'e9_u_1',
      configVersion: 'v1@s1',
      remarkFieldId: 'remark',
      opinion: targetOpinion,
      opinionHash: targetHash,
      expectedPageBaselineHash: s1.pageHash,
      overwriteConfirmed: true,
      overwriteChallengeId: ch1.overwriteChallengeId,
      overwriteBaselineHash: ch1.overwriteBaselineHash,
    },
  });
  const eqRes = (await s1.h.waitForPosted('haflow:fill-opinion-result', 2)).payload as { ok: boolean; code: string };
  assert.equal(eqRes.ok, false);
  assert.equal(eqRes.code, 'OVERWRITE_BASELINE_CHANGED');
  assert.equal(s1.h.getWfComment(), '54321', 'must preserve user edited text');

  // [27] Clear to empty after challenge -> reject stale overwrite!
  const s2 = await initHarness('旧草稿ABC');
  const ch2 = await requestChallenge(s2.h, s2.corrId, s2.pageHash, 1);
  s2.h.setWfComment('');
  s2.h.emitFromIframe({
    type: 'haflow:fill-opinion-request',
    protocolVersion: '2.0',
    correlationId: s2.corrId,
    payload: {
      attemptId: 'att-ow-clear',
      ledgerId: 'epl-ow',
      requestId: '90301',
      workflowId: '301',
      formId: '-101',
      nodeId: 'node_finance',
      userId: 'e9_u_1',
      configVersion: 'v1@s1',
      remarkFieldId: 'remark',
      opinion: targetOpinion,
      opinionHash: targetHash,
      expectedPageBaselineHash: s2.pageHash,
      overwriteConfirmed: true,
      overwriteChallengeId: ch2.overwriteChallengeId,
      overwriteBaselineHash: ch2.overwriteBaselineHash,
    },
  });
  const clrRes = (await s2.h.waitForPosted('haflow:fill-opinion-result', 2)).payload as { ok: boolean; code: string };
  assert.equal(clrRes.ok, false);
  assert.equal(clrRes.code, 'OVERWRITE_BASELINE_CHANGED');

  // [28] User types '新批注，请勿覆盖' -> reject; cancel consumes challenge; fresh unchanged confirm succeeds once!
  const s3 = await initHarness('旧草稿');
  const ch3 = await requestChallenge(s3.h, s3.corrId, s3.pageHash, 1);
  s3.h.setWfComment('新批注，请勿覆盖');
  s3.h.emitFromIframe({
    type: 'haflow:fill-opinion-request',
    protocolVersion: '2.0',
    correlationId: s3.corrId,
    payload: {
      attemptId: 'att-ow-protect',
      ledgerId: 'epl-ow',
      requestId: '90301',
      workflowId: '301',
      formId: '-101',
      nodeId: 'node_finance',
      userId: 'e9_u_1',
      configVersion: 'v1@s1',
      remarkFieldId: 'remark',
      opinion: targetOpinion,
      opinionHash: targetHash,
      expectedPageBaselineHash: s3.pageHash,
      overwriteConfirmed: true,
      overwriteChallengeId: ch3.overwriteChallengeId,
      overwriteBaselineHash: ch3.overwriteBaselineHash,
    },
  });
  const protRes = (await s3.h.waitForPosted('haflow:fill-opinion-result', 2)).payload as { ok: boolean; code: string };
  assert.equal(protRes.ok, false);
  assert.equal(protRes.code, 'OVERWRITE_BASELINE_CHANGED');
  assert.equal(s3.h.getWfComment(), '新批注，请勿覆盖');

  // Fresh prompt on unchanged '新批注，请勿覆盖', target draft changed -> OVERWRITE_OPINION_CHANGED
  const ch4 = await requestChallenge(s3.h, s3.corrId, s3.pageHash, 3);
  const alteredOp = '同意继续流转（补充）';
  s3.h.emitFromIframe({
    type: 'haflow:fill-opinion-request',
    protocolVersion: '2.0',
    correlationId: s3.corrId,
    payload: {
      attemptId: 'att-ow-opchg',
      ledgerId: 'epl-ow',
      requestId: '90301',
      workflowId: '301',
      formId: '-101',
      nodeId: 'node_finance',
      userId: 'e9_u_1',
      configVersion: 'v1@s1',
      remarkFieldId: 'remark',
      opinion: alteredOp,
      opinionHash: computeSha256Hex(alteredOp),
      expectedPageBaselineHash: s3.pageHash,
      overwriteConfirmed: true,
      overwriteChallengeId: ch4.overwriteChallengeId,
      overwriteBaselineHash: ch4.overwriteBaselineHash,
    },
  });
  const opChgRes = (await s3.h.waitForPosted('haflow:fill-opinion-result', 4)).payload as { ok: boolean; code: string };
  assert.equal(opChgRes.ok, false);
  assert.equal(opChgRes.code, 'OVERWRITE_OPINION_CHANGED');

  // Cancel consumes challenge; fresh prompt + unchanged confirm succeeds once!
  const ch5 = await requestChallenge(s3.h, s3.corrId, s3.pageHash, 5);
  s3.h.emitFromIframe({
    type: 'haflow:overwrite-cancel',
    protocolVersion: '2.0',
    correlationId: s3.corrId,
    payload: { overwriteChallengeId: ch5.overwriteChallengeId },
  });
  s3.h.emitFromIframe({
    type: 'haflow:fill-opinion-request',
    protocolVersion: '2.0',
    correlationId: s3.corrId,
    payload: {
      attemptId: 'att-ow-cancelled',
      ledgerId: 'epl-ow',
      requestId: '90301',
      workflowId: '301',
      formId: '-101',
      nodeId: 'node_finance',
      userId: 'e9_u_1',
      configVersion: 'v1@s1',
      remarkFieldId: 'remark',
      opinion: targetOpinion,
      opinionHash: targetHash,
      expectedPageBaselineHash: s3.pageHash,
      overwriteConfirmed: true,
      overwriteChallengeId: ch5.overwriteChallengeId,
      overwriteBaselineHash: ch5.overwriteBaselineHash,
    },
  });
  const cancelledRes = (await s3.h.waitForPosted('haflow:fill-opinion-result', 6)).payload as { ok: boolean; code: string };
  assert.equal(cancelledRes.ok, false);
  assert.equal(cancelledRes.code, 'OVERWRITE_CHALLENGE_EXPIRED');

  const ch6 = await requestChallenge(s3.h, s3.corrId, s3.pageHash, 7);
  s3.h.emitFromIframe({
    type: 'haflow:fill-opinion-request',
    protocolVersion: '2.0',
    correlationId: s3.corrId,
    payload: {
      attemptId: 'att-ow-ok',
      ledgerId: 'epl-ow',
      requestId: '90301',
      workflowId: '301',
      formId: '-101',
      nodeId: 'node_finance',
      userId: 'e9_u_1',
      configVersion: 'v1@s1',
      remarkFieldId: 'remark',
      opinion: targetOpinion,
      opinionHash: targetHash,
      expectedPageBaselineHash: s3.pageHash,
      overwriteConfirmed: true,
      overwriteChallengeId: ch6.overwriteChallengeId,
      overwriteBaselineHash: ch6.overwriteBaselineHash,
    },
  });
  const okRes = (await s3.h.waitForPosted('haflow:fill-opinion-result', 8)).payload as { ok: boolean; verifiedReadBack: boolean };
  assert.equal(okRes.ok, true);
  assert.equal(okRes.verifiedReadBack, true);
  assert.equal(s3.h.getWfComment(), targetOpinion);
});
