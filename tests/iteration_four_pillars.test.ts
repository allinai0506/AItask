import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHAFlowApp } from '../server/app';
import { HAFlowDatabase } from '../server/db/database';
import { EnterpriseLLMClient, LLMCallOptions, LLMCallResult } from '../server/llm/llmClient';

async function apiReq(
  baseUrl: string,
  method: string,
  urlPath: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

/** Build a real, spec-compliant uncompressed ZIP (method 0) in memory for genuine .docx OOXML testing. */
function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildMinimalDocxBuffer(paragraphText: string): Buffer {
  const xmlEscape = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const entries: Array<{ name: string; content: Buffer }> = [
    {
      name: '[Content_Types].xml',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
          `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          `<Default Extension="xml" ContentType="application/xml"/>` +
          `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
          `</Types>`,
        'utf8'
      ),
    },
    {
      name: '_rels/.rels',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
          `</Relationships>`,
        'utf8'
      ),
    },
    {
      name: 'word/document.xml',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
          `<w:body><w:p><w:r><w:t>${xmlEscape(paragraphText)}</w:t></w:r></w:p></w:body>` +
          `</w:document>`,
        'utf8'
      ),
    },
  ];

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const data = entry.content;
    const crc = crc32(data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8); // store
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, nameBuf, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + data.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

