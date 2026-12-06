import express, { Router } from 'express';
import {
  AbacPolicy,
  AbacPolicyConditions,
  AccessReviewItem,
  AccessReviewScopeType,
  ConfidentialityLevel,
  DelegatedSubAdmin,
  PermissionChangeRequest,
  PermissionChangeRequestType,
  PermissionChangeRiskLevel,
  ResourceAccessRule,
  ResourceAclAccessLevel,
  ResourceAclEffect,
  ResourceAclResourceType,
  ResourceAclSubjectType,
  RoleDataScope,
  SodConflictRule,
  SodRuleType,
  UserRoleGrant,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import {
  ALL_PERMISSION_ACTIONS,
  DATA_SCOPE_LABELS,
  PermissionAction,
  SecurityService,
} from '../security/auditAndRbac';
import { auditHuman, wrap } from './integrationAndAnalyticsRoutes';

const VALID_PERM_SET = new Set<string>(ALL_PERMISSION_ACTIONS);
const VALID_RESOURCE_TYPES: ResourceAclResourceType[] = ['workitem', 'project', 'knowledge_doc'];
const VALID_ABAC_RESOURCE_TYPES: Array<ResourceAclResourceType | 'all'> = ['workitem', 'project', 'knowledge_doc', 'all'];
const VALID_CLEARANCES: ConfidentialityLevel[] = ['public', 'confidential', 'top_secret'];

function sanitizeAbacConditions(raw: unknown): AbacPolicyConditions {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const strArr = (v: unknown) =>
    Array.isArray(v)
      ? Array.from(new Set(v.map((x) => String(x || '').trim()).filter(Boolean))).slice(0, 30)
      : undefined;
  const userDepartmentIds = strArr(obj.userDepartmentIds);
  const userRoleCodes = strArr(obj.userRoleCodes);
  const userSkillsAny = strArr(obj.userSkillsAny);
  const resourceDepartmentIds = strArr(obj.resourceDepartmentIds);
  const resourcePrioritiesIn = strArr(obj.resourcePrioritiesIn);
  const resourceTagsAny = strArr(obj.resourceTagsAny);
  const resourceConfidentialityIn = Array.isArray(obj.resourceConfidentialityIn)
    ? Array.from(
        new Set(
          obj.resourceConfidentialityIn.filter((c): c is ConfidentialityLevel =>
            VALID_CLEARANCES.includes(c as ConfidentialityLevel)
          )
        )
      )
    : undefined;
  const minClearance = VALID_CLEARANCES.includes(obj.minClearance as ConfidentialityLevel)
    ? (obj.minClearance as ConfidentialityLevel)
    : undefined;
  const accessModes = Array.isArray(obj.accessModes)
    ? Array.from(new Set(obj.accessModes.filter((m): m is 'read' | 'write' => m === 'read' || m === 'write')))
    : undefined;

  return {
    ...(userDepartmentIds && userDepartmentIds.length > 0 ? { userDepartmentIds } : {}),
    ...(obj.includeSubDepartments ? { includeSubDepartments: true } : {}),
    ...(userRoleCodes && userRoleCodes.length > 0 ? { userRoleCodes } : {}),
    ...(userSkillsAny && userSkillsAny.length > 0 ? { userSkillsAny } : {}),
    ...(minClearance ? { minClearance } : {}),
    ...(resourceConfidentialityIn && resourceConfidentialityIn.length > 0 ? { resourceConfidentialityIn } : {}),
    ...(resourceDepartmentIds && resourceDepartmentIds.length > 0 ? { resourceDepartmentIds } : {}),
    ...(resourcePrioritiesIn && resourcePrioritiesIn.length > 0 ? { resourcePrioritiesIn } : {}),
    ...(resourceTagsAny && resourceTagsAny.length > 0 ? { resourceTagsAny } : {}),
    ...(accessModes && accessModes.length > 0 ? { accessModes } : {}),
  };
}

function hasAnyAbacPredicate(c: AbacPolicyConditions): boolean {
  return Boolean(
    (c.userDepartmentIds && c.userDepartmentIds.length > 0) ||
    (c.userRoleCodes && c.userRoleCodes.length > 0) ||
    (c.userSkillsAny && c.userSkillsAny.length > 0) ||
    c.minClearance ||
    (c.resourceConfidentialityIn && c.resourceConfidentialityIn.length > 0) ||
    (c.resourceDepartmentIds && c.resourceDepartmentIds.length > 0) ||
    (c.resourcePrioritiesIn && c.resourcePrioritiesIn.length > 0) ||
    (c.resourceTagsAny && c.resourceTagsAny.length > 0)
  );
}

export function createRbacGovernanceRouter(params: {
  db: HAFlowDatabase;
  security: SecurityService;
  countPermanentActiveExecUsers: (excludeUserId?: string) => number;
}): Router {
  const { db, security, countPermanentActiveExecUsers } = params;
  const router = express.Router();
  const auth = security.requireAuth;
  const roleAdmin = security.requirePermission('role:manage');

  // Helper to resolve resource metadata & verify caller can manage its ACL
  const resolveResourceMeta = (resourceType: ResourceAclResourceType, resourceId: string) => {
    if (resourceType === 'workitem') {
      const wi = db.getWorkItems().find((w) => w.id === resourceId);
      if (!wi) return null;
      return {
        id: wi.id,
        label: wi.title,
        departmentId: wi.departmentId,
        confidentialityLevel: (wi.confidentialityLevel || 'public') as ConfidentialityLevel,
        canManage: (ctx: Express.Request['auth']) =>
          Boolean(ctx && (security.hasPermission(ctx, 'role:manage') || security.canManageDepartment(ctx, wi.departmentId) || wi.ownerId === ctx.user.id)),
      };
    }
    if (resourceType === 'project') {
      const prj = db.getProjects().find((p) => p.id === resourceId);
      if (!prj) return null;
      return {
        id: prj.id,
        label: prj.name,
        departmentId: prj.departmentId,
        confidentialityLevel: (prj.confidentialityLevel || 'public') as ConfidentialityLevel,
        canManage: (ctx: Express.Request['auth']) =>
          Boolean(ctx && (security.hasPermission(ctx, 'role:manage') || security.canManageProject(ctx, prj))),
      };
    }
    const docRow = db.db
      .prepare('SELECT id, title, department_id FROM knowledge_documents WHERE id = ?')
      .get(resourceId) as { id: string; title: string; department_id: string | null } | undefined;
    if (!docRow) return null;
    return {
      id: docRow.id,
      label: docRow.title,
      departmentId: docRow.department_id,
      confidentialityLevel: 'public' as ConfidentialityLevel,
      canManage: (ctx: Express.Request['auth']) =>
        Boolean(
          ctx &&
          (security.hasPermission(ctx, 'role:manage') ||
            !docRow.department_id ||
            security.canManageDepartment(ctx, docRow.department_id))
        ),
    };
  };

  // ==================== 1. SUBSIDIARY / SCOPED DELEGATED SUB-ADMINS ====================
  router.get('/rbac/sub-admins', auth, wrap((req, res) => {
    const canViewAll =
      security.hasPermission(req.auth!, 'role:manage') ||
      security.hasPermission(req.auth!, 'org:manage') ||
      security.hasPermission(req.auth!, 'audit:read');
    const list = canViewAll ? db.getSubAdmins() : db.getSubAdmins({ userId: req.auth!.user.id });
    const usersMap = new Map(db.getUsers().map((u) => [u.id, u]));
    const deptsMap = new Map(db.getDepartments().map((d) => [d.id, d]));
    const rolesMap = new Map(db.getRoles().map((r) => [r.id, r]));

    const hydrated = list.map((s) => {
      const user = usersMap.get(s.userId);
      const expandedDeptIds = Array.from(
        new Set(s.scopeRootDepartmentIds.flatMap((rid) => db.getDepartmentDescendantIds(rid)))
      );
      return {
        ...s,
        userName: user?.name || s.userId,
        userTitle: user?.title || '',
        userDepartmentName: (user && deptsMap.get(user.departmentId)?.name) || '',
        scopeRootDepartmentNames: s.scopeRootDepartmentIds.map((id) => deptsMap.get(id)?.name || id),
        expandedDepartmentCount: expandedDeptIds.length,
        allowedRoleNames: s.allowedRoleIds.map((id) => rolesMap.get(id)?.name || id),
      };
    });
    res.json({ subAdmins: hydrated });
  }));

  router.post('/rbac/sub-admins', auth, roleAdmin, wrap((req, res) => {
    const userId = String(req.body?.userId || '').trim();
    const rawRoots = Array.isArray(req.body?.scopeRootDepartmentIds)
      ? Array.from(new Set((req.body.scopeRootDepartmentIds as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)))
      : [];
    const canManageDepartments = req.body?.canManageDepartments !== false;
    const canManageUsers = req.body?.canManageUsers !== false;
    const canAssignRoles = req.body?.canAssignRoles !== false;
    const allowedRoleIds = Array.isArray(req.body?.allowedRoleIds)
      ? Array.from(new Set((req.body.allowedRoleIds as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)))
      : [];
    const maxAssignableClearance: 'public' | 'confidential' =
      req.body?.maxAssignableClearance === 'public' ? 'public' : 'confidential';
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 200) : '';

    const targetUser = db.getUsers().find((u) => u.id === userId);
    if (!targetUser || !targetUser.active) {
      res.status(400).json({ error: '目标成员不存在或已停用，无法委派为分级子管理员' });
      return;
    }
    if (rawRoots.length === 0) {
      res.status(400).json({ error: '请至少指定一个子公司或根部门作为分级管辖边界' });
      return;
    }
    const validDeptIds = new Set(db.getDepartments().map((d) => d.id));
    const invalidDept = rawRoots.find((id) => !validDeptIds.has(id));
    if (invalidDept) {
      res.status(400).json({ error: `指定的管辖部门节点不存在：${invalidDept}` });
      return;
    }
    if (!canManageDepartments && !canManageUsers && !canAssignRoles) {
      res.status(400).json({ error: '请至少勾选一项子管理员管辖能力（部门/成员/角色授权）' });
      return;
    }

    // Validate allowedRoleIds cannot include privileged global roles
    if (allowedRoleIds.length > 0) {
      const rolesMap = new Map(db.getRoles().map((r) => [r.id, r]));
      for (const rid of allowedRoleIds) {
        const r = rolesMap.get(rid);
        if (!r) {
          res.status(400).json({ error: `可授角色白名单中的角色不存在：${rid}` });
          return;
        }
        const perms = security.resolvePermissionsForRole(r);
        if (
          r.code === 'EXECUTIVE' ||
          security.resolveDataScopeForRole(r) === 'enterprise' ||
          perms.some((p) => p === 'org:manage' || p === 'role:manage' || p === 'audit:read')
        ) {
          res.status(400).json({
            error: `分级子管理员禁止被授权分配全局高危角色「${r.name}」（防止子公司管理员横向或纵向提权）`,
          });
          return;
        }
      }
    }

    const record: DelegatedSubAdmin = {
      id: `subadm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      userId: targetUser.id,
      scopeRootDepartmentIds: rawRoots,
      canManageDepartments,
      canManageUsers,
      canAssignRoles,
      allowedRoleIds,
      maxAssignableClearance,
      status: 'active',
      notes,
      grantedBy: req.auth!.user.id,
      createdAt: new Date().toISOString(),
      revokedBy: null,
      revokedAt: null,
    };
    const saved = db.createSubAdmin(record);
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      saved.id,
      '委派子公司分级子管理员',
      `${req.auth!.user.name} 委派 ${targetUser.name} 为分级子管理员：管辖根部门=[${rawRoots.join(',')}]，可授密级上限=${maxAssignableClearance}，能力=[部门:${canManageDepartments}, 成员:${canManageUsers}, 角色:${canAssignRoles}]。`
    );
    res.status(201).json({ subAdmin: saved });
  }));

  router.post('/rbac/sub-admins/:id/revoke', auth, roleAdmin, wrap((req, res) => {
    const existing = db.getSubAdmins().find((s) => s.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到指定子管理员委派记录' });
      return;
    }
    if (existing.status !== 'active') {
      res.status(400).json({ error: '该子管理员委派已撤销' });
      return;
    }
    const revoked = db.revokeSubAdmin(existing.id, req.auth!.user.id);
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      existing.id,
      '撤销子公司分级子管理员',
      `${req.auth!.user.name} 撤销了成员 ${existing.userId} 的分级子管理员委派（${existing.id}）。`
    );
    res.json({ subAdmin: revoked });
  }));

  // ==================== 2. RESOURCE-LEVEL ACL (ALLOWLIST / DENYLIST) ====================
  router.get('/rbac/resource-acls', auth, wrap((req, res) => {
    const canViewAll =
      security.hasPermission(req.auth!, 'role:manage') ||
      security.hasPermission(req.auth!, 'audit:read') ||
      security.isDepartmentManagerScope(req.auth!);
    if (!canViewAll) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth',
        entityId: 'resource-acls',
        action: '越权查询资源白名单/黑名单策略',
        detail: `${req.auth!.user.name} 尝试查询资源级 ACL 策略，缺少管理或审计权限。`,
        message: '权限不足：仅管理员、部门负责人或审计员可查看资源级白名单/黑名单策略',
      });
      return;
    }
    const rtRaw = String(req.query.resourceType || '').trim();
    const resourceType = VALID_RESOURCE_TYPES.includes(rtRaw as ResourceAclResourceType)
      ? (rtRaw as ResourceAclResourceType)
      : undefined;
    const resourceId = typeof req.query.resourceId === 'string' && req.query.resourceId.trim()
      ? req.query.resourceId.trim()
      : undefined;
    const rules = db.getResourceAccessRules({ resourceType, resourceId });
    const usersMap = new Map(db.getUsers().map((u) => [u.id, u]));
    const deptsMap = new Map(db.getDepartments().map((d) => [d.id, d]));
    const nowMs = Date.now();
    const hydrated = rules.map((r) => {
      const meta = resolveResourceMeta(r.resourceType, r.resourceId);
      const expired = Boolean(r.expiresAt && Number.isFinite(Date.parse(r.expiresAt)) && Date.parse(r.expiresAt) <= nowMs);
      return {
        ...r,
        expired,
        resourceLabel: meta?.label || r.resourceId,
        subjectName:
          r.subjectType === 'user'
            ? usersMap.get(r.subjectId)?.name || r.subjectId
            : deptsMap.get(r.subjectId)?.name || r.subjectId,
      };
    });
    res.json({ rules: hydrated });
  }));

  router.post('/rbac/resource-acls', auth, wrap((req, res) => {
    const resourceType = String(req.body?.resourceType || '').trim() as ResourceAclResourceType;
    const resourceId = String(req.body?.resourceId || '').trim();
    const subjectType: ResourceAclSubjectType = req.body?.subjectType === 'department' ? 'department' : 'user';
    const subjectId = String(req.body?.subjectId || '').trim();
    const effect: ResourceAclEffect = req.body?.effect === 'deny' ? 'deny' : 'allow';
    const accessLevel: ResourceAclAccessLevel = req.body?.accessLevel === 'write' ? 'write' : 'read';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
    const expiresAt = typeof req.body?.expiresAt === 'string' && req.body.expiresAt.trim()
      ? req.body.expiresAt.trim()
      : null;

    if (!VALID_RESOURCE_TYPES.includes(resourceType)) {
      res.status(400).json({ error: '资源类型必须为 workitem / project / knowledge_doc' });
      return;
    }
    const meta = resolveResourceMeta(resourceType, resourceId);
    if (!meta) {
      res.status(404).json({ error: `目标资源不存在：${resourceType}:${resourceId}` });
      return;
    }
    if (!meta.canManage(req.auth!)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth',
        entityId: resourceId,
        action: '越权配置资源白名单/黑名单',
        detail: `${req.auth!.user.name} 尝试配置 ${resourceType}:${resourceId} 的资源 ACL，无该资源管理权。`,
        message: '权限不足：仅全局权限管理员或该资源所属负责人可配置白名单/黑名单',
      });
      return;
    }
    // Prevent clearance escalation via allowlist
    if (effect === 'allow' && !security.canMeetConfidentiality(req.auth!, meta.confidentialityLevel)) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth',
        entityId: resourceId,
        action: '越级配置高密级资源白名单拦截',
        detail: `${req.auth!.user.name} 尝试为密级高于自身的资源 ${resourceType}:${resourceId} 添加白名单放行，已拒绝。`,
        message: '密级权限不足：无权为高于自身密级上限的资源授予白名单特例访问',
      });
      return;
    }
    if (subjectType === 'user' && !db.getUsers().some((u) => u.id === subjectId)) {
      res.status(400).json({ error: `目标人员不存在：${subjectId}` });
      return;
    }
    if (subjectType === 'department' && !db.getDepartments().some((d) => d.id === subjectId)) {
      res.status(400).json({ error: `目标部门不存在：${subjectId}` });
      return;
    }
    if (expiresAt) {
      const expMs = Date.parse(expiresAt);
      if (!Number.isFinite(expMs) || expMs <= Date.now()) {
        res.status(400).json({ error: '白名单/黑名单有效期必须晚于当前时间' });
        return;
      }
    }

    const rule: ResourceAccessRule = {
      id: `acl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      resourceType,
      resourceId,
      subjectType,
      subjectId,
      effect,
      accessLevel,
      reason,
      expiresAt,
      createdBy: req.auth!.user.id,
      createdAt: new Date().toISOString(),
    };
    const saved = db.createResourceAccessRule(rule);
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      saved.id,
      effect === 'deny' ? '新增资源黑名单拒绝策略' : '新增资源白名单特例放行',
      `${req.auth!.user.name} 对 ${resourceType}「${meta.label}」设置 ${subjectType}:${subjectId} -> ${effect}(${accessLevel})。原因：${reason || '无'}`
    );
    res.status(201).json({ rule: saved });
  }));

  router.delete('/rbac/resource-acls/:id', auth, wrap((req, res) => {
    const existing = db.getResourceAccessRules().find((r) => r.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到指定资源 ACL 规则' });
      return;
    }
    const meta = resolveResourceMeta(existing.resourceType, existing.resourceId);
    const canDelete =
      security.hasPermission(req.auth!, 'role:manage') ||
      existing.createdBy === req.auth!.user.id ||
      Boolean(meta?.canManage(req.auth!));
    if (!canDelete) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth',
        entityId: existing.id,
        action: '越权删除资源 ACL 规则',
        detail: `${req.auth!.user.name} 尝试删除资源 ACL 规则 ${existing.id}，权限不足。`,
        message: '权限不足：无权删除该资源访问规则',
      });
      return;
    }
    db.deleteResourceAccessRule(existing.id);
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      existing.id,
      '移除资源级白名单/黑名单策略',
      `${req.auth!.user.name} 移除了 ${existing.resourceType}:${existing.resourceId} 上针对 ${existing.subjectType}:${existing.subjectId} 的 ${existing.effect} 规则。`
    );
    res.json({ ok: true, id: existing.id });
  }));

  // ==================== 3. STRUCTURED ABAC POLICIES ====================
  router.get('/rbac/abac-policies', auth, wrap((req, res) => {
    const canView =
      security.hasPermission(req.auth!, 'role:manage') ||
      security.hasPermission(req.auth!, 'audit:read') ||
      security.isDepartmentManagerScope(req.auth!);
    if (!canView) {
      res.status(403).json({ error: '权限不足：仅管理员、部门主管或审计员可查看 ABAC 策略规则' });
      return;
    }
    res.json({ policies: db.getAbacPolicies() });
  }));

  router.post('/rbac/abac-policies', auth, roleAdmin, wrap((req, res) => {
    const name = String(req.body?.name || '').trim();
    const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 240) : '';
    const resourceType = String(req.body?.resourceType || 'all').trim() as ResourceAclResourceType | 'all';
    const effect: ResourceAclEffect = req.body?.effect === 'deny' ? 'deny' : 'allow';
    const priority = Number.isFinite(Number(req.body?.priority)) ? Math.max(1, Math.min(999, Number(req.body.priority))) : 100;
    const enabled = req.body?.enabled !== false;
    const conditions = sanitizeAbacConditions(req.body?.conditions);

    if (!name || name.length > 60) {
      res.status(400).json({ error: 'ABAC 策略名称必填且不超过 60 字' });
      return;
    }
    if (!VALID_ABAC_RESOURCE_TYPES.includes(resourceType)) {
      res.status(400).json({ error: 'ABAC 目标资源类型必须为 all / workitem / project / knowledge_doc' });
      return;
    }
    if (!hasAnyAbacPredicate(conditions)) {
      res.status(400).json({ error: '请至少配置一项主体或资源属性匹配条件（禁止创建无条件通配策略）' });
      return;
    }
    const now = new Date().toISOString();
    const policy: AbacPolicy = {
      id: `abac-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      description,
      resourceType,
      effect,
      priority,
      enabled,
      conditions,
      createdBy: req.auth!.user.id,
      createdAt: now,
      updatedAt: now,
    };
    const saved = db.createAbacPolicy(policy);
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      saved.id,
      '新建 ABAC 属性访问控制策略',
      `${req.auth!.user.name} 新建 ABAC 策略「${saved.name}」（${saved.effect} · ${saved.resourceType} · 优先级 ${saved.priority}）。`
    );
    res.status(201).json({ policy: saved });
  }));

  router.patch('/rbac/abac-policies/:id', auth, roleAdmin, wrap((req, res) => {
    const existing = db.getAbacPolicies().find((p) => p.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到指定 ABAC 策略' });
      return;
    }
    const nextConditions = req.body?.conditions !== undefined ? sanitizeAbacConditions(req.body.conditions) : existing.conditions;
    if (!hasAnyAbacPredicate(nextConditions)) {
      res.status(400).json({ error: 'ABAC 策略必须保留至少一项主体或资源属性条件' });
      return;
    }
    const nextResourceType = req.body?.resourceType !== undefined
      ? (String(req.body.resourceType).trim() as ResourceAclResourceType | 'all')
      : existing.resourceType;
    if (!VALID_ABAC_RESOURCE_TYPES.includes(nextResourceType)) {
      res.status(400).json({ error: '非法的目标资源类型' });
      return;
    }
    const updated = db.updateAbacPolicy(existing.id, {
      name: typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim().slice(0, 60) : existing.name,
      description: typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 240) : existing.description,
      resourceType: nextResourceType,
      effect: req.body?.effect === 'deny' ? 'deny' : req.body?.effect === 'allow' ? 'allow' : existing.effect,
      priority: Number.isFinite(Number(req.body?.priority)) ? Math.max(1, Math.min(999, Number(req.body.priority))) : existing.priority,
      enabled: req.body?.enabled !== undefined ? Boolean(req.body.enabled) : existing.enabled,
      conditions: nextConditions,
    });
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      existing.id,
      '更新 ABAC 属性访问控制策略',
      `${req.auth!.user.name} 更新 ABAC 策略「${updated?.name}」（启用=${updated?.enabled}，动作=${updated?.effect}）。`
    );
    res.json({ policy: updated });
  }));

  router.delete('/rbac/abac-policies/:id', auth, roleAdmin, wrap((req, res) => {
    const existing = db.getAbacPolicies().find((p) => p.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到指定 ABAC 策略' });
      return;
    }
    db.deleteAbacPolicy(existing.id);
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      existing.id,
      '删除 ABAC 属性访问控制策略',
      `${req.auth!.user.name} 删除了 ABAC 策略「${existing.name}」。`
    );
    res.json({ ok: true, id: existing.id });
  }));

  // ==================== 4. GOVERNANCE SETTINGS & DUAL-CONTROL CHANGE APPROVALS ====================
  router.get('/rbac/governance-settings', auth, wrap((req, res) => {
    const canView =
      security.hasPermission(req.auth!, 'role:manage') ||
      security.hasPermission(req.auth!, 'org:manage') ||
      security.hasPermission(req.auth!, 'audit:read');
    if (!canView) {
      res.status(403).json({ error: '权限不足：仅管理员或审计员可查看权限治理策略开关' });
      return;
    }
    res.json({ settings: db.getRbacGovernanceSettings() });
  }));

  router.patch('/rbac/governance-settings', auth, roleAdmin, wrap((req, res) => {
    const updated = db.updateRbacGovernanceSettings(
      {
        requireDualApprovalForHighRisk:
          req.body?.requireDualApprovalForHighRisk !== undefined
            ? Boolean(req.body.requireDualApprovalForHighRisk)
            : undefined,
        quarterlyReviewReminderDays:
          req.body?.quarterlyReviewReminderDays !== undefined
            ? Number(req.body.quarterlyReviewReminderDays)
            : undefined,
      },
      req.auth!.user.id
    );
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      'global_policy',
      '更新权限治理合规策略',
      `${req.auth!.user.name} 更新高危权限变更双人复核开关=${updated.requireDualApprovalForHighRisk}，定期复核周期=${updated.quarterlyReviewReminderDays}天。`
    );
    res.json({ settings: updated });
  }));

  router.get('/rbac/change-requests', auth, wrap((req, res) => {
    const canViewAll =
      security.hasPermission(req.auth!, 'role:manage') ||
      security.hasPermission(req.auth!, 'audit:read');
    const all = db.getPermissionChangeRequests();
    const visible = canViewAll ? all : all.filter((r) => r.requesterId === req.auth!.user.id);
    const usersMap = new Map(db.getUsers().map((u) => [u.id, u]));
    const rolesMap = new Map(db.getRoles().map((r) => [r.id, r]));
    res.json({
      requests: visible.map((r) => ({
        ...r,
        targetUserName: r.targetUserId ? usersMap.get(r.targetUserId)?.name || r.targetUserId : null,
        targetRoleName: r.targetRoleId ? rolesMap.get(r.targetRoleId)?.name || r.targetRoleId : null,
      })),
    });
  }));

  router.post('/rbac/change-requests', auth, wrap((req, res) => {
    const requestType = String(req.body?.requestType || '').trim() as PermissionChangeRequestType;
    const validTypes: PermissionChangeRequestType[] = [
      'assign_user_roles',
      'update_role_policy',
      'grant_sub_admin',
      'grant_resource_acl',
    ];
    if (!validTypes.includes(requestType)) {
      res.status(400).json({ error: `申请类型无效，支持：${validTypes.join(' / ')}` });
      return;
    }
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 2 || reason.length > 300) {
      res.status(400).json({ error: '请填写 2~300 字的权限变更申请理由' });
      return;
    }
    const payload = (req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : {}) as Record<string, unknown>;
    const rolesMap = new Map(db.getRoles().map((r) => [r.id, r]));
    const usersMap = new Map(db.getUsers().map((u) => [u.id, u]));

    let targetUserId: string | null = null;
    let targetRoleId: string | null = null;
    let title = typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim().slice(0, 120) : '';
    let riskLevel: PermissionChangeRiskLevel = 'medium';

    if (requestType === 'assign_user_roles') {
      targetUserId = String(payload.userId || req.body?.targetUserId || '').trim();
      const targetUser = usersMap.get(targetUserId);
      if (!targetUser) {
        res.status(400).json({ error: '目标成员不存在' });
        return;
      }
      const rawGrants = Array.isArray(payload.roleGrants)
        ? (payload.roleGrants as Array<{ roleId?: string; expiresAt?: string | null; scopeDepartmentIds?: unknown[] }>)
        : Array.isArray(payload.roleIds)
          ? (payload.roleIds as unknown[]).map((rid) => ({ roleId: String(rid || ''), expiresAt: null, scopeDepartmentIds: [] as unknown[] }))
          : [];
      const validDeptIds = new Set(db.getDepartments().map((d) => d.id));
      const cleanedGrants = rawGrants
        .map((g) => ({
          roleId: String(g.roleId || '').trim(),
          expiresAt: g.expiresAt ? String(g.expiresAt).trim() : null,
          scopeDepartmentIds: Array.isArray(g.scopeDepartmentIds)
            ? Array.from(new Set(g.scopeDepartmentIds.map((x) => String(x || '').trim()).filter((id) => id && validDeptIds.has(id))))
            : [],
        }))
        .filter((g) => g.roleId);
      if (cleanedGrants.length === 0 || cleanedGrants.some((g) => !rolesMap.has(g.roleId))) {
        res.status(400).json({ error: '请提供合法的目标角色集合' });
        return;
      }
      const candidateRoles = cleanedGrants.map((g) => rolesMap.get(g.roleId)!);
      const sodViolations = security.evaluateSodConflicts(candidateRoles);
      if (sodViolations.length > 0) {
        auditHuman(
          security,
          req,
          '权限变更',
          'Auth',
          targetUser.id,
          '角色互斥拦截（SoD）：审批单提交被拒绝',
          `${req.auth!.user.name} 申请为 ${targetUser.name} 配置冲突角色组合，触发互斥规则：${sodViolations.map((v) => v.reason).join('；')}`,
          '拒绝'
        );
        res.status(409).json({
          code: 'SOD_CONFLICT',
          error: sodViolations[0].reason,
          violations: sodViolations,
        });
        return;
      }
      payload.userId = targetUser.id;
      payload.roleGrants = cleanedGrants;
      const roleNames = cleanedGrants.map((g) => rolesMap.get(g.roleId)!.name);
      if (!title) title = `变更成员「${targetUser.name}」角色为：${roleNames.join(' + ')}`;
      const hasCritical = cleanedGrants.some((g) => {
        const r = rolesMap.get(g.roleId)!;
        const perms = security.resolvePermissionsForRole(r);
        return (
          r.code === 'EXECUTIVE' ||
          security.resolveRoleClearance(r) === 'top_secret' ||
          perms.some((p) => p === 'org:manage' || p === 'role:manage' || p === 'audit:read')
        );
      });
      const hasHigh = cleanedGrants.some((g) => {
        const r = rolesMap.get(g.roleId)!;
        return security.resolveDataScopeForRole(r) === 'enterprise' || security.resolveRoleClearance(r) === 'confidential';
      });
      riskLevel = hasCritical ? 'critical' : hasHigh ? 'high' : 'medium';
    } else if (requestType === 'update_role_policy') {
      targetRoleId = String(payload.roleId || req.body?.targetRoleId || '').trim();
      const targetRole = rolesMap.get(targetRoleId);
      if (!targetRole) {
        res.status(400).json({ error: '目标角色不存在' });
        return;
      }
      payload.roleId = targetRole.id;
      if (!title) title = `调整角色「${targetRole.name}」权限/范围/密级策略`;
      const perms = Array.isArray(payload.permissions) ? (payload.permissions as string[]) : [];
      const isCrit =
        payload.maxConfidentialityLevel === 'top_secret' ||
        perms.some((p) => p === 'org:manage' || p === 'role:manage' || p === 'audit:read');
      riskLevel = isCrit ? 'critical' : 'high';
    } else if (requestType === 'grant_sub_admin') {
      targetUserId = String(payload.userId || req.body?.targetUserId || '').trim();
      const targetUser = usersMap.get(targetUserId);
      if (!targetUser || !targetUser.active) {
        res.status(400).json({ error: '目标子管理员成员不存在或已停用' });
        return;
      }
      const roots = Array.isArray(payload.scopeRootDepartmentIds)
        ? Array.from(new Set((payload.scopeRootDepartmentIds as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)))
        : [];
      const validDeptIds = new Set(db.getDepartments().map((d) => d.id));
      if (roots.length === 0 || roots.some((id) => !validDeptIds.has(id))) {
        res.status(400).json({ error: '请至少指定一个合法的子公司/管辖根部门' });
        return;
      }
      const allowedRoleIds = Array.isArray(payload.allowedRoleIds)
        ? Array.from(new Set((payload.allowedRoleIds as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)))
        : [];
      for (const rid of allowedRoleIds) {
        const r = rolesMap.get(rid);
        if (!r) {
          res.status(400).json({ error: `可授角色白名单中的角色不存在：${rid}` });
          return;
        }
        const perms = security.resolvePermissionsForRole(r);
        if (
          r.code === 'EXECUTIVE' ||
          security.resolveDataScopeForRole(r) === 'enterprise' ||
          perms.some((p) => p === 'org:manage' || p === 'role:manage' || p === 'audit:read')
        ) {
          res.status(400).json({ error: `分级子管理员禁止分配高危全局角色「${r.name}」` });
          return;
        }
      }
      payload.userId = targetUser.id;
      payload.scopeRootDepartmentIds = roots;
      payload.allowedRoleIds = allowedRoleIds;
      if (!title) title = `委派「${targetUser.name}」为子公司分级子管理员`;
      riskLevel = 'high';
    } else if (requestType === 'grant_resource_acl') {
      const rt = String(payload.resourceType || '').trim() as ResourceAclResourceType;
      const rid = String(payload.resourceId || '').trim();
      const meta = VALID_RESOURCE_TYPES.includes(rt) ? resolveResourceMeta(rt, rid) : null;
      if (!meta) {
        res.status(400).json({ error: '目标资源不存在' });
        return;
      }
      const subjectType = payload.subjectType === 'department' ? 'department' : 'user';
      const subjectId = String(payload.subjectId || '').trim();
      if (subjectType === 'user' && !usersMap.has(subjectId)) {
        res.status(400).json({ error: '目标人员不存在' });
        return;
      }
      if (subjectType === 'department' && !db.getDepartments().some((d) => d.id === subjectId)) {
        res.status(400).json({ error: '目标部门不存在' });
        return;
      }
      payload.resourceType = rt;
      payload.resourceId = rid;
      payload.subjectType = subjectType;
      payload.subjectId = subjectId;
      if (!title) title = `为资源「${meta.label}」申请${payload.effect === 'deny' ? '黑名单' : '白名单'}特例策略`;
      riskLevel = meta.confidentialityLevel === 'top_secret' ? 'critical' : 'high';
    }

    const changeReq: PermissionChangeRequest = {
      id: `pcr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      requestType,
      targetUserId,
      targetRoleId,
      title,
      reason,
      payload,
      riskLevel,
      status: 'pending',
      requesterId: req.auth!.user.id,
      requesterName: req.auth!.user.name,
      reviewerId: null,
      reviewerName: null,
      reviewComment: null,
      createdAt: new Date().toISOString(),
      reviewedAt: null,
      executedAt: null,
    };
    const saved = db.createPermissionChangeRequest(changeReq);
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      saved.id,
      '提交权限变更双人审批申请',
      `${req.auth!.user.name} 提交权限变更单「${saved.title}」（风险等级=${saved.riskLevel}），等待另一名权限管理员复核。理由：${saved.reason}`
    );
    res.status(201).json({ request: saved });
  }));

  router.post('/rbac/change-requests/:id/review', auth, roleAdmin, wrap((req, res) => {
    const existing = db.getPermissionChangeRequestById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到指定权限变更审批单' });
      return;
    }
    if (existing.status !== 'pending') {
      res.status(400).json({ error: `该审批单当前状态为 ${existing.status}，不可重复审批` });
      return;
    }
    // Strict Four-Eyes / Dual-Control Invariant: requester CANNOT approve their own request!
    if (existing.requesterId === req.auth!.user.id) {
      security.denyWithAudit(res, req.auth!, {
        entityType: 'Auth',
        entityId: existing.id,
        action: '双人复核拦截：禁止自申自批权限变更单',
        detail: `${req.auth!.user.name} 尝试自行审批本人发起的权限变更单 ${existing.id}（${existing.title}），违反双人复核原则已拒绝。`,
        message: '双人复核拦截（Four-Eyes Principle）：申请人禁止审批本人提交的权限变更单，必须由另一名具备 role:manage 的管理员复核',
      });
      return;
    }
    const decision = req.body?.decision === 'approved' ? 'approved' : req.body?.decision === 'rejected' ? 'rejected' : null;
    if (!decision) {
      res.status(400).json({ error: '审批结论必须为 approved 或 rejected' });
      return;
    }
    const reviewComment = typeof req.body?.comment === 'string' ? req.body.comment.trim().slice(0, 300) : '';

    let executedAt: string | null = null;
    if (decision === 'approved') {
      const p = existing.payload;
      if (existing.requestType === 'assign_user_roles') {
        const uid = String(p.userId || existing.targetUserId || '');
        const targetUser = db.getUsers().find((u) => u.id === uid);
        if (!targetUser) {
          res.status(400).json({ error: '执行失败：目标成员已不存在' });
          return;
        }
        const grants = Array.isArray(p.roleGrants)
          ? (p.roleGrants as Array<{ roleId: string; expiresAt?: string | null; scopeDepartmentIds?: string[] }>)
          : [];
        const rolesMap = new Map(db.getRoles().map((r) => [r.id, r]));
        const resolvedRoles = grants.map((g) => rolesMap.get(g.roleId)).filter((r): r is NonNullable<typeof r> => Boolean(r));
        const sodViolations = security.evaluateSodConflicts(resolvedRoles);
        if (sodViolations.length > 0) {
          res.status(409).json({
            code: 'SOD_CONFLICT',
            error: `审批执行拦截：${sodViolations[0].reason}`,
            violations: sodViolations,
          });
          return;
        }
        const hadPermExec = (targetUser.roleGrants || (targetUser.roleIds || [targetUser.roleId]).map((rid) => ({ roleId: rid, expiresAt: null })))
          .some((g) => !g.expiresAt && rolesMap.get(g.roleId)?.code === 'EXECUTIVE');
        const keepsPermExec = grants.some((g) => !g.expiresAt && rolesMap.get(g.roleId)?.code === 'EXECUTIVE');
        if (hadPermExec && !keepsPermExec && countPermanentActiveExecUsers(targetUser.id) === 0) {
          res.status(400).json({ error: '执行拦截：系统至少须保留一名永久启用的企业高管/管理员' });
          return;
        }
        db.setUserRoles(targetUser.id, grants, `${existing.requesterId}->approved:${req.auth!.user.id}`);
      } else if (existing.requestType === 'update_role_policy') {
        const rid = String(p.roleId || existing.targetRoleId || '');
        const role = db.getRoles().find((r) => r.id === rid);
        if (!role) {
          res.status(400).json({ error: '执行失败：目标角色已不存在' });
          return;
        }
        const nextPerms = Array.isArray(p.permissions)
          ? (p.permissions as string[]).filter((x): x is PermissionAction => VALID_PERM_SET.has(x))
          : undefined;
        const nextScope = typeof p.dataScope === 'string' && DATA_SCOPE_LABELS[p.dataScope as RoleDataScope]
          ? (p.dataScope as RoleDataScope)
          : undefined;
        const nextClearance = VALID_CLEARANCES.includes(p.maxConfidentialityLevel as ConfidentialityLevel)
          ? (p.maxConfidentialityLevel as ConfidentialityLevel)
          : undefined;
        db.upsertRole({
          ...role,
          ...(nextPerms && nextPerms.length > 0 ? { permissions: nextPerms } : {}),
          ...(nextScope ? { dataScope: nextScope, dataScopeLabel: DATA_SCOPE_LABELS[nextScope] } : {}),
          ...(Array.isArray(p.customDepartmentIds) ? { customDepartmentIds: p.customDepartmentIds.map(String) } : {}),
          ...(nextClearance ? { maxConfidentialityLevel: nextClearance } : {}),
        });
      } else if (existing.requestType === 'grant_sub_admin') {
        const uid = String(p.userId || existing.targetUserId || '');
        const roots = Array.isArray(p.scopeRootDepartmentIds) ? p.scopeRootDepartmentIds.map(String) : [];
        db.createSubAdmin({
          id: `subadm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          userId: uid,
          scopeRootDepartmentIds: roots,
          canManageDepartments: p.canManageDepartments !== false,
          canManageUsers: p.canManageUsers !== false,
          canAssignRoles: p.canAssignRoles !== false,
          allowedRoleIds: Array.isArray(p.allowedRoleIds) ? p.allowedRoleIds.map(String) : [],
          maxAssignableClearance: p.maxAssignableClearance === 'public' ? 'public' : 'confidential',
          status: 'active',
          notes: String(p.notes || existing.reason),
          grantedBy: `${existing.requesterId}->approved:${req.auth!.user.id}`,
          createdAt: new Date().toISOString(),
          revokedBy: null,
          revokedAt: null,
        });
      } else if (existing.requestType === 'grant_resource_acl') {
        db.createResourceAccessRule({
          id: `acl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          resourceType: String(p.resourceType) as ResourceAclResourceType,
          resourceId: String(p.resourceId),
          subjectType: p.subjectType === 'department' ? 'department' : 'user',
          subjectId: String(p.subjectId),
          effect: p.effect === 'deny' ? 'deny' : 'allow',
          accessLevel: p.accessLevel === 'write' ? 'write' : 'read',
          reason: String(p.reason || existing.reason),
          expiresAt: typeof p.expiresAt === 'string' && p.expiresAt ? p.expiresAt : null,
          createdBy: `${existing.requesterId}->approved:${req.auth!.user.id}`,
          createdAt: new Date().toISOString(),
        });
      }
      executedAt = new Date().toISOString();
    }

    const updated = db.updatePermissionChangeRequestDecision(existing.id, {
      status: decision,
      reviewerId: req.auth!.user.id,
      reviewerName: req.auth!.user.name,
      reviewComment,
      executedAt,
    });
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      existing.id,
      decision === 'approved' ? '双人复核通过并自动生效权限变更' : '双人复核驳回权限变更申请',
      `复核人 ${req.auth!.user.name} 对申请人 ${existing.requesterName} 的变更单「${existing.title}」作出结论：${decision}。意见：${reviewComment || '无'}`
    );
    res.json({ request: updated });
  }));

  router.post('/rbac/change-requests/:id/cancel', auth, wrap((req, res) => {
    const existing = db.getPermissionChangeRequestById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到指定权限变更审批单' });
      return;
    }
    if (existing.status !== 'pending') {
      res.status(400).json({ error: '仅待审批状态的申请单允许撤回' });
      return;
    }
    if (existing.requesterId !== req.auth!.user.id && !security.hasPermission(req.auth!, 'role:manage')) {
      res.status(403).json({ error: '仅申请人本人或权限管理员可撤回该申请单' });
      return;
    }
    const updated = db.updatePermissionChangeRequestDecision(existing.id, {
      status: 'cancelled',
      reviewerId: req.auth!.user.id,
      reviewerName: req.auth!.user.name,
      reviewComment: '申请人主动撤回',
      executedAt: null,
    });
    res.json({ request: updated });
  }));

  // ==================== 5. QUARTERLY ACCESS RECERTIFICATION & ONE-CLICK REVOCATION ====================
  router.get('/rbac/access-reviews', auth, wrap((req, res) => {
    const canView =
      security.hasPermission(req.auth!, 'role:manage') ||
      security.hasPermission(req.auth!, 'audit:read') ||
      security.isDepartmentManagerScope(req.auth!);
    if (!canView) {
      res.status(403).json({ error: '权限不足：仅权限管理员、审计员或部门负责人可查看权限季度复核计划' });
      return;
    }
    res.json({ campaigns: db.getAccessReviewCampaigns() });
  }));

  router.post('/rbac/access-reviews', auth, roleAdmin, wrap((req, res) => {
    const now = new Date();
    const defaultQuarter = `${now.getFullYear()}-Q${Math.floor(now.getMonth() / 3) + 1}`;
    const quarter = typeof req.body?.quarter === 'string' && req.body.quarter.trim()
      ? req.body.quarter.trim().slice(0, 20)
      : defaultQuarter;
    const title = typeof req.body?.title === 'string' && req.body.title.trim()
      ? req.body.title.trim().slice(0, 100)
      : `${quarter} 权限存量合规复核`;
    const scopeType: AccessReviewScopeType =
      req.body?.scopeType === 'all_users' || req.body?.scopeType === 'department'
        ? req.body.scopeType
        : 'all_privileged';
    const departmentId = scopeType === 'department' ? String(req.body?.departmentId || '').trim() || null : null;
    if (scopeType === 'department' && (!departmentId || !db.getDepartments().some((d) => d.id === departmentId))) {
      res.status(400).json({ error: '按部门发起复核时必须指定有效部门' });
      return;
    }
    const dueDate = typeof req.body?.dueDate === 'string' && req.body.dueDate.trim()
      ? req.body.dueDate.trim().slice(0, 20)
      : new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const campaignId = `arc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const users = db.getUsers();
    const usersMap = new Map(users.map((u) => [u.id, u]));
    const deptsMap = new Map(db.getDepartments().map((d) => [d.id, d]));
    const rolesMap = new Map(db.getRoles().map((r) => [r.id, r]));
    const scopedDeptIds = departmentId ? new Set(db.getDepartmentDescendantIds(departmentId)) : null;

    const targetUsers = users.filter((u) => !scopedDeptIds || scopedDeptIds.has(u.departmentId));
    const items: AccessReviewItem[] = [];
    const nowMs = Date.now();
    const soonThresholdMs = nowMs + 14 * 24 * 60 * 60 * 1000;

    for (const u of targetUsers) {
      const deptName = deptsMap.get(u.departmentId)?.name || u.departmentId;
      const grants: UserRoleGrant[] = u.roleGrants && u.roleGrants.length > 0
        ? u.roleGrants
        : (u.roleIds && u.roleIds.length > 0 ? u.roleIds : [u.roleId]).map((rid) => ({ roleId: rid, expiresAt: null }));

      for (const g of grants) {
        if (g.expired) continue;
        const role = rolesMap.get(g.roleId);
        if (!role) continue;
        const perms = security.resolvePermissionsForRole(role);
        const scope = security.resolveDataScopeForRole(role);
        const clearance = security.resolveRoleClearance(role);
        const riskFlags: string[] = [];
        if (role.code === 'EXECUTIVE' || perms.some((p) => p === 'org:manage' || p === 'role:manage' || p === 'audit:read')) {
          riskFlags.push('高危管理权');
        }
        if (clearance === 'top_secret') riskFlags.push('绝密权限');
        if (scope === 'enterprise') riskFlags.push('全企业范围');
        if (g.expiresAt && Date.parse(g.expiresAt) <= soonThresholdMs) riskFlags.push('即将过期');
        if (!u.active) riskFlags.push('停用账号残留');

        const isPrivileged = riskFlags.length > 0 || scope === 'dept_and_sub' || scope === 'custom_departments' || Boolean(g.expiresAt);
        if (scopeType === 'all_privileged' && !isPrivileged) continue;

        items.push({
          id: `ari-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          campaignId,
          userId: u.id,
          userName: u.name,
          departmentId: u.departmentId,
          departmentName: deptName,
          itemType: 'role_grant',
          targetRefId: role.id,
          targetLabel: `${role.name}（${DATA_SCOPE_LABELS[scope]} · ${clearance === 'top_secret' ? '绝密' : clearance === 'confidential' ? '机密' : '普通'}）${g.expiresAt ? ` · 限时至 ${g.expiresAt.slice(0, 10)}` : ''}`,
          riskFlags,
          decision: 'pending',
          revokedExecuted: false,
        });
      }
    }

    // Active sub-admins
    for (const sa of db.getSubAdmins({ onlyActive: true })) {
      const u = usersMap.get(sa.userId);
      if (!u) continue;
      if (scopedDeptIds && !scopedDeptIds.has(u.departmentId)) continue;
      items.push({
        id: `ari-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        campaignId,
        userId: u.id,
        userName: u.name,
        departmentId: u.departmentId,
        departmentName: deptsMap.get(u.departmentId)?.name || u.departmentId,
        itemType: 'sub_admin',
        targetRefId: sa.id,
        targetLabel: `子公司分级子管理员（管辖 ${sa.scopeRootDepartmentIds.map((id) => deptsMap.get(id)?.name || id).join('、')}）`,
        riskFlags: ['分级管理权', ...(!u.active ? ['停用账号残留'] : [])],
        decision: 'pending',
        revokedExecuted: false,
      });
    }

    // Active acting delegations
    for (const del of db.getDelegations({ onlyActiveAtMs: nowMs })) {
      const delegate = usersMap.get(del.delegateUserId);
      const delegator = usersMap.get(del.delegatorUserId);
      if (!delegate) continue;
      if (scopedDeptIds && !scopedDeptIds.has(delegate.departmentId)) continue;
      items.push({
        id: `ari-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        campaignId,
        userId: delegate.id,
        userName: delegate.name,
        departmentId: delegate.departmentId,
        departmentName: deptsMap.get(delegate.departmentId)?.name || delegate.departmentId,
        itemType: 'delegation',
        targetRefId: del.id,
        targetLabel: `代理委托：代「${delegator?.name || del.delegatorUserId}」行使 ${del.scopeType}（至 ${del.expiresAt.slice(0, 10)}）`,
        riskFlags: ['临时代理权'],
        decision: 'pending',
        revokedExecuted: false,
      });
    }

    // Active user-level resource ACL allowlists
    for (const acl of db.getResourceAccessRules({ onlyActiveAtMs: nowMs })) {
      if (acl.effect !== 'allow' || acl.subjectType !== 'user') continue;
      const u = usersMap.get(acl.subjectId);
      if (!u) continue;
      if (scopedDeptIds && !scopedDeptIds.has(u.departmentId)) continue;
      const meta = resolveResourceMeta(acl.resourceType, acl.resourceId);
      items.push({
        id: `ari-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        campaignId,
        userId: u.id,
        userName: u.name,
        departmentId: u.departmentId,
        departmentName: deptsMap.get(u.departmentId)?.name || u.departmentId,
        itemType: 'resource_acl',
        targetRefId: acl.id,
        targetLabel: `资源白名单：${acl.resourceType}「${meta?.label || acl.resourceId}」（${acl.accessLevel === 'write' ? '读写' : '只读'}）`,
        riskFlags: ['特例白名单'],
        decision: 'pending',
        revokedExecuted: false,
      });
    }

    const campaign = db.createAccessReviewCampaign(
      {
        id: campaignId,
        title,
        quarter,
        scopeType,
        departmentId,
        dueDate,
        status: items.length === 0 ? 'completed' : 'in_progress',
        createdBy: req.auth!.user.id,
        createdByName: req.auth!.user.name,
        createdAt: now.toISOString(),
        completedAt: items.length === 0 ? now.toISOString() : null,
      },
      items
    );

    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      campaign.id,
      '发起季度权限存量合规复核计划',
      `${req.auth!.user.name} 发起「${campaign.title}」（范围=${scopeType}，生成待复核权限项 ${items.length} 条，截止日期 ${dueDate}）。`
    );
    res.status(201).json({ campaign, items });
  }));

  router.get('/rbac/access-reviews/:id', auth, wrap((req, res) => {
    const canView =
      security.hasPermission(req.auth!, 'role:manage') ||
      security.hasPermission(req.auth!, 'audit:read') ||
      security.isDepartmentManagerScope(req.auth!);
    if (!canView) {
      res.status(403).json({ error: '权限不足' });
      return;
    }
    const campaign = db.getAccessReviewCampaignById(req.params.id);
    if (!campaign) {
      res.status(404).json({ error: '未找到指定权限复核计划' });
      return;
    }
    const items = db.getAccessReviewItems(campaign.id);
    res.json({ campaign, items });
  }));

  router.post('/rbac/access-reviews/:id/items/:itemId/decide', auth, roleAdmin, wrap((req, res) => {
    const campaign = db.getAccessReviewCampaignById(req.params.id);
    if (!campaign) {
      res.status(404).json({ error: '未找到指定权限复核计划' });
      return;
    }
    const item = db.getAccessReviewItemById(req.params.itemId);
    if (!item || item.campaignId !== campaign.id) {
      res.status(404).json({ error: '未找到指定复核条目' });
      return;
    }
    if (item.decision !== 'pending') {
      res.status(400).json({ error: '该复核条目已完成决策，不可重复操作' });
      return;
    }
    const decision = req.body?.decision === 'revoked' ? 'revoked' : req.body?.decision === 'retained' ? 'retained' : null;
    if (!decision) {
      res.status(400).json({ error: '复核决策必须为 retained（保留）或 revoked（一键回收）' });
      return;
    }
    const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim().slice(0, 240) : '';

    let revokedExecuted = false;
    if (decision === 'revoked') {
      if (item.itemType === 'role_grant') {
        const targetUser = db.getUsers().find((u) => u.id === item.userId);
        if (targetUser) {
          const rolesMap = new Map(db.getRoles().map((r) => [r.id, r]));
          const currentGrants = targetUser.roleGrants && targetUser.roleGrants.length > 0
            ? targetUser.roleGrants
            : (targetUser.roleIds || [targetUser.roleId]).map((rid) => ({ roleId: rid, expiresAt: null }));
          const remaining = currentGrants.filter((g) => g.roleId !== item.targetRefId);
          const removingRole = rolesMap.get(item.targetRefId);
          const keepsPermExec = remaining.some((g) => !g.expiresAt && rolesMap.get(g.roleId)?.code === 'EXECUTIVE');
          if (removingRole?.code === 'EXECUTIVE' && !keepsPermExec && countPermanentActiveExecUsers(targetUser.id) === 0) {
            res.status(400).json({ error: '无法回收：系统至少须保留一名永久启用的企业高管/管理员' });
            return;
          }
          const nextGrants = remaining.length > 0 ? remaining : [{ roleId: 'role-ic', expiresAt: null }];
          db.setUserRoles(targetUser.id, nextGrants, `recert:${req.auth!.user.id}`);
          revokedExecuted = true;
        }
      } else if (item.itemType === 'delegation') {
        revokedExecuted = Boolean(db.revokeDelegation(item.targetRefId, req.auth!.user.id));
      } else if (item.itemType === 'sub_admin') {
        revokedExecuted = Boolean(db.revokeSubAdmin(item.targetRefId, req.auth!.user.id));
      } else if (item.itemType === 'resource_acl') {
        revokedExecuted = db.deleteResourceAccessRule(item.targetRefId);
      }
    }

    const updatedItem = db.decideAccessReviewItem(item.id, {
      decision,
      reviewerId: req.auth!.user.id,
      reviewerName: req.auth!.user.name,
      decisionComment: comment,
      revokedExecuted,
    });

    // Auto-complete campaign when zero pending items remain
    const remainingPending = db.getAccessReviewItems(campaign.id).filter((i) => i.decision === 'pending').length;
    const latestCampaign =
      remainingPending === 0 && campaign.status === 'in_progress'
        ? db.completeAccessReviewCampaign(campaign.id)
        : db.getAccessReviewCampaignById(campaign.id);

    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      item.id,
      decision === 'revoked' ? '季度权限复核一键回收权限' : '季度权限复核确认保留权限',
      `复核人 ${req.auth!.user.name} 在计划「${campaign.title}」中对 ${item.userName} 的「${item.targetLabel}」决定：${decision}${revokedExecuted ? '（已即时执行回收）' : ''}。说明：${comment || '无'}`
    );
    res.json({ item: updatedItem, campaign: latestCampaign });
  }));

  router.post('/rbac/access-reviews/:id/complete', auth, roleAdmin, wrap((req, res) => {
    const campaign = db.getAccessReviewCampaignById(req.params.id);
    if (!campaign) {
      res.status(404).json({ error: '未找到指定权限复核计划' });
      return;
    }
    const pendingCount = db.getAccessReviewItems(campaign.id).filter((i) => i.decision === 'pending').length;
    if (pendingCount > 0) {
      res.status(400).json({ error: `仍有 ${pendingCount} 条权限项未完成复核，请先逐项确认保留或回收` });
      return;
    }
    const completed = db.completeAccessReviewCampaign(campaign.id) || campaign;
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      campaign.id,
      '归档完成季度权限复核计划',
      `${req.auth!.user.name} 完成并归档权限复核计划「${campaign.title}」。`
    );
    res.json({ campaign: completed });
  }));

  // ==================== 6. SEPARATION OF DUTIES (SoD) MUTUAL EXCLUSION RULES ====================
  router.get('/rbac/sod-rules', auth, wrap((req, res) => {
    const canView =
      security.hasPermission(req.auth!, 'role:manage') ||
      security.hasPermission(req.auth!, 'org:manage') ||
      security.hasPermission(req.auth!, 'audit:read');
    if (!canView) {
      res.status(403).json({ error: '权限不足：仅管理员或审计员可查看角色互斥规则' });
      return;
    }
    const rolesMap = new Map(db.getRoles().map((r) => [r.id, r]));
    const rolesByCode = new Map(db.getRoles().map((r) => [r.code, r]));
    const rules = db.getSodConflictRules().map((r) => ({
      ...r,
      leftLabel:
        r.ruleType === 'role_pair'
          ? rolesMap.get(r.leftValue)?.name || rolesByCode.get(r.leftValue)?.name || r.leftValue
          : r.leftValue,
      rightLabel:
        r.ruleType === 'role_pair'
          ? rolesMap.get(r.rightValue)?.name || rolesByCode.get(r.rightValue)?.name || r.rightValue
          : r.rightValue,
    }));
    res.json({ rules });
  }));

  router.post('/rbac/sod-rules', auth, roleAdmin, wrap((req, res) => {
    const name = String(req.body?.name || '').trim();
    const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 240) : '';
    const ruleType: SodRuleType = req.body?.ruleType === 'role_pair' ? 'role_pair' : 'permission_pair';
    const leftValue = String(req.body?.leftValue || '').trim();
    const rightValue = String(req.body?.rightValue || '').trim();
    const enabled = req.body?.enabled !== false;

    if (!name || name.length > 80) {
      res.status(400).json({ error: '互斥规则名称必填且不超过 80 字' });
      return;
    }
    if (!leftValue || !rightValue || leftValue === rightValue) {
      res.status(400).json({ error: '互斥双方不可为空且不可相同' });
      return;
    }
    if (ruleType === 'permission_pair') {
      if (!VALID_PERM_SET.has(leftValue) || !VALID_PERM_SET.has(rightValue)) {
        res.status(400).json({ error: '权限互斥规则中的左右权限码必须为系统合法权限动作' });
        return;
      }
    } else {
      const roles = db.getRoles();
      const leftRole = roles.find((r) => r.id === leftValue || r.code === leftValue);
      const rightRole = roles.find((r) => r.id === rightValue || r.code === rightValue);
      if (!leftRole || !rightRole || leftRole.id === rightRole.id) {
        res.status(400).json({ error: '角色互斥规则必须指定两个不同的有效角色' });
        return;
      }
    }

    const rule: SodConflictRule = {
      id: `sod-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      description,
      ruleType,
      leftValue,
      rightValue,
      severity: 'hard_block',
      enabled,
      isSystem: false,
      createdBy: req.auth!.user.id,
      createdAt: new Date().toISOString(),
    };
    const saved = db.createSodConflictRule(rule);
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      saved.id,
      '新建角色互斥合规规则（SoD）',
      `${req.auth!.user.name} 新建互斥规则「${saved.name}」（${saved.ruleType}: ${saved.leftValue} ⊥ ${saved.rightValue}）。`
    );
    res.status(201).json({ rule: saved });
  }));

  router.patch('/rbac/sod-rules/:id', auth, roleAdmin, wrap((req, res) => {
    const existing = db.getSodConflictRules().find((r) => r.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到指定互斥规则' });
      return;
    }
    const updated = db.updateSodConflictRule(existing.id, {
      name: typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim().slice(0, 80) : existing.name,
      description: typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 240) : existing.description,
      enabled: req.body?.enabled !== undefined ? Boolean(req.body.enabled) : existing.enabled,
    });
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      existing.id,
      '更新角色互斥合规规则（SoD）',
      `${req.auth!.user.name} 更新互斥规则「${updated?.name}」（启用=${updated?.enabled}）。`
    );
    res.json({ rule: updated });
  }));

  router.delete('/rbac/sod-rules/:id', auth, roleAdmin, wrap((req, res) => {
    const existing = db.getSodConflictRules().find((r) => r.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到指定互斥规则' });
      return;
    }
    if (existing.isSystem) {
      res.status(400).json({ error: '系统内置三员互斥规则不可删除（如需临时调整可切换停用状态）' });
      return;
    }
    db.deleteSodConflictRule(existing.id);
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      existing.id,
      '删除自定义角色互斥规则（SoD）',
      `${req.auth!.user.name} 删除了自定义互斥规则「${existing.name}」。`
    );
    res.json({ ok: true, id: existing.id });
  }));

  // ==================== 7. BUSINESS-SIDE JIT SELF-SERVICE ELEVATION ====================
  router.post('/rbac/jit-requests', auth, wrap((req, res) => {
    const mode = req.body?.mode === 'role' ? 'role' : 'resource';
    const rawHours = Number(req.body?.durationHours ?? 24);
    const durationHours = Number.isFinite(rawHours) ? Math.min(168, Math.max(1, Math.round(rawHours))) : 24;
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 2 || reason.length > 300) {
      res.status(400).json({ error: '请填写 2~300 字的临时提权业务理由' });
      return;
    }

    const nowMs = Date.now();
    const expiresAt = new Date(nowMs + durationHours * 3600_000).toISOString();
    const durationLabel = durationHours >= 24 && durationHours % 24 === 0 ? `${durationHours / 24}天` : `${durationHours}小时`;
    const requester = req.auth!.user;

    if (mode === 'resource') {
      const resourceType = String(req.body?.resourceType || '').trim() as ResourceAclResourceType;
      const resourceId = String(req.body?.resourceId || '').trim();
      const accessLevel: ResourceAclAccessLevel = req.body?.accessLevel === 'write' ? 'write' : 'read';
      if (!['workitem', 'project', 'knowledge_doc'].includes(resourceType) || !resourceId) {
        res.status(400).json({ error: '请指定有效的申请资源类型（workitem / project / knowledge_doc）与资源 ID' });
        return;
      }
      let resourceLabel = resourceId;
      if (resourceType === 'workitem') {
        const wi = db.getWorkItems().find((w) => w.id === resourceId);
        if (!wi) { res.status(404).json({ error: '申请的目标工作事项不存在' }); return; }
        resourceLabel = wi.title;
      } else if (resourceType === 'project') {
        const prj = db.getProjects().find((p) => p.id === resourceId);
        if (!prj) { res.status(404).json({ error: '申请的目标项目不存在' }); return; }
        resourceLabel = prj.name;
      } else {
        const row = db.db.prepare('SELECT id, title FROM knowledge_documents WHERE id = ?').get(resourceId) as { id: string; title: string } | undefined;
        if (!row) { res.status(404).json({ error: '申请的目标知识文档不存在' }); return; }
        resourceLabel = row.title;
      }

      const record: PermissionChangeRequest = {
        id: `jit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        requestType: 'grant_resource_acl',
        title: `[JIT临时提权·${durationLabel}] ${requester.name} 申请${accessLevel === 'write' ? '读写' : '只读'}「${resourceLabel}」`,
        riskLevel: accessLevel === 'write' ? 'high' : 'medium',
        targetUserId: requester.id,
        targetRoleId: null,
        payload: {
          resourceType,
          resourceId,
          subjectType: 'user',
          subjectId: requester.id,
          effect: 'allow',
          accessLevel,
          expiresAt,
          reason: `[JIT · ${durationLabel}] ${reason}`,
        },
        reason: `[JIT限时申请 · ${durationLabel}，到期自动回收] ${reason}`,
        status: 'pending',
        requesterId: requester.id,
        requesterName: requester.name,
        createdAt: new Date(nowMs).toISOString(),
        reviewerId: null,
        reviewerName: null,
        reviewComment: null,
        reviewedAt: null,
        executedAt: null,
      };
      const saved = db.createPermissionChangeRequest(record);
      auditHuman(
        security,
        req,
        '权限变更',
        'Auth',
        saved.id,
        '业务侧发起 JIT 临时资源提权申请',
        `${requester.name} 发起 JIT 临时权限申请（${resourceType}:${resourceId}，级别=${accessLevel}，时长=${durationLabel}，到期=${expiresAt}）。理由：${reason}`
      );
      res.status(201).json({ request: saved, expiresAt, durationHours });
      return;
    }

    // mode === 'role': temporary role elevation (strictly blocks EXECUTIVE & 3-officer governance roles + SoD check)
    const roleId = String(req.body?.roleId || '').trim();
    const rolesMap = new Map(db.getRoles().map((r) => [r.id, r]));
    const targetRole = rolesMap.get(roleId);
    if (!targetRole) {
      res.status(400).json({ error: '请指定有效的临时申请角色' });
      return;
    }
    const targetPerms = security.resolvePermissionsForRole(targetRole);
    const isGovernanceOrExec =
      targetRole.code === 'EXECUTIVE' ||
      targetPerms.some((p) => p === 'org:manage' || p === 'role:manage' || p === 'audit:read');
    if (isGovernanceOrExec) {
      auditHuman(
        security,
        req,
        '权限变更',
        'Auth',
        targetRole.id,
        'JIT 自助提权越权拦截：禁止自助申请高管或三员治理角色',
        `${requester.name} 尝试通过 JIT 自助申请受保护角色「${targetRole.name}」，已强制拦截。`,
        '拒绝'
      );
      res.status(403).json({ error: '安全红线拦截：高管与三员治理角色严禁通过业务侧 JIT 自助申请，请联系安全保密员走正式变更单' });
      return;
    }

    const validDeptIds = new Set(db.getDepartments().map((d) => d.id));
    const scopeDepartmentIds = Array.isArray(req.body?.scopeDepartmentIds)
      ? Array.from(new Set((req.body.scopeDepartmentIds as unknown[]).map((x) => String(x || '').trim()).filter((id) => id && validDeptIds.has(id))))
      : [];

    const existingGrants = (requester.roleGrants && requester.roleGrants.length > 0
      ? requester.roleGrants.filter((g) => !g.expired)
      : (requester.roleIds && requester.roleIds.length > 0 ? requester.roleIds : [requester.roleId]).map((rid) => ({
          roleId: rid,
          expiresAt: null as string | null,
          scopeDepartmentIds: [] as string[],
        }))
    ).map((g) => ({
      roleId: g.roleId,
      expiresAt: g.expiresAt ?? null,
      scopeDepartmentIds: g.scopeDepartmentIds || [],
    }));

    const mergedGrants = [
      ...existingGrants.filter((g) => g.roleId !== targetRole.id),
      { roleId: targetRole.id, expiresAt, scopeDepartmentIds },
    ];
    const candidateRoles = mergedGrants
      .map((g) => rolesMap.get(g.roleId))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));
    const sodViolations = security.evaluateSodConflicts(candidateRoles);
    if (sodViolations.length > 0) {
      auditHuman(
        security,
        req,
        '权限变更',
        'Auth',
        requester.id,
        '角色互斥拦截（SoD）：JIT 临时提权申请被拒绝',
        `${requester.name} 申请临时角色「${targetRole.name}」触发互斥规则：${sodViolations.map((v) => v.reason).join('；')}`,
        '拒绝'
      );
      res.status(409).json({
        code: 'SOD_CONFLICT',
        error: sodViolations[0].reason,
        violations: sodViolations,
      });
      return;
    }

    const record: PermissionChangeRequest = {
      id: `jit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      requestType: 'assign_user_roles',
      title: `[JIT临时提权·${durationLabel}] ${requester.name} 申请临时角色「${targetRole.name}」`,
      riskLevel: security.resolveRoleClearance(targetRole) === 'top_secret' ? 'critical' : 'high',
      targetUserId: requester.id,
      targetRoleId: targetRole.id,
      payload: {
        userId: requester.id,
        roleGrants: mergedGrants,
      },
      reason: `[JIT限时申请 · ${durationLabel}，到期自动回收] ${reason}`,
      status: 'pending',
      requesterId: requester.id,
      requesterName: requester.name,
      createdAt: new Date(nowMs).toISOString(),
      reviewerId: null,
      reviewerName: null,
      reviewComment: null,
      reviewedAt: null,
      executedAt: null,
    };
    const saved = db.createPermissionChangeRequest(record);
    auditHuman(
      security,
      req,
      '权限变更',
      'Auth',
      saved.id,
      '业务侧发起 JIT 临时角色提权申请',
      `${requester.name} 发起 JIT 临时角色申请「${targetRole.name}」（时长=${durationLabel}，到期=${expiresAt}）。理由：${reason}`
    );
    res.status(201).json({ request: saved, expiresAt, durationHours });
  }));

  return router;
}

