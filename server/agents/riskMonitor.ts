import { RiskAlert, RiskType, WorkItem } from '../../src/types/domain';
import { addDaysStr, getTodayStr, getUserWorkload } from '../../src/utils/metrics';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { SecurityService } from '../security/auditAndRbac';
import { recommendAssignees } from '../skills/assigneeMatcher';

export interface RiskScanSummary {
  scannedWorkItems: number;
  newlyDetectedCount: number;
  totalActiveRisks: number;
  detectedRisks: RiskAlert[];
  autoActionsExecuted: string[];
}

export class AutomatedRiskMonitor {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService
  ) {}

  public scanAndFollowUp(params?: {
    autoRemind?: boolean;
    actorId?: string;
    actorName?: string;
  }): RiskScanSummary {
    const today = getTodayStr();
    const soonDate = addDaysStr(2, today);
    const ts = nowTimestamp();
    const workItems = this.db.getWorkItems();
    const dependencies = this.db.getDependencies();
    const executions = this.db.getExecutions();
    const approvals = this.db.getApprovals();
    const users = this.db.getUsers();
    const departments = this.db.getDepartments();
    const existingRisks = this.db.getRiskAlerts();

    const newlyDetected: RiskAlert[] = [];
    const autoActionsExecuted: string[] = [];

    const hasActiveRisk = (workItemId: string, riskType: RiskType) =>
      existingRisks.some((r) => r.workItemId === workItemId && r.riskType === riskType && r.status !== '已缓解') ||
      newlyDetected.some((r) => r.workItemId === workItemId && r.riskType === riskType);

    const pushRisk = (alert: Omit<RiskAlert, 'id' | 'detectedAt' | 'status' | 'actionsTaken'>) => {
      if (hasActiveRisk(alert.workItemId, alert.riskType)) return;
      const riskId = `RISK-${Date.now().toString().slice(-5)}-${newlyDetected.length + 1}`;
      const actionsTaken: RiskAlert['actionsTaken'] = [];

      if (params?.autoRemind) {
        const wi = workItems.find((w) => w.id === alert.workItemId);
        const owner = users.find((u) => u.id === wi?.ownerId);
        const dept = departments.find((d) => d.id === wi?.departmentId);
        const manager = users.find((u) => u.id === dept?.managerId);

        actionsTaken.push({
          id: `ra-${Date.now()}-${newlyDetected.length}`,
          timestamp: ts,
          actorName: 'FlowPilot · 自动跟进闭环',
          actionType: alert.severity === '高' ? '升级通知' : '催办',
          note:
            alert.severity === '高'
              ? `已自动向责任人 ${owner?.name || wi?.ownerId} 发送催办，并升级抄送部门负责人 ${manager?.name || '主管'}。`
              : `已自动向责任人 ${owner?.name || wi?.ownerId} 推送进度催办通知。`,
        });
        autoActionsExecuted.push(`${riskId} (${alert.riskType}) -> 自动${alert.severity === '高' ? '升级催办' : '催办'}`);
      }

      const fullAlert: RiskAlert = {
        ...alert,
        id: riskId,
        detectedAt: ts,
        status: params?.autoRemind ? '处理中' : '待处理',
        actionsTaken,
      };
      this.db.upsertRiskAlert(fullAlert);
      newlyDetected.push(fullAlert);
    };

    for (const wi of workItems) {
      if (wi.status === '已完成' || wi.status === '已取消') continue;

      // 1. Overdue & approaching overdue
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

      // 2. Blocked & incomplete prerequisite dependencies
      const blockingDeps = dependencies.filter((d) => d.toWorkItemId === wi.id && d.type === 'blocks');
      const unfinishedPrereqs = blockingDeps
        .map((d) => workItems.find((w) => w.id === d.fromWorkItemId))
        .filter((p): p is WorkItem => Boolean(p && p.status !== '已完成'));

      if (wi.status === '阻塞' || unfinishedPrereqs.length > 0) {
        pushRisk({
          workItemId: wi.id,
          riskType: unfinishedPrereqs.length > 0 ? '前置条件未满足' : '依赖任务阻塞',
          severity: '高',
          title: `${wi.id} 前置条件或协作链路阻塞`,
          reason:
            unfinishedPrereqs.length > 0
              ? `依赖前置任务 ${unfinishedPrereqs.map((u) => `${u.id}(${u.status})`).join('、')} 尚未完成。`
              : `任务处于阻塞状态，等待外部依赖或跨部门决策解除。`,
          aiSuggestion: '建议先推动前置阻塞任务责任人释放依赖，或由调度 Skill 进行路径重规划。',
        });
      }

      // 3. Execution failure
      const failedExec = executions.find((ex) => ex.workItemId === wi.id && ex.status === '失败');
      if (failedExec) {
        pushRisk({
          workItemId: wi.id,
          executionId: failedExec.id,
          riskType: '执行失败',
          severity: '高',
          title: `${wi.id} Agent 执行失败 (${failedExec.id})`,
          reason: failedExec.failureReason || '执行步骤返回异常状态，需要重规划或人工接管。',
          aiSuggestion: '建议触发「AI 动态重规划」避开故障步骤，或由责任人直接人工接管。',
        });
      }

      // 4. Missing deliverables at acceptance stage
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

      // 5. Rejected acceptance
      const rejectedApproval = approvals.find(
        (a) => a.targetType === 'work_acceptance' && a.targetId === wi.id && a.status === '已驳回'
      );
      if (rejectedApproval) {
        pushRisk({
          workItemId: wi.id,
          riskType: '验收被退回',
          severity: '中',
          title: `${wi.id} 验收被退回需限期整改`,
          reason: `验收意见：${rejectedApproval.comment || '交付物未达到交付标准，已退回修订'}。`,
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

    // 7. Abnormal member workload (>= 100%)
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

    const totalActive = this.db.getRiskAlerts().filter((r) => r.status !== '已缓解').length;
    this.security.recordAudit({
      actorType: params?.actorId ? 'human' : 'agent',
      actorId: params?.actorId || 'agt-followup',
      actorName: params?.actorName || 'Beacon · 自动风险扫描引擎',
      category: '催办升级',
      entityType: 'Risk',
      entityId: `SCAN-${Date.now().toString().slice(-5)}`,
      action: '自动化风险巡检与跟进闭环',
      result: '成功',
      detail: `扫描 ${workItems.length} 项任务，新识别 ${newlyDetected.length} 条风险，自动触发 ${autoActionsExecuted.length} 次催办/升级，当前活跃风险 ${totalActive} 条。`,
    });

    return {
      scannedWorkItems: workItems.length,
      newlyDetectedCount: newlyDetected.length,
      totalActiveRisks: totalActive,
      detectedRisks: newlyDetected,
      autoActionsExecuted,
    };
  }

  public executeRiskAction(params: {
    riskId: string;
    actionType: RiskAlert['actionsTaken'][number]['actionType'];
    note: string;
    newAssigneeId?: string;
    acceptanceCriteria?: string;
    actorId: string;
    actorName: string;
  }): RiskAlert {
    const risk = this.db.getRiskAlerts().find((r) => r.id === params.riskId);
    if (!risk) throw new Error(`未找到风险预警 ${params.riskId}`);

    const wi = this.db.getWorkItems().find((w) => w.id === risk.workItemId);
    const ts = nowTimestamp();
    let finalNote = params.note;
    let nextStatus: RiskAlert['status'] = '处理中';

    if (params.actionType === '重新分配' && wi) {
      let targetUserId = params.newAssigneeId;
      if (!targetUserId) {
        const rec = recommendAssignees({
          title: wi.title,
          objective: wi.objective,
          requiredSkills: wi.requiredSkills,
          departmentId: wi.departmentId,
          projectId: wi.projectId,
          users: this.db.getUsers(),
          departments: this.db.getDepartments(),
          projects: this.db.getProjects(),
          workItems: this.db.getWorkItems(),
        });
        if (!rec.suitable || !rec.recommendedUserId) {
          throw new Error(rec.noSuitableReason || '无合适候选人可供重新分配');
        }
        targetUserId = rec.recommendedUserId;
      }
      const targetUser = this.db.getUsers().find((u) => u.id === targetUserId);
      this.db.upsertWorkItem({
        ...wi,
        assigneeType: 'human',
        assigneeId: targetUserId,
        ownerId: wi.ownerId || targetUserId,
        lastUpdatedAt: ts,
      });
      finalNote = `已将任务 ${wi.id} 重新分配给 ${targetUser?.name || targetUserId}。${params.note || ''}`;
      nextStatus = '已缓解';
    } else if (params.actionType === '补齐标准' && wi && params.acceptanceCriteria) {
      this.db.upsertWorkItem({
        ...wi,
        acceptanceCriteria: params.acceptanceCriteria.trim(),
        lastUpdatedAt: ts,
      });
      finalNote = `已补齐交付标准：「${params.acceptanceCriteria.trim()}」`;
      nextStatus = '已缓解';
    } else if (params.actionType === '升级通知') {
      const dept = this.db.getDepartments().find((d) => d.id === wi?.departmentId);
      const mgr = this.db.getUsers().find((u) => u.id === dept?.managerId);
      finalNote = `已将风险 ${risk.id} 升级通知至部门负责人 ${mgr?.name || '主管'} 并留存审计记录。${params.note || ''}`;
    } else if (params.actionType === '人工接管' && wi) {
      const targetUser = params.newAssigneeId || params.actorId;
      this.db.upsertWorkItem({
        ...wi,
        assigneeType: 'human',
        assigneeId: targetUser,
        status: '进行中',
        lastUpdatedAt: ts,
      });
      if (risk.executionId) {
        const ex = this.db.getExecutions().find((e) => e.id === risk.executionId);
        if (ex) {
          this.db.upsertExecution({
            ...ex,
            status: '已人工接管',
            humanInterventions: [
              ...ex.humanInterventions,
              { id: `hi-${Date.now()}`, timestamp: ts, userId: params.actorId, action: '风控中心人工接管', note: finalNote },
            ],
          });
        }
      }
      nextStatus = '已缓解';
    } else if (params.actionType === 'Agent重试' && risk.executionId) {
      const ex = this.db.getExecutions().find((e) => e.id === risk.executionId);
      if (ex) {
        const steps = ex.steps.map((s) =>
          s.status === '失败' ? { ...s, status: '执行中' as const, timestamp: ts } : s
        );
        this.db.upsertExecution({
          ...ex,
          status: '执行中',
          retryCount: ex.retryCount + 1,
          failureReason: undefined,
          steps,
        });
        if (wi) this.db.upsertWorkItem({ ...wi, status: '进行中', lastUpdatedAt: ts });
      }
      nextStatus = '处理中';
    } else if (params.actionType === '暂停执行' && risk.executionId) {
      const ex = this.db.getExecutions().find((e) => e.id === risk.executionId);
      if (ex) {
        this.db.upsertExecution({ ...ex, status: '已暂停' });
      }
    }

    const updated: RiskAlert = {
      ...risk,
      status: nextStatus,
      actionsTaken: [
        ...risk.actionsTaken,
        {
          id: `ra-${Date.now()}`,
          timestamp: ts,
          actorName: params.actorName,
          actionType: params.actionType,
          note: finalNote || `已执行 ${params.actionType}`,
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
      result: '成功',
      detail: finalNote || `对风险 ${risk.id} 执行了「${params.actionType}」动作。`,
    });

    return updated;
  }
}
