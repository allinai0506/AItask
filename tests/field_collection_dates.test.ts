import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Type } from '@google/genai';
import { HAFlowDatabase } from '../server/db/database';
import { EnterpriseLLMClient, LLMCallOptions, LLMCallResult, LLMProviderStatus, renderSchemaContract } from '../server/llm/llmClient';
import { SecurityService } from '../server/security/auditAndRbac';
import { FieldCollectionSkill, normalizeExtractedIsoDate } from '../server/skills/fieldCollectionSkill';

class OpenRouterAliasStubLLM extends EnterpriseLLMClient {
  public lastSchemaContract = '';

  public override getStatus(): LLMProviderStatus {
    return {
      provider: 'openai_compatible',
      model: 'stub/openrouter-model',
      configured: true,
      privateMode: false,
      message: 'stub openrouter',
    };
  }

  public override async generateJson<T>(options: LLMCallOptions): Promise<LLMCallResult<T>> {
    if (options.responseSchema) {
      this.lastSchemaContract = renderSchemaContract(options.responseSchema);
    }
    if (options.userPrompt.includes('仅含截止时间')) {
      return {
        model: 'stub/openrouter-model',
        provider: 'openai_compatible',
        latencyMs: 12,
        data: {
          intent: '商机审计日志证明补齐',
          confidence: 0.9,
          reasoning: '原文仅给出截止日期，未提及开始时间',
          suggested_action: '创建新任务',
          tasks: [
            {
              task_title: '出具审计日志留存 180 天证明',
              goal: '完成审计日志留存配置截图与导出样例交付',
              owner: '',
              start_date: '待定',
              due_date: '2026年12月20日',
              priority: 'P1',
              acceptance_criteria: '提供配置截图与抽样导出样例',
              source_excerpt: '需在 12 月 20 日前出具证明',
            },
          ],
        } as unknown as T,
      };
    }

    return {
      model: 'stub/openrouter-model',
      provider: 'openai_compatible',
      latencyMs: 15,
      data: {
        intent: '产研交付周会拆解',
        confidence: 0.94,
        reasoning: '会议纪要包含起止日期与明确责任人',
        suggested_action: '创建新任务',
        tasks: [
          {
            task_title: '完成工业 PDA 弱网图片压缩与断点续传上线',
            goal: '将车间弱网原图压缩至 400KB 以内并支持断点续传',
            owner: '陈墨（牵头）',
            start_date: '2026年12月8日',
            due_date: '2026/12/11 18:00',
            priority: 'P0',
            acceptance_criteria: '连续 48 小时拍照回传成功率 ≥ 99.5%',
            source_excerpt: '起止时间：2026-12-08 至 2026-12-11',
          },
        ],
      } as unknown as T,
    };
  }
}

describe('FieldCollectionSkill OpenRouter Schema & Date Normalization', () => {
  it('1. Normalizes valid date variants to YYYY-MM-DD and rejects placeholders Fail-Closed', () => {
    assert.equal(normalizeExtractedIsoDate('2026-12-08'), '2026-12-08');
    assert.equal(normalizeExtractedIsoDate('2026-12-8'), '2026-12-08');
    assert.equal(normalizeExtractedIsoDate('2026/12/08'), '2026-12-08');
    assert.equal(normalizeExtractedIsoDate('2026.12.8'), '2026-12-08');
    assert.equal(normalizeExtractedIsoDate('2026年12月8日'), '2026-12-08');
    assert.equal(normalizeExtractedIsoDate('2026-12-08T10:00:00Z'), '2026-12-08');
    assert.equal(normalizeExtractedIsoDate('2026-12-08 09:30'), '2026-12-08');
    assert.equal(normalizeExtractedIsoDate('待定'), '');
    assert.equal(normalizeExtractedIsoDate('TBD'), '');
    assert.equal(normalizeExtractedIsoDate('2026-02-30'), '');
    assert.equal(normalizeExtractedIsoDate(''), '');
  });

  it('2. Renders JSON schema contract for OpenAI-compatible/OpenRouter calls and extracts startDate/objective/owner accurately', async () => {
    const contract = renderSchemaContract({
      type: Type.OBJECT,
      properties: {
        tasks: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              startDate: { type: Type.STRING, description: 'YYYY-MM-DD' },
              objective: { type: Type.STRING },
            },
            required: ['startDate', 'objective'],
          },
        },
      },
      required: ['tasks'],
    });
    assert.ok(contract.includes('"startDate": string'));
    assert.ok(contract.includes('"objective": string'));

    const db = new HAFlowDatabase(':memory:');
    try {
      const security = new SecurityService(db);
      const llm = new OpenRouterAliasStubLLM();
      const skill = new FieldCollectionSkill(db, llm, security);

      const sigWithDates = skill.ingestSignal({
        sourceSystem: '会议纪要',
        title: '产研交付周会纪要',
        rawContent: '1. 【P0】完成工业 PDA 弱网图片压缩，责任人：陈墨（牵头），起止时间：2026-12-08 至 2026-12-11',
        actorId: 'usr-shen',
        actorName: '沈明哲',
      });
      const res1 = await skill.analyzeSignalWithLLM(sigWithDates.id, 'usr-shen', '沈明哲');
      assert.ok(llm.lastSchemaContract.includes('"startDate"'));
      assert.ok(llm.lastSchemaContract.includes('"objective"'));
      const d1 = res1.analysis.extractedDrafts[0];
      assert.equal(d1.title, '完成工业 PDA 弱网图片压缩与断点续传上线');
      assert.equal(d1.objective, '将车间弱网原图压缩至 400KB 以内并支持断点续传');
      assert.equal(d1.ownerId, 'usr-chen');
      assert.equal(d1.startDate, '2026-12-08');
      assert.equal(d1.dueDate, '2026-12-11');
      assert.ok(!d1.missingFields.includes('开始时间'));

      const sigMissingStart = skill.ingestSignal({
        sourceSystem: '企微',
        title: '仅含截止时间的商机合规需求',
        rawContent: '仅含截止时间：需在 2026-12-20 前出具审计日志证明。',
        actorId: 'usr-shen',
        actorName: '沈明哲',
      });
      const res2 = await skill.analyzeSignalWithLLM(sigMissingStart.id, 'usr-shen', '沈明哲');
      const d2 = res2.analysis.extractedDrafts[0];
      assert.equal(d2.startDate, '');
      assert.equal(d2.dueDate, '2026-12-20');
      assert.ok(d2.missingFields.includes('开始时间'));
    } finally {
      db.close();
    }
  });
});