/** Build a minimal valid PDF 1.4 document with selectable text for genuine unpdf extraction testing. */
function buildMinimalPdfBuffer(asciiText: string): Buffer {
  const escaped = asciiText.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const stream = `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET\n`;
  const objects = [
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`,
    `2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n`,
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n`,
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}endstream\nendobj\n`,
    `5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`,
  ];

  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, 'utf8'));
    out += obj;
  }
  const xrefOffset = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objects.length + 1}\n`;
  out += `0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, 'utf8');
}

class StubAcceptanceLLMClient extends EnterpriseLLMClient {
  public getStatus() {
    return {
      provider: 'gemini' as const,
      model: 'stub-acceptance-model',
      configured: true,
      privateMode: true,
      message: 'Stub LLM for acceptance compliance review',
    };
  }

  public async generateJson<T>(_options: LLMCallOptions): Promise<LLMCallResult<T>> {
    return {
      model: 'stub-acceptance-model',
      provider: 'gemini',
      latencyMs: 12,
      data: {
        // Deliberately return '建议通过' even though item #2 is '未满足' to verify server-side guard downgrades verdict!
        verdict: '建议通过',
        complianceScore: 72,
        summary: '交付物已涵盖压测吞吐指标，但缺少等保安全回归签字记录。',
        criteriaChecklist: [
          {
            criterion: '50 并发压测零 504 错误',
            status: '已满足',
            evidence: '交付物文档中明确记录 50 并发压测 0 次 504 错误',
          },
          {
            criterion: '安全团队回归签字归档',
            status: '未满足',
            evidence: '未提供安全团队签字佐证',
            gap: '请补充安全回归确认邮件或签字扫描件',
          },
        ],
        missingItems: ['缺少安全回归签字归档'],
        riskNotes: ['人工终审时请核对压测环境与生产配置一致性'],
      } as unknown as T,
    };
  }
}

describe('Iteration Four Pillars: Word/PDF Parsing, AI Acceptance Review, Custom RBAC & Project ACL, Canvas Positions', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-four-pillars-'));
  const dbPath = path.join(tempDir, 'test.sqlite');
  let server: http.Server;
  let baseUrl = '';
  let execToken = '';
  let prodLeadToken = '';
  let prodMemberToken = '';

  const testPwd = process.env.DEMO_USER_PASSWORD || 'Haflow@2026';

  before(async () => {
    const haflow = createHAFlowApp({
      dbPath,
      llmClient: new StubAcceptanceLLMClient(),
    });
    server = http.createServer(haflow.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to start test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const login = async (userId: string) => {
      const res = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
        userId,
        password: testPwd,
      });
      assert.equal(res.status, 200, `Login failed for ${userId}: ${JSON.stringify(res.data)}`);
      return String(res.data.token);
    };

    execToken = await login('usr-shen');
    prodLeadToken = await login('usr-lin');
    prodMemberToken = await login('usr-he');
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('1. Parses real .docx (Word) and .pdf documents and rejects invalid/disguised files', async () => {
    const docxText = '2026 Q4 华东交付专项会议纪要：赵凯负责完成用友网关限流改造，50并发压测零504错误。';
    const docxBase64 = buildMinimalDocxBuffer(docxText).toString('base64');

    const parsedDocx = await apiReq(baseUrl, 'POST', '/api/documents/parse', execToken, {
      fileName: 'Q4-meeting-minutes.docx',
      fileBase64: `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${docxBase64}`,
    });
    assert.equal(parsedDocx.status, 200);
    assert.equal(parsedDocx.data.format, 'docx');
    assert.ok(String(parsedDocx.data.text).includes('用友网关限流改造'));

    // Upload .docx directly into /api/signals/upload-minutes
    const uploadedSignal = await apiReq(baseUrl, 'POST', '/api/signals/upload-minutes', execToken, {
      fileName: 'Q4-meeting-minutes.docx',
      fileBase64: docxBase64,
      title: 'Word 纪要直传测试',
      sourceSystem: '会议纪要',
      autoAnalyze: false,
    });
    assert.equal(uploadedSignal.status, 201);
    const sig = uploadedSignal.data.signal as Record<string, unknown>;
    assert.ok(String(sig.rawContent).includes('50并发压测零504错误'));

    // Parse real minimal PDF 1.4 buffer
    const pdfBase64 = buildMinimalPdfBuffer('HAFlow Q4 Supply Chain Audit Report').toString('base64');
    const parsedPdf = await apiReq(baseUrl, 'POST', '/api/documents/parse', execToken, {
      fileName: 'audit-report.pdf',
      fileBase64: pdfBase64,
    });
    assert.equal(parsedPdf.status, 200);
    assert.equal(parsedPdf.data.format, 'pdf');
    assert.equal(parsedPdf.data.pageCount, 1);
    assert.ok(String(parsedPdf.data.text).includes('HAFlow Q4 Supply Chain Audit Report'));

    // Security rejections: unsupported extension & disguised magic bytes
    const badExt = await apiReq(baseUrl, 'POST', '/api/documents/parse', execToken, {
      fileName: 'malware.exe',
      fileBase64: Buffer.from('MZfake').toString('base64'),
    });
    assert.equal(badExt.status, 400);

    const fakeDocx = await apiReq(baseUrl, 'POST', '/api/documents/parse', execToken, {
      fileName: 'disguised.docx',
      fileBase64: Buffer.from('not a zip file').toString('base64'),
    });
    assert.equal(fakeDocx.status, 400);

    const fakePdf = await apiReq(baseUrl, 'POST', '/api/documents/parse', execToken, {
      fileName: 'disguised.pdf',
      fileBase64: Buffer.from('plain text masquerading as pdf').toString('base64'),
    });
    assert.equal(fakePdf.status, 400);
  });

  it('2. Uploads deliverables and runs persisted AI Acceptance Review (with fail-closed 503 when LLM unconfigured)', async () => {
    const boot = await apiReq(baseUrl, 'GET', '/api/bootstrap', execToken);
    const workItems = boot.data.workItems as Array<{ id: string; acceptanceCriteria: string }>;
    const targetWi = workItems.find((w) => w.acceptanceCriteria && w.acceptanceCriteria.length >= 6);
    assert.ok(targetWi, 'Expected seeded workItem with acceptanceCriteria');

    // Upload a .docx deliverable onto the workItem
    const docxBase64 = buildMinimalDocxBuffer('压测交付物正文：50并发压测连续30分钟零504错误，网关延迟均值42ms。').toString('base64');
    const delRes = await apiReq(baseUrl, 'POST', `/api/workitems/${targetWi.id}/deliverables`, execToken, {
      title: '压测交付物文档',
      fileName: 'load-test-proof.docx',
      fileBase64: docxBase64,
    });
    assert.equal(delRes.status, 201);
    const delEv = delRes.data.evidence as Record<string, unknown>;
    assert.equal(delEv.type, '交付物附件');
    assert.equal(delEv.fileName, 'load-test-proof.docx');
    assert.ok(String(delEv.extractedText).includes('零504错误'));

    // Run AI compliance review
    const reviewRes = await apiReq(baseUrl, 'POST', `/api/workitems/${targetWi.id}/ai-acceptance-review`, execToken, {});
    assert.equal(reviewRes.status, 201);
    const report = reviewRes.data.report as Record<string, unknown>;
    // Must downgrade verdict from '建议通过' -> '需补充修改' because criterion #2 was '未满足'
    assert.equal(report.verdict, '需补充修改');
    assert.equal(report.complianceScore, 72);

    // Verify full persistence in SQLite by reopening a fresh HAFlowDatabase handle
    const reopenedDb = new HAFlowDatabase(dbPath);
    const persistedEv = reopenedDb.getEvidence().find((e) => e.id === report.evidenceId);
    assert.ok(persistedEv, 'AI review evidence must persist in SQLite');
    assert.equal(persistedEv?.type, 'AI验收辅审报告');
    assert.equal(persistedEv?.reviewReport?.verdict, '需补充修改');
    assert.equal(persistedEv?.reviewReport?.criteriaChecklist.length, 2);

    // Verify strict fail-closed 503 LLM_NOT_CONFIGURED when no LLM key is configured
    const prevGemini = process.env.GEMINI_API_KEY;
    const prevOpenAi = process.env.OPENAI_API_KEY;
    const prevLlmKey = process.env.LLM_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.LLM_API_KEY;
    const unconfiguredApp = createHAFlowApp({ dbPath: ':memory:' });
    const failServer = http.createServer(unconfiguredApp.app);
    await new Promise<void>((resolve) => failServer.listen(0, '127.0.0.1', () => resolve()));
    try {
      const failAddr = failServer.address();
      assert.ok(failAddr && typeof failAddr !== 'string');
      const failBase = `http://127.0.0.1:${failAddr.port}`;
      const failLogin = await apiReq(failBase, 'POST', '/api/auth/login', undefined, {
        userId: 'usr-shen',
        password: testPwd,
      });
      const failToken = String(failLogin.data.token);
      const failBoot = await apiReq(failBase, 'GET', '/api/bootstrap', failToken);
      const wi = (failBoot.data.workItems as Array<{ id: string }>)[0];
      const failReview = await apiReq(failBase, 'POST', `/api/workitems/${wi.id}/ai-acceptance-review`, failToken, {
        deliverableContent: '交付物说明内容用于触发模型调用校验',
      });
      assert.equal(failReview.status, 503);
      assert.equal(failReview.data.code, 'LLM_NOT_CONFIGURED');
    } finally {
      await new Promise<void>((resolve) => failServer.close(() => resolve()));
      if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
      if (prevOpenAi !== undefined) process.env.OPENAI_API_KEY = prevOpenAi;
      if (prevLlmKey !== undefined) process.env.LLM_API_KEY = prevLlmKey;
    }
  });

  it('3. Enforces Custom RBAC Role CRUD, user reassignment, and system-role protections', async () => {
    // Non-org:manage role (DEPT_LEAD) is strictly blocked with 403
    const denied = await apiReq(baseUrl, 'POST', '/api/rbac/roles', prodLeadToken, {
      name: '越权测试角色',
      code: 'FORBIDDEN_ROLE',
      dataScope: 'department',
      permissions: ['workitem:read'],
    });
    assert.equal(denied.status, 403);

    // EXECUTIVE creates custom role
    const created = await apiReq(baseUrl, 'POST', '/api/rbac/roles', execToken, {
      name: '质量审计官',
      code: 'QUALITY_AUDITOR',
      description: '跨部门只读查看项目与审计日志',
      dataScope: 'enterprise',
      permissions: ['workitem:read', 'project:read', 'audit:read', 'analytics:self'],
    });
    assert.equal(created.status, 201);
    const customRole = created.data.role as { id: string; code: string; isSystem: boolean };
    assert.equal(customRole.code, 'QUALITY_AUDITOR');
    assert.equal(customRole.isSystem, false);

    // Assign usr-he to QUALITY_AUDITOR and verify audit:read is now granted
    const assignRes = await apiReq(baseUrl, 'PATCH', '/api/users/usr-he/role', execToken, {
      roleId: customRole.id,
    });
    assert.equal(assignRes.status, 200);

    const heRelogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
      userId: 'usr-he',
      password: testPwd,
    });
    assert.equal(heRelogin.status, 200);
    const auditorToken = String(heRelogin.data.token);
    const auditReadRes = await apiReq(baseUrl, 'GET', '/api/audit-logs', auditorToken);
    assert.equal(auditReadRes.status, 200);

    // Deleting a role that still has assigned users is rejected with 409
    const delBound = await apiReq(baseUrl, 'DELETE', `/api/rbac/roles/${customRole.id}`, execToken);
    assert.equal(delBound.status, 409);

    // Restore usr-he back to MEMBER role and delete the custom role cleanly
    const boot = await apiReq(baseUrl, 'GET', '/api/bootstrap', execToken);
    const roles = boot.data.roles as Array<{ id: string; code: string }>;
    const memberRole = roles.find((r) => r.code === 'MEMBER')!;
    const execRole = roles.find((r) => r.code === 'EXECUTIVE')!;

    const restoreRes = await apiReq(baseUrl, 'PATCH', '/api/users/usr-he/role', execToken, {
      roleId: memberRole.id,
    });
    assert.equal(restoreRes.status, 200);

    const delCustom = await apiReq(baseUrl, 'DELETE', `/api/rbac/roles/${customRole.id}`, execToken);
    assert.equal(delCustom.status, 200);

    // System role cannot be deleted & last EXECUTIVE cannot be demoted
    const delSystem = await apiReq(baseUrl, 'DELETE', `/api/rbac/roles/${execRole.id}`, execToken);
    assert.equal(delSystem.status, 400);

    const demoteLastExec = await apiReq(baseUrl, 'PATCH', '/api/users/usr-shen/role', execToken, {
      roleId: memberRole.id,
    });
    assert.equal(demoteLastExec.status, 400);

    // Refresh prodMemberToken after role restoration
    const memberRelogin = await apiReq(baseUrl, 'POST', '/api/auth/login', undefined, {
      userId: 'usr-he',
      password: testPwd,
    });
    prodMemberToken = String(memberRelogin.data.token);
  });

  it('4. Enforces Cross-Department Project Membership ACL (viewer -> editor -> revoke)', async () => {
    const boot = await apiReq(baseUrl, 'GET', '/api/bootstrap', execToken);
    const projects = boot.data.projects as Array<{ id: string; departmentId: string }>;
    const workItems = boot.data.workItems as Array<{ id: string; projectId: string | null; departmentId: string }>;

    // Find a project NOT in usr-he's department (dept-prod) that has at least one foreign-department workItem
    const foreignProject = projects.find(
      (p) =>
        p.departmentId !== 'dept-prod' &&
        workItems.some((w) => w.projectId === p.id && w.departmentId !== 'dept-prod')
    );
    assert.ok(foreignProject, 'Expected a cross-department project with foreign-department workItems');
    const foreignWi = workItems.find(
      (w) => w.projectId === foreignProject.id && w.departmentId !== 'dept-prod'
    )!;

    // Step A: Before grant -> 403 on project and workItem
    const beforePrj = await apiReq(baseUrl, 'GET', `/api/projects/${foreignProject.id}`, prodMemberToken);
    assert.equal(beforePrj.status, 403);
    const beforeWi = await apiReq(baseUrl, 'GET', `/api/workitems/${foreignWi.id}`, prodMemberToken);
    assert.equal(beforeWi.status, 403);

    // Step B: Grant project_viewer -> can read, cannot edit (403)
    const grantViewer = await apiReq(baseUrl, 'POST', `/api/projects/${foreignProject.id}/members`, execToken, {
      userId: 'usr-he',
      projectRole: 'project_viewer',
    });
    assert.equal(grantViewer.status, 201);

    const viewerReadPrj = await apiReq(baseUrl, 'GET', `/api/projects/${foreignProject.id}`, prodMemberToken);
    assert.equal(viewerReadPrj.status, 200, `viewerReadPrj failed: ${JSON.stringify(viewerReadPrj.data)}`);
    const viewerReadWi = await apiReq(baseUrl, 'GET', `/api/workitems/${foreignWi.id}`, prodMemberToken);
    assert.equal(viewerReadWi.status, 200, `viewerReadWi failed: ${JSON.stringify(viewerReadWi.data)}`);

    const viewerPatchWi = await apiReq(baseUrl, 'PATCH', `/api/workitems/${foreignWi.id}`, prodMemberToken, {
      patch: { description: 'Viewer should not edit' },
    });
    assert.equal(viewerPatchWi.status, 403, `viewerPatchWi unexpected: ${JSON.stringify(viewerPatchWi.data)}`);

    // Step C: Upgrade to project_editor -> cross-department edit now succeeds (200)
    const grantEditor = await apiReq(baseUrl, 'POST', `/api/projects/${foreignProject.id}/members`, execToken, {
      userId: 'usr-he',
      projectRole: 'project_editor',
    });
    assert.equal(grantEditor.status, 201, `grantEditor failed: ${JSON.stringify(grantEditor.data)}`);

    const editorPatchWi = await apiReq(baseUrl, 'PATCH', `/api/workitems/${foreignWi.id}`, prodMemberToken, {
      patch: { description: 'Cross-department project_editor verified update' },
    });
    assert.equal(editorPatchWi.status, 200, `editorPatchWi failed: ${JSON.stringify(editorPatchWi.data)}`);

    // Step D: Revoke project membership -> immediately returns 403 again
    const revokeRes = await apiReq(
      baseUrl,
      'DELETE',
      `/api/projects/${foreignProject.id}/members/usr-he`,
      execToken
    );
    assert.equal(revokeRes.status, 200);

    const afterRevoke = await apiReq(baseUrl, 'GET', `/api/projects/${foreignProject.id}`, prodMemberToken);
    assert.equal(afterRevoke.status, 403);
  });

  it('5. Persists visual workflow canvas node positions across SQLite reloads', async () => {
    const saveRes = await apiReq(baseUrl, 'POST', '/api/workflows', execToken, {
      name: '画布拖拽坐标持久化测试流程',
      description: '验证节点 position 坐标写入 SQLite 并在重开库后保持一致',
      status: '草稿',
      triggerType: 'webhook',
      sourceConnectorId: 'src-yonyou',
      targetConnectorId: 'src-dingtalk',
      nodes: [
        {
          id: 'n-canvas-1',
          type: 'trigger',
          label: '入站触发器',
          config: { eventType: 'canvas.test' },
          position: { x: 64, y: 80 },
        },
        {
          id: 'n-canvas-2',
          type: 'action',
          label: '写入收件箱信号',
          config: { actionType: 'create_signal' },
          position: { x: 352, y: 144 },
        },
      ],
      edges: [
        {
          id: 'e-canvas-1',
          source: 'n-canvas-1',
          target: 'n-canvas-2',
          branch: 'default',
        },
      ],
    });
    assert.equal(saveRes.status, 201);
    const wfId = String(saveRes.data.id);

    const reopenedDb = new HAFlowDatabase(dbPath);
    const savedWf = reopenedDb.getWorkflows().find((w) => w.id === wfId);
    assert.ok(savedWf, 'Saved workflow must exist in SQLite');
    assert.deepEqual(savedWf?.nodes[0].position, { x: 64, y: 80 });
    assert.deepEqual(savedWf?.nodes[1].position, { x: 352, y: 144 });

    // Verify least-privilege connector catalog returns all 8 enterprise systems for workflow dropdowns without sensitive fields
    const catalogRes = await apiReq(baseUrl, 'GET', '/api/connectors/catalog', prodMemberToken);
    assert.equal(catalogRes.status, 200);
    const catalogList = catalogRes.data.connectors as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(catalogList) && catalogList.length >= 8, 'Expected all 8 enterprise connectors in catalog');
    assert.ok(catalogList.some((c) => c.id === 'src-yonyou' && c.name === '用友'));
    assert.ok(catalogList.some((c) => c.id === 'src-dingtalk' && c.name === '钉钉'));
    for (const c of catalogList) {
      assert.equal(c.endpoint, undefined, 'Catalog must not expose endpoint');
      assert.equal(c.requiredEnvVars, undefined, 'Catalog must not expose requiredEnvVars');
      assert.equal(c.recentSyncLogs, undefined, 'Catalog must not expose recentSyncLogs');
    }
  });
});
