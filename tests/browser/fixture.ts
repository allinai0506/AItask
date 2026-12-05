import { expect, test as base, type Page } from '@playwright/test';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHAFlowApp } from '../../server/app';
import { shiftDate } from '../../server/db/seedBootstrap';
import { EnterpriseLLMClient, type LLMCallOptions, type LLMCallResult } from '../../server/llm/llmClient';

export const fixtureTask = '浏览器验收：确认回归报告';
export const demoPassword = 'Browser-Only-Fixture-28!';

class MinutesFixtureLLM extends EnterpriseLLMClient {
  override getStatus() {
    return { provider: 'gemini' as const, model: 'browser-fixture', configured: true, privateMode: false, message: 'deterministic test fixture' };
  }

  override async generateJson<T>(options: LLMCallOptions): Promise<LLMCallResult<T>> {
    if (!options.systemInstruction.includes('现场信息采集 Skill Agent') || !options.userPrompt.includes(fixtureTask)) {
      throw new Error('Browser fixture supports only the synthetic meeting extraction');
    }
    return {
      model: 'browser-fixture', provider: 'gemini', latencyMs: 0,
      data: {
        intent: '从本地测试纪要提取单个行动项',
        confidence: 1,
        reasoning: '验收标准未明确，保持空白',
        suggestedAction: '创建新任务',
        suggestedTargetProjectId: 'PRJ-101',
        tasks: [{
          title: fixtureTask, objective: '审阅回归报告', ownerId: 'usr-shen',
          startDate: shiftDate(0), dueDate: shiftDate(2), priority: 'P1',
          acceptanceCriteria: '', projectId: 'PRJ-101',
        }],
      } as unknown as T,
    };
  }
}

type TestApp = ReturnType<typeof createHAFlowApp> & { baseURL: string };

export const test = base.extend<{ testApp: TestApp }>({
  testApp: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'aitask-browser-test-'));
    process.env.DEMO_USER_PASSWORD = demoPassword;
    const instance = createHAFlowApp({ dbPath: join(dir, 'fixture.sqlite'), llmClient: new MinutesFixtureLLM() });
    instance.app.use(express.static(resolve('dist')));
    const server = await new Promise<ReturnType<typeof instance.app.listen>>((ready) => {
      const listening = instance.app.listen(0, '127.0.0.1', () => ready(listening));
    });
    try {
      await use({ ...instance, baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    } finally {
      await new Promise<void>((done, reject) => server.close((err) => err ? reject(err) : done()));
      instance.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
});

export async function login(page: Page, baseURL: string, id: 'usr-shen' | 'usr-he') {
  await page.route('**/*', (route) => new URL(route.request().url()).origin === baseURL ? route.fallback() : route.abort());
  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('账号 / 企业邮箱').fill(id);
  await page.getByLabel('登录密码', { exact: true }).fill(demoPassword);
  await page.getByRole('button', { name: '账号密码登录' }).click();
  await expect(page.getByRole('button', { name: '通知与审批中心' })).toBeVisible();
  const fullMenu = page.getByRole('button', { name: /展开全部专业菜单/ });
  if (await fullMenu.isVisible()) await fullMenu.click();
}

export { expect };
