import crypto from 'node:crypto';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, SecurityService } from '../security/auditAndRbac';
import { BsCopilotService, HitlActionProposal } from './bsCopilotService';

export type CsAppKind = 'sap_gui' | 'winforms' | 'win32_erp' | 'tax_ukey_client' | 'delphi_legacy';
export type CsDeliveryTier = 'pip_background' | 'foreground_draft_assist' | 'dedicated_vm';
export type CsVisualFallbackModel = 'omniparser_icon_detect_v3_mit' | 'ui_tars_1_5';

export interface CsUiaStep {
  stepNo: number;
  label: string;
  controlAutomationId: string;
  controlType: 'Edit' | 'ComboBox' | 'Button' | 'DataGrid' | 'PasswordBox' | 'UKeyPin';
  action: 'read' | 'fill_draft' | 'select' | 'submit' | 'post' | 'approve';
  fieldKey?: string;
  isWriteAction: boolean;
  visualAnchorText?: string;
}

export interface CsDesktopScript {
  id: string;
  appName: string;
  appKind: CsAppKind;
  deliveryTier: CsDeliveryTier;
  name: string;
  description: string;
  uiaSteps: CsUiaStep[];
  visualFallbackModel: CsVisualFallbackModel;
  version: string;
  hitlEnforced: boolean;
  runCount: number;
  successCount: number;
  accuracyRate: number;
  status: 'active' | 'disabled';
  createdBy: string;
  updatedAt: string;
}

export interface CsDryRunStepTrace {
  stepNo: number;
  label: string;
  action: string;
  resolutionMode: 'uia_control_tree' | 'visual_self_heal' | 'hard_blocked_password' | 'hitl_intercepted';
  matched: boolean;
  detail: string;
  proposalId?: string;
}

export interface CsDryRunResult {
  scriptId: string;
  scriptName: string;
  appName: string;
  deliveryTier: CsDeliveryTier;
  visualFallbackModel: CsVisualFallbackModel;
  windowsHostExecutionStatus: 'external_env_required';
  compiledStepCount: number;
  matchedStepCount: number;
  stepAccuracyPct: number;
  blockedByPasswordGuard: boolean;
  hitlInterceptedCount: number;
  proposals: HitlActionProposal[];
  traces: CsDryRunStepTrace[];
  recompiledScriptStats: {
    runCount: number;
    successCount: number;
    accuracyRate: number;
  };
}

const PASSWORD_GUARD_RE = /(password|passwd|pwd|pin|ukey|usbkey|口令|密码|证书密码|网银盾)/i;

const DELIVERY_TIER_META: Record<
  CsDeliveryTier,
  { label: string; applicableScenarios: string; writePolicy: string }
> = {
  pip_background: {
    label: 'Tier 1 · PiP 后台隔离桌面（标准双开无 UKey）',
    applicableScenarios: 'SAP GUI、标准 WinForms/WPF/Win32 客户端，支持后台桌面并行填单不抢占员工鼠标',
    writePolicy: '填草稿可在 PiP 后台完成，最终提交/过账 100% 弹出 HITL 人工确认卡',
  },
  foreground_draft_assist: {
    label: 'Tier 2 · 前台半自动填草稿 + 人工点确认（强单实例 / 本地 UKey）',
    applicableScenarios: '财务税控开票、金税盘、银企直连网银客户端等单实例互斥或绑定硬件 UKey 场景',
    writePolicy: '严禁触碰密码/UKey PIN 框，仅前台辅助填表，提交/签章必须人工确认并由本人插入硬件盾',
  },
  dedicated_vm: {
    label: 'Tier 3 · 专用数字员工虚拟机（大批量无人值守）',
    applicableScenarios: '跨夜批量对账、大批量老旧 Delphi/VB6 ERP 单据归档',
    writePolicy: '只读与草稿任务可调度至专用 VM，涉及资金/过账写操作仍须走中枢审批单放行',
  },
};

