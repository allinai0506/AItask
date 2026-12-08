import {
  Approval, Evidence, Execution, RiskAlert, RiskNotificationDeliveryStatus, RiskNotificationRecord, RiskType, Source, User, WorkItem,
} from '../../src/types/domain';
import { addDaysStr, computeAllUserWorkloads, getTodayStr } from '../../src/utils/metrics';
import { ConnectorManager } from '../connectors/connectorAndWorkflowEngine';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, SecurityService } from '../security/auditAndRbac';
import { recommendAssignees } from '../skills/assigneeMatcher';
import { formatSevenElementsError, hasUncertainPlaceholder, validateSevenElements } from '../skills/sevenElements';

export interface RiskScanSummary {
  scannedWorkItems: number; newlyDetectedCount: number; totalActiveRisks: number;
  detectedRisks: RiskAlert[]; autoActionsExecuted: string[];
  notificationsDispatched: RiskNotificationRecord[]; skippedDuplicateCount: number;
}

const DEFAULT_COOLDOWN_MINUTES = 60;
const MESSAGING_CONNECTOR_IDS = ['src-dingtalk', 'src-feishu', 'src-wecom'];
const AUTO_REMIND_CONCURRENCY = 6;

export class AutomatedRiskMonitor {
  private notifySeq = 0;

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly connectorManager: ConnectorManager
  ) {}

  public async scanAndFollowUp(params?: {
    autoRemind?: boolean; connectorId?: string; cooldownMinutes?: number;
    actorId?: string; actorName?: string; allowedDepartmentIds?: string[] | null;
  }): Promise<RiskScanSummary> {
    const today = getTodayStr(), soonDate = addDaysStr(2, today), ts = nowTimestamp();
    const allWorkItems = this.db.getWorkItems();
    const allowedDepts = params?.allowedDepartmentIds ? new Set(params.allowedDepartmentIds) : null;
    const workItems = allowedDepts ? allWorkItems.filter((w) => allowedDepts.has(w.departmentId)) : allWorkItems;
    const scopedWorkItemIds = new Set(workItems.map((w) => w.id));
    const dependencies = this.db.getDependencies();
    const executions = this.db.getExecutions();
    const approvals = this.db.getApprovals();
    const evidence = this.db.getEvidence();
    const allUsers = this.db.getUsers();
    const users = allowedDepts ? allUsers.filter((u) => allowedDepts.has(u.departmentId)) : allUsers;
    const existingRisks = this.db.getRiskAlerts();

    const newlyDetected: RiskAlert[] = [], autoActionsExecuted: string[] = [], notificationsDispatched: RiskNotificationRecord[] = [];
    let skippedDuplicateCount = 0;

    // Pre-build O(1) indexes once instead of O(n^2) nested .find()/.filter()/.some() scans
    const activeRiskKeys = new Set<string>();
    for (const r of existingRisks) {
      if (r.status !== '已缓解') activeRiskKeys.add(`${r.workItemId}::${r.riskType}`);
    }

    const workItemById = new Map<string, WorkItem>();
    const firstActiveHumanTaskByUserId = new Map<string, WorkItem>();
    for (const w of workItems) {
      workItemById.set(w.id, w);
      if (w.status !== '已完成' && w.status !== '已取消' && w.assigneeType === 'human' && w.assigneeId && !firstActiveHumanTaskByUserId.has(w.assigneeId)) {
        firstActiveHumanTaskByUserId.set(w.assigneeId, w);
      }
    }

    const blockingPrereqsByTarget = new Map<string, WorkItem[]>();
    for (const d of dependencies) {
      if (d.type !== 'blocks') continue;
      const prereq = workItemById.get(d.fromWorkItemId);
      if (!prereq || prereq.status === '已完成') continue;
      let list = blockingPrereqsByTarget.get(d.toWorkItemId);
      if (!list) { list = []; blockingPrereqsByTarget.set(d.toWorkItemId, list); }
      list.push(prereq);
    }

    const failedExecByWiId = new Map<string, Execution>();
    for (const ex of executions) {
      if (ex.status === '失败' && !failedExecByWiId.has(ex.workItemId)) {
        failedExecByWiId.set(ex.workItemId, ex);
      }
    }

    const rejectedApprovalByWiId = new Map<string, Approval>();
    for (const a of approvals) {
      if (a.targetType === 'work_acceptance' && a.status === '已驳回' && !rejectedApprovalByWiId.has(a.targetId)) {
        rejectedApprovalByWiId.set(a.targetId, a);
      }
    }

    const rejectedEvidenceByWiId = new Map<string, Evidence>();
    for (const ev of evidence) {
      if (ev.relatedWorkItemId && ev.type === '验收记录' && /退回|驳回/.test(ev.title) && !rejectedEvidenceByWiId.has(ev.relatedWorkItemId)) {
        rejectedEvidenceByWiId.set(ev.relatedWorkItemId, ev);
      }
    }

    const riskIdPrefix = `RISK-${Date.now().toString().slice(-5)}`;
    const pushRisk = (alert: Omit<RiskAlert, 'id' | 'detectedAt' | 'status' | 'actionsTaken'>) => {
      const key = `${alert.workItemId}::${alert.riskType}`;
      if (activeRiskKeys.has(key)) return;
      activeRiskKeys.add(key);
      const fullAlert: RiskAlert = { ...alert, id: `${riskIdPrefix}-${newlyDetected.length + 1}`, detectedAt: ts, status: '待处理', actionsTaken: [] };
      newlyDetected.push(fullAlert);
    };

    for (const wi of workItems) {
      if (wi.status === '已完成' || wi.status === '已取消') continue;
      if (wi.dueDate && wi.dueDate < today) {
        pushRisk({ workItemId: wi.id, riskType: '已经延期', severity: wi.priority === 'P0' || wi.priority === 'P1' ? '高' : '中', title: `${wi.id} 已超过截止日期 (${wi.dueDate})`, reason: `任务「${wi.title}」截止日为 ${wi.dueDate}，当前仍处于「${wi.status}」状态。`, aiSuggestion: '建议立即催办责任人并评估是否需要重新分配或拆分并行子任务抢工期。' });
      } else if (wi.dueDate && wi.dueDate <= soonDate) {
        pushRisk({ workItemId: wi.id, riskType: '即将延期', severity: wi.priority === 'P0' ? '高' : '中', title: `${wi.id} 将在 48 小时内到期 (${wi.dueDate})`, reason: `任务「${wi.title}」临近截止日期 ${wi.dueDate}，当前状态「${wi.status}」。`, aiSuggestion: '建议提前核对交付物进度，必要时开启 Agent 辅助加速交付。' });
      }

      const unfinishedPrereqs = blockingPrereqsByTarget.get(wi.id);
      if (unfinishedPrereqs && unfinishedPrereqs.length > 0) {
        pushRisk({ workItemId: wi.id, riskType: '前置条件未满足', severity: '高', title: `${wi.id} 前置依赖任务尚未完成`, reason: `依赖前置任务 ${unfinishedPrereqs.map((u) => `${u.id}(${u.status})`).join('、')} 尚未完成。`, aiSuggestion: '建议先推动前置阻塞任务责任人释放依赖，或由调度 Skill 进行路径重规划。' });
      }
      if (wi.status === '阻塞') {
        pushRisk({ workItemId: wi.id, riskType: '依赖任务阻塞', severity: '高', title: `${wi.id} 处于阻塞状态等待解除`, reason: `任务「${wi.title}」当前状态为「阻塞」，需跨部门协调或人工决策解除卡点。`, aiSuggestion: '建议升级通知部门主管协调外部卡点，或拆解非阻塞子任务先行推进。' });
      }
      const failedExec = failedExecByWiId.get(wi.id);
      if (failedExec) {
        pushRisk({ workItemId: wi.id, executionId: failedExec.id, riskType: '执行失败', severity: '高', title: `${wi.id} Agent 执行失败 (${failedExec.id})`, reason: failedExec.failureReason || '执行步骤返回异常状态，需要重试、重规划或人工接管。', aiSuggestion: '建议触发「Agent 重试」或「AI 动态重规划」避开故障步骤，必要时由责任人直接人工接管。' });
      }
      if (wi.status === '待验收' && !wi.evidenceIds.length && !wi.attachments.length) {
        pushRisk({ workItemId: wi.id, riskType: '交付物缺失', severity: '中', title: `${wi.id} 待验收但未挂载交付证据`, reason: '任务已进入「待验收」状态，但证据库与附件列表均为空，无法支撑可审计验收。', aiSuggestion: '请要求执行人补交交付产物或执行报告后再执行验收终审。' });
      }
      const rejectedApproval = rejectedApprovalByWiId.get(wi.id);
      const rejectedEvidence = rejectedEvidenceByWiId.get(wi.id);
      if (rejectedApproval || rejectedEvidence) {
        pushRisk({ workItemId: wi.id, riskType: '验收被退回', severity: '中', title: `${wi.id} 验收被退回需限期整改`, reason: `验收意见：${rejectedApproval?.comment || rejectedEvidence?.summary || '交付物未达到交付标准，已退回修订'}。`, aiSuggestion: '建议对照交付标准逐项核查缺陷并重新提交验收证据。' });
      }
      if (!wi.ownerId) {
        pushRisk({ workItemId: wi.id, riskType: '缺少负责人', severity: '高', title: `${wi.id} 缺少明确责任人`, reason: '任务未明确指定责任人，存在无人跟进风险。', aiSuggestion: '建议调用智能责任人匹配算法分配最合适的责任人。' });
      }
      if (!wi.acceptanceCriteria || wi.acceptanceCriteria.trim().length < 4) {
        pushRisk({ workItemId: wi.id, riskType: '缺少交付标准', severity: '中', title: `${wi.id} 缺少可验收交付标准`, reason: '任务未定义可量化交付标准，无法完成规范验收闭环。', aiSuggestion: '建议由责任人补齐交付标准后再推进至验收阶段。' });
      }
    }

    const activeUsers = users.filter((usr) => usr.active);
    const workloadsByUserId = computeAllUserWorkloads(activeUsers, workItems);
    for (const u of activeUsers) {
      const wl = workloadsByUserId.get(u.id)!;
      if (wl.loadPercent < 100) continue;
      const heavyTask = firstActiveHumanTaskByUserId.get(u.id);
      if (heavyTask) {
        pushRisk({ workItemId: heavyTask.id, riskType: '成员负载异常', severity: wl.loadPercent >= 120 ? '高' : '中', title: `成员 ${u.name} 当前任务负载达 ${wl.loadPercent}%`, reason: `${u.name} 当前承接 ${wl.activeCount} 项进行中工作（${wl.activePoints}/${u.weeklyCapacityPoints} pt），存在交付延期风险。`, aiSuggestion: '建议调用智能责任人匹配算法将部分可分流任务重新分配给同部门空闲成员或委派 Agent。' });
      }
    }

    // Persist all newly detected risk alerts in a single SQLite transaction (1 WAL commit instead of N)
    if (newlyDetected.length > 0) {
      this.db.upsertRiskAlertsBatch(newlyDetected);
    }

    let skippedUnconfiguredChannel = false;
    if (params?.autoRemind) {
      const targetConnector = this.resolveNotificationConnector(params.connectorId);
      if (!targetConnector) {
        skippedUnconfiguredChannel = true;
      } else {
        const cooldownMinutes = params.cooldownMinutes ?? DEFAULT_COOLDOWN_MINUTES;
        const activeRisks = this.db.getRiskAlerts().filter((r) => r.status !== '已缓解' && (!allowedDepts || scopedWorkItemIds.has(r.workItemId)));
        const actorId = params.actorId || 'agt-followup', actorName = params.actorName || 'FlowPilot · 自动跟进闭环';
        const recipientIdx = this.buildRecipientLookup(allUsers);

        type PerRiskOutcome = {
          actions: string[];
          records: RiskNotificationRecord[];
          skipped: number;
        };
        const perRiskOutcomes: PerRiskOutcome[] = new Array(activeRisks.length);
        let cursor = 0;

        const worker = async () => {
          while (cursor < activeRisks.length) {
            const idx = cursor++;
            const risk = activeRisks[idx];
            const outcome: PerRiskOutcome = { actions: [], records: [], skipped: 0 };
            const wi = workItemById.get(risk.workItemId);
            const owner = this.resolveOwnerRecipientIndexed(wi, recipientIdx);
            const escalationTarget = this.resolveEscalationRecipientIndexed(wi, owner, recipientIdx);
            let updatedRisk = risk, deliveredAny = false;

            const runNotify = async (actionType: '催办' | '升级通知', recipient: User, note: string) => {
              const res = await this.dispatchRiskNotification({ risk: updatedRisk, workItem: wi, actionType, recipient, note, connectorId: params.connectorId || targetConnector.id, cooldownMinutes, actorId, actorName });
              if (res.skippedDuplicate) outcome.skipped += 1;
              else if (res.record) {
                outcome.records.push(res.record);
                if (res.record.deliveryStatus === '发送成功') deliveredAny = true;
                updatedRisk = this.appendActionToRisk(updatedRisk, res.actionEntry, deliveredAny);
                outcome.actions.push(`${updatedRisk.id} (${updatedRisk.riskType}) -> ${actionType} ${recipient.name} [${res.record.deliveryStatus}]`);
              }
            };

            if (owner) await runNotify('催办', owner, `自动巡检识别「${updatedRisk.riskType}」：${updatedRisk.reason}`);
            const shouldEscalate = updatedRisk.severity === '高' || (updatedRisk.riskType === '已经延期' && updatedRisk.actionsTaken.some((a) => a.actionType === '催办'));
            if (shouldEscalate && escalationTarget) {
              await runNotify('升级通知', escalationTarget, `高优/持续逾期风险自动升级：任务 ${updatedRisk.workItemId}（${updatedRisk.title}）需主管介入协调。`);
            }
            perRiskOutcomes[idx] = outcome;
          }
        };

        const workerCount = Math.min(AUTO_REMIND_CONCURRENCY, activeRisks.length);
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
        for (const out of perRiskOutcomes) {
          if (!out) continue;
          skippedDuplicateCount += out.skipped;
          autoActionsExecuted.push(...out.actions);
          notificationsDispatched.push(...out.records);
        }
      }
    }

    const totalActive = this.db.getRiskAlerts().filter((r) => r.status !== '已缓解' && (!allowedDepts || scopedWorkItemIds.has(r.workItemId))).length;
    const deliveredCount = notificationsDispatched.filter((n) => n.deliveryStatus === '发送成功').length;
    const pendingConfigCount = notificationsDispatched.filter((n) => n.deliveryStatus === '待配置连接器').length;
    const failedCount = notificationsDispatched.filter((n) => n.deliveryStatus === '发送失败').length;

    this.security.recordAudit({
      actorType: params?.actorId ? 'human' : 'agent', actorId: params?.actorId || 'agt-followup',
      actorName: params?.actorName || 'Beacon · 自动风险扫描引擎', category: '催办升级', entityType: 'Risk',
      entityId: `SCAN-${Date.now().toString().slice(-5)}`, action: '自动化风险巡检与跟进闭环',
      result: failedCount > 0 && deliveredCount === 0 ? '失败' : '成功',
      detail: skippedUnconfiguredChannel
        ? `扫描 ${workItems.length} 项任务，新识别 ${newlyDetected.length} 条风险；当前未配置任何已就绪的消息通道（钉钉/飞书/企业微信），已跳过自动外部催办（未写入无效跨系统事务），活跃风险 ${totalActive} 条。`
        : `扫描 ${workItems.length} 项任务，新识别 ${newlyDetected.length} 条风险，通知调度：成功 ${deliveredCount} / 待配置连接器 ${pendingConfigCount} / 失败 ${failedCount} / 防重跳过 ${skippedDuplicateCount}，活跃风险 ${totalActive} 条。`,
    });
    return { scannedWorkItems: workItems.length, newlyDetectedCount: newlyDetected.length, totalActiveRisks: totalActive, detectedRisks: newlyDetected, autoActionsExecuted, notificationsDispatched, skippedDuplicateCount };
  }

  public async executeRiskAction(params: {
    riskId: string; actionType: RiskAlert['actionsTaken'][number]['actionType']; note: string;
    newAssigneeId?: string; acceptanceCriteria?: string; connectorId?: string; cooldownMinutes?: number;
    force?: boolean; actorId: string; actorName: string; actorAuth?: AuthContext;
  }): Promise<RiskAlert> {
    const risk = this.db.getRiskAlerts().find((r) => r.id === params.riskId);
    if (!risk) throw new Error(`未找到风险预警 ${params.riskId}`);
    const wi = this.db.getWorkItems().find((w) => w.id === risk.workItemId);
    const users = this.db.getUsers();

    if (params.actorAuth) {
      const withinScope = wi ? this.security.canManageDepartment(params.actorAuth, wi.departmentId) : params.actorAuth.role.code === 'EXECUTIVE';
      if (!this.security.hasPermission(params.actorAuth, 'risk:manage') || !withinScope) {
        this.security.recordAudit({
          actorType: 'human', actorId: params.actorId, actorName: params.actorName, category: '权限变更',
          entityType: 'Risk', entityId: risk.id, action: `风险处置越权拦截 (${params.actionType})`, result: '拒绝',
          detail: `${params.actorName}（${params.actorAuth.role.name}）无权对任务 ${risk.workItemId} 执行「${params.actionType}」风险处置，服务端已返回 403。`,
        });
        throw new Error(`权限不足：当前角色无权对任务 ${risk.workItemId} 执行「${params.actionType}」风险处置操作`);
      }
    }

    const ts = nowTimestamp(), cooldownMinutes = params.cooldownMinutes ?? DEFAULT_COOLDOWN_MINUTES;
    let finalNote = params.note, nextStatus: RiskAlert['status'] = risk.status, auditResult: '成功' | '失败' = '成功';
    let notificationMeta: Partial<RiskAlert['actionsTaken'][number]> = {};

    if (params.actionType === '催办' || params.actionType === '升级通知') {
      const owner = this.resolveOwnerRecipient(wi, users);
      const targetRecipient = params.actionType === '升级通知' ? this.resolveEscalationRecipient(wi, owner, users) : owner;
      if (!targetRecipient) throw new Error(`任务 ${risk.workItemId} 未找到可接收${params.actionType}的有效通知对象`);
      const dispatch = await this.dispatchRiskNotification({
        risk, workItem: wi, actionType: params.actionType, recipient: targetRecipient,
        note: params.note || `风险 ${risk.id}（${risk.riskType}）需要及时处理`, connectorId: params.connectorId,
        cooldownMinutes, force: params.force, actorId: params.actorId, actorName: params.actorName,
      });
      if (dispatch.skippedDuplicate && dispatch.existing) {
        finalNote = `防重复催办拦截：${cooldownMinutes} 分钟内已向 ${targetRecipient.name} 发送过${params.actionType}（上次时间 ${dispatch.existing.sentAt}，状态：${dispatch.existing.deliveryStatus}），本次未重复调用外部通道。`;
        notificationMeta = { recipientId: targetRecipient.id, recipientName: targetRecipient.name, connectorId: dispatch.existing.connectorId, connectorName: dispatch.existing.connectorName, sentAt: ts, deliveryStatus: '已跳过(防重)', failureReason: `冷却窗口 (${cooldownMinutes} 分钟) 内避免重复发送` };
      } else if (dispatch.record) {
        const rec = dispatch.record;
        notificationMeta = { recipientId: rec.recipientId, recipientName: rec.recipientName, connectorId: rec.connectorId, connectorName: rec.connectorName, sentAt: rec.sentAt, deliveryStatus: rec.deliveryStatus, externalReceiptId: rec.externalReceiptId, failureReason: rec.failureReason };
        if (rec.deliveryStatus === '发送成功') {
          finalNote = `已通过「${rec.connectorName}」向 ${rec.recipientName} 真实送达${params.actionType}${rec.externalReceiptId ? `（回执 ${rec.externalReceiptId}）` : ''}。${params.note || ''}`;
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
        const rec = recommendAssignees({ title: wi.title, objective: wi.objective, requiredSkills: wi.requiredSkills, departmentId: wi.departmentId, projectId: wi.projectId, users, departments: this.db.getDepartments(), projects: this.db.getProjects(), workItems: this.db.getWorkItems() });
        const candidate = risk.riskType === '成员负载异常'
          ? rec.candidates.find((c) => c.userId !== wi.assigneeId && c.currentLoadPercent < 100) || rec.candidates.find((c) => c.userId !== wi.assigneeId)
          : rec.candidates[0];
        if (!rec.suitable || !candidate) throw new Error(rec.noSuitableReason || '无合适空闲候选人可供重新分配');
        targetUserId = candidate.userId;
      }
      const targetUser = users.find((u) => u.id === targetUserId && u.active);
      if (!targetUser) throw new Error(`目标指派人 ${targetUserId} 不存在或已停用`);
      this.db.upsertWorkItem({ ...wi, assigneeType: 'human', assigneeId: targetUser.id, lastUpdatedAt: ts });
      finalNote = `已将任务 ${wi.id} 重新分配给 ${targetUser.name}（${targetUser.title}）。${params.note || ''}`;
      notificationMeta = { recipientId: targetUser.id, recipientName: targetUser.name };
      nextStatus = '已缓解';
    } else if (params.actionType === '补齐标准') {
      if (!wi) throw new Error(`未找到关联任务 ${risk.workItemId}`);
      const criteria = String(params.acceptanceCriteria || '').trim();
      if (criteria.length < 4 || hasUncertainPlaceholder(criteria)) throw new Error('补齐后的交付标准至少需要 4 个字符、不得含待定/TBD占位词且必须可量化验证');
      this.db.upsertWorkItem({ ...wi, acceptanceCriteria: criteria, lastUpdatedAt: ts });
      finalNote = `已补齐交付标准：「${criteria}」`;
      nextStatus = '已缓解';
    } else if (params.actionType === '人工接管') {
      if (!wi) throw new Error(`未找到关联任务 ${risk.workItemId}`);
      const targetUserId = params.newAssigneeId || params.actorId;
      const targetUser = users.find((u) => u.id === targetUserId && u.active);
      if (!targetUser) throw new Error(`接管人 ${targetUserId} 不存在或已停用`);
      const sevenCheck = validateSevenElements(wi, { users, projects: this.db.getProjects() });
      this.db.upsertWorkItem({ ...wi, assigneeType: 'human', assigneeId: targetUser.id, status: sevenCheck.valid ? '进行中' : '待确认', lastUpdatedAt: ts });
      const targetExec = (risk.executionId ? this.db.getExecutions().find((e) => e.id === risk.executionId) : undefined) || this.db.getExecutions().find((e) => e.workItemId === wi.id && ['失败', '执行中', '已暂停'].includes(e.status));
      if (targetExec) {
        this.db.upsertExecution({ ...targetExec, status: '已人工接管', humanInterventions: [...targetExec.humanInterventions, { id: `hi-${Date.now()}`, timestamp: ts, userId: params.actorId, action: '风控中心人工接管', note: params.note || `移交 ${targetUser.name} 人工接管` }] });
        const ag = this.db.getAgents().find((a) => a.id === targetExec.agentId);
        if (ag) this.db.upsertAgent({ ...ag, status: '空闲', currentWorkItemId: null });
      }
      finalNote = `已移交 ${targetUser.name} 人工接管任务 ${wi.id}${targetExec ? ` 并终止异常执行 ${targetExec.id}` : ''}${sevenCheck.valid ? '' : `（${formatSevenElementsError(sevenCheck, '因七要素未补齐，任务保持待确认状态')}）`}。${params.note || ''}`;
      notificationMeta = { recipientId: targetUser.id, recipientName: targetUser.name };
      nextStatus = '已缓解';
    } else if (params.actionType === 'Agent重试') {
      const targetExec = (risk.executionId ? this.db.getExecutions().find((e) => e.id === risk.executionId) : undefined) || this.db.getExecutions().find((e) => e.workItemId === risk.workItemId && e.status === '失败');
      if (!targetExec) throw new Error(`风险 ${risk.id} 未关联可重试的失败 Agent 执行实例`);
      if (wi) {
        const sevenCheck = validateSevenElements(wi, { users, projects: this.db.getProjects() });
        if (!sevenCheck.valid) throw new Error(formatSevenElementsError(sevenCheck, '任务七要素不完整，阻断 Agent 重试进入进行中状态'));
      }
      this.db.upsertExecution({
        ...targetExec, status: '执行中', retryCount: targetExec.retryCount + 1, failureReason: undefined,
        steps: targetExec.steps.map((s) => (s.status === '失败' ? { ...s, status: '执行中' as const, timestamp: ts } : s)),
        humanInterventions: [...targetExec.humanInterventions, { id: `hi-${Date.now()}`, timestamp: ts, userId: params.actorId, action: '风控触发 Agent 重试', note: params.note || `第 ${targetExec.retryCount + 1} 次重试` }],
      });
      if (wi) this.db.upsertWorkItem({ ...wi, status: '进行中', lastUpdatedAt: ts });
      const ag = this.db.getAgents().find((a) => a.id === targetExec.agentId);
      if (ag) this.db.upsertAgent({ ...ag, status: '运行中', currentWorkItemId: targetExec.workItemId });
      finalNote = `已对执行实例 ${targetExec.id} 触发第 ${targetExec.retryCount + 1} 次 Agent 重试，任务恢复为进行中。${params.note || ''}`;
      nextStatus = '处理中';
    } else if (params.actionType === '暂停执行') {
      const targetExec = (risk.executionId ? this.db.getExecutions().find((e) => e.id === risk.executionId) : undefined) || this.db.getExecutions().find((e) => e.workItemId === risk.workItemId && e.status === '执行中');
      if (!targetExec) throw new Error(`风险 ${risk.id} 未关联运行中的 Agent 执行实例`);
      this.db.upsertExecution({ ...targetExec, status: '已暂停', humanInterventions: [...targetExec.humanInterventions, { id: `hi-${Date.now()}`, timestamp: ts, userId: params.actorId, action: '风控暂停执行', note: params.note || '风控人工暂停排查' }] });
      finalNote = `已暂停执行实例 ${targetExec.id}。${params.note || ''}`;
      nextStatus = '处理中';
    }

    const updated: RiskAlert = {
      ...risk, status: nextStatus,
      actionsTaken: [...risk.actionsTaken, { id: `ra-${Date.now()}-${Math.floor(Math.random() * 100)}`, timestamp: ts, actorName: params.actorName, actionType: params.actionType, note: finalNote || `已执行 ${params.actionType}`, ...notificationMeta }],
    };
    this.db.upsertRiskAlert(updated);
    this.security.recordAudit({
      actorType: 'human', actorId: params.actorId, actorName: params.actorName, category: '催办升级',
      entityType: 'Risk', entityId: risk.id, action: `风险干预：${params.actionType}`, result: auditResult,
      detail: finalNote || `对风险 ${risk.id} 执行了「${params.actionType}」动作。`,
    });
    return updated;
  }

  private async dispatchRiskNotification(params: {
    risk: RiskAlert; workItem?: WorkItem; actionType: '催办' | '升级通知'; recipient: User; note: string;
    connectorId?: string; cooldownMinutes: number; force?: boolean; actorId: string; actorName: string;
  }): Promise<{ skippedDuplicate: boolean; existing?: RiskNotificationRecord; record?: RiskNotificationRecord; actionEntry: RiskAlert['actionsTaken'][number] }> {
    const nowMs = Date.now(), sentAt = nowTimestamp(), cooldownMs = Math.max(0, params.cooldownMinutes) * 60 * 1000;
    if (!params.force && cooldownMs > 0) {
      const existing = this.db.findRecentRiskNotification({ riskId: params.risk.id, actionType: params.actionType, recipientId: params.recipient.id, sinceMs: nowMs - cooldownMs });
      if (existing) {
        return {
          skippedDuplicate: true, existing,
          actionEntry: {
            id: `ra-skip-${nowMs}`, timestamp: sentAt, actorName: params.actorName, actionType: params.actionType,
            note: `冷却窗口内已向 ${params.recipient.name} 发送过${params.actionType}，自动跳过防重复催办`,
            recipientId: params.recipient.id, recipientName: params.recipient.name,
            connectorId: existing.connectorId, connectorName: existing.connectorName, sentAt,
            deliveryStatus: '已跳过(防重)', failureReason: `上次发送：${existing.sentAt}（${existing.deliveryStatus}）`,
          },
        };
      }
    }

    const connector = this.resolveNotificationConnector(params.connectorId);
    const windowBucket = cooldownMs > 0 ? Math.floor(nowMs / cooldownMs) : nowMs;
    const idemKey = `risk-notify:${params.risk.id}:${params.actionType}:${params.recipient.id}:${params.force ? nowMs : windowBucket}`;
    let deliveryStatus: RiskNotificationDeliveryStatus = '发送失败';
    let externalReceiptId: string | undefined, failureReason: string | undefined;

    if (!connector) {
      deliveryStatus = '待配置连接器';
      failureReason = '未找到任何可用的消息通知连接器（钉钉/飞书/企业微信），请在集成中心配置。';
    } else {
      try {
        const res = await this.connectorManager.sendOutboundMessage({
          connectorId: connector.id, entityId: params.risk.workItemId,
          title: `[${params.actionType}] ${params.risk.title}`, status: `${params.risk.riskType} · ${params.risk.severity}危`,
          summary: `${params.note}（任务：${params.workItem?.title || params.risk.workItemId}，通知对象：${params.recipient.name}）`,
          recipient: params.recipient.email || params.recipient.name, idempotencyKey: idemKey,
          actorId: params.actorId, actorName: params.actorName,
        });
        if (res.delivered) { deliveryStatus = '发送成功'; externalReceiptId = res.externalReceiptId; }
        else if (res.mode === 'external_env_required') { deliveryStatus = '待配置连接器'; failureReason = res.message; }
        else { deliveryStatus = '发送失败'; failureReason = res.message; }
      } catch (err) {
        deliveryStatus = '发送失败';
        failureReason = err instanceof Error ? err.message : String(err);
      }
    }

    const seq = ++this.notifySeq;
    const record: RiskNotificationRecord = {
      id: `RNF-${nowMs.toString().slice(-6)}-${seq}`,
      riskId: params.risk.id, workItemId: params.risk.workItemId, actionType: params.actionType,
      recipientId: params.recipient.id, recipientName: params.recipient.name,
      connectorId: connector?.id || 'unconfigured', connectorName: connector?.name || '未配置通知连接器',
      sentAt, sentAtMs: nowMs, deliveryStatus, externalReceiptId, failureReason, idempotencyKey: idemKey,
    };
    this.db.insertRiskNotification(record);

    const actionEntry: RiskAlert['actionsTaken'][number] = {
      id: `ra-${nowMs}-${seq}`, timestamp: sentAt, actorName: params.actorName, actionType: params.actionType,
      note: deliveryStatus === '发送成功'
        ? `已通过「${record.connectorName}」向 ${record.recipientName} 真实送达${params.actionType}${externalReceiptId ? `（回执 ${externalReceiptId}）` : ''}`
        : deliveryStatus === '待配置连接器'
          ? `向 ${record.recipientName} 发送${params.actionType}未送达（待配置连接器 ${record.connectorName}）：${failureReason}`
          : `向 ${record.recipientName} 发送${params.actionType}失败（${record.connectorName}）：${failureReason}`,
      recipientId: record.recipientId, recipientName: record.recipientName, connectorId: record.connectorId,
      connectorName: record.connectorName, sentAt: record.sentAt, deliveryStatus: record.deliveryStatus,
      externalReceiptId: record.externalReceiptId, failureReason: record.failureReason,
    };
    return { skippedDuplicate: false, record, actionEntry };
  }

  private appendActionToRisk(risk: RiskAlert, actionEntry: RiskAlert['actionsTaken'][number], transitionToInProgress: boolean): RiskAlert {
    const updated: RiskAlert = {
      ...risk,
      status: risk.status === '已缓解' ? '已缓解' : transitionToInProgress ? '处理中' : risk.status,
      actionsTaken: [...risk.actionsTaken, actionEntry],
    };
    this.db.upsertRiskAlert(updated);
    return updated;
  }

  private resolveNotificationConnector(preferredConnectorId?: string): Source | undefined {
    const sources = this.db.getSources();
    if (preferredConnectorId) return sources.find((s) => s.id === preferredConnectorId || s.code === preferredConnectorId);
    // Only auto-pick a messaging connector whose credentials are actually configured & ready;
    // never silently fall back to an unconfigured vendor (e.g. DingTalk).
    const ready = this.connectorManager.getDiagnostics().find((d) => MESSAGING_CONNECTOR_IDS.includes(d.id) && d.credentialCheck.ready);
    return ready ? sources.find((s) => s.id === ready.id) : undefined;
  }

  private buildRecipientLookup(users: User[]) {
    const activeUserById = new Map<string, User>();
    let firstActiveUser: User | undefined;
    for (const u of users) {
      if (!u.active) continue;
      if (!firstActiveUser) firstActiveUser = u;
      activeUserById.set(u.id, u);
    }
    const deptManagerIdByDeptId = new Map<string, string>();
    for (const d of this.db.getDepartments()) {
      if (d.managerId) deptManagerIdByDeptId.set(d.id, d.managerId);
    }
    const execRole = this.db.getRoles().find((r) => r.code === 'EXECUTIVE');
    let fallbackExecUser: User | undefined;
    if (execRole) {
      for (const u of users) {
        if (u.active && u.roleId === execRole.id) { fallbackExecUser = u; break; }
      }
    }
    return { activeUserById, firstActiveUser, deptManagerIdByDeptId, fallbackExecUser };
  }

  private resolveOwnerRecipientIndexed(wi: WorkItem | undefined, idx: ReturnType<AutomatedRiskMonitor['buildRecipientLookup']>): User | undefined {
    if (!wi) return idx.firstActiveUser;
    return idx.activeUserById.get(wi.ownerId) || (wi.assigneeType === 'human' ? idx.activeUserById.get(wi.assigneeId) : undefined);
  }

  private resolveEscalationRecipientIndexed(wi: WorkItem | undefined, owner: User | undefined, idx: ReturnType<AutomatedRiskMonitor['buildRecipientLookup']>): User | undefined {
    const managerId = wi?.departmentId ? idx.deptManagerIdByDeptId.get(wi.departmentId) : undefined;
    const manager = managerId ? idx.activeUserById.get(managerId) : undefined;
    if (manager && manager.id !== owner?.id) return manager;
    return idx.fallbackExecUser || manager;
  }

  private resolveOwnerRecipient(wi: WorkItem | undefined, users: User[]): User | undefined {
    if (!wi) return users.find((u) => u.active);
    return users.find((u) => u.id === wi.ownerId && u.active) || (wi.assigneeType === 'human' ? users.find((u) => u.id === wi.assigneeId && u.active) : undefined);
  }

  private resolveEscalationRecipient(wi: WorkItem | undefined, owner: User | undefined, users: User[]): User | undefined {
    const dept = this.db.getDepartments().find((d) => d.id === wi?.departmentId);
    const manager = users.find((u) => u.id === dept?.managerId && u.active);
    if (manager && manager.id !== owner?.id) return manager;
    const execRole = this.db.getRoles().find((r) => r.code === 'EXECUTIVE');
    return (execRole ? users.find((u) => u.roleId === execRole.id && u.active) : undefined) || manager;
  }
}
