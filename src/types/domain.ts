// ============================================================================
// HAFlow Unified Enterprise Domain Model (Upgraded Enterprise Full-Stack Schema)
// ============================================================================

export type WorkItemStatus =
  | '待确认'
  | '待开始'
  | '进行中'
  | '等待协作'
  | '阻塞'
  | '待验收'
  | '已完成'
  | '已取消';

export type Priority = 'P0' | 'P1' | 'P2' | 'P3';

export type SourceSystem =
  | '钉钉'
  | '飞书'
  | '企业微信'
  | 'SAP'
  | '用友'
  | '金蝶'
  | '泛微OA'
  | 'OA'
  | 'ERP'
  | 'CRM'
  | '邮件'
  | '会议纪要'
  | 'GitHub'
  | '腾讯会议'
  | '人工提交'
  | (string & {});

export type ConnectorProtocol =
  | 'REST API'
  | 'Web Service (SOAP)'
  | 'JDBC'
  | '非侵入式 UI 适配'
  | 'Webhook'
  | '文件上传';

export type SignalStatus =
  | '待 AI 处理'
  | '待人工确认'
  | '已转化为任务'
  | '已关联现有任务'
  | '已忽略'
  | '处理失败';

export type AgentRoleType =
  | '全局调度主 Agent'
  | '现场信息采集 Skill Agent'
  | '任务调度推进 Skill Agent'
  | '信息采集 Agent'
  | '任务分析 Agent'
  | '任务拆解 Agent'
  | '调度 Agent'
  | '执行 Agent'
  | '跟进 Agent'
  | '验收 Agent';

export type RiskType =
  | '即将延期'
  | '已经延期'
  | '执行失败'
  | '长时间无进展'
  | '依赖任务阻塞'
  | '缺少负责人'
  | '缺少交付标准'
  | '前置条件未满足'
  | '交付物缺失'
  | '验收被退回'
  | '成员负载异常';

export type ViewportMode = 'pc' | 'mobile' | 'pda';

export interface Organization {
  id: string;
  name: string;
  code: string;
  industry: string;
  strategicGoals: {
    id: string;
    title: string;
    quarter: string;
    ownerDeptId: string;
    targetMetric: string;
  }[];
}

export interface Department {
  id: string;
  organizationId: string;
  parentDepartmentId?: string | null;
  name: string;
  code: string;
  managerId: string;
  description: string;
  capacityHoursPerWeek: number;
}

export type ConfidentialityLevel = 'public' | 'confidential' | 'top_secret';

export type RoleDataScope =
  | 'enterprise'
  | 'dept_and_sub'
  | 'department'
  | 'custom_departments'
  | 'project'
  | 'self'
  | 'integration'
  | 'self_department';

export interface Role {
  id: string;
  name: string;
  code: string;
  permissions: string[];
  canApproveHighRiskAgent: boolean;
  canApproveDiscovery: boolean;
  description: string;
  dataScope?: RoleDataScope;
  dataScopeLabel?: string;
  customDepartmentIds?: string[];
  maxConfidentialityLevel?: ConfidentialityLevel;
  isSystem?: boolean;
}

export type EmploymentType = 'internal' | 'external';

export interface UserRoleGrant {
  roleId: string;
  assignedBy?: string;
  assignedAt?: string;
  expiresAt?: string | null;
  expired?: boolean;
  scopeDepartmentIds?: string[];
}

export type SodRuleType = 'permission_pair' | 'role_pair';

export interface SodConflictRule {
  id: string;
  name: string;
  description: string;
  ruleType: SodRuleType;
  leftValue: string;
  rightValue: string;
  severity: 'hard_block';
  enabled: boolean;
  isSystem: boolean;
  createdBy: string;
  createdAt: string;
}

export interface SodConflictViolation {
  ruleId: string;
  ruleName: string;
  ruleType: SodRuleType;
  leftRoleName: string;
  rightRoleName: string;
  reason: string;
}

export interface DerivedAccessSummary {
  userId: string;
  activeSubAdminCount: number;
  activeDelegationCount: number;
  activeResourceAllowlistCount: number;
  scopedRoleGrantCount: number;
  subAdminIds: string[];
  delegationIds: string[];
  resourceAllowlistIds: string[];
  scopedRoleIds: string[];
}

export interface JmlCleanupResult {
  revokedSubAdminCount: number;
  revokedDelegationCount: number;
  deletedResourceAllowlistCount: number;
  clearedScopedRoleCount: number;
}

export type DelegationScopeType = 'all_approvals' | 'department_management' | 'role_permissions';

export interface PermissionDelegation {
  id: string;
  delegatorUserId: string;
  delegateUserId: string;
  scopeType: DelegationScopeType;
  roleId?: string | null;
  reason: string;
  startsAt: string;
  expiresAt: string;
  status: 'active' | 'revoked' | 'expired';
  createdBy: string;
  createdAt: string;
  revokedBy?: string | null;
  revokedAt?: string | null;
}

export interface SubAdminScopeSummary {
  assignmentIds: string[];
  scopeRootDepartmentIds: string[];
  scopeDepartmentIds: string[];
  scopeDepartments: Array<{ id: string; name: string; code: string }>;
  canManageDepartments: boolean;
  canManageUsers: boolean;
  canAssignRoles: boolean;
  allowedRoleIds: string[];
  maxAssignableClearance: 'public' | 'confidential';
}

export interface DelegatedSubAdmin {
  id: string;
  userId: string;
  scopeRootDepartmentIds: string[];
  canManageDepartments: boolean;
  canManageUsers: boolean;
  canAssignRoles: boolean;
  allowedRoleIds: string[];
  maxAssignableClearance: 'public' | 'confidential';
  status: 'active' | 'revoked';
  notes: string;
  grantedBy: string;
  createdAt: string;
  revokedBy?: string | null;
  revokedAt?: string | null;
}

export type ResourceAclResourceType = 'workitem' | 'project' | 'knowledge_doc';
export type ResourceAclSubjectType = 'user' | 'department';
export type ResourceAclEffect = 'allow' | 'deny';
export type ResourceAclAccessLevel = 'read' | 'write';

export interface ResourceAccessRule {
  id: string;
  resourceType: ResourceAclResourceType;
  resourceId: string;
  subjectType: ResourceAclSubjectType;
  subjectId: string;
  effect: ResourceAclEffect;
  accessLevel: ResourceAclAccessLevel;
  reason: string;
  expiresAt?: string | null;
  createdBy: string;
  createdAt: string;
}

export interface AbacPolicyConditions {
  userDepartmentIds?: string[];
  includeSubDepartments?: boolean;
  userRoleCodes?: string[];
  userSkillsAny?: string[];
  minClearance?: ConfidentialityLevel;
  resourceConfidentialityIn?: ConfidentialityLevel[];
  resourceDepartmentIds?: string[];
  resourcePrioritiesIn?: string[];
  resourceTagsAny?: string[];
  accessModes?: Array<'read' | 'write'>;
}