const BUILTIN_SCRIPTS: Array<Omit<CsDesktopScript, 'accuracyRate' | 'updatedAt'>> = [
  {
    id: 'cs-sap-me51n-pr',
    appName: 'SAP GUI 770 (ECC 6.0)',
    appKind: 'sap_gui',
    deliveryTier: 'pip_background',
    name: 'SAP 采购申请单录入 (ME51N) 固化脚本',
    description: '基于微软 UFO² UIA/Win32 控件树优先定位 + 路径固化为确定性脚本；若控件句柄漂移自动触发 OmniParser(MIT icon_detect_v3) 视觉自愈；点击“保存/过账”100% 触发 HITL 人工确认卡。',
    uiaSteps: [
      {
        stepNo: 1,
        label: '定位事务码输入框并读取当前会话状态',
        controlAutomationId: 'wnd[0]/tbar[0]/okcd',
        controlType: 'Edit',
        action: 'read',
        isWriteAction: false,
        visualAnchorText: '事务代码',
      },
      {
        stepNo: 2,
        label: '填入物料编码（草稿态）',
        controlAutomationId: 'wnd[0]/usr/subSUB0/tblSAPLMEGUITC_1211/ctxtMEPO1211-EMATN[4,0]',
        controlType: 'Edit',
        action: 'fill_draft',
        fieldKey: 'materialCode',
        isWriteAction: false,
        visualAnchorText: '物料编号',
      },
      {
        stepNo: 3,
        label: '填入采购数量与工厂代码（草稿态）',
        controlAutomationId: 'wnd[0]/usr/subSUB0/tblSAPLMEGUITC_1211/txtMEPO1211-MENGE[6,0]',
        controlType: 'Edit',
        action: 'fill_draft',
        fieldKey: 'quantity',
        isWriteAction: false,
        visualAnchorText: '数量',
      },
      {
        stepNo: 4,
        label: '点击 SAP 工具栏「保存并提交采购申请」按钮',
        controlAutomationId: 'wnd[0]/tbar[0]/btn[11]',
        controlType: 'Button',
        action: 'submit',
        isWriteAction: true,
        visualAnchorText: '保存 (Ctrl+S)',
      },
    ],
    visualFallbackModel: 'omniparser_icon_detect_v3_mit',
    version: 'v1.2.0',
    hitlEnforced: true,
    runCount: 48,
    successCount: 47,
    status: 'active',
    createdBy: 'system',
  },
  {
    id: 'cs-tax-voucher-draft',
    appName: '金税/财务记账凭证 WinForms 客户端（含本地 UKey）',
    appKind: 'tax_ukey_client',
    deliveryTier: 'foreground_draft_assist',
    name: '财务记账凭证前台半自动填草稿（UKey 隔离模式）',
    description: '针对单实例互斥 + 本地硬件 UKey 财务客户端，强制采用 Tier 2 前台半自动辅助：自动填制借贷方草稿分录，严禁触碰 UKey PIN 密码框，最终过账/签章必须弹出 HITL 确认卡由财务本人复核。',
    uiaSteps: [
      {
        stepNo: 1,
        label: '读取当前会计期间与凭证字号',
        controlAutomationId: 'txtVoucherPeriod',
        controlType: 'Edit',
        action: 'read',
        isWriteAction: false,
        visualAnchorText: '会计期间',
      },
      {
        stepNo: 2,
        label: '填入借方科目与金额草稿',
        controlAutomationId: 'gridVoucherEntry_DebitAmount',
        controlType: 'DataGrid',
        action: 'fill_draft',
        fieldKey: 'debitAmount',
        isWriteAction: false,
        visualAnchorText: '借方金额',
      },
      {
        stepNo: 3,
        label: '点击「记账凭证审核过账」按钮',
        controlAutomationId: 'btnPostVoucher',
        controlType: 'Button',
        action: 'post',
        isWriteAction: true,
        visualAnchorText: '审核过账',
      },
    ],
    visualFallbackModel: 'ui_tars_1_5',
    version: 'v1.0.0',
    hitlEnforced: true,
    runCount: 30,
    successCount: 29,
    status: 'active',
    createdBy: 'system',
  },
];

function mapScriptRow(row: Record<string, unknown>): CsDesktopScript {
  let uiaSteps: CsUiaStep[] = [];
  try {
    const parsed = JSON.parse(String(row.uia_steps_json || '[]'));
    if (Array.isArray(parsed)) uiaSteps = parsed as CsUiaStep[];
  } catch {
    // ignore
  }
  const runCount = Number(row.run_count || 0);
  const successCount = Number(row.success_count || 0);
  const accuracyRate = runCount > 0 ? Number(((successCount / runCount) * 100).toFixed(2)) : 100;
  return {
    id: String(row.id),
    appName: String(row.app_name),
    appKind: String(row.app_kind) as CsAppKind,
    deliveryTier: String(row.delivery_tier) as CsDeliveryTier,
    name: String(row.name),
    description: String(row.description),
    uiaSteps,
    visualFallbackModel: String(row.visual_fallback_model || 'omniparser_icon_detect_v3_mit') as CsVisualFallbackModel,
    version: String(row.version || 'v1.0.0'),
    hitlEnforced: Number(row.hitl_enforced) !== 0,
    runCount,
    successCount,
    accuracyRate,
    status: String(row.status) === 'disabled' ? 'disabled' : 'active',
    createdBy: String(row.created_by || 'system'),
    updatedAt: String(row.updated_at || ''),
  };
}

