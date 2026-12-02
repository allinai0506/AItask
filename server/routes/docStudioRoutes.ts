import express, { Router } from 'express';
import {
  DocDraftStatus,
  DocFindingDisposition,
  Evidence,
  KnowledgeRuleScenario,
  Priority,
  WorkItem,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import {
  DocStudioService,
  VALID_DISPOSITIONS,
  VALID_DRAFT_STATUSES,
} from '../docstudio/docStudioService';
import { VALID_RULE_SCENARIOS } from '../knowledge/knowledgeService';
import { SecurityService } from '../security/auditAndRbac';
import { parseUploadedDocument } from '../skills/documentParser';
import { validateSevenElements } from '../skills/sevenElements';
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
    return { ok: false, error: '数据权限不足：仅可操作全企业公共或本部门归属的文书与审查记录' };
  }
  return { ok: true, departmentId: requestedDeptId };
}

export function createDocStudioRouter(params: {
  db: HAFlowDatabase;
  security: SecurityService;
  docStudio: DocStudioService;
}): Router {
  const { db, security, docStudio } = params;
  const router = express.Router();

  // ---- Overview ----
  router.get('/doc-studio/overview', security.requireAuth, (req, res) => {
    try {
      const scope = resolveUserScope(req);
      res.json(docStudio.getOverview(scope));
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  // ==================== 1. COMPLIANCE REVIEWS ====================

  router.get('/doc-studio/reviews', security.requireAuth, (req, res) => {
    try {
      const scope = resolveUserScope(req);
      const rawScenario = String(req.query.scenario || '').trim();
      const scenario = VALID_RULE_SCENARIOS.includes(rawScenario as KnowledgeRuleScenario)
        ? (rawScenario as KnowledgeRuleScenario)
        : undefined;
      res.json({ reviews: docStudio.listReviews(scope, { scenario }) });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post(
    '/doc-studio/reviews/run',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    async (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const scenario = String(req.body?.scenario || '采购合同').trim() as KnowledgeRuleScenario;
        if (!VALID_RULE_SCENARIOS.includes(scenario)) {
          res.status(400).json({ error: `审查场景必须为：${VALID_RULE_SCENARIOS.join(' / ')}` });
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
        let sourceText = String(req.body?.sourceText || '').trim();

        if (req.body?.fileBase64 && fileName) {
          const parsed = await parseUploadedDocument({
            fileName,
            fileBase64: String(req.body.fileBase64),
          });
          fileName = parsed.fileName;
          sourceText = parsed.text;
        }

        if (!sourceText || sourceText.length < 20) {
          res.status(400).json({ error: '请上传合同/标书文档（.docx/.pdf/.txt），或粘贴至少 20 字正文内容' });
          return;
        }

        const title =
          String(req.body?.title || '').trim() ||
          (fileName ? fileName.replace(/\.[^.]+$/, '') : `${scenario}合规审查`);

        const review = await docStudio.runComplianceReview({
          title,
          scenario,
          fileName: fileName || `${title}.txt`,
          sourceText,
          scope,
          departmentId: deptCheck.departmentId,
          createdBy: req.auth!.user.name,
        });

        // If review was launched from a generated draft, link them together cleanly
        const sourceDraftId = typeof req.body?.sourceDraftId === 'string' ? req.body.sourceDraftId.trim() : '';
        if (sourceDraftId) {
          const draft = docStudio.getDraftById(sourceDraftId);
          if (draft && (!draft.departmentId || scope.isEnterpriseScope || draft.departmentId === scope.userDepartmentId)) {
            docStudio.updateDraft(draft.id, { status: '已送审', linkedReviewId: review.id });
          }
        }

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: 'Agent执行',
          entityType: 'System',
          entityId: review.id,
          action: '执行智能合规审查',
          result: '成功',
          detail: `对《${review.title}》（${review.scenario}）执行合规审查，结论：${review.riskLevel}，检出 ${review.findings.length} 项风险点（模型：${review.llmModel}）`,
        });

        res.status(201).json(review);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.patch(
    '/doc-studio/reviews/:id/findings/:findingId',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const existing = docStudio.getReviewById(req.params.id);
        if (!existing) {
          res.status(404).json({ error: '未找到指定合规审查记录' });
          return;
        }
        if (existing.departmentId && !scope.isEnterpriseScope && existing.departmentId !== scope.userDepartmentId) {
          res.status(403).json({ error: '数据权限不足：无权修改跨部门合规审查批注' });
          return;
        }
        const disposition = String(req.body?.disposition || '').trim() as DocFindingDisposition;
        if (!VALID_DISPOSITIONS.includes(disposition)) {
          res.status(400).json({ error: `处置状态仅支持：${VALID_DISPOSITIONS.join(' / ')}` });
          return;
        }
        const updated = docStudio.updateFindingDisposition(existing.id, req.params.findingId, disposition);
        if (!updated) {
          res.status(404).json({ error: '未找到指定风险条款条目' });
          return;
        }

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '审批验收',
          entityType: 'System',
          entityId: existing.id,
          action: '更新合规审查条款处置状态',
          result: '成功',
          detail: `将《${existing.title}》条款处置状态标记为「${disposition}」`,
        });

        res.json(updated);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  /**
   * Converts a compliance review's pending risks into a follow-up WorkItem.
   * Strictly enforces the Seven Elements Gate (`server/skills/sevenElements.ts`):
   * - Never fabricates missing owner/startDate/dueDate/projectId
   * - If any of the 7 elements are missing, persists as status = '待确认' draft for human confirmation.
   */
  router.post(
    '/doc-studio/reviews/:id/create-todo',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const review = docStudio.getReviewById(req.params.id);
        if (!review) {
          res.status(404).json({ error: '未找到指定合规审查记录' });
          return;
        }
        if (review.departmentId && !scope.isEnterpriseScope && review.departmentId !== scope.userDepartmentId) {
          res.status(403).json({ error: '数据权限不足：无权为跨部门审查报告发起整改待办' });
          return;
        }

        const pendingFindings = review.findings.filter((f) => f.disposition === '待处理');
        const targetFindings = pendingFindings.length > 0 ? pendingFindings : review.findings;
        const findingsBullet = targetFindings
          .slice(0, 6)
          .map((f, i) => `${i + 1}. [${f.severity}] ${f.ruleTitle}：${f.riskAnalysis}`)
          .join('\n');

        const title = String(req.body?.title || `合规整改：《${review.title}》风险条款修订`).trim().slice(0, 120);
        const objective = String(
          req.body?.objective ||
            `完成《${review.title}》（${review.scenario}）检出的 ${targetFindings.length} 项合规风险条款修订并复核通过`
        ).trim();
        const ownerId = typeof req.body?.ownerId === 'string' ? req.body.ownerId.trim() : '';
        const startDate = typeof req.body?.startDate === 'string' ? req.body.startDate.trim() : '';
        const dueDate = typeof req.body?.dueDate === 'string' ? req.body.dueDate.trim() : '';
        const rawPriority = typeof req.body?.priority === 'string' ? req.body.priority.trim() : '';
        const priority: Priority = ['P0', 'P1', 'P2'].includes(rawPriority)
          ? (rawPriority as Priority)
          : review.riskLevel === '高风险'
            ? 'P0'
            : 'P1';
        const acceptanceCriteria = String(
          req.body?.acceptanceCriteria ||
            `全部红线必拦与高风险项均已按标准条款完成修订，并经法务或责任领导复核通过。`
        ).trim();
        const projectId = typeof req.body?.projectId === 'string' && req.body.projectId.trim()
          ? req.body.projectId.trim()
          : null;

        const users = db.getUsers();
        const projects = db.getProjects();
        const check = validateSevenElements(
          {
            objective,
            ownerId,
            startDate,
            dueDate,
            priority,
            acceptanceCriteria,
            projectId,
          },
          { users, projects }
        );

        const validOwner = users.find((u) => u.id === ownerId && u.active);
        const validProject = projects.find((p) => p.id === projectId);
        const finalStatus = check.valid ? '待开始' : '待确认';
        const ts = nowTimestamp();
        const wiId = `WI-REV-${Date.now().toString().slice(-6)}`;
        const evId = `EV-REV-${Date.now().toString().slice(-6)}`;

        const workItem: WorkItem = {
          id: wiId,
          title,
          description: `由「智能合规审查与文书工作台」发起的合规整改任务。\n\n审查结论：${review.riskLevel}\n${review.summary}\n\n待整改风险点：\n${findingsBullet || '无具体条目'}`,
          sourceSystem: '人工',
          sourceExternalId: review.id,
          objective,
          ownerId: validOwner ? validOwner.id : '',
          assigneeType: 'human',
          assigneeId: validOwner ? validOwner.id : '',
          departmentId: review.departmentId || req.auth!.user.departmentId,
          startDate,
          dueDate,
          priority,
          acceptanceCriteria,
          projectId: validProject ? validProject.id : null,
          status: finalStatus,
          complexity: priority === 'P0' ? '高' : '中',
          effortPoints: priority === 'P0' ? 5 : 3,
          businessValueCategory: '合规风控',
          subtasks: [],
          comments: [],
          attachments: [],
          evidenceIds: [evId],
          lastUpdatedAt: ts,
        };

        const evidence: Evidence = {
          id: evId,
          type: 'AI验收辅审报告',
          title: `合规审查报告留档：${review.title}`,
          summary: `${review.riskLevel} · 检出 ${review.findings.length} 项风险点`,
          sourceSystem: '人工',
          sourceExternalId: review.id,
          createdAt: ts,
          createdBy: req.auth!.user.name,
          relatedWorkItemId: wiId,
          relatedProjectId: workItem.projectId || undefined,
        };

        db.upsertWorkItem(workItem);
        db.upsertEvidence(evidence);
        const updatedReview = docStudio.linkWorkItemToReview(review.id, wiId);

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务创建',
          entityType: 'WorkItem',
          entityId: wiId,
          action: check.valid ? '合规审查转正式整改任务' : '合规审查暂存「待确认」整改任务',
          result: '成功',
          detail: check.valid
            ? `由合规审查《${review.title}》创建正式整改任务 ${wiId}`
            : `由合规审查《${review.title}》暂存待确认任务 ${wiId}（待补齐七要素：${check.missingFields.join('、')}）`,
        });

        res.status(201).json({
          workItem,
          review: updatedReview,
          sevenElementsComplete: check.valid,
          missingFields: check.missingFields,
        });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.delete(
    '/doc-studio/reviews/:id',
    security.requireAuth,
    security.requirePermission('project:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const existing = docStudio.getReviewById(req.params.id);
        if (!existing) {
          res.status(404).json({ error: '未找到指定合规审查记录' });
          return;
        }
        if (existing.departmentId && !scope.isEnterpriseScope && existing.departmentId !== scope.userDepartmentId) {
          res.status(403).json({ error: '数据权限不足：无权删除跨部门合规审查记录' });
          return;
        }
        docStudio.deleteReview(existing.id);
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务编辑',
          entityType: 'System',
          entityId: existing.id,
          action: '删除合规审查记录',
          result: '成功',
          detail: `删除合规审查记录《${existing.title}》`,
        });
        res.json({ ok: true, id: existing.id });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  // ==================== 2. GENERATED DOCUMENT DRAFTS ====================

  router.get('/doc-studio/drafts', security.requireAuth, (req, res) => {
    try {
      const scope = resolveUserScope(req);
      const docType = typeof req.query.docType === 'string' && req.query.docType.trim()
        ? req.query.docType.trim()
        : undefined;
      res.json({ drafts: docStudio.listDrafts(scope, { docType }) });
    } catch (err) {
      handleRouteError(err, res);
    }
  });

  router.post(
    '/doc-studio/drafts/generate',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    async (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const templateId = String(req.body?.templateId || '').trim();
        const projectTitle = String(req.body?.projectTitle || '').trim();
        if (!templateId) {
          res.status(400).json({ error: '请选择一套现行有效的标准文书模板' });
          return;
        }
        if (!projectTitle) {
          res.status(400).json({ error: '请填写本次项目或文书名称' });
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

        let requirementsText = String(req.body?.requirementsText || '').trim();
        if (req.body?.requirementsFileBase64 && req.body?.requirementsFileName) {
          const parsed = await parseUploadedDocument({
            fileName: String(req.body.requirementsFileName),
            fileBase64: String(req.body.requirementsFileBase64),
          });
          requirementsText = `${requirementsText ? `${requirementsText}\n\n` : ''}${parsed.text}`;
        }

        const mode = req.body?.mode === 'ai_assisted' ? 'ai_assisted' : 'zero_hallucination_only';

        const draft = await docStudio.generateDraft({
          templateId,
          title: typeof req.body?.title === 'string' ? req.body.title : undefined,
          projectTitle,
          targetProfileId:
            typeof req.body?.targetProfileId === 'string' && req.body.targetProfileId.trim()
              ? req.body.targetProfileId.trim()
              : undefined,
          requirementsText,
          mode,
          scope,
          departmentId: deptCheck.departmentId,
          createdBy: req.auth!.user.name,
        });

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: mode === 'ai_assisted' ? 'Agent执行' : '任务编辑',
          entityType: 'System',
          entityId: draft.id,
          action: mode === 'ai_assisted' ? '生成智能起草文书底稿' : '生成零幻觉直填文书底稿',
          result: '成功',
          detail: `基于模板《${draft.templateName}》生成文书《${draft.title}》（模式：${mode === 'ai_assisted' ? `AI定向起草/${draft.llmModel || '无AI槽位'}` : '零幻觉台账直填'}）`,
        });

        res.status(201).json(draft);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.patch(
    '/doc-studio/drafts/:id',
    security.requireAuth,
    security.requirePermission('workitem:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const existing = docStudio.getDraftById(req.params.id);
        if (!existing) {
          res.status(404).json({ error: '未找到指定文书底稿' });
          return;
        }
        if (existing.departmentId && !scope.isEnterpriseScope && existing.departmentId !== scope.userDepartmentId) {
          res.status(403).json({ error: '数据权限不足：无权编辑跨部门文书底稿' });
          return;
        }
        const status = req.body?.status;
        if (status !== undefined && !VALID_DRAFT_STATUSES.includes(status as DocDraftStatus)) {
          res.status(400).json({ error: `文书状态仅支持：${VALID_DRAFT_STATUSES.join(' / ')}` });
          return;
        }
        const updated = docStudio.updateDraft(existing.id, {
          title: typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title : undefined,
          renderedContent:
            typeof req.body?.renderedContent === 'string' ? req.body.renderedContent : undefined,
          status: status as DocDraftStatus | undefined,
        });

        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务编辑',
          entityType: 'System',
          entityId: existing.id,
          action: '保存文书底稿修订',
          result: '成功',
          detail: `保存文书《${updated?.title || existing.title}》（状态：${updated?.status}）`,
        });

        res.json(updated);
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  router.delete(
    '/doc-studio/drafts/:id',
    security.requireAuth,
    security.requirePermission('project:write'),
    (req, res) => {
      try {
        const scope = resolveUserScope(req);
        const existing = docStudio.getDraftById(req.params.id);
        if (!existing) {
          res.status(404).json({ error: '未找到指定文书底稿' });
          return;
        }
        if (existing.departmentId && !scope.isEnterpriseScope && existing.departmentId !== scope.userDepartmentId) {
          res.status(403).json({ error: '数据权限不足：无权删除跨部门文书底稿' });
          return;
        }
        docStudio.deleteDraft(existing.id);
        security.recordAudit({
          actorType: 'human',
          actorId: req.auth!.user.id,
          actorName: req.auth!.user.name,
          category: '任务编辑',
          entityType: 'System',
          entityId: existing.id,
          action: '删除文书底稿',
          result: '成功',
          detail: `删除文书底稿《${existing.title}》`,
        });
        res.json({ ok: true, id: existing.id });
      } catch (err) {
        handleRouteError(err, res);
      }
    }
  );

  return router;
}
