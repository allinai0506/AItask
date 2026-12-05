import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHAFlowApp } from '../server/app';
import { HAFlowDatabase } from '../server/db/database';
import { shiftDate, todayIso } from '../server/db/seedBootstrap';

test('deleting a task does not let a later creation overwrite a surviving task', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aitask-task-id-'));
  const dbPath = join(dir, 'fixture.sqlite');
  const { app, db } = createHAFlowApp({ dbPath });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const activeIds = new Map<string, string>();
  try {
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'usr-shen', password: process.env.DEMO_USER_PASSWORD || 'Haflow@2026' }),
    });
    assert.equal(login.status, 200);
    const { token } = await login.json() as { token: string };
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const create = async (path: string, title: string) => {
      const res = await fetch(`${baseUrl}${path}`, {
        headers, method: 'POST',
        body: JSON.stringify({
          title, objective: '保存独立回归记录', ownerId: 'usr-shen', projectId: 'PRJ-101',
          startDate: todayIso(), dueDate: shiftDate(2), priority: 'P1', acceptanceCriteria: '编号和标题核对一致',
        }),
      });
      assert.equal(res.status, 201, await res.clone().text());
      const data = await res.json() as { id: string };
      assert.ok(data.id);
      return data.id;
    };
    const removed = await create('/api/workitems', '回归样本：随后删除');
    const survivor = await create('/api/workitems', '回归样本：保留的工作事项');
    assert.notEqual(survivor, removed);
    const deletion = await fetch(`${baseUrl}/api/workitems/${removed}`, { headers, method: 'DELETE' });
    assert.equal(deletion.status, 200);
    await deletion.arrayBuffer();
    const child = await create('/api/projects/PRJ-101/workitems', '回归样本：新建项目子任务');
    const later = await create('/api/workitems', '回归样本：再建工作事项');
    assert.equal(new Set([removed, survivor, child, later]).size, 4, 'new tasks must not reuse a prior identity');
    activeIds.set(survivor, '回归样本：保留的工作事项');
    activeIds.set(child, '回归样本：新建项目子任务');
    activeIds.set(later, '回归样本：再建工作事项');
    assert.equal(db.getWorkItems().find((w) => w.id === removed), undefined);
    const state = new Map(db.getWorkItems().map((w) => [w.id, w.title]));
    for (const [id, title] of activeIds) assert.equal(state.get(id), title);
    db.close();
    const reopened = new HAFlowDatabase(dbPath);
    try {
      const persisted = new Map(reopened.getWorkItems().map((w) => [w.id, w.title]));
      for (const [id, title] of activeIds) assert.equal(persisted.get(id), title);
      assert.equal(persisted.has(removed), false);
    } finally {
      reopened.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