export class CsDesktopAgentService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly bsCopilot: BsCopilotService
  ) {}

  public ensureSeeded() {
    const ts = nowTimestamp();
    const stmt = this.db.db.prepare(
      `INSERT OR IGNORE INTO cs_desktop_scripts
       (id, app_name, app_kind, delivery_tier, name, description, uia_steps_json, visual_fallback_model, version, hitl_enforced, run_count, success_count, status, created_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const s of BUILTIN_SCRIPTS) {
      stmt.run(
        s.id,
        s.appName,
        s.appKind,
        s.deliveryTier,
        s.name,
        s.description,
        JSON.stringify(s.uiaSteps),
        s.visualFallbackModel,
        s.version,
        s.hitlEnforced ? 1 : 0,
        s.runCount,
        s.successCount,
        s.status,
        s.createdBy,
        ts
      );
    }
  }

  public getOverview() {
    this.ensureSeeded();
    const scripts = this.listScripts();
    const totalRuns = scripts.reduce((acc, s) => acc + s.runCount, 0);
    const totalSuccess = scripts.reduce((acc, s) => acc + s.successCount, 0);
    const avgAccuracy = totalRuns > 0 ? Number(((totalSuccess / totalRuns) * 100).toFixed(2)) : 100;

    return {
      engine: {
        framework: '微软 UFO² (MIT) + UIA/Win32 控件树 + 脚本固化引擎',
        visualFallbackModels: [
          { id: 'omniparser_icon_detect_v3_mit', name: 'OmniParser (锁定 MIT 权重 icon_detect_v3)', license: 'MIT (避开早期 YOLO AGPL)' },
          { id: 'ui_tars_1_5', name: 'UI-TARS-1.5 视觉定位自愈', license: 'Apache 2.0' },
        ],
        windowsHostDaemonStatus: process.env.UFO2_WINDOWS_HOST_URL ? 'configured' : 'external_env_required',
        hitlHardEnforced: true,
        targetAccuracyGatePct: 96,
      },
      deliveryTiers: DELIVERY_TIER_META,
      stats: {
        scriptCount: scripts.length,
        totalRuns,
        avgAccuracyPct: avgAccuracy,
        meetsAccuracyGate: avgAccuracy >= 96,
      },
      scripts,
    };
  }

  public listScripts(): CsDesktopScript[] {
    this.ensureSeeded();
    const rows = this.db.db
      .prepare('SELECT * FROM cs_desktop_scripts ORDER BY updated_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map(mapScriptRow);
  }

  public createScript(
    params: {
      appName: string;
      appKind: CsAppKind;
      deliveryTier: CsDeliveryTier;
      name: string;
      description?: string;
      visualFallbackModel?: CsVisualFallbackModel;
      uiaSteps: CsUiaStep[];
    },
    actor: { id: string; name: string }
  ): CsDesktopScript {
    this.ensureSeeded();
    const appName = String(params.appName || '').trim().slice(0, 120);
    const name = String(params.name || '').trim().slice(0, 120);
    if (!appName || !name) throw new Error('请填写目标 C/S 客户端名称与固化脚本名称');
    if (!Array.isArray(params.uiaSteps) || params.uiaSteps.length === 0) {
      throw new Error('请至少定义 1 个 UIA/Win32 操作步骤');
    }

    // Security rule: Tax/UKey clients cannot use unattended PiP background mode
    let deliveryTier: CsDeliveryTier = params.deliveryTier;
    if (params.appKind === 'tax_ukey_client' && deliveryTier === 'pip_background') {
      deliveryTier = 'foreground_draft_assist';
    }

    const id = `cs-${crypto.randomBytes(4).toString('hex')}`;
    const ts = nowTimestamp();
    const visualFallback: CsVisualFallbackModel =
      params.visualFallbackModel === 'ui_tars_1_5' ? 'ui_tars_1_5' : 'omniparser_icon_detect_v3_mit';

    const sanitizedSteps: CsUiaStep[] = params.uiaSteps.map((st, idx) => ({
      stepNo: idx + 1,
      label: String(st.label || `步骤 ${idx + 1}`).trim().slice(0, 140),
      controlAutomationId: String(st.controlAutomationId || '').trim().slice(0, 160),
      controlType: st.controlType || 'Edit',
      action: st.action || 'read',
      fieldKey: st.fieldKey ? String(st.fieldKey).trim().slice(0, 64) : undefined,
      isWriteAction: Boolean(st.isWriteAction || ['submit', 'post', 'approve'].includes(st.action)),
      visualAnchorText: st.visualAnchorText ? String(st.visualAnchorText).trim().slice(0, 80) : undefined,
    }));

    this.db.db
      .prepare(
        `INSERT INTO cs_desktop_scripts
         (id, app_name, app_kind, delivery_tier, name, description, uia_steps_json, visual_fallback_model, version, hitl_enforced, run_count, success_count, status, created_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'v1.0.0', 1, 0, 0, 'active', ?, ?)`
      )
      .run(
        id,
        appName,
        params.appKind || 'win32_erp',
        deliveryTier,
        name,
        String(params.description || 'UFO² UIA/Win32 录制固化脚本（写操作强制 HITL）').trim().slice(0, 400),
        JSON.stringify(sanitizedSteps),
        visualFallback,
        actor.name,
        ts
      );

    this.security.recordAudit({
      actorType: 'human',
      actorId: actor.id,
      actorName: actor.name,
      category: '系统集成',
      entityType: 'System',
      entityId: id,
      action: '固化 C/S 桌面代理脚本 (UFO²)',
      result: '成功',
      detail: `${actor.name} 注册 C/S 脚本「${name}」（${appName} / ${deliveryTier} / ${sanitizedSteps.length} 步，HITL 强制开启）。`,
    });

    const row = this.db.db.prepare('SELECT * FROM cs_desktop_scripts WHERE id = ?').get(id) as Record<string, unknown>;
    return mapScriptRow(row);
  }

  public executeScriptDryRun(
    scriptId: string,
    params: {
      fieldValues?: Record<string, unknown>;
      simulateDriftedAutomationIds?: string[];
      linkedWorkItemId?: string;
    },
    auth: AuthContext
  ): CsDryRunResult {
    this.ensureSeeded();
    const row = this.db.db
      .prepare('SELECT * FROM cs_desktop_scripts WHERE id = ?')
      .get(scriptId) as Record<string, unknown> | undefined;
    if (!row) {
      const err = new Error(`未找到指定的 C/S 桌面固化脚本：${scriptId}`) as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }

    const script = mapScriptRow(row);
    const driftedSet = new Set((params.simulateDriftedAutomationIds || []).map(String));
    const fieldValues = params.fieldValues && typeof params.fieldValues === 'object' ? params.fieldValues : {};

    const traces: CsDryRunStepTrace[] = [];
    const proposals: HitlActionProposal[] = [];
    let matchedCount = 0;
    let blockedByPasswordGuard = false;

    for (const step of script.uiaSteps) {
      const isPasswordTarget =
        step.controlType === 'PasswordBox' ||
        step.controlType === 'UKeyPin' ||
        PASSWORD_GUARD_RE.test(step.controlAutomationId) ||
        PASSWORD_GUARD_RE.test(step.label) ||
        PASSWORD_GUARD_RE.test(step.fieldKey || '');

      if (isPasswordTarget) {
        blockedByPasswordGuard = true;
        const guardRes = this.bsCopilot.proposeHitlAction(
          {
            channel: 'cs_desktop_agent',
            actionType: 'submit',
            targetSystem: script.appName,
            targetSelector: step.controlAutomationId,
            targetLabel: step.label,
            summary: `[C/S UFO²] 尝试访问密码/UKey 控件：${step.label}`,
            payload: { scriptId: script.id, stepNo: step.stepNo },
            linkedWorkItemId: params.linkedWorkItemId,
          },
          auth
        );
        proposals.push(guardRes.proposal);
        traces.push({
          stepNo: step.stepNo,
          label: step.label,
          action: step.action,
          resolutionMode: 'hard_blocked_password',
          matched: false,
          detail: guardRes.reason,
          proposalId: guardRes.proposal.id,
        });
        break;
      }

      const isWrite = step.isWriteAction || ['submit', 'post', 'approve'].includes(step.action);
      if (isWrite) {
        // 100% HITL enforcement: C/S write steps NEVER execute without human confirmation card!
        const hitlAction = step.action === 'post' ? 'post' : step.action === 'approve' ? 'approve' : 'submit';
        const hitl = this.bsCopilot.proposeHitlAction(
          {
            channel: 'cs_desktop_agent',
            actionType: hitlAction,
            targetSystem: `${script.appName} (${script.deliveryTier})`,
            targetSelector: `uia:${step.controlAutomationId}`,
            targetLabel: step.label,
            summary: `[C/S ${script.deliveryTier}] ${script.name} -> ${step.label}`,
            payload: {
              scriptId: script.id,
              stepNo: step.stepNo,
              deliveryTier: script.deliveryTier,
              fieldValues,
            },
            linkedWorkItemId: params.linkedWorkItemId,
          },
          auth
        );
        proposals.push(hitl.proposal);
        matchedCount += 1;
        traces.push({
          stepNo: step.stepNo,
          label: step.label,
          action: step.action,
          resolutionMode: 'hitl_intercepted',
          matched: true,
          detail: `写操作已 100% 截停并生成 HITL 人工确认卡 ${hitl.proposal.id}（放行后下发 Windows UFO² 执行器）`,
          proposalId: hitl.proposal.id,
        });
        continue;
      }

      // Deterministic UIA tree lookup with OmniParser(MIT) / UI-TARS-1.5 visual self-healing fallback
      const isDrifted = driftedSet.has(step.controlAutomationId);
      if (isDrifted) {
        if (step.visualAnchorText) {
          matchedCount += 1;
          traces.push({
            stepNo: step.stepNo,
            label: step.label,
            action: step.action,
            resolutionMode: 'visual_self_heal',
            matched: true,
            detail: `UIA 控件句柄 ${step.controlAutomationId} 发生漂移，已通过 ${script.visualFallbackModel} 识别视觉锚点「${step.visualAnchorText}」自愈定位成功。`,
          });
        } else {
          traces.push({
            stepNo: step.stepNo,
            label: step.label,
            action: step.action,
            resolutionMode: 'visual_self_heal',
            matched: false,
            detail: `UIA 控件句柄 ${step.controlAutomationId} 漂移且未配置视觉锚点，定位失败。`,
          });
        }
      } else {
        matchedCount += 1;
        const valPreview = step.fieldKey && fieldValues[step.fieldKey] !== undefined ? `，草稿值=${String(fieldValues[step.fieldKey])}` : '';
        traces.push({
          stepNo: step.stepNo,
          label: step.label,
          action: step.action,
          resolutionMode: 'uia_control_tree',
          matched: true,
          detail: `UIA/Win32 控件树精确命中 ${step.controlAutomationId} (${step.controlType})${valPreview}。`,
        });
      }
    }

    const totalSteps = Math.max(1, script.uiaSteps.length);
    const stepAccuracyPct = Number(((matchedCount / totalSteps) * 100).toFixed(2));
    const runSucceeded = !blockedByPasswordGuard && matchedCount === script.uiaSteps.length;

    const nextRunCount = script.runCount + 1;
    const nextSuccessCount = script.successCount + (runSucceeded ? 1 : 0);
    const nextAccuracy = Number(((nextSuccessCount / nextRunCount) * 100).toFixed(2));

    this.db.db
      .prepare('UPDATE cs_desktop_scripts SET run_count = ?, success_count = ?, updated_at = ? WHERE id = ?')
      .run(nextRunCount, nextSuccessCount, nowTimestamp(), script.id);

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: 'Agent执行',
      entityType: 'System',
      entityId: script.id,
      action: blockedByPasswordGuard ? 'C/S 桌面脚本触碰密码/UKey 被硬阻断' : 'C/S 桌面固化脚本演练并触发 HITL',
      result: blockedByPasswordGuard ? '拒绝' : '成功',
      detail: `${auth.user.name} 运行 C/S 脚本「${script.name}」（${script.deliveryTier}），步骤命中率 ${stepAccuracyPct}%，触发 HITL 确认卡 ${proposals.length} 张。`,
    });

    return {
      scriptId: script.id,
      scriptName: script.name,
      appName: script.appName,
      deliveryTier: script.deliveryTier,
      visualFallbackModel: script.visualFallbackModel,
      windowsHostExecutionStatus: 'external_env_required',
      compiledStepCount: script.uiaSteps.length,
      matchedStepCount: matchedCount,
      stepAccuracyPct,
      blockedByPasswordGuard,
      hitlInterceptedCount: proposals.filter((p) => p.status === 'pending_confirmation').length,
      proposals,
      traces,
      recompiledScriptStats: {
        runCount: nextRunCount,
        successCount: nextSuccessCount,
        accuracyRate: nextAccuracy,
      },
    };
  }
}
