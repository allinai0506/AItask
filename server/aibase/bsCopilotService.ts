import crypto from 'node:crypto';
import { Evidence, Priority, Signal, WorkItem } from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { newWorkItemId } from '../db/workItemIdentity';
import { AuthContext, SecurityService } from '../security/auditAndRbac';
import { validateSevenElements } from '../skills/sevenElements';
import { AiGatewayService } from './aiGatewayService';

export type HitlChannel = 'bs_extension' | 'mcp_tool' | 'web_simulator' | 'cs_desktop_agent' | 'controlled_browser';
export type HitlActionType = 'fill_draft' | 'submit' | 'approve' | 'post' | 'pay' | 'delete' | 'mcp_write';
export type HitlRiskLevel = 'low' | 'medium' | 'high' | 'critical';
export type HitlProposalStatus = 'pending_confirmation' | 'approved' | 'rejected' | 'executed' | 'blocked';

export interface HitlActionProposal {
  id: string;
  channel: HitlChannel;
  actionType: HitlActionType;
  targetSystem: string;
  pageUrl: string;
  targetSelector: string;
  summary: string;
  payload: Record<string, unknown>;
  riskLevel: HitlRiskLevel;
  status: HitlProposalStatus;
  requesterId: string;
  requesterName: string;
  decidedBy?: string;
  decidedAt?: string;
  decisionNote?: string;
  linkedWorkItemId?: string;
  evidenceId?: string;
  createdAt: string;
}

export interface RawDomElementNode {
  tag: string;
  id?: string;
  name?: string;
  type?: string;
  role?: string;
  label?: string;
  text?: string;
  placeholder?: string;
  value?: string;
  href?: string;
  selector?: string;
  autocomplete?: string;
  disabled?: boolean;
}

export interface DehydratedElement {
  ref: string;
  tag: string;
  selector: string;
  label: string;
  type?: string;
  valuePreview?: string;
  isWriteAction: boolean;
  requiresHitl: boolean;
}

export interface DomDehydrationResult {
  pageTitle: string;
  pageUrl: string;
  dehydratedTree: string;
  elements: DehydratedElement[];
  rawChars: number;
  dehydratedChars: number;
  tokenSavingPercent: number;
  maskedPasswordFields: number;
  writeControlCount: number;
  piiRedactedCount: number;
}

const PASSWORD_FIELD_RE = /(?:password|passwd|pwd|passcode|secret|pin|cvv|ukey|token|密码|口令|密钥)/i;
const CRITICAL_WRITE_RE = /(?:付款|支付|转账|过账|删除|作废|销账|冲销|放款|\bpay\b|\btransfer\b|\bpost\b|\bdelete\b|\bremove\b|\bvoid\b)/i;
const HIGH_WRITE_RE = /(?:提交|审批|通过|批准|驳回|确认|保存|发送|归档|签核|核准|\bsubmit\b|\bapprove\b|\breject\b|\bconfirm\b|\bsave\b|\bsend\b)/i;

function isPasswordLikeElement(el: { type?: string; name?: string; id?: string; autocomplete?: string; label?: string; placeholder?: string }): boolean {
  const t = (el.type || '').toLowerCase();
  if (t === 'password') return true;
  const ac = (el.autocomplete || '').toLowerCase();
  if (ac.includes('password') || ac.includes('cc-number') || ac.includes('cc-csc')) return true;
  const combined = `${el.name || ''} ${el.id || ''} ${el.label || ''} ${el.placeholder || ''}`;
  return PASSWORD_FIELD_RE.test(combined);
}

function isWriteControl(el: { tag: string; type?: string; label?: string; text?: string; name?: string; id?: string }): { isWrite: boolean; risk: HitlRiskLevel } {
  const tag = el.tag.toLowerCase();
  const type = (el.type || '').toLowerCase();
  const label = `${el.label || ''} ${el.text || ''} ${el.name || ''} ${el.id || ''}`.trim();
  if (CRITICAL_WRITE_RE.test(label)) return { isWrite: true, risk: 'critical' };
  if (type === 'submit' || (tag === 'button' && HIGH_WRITE_RE.test(label)) || HIGH_WRITE_RE.test(label)) {
    return { isWrite: true, risk: 'high' };
  }
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    return { isWrite: false, risk: 'medium' };
  }
  return { isWrite: false, risk: 'low' };
}

