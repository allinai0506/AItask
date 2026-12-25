import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  decryptMailboxSecret,
  encryptMailboxSecret,
  MailboxConnectionTarget,
  MailboxService,
  MailboxTransportAdapter,
  ParsedEmailMessage,
} from '../server/connectors/mailboxService';
import { evaluateOutboundHostPolicy } from '../server/connectors/urlPolicy';
import { HAFlowDatabase } from '../server/db/database';
import { defaultLLMClient } from '../server/llm/llmClient';
import { AuthContext, SecurityService } from '../server/security/auditAndRbac';
import { FieldCollectionSkill } from '../server/skills/fieldCollectionSkill';

function makeTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haflow-mailbox-test-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const db = new HAFlowDatabase(dbPath);
  return {
    db,
    cleanup: () => {
      try {
        db.close();
      } catch {
        // ignore
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function makeAuthCtx(db: HAFlowDatabase, security: SecurityService, userId: string): AuthContext {
  const user = db.getUsers().find((u) => u.id === userId);
  assert.ok(user, `user ${userId} should exist`);
  const ctx = security.buildAuthContextForUser(user, `tok-${userId}`);
  assert.ok(ctx, `auth context for ${userId} should build`);
  return ctx;
}

test('mailbox secret encryption roundtrips and host SSRF policy blocks metadata/private hosts', () => {
  const secret = 'auth-code-9f8e7d6c';
  const enc = encryptMailboxSecret(secret);
  assert.ok(enc.startsWith('v1:'));
  assert.ok(!enc.includes(secret));
  assert.equal(decryptMailboxSecret(enc), secret);

  assert.equal(evaluateOutboundHostPolicy('imap.exmail.qq.com').allowed, true);
  assert.equal(evaluateOutboundHostPolicy('169.254.169.254').allowed, false);
  assert.equal(evaluateOutboundHostPolicy('localhost').allowed, false);
  assert.equal(evaluateOutboundHostPolicy('10.0.1.25').allowed, false);
  assert.equal(evaluateOutboundHostPolicy('10.0.1.25', ['10.0.1.25']).allowed, true);
  assert.equal(evaluateOutboundHostPolicy('mail.internal\r\nQUIT').allowed, false);
});

test('personal mailbox privacy isolation, company mailbox RBAC, dual-protocol sync, dedup, and secret redaction', async () => {
  const { db, cleanup } = makeTempDb();
  try {
    const security = new SecurityService(db);
    const fieldCollection = new FieldCollectionSkill(db, defaultLLMClient, security);

    const execUser = db.getUsers().find((u) => db.getRoles().find((r) => r.id === u.roleId)?.code === 'EXECUTIVE')!;
    const memberUser = db.getUsers().find((u) => db.getRoles().find((r) => r.id === u.roleId)?.code === 'MEMBER')!;
    assert.ok(execUser && memberUser && execUser.id !== memberUser.id);

    const execCtx = makeAuthCtx(db, security, execUser.id);
    const memberCtx = makeAuthCtx(db, security, memberUser.id);

    let shouldFail = false;
    const mockEmails: ParsedEmailMessage[] = [
      {
        uid: 'pop3:uid-001',
        messageId: '<msg-001@company.test>',
        subject: '关于 Q4 财务对账截止时间的通知',
        from: 'finance@company.test',
        to: memberUser.email,
        dateIso: '2026-12-22T01:00:00.000Z',
        bodyText: '请于 2026-12-28 前完成 Q4 供应商对账单核对并提交财务归档。',
        attachmentNames: ['Q4对账模板.xlsx'],
      },
    ];

    const fakeTransport: MailboxTransportAdapter = {
      async testConnection(target: MailboxConnectionTarget) {
        if (shouldFail) throw new Error(`Auth rejected for PASS ${target.secret}`);
        return { messageCount: mockEmails.length, message: `${target.protocol.toUpperCase()} ok` };
      },
      async fetchMessages(target: MailboxConnectionTarget) {
        if (shouldFail) throw new Error(`Login failed PASS ${target.secret}`);
        return { messages: mockEmails, highestImapUid: target.protocol === 'imap' ? 42 : undefined };
      },
    };

    const service = new MailboxService(db, security, fieldCollection, { transport: fakeTransport });

    // Table check
    const tbl = db.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='mailboxes'").get() as { name?: string } | undefined;
    assert.equal(tbl?.name, 'mailboxes');

    // Member cannot create company mailbox
    const denyCompany = service.createMailbox(memberCtx, {
      scope: 'company',
      emailAddress: 'support@example.com',
      protocol: 'imap',
      host: 'imap.exmail.qq.com',
      port: 993,
      authSecret: 'secret-company-123',
    });
    assert.equal(denyCompany.ok, false);
    if (!denyCompany.ok) assert.equal(denyCompany.status, 403);

    // Blocked port check
    const denyPort = service.createMailbox(memberCtx, {
      scope: 'personal',
      emailAddress: 'me@example.com',
      protocol: 'pop3',
      host: 'pop.qq.com',
      port: 3306,
      authSecret: 'secret-port-check',
    });
    assert.equal(denyPort.ok, false);

    // Member binds personal POP3 mailbox
    const createdPersonal = service.createMailbox(memberCtx, {
      scope: 'personal',
      label: '我的 POP3 邮箱',
      emailAddress: memberUser.email,
      providerPreset: 'qq',
      protocol: 'pop3',
      host: 'pop.qq.com',
      port: 995,
      useTls: true,
      authSecret: 'super-secret-pop3-code',
    });
    assert.equal(createdPersonal.ok, true);
    if (!createdPersonal.ok) return;
    assert.equal(createdPersonal.mailbox.hasSecret, true);
    assert.ok(!('authSecret' in createdPersonal.mailbox));
    assert.ok(!('auth_secret_enc' in createdPersonal.mailbox));

    // Even EXECUTIVE admin cannot see or manage member's personal mailbox
    assert.equal(service.listMailboxes(execCtx).some((m) => m.id === createdPersonal.mailbox.id), false);
    const execUpdatePersonal = service.updateMailbox(execCtx, createdPersonal.mailbox.id, { label: '越权修改' });
    assert.equal(execUpdatePersonal.ok, false);
    if (!execUpdatePersonal.ok) assert.equal(execUpdatePersonal.status, 403);

    // Sync personal POP3 mailbox
    const sync1 = await service.syncMailbox(createdPersonal.mailbox.id, { id: memberUser.id, name: memberUser.name }, memberCtx);
    assert.equal(sync1.ok, true);
    assert.equal(sync1.ingestedCount, 1);

    // Second sync deduplicates
    const sync2 = await service.syncMailbox(createdPersonal.mailbox.id, { id: memberUser.id, name: memberUser.name }, memberCtx);
    assert.equal(sync2.ok, true);
    assert.equal(sync2.ingestedCount, 0);
    assert.equal(sync2.skippedDuplicateCount, 1);

    // Synced personal email signal is readable by owner, HIDDEN from EXECUTIVE admin
    const sig = db.getSignals().find((s) => s.id === sync1.createdSignalIds[0]);
    assert.ok(sig);
    assert.equal(sig.sourceSystem, '邮件');
    assert.equal(security.canReadSignal(memberCtx, sig, db.getUsers(), db.getWorkItems(), db.getProjects()), true);
    assert.equal(security.canReadSignal(execCtx, sig, db.getUsers(), db.getWorkItems(), db.getProjects()), false);

    // Admin creates company IMAP mailbox
    const createdCompany = service.createMailbox(execCtx, {
      scope: 'company',
      label: '客服公共邮箱',
      emailAddress: 'support@example.com',
      providerPreset: 'exmail',
      protocol: 'imap',
      host: 'imap.exmail.qq.com',
      port: 993,
      useTls: true,
      departmentId: null,
      authSecret: 'company-imap-secret-999',
    });
    assert.equal(createdCompany.ok, true);
    if (!createdCompany.ok) return;

    // Enterprise-wide company mailbox is visible to member
    assert.equal(service.listMailboxes(memberCtx).some((m) => m.id === createdCompany.mailbox.id), true);

    // Fail-closed error redacts secret
    shouldFail = true;
    const failedSync = await service.syncMailbox(createdPersonal.mailbox.id, { id: memberUser.id, name: memberUser.name }, memberCtx);
    assert.equal(failedSync.ok, false);
    assert.ok(failedSync.error && !failedSync.error.includes('super-secret-pop3-code'));
    assert.ok(failedSync.error && failedSync.error.includes('***'));
  } finally {
    cleanup();
  }
});
