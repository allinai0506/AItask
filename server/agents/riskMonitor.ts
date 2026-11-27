import {
  RiskAlert,
  RiskNotificationDeliveryStatus,
  RiskNotificationRecord,
  RiskType,
  Source,
  User,
  WorkItem,
} from '../../src/types/domain';
import { addDaysStr, getTodayStr, getUserWorkload } from '../../src/utils/metrics';
import { ConnectorManager } from '../connectors/connectorAndWorkflowEngine';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, SecurityService } from '../security/auditAndRbac';
import { recommendAssignees } from '../skills/assigneeMatcher';
import {
  formatSevenElementsError,
  hasUncertainPlaceholder,
  validateSevenElements,
} from '../skills/sevenElements';

export interface RiskScanSummary {
  scannedWorkItems: number;
  newlyDetectedCount: number;
  totalActiveRisks: number;
  detectedRisks: RiskAlert[];
  autoActionsExecuted: string[];
  notificationsDispatched: RiskNotificationRecord[];
  skippedDuplicateCount: number;
}

const DEFAULT_COOLDOWN_MINUTES = 60;
const MESSAGING_CONNECTOR_IDS = ['src-dingtalk', 'src-feishu', 'src-wecom'];

export class AutomatedRiskMonitor {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly connectorManager: ConnectorManager
  ) {}

  public async scanAndFollowUp(params?: {
    autoRemind?: boolean;
    connectorId?: string;
    cooldownMinutes?: number;
    actorId?: string;
    actorName?: string;
    allowedDepartmentIds?: string[] | null;
  }): Promise<RiskScanSummary> {
    const today = getTodayStr();
    const soonDate = addDaysStr(2, today);
    const ts = nowTimestamp();
    const allWorkItems = this.db.getWorkItems();
    const allowedDepts = params?.allowedDepartmentIds ? new Set(params.allowedDepartmentIds) : null;
    const workItems = allowedDepts
      ? allWorkItems.filter((w) => allowedDepts.has(w.departmentId))
      : allWorkItems;
    const scopedWorkItemIds = new Set(workItems.map((w) => w.id));
    const dependencies = this.db.getDependencies();
    const executions = this.db.getExecutions();
    const approvals = this.db.getApprovals();
    const evidence = this.db.getEvidence();
    const allUsers = this.db.getUsers();
    const users = allowedDepts ? allUsers.filter((u) => allowedDepts.has(u.departmentId)) : allUsers;
    const existingRisks = this.db.getRiskAlerts();

    const newlyDetected: RiskAlert[] = [];
    const autoActionsExecuted: string[] = [];
    const notificationsDispatched: RiskNotificationRecord[] = [];
    let skippedDuplicateCount = 0;

    const hasActiveRisk = (workItemId: string, riskType: RiskType) =>
      existingRisks.some((r) => r.workItemId === workItemId && r.riskType === riskType && r.status !== '已缓解') ||
      newlyDetected.some((r) => r.workItemId === workItemId && r.riskType === riskType);

    const pushRisk = (alert: Omit<RiskAlert, 'id' | 'detectedAt' | 'status' | 'actionsTaken'>) => {
      if (hasActiveRisk(alert.workItemId, alert.riskType)) return;
      const riskId = `RISK-${Date.now().toString().slice(-5)}-${newlyDetected.length + 1}`;
      const fullAlert: RiskAlert = {
        ...alert,
        id: riskId,
        detectedAt: ts,
        status: '待处理',
        actionsTaken: [],
      };
      this.db.upsertRiskAlert(fullAlert);
      newlyDetected.push(fullAlert);
    };

    for (const wi of workItems) {
      if (wi.status === '已完成' || wi.status === '已取消') continue;

      // 1. Overdue & approaching overdue (延期)
      if (wi.dueDate && wi.dueDate < today) {
        pushRisk({
          workItemId: wi.id,
          riskType: '已经延期',
          severity: wi.priority === 'P0' || wi.priority === 'P1' ? '高' : '中',
          title: `${wi.id} 已超过截止日期 (${wi.dueDate})`,
          reason: `任务「${wi.title}」截止日为 ${wi.dueDate}，当前仍处于「${wi.status}」状态。`,
          aiSuggestion: '建议立即催办责任人并评估是否需要重新分配或拆分并行子任务抢工期。',
        });
      } else if (wi.dueDate && wi.dueDate <= soonDate) {
        pushRisk({
          workItemId: wi.id,
          riskType: '即将延期',
          severity: wi.priority === 'P0' ? '高' : '中',
          title: `${wi.id} 将在 48 小时内到期 (${wi.dueDate})`,
          reason: `任务「${wi.title}」临近截止日期 ${wi.dueDate}，当前状态「${wi.status}」。`,
          aiSuggestion: '建议提前核对交付物进度，必要时开启 Agent 辅助加速交付。',
        });
      }

      // 2. Prerequisite dependencies (前置依赖) & Blocked status (阻塞) — detected independently
      const blockingDeps = dependencies.filter((d) => d.toWorkItemId === wi.id && d.type === 'blocks');
      const unfinishedPrereqs = blockingDeps
        .map((d) => workItems.find((w) => w.id === d.fromWorkItemId))
        .filter((p): p is WorkItem => Boolean(p && p.status !== '已完成'));

      if (unfinishedPrereqs.length > 0) {
        pushRisk({
          workItemId: wi.id,
          riskType: '前置条件未满足',
          severity: '高',
          title: `${wi.id} 前置依赖任务尚未完成`,
          reason: `依赖前置任务 ${unfinishedPrereqs.map((u) => `${u.id}(${u.status})`).join('、')} 尚未完成。`,
          aiSuggestion: '建议先推动前置阻塞任务责任人释放依赖，或由调度 Skill 进行路径重规划。',
        });
      }

      if (wi.status === '阻塞') {
        pushRisk({
          workItemId: wi.id,
          riskType: '依赖任务阻塞',
          severity: '高',
          title: `${wi.id} 处于阻塞状态等待解除`,
          reason: `任务「${wi.title}」当前状态为「阻塞」，需跨部门协调或人工决策解除卡点。`,
          aiSuggestion: '建议升级通知部门主管协调外部卡点，或拆解非阻塞子任务先行推进。',
        });
      }

      // 3. Execution failure (执行失败)
      const failedExec = executions.find((ex) => ex.workItemId === wi.id && ex.status === '失败');
      if (failedExec) {
        pushRisk({
          workItemId: wi.id,
          executionId: failedExec.id,
          riskType: '执行失败',
          severity: '高',
          title: `${wi.id} Agent 执行失败 (${failedExec.id})`,
          reason: failedExec.failureReason || '执行步骤返回异常状态，需要重试、重规划或人工接管。',
          aiSuggestion: '建议触发「Agent 重试」或「AI 动态重规划」避开故障步骤，必要时由责任人直接人工接管。',
        });
      }

      // 4. Missing deliverables at acceptance stage (交付物缺失)
      if (wi.status === '待验收' && wi.evidenceIds.length === 0 && wi.attachments.length === 0) {
        pushRisk({
          workItemId: wi.id,
          riskType: '交付物缺失',
          severity: '中',
          title: `${wi.id} 待验收但未挂载交付证据`,
          reason: `任务已进入「待验收」状态，但证据库与附件列表均为空，无法支撑可审计验收。`,
          aiSuggestion: '请要求执行人补交交付产物或执行报告后再执行验收终审。',
        });
      }

      // 5. Rejected acceptance (验收退回 — checks both Approval record and rejected Acceptance Evidence)
      const rejectedApproval = approvals.find(
        (a) => a.targetType === 'work_acceptance' && a.targetId === wi.id && a.status === '已驳回'
      );
      const rejectedEvidence = evidence.find(
        (ev) => ev.relatedWorkItemId === wi.id && ev.type === '验收记录' && /退回|驳回/.test(ev.title)
      );
      if (rejectedApproval || rejectedEvidence) {
        pushRisk({
          workItemId: wi.id,
          riskType: '验收被退回',
          severity: '中',
          title: `${wi.id} 验收被退回需限期整改`,
          reason: `验收意见：${rejectedApproval?.comment || rejectedEvidence?.summary || '交付物未达到交付标准，已退回修订'}。`,
          aiSuggestion: '建议对照交付标准逐项核查缺陷并重新提交验收证据。',
        });
      }

      // 6. Missing owner or acceptance criteria
      if (!wi.ownerId) {
        pushRisk({
          workItemId: wi.id,
          riskType: '缺少负责人',
          severity: '高',
          title: `${wi.id} 缺少明确责任人`,
          reason: '任务未明确指定责任人，存在无人跟进风险。',
          aiSuggestion: '建议调用智能责任人匹配算法分配最合适的责任人。',
        });
      }
      if (!wi.acceptanceCriteria || wi.acceptanceCriteria.trim().length < 4) {
        pushRisk({
          workItemId: wi.id,
          riskType: '缺少交付标准',
          severity: '中',
          title: `${wi.id} 缺少可验收交付标准`,
          reason: '任务未定义可量化交付标准，无法完成规范验收闭环。',
          aiSuggestion: '建议由责任人补齐交付标准后再推进至验收阶段。',
        });
      }
    }

    // 7. Abnormal member workload / overload (成员过载 >= 100%)
    for (const u of users.filter((usr) => usr.active)) {
      const wl = getUserWorkload(u, workItems);
      if (wl.loadPercent >= 100) {
        const heavyTask = workItems.find(
          (w) => w.status !== '已完成' && w.status !== '已取消' && w.assigneeType === 'human' && w.assigneeId === u.id
        );
        if (heavyTask) {
          pushRisk({
            workItemId: heavyTask.id,
            riskType: '成员负载异常',
            severity: wl.loadPercent >= 120 ? '高' : '中',
            title: `成员 ${u.name} 当前任务负载达 ${wl.loadPercent}%`,
            reason: `${u.name} 当前承接 ${wl.activeCount} 项进行中工作（${wl.activePoints}/${u.weeklyCapacityPoints} pt），存在交付延期风险。`,
            aiSuggestion: '建议调用智能责任人匹配算法将部分可分流任务重新分配给同部门空闲成员或委派 Agent。',
          });
        }
      }
    }

    // 8. Real Automated Follow-Up & Auto-Escalation through Notification Connector
    if (params?.autoRemind) {
      const cooldownMinutes = params.cooldownMinutes ?? DEFAULT_COOLDOWN_MINUTES;
      const activeRisks = this.db
        .getRiskAlerts()
        .filter((r) => r.status !== '已缓解' && (!allowedDepts || scopedWorkItemIds.has(r.workItemId)));
      const actorId = params.actorId || 'agt-followup';
      const actorName = params.actorName || 'FlowPilot · 自动跟进闭环';

      for (const risk of activeRisks) {
        const wi = workItems.find((w) => w.id === risk.workItemId);
        const owner = this.resolveOwnerRecipient(wi, allUsers);
        const escalationTarget = this.resolveEscalationRecipient(wi, owner, allUsers);

        let updatedRisk = risk;
        let deliveredAny = false;

        // Always send owner reminder (with anti-duplicate cooldown check)
        if (owner) {
          const remindRes = await this.dispatchRiskNotification({
            risk: updatedRisk,
            workItem: wi,
            actionType: '催办',
            recipient: owner,
            note: `自动巡检识别「${updatedRisk.riskType}」：${updatedRisk.reason}`,
            connectorId: params.connectorId,
            cooldownMinutes,
            actorId,
            actorName,
          });
          if (remindRes.skippedDuplicate) {
            skippedDuplicateCount += 1;
          } else if (remindRes.record) {
            notificationsDispatched.push(remindRes.record);
            if (remindRes.record.deliveryStatus === '发送成功') deliveredAny = true;
            updatedRisk = this.appendActionToRisk(updatedRisk, remindRes.actionEntry, deliveredAny);
            autoActionsExecuted.push(
              `${updatedRisk.id} (${updatedRisk.riskType}) -> 催办 ${owner.name} [${remindRes.record.deliveryStatus}]`
            );
          }
        }

        // Auto-escalate high severity risks or persistent overdue risks
        const shouldEscalate =
          updatedRisk.severity === '高' ||
          (updatedRisk.riskType === '已经延期' &&
            updatedRisk.actionsTaken.some((a) => a.actionType === '催办'));

        if (shouldEscalate && escalationTarget) {
          const escRes = await this.dispatchRiskNotification({
            risk: updatedRisk,
            workItem: wi,
            actionType: '升级通知',
            recipient: escalationTarget,
            note: `高优/持续逾期风险自动升级：任务 ${updatedRisk.workItemId}（${updatedRisk.title}）需主管介入协调。`,
            connectorId: params.connectorId,
            cooldownMinutes,
            actorId,
            actorName,
          });
          if (escRes.skippedDuplicate) {
            skippedDuplicateCount += 1;
          } else if (escRes.record) {
            notificationsDispatched.push(escRes.record);
            if (escRes.record.deliveryStatus === '发送成功') deliveredAny = true;
            updatedRisk = this.appendActionToRisk(updatedRisk, escRes.actionEntry, deliveredAny);
            autoActionsExecuted.push(
              `${updatedRisk.id} (${updatedRisk.riskType}) -> 升级通知 ${escalationTarget.name} [${escRes.record.deliveryStatus}]`
            );
          }
        }
      }
    }

    const totalActive = this.db
      .getRiskAlerts()
      .filter((r) => r.status !== '已缓解' && (!allowedDepts || scopedWorkItemIds.has(r.workItemId))).length;
    const deliveredCount = notificationsDispatched.filter((n) => n.deliveryStatus === '发送成功').length;
    const pendingConfigCount = notificationsDispatched.filter((n) => n.deliveryStatus === '待配置连接器').length;
    const failedCount = notificationsDispatched.filter((n) => n.deliveryStatus === '发送失败').length;

    this.security.recordAudit({
      actorType: params?.actorId ? 'human' : 'agent',
      actorId: params?.actorId || 'agt-followup',
      actorName: params?.actorName || 'Beacon · 自动风险扫描引擎',
      category: '催办升级',
      entityType: 'Risk',
      entityId: `SCAN-${Date.now().toString().slice(-5)}`,
      action: '自动化风险巡检与跟进闭环',
      result: failedCount > 0 && deliveredCount === 0 ? '失败' : '成功',
      detail: `扫描 ${workItems.length} 项任务，新识别 ${newlyDetected.length} 条风险，通知调度：成功 ${deliveredCount} / 待配置连接器 ${pendingConfigCount} / 失败 ${failedCount} / 防重跳过 ${skippedDuplicateCount}，活跃风险 ${totalActive} 条。`,
    });

    return {
      scannedWorkItems: workItems.length,
      newlyDetectedCount: newlyDetected.length,
      totalActiveRisks: totalActive,
      detectedRisks: newlyDetected,
      autoActionsExecuted,
      notificationsDispatched,
      skippedDuplicateCount,
    };
  }

  public async executeRiskAction(params: {
    riskId: string;
    actionType: RiskAlert['actionsTaken'][number]['actionType'];
    note: string;
    newAssigneeId?: string;
    acceptanceCriteria?: string;
    connectorId?: string;
    cooldownMinutes?: number;
    force?: boolean;
    actorId: string;
    actorName: string;
    actorAuth?: AuthContext;
  }): Promise<RiskAlert> {
    const risk = this.db.getRiskAlerts().find((r) => r.id === params.riskId);
    if (!risk) throw new Error(`未找到风险预警 ${params.riskId}`);

    const wi = this.db.getWorkItems().find((w) => w.id === risk.workItemId);
    const users = this.db.getUsers();

    // Server-side object-level authorization for ALL risk disposal actions
    if (params.actorAuth) {
      const hasRiskPerm = this.security.hasPermission(params.actorAuth, 'risk:manage');
      const withinScope = wi
        ? this.security.canManageDepartment(params.actorAuth, wi.departmentId)
        : params.actorAuth.role.code === 'EXECUTIVE';
      if (!hasRiskPerm || !withinScope) {
        this.security.recordAudit({
          actorType: 'human',
          actorId: params.actorId,
          actorName: params.actorName,
          category: '权限变更',
          entityType: 'Risk',
          entityId: risk.id,
          action: `风险处置越权拦截 (${params.actionType})`,
          result: '拒绝',
          detail: `${params.actorName}（${params.actorAuth.role.name}）无权对任务 ${risk.workItemId} 执行「${params.actionType}」风险处置，服务端已返回 403。`,
        });
        throw new Error(`权限不足：当前角色无权对任务 ${risk.workItemId} 执行「${params.actionType}」风险处置操作`);
      }
    }

    const ts = nowTimestamp();
    const cooldownMinutes = params.cooldownMinutes ?? DEFAULT_COOLDOWN_MINUTES;
    let finalNote = params.note;
    let nextStatus: RiskAlert['status'] = risk.status;
    let auditResult: '成功' | '失败' = '成功';
    let notificationMeta: Partial<RiskAlert['actionsTaken'][number]> = {};

    if (params.actionType === '催办' || params.actionType === '升级通知') {
      const owner = this.resolveOwnerRecipient(wi, users);
      const targetRecipient =
        params.actionType === '升级通知'
          ? this.resolveEscalationRecipient(wi, owner, users)
          : owner;

      if (!targetRecipient) {
        throw new Error(`任务 ${risk.workItemId} 未找到可接收${params.actionType}的有效通知对象`);
      }

      const dispatch = await this.dispatchRiskNotification({
        risk,
        workItem: wi,
        actionType: params.actionType,
        recipient: targetRecipient,
        note: params.note || `风险 ${risk.id}（${risk.riskType}）需要及时处理`,
        connectorId: params.connectorId,
        cooldownMinutes,
        force: params.force,
        actorId: params.actorId,
        actorName: params.actorName,
      });

      if (dispatch.skippedDuplicate && dispatch.existing) {
        finalNote = `防重复催办拦截：${cooldownMinutes} 分钟内已向 ${targetRecipient.name} 发送过${params.actionType}（上次时间 ${dispatch.existing.sentAt}，状态：${dispatch.existing.deliveryStatus}），本次未重复调用外部通道。`;
        notificationMeta = {
          recipientId: targetRecipient.id,
          recipientName: targetRecipient.name,
          connectorId: dispatch.existing.connectorId,
          connectorName: dispatch.existing.connectorName,
          sentAt: ts,
          deliveryStatus: '已跳过(防重)',
          failureReason: `冷却窗口 (${cooldownMinutes} 分钟) 内避免重复发送`,
        };
      } else if (dispatch.record) {
        const rec = dispatch.record;
        notificationMeta = {
          recipientId: rec.recipientId,
          recipientName: rec.recipientName,
          connectorId: rec.connectorId,
          connectorName: rec.connectorName,
          sentAt: rec.sentAt,
          deliveryStatus: rec.deliveryStatus,
          externalReceiptId: rec.externalReceiptId,
          failureReason: rec.failureReason,
        };
        if (rec.deliveryStatus === '发送成功') {
          finalNote = `已通过「${rec.connectorName}」向 ${rec.recipientName} 真实送达${params.actionType}${
            rec.externalReceiptId ? `（回执 ${rec.externalReceiptId}）` : ''
          }。${params.note || ''}`;
          nextStatus = risk.status === '已缓解' ? '已缓解' : '处理中';
        } else if (rec.deliveryStatus === '待配置连接器') {
          finalNote = `未能送达 ${rec.recipientName}（${rec.connectorName} 状态：待配置连接器）：${rec.failureReason || '缺少外部凭据'}`;
          auditResult = '失败';
        } else {
          finalNote = `向 ${rec.recipientName} 发送${params.actionType}失败（${rec.connectorName}）：${rec.failureReason || '外部通道调用异常'}`;
          auditResult = '失败';
        }
      }
    } else if (params.actionType === '重新分配') {
      if (!wi) throw new Error(`未找到关联任务 ${risk.workItemId}`);
      let targetUserId = params.newAssigneeId;
      if (!targetUserId) {
        const rec = recommendAssignees({
          title: wi.title,
          objective: wi.objective,
          requiredSkills: wi.requiredSkills,
          departmentId: wi.departmentId,
          projectId: wi.projectId,
          users,
          departments: this.db.getDepartments(),
          projects: this.db.getProjects(),
          workItems: this.db.getWorkItems(),
        });
        // When relieving overloaded member, pick a qualified candidate other than the overloaded current assignee
        const candidate =
          risk.riskType === '成员负载异常'
            ? rec.candidates.find((c) => c.userId !== wi.assigneeId && c.currentLoadPercent < 100) ||
              rec.candidates.find((c) => c.userId !== wi.assigneeId)
            : rec.candidates[0];

        if (!rec.suitable || !candidate) {
          throw new Error(rec.noSuitableReason || '无合适空闲候选人可供重新分配');
        }
        targetUserId = candidate.userId;
      }
      const targetUser = users.find((u) => u.id === targetUserId && u.active);
      if (!targetUser) throw new Error(`目标指派人 ${targetUserId} 不存在或已停用`);

      this.db.upsertWorkItem({
        ...wi,
        assigneeType: 'human',
        assigneeId: targetUser.id,
        lastUpdatedAt: ts,
      });
      finalNote = `已将任务 ${wi.id} 重新分配给 ${targetUser.name}（${targetUser.title}）。${params.note || ''}`;
      notificationMeta = {
        recipientId: targetUser.id,
        recipientName: targetUser.name,
      };
      nextStatus = '已缓解';
    } else if (params.actionType === '补齐标准') {
      if (!wi) throw new Error(`未找到关联任务 ${risk.workItemId}`);
      const criteria = String(params.acceptanceCriteria || '').trim();
      if (criteria.length < 4 || hasUncertainPlaceholder(criteria)) {
        throw new Error('补齐后的交付标准至少需要 4 个字符、不得含待定/TBD占位词且必须可量化验证');
      }
      this.db.upsertWorkItem({
        ...wi,
        acceptanceCriteria: criteria,
        lastUpdatedAt: ts,
      });
      finalNote = `已补齐交付标准：「${criteria}」`;
      nextStatus = '已缓解';
    } else if (params.actionType === '人工接管') {
      if (!wi) throw new Error(`未找到关联任务 ${risk.workItemId}`);
      const targetUserId = params.newAssigneeId || params.actorId;
      const targetUser = users.find((u) => u.id === targetUserId && u.active);
      if (!targetUser) throw new Error(`接管人 ${targetUserId} 不存在或已停用`);

      const sevenCheck = validateSevenElements(
        {
          objective: wi.objective,
          ownerId: wi.ownerId,
          startDate: wi.startDate,
          dueDate: wi.dueDate,
          priority: wi.priority,
          acceptanceCriteria: wi.acceptanceCriteria,
          projectId: wi.projectId,
        },
        { users, projects: this.db.getProjects() }
      );
      const nextWiStatus = sevenCheck.valid ? '进行中' : '待确认';

      this.db.upsertWorkItem({
        ...wi,
        assigneeType: 'human',
        assigneeId: targetUser.id,
        status: nextWiStatus,
        lastUpdatedAt: ts,
      });

      const targetExec =
        (risk.executionId
          ? this.db.getExecutions().find((e) => e.id === risk.executionId)
          : undefined) ||
        this.db
          .getExecutions()
          .find((e) => e.workItemId === wi.id && ['失败', '执行中', '已暂停'].includes(e.status));

      if (targetExec) {
        this.db.upsertExecution({
          ...targetExec,
          status: '已人工接管',
          humanInterventions: [
            ...targetExec.humanInterventions,
            {
              id: `hi-${Date.now()}`,
              timestamp: ts,
              userId: params.actorId,
              action: '风控中心人工接管',
              note: params.note || `移交 ${targetUser.name} 人工接管`,
            },
          ],
        });
        const ag = this.db.getAgents().find((a) => a.id === targetExec.agentId);
        if (ag) {
          this.db.upsertAgent({ ...ag, status: '空闲', currentWorkItemId: null });
        }
      }
      finalNote = `已移交 ${targetUser.name} 人工接管任务 ${wi.id}${targetExec ? ` 并终止异常执行 ${targetExec.id}` : ''}${
        sevenCheck.valid ? '' : `（${formatSevenElementsError(sevenCheck, '因七要素未补齐，任务保持待确认状态')}）`
      }。${params.note || ''}`;
      notificationMeta = {
        recipientId: targetUser.id,
        recipientName: targetUser.name,
      };
      nextStatus = '已缓解';
    } else if (params.actionType === 'Agent重试') {
      const targetExec =
        (risk.executionId
          ? this.db.getExecutions().find((e) => e.id === risk.executionId)
          : undefined) ||
        this.db.getExecutions().find((e) => e.workItemId === risk.workItemId && e.status === '失败');

      if (!targetExec) {
        throw new Error(`风险 ${risk.id} 未关联可重试的失败 Agent 执行实例`);
      }

      if (wi) {
        const sevenCheck = validateSevenElements(
          {
            objective: wi.objective,
            ownerId: wi.ownerId,
            startDate: wi.startDate,
            dueDate: wi.dueDate,
            priority: wi.priority,
            acceptanceCriteria: wi.acceptanceCriteria,
            projectId: wi.projectId,
          },
          { users, projects: this.db.getProjects() }
        );
        if (!sevenCheck.valid) {
          throw new Error(formatSevenElementsError(sevenCheck, '任务七要素不完整，阻断 Agent 重试进入进行中状态'));
        }
      }

      const steps = targetExec.steps.map((s) =>
        s.status === '失败' ? { ...s, status: '执行中' as const, timestamp: ts } : s
      );
      this.db.upsertExecution({
        ...targetExec,
        status: '执行中',
        retryCount: targetExec.retryCount + 1,
        failureReason: undefined,
        steps,
        humanInterventions: [
          ...targetExec.humanInterventions,
          {
            id: `hi-${Date.now()}`,
            timestamp: ts,
            userId: params.actorId,
            action: '风控触发 Agent 重试',
            note: params.note || `第 ${targetExec.retryCount + 1} 次重试`,
          },
        ],
      });
      if (wi) this.db.upsertWorkItem({ ...wi, status: '进行中', lastUpdatedAt: ts });
      const ag = this.db.getAgents().find((a) => a.id === targetExec.agentId);
      if (ag) this.db.upsertAgent({ ...ag, status: '运行中', currentWorkItemId: targetExec.workItemId });

      finalNote = `已对执行实例 ${targetExec.id} 触发第 ${targetExec.retryCount + 1} 次 Agent 重试，任务恢复为进行中。${params.note || ''}`;
      nextStatus = '处理中';
    } else if (params.actionType === '暂停执行') {
      const targetExec =
        (risk.executionId
          ? this.db.getExecutions().find((e) => e.id === risk.executionId)
          : undefined) ||
        this.db.getExecutions().find((e) => e.workItemId === risk.workItemId && e.status === '执行中');
      if (!targetExec) {
        throw new Error(`风险 ${risk.id} 未关联运行中的 Agent 执行实例`);
      }
      this.db.upsertExecution({
        ...targetExec,
        status: '已暂停',
        humanInterventions: [
          ...targetExec.humanInterventions,
          {
            id: `hi-${Date.now()}`,
            timestamp: ts,
            userId: params.actorId,
            action: '风控暂停执行',
            note: params.note || '风控人工暂停排查',
          },
        ],
      });
      finalNote = `已暂停执行实例 ${targetExec.id}。${params.note || ''}`;
      nextStatus = '处理中';
    }

    const updated: RiskAlert = {
      ...risk,
      status: nextStatus,
      actionsTaken: [
        ...risk.actionsTaken,
        {
          id: `ra-${Date.now()}-${Math.floor(Math.random() * 100)}`,
          timestamp: ts,
          actorName: params.actorName,
          actionType: params.actionType,
          note: finalNote || `已执行 ${params.actionType}`,
          ...notificationMeta,
        },
      ],
    };
    this.db.upsertRiskAlert(updated);

    this.security.recordAudit({
      actorType: 'human',
      actorId: params.actorId,
      actorName: params.actorName,
      category: '催办升级',
      entityType: 'Risk',
      entityId: risk.id,
      action: `风险干预：${params.actionType}`,
      result: auditResult,
      detail: finalNote || `对风险 ${risk.id} 执行了「${params.actionType}」动作。`,
    });

    return updated;
  }

  private async dispatchRiskNotification(params: {
    risk: RiskAlert;
    workItem?: WorkItem;
    actionType: '催办' | '升级通知';
    recipient: User;
    note: string;
    connectorId?: string;
    cooldownMinutes: number;
    force?: boolean;
    actorId: string;
    actorName: string;
  }): Promise<{
    skippedDuplicate: boolean;
    existing?: RiskNotificationRecord;
    record?: RiskNotificationRecord;
    actionEntry: RiskAlert['actionsTaken'][number];
  }> {
    const nowMs = Date.now();
    const sentAt = nowTimestamp();
    const cooldownMs = Math.max(0, params.cooldownMinutes) * 60 * 1000;

    // 1. Anti-duplicate cooldown check (persisted in SQLite risk_notifications)
    if (!params.force && cooldownMs > 0) {
      const existing = this.db.findRecentRiskNotification({
        riskId: params.risk.id,
        actionType: params.actionType,
        recipientId: params.recipient.id,
        sinceMs: nowMs - cooldownMs,
      });
      if (existing) {
        return {
          skippedDuplicate: true,
          existing,
          actionEntry: {
            id: `ra-skip-${nowMs}`,
            timestamp: sentAt,
            actorName: params.actorName,
            actionType: params.actionType,
            note: `冷却窗口内已向 ${params.recipient.name} 发送过${params.actionType}，自动跳过防重复催办`,
            recipientId: params.recipient.id,
            recipientName: params.recipient.name,
            connectorId: existing.connectorId,
            connectorName: existing.connectorName,
            sentAt,
            deliveryStatus: '已跳过(防重)',
            failureReason: `上次发送：${existing.sentAt}（${existing.deliveryStatus}）`,
          },
        };
      }
    }

    // 2. Resolve real notification connector
    const connector = this.resolveNotificationConnector(params.connectorId);
    const windowBucket = cooldownMs > 0 ? Math.floor(nowMs / cooldownMs) : nowMs;
    const idemKey = `risk-notify:${params.risk.id}:${params.actionType}:${params.recipient.id}:${
      params.force ? nowMs : windowBucket
    }`;

    let deliveryStatus: RiskNotificationDeliveryStatus = '发送失败';
    let externalReceiptId: string | undefined;
    let failureReason: string | undefined;

    if (!connector) {
      deliveryStatus = '待配置连接器';
      failureReason = '未找到任何可用的消息通知连接器（钉钉/飞书/企业微信），请在集成中心配置。';
    } else {
      try {
        const res = await this.connectorManager.sendOutboundMessage({
          connectorId: connector.id,
          entityId: params.risk.workItemId,
          title: `[${params.actionType}] ${params.risk.title}`,
          status: `${params.risk.riskType} · ${params.risk.severity}危`,
          summary: `${params.note}（任务：${params.workItem?.title || params.risk.workItemId}，通知对象：${params.recipient.name}）`,
          recipient: params.recipient.email || params.recipient.name,
          idempotencyKey: idemKey,
          actorId: params.actorId,
          actorName: params.actorName,
        });

        // STRICT: Only when external system confirms receipt (delivered === true) can status be '发送成功'
        if (res.delivered) {
          deliveryStatus = '发送成功';
          externalReceiptId = res.externalReceiptId;
        } else if (res.mode === 'external_env_required') {
          deliveryStatus = '待配置连接器';
          failureReason = res.message;
        } else {
          deliveryStatus = '发送失败';
          failureReason = res.message;
        }
      } catch (err) {
        deliveryStatus = '发送失败';
        failureReason = err instanceof Error ? err.message : String(err);
      }
    }

    const record: RiskNotificationRecord = {
      id: `RNF-${nowMs.toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`,
      riskId: params.risk.id,
      workItemId: params.risk.workItemId,
      actionType: params.actionType,
      recipientId: params.recipient.id,
      recipientName: params.recipient.name,
      connectorId: connector?.id || 'unconfigured',
      connectorName: connector?.name || '未配置通知连接器',
      sentAt,
      sentAtMs: nowMs,
      deliveryStatus,
      externalReceiptId,
      failureReason,
      idempotencyKey: idemKey,
    };
    this.db.insertRiskNotification(record);

    const actionEntry: RiskAlert['actionsTaken'][number] = {
      id: `ra-${nowMs}-${Math.floor(Math.random() * 100)}`,
      timestamp: sentAt,
      actorName: params.actorName,
      actionType: params.actionType,
      note:
        deliveryStatus === '发送成功'
          ? `已通过「${record.connectorName}」向 ${record.recipientName} 真实送达${params.actionType}${
              externalReceiptId ? `（回执 ${externalReceiptId}）` : ''
            }`
          : deliveryStatus === '待配置连接器'
            ? `向 ${record.recipientName} 发送${params.actionType}未送达（待配置连接器 ${record.connectorName}）：${failureReason}`
            : `向 ${record.recipientName} 发送${params.actionType}失败（${record.connectorName}）：${failureReason}`,
      recipientId: record.recipientId,
      recipientName: record.recipientName,
      connectorId: record.connectorId,
      connectorName: record.connectorName,
      sentAt: record.sentAt,
      deliveryStatus: record.deliveryStatus,
      externalReceiptId: record.externalReceiptId,
      failureReason: record.failureReason,
    };

    return { skippedDuplicate: false, record, actionEntry };
  }

  private appendActionToRisk(
    risk: RiskAlert,
    actionEntry: RiskAlert['actionsTaken'][number],
    transitionToInProgress: boolean
  ): RiskAlert {
    const nextStatus: RiskAlert['status'] =
      risk.status === '已缓解'
        ? '已缓解'
        : transitionToInProgress
          ? '处理中'
          : risk.status;
    const updated: RiskAlert = {
      ...risk,
      status: nextStatus,
      actionsTaken: [...risk.actionsTaken, actionEntry],
    };
    this.db.upsertRiskAlert(updated);
    return updated;
  }

  private resolveNotificationConnector(preferredConnectorId?: string): Source | undefined {
    const sources = this.db.getSources();
    if (preferredConnectorId) {
      return sources.find((s) => s.id === preferredConnectorId || s.code === preferredConnectorId);
    }
    const diagnostics = this.connectorManager.getDiagnostics();
    const readyMessaging = diagnostics.find(
      (d) => MESSAGING_CONNECTOR_IDS.includes(d.id) && d.credentialCheck.ready
    );
    if (readyMessaging) {
      return sources.find((s) => s.id === readyMessaging.id);
    }
    return sources.find((s) => MESSAGING_CONNECTOR_IDS.includes(s.id));
  }

  private resolveOwnerRecipient(wi: WorkItem | undefined, users: User[]): User | undefined {
    if (!wi) return users.find((u) => u.active);
    return (
      users.find((u) => u.id === wi.ownerId && u.active) ||
      (wi.assigneeType === 'human' ? users.find((u) => u.id === wi.assigneeId && u.active) : undefined)
    );
  }

  private resolveEscalationRecipient(
    wi: WorkItem | undefined,
    owner: User | undefined,
    users: User[]
  ): User | undefined {
    const departments = this.db.getDepartments();
    const dept = departments.find((d) => d.id === wi?.departmentId);
    const manager = users.find((u) => u.id === dept?.managerId && u.active);
    if (manager && manager.id !== owner?.id) {
      return manager;
    }
    const execRole = this.db.getRoles().find((r) => r.code === 'EXECUTIVE');
    const exec = execRole ? users.find((u) => u.roleId === execRole.id && u.active) : undefined;
    return exec || manager;
  }
}