function extractAttr(attrs: string, name: string): string {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
}

function parseSimpleHtmlToNodes(rawHtml: string): { title: string; nodes: RawDomElementNode[] } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(rawHtml);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';

  // Strip scripts, styles, noscript, svg, comments first
  const stripped = rawHtml
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  const nodes: RawDomElementNode[] = [];
  const tagRe = /<(input|button|select|textarea|a|h1|h2|h3|label|th|td)\b([^>]*)>(?:([\s\S]*?)<\/\1>)?/gi;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(stripped)) !== null && nodes.length < 240) {
    const tag = match[1].toLowerCase();
    const attrs = match[2] || '';
    const innerText = (match[3] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const type = extractAttr(attrs, 'type');
    if (tag === 'input' && type.toLowerCase() === 'hidden') continue;
    const id = extractAttr(attrs, 'id');
    const name = extractAttr(attrs, 'name');
    const placeholder = extractAttr(attrs, 'placeholder');
    const value = extractAttr(attrs, 'value');
    const role = extractAttr(attrs, 'role');
    const ariaLabel = extractAttr(attrs, 'aria-label');
    const autocomplete = extractAttr(attrs, 'autocomplete');
    const href = extractAttr(attrs, 'href');
    const selector = id ? `#${id}` : name ? `${tag}[name="${name}"]` : `${tag}:nth-of-type(${nodes.length + 1})`;

    nodes.push({
      tag,
      id: id || undefined,
      name: name || undefined,
      type: type || undefined,
      role: role || undefined,
      label: ariaLabel || placeholder || innerText || name || id || undefined,
      text: innerText || undefined,
      placeholder: placeholder || undefined,
      value: value || undefined,
      href: href && !/^\s*(?:javascript|data):/i.test(href) ? href : undefined,
      autocomplete: autocomplete || undefined,
      selector,
    });
  }

  return { title, nodes };
}

function mapProposalRow(r: Record<string, unknown>): HitlActionProposal {
  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(r.payload_json || '{}'));
    if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
  } catch {
    payload = {};
  }
  return {
    id: String(r.id),
    channel: String(r.channel) as HitlChannel,
    actionType: String(r.action_type) as HitlActionType,
    targetSystem: String(r.target_system),
    pageUrl: String(r.page_url || ''),
    targetSelector: String(r.target_selector || ''),
    summary: String(r.summary),
    payload,
    riskLevel: String(r.risk_level || 'high') as HitlRiskLevel,
    status: String(r.status || 'pending_confirmation') as HitlProposalStatus,
    requesterId: String(r.requester_id),
    requesterName: String(r.requester_name),
    decidedBy: r.decided_by ? String(r.decided_by) : undefined,
    decidedAt: r.decided_at ? String(r.decided_at) : undefined,
    decisionNote: r.decision_note ? String(r.decision_note) : undefined,
    linkedWorkItemId: r.linked_work_item_id ? String(r.linked_work_item_id) : undefined,
    evidenceId: r.evidence_id ? String(r.evidence_id) : undefined,
    createdAt: String(r.created_at),
  };
}