export interface AbacPolicy {
  id: string;
  name: string;
  description: string;
  resourceType: ResourceAclResourceType | 'all';
  effect: ResourceAclEffect;
  priority: number;
  enabled: boolean;
  conditions: AbacPolicyConditions;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface RbacGovernanceSettings {
  requireDualApprovalForHighRisk: boolean;
  quarterlyReviewReminderDays: number;
  updatedBy?: string;
  updatedAt?: string;
}

export type PermissionChangeRequestType =
  | 'assign_user_roles'
  | 'update_role_policy'
  | 'grant_sub_admin'
  | 'grant_resource_acl';

export type PermissionChangeRiskLevel = 'medium' | 'high' | 'critical';
export type PermissionChangeStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface PermissionChangeRequest {
  id: string;
  requestType: PermissionChangeRequestType;
  targetUserId?: string | null;
  targetRoleId?: string | null;
  title: string;
  reason: string;
  payload: Record<string, unknown>;
  riskLevel: PermissionChangeRiskLevel;
  status: PermissionChangeStatus;
  requesterId: string;
  requesterName: string;
  reviewerId?: string | null;
  reviewerName?: string | null;
  reviewComment?: string | null;
  createdAt: string;
  reviewedAt?: string | null;
  executedAt?: string | null;
}

export type AccessReviewScopeType = 'all_users' | 'all_privileged' | 'department';
export type AccessReviewItemType = 'role_grant' | 'delegation' | 'sub_admin' | 'resource_acl';
export type AccessReviewDecision = 'pending' | 'retained' | 'revoked';

export interface AccessReviewCampaign {
  id: string;
  title: string;
  quarter: string;
  scopeType: AccessReviewScopeType;
  departmentId?: string | null;
  dueDate: string;
  status: 'in_progress' | 'completed' | 'archived';
  createdBy: string;
  createdByName: string;
  createdAt: string;
  completedAt?: string | null;
  stats?: {
    total: number;
    pending: number;
    retained: number;
    revoked: number;
    highRiskCount: number;
  };
}

export interface AccessReviewItem {
  id: string;
  campaignId: string;
  userId: string;
  userName: string;
  departmentId: string;
  departmentName: string;
  itemType: AccessReviewItemType;
  targetRefId: string;
  targetLabel: string;
  riskFlags: string[];
  decision: AccessReviewDecision;
  reviewerId?: string | null;
  reviewerName?: string | null;
  decisionComment?: string | null;
  decidedAt?: string | null;
  revokedExecuted: boolean;
}

export interface EffectiveAccessReport {
  user: {
    id: string;
    name: string;
    email: string;
    title: string;
    departmentId: string;
    departmentName: string;
    secondaryDepartmentIds?: string[];
    secondaryDepartmentNames?: string[];
    directManagerId?: string | null;
    directManagerName?: string | null;
    employmentType?: EmploymentType;
    active: boolean;
  };
  activeRoles: Array<{
    id: string;
    name: string;
    code: string;
    dataScope: RoleDataScope;
    dataScopeLabel: string;
    maxConfidentialityLevel: ConfidentialityLevel;
    expiresAt?: string | null;
    scopeDepartmentIds?: string[];
    scopeDepartmentNames?: string[];
    source: 'direct' | 'delegated';
    delegatorName?: string;
  }>;
  expiredGrants: Array<{
    roleId: string;
    roleName: string;
    expiresAt: string;
  }>;
  incomingDelegations: Array<{
    id: string;
    delegatorUserId: string;
    delegatorName: string;
    scopeType: DelegationScopeType;
    roleName?: string | null;
    reason: string;
    startsAt: string;
    expiresAt: string;
  }>;
  subAdminScope?: SubAdminScopeSummary | null;
  permissions: string[];
  maxConfidentialityLevel: ConfidentialityLevel;
  canViewSensitiveFields: boolean;
  isEnterpriseScope: boolean;
  isStrictSelfOnly: boolean;
  manageableDepartments: Array<{ id: string; name: string; code: string }>;
  readableDepartments: Array<{ id: string; name: string; code: string }>;
}

export interface AccessSimulationResult {
  allowed: boolean;
  targetType: 'permission' | 'department' | 'workitem' | 'project' | 'knowledge_doc';
  summary: string;
  reasons: string[];
  effectiveClearance: ConfidentialityLevel;
  effectiveScopes: string[];
}

export type ProjectMemberRole = 'project_admin' | 'project_editor' | 'project_viewer';

export interface ProjectMember {
  id: string;
  projectId: string;
  userId: string;
  projectRole: ProjectMemberRole;
  grantedBy: string;
  createdAt: string;
}

export interface User {
  id: string;
  name: string;
  email: string;
  title: string;
  departmentId: string;
  secondaryDepartmentIds?: string[];
  directManagerId?: string | null;
  employmentType?: EmploymentType;
  roleId: string;
  roleIds?: string[];
  roleGrants?: UserRoleGrant[];
  initials: string;
  avatarColor: string;
  weeklyCapacityPoints: number;
  availableHoursPerWeek?: number;
  skills?: string[];
  responsibilities?: string[];
  historicalOnTimeRate?: number;
  historicalCompletedCount?: number;
  active: boolean;
}

export interface Agent {
  id: string;
  name: string;
  code: string;
  role: AgentRoleType;
  tier?: 'master' | 'skill' | 'specialist';
  departmentId: string;
  responsibility: string;
  capabilities: string[];
  status: '运行中' | '空闲' | '等待审批' | '异常';
  currentWorkItemId: string | null;
  totalExecutions: number;
  successCount: number;
  lastExecutedAt: string;
  requiresApprovalForHighRisk: boolean;
  allowedActions: string[];
  inputBoundary?: string;
  outputBoundary?: string;
  maxConfidentialityLevel?: ConfidentialityLevel;
  enforceCallerObo?: boolean;
}

export interface AgentOboBoundary {
  agentId: string;
  agentName: string;
  enforceCallerObo: boolean;
  callerClearance: ConfidentialityLevel;
  agentMaxConfidentiality: ConfidentialityLevel;
  effectiveMaxConfidentiality: ConfidentialityLevel;
  isEnterpriseScope: boolean;
  isExternalContractor: boolean;
  readableDepartmentIds: string[];
}

export interface FieldMapping {
  externalField: string;
  externalType: string;
  internalField: string;
  transformRule: string;
  targetType?: 'string' | 'number' | 'boolean' | 'date' | 'array';
  defaultValue?: string;
  required?: boolean;
  enumMap?: Record<string, string>;
  onError?: 'fail' | 'default' | 'skip';
}

export type DomainSyncDirection = 'inbound' | 'outbound' | 'bidirectional';

export interface DomainSyncPolicy {
  enabled: boolean;
  direction: DomainSyncDirection;
  intervalMinutes: number;
}

export interface ConnectorDomainSyncPolicies {
  organization: DomainSyncPolicy;
  messaging: DomainSyncPolicy;
  approvals: DomainSyncPolicy;
}

export interface Source {
  id: string;
  code?: string;
  name: SourceSystem | (string & {});
  vendor: string;
  protocol?: ConnectorProtocol;
  connectionStatus: '已连接' | '同步异常' | '待配置' | '待配置外部凭据';
  externalEnvReady?: boolean;
  requiredEnvVars?: string[];
  integrationMode: string;
  endpoint: string;
  lastSyncAt: string;
  syncSuccessRate: number;
  avgLatencyMs?: number;
  syncedEventCount: number;
  failedEventCount: number;
  syncIntervalMinutes: number;
  supportsWriteback?: boolean;
  isCustom?: boolean;
  domainSyncPolicies?: ConnectorDomainSyncPolicies;
  fieldMappings: FieldMapping[];
  recentSyncLogs: {
    id: string;
    timestamp: string;
    status: '成功' | '失败' | '沙箱验证';
    eventsFetched: number;
    latencyMs?: number;
    message: string;
  }[];
}

// Strict 7 Elements (目标, 责任人, 开始时间, 截止时间, 优先级, 交付标准, 关联项目)
// Plus title & assignee metadata
export interface SevenElementsDraft {
  title: string;
  objective: string;
  ownerId: string;
  assigneeType: 'human' | 'agent';
  assigneeId: string;
  startDate: string;
  dueDate: string;
  priority: Priority;
  acceptanceCriteria: string;
  projectId: string | null;
  sourceExcerpt?: string;
  missingFields: string[];
  uncertainFields?: string[];
  validationErrors?: string[];
}

export interface SignalProcessingRecord {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  detail: string;
}

export type DataOrigin = 'seed_demo' | 'runtime_real';

export interface Signal {
  id: string;
  dataOrigin?: DataOrigin;
  sourceId: string;
  sourceSystem: SourceSystem;
  sourceExternalId: string;
  title: string;
  rawContent: string;
  summary: string;
  receivedAt: string;
  relatedUserIds: string[];
  status: SignalStatus;
  aiRecognizedIntent: string;
  aiConfidence: number;
  aiReasoning: string;
  aiSuggestedAction:
    | '创建新任务'
    | '关联已有任务'
    | '关联已有项目'
    | '合并重复信息'
    | '无需处理'
    | '转交人工判断';
  suggestedTargetWorkItemId?: string;
  suggestedTargetProjectId?: string;
  duplicateOfSignalId?: string;
  sevenElementsDraft?: SevenElementsDraft;
  extractedDrafts?: SevenElementsDraft[];
  convertedWorkItemId?: string;
  linkedWorkItemId?: string;
  linkedProjectId?: string;
  mergedIntoSignalId?: string;
  assignedReviewerId?: string;
  failureReason?: string;
  processingHistory: SignalProcessingRecord[];
}

export interface WorkItemSubtask {
  id: string;
  title: string;
  objective?: string;
  inputs?: string;
  expectedOutputs?: string;
  startDate?: string;
  dueDate?: string;
  prerequisites?: string[];
  acceptanceCriteria?: string;
  executionMode?: 'serial' | 'parallel' | 'conditional';
  conditionExpr?: string;
  done: boolean;
  status?: '待开始' | '进行中' | '已完成' | '阻塞';
  assigneeType: 'human' | 'agent';
  assigneeId: string;
}

export interface WorkItemComment {
  id: string;
  authorType: 'human' | 'agent';
  authorId: string;
  content: string;
  createdAt: string;
}

export interface WorkItemAttachment {
  id: string;
  name: string;
  size: string;
  type: string;
  uploadedAt: string;
  uploadedBy: string;
}

export interface WorkItem {
  id: string;
  dataOrigin?: DataOrigin;
  title: string;
  description: string;
  sourceSystem: SourceSystem;
  sourceExternalId: string;
  sourceSignalId?: string;
  objective: string;
  ownerId: string;
  assigneeType: 'human' | 'agent';
  assigneeId: string;
  departmentId: string;
  startDate: string;
  dueDate: string;
  completedAt?: string;
  priority: Priority;
  confidentialityLevel?: ConfidentialityLevel;
  acceptanceCriteria: string;
  projectId: string | null;
  status: WorkItemStatus;
  complexity: '低' | '中' | '高';
  effortPoints: number;
  businessValueCategory: '营收增长' | '客户留存' | '研发效能' | '合规风控' | '成本优化';
  requiredSkills?: string[];
  tags?: string[];
  subtasks: WorkItemSubtask[];
  comments: WorkItemComment[];
  attachments: WorkItemAttachment[];
  evidenceIds: string[];
  acceptanceNote?: string;
  acceptedBy?: string;
  acceptedAt?: string;
  lastUpdatedAt: string;
}

export interface Project {
  id: string;
  dataOrigin?: DataOrigin;
  code: string;
  name: string;
  objective: string;
  ownerId: string;
  departmentId: string;
  memberIds: string[];
  startDate: string;
  endDate: string;
  status: '规划中' | '进行中' | '有风险' | '已完成';
  priority: Priority;
  confidentialityLevel?: ConfidentialityLevel;
  strategicGoalId: string;
  riskSummary: string;
  deliverables: {
    id: string;
    title: string;
    status: '未开始' | '编写中' | '已交付';
    ownerId: string;
  }[];
  originDiscoveryId?: string;
}

export interface TaskDependency {
  id: string;
  fromWorkItemId: string;
  toWorkItemId: string;
  type: 'blocks' | 'relates_to';
  note?: string;
}

export type ExecutionStepStatus =
  | '待执行'
  | '执行中'
  | '待审批'
  | '等待执行器'
  | '已完成'
  | '失败'
  | '已阻断'
  | '已暂停'
  | '已跳过';

export interface ExecutionStep {
  id: string;
  planNodeId?: string;
  executionId: string;
  stepOrder: number;
  topoLevel?: number;
  title: string;
  executionMode?: 'serial' | 'parallel' | 'conditional';
  conditionExpr?: string;
  dependsOnStepIds?: string[];
  blockedByStepIds?: string[];
  status: ExecutionStepStatus;
  timestamp: string;
  startedAt?: string;
  completedAt?: string;
  durationMs: number;
  logDetail: string;
  outputSnippet?: string;
  isHighRisk?: boolean;
  requiresApproval?: boolean;
  approvalId?: string;
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  approvedBy?: string;
  approvedAt?: string;
  toolName?: string;
  toolInput?: Record<string, unknown>;
  toolOutput?: Record<string, unknown>;
  evidenceId?: string;
  errorCode?: string;
  errorMessage?: string;
  timeoutMs?: number;
  attemptCount?: number;
  executorStatus?: 'ready' | 'missing_executor' | 'unconfigured_connector' | 'blocked_policy';
}

export interface ExecutionPlanNode {
  id: string;
  title: string;
  objective: string;
  inputs: string;
  expectedOutputs: string;
  assigneeType: 'human' | 'agent';
  assigneeId: string;
  startDate: string;
  dueDate: string;
  prerequisites: string[];
  acceptanceCriteria: string;
  executionMode: 'serial' | 'parallel' | 'conditional';
  conditionExpr?: string;
  isHighRisk?: boolean;
  requiresApproval?: boolean;
  toolName?: string;
  toolInput?: Record<string, unknown>;
  timeoutMs?: number;
}

export interface ExecutionStepInvocation {
  id: string;
  executionId: string;
  stepId: string;
  attemptNo: number;
  toolName: string;
  toolInput: Record<string, unknown>;
  status: 'succeeded' | 'failed' | 'timeout' | 'waiting_executor' | 'blocked_policy' | 'permission_denied';
  startedAt: string;
  completedAt: string;
  durationMs: number;
  output?: Record<string, unknown>;
  evidenceId?: string;
  errorCode?: string;
  errorMessage?: string;
  actorId: string;
  actorName: string;
}

export interface ToolAdapterSummary {
  name: string;
  displayName: string;
  description: string;
  riskLevel: 'standard' | 'high';
  requiredPermissions: string[];
  requiresExternalConnector: boolean;
  defaultTimeoutMs: number;
}

export interface Execution {
  id: string;
  dataOrigin?: DataOrigin;
  workItemId: string;
  agentId: string;
  status: '待审批' | '执行中' | '已暂停' | '等待执行器' | '待验收' | '已完成' | '失败' | '已人工接管';
  planSummary: string;
  proposedSubtasks: string[];
  planNodes?: ExecutionPlanNode[];
  highRiskWarning?: string;
  approvedBy?: string;
  approvedAt?: string;
  startedAt: string;
  completedAt?: string;
  progressPercent: number;
  currentStepTitle: string;
  steps: ExecutionStep[];
  resultSummary?: string;
  deliverableArtifacts?: {
    id: string;
    title: string;
    format: string;
    summary: string;
  }[];
  retryCount: number;
  replanCount?: number;
  failureReason?: string;
  runtimeState?: Record<string, unknown>;
  lastHeartbeatAt?: string;
  recoveredCount?: number;
  humanInterventions: {
    id: string;
    timestamp: string;
    userId: string;
    action: string;
    note: string;
  }[];
}

export interface DeliverableReviewCriterion {
  criterion: string;
  status: '已满足' | '部分满足' | '未满足';
  evidence: string;
  gap?: string;
}

export interface DeliverableReviewReport {
  id: string;
  workItemId: string;
  verdict: '建议通过' | '需补充修改' | '不符合标准';
  complianceScore: number;
  summary: string;
  criteriaChecklist: DeliverableReviewCriterion[];
  missingItems: string[];
  riskNotes: string[];
  modelUsed: string;
  reviewedAt: string;
  deliverableTitle: string;
  deliverableFileName?: string;
  evidenceId: string;
}

export interface Evidence {
  id: string;
  dataOrigin?: DataOrigin;
  type: '原始信号' | '执行产物' | '验收记录' | '会议纪要' | '系统日志' | '交付物附件' | 'AI验收辅审报告';
  title: string;
  summary: string;
  sourceSystem: SourceSystem | 'HAFlow Agent';
  sourceExternalId: string;
  createdAt: string;
  createdBy: string;
  relatedWorkItemId?: string;
  relatedProjectId?: string;
  relatedDiscoveryId?: string;
  fileName?: string;
  fileSize?: number;
  extractedText?: string;
  reviewReport?: DeliverableReviewReport;
}

export interface Approval {
  id: string;
  targetType: 'discovery' | 'agent_plan' | 'work_acceptance' | 'workflow_approval';
  targetId: string;
  title: string;
  requesterType: 'human' | 'agent';
  requesterId: string;
  approverId: string;
  status: '待审批' | '已批准' | '已驳回';
  createdAt: string;
  decidedAt?: string;
  comment?: string;
}

export interface AuditEvent {
  id: string;
  timestamp: string;
  actorType: 'human' | 'agent' | 'system';
  actorId: string;
  actorName: string;
  category?:
    | '任务创建'
    | '任务编辑'
    | '任务拆解'
    | '任务派发'
    | 'Agent执行'
    | '催办升级'
    | '审批验收'
    | '系统集成'
    | '权限变更'
    | '异常告警';
  entityType: 'Signal' | 'WorkItem' | 'Project' | 'Execution' | 'Discovery' | 'Risk' | 'Source' | 'Workflow' | 'Auth' | 'Transaction' | 'System';
  entityId: string;
  action: string;
  result?: '成功' | '拒绝' | '失败';
  detail: string;
  sourceRef?: string;
  prevHash?: string;
  entryHash?: string;
}

export interface AuditIntegrityStatus {
  appendOnlyProtected: boolean;
  triggers: string[];
  totalCount: number;
  chainedCount: number;
  chainValid: boolean;
  brokenIds: string[];
  demoResetAllowed: boolean;
}

export interface MetricDefinition {
  id: string;
  scope: 'personal' | 'department' | 'enterprise';
  category: '工作投入' | '执行过程' | '交付结果' | '业务价值';
  name: string;
  formula: string;
  unit: string;
  caveat: string;
}

export interface DiscoveryEvidenceItem {
  kind: 'signal' | 'work_item' | 'dependency' | 'evidence';
  id: string;
  sourceSystem: string;
  sourceExternalId?: string;
  title: string;
  excerpt: string;
  status?: string;
  timestamp?: string;
}

export interface DiscoveryFactVerification {
  verifiedSignalCount: number;
  verifiedWorkItemCount: number;
  verifiedDependencyCount: number;
  distinctSourceCount: number;
  strippedHallucinatedIds: string[];
  analyzedAt: string;
  modelUsed?: string;
}

export interface WorkDiscovery {
  id: string;
  dataOrigin?: DataOrigin;
  category:
    | '潜在专项项目'
    | '重复问题聚簇'
    | '关联需求发现'
    | '未解决问题识别'
    | '依赖与阻塞风险';
  title: string;
  problemSummary: string;
  relatedSignalIds: string[];
  relatedWorkItemIds: string[];
  relatedDependencyIds?: string[];
  sourceSystems?: string[];
  evidenceChain?: DiscoveryEvidenceItem[];
  factVerification?: DiscoveryFactVerification;
  evidenceSummary: string;
  aiReasoning: string;
  suggestedActionType: '创建项目' | '创建任务' | '关联现有工作';
  suggestedActionLabel: string;
  suggestedProjectDraft?: {
    name: string;
    code: string;
    objective: string;
    departmentId: string;
    ownerId: string;
    priority: Priority;
    startDate?: string;
    endDate?: string;
    subtasks: {
      title: string;
      objective: string;
      departmentId: string;
      ownerId: string;
      assigneeType: 'human' | 'agent';
      assigneeId: string;
      startDate?: string;
      dueDate: string;
      acceptanceCriteria: string;
    }[];
  };
  suggestedWorkItemDraft?: {
    title: string;
    objective: string;
    departmentId: string;
    ownerId: string;
    assigneeType: 'human' | 'agent';
    assigneeId: string;
    startDate?: string;
    dueDate: string;
    priority: Priority;
    acceptanceCriteria: string;
    projectId?: string | null;
  };
  impactScope: string;
  priority: Priority;
  confidence: number;
  hasCounterEvidence: boolean;
  counterEvidenceDetail?: string;
  status: '待评估' | '已批准' | '已忽略';
  createdAt: string;
  createdProjectId?: string;
  createdWorkItemId?: string;
  linkedWorkItemId?: string;
  decisionNote?: string;
}

export type RiskNotificationDeliveryStatus =
  | '发送成功'
  | '待配置连接器'
  | '发送失败'
  | '已跳过(防重)';

export interface RiskNotificationRecord {
  id: string;
  riskId: string;
  workItemId: string;
  actionType: '催办' | '升级通知';
  recipientId: string;
  recipientName: string;
  connectorId: string;
  connectorName: string;
  sentAt: string;
  sentAtMs: number;
  deliveryStatus: RiskNotificationDeliveryStatus;
  externalReceiptId?: string;
  failureReason?: string;
  idempotencyKey: string;
}

export interface RiskAlert {
  id: string;
  dataOrigin?: DataOrigin;
  workItemId: string;
  executionId?: string;
  riskType: RiskType;
  severity: '高' | '中' | '低';
  title: string;
  reason: string;
  aiSuggestion: string;
  detectedAt: string;
  status: '待处理' | '处理中' | '已缓解';
  actionsTaken: {
    id: string;
    timestamp: string;
    actorName: string;
    actionType: '催办' | '升级通知' | '重新分配' | 'Agent重试' | '暂停执行' | '人工接管' | '补齐标准' | '重规划';
    note: string;
    recipientId?: string;
    recipientName?: string;
    connectorId?: string;
    connectorName?: string;
    sentAt?: string;
    deliveryStatus?: RiskNotificationDeliveryStatus;
    externalReceiptId?: string;
    failureReason?: string;
  }[];
}

export interface AssigneeCandidate {
  userId: string;
  userName: string;
  title: string;
  departmentName: string;
  totalScore: number;
  breakdown: {
    skillScore: number;
    responsibilityScore: number;
    historicalScore: number;
    workloadScore: number;
    affinityScore: number;
  };
  currentLoadPercent: number;
  availableHours: number;
  matchedSkills: string[];
  reasons: string[];
}

export interface AssigneeRecommendationResult {
  suitable: boolean;
  recommendedUserId: string | null;
  noSuitableReason?: string;
  requiredSkillsDetected: string[];
  candidates: AssigneeCandidate[];
}

export const WORKFLOW_NODE_TYPES = [
  'trigger',
  'source',
  'mapping',
  'condition',
  'approval',
  'action',
  'exception',
  'target',
] as const;

export type WorkflowNodeType = (typeof WORKFLOW_NODE_TYPES)[number];

export type WorkflowEdgeBranch =
  | 'default'
  | 'true'
  | 'false'
  | 'on_error'
  | 'approved'
  | 'rejected';

export interface WorkflowNode {
  id: string;
  type: WorkflowNodeType;
  label: string;
  config: Record<string, unknown>;
  position?: { x: number; y: number };
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  branch: WorkflowEdgeBranch;
  label?: string;
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  description: string;
  status: '草稿' | '已发布' | '已暂停' | '已停用';
  triggerType: 'webhook' | 'schedule' | 'event' | 'manual';
  sourceConnectorId: string;
  targetConnectorId: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  version: number;
  updatedAt: string;
  createdBy: string;
}

export interface WorkflowRunNodeLog {
  nodeId: string;
  nodeLabel: string;
  nodeType: WorkflowNodeType;
  status: '成功' | '跳过' | '失败' | '补偿' | '等待审批' | '已驳回';
  durationMs: number;
  detail: string;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  workflowName: string;
  status: '成功' | '失败' | '已补偿' | '等待审批' | '已驳回';
  startedAt: string;
  completedAt: string;
  durationMs: number;
  idempotencyKey: string;
  inputPayload: Record<string, unknown>;
  outputPayload?: Record<string, unknown>;
  nodeLogs: WorkflowRunNodeLog[];
  pendingNodeId?: string;
  pendingApprovalId?: string;
  compensationSummary?: string;
  errorMessage?: string;
}

export type TransactionStatus =
  | '执行中'
  | '重试中'
  | '已完成'
  | '待外部配置'
  | '失败'
  | '已补偿回滚'
  | '补偿失败';

export type CompensationStatus = '未触发' | '无需补偿' | '已补偿' | '补偿失败';

export interface CompensationResult {
  executed: boolean;
  verified: boolean;
  summary: string;
  actionsTaken: string[];
  affectedEntityIds?: string[];
  evidenceId?: string;
  error?: string;
}

export interface TransactionRecord {
  id: string;
  idempotencyKey: string;
  operation: string;
  sourceSystem: string;
  targetSystem: string;
  entityType: string;
  entityId: string;
  status: TransactionStatus;
  retryCount: number;
  maxRetries: number;
  externalDelivered?: boolean | null;
  externalMode?: string;
  externalReceiptId?: string;
  compensationStatus?: CompensationStatus;
  compensationVerified?: boolean;
  compensationAction?: string;
  compensationError?: string;
  compensationEvidence?: string;
  backoffMsTotal?: number;
  leaseExpiresAt?: string;
  errorDetail?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConsistencyIssue {
  id: string;
  severity: '高' | '中' | '低';
  category:
    | 'stale_in_flight'
    | 'compensation_failed'
    | 'unverified_compensation'
    | 'external_status_mismatch'
    | 'idempotency_drift'
    | 'pending_external_config'
    | 'orphan_signal'
    | 'inconsistent_work_item';
  entityType: 'Transaction' | 'IdempotencyKey' | 'Signal' | 'WorkItem';
  entityId: string;
  summary: string;
  suggestedAction: string;
}

export interface ConsistencyCheckReport {
  checkedAt: string;
  healthy: boolean;
  totalTransactions: number;
  inProgressCount: number;
  completedCount: number;
  pendingConfigCount: number;
  compensatedCount: number;
  compensationFailedCount: number;
  failedCount: number;
  staleInFlightCount: number;
  externalMismatchCount: number;
  unverifiedCompensationCount: number;
  idempotencyDriftCount: number;
  recoveredStaleLocks: number;
  orphanSignals: number;
  inconsistentWorkItems: string[];
  issues: ConsistencyIssue[];
}

export interface DashboardDataProvenance {
  mode: 'live_business_only' | 'mixed_with_demo' | 'demo_seed_only' | 'empty';
  includeDemoData: boolean;
  demoPreviewAllowed: boolean;
  containsDemoSeedData: boolean;
  liveWorkItemCount: number;
  seedDemoWorkItemCount: number;
  excludedSeedDemoCount: number;
  liveProjectCount: number;
  seedDemoProjectCount: number;
  databaseSource: string;
  disclaimer: string;
}

export interface MetricFormulaTransparency {
  id: string;
  name: string;
  formula: string;
  currentValue: string;
  inputsSummary: string;
  sourceTable: string;
  caveat?: string;
}

export interface PersonalSummaryReport {
  userId: string;
  generatedAt: string;
  periodLabel: string;
  summaryText: string;
  highlights: string[];
  risksAndBlockers: string[];
  nextPriorities: string[];
  valueLedger: {
    category: string;
    completedCount: number;
    effortPoints: number;
    onTimeRate: number | null;
  }[];
  llmModel: string;
  dataProvenance?: DashboardDataProvenance;
}

export type NavModule =
  | 'dashboard'
  | 'inbox'
  | 'discovery'
  | 'projects'
  | 'workitems'
  | 'agents'
  | 'risks'
  | 'analytics'
  | 'integrations'
  | 'organization'
  | 'knowledge'
  | 'docstudio'
  | 'goalagent'
  | 'approvalagent'
  | 'admincenter';

export type CapabilityPackId =
  | 'core'
  | 'pack-approval'
  | 'pack-tasks'
  | 'pack-knowledge'
  | 'pack-agents'
  | 'pack-aibase';

export interface CapabilityPackMeta {
  id: CapabilityPackId;
  name: string;
  description: string;
  mandatory: boolean;
  modules: NavModule[];
}

export interface SystemCapabilitiesPayload {
  profileId: string;
  profileLabel: string;
  isLite: boolean;
  enabledPacks: CapabilityPackId[];
  disabledPacks: CapabilityPackId[];
  enabledModules: NavModule[];
  defaultModule: NavModule;
  unknownTokens: string[];
  packs: Array<CapabilityPackMeta & { enabled: boolean }>;
  embed?: {
    configured: boolean;
    allowedOrigins: string[];
    rejectedTokens: string[];
    frameAncestorsDirective: string;
  };
  delivery?: DeliveryPositioningMeta;
}

export type KnowledgeProfileKind = '客户' | '供应商' | '项目' | '合同' | '公司家底';

export interface KnowledgeBusinessProfile {
  id: string;
  kind: KnowledgeProfileKind;
  name: string;
  aliases: string[];
  summary: string;
  attributes: Record<string, string>;
  pitfalls: string;
  departmentId: string | null;
  status: '现行有效' | '已停用';
  dataOrigin: 'live_business' | 'seed_demo';
  createdBy: string;
  updatedAt: string;
}

export type KnowledgeBucket = '制度与红线' | '公司家底与业绩' | '优秀范本与片段' | '项目过程文件';

export interface KnowledgeDocumentChunk {
  index: number;
  heading: string;
  content: string;
}

export interface KnowledgeDocument {
  id: string;
  bucket: KnowledgeBucket;
  title: string;
  version: string;
  status: '现行有效' | '已废止';
  departmentId: string | null;
  confidentialityLevel?: ConfidentialityLevel;
  fileName: string;
  format: string;
  rawContent: string;
  chunks: KnowledgeDocumentChunk[];
  tags: string[];
  effectiveDate: string;
  dataOrigin: 'live_business' | 'seed_demo';
  createdBy: string;
  updatedAt: string;
}

export type KnowledgeRuleScenario =
  | '采购合同'
  | '销售合同'
  | 'EPC工程合同'
  | '招标文件核查'
  | '标书合规检查'
  | '通用文书';

export type KnowledgeRuleSeverity = '红线必拦' | '高风险提示' | '建议优化';

export interface KnowledgeReviewRule {
  id: string;
  title: string;
  scenario: KnowledgeRuleScenario;
  severity: KnowledgeRuleSeverity;
  checkCriteria: string;
  suggestedClause: string;
  policyRef: string;
  sourceDocId: string | null;
  status: '已启用' | '草稿待审' | '已停用';
  hitCount: number;
  departmentId: string | null;
  dataOrigin: 'live_business' | 'seed_demo';
  createdBy: string;
  updatedAt: string;
}

export type KnowledgeTemplateDocType = '投标文件' | '招标文件' | '标准合同' | '项目周报' | '专项汇报';

export interface KnowledgeTemplateSlot {
  key: string;
  label: string;
  sourceType: 'fact_profile' | 'knowledge_bucket' | 'llm_generate' | 'manual_input';
  profileKind?: KnowledgeProfileKind;
  bucket?: KnowledgeBucket;
  queryHint?: string;
  instruction: string;
}

export interface KnowledgeDocTemplate {
  id: string;
  name: string;
  docType: KnowledgeTemplateDocType;
  description: string;
  skeletonContent: string;
  slots: KnowledgeTemplateSlot[];
  version: string;
  status: '现行有效' | '已废止';
  departmentId: string | null;
  dataOrigin: 'live_business' | 'seed_demo';
  createdBy: string;
  updatedAt: string;
}

export interface KnowledgeSearchHit {
  kind: 'document_chunk' | 'business_profile' | 'review_rule';
  id: string;
  title: string;
  bucketOrCategory: string;
  status: string;
  version?: string;
  heading?: string;
  snippet: string;
  matchedTerms: string[];
  score: number;
}

export interface KnowledgeTemplateSlotPreview {
  key: string;
  label: string;
  sourceType: KnowledgeTemplateSlot['sourceType'];
  filledContent: string;
  provenance: string;
  zeroHallucination: boolean;
}

export interface KnowledgeOverview {
  activeDocumentCount: number;
  obsoleteDocumentCount: number;
  profileCount: number;
  aliasCount: number;
  activeRuleCount: number;
  draftRuleCount: number;
  activeTemplateCount: number;
  bucketCounts: Record<KnowledgeBucket, number>;
  profileKindCounts: Record<KnowledgeProfileKind, number>;
}

export type DocRiskLevel = '高风险' | '中风险' | '低风险' | '合规通过';
export type DocFindingDisposition = '待处理' | '已采纳改写' | '已忽略说明';

export interface DocMatchedProfileAlert {
  profileId: string;
  name: string;
  kind: KnowledgeProfileKind;
  matchedAlias: string;
  pitfalls: string;
}

export interface DocComplianceFinding {
  id: string;
  ruleId?: string;
  ruleTitle: string;
  severity: KnowledgeRuleSeverity;
  quote: string;
  riskAnalysis: string;
  suggestedRewrite: string;
  policyRef: string;
  disposition: DocFindingDisposition;
}

export interface DocComplianceReview {
  id: string;
  title: string;
  scenario: KnowledgeRuleScenario;
  fileName: string;
  sourceText: string;
  matchedProfiles: DocMatchedProfileAlert[];
  appliedRuleIds: string[];
  riskLevel: DocRiskLevel;
  summary: string;
  findings: DocComplianceFinding[];
  llmModel: string;
  linkedWorkItemId: string | null;
  departmentId: string | null;
  dataOrigin: 'live_business' | 'seed_demo';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type DocDraftGenerationMode = 'zero_hallucination_only' | 'ai_assisted';
export type DocDraftStatus = '草稿编辑中' | '已送审' | '已定稿';

export interface DocGeneratedDraft {
  id: string;
  title: string;
  docType: KnowledgeTemplateDocType;
  templateId: string;
  templateName: string;
  projectTitle: string;
  targetProfileId: string | null;
  targetProfileName: string;
  requirementsText: string;
  generationMode: DocDraftGenerationMode;
  slots: KnowledgeTemplateSlotPreview[];
  renderedContent: string;
  llmModel: string;
  status: DocDraftStatus;
  linkedReviewId: string | null;
  departmentId: string | null;
  dataOrigin: 'live_business' | 'seed_demo';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocStudioOverview {
  totalReviews: number;
  highRiskReviews: number;
  pendingRedlineFindings: number;
  totalDrafts: number;
  finalizedDrafts: number;
}

export type GoalAgentFocusArea =
  | '采购与合同体检'
  | '跨系统异常排查'
  | '招投标合规筹备'
  | '综合经营专项';

export type GoalAgentMissionStatus = '执行中' | '待人工批准动作' | '已完成' | '失败';

export type CustomSkillExecutionMode =
  | 'knowledge_evidence_check'
  | 'llm_grounded_analysis'
  | 'connector_action_query'
  | 'template_drafting'
  | 'proposed_action_guard';

export type ConnectorActionKind = 'read_query' | 'write_action';
export type ConnectorActionHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH';
export type ConnectorActionAuthMode = 'none' | 'bearer_env' | 'api_key_header_env' | 'basic_env' | 'query_param_env' | 'weaver_e9_rsa_env';
export type ConnectorActionLastStatus =
  | '未测试'
  | '联调成功'
  | '待配置外部凭据'
  | '地址受策略拦截'
  | '调用失败';

export interface ConnectorActionTemplate {
  id: string;
  connectorId: string;
  connectorName: string;
  connectorEndpoint: string;
  slug: string;
  displayName: string;
  description: string;
  actionKind: ConnectorActionKind;
  httpMethod: ConnectorActionHttpMethod;
  pathTemplate: string;
  authMode: ConnectorActionAuthMode;
  authEnvVar: string;
  authHeaderName: string;
  envVarConfigured: boolean;
  queryParams: CustomSkillInputField[];
  bodyTemplate: string;
  responseExtractPaths: string[];
  timeoutMs: number;
  requiresHumanApproval: boolean;
  enabled: boolean;
  callCount: number;
  lastCalledAt: string | null;
  lastStatus: ConnectorActionLastStatus;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectorActionTestResult {
  actionTemplateId: string;
  slug: string;
  displayName: string;
  actionKind: ConnectorActionKind;
  delivered: boolean;
  mode: 'live_http' | 'external_env_required' | 'url_blocked' | 'approval_required' | 'error';
  httpStatus?: number;
  latencyMs: number;
  resolvedUrl: string;
  missingEnvVars?: string[];
  urlPolicyReason?: string;
  extractedFields: Record<string, unknown>;
  rawPreview?: string;
  message: string;
}

export interface CustomSkillInputField {
  key: string;
  label: string;
  required: boolean;
  placeholder?: string;
}

export interface EnterpriseSkillInfo {
  name: string;
  displayName: string;
  category: '知识与档案' | '跨系统核对' | '合规与文书' | '受控动作' | '企业自定义';
  description: string;
  riskLevel: 'standard' | 'high';
  requiresHumanApproval: boolean;
  source?: 'builtin' | 'custom';
  customSkillId?: string;
  enabled?: boolean;
  executionMode?: CustomSkillExecutionMode;
  allowedRoleCodes?: string[];
  inputFields?: CustomSkillInputField[];
  runCount?: number;
  version?: string;
}

export interface EnterpriseCustomSkill {
  id: string;
  slug: string;
  skillName: string;
  displayName: string;
  category: '知识与档案' | '跨系统核对' | '合规与文书' | '受控动作' | '企业自定义';
  description: string;
  executionMode: CustomSkillExecutionMode;
  riskLevel: 'standard' | 'high';
  requiresHumanApproval: boolean;
  enabled: boolean;
  inputFields: CustomSkillInputField[];
  boundBuckets: KnowledgeBucket[];
  boundRuleScenarios: KnowledgeRuleScenario[];
  boundProfileKinds: KnowledgeProfileKind[];
  boundTemplateId: string | null;
  boundActionTemplateIds: string[];
  boundMcpToolIds?: string[];
  includeLedgerContext: boolean;
  instructions: string;
  outputRequirements: string;
  allowedRoleCodes: string[];
  departmentId: string | null;
  version: string;
  runCount: number;
  lastRunAt: string | null;
  dataOrigin: 'live_business' | 'seed_demo';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentGovernancePolicy {
  id: string;
  maxAutonomousRounds: number;
  maxSkillsPerMission: number;
  requireHumanApprovalForHighRisk: boolean;
  requireHumanApprovalForExternalWrite: boolean;
  enforceStrictEvidenceGrounding: boolean;
  enforceSevenElementsGate: true;
  approvalAmountThresholdWan: number;
  disabledSkillNames: string[];
  roleSkillAllowlist: Record<string, string[]>;
  governanceNotes: string;
  updatedBy: string;
  updatedAt: string;
}

export interface GovernanceGuardrailItem {
  id: string;
  title: string;
  enforcementMode: 'hard_code' | 'hard_and_prompt' | 'locked_system';
  active: boolean;
  scopeEngines: string[];
  currentValue: string;
  description: string;
}

export interface GovernancePendingMissionAction {
  missionId: string;
  actionId: string;
  focusArea: GoalAgentFocusArea;
  goalText: string;
  actionType: GoalAgentProposedActionType;
  title: string;
  detail: string;
  riskLevel: 'standard' | 'high';
  createdBy: string;
  createdAt: string;
}

export interface GovernanceDashboardResponse {
  checkedAt: string;
  policy: AgentGovernancePolicy;
  stats: {
    totalSkills: number;
    activeSkills: number;
    globallyDisabledSkills: number;
    restrictedRolesCount: number;
    pendingMissionActionCount: number;
    writeActionTemplateCount: number;
    interceptedAuditCount: number;
    policyUpdateCount: number;
  };
  guardrails: GovernanceGuardrailItem[];
  skills: EnterpriseSkillInfo[];
  roles: Array<{
    id: string;
    code: string;
    name: string;
    dataScope: RoleDataScope;
    isSystem: boolean;
  }>;
  pendingActions: GovernancePendingMissionAction[];
  recentAudits: AuditEvent[];
}

export interface GovernanceSimulationRequest {
  roleCode: string;
  skillName?: string;
  amountWan?: number | null;
  actionType?: 'read_only' | 'create_workitem' | 'external_write' | 'high_risk_approval';
}

export interface GovernanceSimulationResult {
  verdict: 'allowed' | 'blocked' | 'escalated_to_human';
  verdictLabel: string;
  summary: string;
  evaluatedAt: string;
  roleCode: string;
  roleName: string;
  skillName?: string;
  skillDisplayName?: string;
  amountWan: number | null;
  triggeredRules: Array<{
    ruleId: string;
    title: string;
    effect: 'block' | 'escalate' | 'pass';
    enforcementMode: 'hard_code' | 'locked_system';
    detail: string;
  }>;
}


export interface PlatformAdminOverview {
  checkedAt: string;
  organization: {
    departmentCount: number;
    activeUserCount: number;
    roleCount: number;
    customRoleCount: number;
  };
  connectors: {
    totalCount: number;
    liveConfiguredCount: number;
    pendingEnvCount: number;
    workflowCount: number;
    actionTemplateTotalCount: number;
    actionTemplateReadCount: number;
    actionTemplateWriteCount: number;
    actionTemplateEnvReadyCount: number;
  };
  knowledge: {
    activeDocumentCount: number;
    profileCount: number;
    activeRuleCount: number;
    activeTemplateCount: number;
  };
  skills: {
    builtinCount: number;
    customTotalCount: number;
    customEnabledCount: number;
    disabledCount: number;
    totalCustomRuns: number;
  };
  governance: {
    maxAutonomousRounds: number;
    maxSkillsPerMission: number;
    approvalAmountThresholdWan: number;
    requireHumanApprovalForHighRisk: boolean;
    requireHumanApprovalForExternalWrite: boolean;
    enforceStrictEvidenceGrounding: boolean;
    enforceSevenElementsGate: true;
    missionCount: number;
    pendingApprovalActionCount: number;
  };
  runtimeHealth: {
    llmConfigured: boolean;
    llmProvider: string;
    llmModel: string;
    dbOk: boolean;
    latestMigration: string | null;
    auditCount: number;
  };
  onboardingChecklist: Array<{
    key: string;
    title: string;
    status: '已就绪' | '部分配置' | '待配置';
    summary: string;
    targetTab: 'organization' | 'integrations' | 'skills' | 'governance' | 'knowledge';
  }>;
}

export interface GoalAgentStep {
  round: number;
  thought: string;
  skillName: string;
  skillDisplayName: string;
  skillInput: Record<string, unknown>;
  status: 'succeeded' | 'failed';
  observationSummary: string;
  evidenceCount: number;
  evidenceRefs: string[];
  replanReason?: string;
  durationMs: number;
  executedAt: string;
}

export interface GoalAgentFinding {
  id: string;
  category: string;
  severity: '高' | '中' | '低';
  title: string;
  evidenceSummary: string;
  recommendation: string;
  sources: string[];
}

export type GoalAgentProposedActionType =
  | 'create_workitem_todo'
  | 'send_external_reminder';

export interface GoalAgentProposedAction {
  id: string;
  actionType: GoalAgentProposedActionType;
  title: string;
  detail: string;
  riskLevel: 'standard' | 'high';
  status: '待批准' | '已批准执行' | '已驳回' | '待配置外部连接器';
  payload: Record<string, unknown>;
  executionNote?: string;
  linkedWorkItemId?: string;
  decidedBy?: string;
  decidedAt?: string;
}

export interface GoalAgentMission {
  id: string;
  goalText: string;
  focusArea: GoalAgentFocusArea;
  status: GoalAgentMissionStatus;
  planSummary: string;
  steps: GoalAgentStep[];
  findings: GoalAgentFinding[];
  executiveReport: string;
  proposedActions: GoalAgentProposedAction[];
  connectorBoundaryNote: string;
  llmModel: string;
  departmentId: string | null;
  dataOrigin: 'live_business' | 'seed_demo';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentDistilledRule {
  id: string;
  title: string;
  targetAgent: string;
  condition: string;
  action: string;
  confidence: number;
  hitCount: number;
  status: '已发布生效' | '待人工审核' | '已停用';
  version: string;
  sourceRef?: string;
  sourceSampleId?: string;
  createdBy?: string;
  updatedAt?: string;
}

export type ExtensionConfigKey = 'bridge_storage' | 'directory_sso';

export interface GlobalSearchResultItem {
  id: string;
  entityType: 'workitem' | 'signal' | 'evidence' | 'discovery' | 'project' | 'risk';
  entityLabel: string;
  title: string;
  snippet: string;
  meta: string;
  score: number;
  matchedConcepts: string[];
  targetModule: NavModule;
  navOpts: {
    workItemId?: string | null;
    projectId?: string | null;
    signalId?: string | null;
    discoveryId?: string | null;
    riskId?: string | null;
  };
}

export interface GlobalSearchResponse {
  query: string;
  mode: 'semantic' | 'keyword';
  entity: string;
  dataScope: string;
  totalIndexedCount: number;
  countsByEntity: Record<'all' | 'workitem' | 'signal' | 'evidence' | 'discovery' | 'project' | 'risk', number>;
  results: GlobalSearchResultItem[];
}

export interface TencentMeetingConfig {
  enabled: boolean;
  apiBaseUrl: string;
  appId: string;
  sdkId: string;
  defaultOperatorId: string;
  operatorIdType: 1 | 2 | 3;
  defaultLookbackDays: number;
  autoPullOnWebhook: boolean;
  autoAnalyzeOnSync: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface TencentMeetingEnvStatus {
  secretIdConfigured: boolean;
  secretKeyConfigured: boolean;
  appIdConfigured: boolean;
  sdkIdConfigured: boolean;
  operatorIdConfigured: boolean;
  webhookTokenConfigured: boolean;
  webhookAesKeyConfigured: boolean;
  apiBaseUrlEnvConfigured: boolean;
  restApiReady: boolean;
  webhookReady: boolean;
  missingForRestPull: string[];
  missingForWebhook: string[];
}

export interface TencentMeetingConfigResponse {
  config: TencentMeetingConfig;
  effective: {
    apiBaseUrl: string;
    appId: string;
    sdkId: string;
    defaultOperatorId: string;
  };
  envStatus: TencentMeetingEnvStatus;
  webhookCallbackPath: string;
}

export interface TencentMeetingTestResult {
  ok: boolean;
  mode: 'live_http' | 'external_env_required' | 'url_blocked' | 'disabled' | 'remote_error';
  httpStatus?: number;
  latencyMs: number;
  message: string;
  missingItems?: string[];
  recordsSampleCount?: number;
}

export interface TencentMeetingPullResult {
  ok: boolean;
  mode: 'live_http' | 'external_env_required' | 'url_blocked' | 'disabled' | 'not_found' | 'remote_error';
  message: string;
  missingItems?: string[];
  meetingCode?: string;
  meetingId?: string;
  recordFileId?: string;
  subject?: string;
  deduplicated?: boolean;
  transcriptChars?: number;
  paragraphCount?: number;
  signal?: Signal;
  llmAnalyzed?: boolean;
  llmMessage?: string;
  extractedDraftCount?: number;
  latencyMs: number;
}

export type WeaverRsaEncoding = 'hex' | 'base64';
export type WeaverBodyFormat = 'form' | 'json';

export interface WeaverOaConfig {
  enabled: boolean;
  apiBaseUrl: string;
  appId: string;
  defaultUserId: string;
  rsaEncoding: WeaverRsaEncoding;
  paServiceBodyFormat?: WeaverBodyFormat;
  tokenTtlSeconds: number;
  skipSession: boolean;
  sendSpkHeader?: boolean;
  strictUserMapping?: boolean;
  autoIngestTodos: boolean;
  autoAnalyzeOnSync: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface WeaverOaEnvStatus {
  apiBaseUrlConfigured: boolean;
  appIdConfigured: boolean;
  defaultUserIdConfigured: boolean;
  preRegisteredKeyPairConfigured: boolean;
  customCpkConfigured: boolean;
  webhookSecretConfigured: boolean;
  ssoSharedSecretConfigured?: boolean;
  authStateKeyMode?: 'env_key' | 'ephemeral_key';
  authStatePersisted?: boolean;
  spkHeaderEnabled?: boolean;
  strictUserMappingEnabled?: boolean;
  defaultUserFallbackWarning?: boolean;
  mappedUserCount?: number;
  tokenCached: boolean;
  tokenExpiresAt: string | null;
  restApiReady: boolean;
  missingForRestApi: string[];
}

export interface WeaverOaConfigResponse {
  config: WeaverOaConfig;
  effective: {
    apiBaseUrl: string;
    appId: string;
    defaultUserId: string;
  };
  envStatus: WeaverOaEnvStatus;
  webhookCallbackPath: string;
  ssoExchangePath?: string;
}

export interface WeaverOaTestResult {
  ok: boolean;
  mode: 'live_http' | 'external_env_required' | 'url_blocked' | 'disabled' | 'remote_error';
  httpStatus?: number;
  latencyMs: number;
  registMode?: 'env_preregistered' | 'cached' | 'fresh_regist';
  tokenObtained?: boolean;
  todoProbeOk?: boolean;
  todoSampleCount?: number;
  missingItems?: string[];
  message: string;
}

export interface WeaverWorkflowFieldValue {
  fieldName: string;
  fieldLabel?: string;
  fieldValue: string;
  fieldType?: string;
}

export interface WeaverWorkflowDetailTableRow {
  recordOrder: number;
  fields: WeaverWorkflowFieldValue[];
}

export interface WeaverWorkflowDetailTable {
  tableIndex: number;
  tableName: string;
  rows: WeaverWorkflowDetailTableRow[];
}

export interface WeaverWorkflowAttachmentRef {
  fileId: string;
  docId?: string;
  fileName?: string;
  fieldName: string;
  fieldLabel?: string;
  source: 'main_table' | 'detail_table';
  tableName?: string;
  rowIndex?: number;
}

export interface WeaverWorkflowItem {
  requestId: string;
  requestName: string;
  workflowId?: string;
  workflowName?: string;
  formId?: string;
  isBill?: string;
  status?: string;
  currentNodeId?: string;
  currentNodeName?: string;
  creatorId?: string;
  creatorName?: string;
  createTime?: string;
  lastOperateTime?: string;
  requestLevel?: string;
  mainTableFields?: WeaverWorkflowFieldValue[];
  detailTables?: WeaverWorkflowDetailTable[];
  attachments?: WeaverWorkflowAttachmentRef[];
}

export type WeaverWorkflowListCategory = 'todo' | 'handled' | 'done' | 'my' | 'forwarded';

export interface WeaverWorkflowRequestLog {
  logId?: string;
  nodeId?: string;
  nodeName?: string;
  operatorId?: string;
  operatorName?: string;
  operatorDept?: string;
  operateType?: string;
  operateTime?: string;
  remark?: string;
  receivedPersons?: string;
}

export interface WeaverWorkflowLogsResult {
  ok: boolean;
  mode: 'live_http' | 'external_env_required' | 'url_blocked' | 'disabled' | 'remote_error';
  httpStatus?: number;
  latencyMs: number;
  missingItems?: string[];
  logs: WeaverWorkflowRequestLog[];
  message: string;
}

export interface WeaverAttachmentProbeItem {
  fileId: string;
  status: 'accessible' | 'missing' | 'unverified';
  httpStatus?: number;
  contentType?: string;
  contentLength?: number;
  fileName?: string;
  reason?: string;
  proxyPath?: string;
  probeMethod?: 'HEAD' | 'GET_RANGE';
}

export interface WeaverAttachmentProbeResult {
  ok: boolean;
  mode: 'live_http' | 'external_env_required' | 'url_blocked' | 'disabled' | 'remote_error';
  latencyMs: number;
  missingItems?: string[];
  items: WeaverAttachmentProbeItem[];
  message: string;
}

export interface WeaverUserMapping {
  haflowUserId: string;
  e9UserId: string;
  e9Workcode: string;
  e9LoginId: string;
  e9UserName: string;
  departmentName: string;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface WeaverFieldMappingProfile {
  workflowId: string;
  workflowName: string;
  processCode: string;
  formKind: 'employee_expense' | 'expense_payment' | 'generic';
  fieldMap: Record<string, string>;
  detailTables: Record<string, string>;
  attachmentFieldIds: string[];
  remarkFieldId: string;
  formId?: string;
  isBill?: string;
  clonedFromWorkflowId?: string;
  updatedBy: string;
  updatedAt: string;
}

export interface WeaverOrgUserRecord {
  e9UserId: string;
  workcode?: string;
  loginId?: string;
  name: string;
  departmentName?: string;
  email?: string;
  mobile?: string;
  status?: string;
}

export interface WeaverOrgSyncResult {
  ok: boolean;
  mode: 'live_http' | 'external_env_required' | 'url_blocked' | 'disabled' | 'remote_error';
  httpStatus?: number;
  latencyMs: number;
  missingItems?: string[];
  users: WeaverOrgUserRecord[];
  matchedMappingCount: number;
  message: string;
}

export interface WeaverWorkflowDetailResult {
  ok: boolean;
  mode: 'live_http' | 'external_env_required' | 'url_blocked' | 'disabled' | 'remote_error';
  httpStatus?: number;
  latencyMs: number;
  missingItems?: string[];
  workflow?: WeaverWorkflowItem;
  rawPreview?: string;
  message: string;
}

export interface WeaverTodoPullResult {
  ok: boolean;
  mode: 'live_http' | 'external_env_required' | 'url_blocked' | 'disabled' | 'remote_error';
  httpStatus?: number;
  latencyMs: number;
  category?: WeaverWorkflowListCategory;
  missingItems?: string[];
  totalSize?: number;
  items: WeaverWorkflowItem[];
  ingestedCount?: number;
  deduplicatedCount?: number;
  signals?: Signal[];
  message: string;
}

export type WeaverDiagnosticStatus = 'pass' | 'warn' | 'fail';

export interface WeaverDiagnosticCheck {
  id: string;
  title: string;
  status: WeaverDiagnosticStatus;
  summary: string;
  fixHint?: string;
  copyLabel?: string;
  copyValue?: string;
}

export interface WeaverDiagnosticsResponse {
  overallStatus: WeaverDiagnosticStatus;
  readyCount: number;
  totalCount: number;
  checkedAt: string;
  oaOrigin: string | null;
  haflowOrigin: string | null;
  embedOriginAllowed: boolean;
  checks: WeaverDiagnosticCheck[];
}

export interface WeaverSmartConnectResult {
  ok: boolean;
  mode: 'live_http' | 'external_env_required' | 'url_blocked' | 'disabled' | 'remote_error';
  latencyMs: number;
  chosenRsaEncoding?: WeaverRsaEncoding;
  chosenSendSpkHeader?: boolean;
  attempts: Array<{
    rsaEncoding: WeaverRsaEncoding;
    sendSpkHeader: boolean;
    ok: boolean;
    message: string;
  }>;
  configResponse: WeaverOaConfigResponse;
  message: string;
}

export interface WeaverAutoMatchUserItem {
  haflowUserId: string;
  haflowUserName: string;
  haflowEmail: string;
  e9UserId: string;
  e9UserName: string;
  e9Workcode?: string;
  e9LoginId?: string;
  departmentName?: string;
  matchReason: 'workcode' | 'login_id' | 'email_prefix' | 'unique_name';
  alreadyMapped: boolean;
}

export interface WeaverAmbiguousUserItem {
  haflowUserId: string;
  haflowUserName: string;
  haflowEmail: string;
  candidates: WeaverOrgUserRecord[];
}

export interface WeaverAutoMatchResponse {
  ok: boolean;
  mode: 'live_http' | 'csv_import' | 'external_env_required' | 'url_blocked' | 'disabled' | 'remote_error';
  message: string;
  appliedCount: number;
  existingCount: number;
  totalE9Users: number;
  matched: WeaverAutoMatchUserItem[];
  ambiguous: WeaverAmbiguousUserItem[];
  unmatchedHaflowUsers: Array<{ id: string; name: string; email: string; departmentId: string }>;
  mappings: WeaverUserMapping[];
}

export interface WeaverFieldPresetItem {
  key: string;
  label: string;
  required?: boolean;
  group: 'common' | 'expense_payment' | 'employee_expense';
  hint: string;
  keywords: string[];
}

export interface WeaverSetupKitResponse {
  haflowOrigin: string;
  oaOrigin: string | null;
  embedOriginAllowed: boolean;
  suggestedAllowedOrigins: string;
  visualPickerEnabled: boolean;
  mobileAdaptive?: boolean;
  grayWorkflowIds?: string[];
  grayUserIds?: string[];
  ssoProviderUrl?: string;
  prefilledSnippet: string;
  itHandoffText: string;
  fieldPresets: WeaverFieldPresetItem[];
}

export interface WeaverFormValidationFindingView {
  code: string;
  label: string;
  status: 'pass' | 'warning' | 'missing' | 'unverified';
  detail: string;
  nextAction?: string;
}

export interface WeaverFormValidationReportView {
  formKind: 'employee_expense' | 'expense_payment';
  overallStatus: 'pass' | 'needs_action' | 'unverified';
  summary: string;
  findings: WeaverFormValidationFindingView[];
}

// ---- Leader Personal Approval Agent ----
export type PersonalApprovalDecision = 'suggest_approve' | 'suggest_reject' | 'must_review';
export type PersonalApprovalAutonomyMode = 'suggest_only' | 'batch_confirm' | 'delegated_auto';
export type ApprovalTargetKind =
  | 'work_acceptance'
  | 'agent_step'
  | 'workflow_approval'
  | 'weaver_e9_workflow'
  | 'discovery'
  | 'standalone';
export type PersonalApprovalRuleOrigin = 'default_template' | 'manual' | 'distilled' | 'ai_compiled';
export type ApprovalRuleTier = 'hard_guardrail' | 'process_scoped' | 'global_fallback';
export type ApprovalFieldType = 'number' | 'enum' | 'boolean' | 'text';
export type ApprovalFieldOperator =
  | 'eq'
  | 'neq'
  | 'in'
  | 'not_in'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'not_contains'
  | 'is_true'
  | 'is_false';

export interface ApprovalFormFieldDefinition {
  key: string;
  label: string;
  type: ApprovalFieldType;
  unit?: string;
  options?: string[];
  placeholder?: string;
  aliases?: string[];
}

export interface ApprovalProcessSchema {
  id: string;
  systemKey: string;
  processCode: string;
  processName: string;
  formName: string;
  approvalKind: ApprovalTargetKind;
  fields: ApprovalFormFieldDefinition[];
  source: 'builtin' | 'connector_synced' | 'workflow_engine';
}

export interface ApprovalSystemCatalogEntry {
  systemKey: string;
  displayName: string;
  connected: boolean;
  processes: ApprovalProcessSchema[];
}

export interface ApprovalFieldPredicate {
  fieldKey: string;
  fieldLabel?: string;
  fieldType?: ApprovalFieldType;
  operator: ApprovalFieldOperator;
  value?: string | number | boolean | string[];
}

export interface PersonalApprovalRuleConditions {
  ruleTier?: ApprovalRuleTier;
  approvalKinds?: ApprovalTargetKind[];
  sourceSystems?: string[];
  processIds?: string[];
  processNames?: string[];
  formName?: string;
  fieldLogic?: 'all' | 'any';
  fieldPredicates?: ApprovalFieldPredicate[];
  priorities?: Priority[];
  titleKeywords?: string[];
  excludeKeywords?: string[];
  amountMinWan?: number | null;
  amountMaxWan?: number | null;
  requireEvidence?: boolean | null;
  missingEvidenceOnly?: boolean | null;
  overdueOnly?: boolean | null;
}

export interface PersonalApprovalProfile {
  userId: string;
  enabled: boolean;
  agentName: string;
  autonomyMode: PersonalApprovalAutonomyMode;
  plainLanguagePreferences: string;
  fallbackDecision: PersonalApprovalDecision;
  autoApproveMaxAmountWan: number;
  requireEvidenceForAcceptance: boolean;
  defaultApproveNote: string;
  defaultRejectNote: string;
  updatedAt: string;
}

export interface PersonalApprovalRule {
  id: string;
  userId: string;
  name: string;
  description: string;
  enabled: boolean;
  priority: number;
  decision: PersonalApprovalDecision;
  conditions: PersonalApprovalRuleConditions;
  suggestedNote: string;
  hitCount: number;
  lastHitAt: string | null;
  sourceOrigin: PersonalApprovalRuleOrigin;
  createdAt: string;
  updatedAt: string;
}

export interface PersonalApprovalPreReviewItem {
  targetKey: string;
  targetKind: ApprovalTargetKind;
  targetId: string;
  stepId?: string;
  title: string;
  subtitle: string;
  sourceSystem: string;
  processId?: string;
  processName?: string;
  formName?: string;
  formFields?: Record<string, string | number | boolean | null>;
  ownerName: string;
  projectName: string;
  dateLabel: string;
  priority?: Priority;
  evidenceCount: number;
  canDirectDecide: boolean;
  decision: PersonalApprovalDecision;
  engineSource: 'rule' | 'llm_preference' | 'fallback';
  matchedRuleId: string | null;
  matchedRuleName: string | null;
  reason: string;
  suggestedNote: string;
  confidence: number;
  riskFlags: string[];
  extractedAmountWan: number | null;
  reviewedAt: string;
}

export interface PersonalApprovalPreReviewSummary {
  totalPending: number;
  suggestApproveCount: number;
  suggestRejectCount: number;
  mustReviewCount: number;
  ruleMatchedCount: number;
  aiEvaluatedCount: number;
  aiStatus: 'completed' | 'skipped' | 'not_configured' | 'failed';
  aiMessage: string;
  reviewedAt: string;
}

export interface PersonalApprovalPreReviewResponse {
  profile: PersonalApprovalProfile;
  rules: PersonalApprovalRule[];
  summary: PersonalApprovalPreReviewSummary;
  items: PersonalApprovalPreReviewItem[];
}

export interface PersonalApprovalRuleDraft {
  name: string;
  description: string;
  priority: number;
  decision: PersonalApprovalDecision;
  conditions: PersonalApprovalRuleConditions;
  suggestedNote: string;
}

export interface PersonalApprovalDryRunResult {
  totalCandidates: number;
  matchedCount: number;
  matchedItems: Array<{
    targetKey: string;
    title: string;
    sourceSystem: string;
    processName?: string;
    currentDecision: PersonalApprovalDecision;
    currentMatchedRuleName: string | null;
    wouldBecomeDecision: PersonalApprovalDecision;
    matchedReasons: string[];
    overriddenByExistingHigherRule?: string | null;
  }>;
  conflicts: Array<{
    severity: 'warning' | 'info';
    existingRuleId: string;
    existingRuleName: string;
    message: string;
  }>;
}

export interface PersonalApprovalBatchDecideItemInput {
  targetKind: ApprovalTargetKind;
  targetId: string;
  stepId?: string;
  note?: string;
}

export interface PersonalApprovalBatchDecideResult {
  action: 'approve' | 'reject';
  totalRequested: number;
  succeededCount: number;
  failedCount: number;
  results: Array<{
    targetKey: string;
    targetKind: ApprovalTargetKind;
    targetId: string;
    ok: boolean;
    message: string;
  }>;
}

export type EmbedPreReviewFeedbackAction = 'adopted_direct' | 'adopted_edited' | 'ignored';

export interface EmbedPreReviewLedgerEntry {
  id: string;
  userId: string;
  sourceSystem: string;
  externalId: string;
  title: string;
  processType: string;
  amountWan: number | null;
  decision: PersonalApprovalDecision;
  confidence: number;
  riskFlags: string[];
  matchedRuleIds: string[];
  knowledgeRefsCount: number;
  suggestedNote: string;
  reason: string;
  feedbackAction: EmbedPreReviewFeedbackAction | null;
  finalOpinion: string | null;
  feedbackAt: string | null;
  distilledRuleId: string | null;
  snapshotHash?: string;
  snapshotVersion?: string;
  snapshotPayloadJson?: string;
  adoptedAttemptId?: string | null;
  adoptedOpinionHash?: string | null;
  adoptedRevision?: number;
  adoptedSeq?: number;
  createdAt: string;
  updatedAt: string;
}

export interface EmbedPreReviewRoiStats {
  scope: 'self' | 'enterprise';
  totalCount: number;
  highRiskCount: number;
  mustReviewCount: number;
  suggestRejectCount: number;
  suggestApproveCount: number;
  adoptedDirectCount: number;
  adoptedEditedCount: number;
  ignoredCount: number;
  pendingFeedbackCount: number;
  feedbackCount: number;
  adoptionRate: number;
  distilledCount: number;
  directAdoptMinutes: number;
  editedAdoptMinutes: number;
  estimatedMinutesSaved: number;
  formulaLabel: string;
  bySource: Array<{ sourceSystem: string; count: number }>;
}

export interface EmbedPreReviewLedgerResponse {
  scope: 'self' | 'enterprise';
  canViewEnterprise: boolean;
  stats: EmbedPreReviewRoiStats;
  entries: EmbedPreReviewLedgerEntry[];
}

export type PaymentEvidenceStatus = 'available' | 'missing' | 'unreadable' | 'unauthorized' | 'unknown';
export type PaymentEvidenceReadStatus = 'ok' | 'failed' | 'unauthorized' | 'unknown';
export type PaymentPreReviewVerdict = 'rule_passed' | 'missing_material' | 'unverified';

export interface PaymentEvidenceInputItem {
  id?: string;
  name: string;
  category?: string;
  url?: string | null;
  authorized?: boolean;
  readStatus?: PaymentEvidenceReadStatus;
}

export interface PaymentPreReviewEvidenceView {
  id: string;
  name: string;
  category: string | null;
  readStatus: PaymentEvidenceReadStatus;
  safeUrl: string | null;
  unavailableReason: string | null;
}

export interface PaymentPreReviewResult {
  cardMode: 'payment_readonly';
  readOnly: true;
  processIdTrusted: boolean;
  verdict: PaymentPreReviewVerdict;
  verdictLabel: string;
  reason: string;
  amount: {
    yuan: number | null;
    wan: number | null;
    display: string;
  };
  oaStatus: string;
  basis: {
    ruleId: string | null;
    ruleName: string | null;
    ruleVersion: string | null;
    ruleSource: string | null;
    policyRef: string | null;
    evidenceStatus: PaymentEvidenceStatus;
    evidenceItems: PaymentPreReviewEvidenceView[];
    unverifiedReason: string | null;
  };
  nextStep: {
    actionText: string;
    missingItems: string[];
    confirmedOwnerName: string | null;
    ownerNote: string | null;
    returnUrl: string | null;
    returnUrlNote: string | null;
  };
}

// ---- Phase 2: Unified Electronic Fence & Formal Approval Delegation Grants ----
export type ApprovalDelegationGrantStatus = 'active' | 'revoked' | 'expired' | 'suspended';
export type DelegatedApprovalActionDecision = 'approve' | 'reject';
export type FenceOutcome = 'allow' | 'require_human' | 'deny';
export type FenceChannel =
  | 'capability_bus'
  | 'delegated_approval'
  | 'mcp_rpc'
  | 'dag_runtime'
  | 'goal_agent'
  | 'weaver_e9';

export interface ApprovalDelegationGrant {
  id: string;
  grantorUserId: string;
  agentId: string;
  grantName: string;
  status: ApprovalDelegationGrantStatus;
  allowedTargetKinds: ApprovalTargetKind[];
  allowedSystemKeys: string[];
  allowedProcessCodes: string[];
  allowedDecisions: DelegatedApprovalActionDecision[];
  maxAmountWan: number;
  maxDailyActions: number;
  maxDailyAmountWan: number;
  requireEvidenceCount: number;
  minConfidence: number;
  requireZeroRiskFlags: boolean;
  validFrom: string;
  validUntil: string;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface FenceTriggeredRule {
  ruleCode: string;
  title: string;
  effect: FenceOutcome;
  detail: string;
}

export interface FenceEvaluationResult {
  logId: string | null;
  outcome: FenceOutcome;
  riskLevel: 'standard' | 'high' | 'critical';
  effectiveMaxAmountWan: number | null;
  grantId: string | null;
  reason: string;
  triggeredRules: FenceTriggeredRule[];
}

export interface FenceDecisionLogEntry {
  id: string;
  channel: FenceChannel;
  actorId: string;
  actorName: string;
  roleCode: string;
  grantId: string | null;
  actionName: string;
  targetKind: string | null;
  targetId: string | null;
  amountWan: number | null;
  outcome: FenceOutcome;
  riskLevel: 'standard' | 'high' | 'critical';
  triggeredRules: FenceTriggeredRule[];
  evidenceRefs: string[];
  reason: string;
  createdAt: string;
}

export type DelegatedApprovalExecutionStatus =
  | 'executed'
  | 'external_env_required'
  | 'blocked_fence'
  | 'failed';

export interface DelegatedApprovalExecutionRecord {
  id: string;
  grantId: string;
  grantorUserId: string;
  targetKind: ApprovalTargetKind;
  targetId: string;
  decision: DelegatedApprovalActionDecision;
  amountWan: number | null;
  confidence: number | null;
  evidenceCount: number;
  fenceLogId: string | null;
  executionStatus: DelegatedApprovalExecutionStatus;
  note: string;
  detail: Record<string, unknown>;
  executedAt: string;
  executedDate: string;
}

export interface DelegatedApprovalRunItemResult {
  targetKey: string;
  targetKind: ApprovalTargetKind;
  targetId: string;
  decision: DelegatedApprovalActionDecision;
  executionStatus: DelegatedApprovalExecutionStatus;
  ok: boolean;
  grantId: string | null;
  fenceLogId: string | null;
  fenceOutcome: FenceOutcome;
  reason: string;
  triggeredRules?: FenceTriggeredRule[];
}

export interface DelegatedApprovalRunResult {
  grantId: string;
  totalRequested: number;
  executedCount: number;
  externalEnvRequiredCount: number;
  blockedFenceCount: number;
  failedCount: number;
  results: DelegatedApprovalRunItemResult[];
}

// ---- Phase 3: Lightweight Enterprise Ontology ----
export type OntologyAttributeDataType = 'string' | 'number' | 'date' | 'boolean' | 'enum' | 'currency';
export type OntologyCardinality = '1:1' | '1:N' | 'N:1' | 'N:M';
export type OntologySourceBindingType = 'haflow_table' | 'weaver_e9_form' | 'connector_action' | 'mcp_tool';

export interface OntologyAttributeDef {
  key: string;
  label: string;
  dataType: OntologyAttributeDataType;
  unit?: string;
  required?: boolean;
  piiMasked?: boolean;
  description?: string;
}

export interface OntologySourceBinding {
  systemKey: string;
  sourceType: OntologySourceBindingType;
  refKey: string;
  label?: string;
}

export interface OntologyObjectType {
  id: string;
  objectKey: string;
  displayName: string;
  description: string;
  category: string;
  primaryKeyField: string;
  attributes: OntologyAttributeDef[];
  lifecycleStates: string[];
  sourceBindings: OntologySourceBinding[];
  confidentialityLevel: ConfidentialityLevel;
  allowedRoleCodes: string[];
  enabled: boolean;
  isBuiltin: boolean;
  version: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface OntologyRelationDef {
  id: string;
  relationKey: string;
  displayName: string;
  fromObjectKey: string;
  toObjectKey: string;
  cardinality: OntologyCardinality;
  description: string;
  joinHint: string;
  enabled: boolean;
  isBuiltin: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface OntologyObjectLink {
  id: string;
  relationKey: string;
  fromObjectKey: string;
  fromEntityId: string;
  toObjectKey: string;
  toEntityId: string;
  sourceSystem: string;
  confidentialityLevel: ConfidentialityLevel;
  metadata: Record<string, unknown>;
  createdBy: string;
  createdAt: string;
}

export interface OntologyGraphSnapshot {
  objects: OntologyObjectType[];
  relations: OntologyRelationDef[];
  stats: {
    objectCount: number;
    builtinObjectCount: number;
    customObjectCount: number;
    relationCount: number;
    instanceLinkCount: number;
  };
}

export interface OntologyInstanceNode {
  objectKey: string;
  entityId: string;
  displayName: string;
  depth: number;
}

export interface OntologyInstancePath {
  depth: number;
  linkId: string;
  relationKey: string;
  relationLabel: string;
  fromObjectKey: string;
  fromEntityId: string;
  toObjectKey: string;
  toEntityId: string;
  direction: 'outbound' | 'inbound';
  sourceSystem: string;
  confidentialityLevel: ConfidentialityLevel;
  metadata: Record<string, unknown>;
}

export interface OntologyTraversalResult {
  rootObjectKey: string;
  rootEntityId: string | null;
  maxDepth: number;
  reachableObjects: OntologyObjectType[];
  paths: Array<{
    depth: number;
    fromObjectKey: string;
    relationKey: string;
    relationLabel: string;
    toObjectKey: string;
    cardinality: OntologyCardinality;
    direction: 'outbound' | 'inbound';
  }>;
  instanceLinks: OntologyObjectLink[];
  instanceNodes?: OntologyInstanceNode[];
  instancePaths?: OntologyInstancePath[];
  traversalTruncated?: boolean;
}

export type OntologyValidationStatus =
  | 'verified'
  | 'warning'
  | 'violation'
  | 'external_env_required'
  | 'unverified';

export interface OntologyFederatedCheckItem {
  code: 'cardinality_integrity' | 'duplicate_invoice_guard' | 'amount_reconciliation' | 'payment_evidence_chain';
  title: string;
  status: 'passed' | 'warning' | 'violation' | 'unverified';
  detail: string;
  affectedEntities: string[];
}

export interface OntologySourceProbeItem {
  objectKey: string;
  systemKey: string;
  sourceType: OntologySourceBindingType;
  refKey: string;
  label?: string;
  status: 'verified' | 'external_env_required' | 'skipped_external' | 'unverified' | 'blocked' | 'error';
  recordCount?: number;
  sampleRefs?: string[];
  message: string;
}

export interface OntologyFederatedValidationResult {
  checkedAt: string;
  rootObjectKey: string;
  rootEntityId: string | null;
  maxDepth: number;
  invokeExternalBindings: boolean;
  verdict: OntologyValidationStatus;
  summary: string;
  traversal: OntologyTraversalResult;
  checks: OntologyFederatedCheckItem[];
  sourceProbes: OntologySourceProbeItem[];
  counts: {
    passedChecks: number;
    warningChecks: number;
    violationChecks: number;
    unverifiedChecks: number;
    verifiedProbes: number;
    externalEnvRequiredProbes: number;
  };
}

// ---- Phase 4: Skill Evaluation, Historical Replay & Continuous Evolution ----
export type SkillVersionStatus = 'active' | 'draft' | 'archived';
export type SkillEvalExpectedStatus = 'succeeded' | 'failed';
export type SkillEvalSourceOrigin = 'manual' | 'replay' | 'feedback';
export type SkillEvalRunMode = 'eval_suite' | 'historical_replay' | 'candidate_compare';
export type SkillTraceFeedbackLabel = 'helpful' | 'unhelpful' | 'corrected';

export interface SkillVersionSnapshotData {
  id: string;
  slug: string;
  skillName: string;
  displayName: string;
  category: EnterpriseCustomSkill['category'];
  description: string;
  executionMode: CustomSkillExecutionMode;
  riskLevel: 'standard' | 'high';
  requiresHumanApproval: boolean;
  enabled: boolean;
  inputFields: CustomSkillInputField[];
  boundBuckets: KnowledgeBucket[];
  boundRuleScenarios: KnowledgeRuleScenario[];
  boundProfileKinds: KnowledgeProfileKind[];
  boundTemplateId: string | null;
  boundActionTemplateIds: string[];
  boundMcpToolIds: string[];
  includeLedgerContext: boolean;
  instructions: string;
  outputRequirements: string;
  allowedRoleCodes: string[];
  departmentId: string | null;
  version: string;
}

export interface SkillVersionSnapshot {
  id: string;
  skillId: string;
  skillName: string;
  version: string;
  snapshot: SkillVersionSnapshotData;
  changeSummary: string;
  status: SkillVersionStatus;
  createdBy: string;
  createdAt: string;
}

export interface SkillEvalCase {
  id: string;
  skillName: string;
  title: string;
  description: string;
  input: Record<string, unknown>;
  expectedStatus: SkillEvalExpectedStatus;
  expectedKeywords: string[];
  forbiddenKeywords: string[];
  minEvidenceCount: number;
  sourceOrigin: SkillEvalSourceOrigin;
  sourceTraceId: string | null;
  enabled: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface SkillEvalCaseResult {
  caseId: string;
  title: string;
  sourceOrigin: SkillEvalSourceOrigin | 'trace';
  passed: boolean;
  expectedStatus: SkillEvalExpectedStatus;
  actualStatus: 'succeeded' | 'failed';
  expectedKeywords: string[];
  missingKeywords: string[];
  forbiddenKeywords: string[];
  hitForbiddenKeywords: string[];
  minEvidenceCount: number;
  actualEvidenceCount: number;
  durationMs: number;
  summary: string;
  baselinePassed?: boolean | null;
  baselineStatus?: 'succeeded' | 'failed' | null;
  baselineEvidenceCount?: number | null;
  changeType?: 'unchanged' | 'regression' | 'improvement' | 'new';
  evidenceDelta?: number | null;
  reasons: string[];
}

export interface SkillEvalComparisonSummary {
  baselineRunId: string | null;
  baselineVersion: string | null;
  passRateDelta: number | null;
  avgEvidenceDelta: number | null;
  avgDurationDeltaMs: number | null;
  regressionCaseIds: string[];
  improvementCaseIds: string[];
}

export interface SkillEvalRunRecord {
  id: string;
  skillName: string;
  skillVersion: string;
  runMode: SkillEvalRunMode;
  baselineRunId: string | null;
  totalCases: number;
  passedCases: number;
  failedCases: number;
  passRate: number;
  avgDurationMs: number;
  avgEvidenceCount: number;
  regressionCount: number;
  improvementCount: number;
  minPassRate: number;
  passedGate: boolean;
  summary: SkillEvalComparisonSummary;
  caseResults: SkillEvalCaseResult[];
  actorId: string;
  actorName: string;
  createdAt: string;
}

export interface SkillExecutionTraceRecord {
  id: string;
  skillName: string;
  skillVersion: string;
  channel: string;
  actorId: string;
  actorName: string;
  roleCode: string;
  input: Record<string, unknown>;
  status: 'succeeded' | 'failed';
  summary: string;
  evidenceCount: number;
  durationMs: number;
  feedbackLabel: SkillTraceFeedbackLabel | null;
  feedbackNote: string;
  feedbackBy: string | null;
  feedbackAt: string | null;
  createdAt: string;
}

export interface SkillEvolutionRecommendation {
  skillName: string;
  severity: 'high' | 'medium' | 'low';
  code: 'missing_eval_cases' | 'gate_failed' | 'unhelpful_feedback' | 'regressions_detected';
  title: string;
  detail: string;
  suggestedAction: string;
}

export interface SkillEvolutionOverview {
  skillName: string | null;
  versionCount: number;
  evalCaseCount: number;
  enabledEvalCaseCount: number;
  evalRunCount: number;
  latestRun: {
    id: string;
    skillName: string;
    skillVersion: string;
    runMode: SkillEvalRunMode;
    passRate: number;
    passedGate: boolean;
    regressionCount: number;
    createdAt: string;
  } | null;
  traceCount: number;
  feedbackCounts: {
    helpful: number;
    unhelpful: number;
    corrected: number;
    unlabeled: number;
  };
  pendingPromotionTraceCount: number;
  recommendations: SkillEvolutionRecommendation[];
}

// ---- Phase 5: Standardized Customer Delivery & Acceptance Readiness ----
export type DeliveryTier = 'scenario_copilot' | 'ai_hub' | 'full_suite' | 'custom';
export type DeliveryCheckCategory = 'deployment' | 'security' | 'fusion_loop' | 'external_env' | 'governance';
export type DeliveryCheckVerificationMode = 'auto' | 'manual' | 'external';
export type DeliveryCheckStatus =
  | 'pending'
  | 'passed'
  | 'external_env_required'
  | 'failed'
  | 'not_applicable';

export interface DeliveryPositioningMeta {
  tier: DeliveryTier;
  positioning: string;
  recommendedFor: string;
  aiHubComplete: boolean;
  upgradeTargetProfile: string | null;
}

export interface DeliveryProfileCatalogItem {
  profileId: string;
  profileLabel: string;
  tier: DeliveryTier;
  positioning: string;
  recommendedFor: string;
  enabledPacks: CapabilityPackId[];
  disabledPacks: CapabilityPackId[];
  defaultModule: NavModule;
  aiHubComplete: boolean;
  upgradeTargetProfile: string | null;
  highlights: string[];
  limitations: string[];
  active: boolean;
}

export interface DeliveryReadinessProbeItem {
  key: string;
  label: string;
  status: DeliveryCheckStatus;
  detail: string;
  requiresExternalEnv: boolean;
  requiredPacks: CapabilityPackId[];
}

export interface DeliveryReadinessReport {
  checkedAt: string;
  profileId: string;
  profileLabel: string;
  tier: DeliveryTier;
  aiHubComplete: boolean;
  upgradeTargetProfile: string | null;
  positioningGapWarning: string | null;
  readyForPilot: boolean;
  readyForProduction: boolean;
  summary: {
    totalProbes: number;
    passedCount: number;
    externalEnvRequiredCount: number;
    pendingCount: number;
    failedCount: number;
    notApplicableCount: number;
  };
  metrics: {
    latestMigration: string | null;
    customSkillCount: number;
    skillVersionCount: number;
    skillEvalCaseCount: number;
    skillEvalRunCount: number;
    skillTraceCount: number;
    ontologyObjectCount: number;
    ontologyRelationCount: number;
    delegationGrantCount: number;
    fenceLogCount: number;
  };
  probes: DeliveryReadinessProbeItem[];
}

export interface DeliveryAcceptanceCheckItem {
  checkKey: string;
  phase: string;
  title: string;
  category: DeliveryCheckCategory;
  description: string;
  requiredPacks: CapabilityPackId[];
  requiresExternalEnv: boolean;
  verificationMode: DeliveryCheckVerificationMode;
  status: DeliveryCheckStatus;
  autoStatus: DeliveryCheckStatus | null;
  evidenceSummary: string;
  ownerName: string;
  signedAt: string | null;
  note: string;
  updatedAt: string | null;
}

export interface DeliveryAcceptanceReport {
  generatedAt: string;
  activeProfile: DeliveryProfileCatalogItem;
  readiness: DeliveryReadinessReport;
  checklistSummary: {
    total: number;
    passed: number;
    externalEnvRequired: number;
    pending: number;
    failed: number;
    notApplicable: number;
  };
  checklist: DeliveryAcceptanceCheckItem[];
  honestBoundaries: string[];
  markdownSummary: string;
}

export type MailboxScope = 'personal' | 'company';
export type MailboxProtocol = 'imap' | 'pop3';
export type MailboxProviderPresetId =
  | 'exmail'
  | 'aliyun_enterprise'
  | 'netease_enterprise'
  | 'qq'
  | '163'
  | '126'
  | 'gmail'
  | 'outlook'
  | 'custom';

export interface MailboxProviderPreset {
  id: MailboxProviderPresetId;
  name: string;
  category: 'enterprise' | 'personal' | 'custom';
  imapHost: string;
  imapPort: number;
  pop3Host: string;
  pop3Port: number;
  useTls: boolean;
  defaultFolder: string;
  authTip: string;
}

export interface MailboxConfig {
  id: string;
  label: string;
  scope: MailboxScope;
  ownerUserId: string;
  ownerUserName?: string;
  departmentId: string | null;
  departmentName?: string | null;
  emailAddress: string;
  providerPreset: MailboxProviderPresetId;
  protocol: MailboxProtocol;
  host: string;
  port: number;
  useTls: boolean;
  username: string;
  hasSecret: boolean;
  secretStorageMode: 'env_key' | 'ephemeral_key';
  folder: string;
  pollIntervalMinutes: number;
  maxFetchPerSync: number;
  enabled: boolean;
  lastSyncAt: string | null;
  lastSyncStatus: 'ok' | 'error' | null;
  lastSyncError: string | null;
  lastSyncCount: number;
  lastImapUid: number;
  totalSeenCount: number;
  canManage: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MailboxTestResult {
  ok: boolean;
  protocol: MailboxProtocol;
  host: string;
  port: number;
  messageCount?: number;
  message: string;
}

export interface MailboxSyncResult {
  ok: boolean;
  mailboxId: string;
  protocol: MailboxProtocol;
  fetchedCount: number;
  ingestedCount: number;
  skippedDuplicateCount: number;
  createdSignalIds: string[];
  error?: string;
  syncedAt: string;
}

// ============================================================
// Unified Configuration Assetization & Cross-Customer Reuse
// ============================================================

export type ConfigAssetType =
  | 'workflow_template'
  | 'process_config'
  | 'field_mapping'
  | 'business_rule'
  | 'rule_bundle'
  | 'skill'
  | 'knowledge_policy'
  | 'connector_config'
  | 'execution_policy'
  | 'permission_policy'
  | 'acceptance_rule';

export type ConfigAssetScopeTier =
  | 'platform_common'
  | 'industry_template'
  | 'customer_specific';

export type ConfigAssetStatus = 'draft' | 'validated' | 'published' | 'deprecated';

export type ConfigAssetVersionStatus =
  | 'draft'
  | 'validated'
  | 'published'
  | 'frozen'
  | 'superseded';

export type ConfigDependencyKind =
  | 'uses'
  | 'field_mapping'
  | 'rule_source'
  | 'knowledge_ref'
  | 'skill_binding'
  | 'connector_ref'
  | 'policy_guard'
  | 'acceptance_check';

export type ConfigValidationLayerId =
  | 'schema'
  | 'references'
  | 'business'
  | 'environment'
  | 'execution';

export interface ConfigParameterSpec {
  key: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'field' | 'policy_ref';
  required: boolean;
  defaultValue?: string | number | boolean;
  description?: string;
}

export interface ConfigCompatibilitySpec {
  system?: string;
  minSystemVersion?: string;
  maxSystemVersion?: string;
  requiredPacks?: string[];
  notes?: string;
}

export interface ConfigAsset {
  assetId: string;
  assetType: ConfigAssetType;
  assetKey: string;
  name: string;
  description: string;
  scopeTier: ConfigAssetScopeTier;
  tenantKey: string;
  owner: string;
  category: string;
  tags: string[];
  compatibility: ConfigCompatibilitySpec;
  parameters: ConfigParameterSpec[];
  parameterBindings: Record<string, string | number | boolean>;
  sourceTable: string | null;
  sourceRefId: string | null;
  currentVersion: string;
  publishedVersion: string | null;
  content: Record<string, unknown>;
  contentHash: string;
  status: ConfigAssetStatus;
  isTemplate: boolean;
  originPackageId: string | null;
  originTemplateId: string | null;
  originTemplateVersion: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  revisionSeq?: number;
}

export interface ConfigAssetVersion {
  versionId: string;
  assetId: string;
  version: string;
  content: Record<string, unknown>;
  contentHash: string;
  parameters: ConfigParameterSpec[];
  parameterBindings?: Record<string, string | number | boolean>;
  compatibility: ConfigCompatibilitySpec;
  dependenciesSnapshot: ConfigAssetDependency[];
  changeReason: string;
  status: ConfigAssetVersionStatus;
  validationRunId: string | null;
  validationHash: string | null;
  createdBy: string;
  createdAt: string;
  publishedBy: string | null;
  publishedAt: string | null;
  frozenAt: string | null;
}

export interface ConfigAssetDependency {
  fromAssetId: string;
  toAssetId: string;
  dependencyKind: ConfigDependencyKind;
  required: boolean;
  minVersion: string;
  notes: string;
  createdAt: string;
  targetName?: string;
  targetType?: ConfigAssetType;
  targetVersion?: string;
  targetStatus?: ConfigAssetStatus;
}

export interface ConfigValidationIssue {
  layer: ConfigValidationLayerId;
  code: string;
  message: string;
  field?: string;
  severity: 'error' | 'warning';
}

export interface ConfigFieldDriftFinding {
  semanticKey: string;
  mappedField: string;
  kind:
    | 'field_missing'
    | 'type_changed'
    | 'required_downgraded'
    | 'permission_changed'
    | 'linked_doc_changed'
    | 'unbound_placeholder';
  severity: 'error' | 'warning';
  message: string;
}

export interface ConfigValidationLayerResult {
  layer: ConfigValidationLayerId;
  label: string;
  status: 'passed' | 'warning' | 'failed';
  passed: boolean;
  summary: string;
  errors: ConfigValidationIssue[];
  warnings: ConfigValidationIssue[];
}

export interface ConfigValidationTestCaseResult {
  caseId: string;
  name: string;
  passed: boolean;
  actualStatus: string;
  expectedStatus?: string;
  matchedCodes: string[];
  detail: string;
}

export interface ConfigDependencySnapshotNode {
  assetId: string;
  assetType: ConfigAssetType;
  version: string;
  contentHash: string;
  status: ConfigAssetStatus;
  depth: number;
  fromAssetId: string;
  dependencyKind: ConfigDependencyKind;
  required: boolean;
  minVersion: string;
}

export interface ConfigValidationRun {
  runId: string;
  assetId: string;
  assetVersion: string;
  contentHash: string;
  dependencyGraphHash?: string;
  dependencyGraphSnapshot?: ConfigDependencySnapshotNode[];
  targetEnv: 'staging' | 'production';
  passed: boolean;
  layers: ConfigValidationLayerResult[];
  summary: {
    totalLayers: number;
    passedLayers: number;
    errorCount: number;
    warningCount: number;
    testCaseTotal: number;
    testCasePassed: number;
    driftCount: number;
  };
  errors: ConfigValidationIssue[];
  warnings: ConfigValidationIssue[];
  testCaseResults: ConfigValidationTestCaseResult[];
  actorId: string;
  actorName: string;
  createdAt: string;
}

export interface ConfigDiffEntry {
  path: string;
  kind: 'added' | 'removed' | 'modified';
  before?: unknown;
  after?: unknown;
}

export interface ConfigDiffResult {
  leftLabel: string;
  rightLabel: string;
  leftHash: string;
  rightHash: string;
  identical: boolean;
  entries: ConfigDiffEntry[];
}

export interface ConfigImpactReport {
  assetId: string;
  assetName: string;
  impactedAssets: Array<{
    assetId: string;
    name: string;
    assetType: ConfigAssetType;
    status: ConfigAssetStatus;
    depth: number;
    viaAssetId: string;
    dependencyKind: ConfigDependencyKind;
    requiresRevalidation: boolean;
  }>;
  blockingReasons: string[];
  canDelete: boolean;
  canPublishDirectly: boolean;
}

export interface ConfigExecutionSnapshot {
  snapshotId: string;
  assetId: string;
  assetVersion: string;
  contentHash: string;
  content: Record<string, unknown>;
  parameterBindings: Record<string, string | number | boolean>;
  resolvedDependencies: Array<{
    assetId: string;
    assetType: ConfigAssetType;
    version: string;
    contentHash: string;
    status?: string;
    dependencyKind?: ConfigDependencyKind;
    required?: boolean;
    fromAssetId?: string;
    depth?: number;
  }>;
  executionRef: string | null;
  tenantKey: string;
  createdBy: string;
  createdAt: string;
}

export interface ConfigPackageAssetEntry {
  assetId: string;
  assetType: ConfigAssetType;
  assetKey: string;
  name: string;
  description: string;
  version: string;
  scopeTier: ConfigAssetScopeTier;
  category: string;
  tags: string[];
  compatibility: ConfigCompatibilitySpec;
  parameters: ConfigParameterSpec[];
  content: Record<string, unknown>;
  contentHash: string;
  isTemplate: boolean;
}

export interface ConfigPackageDependencyEntry {
  fromAssetKey: string;
  fromAssetType: ConfigAssetType;
  toAssetKey: string;
  toAssetType: ConfigAssetType;
  dependencyKind: ConfigDependencyKind;
  required: boolean;
  minVersion: string;
  notes: string;
}

export interface ConfigPackageBundle {
  format: 'haflow-config-package';
  schemaVersion: '1.0';
  packageId: string;
  packageKey: string;
  name: string;
  description: string;
  version: string;
  category: string;
  tags: string[];
  scopeTier: ConfigAssetScopeTier;
  exportedAt: string;
  exportedBy: string;
  rootAssetRefs: Array<{ assetType: ConfigAssetType; assetKey: string }>;
  assets: ConfigPackageAssetEntry[];
  dependencies: ConfigPackageDependencyEntry[];
  externalParametersRequired: ConfigParameterSpec[];
  manifestHash: string;
}

export interface ConfigPackageSummary {
  packageId: string;
  packageKey: string;
  name: string;
  description: string;
  version: string;
  category: string;
  tags: string[];
  scopeTier: ConfigAssetScopeTier;
  rootAssetIds: string[];
  assetCount: number;
  contentHash: string;
  status: ConfigAssetStatus;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConfigPackageImportPreview {
  valid: boolean;
  integrityOk: boolean;
  securityErrors: string[];
  formatErrors: string[];
  compatibilityWarnings: string[];
  missingExternalDeps: string[];
  namingConflicts: Array<{
    assetType: ConfigAssetType;
    assetKey: string;
    name: string;
    existingAssetId: string;
    existingVersion: string;
  }>;
  requiredParameters: ConfigParameterSpec[];
  unboundParameters: string[];
  assetsToCreate: number;
  assetsToUpdate: number;
}

export interface ConfigTemplateUpgradePlan {
  customerAssetId: string;
  customerVersion: string;
  templateAssetId: string;
  templateVersion: string;
  baseTemplateVersion: string | null;
  autoUpgradeable: ConfigDiffEntry[];
  preservedCustomizations: ConfigDiffEntry[];
  conflicts: Array<{
    path: string;
    base?: unknown;
    customerValue?: unknown;
    templateValue?: unknown;
  }>;
  requiresManualReview: boolean;
  requiresRevalidation: boolean;
  diff: ConfigDiffResult;
}

// ---- HAFlow × Weaver E9 No-Code Implementation Workbench ----
export type E9AmountUnit = 'yuan' | 'wan';

export type E9AttachmentVerificationStatus =
  | 'verified_text'
  | 'scanned_no_ocr'
  | 'unauthorized'
  | 'login_page'
  | 'timeout'
  | 'overflow'
  | 'empty_text'
  | 'unsupported_format'
  | 'missing'
  | 'wrong_binding'
  | 'unverified';

export type E9CapabilityStatus = 'pass' | 'warning' | 'fail' | 'unverified' | 'external_env_required';

export interface E9CapabilityCheckItem {
  id: string;
  label: string;
  status: E9CapabilityStatus;
  detail: string;
  nextAction?: string;
}

export interface E9CapabilityDiagnosticReport {
  id: string;
  overallStatus: E9CapabilityStatus;
  isLiveSite: boolean;
  summary: string;
  checks: E9CapabilityCheckItem[];
  executedBy: string;
  executedAt: string;
}

export interface E9InventoryFieldMeta {
  fieldId: string;
  fieldName: string;
  fieldLabel: string;
  fieldType: string;
  tableMark?: string;
  isDetail?: boolean;
  visibleOnNodes?: string[];
  required?: boolean;
  unitHint?: E9AmountUnit | 'unknown';
  maskedSample?: string;
}

export interface E9InventoryNodeMeta {
  nodeId: string;
  nodeName: string;
  nodeType?: 'create' | 'approve' | 'archive' | 'other';
  canFillComment?: boolean;
  hiddenFieldIds?: string[];
}

export interface E9DriftDetail {
  kind: 'field_removed' | 'field_added' | 'field_type_changed' | 'unit_ambiguous' | 'node_visibility_changed' | 'permission_changed';
  fieldId?: string;
  fieldLabel?: string;
  severity: 'blocking' | 'warning';
  message: string;
  impactedAssetIds?: string[];
}

export type E9WorkflowPublishStatus =
  | 'unconfigured'
  | 'draft'
  | 'validated'
  | 'gray'
  | 'published'
  | 'stopped'
  | 'drift_blocked'
  | 'disabled';

export interface E9WorkflowInventoryItem {
  workflowId: string;
  workflowName: string;
  categoryName: string;
  formId: string;
  isBill: string;
  e9Status: 'active' | 'disabled' | 'historical';
  discoverySource: 'authorized_api' | 'manifest_import' | 'instance_observed';
  instanceCount: number | null;
  lastInstanceAt: string | null;
  ownerId: string;
  ownerName: string;
  scopeDepartments: string[];
  groupId: string;
  templateAssetId: string | null;
  draftProcessAssetId: string | null;
  draftMappingAssetId: string | null;
  draftRuleAssetId: string | null;
  schemaFingerprint: string;
  fieldsSnapshot: E9InventoryFieldMeta[];
  nodesSnapshot: E9InventoryNodeMeta[];
  driftStatus: 'none' | 'warning' | 'blocking';
  driftDetails: E9DriftDetail[];
  validationStatus: 'pending' | 'passed' | 'warning' | 'failed';
  publishStatus: E9WorkflowPublishStatus;
  exceptionReason: string;
  nextStepHint: string;
  reconciliationKey: string;
  activeVersion?: string | null;
  activeBindingStatus?: 'active' | 'stopped' | 'disabled' | null;
  schemaCompleteness?: 'complete_definition' | 'sample_observed' | 'missing';
  schemaCompletenessNote?: string;
  schemaSource?: 'missing' | 'sample_observed' | 'manifest_import' | 'authorized_definition';
  lastSeenAt: string;
  updatedAt: string;
}

export interface E9InventoryScanCheckpoint {
  id: string;
  sourceMode: 'authorized_api' | 'manifest_import';
  status: 'running' | 'completed' | 'paused' | 'failed';
  pageCursor: number;
  pageSize: number;
  scannedCount: number;
  dedupCount: number;
  reportedTotal: number | null;
  hasAuthoritativeBaseline: boolean;
  errorMessage: string;
  startedBy: string;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface E9WorkflowGroupSuggestion {
  groupId: string;
  groupName: string;
  businessType: 'expense_payment' | 'employee_expense' | 'general_approval';
  recommendedTemplateKey: string;
  similarityReason: string;
  workflowIds: string[];
  workflowNames: string[];
  sharedFieldLabels: string[];
  divergentFieldLabels: string[];
}

export interface E9FieldMappingEntry {
  semanticKey: string;
  semanticLabel: string;
  physicalFieldId: string;
  fieldLabel?: string;
  fieldType: string;
  source: 'wfform_main' | 'wfform_detail' | 'attachment_field' | 'remark_field' | 'manual_select';
  visibility: 'visible' | 'readonly' | 'hidden' | 'unknown';
  unit?: E9AmountUnit | 'unknown';
  required?: boolean;
  recommendationReason?: string;
  maskedSample?: string;
  normalizedPreview?: string | number | boolean | null;
  tableMark?: string;
  enumValues?: string[];
  blockingIssue?: string;
}

export type E9StructuredRuleLayer = 'hard_guardrail' | 'workflow_node' | 'global_fallback';

export type E9StructuredRuleOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in'
  | 'not_in'
  | 'contains'
  | 'not_empty'
  | 'is_empty'
  | 'is_true'
  | 'is_false';

export interface E9StructuredRuleItem {
  ruleCode: string;
  name: string;
  layer: E9StructuredRuleLayer;
  enabled: boolean;
  immutable?: boolean;
  nodeIds?: string[];
  description?: string;
  action: 'block' | 'must_review' | 'warn' | 'pass_note';
  conditionField?: string;
  operator?: E9StructuredRuleOperator;
  expectedValue?: string | number | boolean | string[];
  params?: Record<string, unknown>;
  requiredFields?: string[];
  policyRef?: string;
  sourceOrigin?: 'builtin' | 'template' | 'consultant' | 'legacy';
}

export interface E9AttachmentVerificationItem {
  fileId: string;
  fileIdKind: 'imagefileid' | 'docid' | 'unknown';
  fileName: string;
  fieldId: string;
  detailRowIndex?: string;
  category?: 'invoice' | 'contract' | 'acceptance' | 'other';
  documentKind?: 'verified_invoice' | 'contract_like' | 'unconfirmed_voucher' | 'other';
  voucherType?: 'tax_invoice' | 'contract' | 'non_invoice_voucher' | 'unknown';
  issuedStatus?: 'issued' | 'unissued' | 'invalidated' | 'unknown';
  verificationStage?: 'unreadable' | 'text_read' | 'invoice_structure_detected' | 'valid_confirmed' | 'unconfirmed';
  extractedInvoiceFields?: {
    invoiceNumber?: string;
    invoiceCode?: string;
    issueDate?: string;
    checkCode?: string;
    totalWithTax?: string;
    taxAmount?: string;
    buyerName?: string;
    sellerName?: string;
    taxIds?: string[];
  };
  authenticityStatus?: 'structure_only_not_tax_verified' | 'tax_authority_verified' | 'unverified';
  verificationBasis?: string;
  invoiceEvidenceFields?: string[];
  status: E9AttachmentVerificationStatus;
  sizeBytes?: number;
  contentSha256?: string;
  contentVersion?: string;
  truncated?: boolean;
  snippet?: string;
  sourceCitation?: string;
  reason: string;
  boundToRequestId: string;
  verifiedAt: string;
}

export interface E9DryRunDiffSummary {
  fieldChanges: Array<{ key: string; candidate: unknown; live: unknown }>;
  ruleChanges: Array<{ code: string; candidateStatus: string; liveStatus: string | null }>;
  evidenceSummary: string;
  expectedStatus?: string;
  actualStatus: string;
  candidateVersion: string;
  liveVersion: string | null;
}

export interface E9AmountReconciliationItem {
  fieldKey: string;
  inputValue: unknown;
  inputUnitBasis: 'standard_yuan' | 'mapped_raw';
  mappedUnit: E9AmountUnit | 'unknown';
  conversionApplied: boolean;
  multiplier: number;
  normalizedYuan: number | null;
  normalizedFen: number | null;
  warning?: string;
  explanation: string;
}

export interface E9ContractReconciliation {
  hasContract: boolean | 'unknown';
  status: 'pass' | 'warning' | 'unverified';
  reconciliationCode:
    | 'ok'
    | 'overrun'
    | 'ratio_mismatch'
    | 'no_contract'
    | 'has_contract_unknown'
    | 'missing_historical_paid'
    | 'invalid_historical_paid'
    | 'contract_amount_invalid'
    | 'current_amount_invalid';
  contractAmountYuan: number | null;
  historicalPaidYuan: number | null;
  currentPaymentYuan: number | null;
  cumulativeYuan: number | null;
  remainingBeforeYuan: number | null;
  remainingAfterYuan: number | null;
  exceededYuan: number | null;
  explanation: string;
}

export interface E9MissingProdSourceItem {
  semanticKey: string;
  label: string;
  ruleCode: string;
  blocking: boolean;
  reason: string;
  fixTarget: 'mapping' | 'rules';
}

export interface E9ProductionDataReadiness {
  ready: boolean;
  missingSources: E9MissingProdSourceItem[];
  runtimeDisclosures: string[];
}

export interface E9AcceptanceCase {
  id: string;
  workflowId: string;
  name: string;
  description: string;
  sourceBasis: 'standard_yuan' | 'mapped_raw' | 'live_readonly_sample';
  inputFields: Record<string, unknown>;
  attachments: E9AttachmentVerificationItem[];
  expectedStatus: 'pass' | 'needs_action' | 'unverified' | null;
  expectedAmountYuan: number | null;
  expectedHitRuleCodes: string[];
  expectedNotHitRuleCodes: string[];
  expectedRuleStatuses: Record<string, 'pass' | 'warning' | 'missing' | 'unverified'>;
  expectedContractStatus: 'pass' | 'warning' | 'unverified' | null;
  expectedContractExceededYuan: number | null;
  required: boolean;
  enabled: boolean;
  origin: 'auto_template' | 'consultant';
  caseVersion: number;
  ruleBasisHash: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface E9AcceptanceCaseResult {
  caseId: string;
  name: string;
  required: boolean;
  passed: boolean;
  actualStatus: 'pass' | 'needs_action' | 'unverified';
  actualAmountYuan: number | null;
  actualHitRuleCodes: string[];
  actualContractStatus: 'pass' | 'warning' | 'unverified' | null;
  actualContractExceededYuan: number | null;
  expectedSummary: string;
  actualSummary: string;
  mismatches: string[];
  fixTarget?: 'mapping' | 'rules' | 'cases';
}

export interface E9MissingCoverageScenario {
  scenarioKey: string;
  ruleCode: string;
  label: string;
  reason: string;
}

export interface E9RuleCoverageItem {
  ruleCode: string;
  ruleName: string;
  status: 'covered' | 'incomplete' | 'not_derivable';
  coveredScenarios: string[];
  missingScenarios: E9MissingCoverageScenario[];
  note?: string;
}

export interface E9RuleCoverageSummary {
  complete: boolean;
  rules: E9RuleCoverageItem[];
  missingScenarios: E9MissingCoverageScenario[];
}

export interface E9WorkflowValidationRun {
  id: string;
  workflowId: string;
  configFingerprint: string;
  isStale?: boolean;
  mappingVersion: string;
  mappingHash: string;
  ruleVersion: string;
  ruleHash: string;
  casesHash: string;
  evaluatorVersion: string;
  totalCases: number;
  requiredCases: number;
  passedCases: number;
  failedCases: number;
  overallGateStatus: 'passed' | 'blocked';
  blockingReasons: string[];
  missingProdSources: E9MissingProdSourceItem[];
  runtimeDisclosures?: string[];
  ruleCoverage?: E9RuleCoverageSummary;
  results: E9AcceptanceCaseResult[];
  executedBy: string;
  executedAt: string;
  revisionToken?: string;
  dependencyGraphHash?: string;
}

export interface E9DryRunResult {
  id: string;
  workflowId: string;
  mode: 'synthetic' | 'masked_replay' | 'live_e9_readonly';
  targetMode?: 'candidate' | 'active';
  sampleLabel: string;
  overallStatus: 'pass' | 'needs_action' | 'unverified';
  decision: PersonalApprovalDecision;
  llmStatus: 'completed' | 'unverified_not_configured' | 'skipped';
  ledgerWritten: false;
  findings: WeaverFormValidationFindingView[];
  attachments: E9AttachmentVerificationItem[];
  diff: E9DryRunDiffSummary;
  normalizedFields: Record<string, unknown>;
  amountReconciliation?: Record<string, E9AmountReconciliationItem>;
  contractReconciliation?: E9ContractReconciliation;
  productionDataReadiness?: E9ProductionDataReadiness;
  unmappedSyntheticFields?: string[];
  strippedHiddenFields?: string[];
  strippedUnauthorizedFields?: string[];
  resolvedNodeId?: string | null;
  nodePermissionConfirmed?: boolean;
  nodeResolutionNote?: string;
  executedBy: string;
  executedAt: string;
}

export interface E9DataSourceConflictItem {
  field: string;
  label: string;
  pageValue: string | number | boolean;
  serverValue: string | number | boolean;
  reason: string;
}

export interface E9GrayScope {
  workflowIds?: string[];
  userIds?: string[];
  departmentIds?: string[];
}

export interface E9ActiveWorkflowBinding {
  workflowId: string;
  batchId: string | null;
  processAssetId: string;
  processVersion: string;
  processContentHash: string;
  mappingAssetId: string;
  mappingVersion: string;
  mappingContentHash: string;
  ruleAssetId: string | null;
  ruleVersion: string | null;
  ruleContentHash: string | null;
  executionPolicyAssetId: string | null;
  executionPolicyVersion: string | null;
  knowledgePolicyAssetId: string | null;
  knowledgePolicyVersion: string | null;
  snapshotId: string;
  dependencyGraphHash: string;
  validationHash: string;
  schemaFingerprint: string;
  allowedFields: Array<{
    semanticKey: string;
    physicalFieldId: string;
    source: string;
    tableMark?: string;
    unit?: E9AmountUnit | 'unknown';
  }>;
  grayScope: E9GrayScope;
  status: 'active' | 'stopped' | 'disabled';
  stopReason: string;
  isFirstRelease: boolean;
  publishedBy: string;
  publishedAt: string;
  updatedAt: string;
}

export interface E9FrozenBatchItem {
  workflowId: string;
  workflowName: string;
  processAssetId: string;
  processVersion: string;
  processContentHash: string;
  mappingAssetId: string;
  mappingVersion: string;
  mappingContentHash: string;
  ruleAssetId: string | null;
  ruleVersion: string | null;
  ruleContentHash: string | null;
  executionPolicyAssetId: string | null;
  executionPolicyVersion: string | null;
  knowledgePolicyAssetId: string | null;
  knowledgePolicyVersion: string | null;
  snapshotId: string;
  dependencyGraphHash: string;
  validationHash: string;
  schemaFingerprint: string;
  allowedFields: E9ActiveWorkflowBinding['allowedFields'];
  priorVersion: string | null;
  priorStatus: string | null;
  compatibilityCheck: 'ok' | 'warning' | 'blocked';
  revisionToken?: string;
  configFingerprint?: string;
  validationRunId?: string;
  testCaseSetFingerprint?: string;
  configSummary?: E9FrozenConfigSummary;
}

export interface E9WorkflowBatch {
  id: string;
  batchName: string;
  description: string;
  status: 'draft' | 'frozen' | 'published' | 'failed_rolled_back' | 'rolled_back';
  idempotencyKey: string | null;
  targetWorkflowIds: string[];
  frozenManifest: E9FrozenBatchItem[];
  grayScope: E9GrayScope;
  confirmationNotes: string;
  validationSummary: {
    total: number;
    passed: number;
    blocked: number;
    warnings: number;
  };
  configEpochAtFreeze: number;
  concurrencyToken: string;
  failureReason: string;
  createdBy: string;
  createdAt: string;
  frozenAt: string | null;
  publishedBy: string | null;
  publishedAt: string | null;
  rolledBackBy: string | null;
  rolledBackAt: string | null;
  updatedAt: string;
  isStale?: boolean;
  staleReason?: string | null;
  staleWorkflowIds?: string[];
}

export interface E9GlobalControlState {
  killSwitchEnabled: boolean;
  killSwitchReason: string;
  killSwitchUpdatedBy: string;
  killSwitchUpdatedAt: string;
  activeLoaderVersion: string;
  protocolVersion: string;
  configEpoch: number;
  legacyFallbackAllowed: boolean;
  updatedAt: string;
}

export interface E9LegacyMigrationRecord {
  id: string;
  status: 'applied' | 'rolled_back';
  migratedItems: Array<{
    workflowId: string;
    mappingAssetId: string;
    processAssetId: string;
    draftVersion: string;
  }>;
  skippedItems: Array<{
    workflowId: string;
    reason: string;
  }>;
  executedBy: string;
  executedAt: string;
  rolledBackBy: string | null;
  rolledBackAt: string | null;
}

export interface E9RuntimeManifestResponse {
  allowed: boolean;
  bindingMode: 'locked_published' | 'legacy_form_fallback' | 'blocked' | 'unconfigured' | 'kill_switch' | 'gray_excluded';
  reason: string;
  protocolVersion: string;
  protocolRevision?: string;
  loaderVersion: string;
  requiredBackfillCapabilities?: string[];
  configEpoch: number;
  workflowId: string;
  nodeId?: string;
  configVersion?: string;
  snapshotId?: string;
  dependencyGraphHash?: string;
  remarkFieldId?: string;
  commentWritable?: boolean;
  nodePermissionStatus?: 'writable' | 'readonly' | 'unregistered_readonly';
  allowedFieldReadPlan: Array<{
    semanticKey: string;
    physicalFieldId: string;
    source: string;
    tableMark?: string;
    unit?: E9AmountUnit | 'unknown';
  }>;
  reuseRecommendation?: {
    sourceWorkflowId: string;
    sourceWorkflowName: string;
    formId: string;
    reason: string;
  } | null;
}

export interface E9WorkflowConfigRevision {
  workflowId: string;
  processAssetId: string | null;
  processVersion: string | null;
  processContentHash: string | null;
  processRevisionSeq: number;
  mappingAssetId: string | null;
  mappingVersion: string | null;
  mappingContentHash: string | null;
  mappingRevisionSeq: number;
  ruleAssetId: string | null;
  ruleVersion: string | null;
  ruleContentHash: string | null;
  ruleRevisionSeq: number;
  dependencyGraphHash: string;
  workflowStructureHash: string;
  configFingerprint: string;
  revisionToken: string;
}

export interface E9DraftExpectedRevision {
  expectAbsent?: boolean;
  processVersion?: string | null;
  processContentHash?: string | null;
  processRevisionSeq?: number;
  mappingVersion?: string | null;
  mappingContentHash?: string | null;
  mappingRevisionSeq?: number;
  ruleVersion?: string | null;
  ruleContentHash?: string | null;
  ruleRevisionSeq?: number;
  revisionToken?: string;
}

export interface E9ChangedFieldDiff {
  key: string;
  label: string;
  oldValue: unknown;
  currentValue: unknown;
  kind?: 'added' | 'removed' | 'modified';
}

export interface E9DraftConflictPayload {
  code: 'E9_DRAFT_VERSION_CONFLICT' | 'E9_REVISION_PRECONDITION_REQUIRED' | 'E9_FREEZE_VERSION_CONFLICT';
  message: string;
  workflowId: string;
  conflictScope: 'mapping' | 'rules' | 'freeze' | 'template';
  changedFields: E9ChangedFieldDiff[];
  requiresRefresh: boolean;
  currentRevision?: E9WorkflowConfigRevision;
  currentMapping?: E9FieldMappingEntry[];
  currentRemarkFieldId?: string;
  currentFormKind?: 'expense_payment' | 'employee_expense' | 'generic';
  currentRules?: E9StructuredRuleItem[];
}

export interface E9ExpectedFreezeConfig {
  workflowId: string;
  revisionToken: string;
  configFingerprint: string;
  validationRunId: string;
  testCaseSetFingerprint: string;
}

export interface E9FrozenConfigSummary {
  workflowName: string;
  formKind: string;
  approvalThresholdYuan: number | null;
  thresholdOperator: string;
  amountUnit: E9AmountUnit | 'unknown';
  contractCapEnabled: boolean;
  invoiceCheckEnabled: boolean;
  enabledRulesCount: number;
  totalRulesCount: number;
  validationSummaryText: string;
  grayScopeLabel: string;
  highlights: string[];
}






