import express, { Router } from 'express';
import {
  KnowledgeBucket,
  KnowledgeProfileKind,
  KnowledgeRuleScenario,
  KnowledgeRuleSeverity,
  KnowledgeTemplateDocType,
  KnowledgeTemplateSlot,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import {
  KnowledgeHubService,
  normalizeAttributes,
  normalizeStringList,
  VALID_BUCKETS,
  VALID_PROFILE_KINDS,
  VALID_RULE_SCENARIOS,
  VALID_RULE_SEVERITIES,
  VALID_TEMPLATE_DOC_TYPES,
} from '../knowledge/knowledgeService';
import { SecurityService } from '../security/auditAndRbac';
import { parseUploadedDocument } from '../skills/documentParser';
import { handleRouteError } from './integrationAndAnalyticsRoutes';

function resolveUserScope(req: express.Request): {
  isEnterpriseScope: boolean;
  userDepartmentId: string;
} {
  const role = req.auth!.role;
  const user = req.auth!.user;
  return {
    isEnterpriseScope: role.dataScope === 'enterprise' || role.code === 'EXECUTIVE',
    userDepartmentId: user.departmentId,
  };
}

function validateDepartmentWriteScope(
  requestedDeptId: string | null,
  scope: { isEnterpriseScope: boolean; userDepartmentId: string }
): { ok: true; departmentId: string | null } | { ok: false; error: string } {
  if (!requestedDeptId) {
    return { ok: true, departmentId: scope.isEnterpriseScope ? null : scope.userDepartmentId };
  }
  if (!scope.isEnterpriseScope && requestedDeptId !== scope.userDepartmentId) {
    return { ok: false, error: '数据权限不足：仅可维护全企业公共或本部门归属的知识资产' };
  }
  return { ok: true, departmentId: requestedDeptId };
}

export function createKnowledgeHubRouter(params: {
  db: HAFlowDatabase;
  security: SecurityService;
  knowledge: KnowledgeHubService;
}): Router {
  const { security, knowledge } = params;
  const router = express.Router();

  // ---- Overview ----
  router.get('/knowledge/overview', security.requireAuth, (req, res) => {
    try {
      const scope = resolveUserScope(req);
      res.json(knowledge.getOverview(scope));
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ---- Bucketed Hybrid Search (Default: effective-only + alias expansion) ----
  router.get('/knowledge/search', security.requireAuth, (req, res) => {
    try {
      const scope = resolveUserScope(req);
      const q = String(req.query.q || '').trim();
      const rawBucket = String(req.query.bucket || '').trim();
      const bucket = VALID_BUCKETS.includes(rawBucket as KnowledgeBucket)
        ? (rawBucket as KnowledgeBucket)
        : undefined;
      const includeObsolete = String(req.query.includeObsolete || '') === 'true';

      res.json(
        knowledge.searchKnowledge({
          query: q,
          scope,
          bucket,
          includeObsolete,
        })
      );
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ==================== 1. BUSINESS PROFILES & ALIASES ====================

  router.get('/knowledge/profiles', security.requireAuth, (req, res) => {
    try {
      const scope = resolveUserScope(req);
      const rawKind = String(req.query.kind || '').trim();
      const kind = VALID_PROFILE_KINDS.includes(rawKind as KnowledgeProfileKind)
        ? (rawKind as KnowledgeProfileKind)
        : undefined;
      const includeInactive = String(req.query.includeInactive || '') === 'true';
      res.json({ profiles: knowledge.listProfiles(scope, { kind, includeInactive }) });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post('/knowledge/profiles/resolve-alias', security.requireAuth, (req, res) => {
    try {
      const scope = resolveUserScope(req);
      const text = String(req.body?.text || '').trim();
      if (!text) {
        res.status(400).json({ error: '请输入需要识别的客户、供应商、项目简称或编码' });
        return;
      }
      res.json(knowledge.resolveAlias(text, scope));
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post(
    '/knowledge/profiles',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const kind = String(req.body?.kind || '').trim() as KnowledgeProfileKind;
        const name = String(req.body?.name || '').trim();
        if (!VALID_PROFILE_KINDS.includes(kind)) {
          res.status(400).json({ error: `档案类型必须为：${VALID_PROFILE_KINDS.join(' / ')}` });
          return;
        }
        if (!name || name.length > 120) {
          res.status(400).json({ error: '请填写有效的对象名称（1~120 字）' });
          return;
        }
        const deptCheck = validateDepartmentWriteScope(
          req.body?.departmentId ? String(req.body.departmentId) : null,
          scope
        );
        if (!deptCheck.ok) {
          res.status(403).json({ error: deptCheck.error });
          return;
        }

        const created = knowledge.createProfile({
          kind,
          name,
          aliases: normalizeStringList(req.body?.aliases),
          summary: String(req.body?.summary || '').slice(0, 1000),
          attributes: normalizeAttributes(req.body?.attributes),
          pitfalls: String(req.body?.pitfalls || '').slice(0, 1000),
          departmentId: deptCheck.departmentId,
          createdBy: req.auth!.user.name,
        });

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务编辑',
          entityType: 'System',
          entityId: created.id,
          action: '新增企业业务档案卡',
          result: '成功',
          detail: `新增「${created.kind}」档案：${created.name}（别名 ${created.aliases.length} 个）`,
        });

        res.status(201).json(created);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/knowledge/profiles/import-csv',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const csvText = String(req.body?.csvText || '').trim();
        const rawKind = String(req.body?.defaultKind || '客户').trim() as KnowledgeProfileKind;
        const defaultKind = VALID_PROFILE_KINDS.includes(rawKind) ? rawKind : '客户';
        if (!csvText) {
          res.status(400).json({ error: '请粘贴或上传包含表头的 CSV 台账内容' });
          return;
        }
        const deptCheck = validateDepartmentWriteScope(
          req.body?.departmentId ? String(req.body.departmentId) : null,
          scope
        );
        if (!deptCheck.ok) {
          res.status(403).json({ error: deptCheck.error });
          return;
        }

        const result = knowledge.importProfilesFromCsv({
          csvText,
          defaultKind,
          departmentId: deptCheck.departmentId,
          createdBy: req.auth!.user.name,
        });

        if (result.imported.length === 0) {
          res.status(400).json({ error: '未解析到有效数据行，请确认首行为表头且至少包含 1 行记录' });
          return;
        }

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务编辑',
          entityType: 'System',
          entityId: 'CSV-IMPORT',
          action: '批量导入企业台账档案',
          result: '成功',
          detail: `导入「${defaultKind}」台账 ${result.imported.length} 条（跳过空行 ${result.skippedRows} 条）`,
        });

        res.status(201).json(result);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.patch(
    '/knowledge/profiles/:id',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const existing = knowledge.getProfileById(req.params.id);
        if (!existing) {
          res.status(404).json({ error: '未找到指定业务档案卡' });
          return;
        }
        if (existing.departmentId && !scope.isEnterpriseScope && existing.departmentId !== scope.userDepartmentId) {
          res.status(403).json({ error: '数据权限不足：无权修改跨部门档案卡' });
          return;
        }
        const status = req.body?.status;
        if (status !== undefined && status !== '现行有效' && status !== '已停用') {
          res.status(400).json({ error: '档案状态仅支持：现行有效 / 已停用' });
          return;
        }
        const updated = knowledge.updateProfile(existing.id, {
          kind: VALID_PROFILE_KINDS.includes(req.body?.kind) ? req.body.kind : undefined,
          name: typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name : undefined,
          aliases: req.body?.aliases !== undefined ? normalizeStringList(req.body.aliases) : undefined,
          summary: typeof req.body?.summary === 'string' ? req.body.summary : undefined,
          attributes: req.body?.attributes !== undefined ? normalizeAttributes(req.body.attributes) : undefined,
          pitfalls: typeof req.body?.pitfalls === 'string' ? req.body.pitfalls : undefined,
          status,
        });
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务编辑',
          entityType: 'System',
          entityId: existing.id,
          action: '更新企业业务档案卡',
          result: '成功',
          detail: `更新档案「${updated?.name || existing.name}」`,
        });
        res.json(updated);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.delete(
    '/knowledge/profiles/:id',
    security.requireAuth,
    security.requirePermission('project:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const existing = knowledge.getProfileById(req.params.id);
        if (!existing) {
          res.status(404).json({ error: '未找到指定业务档案卡' });
          return;
        }
        if (existing.departmentId && !scope.isEnterpriseScope && existing.departmentId !== scope.userDepartmentId) {
          res.status(403).json({ error: '数据权限不足：无权删除跨部门档案卡' });
          return;
        }
        knowledge.deleteProfile(existing.id);
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务编辑',
          entityType: 'System',
          entityId: existing.id,
          action: '删除企业业务档案卡',
          result: '成功',
          detail: `删除档案「${existing.name}」`,
        });
        res.json({ ok: true, id: existing.id });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  // ==================== 2. 4-BUCKET KNOWLEDGE DOCUMENTS ====================

  router.get('/knowledge/documents', security.requireAuth, (req, res) => {
    try {
      const scope = resolveUserScope(req);
      const rawBucket = String(req.query.bucket || '').trim();
      const bucket = VALID_BUCKETS.includes(rawBucket as KnowledgeBucket)
        ? (rawBucket as KnowledgeBucket)
        : undefined;
      const includeObsolete = String(req.query.includeObsolete || '') !== 'false';
      res.json({ documents: knowledge.listDocuments(scope, { bucket, includeObsolete }) });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post(
    '/knowledge/documents',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    async (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const bucket = String(req.body?.bucket || '').trim() as KnowledgeBucket;
        if (!VALID_BUCKETS.includes(bucket)) {
          res.status(400).json({ error: `所属业务桶必须为：${VALID_BUCKETS.join(' / ')}` });
          return;
        }
        const deptCheck = validateDepartmentWriteScope(
          req.body?.departmentId ? String(req.body.departmentId) : null,
          scope
        );
        if (!deptCheck.ok) {
          res.status(403).json({ error: deptCheck.error });
          return;
        }

        let fileName = String(req.body?.fileName || '').trim();
        let format = 'txt';
        let rawContent = String(req.body?.rawContent || '').trim();

        if (req.body?.fileBase64 && fileName) {
          const parsed = await parseUploadedDocument({
            fileName,
            fileBase64: String(req.body.fileBase64),
          });
          fileName = parsed.fileName;
          format = parsed.format;
          rawContent = parsed.text;
        } else if (fileName.toLowerCase().endsWith('.csv')) {
          format = 'csv';
        } else if (fileName.toLowerCase().endsWith('.md')) {
          format = 'md';
        }

        const title = String(req.body?.title || '').trim() || fileName.replace(/\.[^.]+$/, '');
        if (!title) {
          res.status(400).json({ error: '请填写文档标题或上传文件' });
          return;
        }
        if (!rawContent) {
          res.status(400).json({ error: '请粘贴正文内容或上传 .docx / .pdf / .txt / .md / .csv 文件' });
          return;
        }

        const created = knowledge.createDocument({
          bucket,
          title: title.slice(0, 160),
          version: String(req.body?.version || 'v1.0').slice(0, 32),
          status: req.body?.status === '已废止' ? '已废止' : '现行有效',
          departmentId: deptCheck.departmentId,
          fileName: fileName || `${title}.txt`,
          format,
          rawContent,
          tags: normalizeStringList(req.body?.tags),
          effectiveDate: String(req.body?.effectiveDate || '').slice(0, 16),
          createdBy: req.auth!.user.name,
        });

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务编辑',
          entityType: 'System',
          entityId: created.id,
          action: '入库企业知识文档',
          result: '成功',
          detail: `入库「${created.bucket}」文档《${created.title}》${created.version}（已切分为 ${created.chunks.length} 个条款/数据块）`,
        });

        res.status(201).json(created);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.patch(
    '/knowledge/documents/:id',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const existing = knowledge.getDocumentById(req.params.id);
        if (!existing) {
          res.status(404).json({ error: '未找到指定知识文档' });
          return;
        }
        if (existing.departmentId && !scope.isEnterpriseScope && existing.departmentId !== scope.userDepartmentId) {
          res.status(403).json({ error: '数据权限不足：无权修改跨部门知识文档' });
          return;
        }
        const status = req.body?.status;
        if (status !== undefined && status !== '现行有效' && status !== '已废止') {
          res.status(400).json({ error: '文档状态仅支持：现行有效 / 已废止' });
          return;
        }
        const updated = knowledge.updateDocument(existing.id, {
          bucket: VALID_BUCKETS.includes(req.body?.bucket) ? req.body.bucket : undefined,
          title: typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title : undefined,
          version: typeof req.body?.version === 'string' && req.body.version.trim() ? req.body.version : undefined,
          status,
          rawContent: typeof req.body?.rawContent === 'string' && req.body.rawContent.trim() ? req.body.rawContent : undefined,
          tags: req.body?.tags !== undefined ? normalizeStringList(req.body.tags) : undefined,
          effectiveDate: typeof req.body?.effectiveDate === 'string' ? req.body.effectiveDate : undefined,
        });
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务编辑',
          entityType: 'System',
          entityId: existing.id,
          action: status && status !== existing.status ? `变更知识文档版本状态为「${status}」` : '更新企业知识文档',
          result: '成功',
          detail: `文档《${updated?.title || existing.title}》状态：${updated?.status}`,
        });
        res.json(updated);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.delete(
    '/knowledge/documents/:id',
    security.requireAuth,
    security.requirePermission('project:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const existing = knowledge.getDocumentById(req.params.id);
        if (!existing) {
          res.status(404).json({ error: '未找到指定知识文档' });
          return;
        }
        if (existing.departmentId && !scope.isEnterpriseScope && existing.departmentId !== scope.userDepartmentId) {
          res.status(403).json({ error: '数据权限不足：无权删除跨部门知识文档' });
          return;
        }
        knowledge.deleteDocument(existing.id);
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务编辑',
          entityType: 'System',
          entityId: existing.id,
          action: '删除企业知识文档',
          result: '成功',
          detail: `删除文档《${existing.title}》`,
        });
        res.json({ ok: true, id: existing.id });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  // ==================== 3. REVIEW CHECKLIST RULES ====================

  router.get('/knowledge/rules', security.requireAuth, (req, res) => {
    try {
      const scope = resolveUserScope(req);
      const rawScenario = String(req.query.scenario || '').trim();
      const scenario = VALID_RULE_SCENARIOS.includes(rawScenario as KnowledgeRuleScenario)
        ? (rawScenario as KnowledgeRuleScenario)
        : undefined;
      const includeInactive = String(req.query.includeInactive || '') !== 'false';
      res.json({ rules: knowledge.listRules(scope, { scenario, includeInactive }) });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post(
    '/knowledge/rules',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const title = String(req.body?.title || '').trim();
        const scenario = String(req.body?.scenario || '').trim() as KnowledgeRuleScenario;
        const severity = String(req.body?.severity || '').trim() as KnowledgeRuleSeverity;
        const checkCriteria = String(req.body?.checkCriteria || '').trim();
        if (!title || !checkCriteria) {
          res.status(400).json({ error: '请填写规则名称与大白话审查要点' });
          return;
        }
        if (!VALID_RULE_SCENARIOS.includes(scenario)) {
          res.status(400).json({ error: `适用场景必须为：${VALID_RULE_SCENARIOS.join(' / ')}` });
          return;
        }
        if (!VALID_RULE_SEVERITIES.includes(severity)) {
          res.status(400).json({ error: `风险等级必须为：${VALID_RULE_SEVERITIES.join(' / ')}` });
          return;
        }
        const deptCheck = validateDepartmentWriteScope(
          req.body?.departmentId ? String(req.body.departmentId) : null,
          scope
        );
        if (!deptCheck.ok) {
          res.status(403).json({ error: deptCheck.error });
          return;
        }

        const created = knowledge.createRule({
          title: title.slice(0, 120),
          scenario,
          severity,
          checkCriteria: checkCriteria.slice(0, 1500),
          suggestedClause: String(req.body?.suggestedClause || '').slice(0, 1500),
          policyRef: String(req.body?.policyRef || '').slice(0, 200),
          sourceDocId: req.body?.sourceDocId ? String(req.body.sourceDocId) : null,
          status:
            req.body?.status === '草稿待审' || req.body?.status === '已停用'
              ? req.body.status
              : '已启用',
          departmentId: deptCheck.departmentId,
          createdBy: req.auth!.user.name,
        });

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务编辑',
          entityType: 'System',
          entityId: created.id,
          action: '新增自然语言审查规则',
          result: '成功',
          detail: `新增「${created.scenario} · ${created.severity}」规则：${created.title}`,
        });

        res.status(201).json(created);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post(
    '/knowledge/rules/distill-from-document',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    async (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const rawScenario = String(req.body?.scenario || '采购合同').trim() as KnowledgeRuleScenario;
        const scenario = VALID_RULE_SCENARIOS.includes(rawScenario) ? rawScenario : '采购合同';

        let sourceTitle = String(req.body?.sourceTitle || '').trim();
        let content = String(req.body?.content || '').trim();
        if (req.body?.fileBase64 && req.body?.fileName) {
          const parsed = await parseUploadedDocument({
            fileName: String(req.body.fileName),
            fileBase64: String(req.body.fileBase64),
          });
          sourceTitle = sourceTitle || parsed.fileName;
          content = parsed.text;
        }
        if (!content || content.length < 20) {
          res.status(400).json({ error: '请上传历史批注合同/制度文档，或粘贴至少 20 字的批注文本' });
          return;
        }

        const result = await knowledge.distillRulesFromText({
          sourceTitle: sourceTitle || '历史批注合同样本',
          content,
          scenario,
          departmentId: scope.isEnterpriseScope ? null : scope.userDepartmentId,
          createdBy: req.auth!.user.name,
        });

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: 'Agent执行',
          entityType: 'System',
          entityId: 'AI-DISTILL',
          action: '从历史批注文档反推审查规则草稿',
          result: '成功',
          detail: `基于「${sourceTitle || '历史批注样本'}」生成 ${result.createdRules.length} 条待审核规则草稿（模型：${result.model}）`,
        });

        res.status(201).json(result);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.patch(
    '/knowledge/rules/:id',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const existing = knowledge.getRuleById(req.params.id);
        if (!existing) {
          res.status(404).json({ error: '未找到指定审查规则' });
          return;
        }
        if (existing.departmentId && !scope.isEnterpriseScope && existing.departmentId !== scope.userDepartmentId) {
          res.status(403).json({ error: '数据权限不足：无权修改跨部门审查规则' });
          return;
        }
        const status = req.body?.status;
        if (status !== undefined && !['已启用', '草稿待审', '已停用'].includes(status)) {
          res.status(400).json({ error: '规则状态仅支持：已启用 / 草稿待审 / 已停用' });
          return;
        }
        const updated = knowledge.updateRule(existing.id, {
          title: typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title : undefined,
          scenario: VALID_RULE_SCENARIOS.includes(req.body?.scenario) ? req.body.scenario : undefined,
          severity: VALID_RULE_SEVERITIES.includes(req.body?.severity) ? req.body.severity : undefined,
          checkCriteria:
            typeof req.body?.checkCriteria === 'string' && req.body.checkCriteria.trim()
              ? req.body.checkCriteria
              : undefined,
          suggestedClause: typeof req.body?.suggestedClause === 'string' ? req.body.suggestedClause : undefined,
          policyRef: typeof req.body?.policyRef === 'string' ? req.body.policyRef : undefined,
          status,
        });
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务编辑',
          entityType: 'System',
          entityId: existing.id,
          action: '更新审查规则',
          result: '成功',
          detail: `更新规则「${updated?.title || existing.title}」状态：${updated?.status}`,
        });
        res.json(updated);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.delete(
    '/knowledge/rules/:id',
    security.requireAuth,
    security.requirePermission('project:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const existing = knowledge.getRuleById(req.params.id);
        if (!existing) {
          res.status(404).json({ error: '未找到指定审查规则' });
          return;
        }
        if (existing.departmentId && !scope.isEnterpriseScope && existing.departmentId !== scope.userDepartmentId) {
          res.status(403).json({ error: '数据权限不足：无权删除跨部门审查规则' });
          return;
        }
        knowledge.deleteRule(existing.id);
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务编辑',
          entityType: 'System',
          entityId: existing.id,
          action: '删除审查规则',
          result: '成功',
          detail: `删除规则「${existing.title}」`,
        });
        res.json({ ok: true, id: existing.id });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  // ==================== 4. DOCUMENT TEMPLATES & SLOT PREVIEW ====================

  router.get('/knowledge/templates', security.requireAuth, (req, res) => {
    try {
      const scope = resolveUserScope(req);
      const rawType = String(req.query.docType || '').trim();
      const docType = VALID_TEMPLATE_DOC_TYPES.includes(rawType as KnowledgeTemplateDocType)
        ? (rawType as KnowledgeTemplateDocType)
        : undefined;
      const includeObsolete = String(req.query.includeObsolete || '') !== 'false';
      res.json({ templates: knowledge.listTemplates(scope, { docType, includeObsolete }) });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post(
    '/knowledge/templates',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    async (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const name = String(req.body?.name || '').trim();
        const docType = String(req.body?.docType || '').trim() as KnowledgeTemplateDocType;
        if (!VALID_TEMPLATE_DOC_TYPES.includes(docType)) {
          res.status(400).json({ error: `模板类型必须为：${VALID_TEMPLATE_DOC_TYPES.join(' / ')}` });
          return;
        }

        let skeletonContent = String(req.body?.skeletonContent || '').trim();
        if (req.body?.fileBase64 && req.body?.fileName) {
          const parsed = await parseUploadedDocument({
            fileName: String(req.body.fileName),
            fileBase64: String(req.body.fileBase64),
          });
          skeletonContent = parsed.text;
        }
        if (!name || !skeletonContent) {
          res.status(400).json({ error: '请填写模板名称并提供模板骨架正文（或上传 Word/文本模板）' });
          return;
        }

        const deptCheck = validateDepartmentWriteScope(
          req.body?.departmentId ? String(req.body.departmentId) : null,
          scope
        );
        if (!deptCheck.ok) {
          res.status(403).json({ error: deptCheck.error });
          return;
        }

        const rawSlots = Array.isArray(req.body?.slots) ? (req.body.slots as KnowledgeTemplateSlot[]) : [];
        let normalizedSlots: KnowledgeTemplateSlot[] = rawSlots
          .filter((s) => s && typeof s.key === 'string' && s.key.trim())
          .map((s) => ({
            key: s.key.trim(),
            label: (s.label || s.key).trim(),
            sourceType: ['fact_profile', 'knowledge_bucket', 'llm_generate', 'manual_input'].includes(s.sourceType)
              ? s.sourceType
              : 'llm_generate',
            profileKind: VALID_PROFILE_KINDS.includes(s.profileKind as KnowledgeProfileKind)
              ? s.profileKind
              : undefined,
            bucket: VALID_BUCKETS.includes(s.bucket as KnowledgeBucket) ? s.bucket : undefined,
            queryHint: typeof s.queryHint === 'string' ? s.queryHint.trim() : undefined,
            instruction: String(s.instruction || '').trim() || '按企业标准规范填充',
          }));

        // Auto-discover {{slot}} placeholders if caller didn't pass explicit slot definitions
        if (normalizedSlots.length === 0) {
          const discovered = Array.from(new Set(Array.from(skeletonContent.matchAll(/\{\{([^{}]+)\}\}/g), (m) => m[1].trim())));
          normalizedSlots = discovered.map((key) => ({
            key,
            label: key,
            sourceType: /业绩|资质|客户|供应商|合同/.test(key) ? 'fact_profile' : 'llm_generate',
            profileKind: /资质|业绩/.test(key) ? '公司家底' : /客户/.test(key) ? '客户' : /供应商/.test(key) ? '供应商' : undefined,
            instruction: `自动识别内容槽位「${key}」`,
          }));
        }

        const created = knowledge.createTemplate({
          name: name.slice(0, 140),
          docType,
          description: String(req.body?.description || '').slice(0, 600),
          skeletonContent,
          slots: normalizedSlots,
          version: String(req.body?.version || 'v1.0').slice(0, 32),
          departmentId: deptCheck.departmentId,
          createdBy: req.auth!.user.name,
        });

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务编辑',
          entityType: 'System',
          entityId: created.id,
          action: '新增标准文书模板',
          result: '成功',
          detail: `新增「${created.docType}」模板《${created.name}》（含 ${created.slots.length} 个填槽位）`,
        });

        res.status(201).json(created);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.patch(
    '/knowledge/templates/:id',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const existing = knowledge.getTemplateById(req.params.id);
        if (!existing) {
          res.status(404).json({ error: '未找到指定文书模板' });
          return;
        }
        if (existing.departmentId && !scope.isEnterpriseScope && existing.departmentId !== scope.userDepartmentId) {
          res.status(403).json({ error: '数据权限不足：无权修改跨部门文书模板' });
          return;
        }
        const status = req.body?.status;
        if (status !== undefined && status !== '现行有效' && status !== '已废止') {
          res.status(400).json({ error: '模板状态仅支持：现行有效 / 已废止' });
          return;
        }
        const updated = knowledge.updateTemplate(existing.id, {
          name: typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name : undefined,
          docType: VALID_TEMPLATE_DOC_TYPES.includes(req.body?.docType) ? req.body.docType : undefined,
          description: typeof req.body?.description === 'string' ? req.body.description : undefined,
          skeletonContent:
            typeof req.body?.skeletonContent === 'string' && req.body.skeletonContent.trim()
              ? req.body.skeletonContent
              : undefined,
          slots: Array.isArray(req.body?.slots) ? (req.body.slots as KnowledgeTemplateSlot[]) : undefined,
          version: typeof req.body?.version === 'string' ? req.body.version : undefined,
          status,
        });
        res.json(updated);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.post('/knowledge/templates/:id/preview-slots', security.requireAuth, (req, res) => {
    try {
      const scope = resolveUserScope(req);
      const template = knowledge.getTemplateById(req.params.id);
      if (!template) {
        res.status(404).json({ error: '未找到指定文书模板' });
        return;
      }
      if (template.departmentId && !scope.isEnterpriseScope && template.departmentId !== scope.userDepartmentId) {
        res.status(403).json({ error: '数据权限不足：无权预览跨部门模板' });
        return;
      }
      const preview = knowledge.previewTemplateSlots({
        template,
        scope,
        projectTitle: typeof req.body?.projectTitle === 'string' ? req.body.projectTitle : undefined,
        targetProfileId: typeof req.body?.targetProfileId === 'string' ? req.body.targetProfileId : undefined,
      });
      res.json(preview);
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.delete(
    '/knowledge/templates/:id',
    security.requireAuth,
    security.requirePermission('project:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const existing = knowledge.getTemplateById(req.params.id);
        if (!existing) {
          res.status(404).json({ error: '未找到指定文书模板' });
          return;
        }
        if (existing.departmentId && !scope.isEnterpriseScope && existing.departmentId !== scope.userDepartmentId) {
          res.status(403).json({ error: '数据权限不足：无权删除跨部门模板' });
          return;
        }
        knowledge.deleteTemplate(existing.id);
        res.json({ ok: true, id: existing.id });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  return router;
}