export class BsCopilotService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly security: SecurityService,
    private readonly aiGateway: AiGatewayService
  ) {}

  public dehydrateDomSnapshot(params: {
    pageTitle?: string;
    pageUrl?: string;
    rawHtml?: string;
    nodes?: RawDomElementNode[];
  }): DomDehydrationResult {
    const safeUrl = params.pageUrl && /^https?:\/\//i.test(params.pageUrl.trim()) ? params.pageUrl.trim() : '';
    let rawChars = 0;
    let pageTitle = (params.pageTitle || '').trim();
    let nodes: RawDomElementNode[] = [];

    if (typeof params.rawHtml === 'string' && params.rawHtml.trim()) {
      rawChars = params.rawHtml.length;
      const parsed = parseSimpleHtmlToNodes(params.rawHtml);
      if (!pageTitle) pageTitle = parsed.title;
      nodes = parsed.nodes;
    } else if (Array.isArray(params.nodes)) {
      rawChars = JSON.stringify(params.nodes).length;
      nodes = params.nodes.slice(0, 240);
    }

    let maskedPasswordFields = 0;
    let writeControlCount = 0;
    let piiRedactedCount = 0;
    const elements: DehydratedElement[] = [];
    const lines: string[] = [];

    if (pageTitle) lines.push(`# PAGE: ${pageTitle}`);
    if (safeUrl) lines.push(`# URL: ${safeUrl}`);

    for (const node of nodes) {
      if (!node || !node.tag) continue;
      if (isPasswordLikeElement(node)) {
        maskedPasswordFields += 1;
        // Password fields are strictly excluded from interactive model actions and value extraction
        lines.push(`[MASKED_PASSWORD_FIELD] <${node.tag} selector="${node.selector || node.name || node.id || 'password'}" blocked="true" />`);
        continue;
      }

      const ref = `E${elements.length + 1}`;
      const rawLabel = (node.label || node.text || node.placeholder || node.name || node.id || node.tag).slice(0, 120);
      const labelRedacted = this.aiGateway.applyPiiPolicy(rawLabel);
      piiRedactedCount += labelRedacted.redactedCount;

      let valuePreview: string | undefined;
      if (typeof node.value === 'string' && node.value.trim()) {
        const valRedacted = this.aiGateway.applyPiiPolicy(node.value.trim().slice(0, 120));
        piiRedactedCount += valRedacted.redactedCount;
        valuePreview = valRedacted.redactedText;
      }

      const writeCheck = isWriteControl(node);
      if (writeCheck.isWrite) writeControlCount += 1;

      const selector = String(node.selector || (node.id ? `#${node.id}` : node.name ? `${node.tag}[name="${node.name}"]` : node.tag)).slice(0, 160);
      const el: DehydratedElement = {
        ref,
        tag: node.tag.toLowerCase(),
        selector,
        label: labelRedacted.redactedText,
        type: node.type,
        valuePreview,
        isWriteAction: writeCheck.isWrite,
        requiresHitl: writeCheck.isWrite,
      };
      elements.push(el);

      const flags = [
        el.type ? `type=${el.type}` : '',
        el.valuePreview ? `val="${el.valuePreview}"` : '',
        el.isWriteAction ? 'HITL_GUARD=REQUIRED' : '',
      ].filter(Boolean).join(' ');
      lines.push(`[${ref}] <${el.tag} ${flags}> ${el.label}`);
    }

    const dehydratedTree = lines.join('\n');
    const dehydratedChars = dehydratedTree.length;
    const tokenSavingPercent =
      rawChars > 0 ? Math.max(0, Math.min(99, Math.round(((rawChars - dehydratedChars) / rawChars) * 100))) : 0;

    return {
      pageTitle: pageTitle || '未命名业务页面',
      pageUrl: safeUrl,
      dehydratedTree,
      elements,
      rawChars,
      dehydratedChars,
      tokenSavingPercent,
      maskedPasswordFields,
      writeControlCount,
      piiRedactedCount,
    };
  }

  public proposeHitlAction(
    params: {
      channel: HitlChannel;
      actionType: HitlActionType;
      targetSystem: string;
      pageUrl?: string;
      targetSelector?: string;
      targetLabel?: string;
      summary: string;
      payload?: Record<string, unknown>;
      linkedWorkItemId?: string;
    },
    auth: AuthContext
  ): { proposal: HitlActionProposal; blocked: boolean; reason: string } {
    const safeUrl = params.pageUrl && /^https?:\/\//i.test(params.pageUrl.trim()) ? params.pageUrl.trim() : '';
    const selector = String(params.targetSelector || '').trim().slice(0, 200);
    const label = String(params.targetLabel || params.summary || '').trim().slice(0, 200);

    // Hard block any attempt to read/write password or secret fields
    const payloadStr = JSON.stringify(params.payload || {});
    const isPasswordTarget =
      PASSWORD_FIELD_RE.test(selector) ||
      PASSWORD_FIELD_RE.test(label) ||
      /"(?:password|passwd|pwd|secret|pin|ukey|cvv)"\s*:/i.test(payloadStr);

    const riskLevel: HitlRiskLevel = isPasswordTarget
      ? 'critical'
      : params.actionType === 'pay' || params.actionType === 'post' || params.actionType === 'delete' || CRITICAL_WRITE_RE.test(label)
        ? 'critical'
        : params.actionType === 'submit' || params.actionType === 'approve' || params.actionType === 'mcp_write' || HIGH_WRITE_RE.test(label)
          ? 'high'
          : 'medium';

    const status: HitlProposalStatus = isPasswordTarget ? 'blocked' : 'pending_confirmation';
    const ts = nowTimestamp();
    const id = `HITL-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`;

    // Mask payload before storing if password-like
    const safePayload: Record<string, unknown> = isPasswordTarget
      ? { blockedReason: '密码/凭证输入框受端侧安全硬策略屏蔽，禁止 AI 读取或填充' }
      : (params.payload && typeof params.payload === 'object' ? params.payload : {});

    this.db.db
      .prepare(
        `INSERT INTO hitl_action_proposals
         (id, channel, action_type, target_system, page_url, target_selector, summary, payload_json, risk_level, status,
          requester_id, requester_name, linked_work_item_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        params.channel,
        params.actionType,
        String(params.targetSystem || '存量 B/S 业务系统').trim().slice(0, 120),
        safeUrl,
        selector,
        String(params.summary || `${params.actionType} 操作待人工确认`).trim().slice(0, 300),
        JSON.stringify(safePayload),
        riskLevel,
        status,
        auth.user.id,
        auth.user.name,
        params.linkedWorkItemId || null,
        ts
      );

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '审批验收',
      entityType: 'System',
      entityId: id,
      action: isPasswordTarget ? '端侧密码框写入被硬拦截' : '端侧/MCP写操作触发人工确认卡(HITL)',
      result: isPasswordTarget ? '拒绝' : '成功',
      detail: isPasswordTarget
        ? `拦截到针对敏感密码/口令控件（${selector || label}）的写操作，已强制阻断。`
        : `目标系统「${params.targetSystem}」的 ${params.actionType} 操作（风险等级：${riskLevel}）已被硬截停，等待人工确认放行（提案 ${id}）。`,
    });

    const row = this.db.db.prepare('SELECT * FROM hitl_action_proposals WHERE id = ?').get(id) as Record<string, unknown>;
    return {
      proposal: mapProposalRow(row),
      blocked: isPasswordTarget,
      reason: isPasswordTarget
        ? '安全硬拦截：禁止对密码框、UKey 或敏感凭证字段执行自动化填充或读取'
        : '写操作已按「读自动、写必审」策略截停，请人工核对确认卡后放行或驳回',
    };
  }

  public listProposals(auth: AuthContext, statusFilter?: string): HitlActionProposal[] {
    const isAdminOrExec =
      auth.permissions.includes('org:manage') ||
      auth.permissions.includes('workitem:accept') ||
      auth.role.dataScope === 'enterprise';
    const cleanStatus = statusFilter && statusFilter !== 'all' ? statusFilter : null;

    let rows: Record<string, unknown>[];
    if (isAdminOrExec) {
      rows = cleanStatus
        ? (this.db.db.prepare('SELECT * FROM hitl_action_proposals WHERE status = ? ORDER BY created_at DESC LIMIT 100').all(cleanStatus) as Record<string, unknown>[])
        : (this.db.db.prepare('SELECT * FROM hitl_action_proposals ORDER BY created_at DESC LIMIT 100').all() as Record<string, unknown>[]);
    } else {
      rows = cleanStatus
        ? (this.db.db.prepare('SELECT * FROM hitl_action_proposals WHERE requester_id = ? AND status = ? ORDER BY created_at DESC LIMIT 100').all(auth.user.id, cleanStatus) as Record<string, unknown>[])
        : (this.db.db.prepare('SELECT * FROM hitl_action_proposals WHERE requester_id = ? ORDER BY created_at DESC LIMIT 100').all(auth.user.id) as Record<string, unknown>[]);
    }
    return rows.map(mapProposalRow);
  }

  public decideHitlProposal(
    proposalId: string,
    decision: { approved: boolean; note?: string },
    auth: AuthContext
  ): { proposal: HitlActionProposal; evidence: Evidence } {
    const row = this.db.db.prepare('SELECT * FROM hitl_action_proposals WHERE id = ?').get(proposalId) as Record<string, unknown> | undefined;
    if (!row) throw new Error('未找到指定的 HITL 人工确认提案');

    const existing = mapProposalRow(row);
    const canDecide =
      existing.requesterId === auth.user.id ||
      auth.permissions.includes('org:manage') ||
      auth.permissions.includes('workitem:accept');
    if (!canDecide) {
      throw new Error('权限不足：仅提案发起人、审批负责人或系统管理员可确认/驳回该写操作');
    }
    if (existing.status === 'blocked') {
      throw new Error('该操作命中密码/高危安全硬阻断策略，严禁人工放行');
    }
    if (existing.status !== 'pending_confirmation') {
      throw new Error(`该提案已处于「${existing.status}」状态，不可重复审批`);
    }

    const ts = nowTimestamp();
    const nextStatus: HitlProposalStatus = decision.approved ? 'approved' : 'rejected';
    const note = String(decision.note || '').trim() || (decision.approved ? '已人工核对表单内容与风险提示，准予端侧放行执行' : '人工核查后驳回该写操作');
    const evId = `EV-HITL-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`;

    const evidence: Evidence = {
      id: evId,
      type: '验收记录',
      title: decision.approved ? `HITL 写操作放行：${existing.targetSystem}` : `HITL 写操作驳回：${existing.targetSystem}`,
      summary: `${existing.summary}｜审批意见：${note}`,
      sourceSystem: existing.targetSystem,
      sourceExternalId: existing.id,
      createdAt: ts,
      createdBy: auth.user.name,
      relatedWorkItemId: existing.linkedWorkItemId,
    };

    if (existing.linkedWorkItemId) {
      this.db.appendWorkItemEvidenceAndAttachment({
        workItemId: existing.linkedWorkItemId,
        evidence,
        lastUpdatedAt: ts,
      });
    } else {
      this.db.upsertEvidence(evidence);
    }

    this.db.db
      .prepare(
        `UPDATE hitl_action_proposals
         SET status = ?, decided_by = ?, decided_at = ?, decision_note = ?, evidence_id = ?
         WHERE id = ?`
      )
      .run(nextStatus, auth.user.name, ts, note, evId, proposalId);

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '审批验收',
      entityType: existing.linkedWorkItemId ? 'WorkItem' : 'System',
      entityId: existing.linkedWorkItemId || existing.id,
      action: decision.approved ? 'HITL人工确认放行写操作' : 'HITL人工驳回写操作',
      result: '成功',
      detail: `${auth.user.name} 对提案 ${existing.id}（${existing.targetSystem} / ${existing.actionType}）执行「${decision.approved ? '放行' : '驳回'}」，留证 ${evId}。意见：${note}`,
    });

    const updated = this.db.db.prepare('SELECT * FROM hitl_action_proposals WHERE id = ?').get(proposalId) as Record<string, unknown>;
    return { proposal: mapProposalRow(updated), evidence };
  }

  public capturePageSignalToHub(
    params: {
      targetSystem: string;
      pageTitle: string;
      pageUrl?: string;
      anomalySummary: string;
      dehydratedTree?: string;
      createWorkItemDraft?: boolean;
      sevenElements?: {
        objective?: string;
        ownerId?: string;
        startDate?: string;
        dueDate?: string;
        priority?: Priority;
        acceptanceCriteria?: string;
        projectId?: string | null;
      };
    },
    auth: AuthContext
  ): {
    signal: Signal;
    workItem?: WorkItem;
    sevenElementsValid?: boolean;
    missingFields?: string[];
  } {
    const ts = nowTimestamp();
    const sigId = `SIG-BS-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`;
    const safeUrl = params.pageUrl && /^https?:\/\//i.test(params.pageUrl.trim()) ? params.pageUrl.trim() : '';
    const redactedSummary = this.aiGateway.applyPiiPolicy(String(params.anomalySummary || '').trim()).redactedText;
    const redactedTree = this.aiGateway.applyPiiPolicy(String(params.dehydratedTree || '').slice(0, 6000)).redactedText;
    const targetSystem = String(params.targetSystem || 'ERP').trim().slice(0, 60);
    const title = String(params.pageTitle || `${targetSystem} 页面异常采集`).trim().slice(0, 140);

    const signal: Signal = {
      id: sigId,
      sourceId: 'src-bs-copilot',
      sourceSystem: targetSystem,
      sourceExternalId: safeUrl || sigId,
      title: `[端侧采集] ${title}`,
      rawContent: redactedTree || redactedSummary,
      summary: redactedSummary || `从 ${targetSystem} 页面采集的待处理异常上下文`,
      receivedAt: ts,
      relatedUserIds: [auth.user.id],
      status: '待人工确认',
      aiRecognizedIntent: '端侧页面异常转任务闭环',
      aiConfidence: 0.92,
      aiReasoning: `由 ${auth.user.name} 经 B/S 端侧副驾驶采集（已完成密码框屏蔽与 PII 脱敏），送入 HAFlow 指挥中枢处理。`,
      aiSuggestedAction: '创建新任务',
      processingHistory: [
        {
          id: `ph-${Date.now()}`,
          timestamp: ts,
          actor: auth.user.name,
          action: 'B/S端侧副驾驶采集异常信号',
          detail: `来自 ${targetSystem}${safeUrl ? ` (${safeUrl})` : ''}，已进入 HAFlow 收件箱。`,
        },
      ],
    };

    let createdWorkItem: WorkItem | undefined;
    let sevenElementsValid: boolean | undefined;
    let missingFields: string[] | undefined;

    if (params.createWorkItemDraft) {
      const se = params.sevenElements || {};
      const check = validateSevenElements(
        {
          objective: se.objective,
          ownerId: se.ownerId,
          startDate: se.startDate,
          dueDate: se.dueDate,
          priority: se.priority,
          acceptanceCriteria: se.acceptanceCriteria,
          projectId: se.projectId ?? null,
        },
        { users: this.db.getUsers(), projects: this.db.getProjects() }
      );
      sevenElementsValid = check.valid;
      missingFields = check.missingFields;

      // Strictly enforce Seven-Elements Gate: NEVER fabricate missing owner/dates/priority/project!
      const wiId = newWorkItemId();
      const ownerUser = se.ownerId ? this.db.getUsers().find((u) => u.id === se.ownerId) : undefined;
      const draftWorkItem: WorkItem = {
        id: wiId,
        title,
        description: redactedSummary,
        sourceSystem: targetSystem,
        sourceExternalId: sigId,
        sourceSignalId: sigId,
        objective: String(se.objective || '').trim(),
        ownerId: ownerUser ? ownerUser.id : '',
        assigneeType: 'human',
        assigneeId: ownerUser ? ownerUser.id : '',
        departmentId: ownerUser ? ownerUser.departmentId : auth.user.departmentId,
        startDate: String(se.startDate || '').trim(),
        dueDate: String(se.dueDate || '').trim(),
        priority: se.priority && ['P0', 'P1', 'P2', 'P3'].includes(se.priority) ? se.priority : ('' as Priority),
        acceptanceCriteria: String(se.acceptanceCriteria || '').trim(),
        projectId: se.projectId || null,
        status: check.valid ? '待开始' : '待确认',
        complexity: '中',
        effortPoints: 3,
        businessValueCategory: '合规风控',
        subtasks: [],
        comments: [],
        attachments: [],
        evidenceIds: [],
        lastUpdatedAt: ts,
      };
      createdWorkItem = draftWorkItem;
      this.db.upsertWorkItem(draftWorkItem);
      signal.convertedWorkItemId = wiId;
      signal.status = check.valid ? '已转化为任务' : '待人工确认';
    }

    this.db.upsertSignal(signal);
    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '任务创建',
      entityType: 'Signal',
      entityId: sigId,
      action: 'B/S端侧采集异常送入指挥中枢',
      result: '成功',
      detail: `${auth.user.name} 从「${targetSystem}」采集异常信号 ${sigId}${createdWorkItem ? `，生成任务 ${createdWorkItem.id}（状态：${createdWorkItem.status}）` : ''}。`,
    });

    return { signal, workItem: createdWorkItem, sevenElementsValid, missingFields };
  }
}
