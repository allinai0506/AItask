import { create } from 'zustand';
import {
  apiRequest,
  getMemoryAuthToken,
  isSessionUnauthorizedError,
  setMemoryAuthToken,
  subscribeUnauthorized,
} from '../services/apiClient';
import { hasActiveUnsavedChanges, requestGuardedNavigation } from '../utils/unsavedGuard';
import {
  Agent,
  AgentDistilledRule,
  Approval,
  AssigneeRecommendationResult,
  AuditEvent,
  AuditIntegrityStatus,
  ConfidentialityLevel,
  ConnectorDomainSyncPolicies,
  ConnectorProtocol,
  DeliverableReviewReport,
  Department,
  EmploymentType,
  Evidence,
  Execution,
  ExecutionPlanNode,
  FieldMapping,
  MetricDefinition,
  NavModule,
  Organization,
  PersonalApprovalDecision,
  PersonalSummaryReport,
  Priority,
  Project,
  ProjectMember,
  ProjectMemberRole,
  RiskAlert,
  Role,
  RoleDataScope,
  SevenElementsDraft,
  Signal,
  Source,
  SourceSystem,
  SystemCapabilitiesPayload,
  TaskDependency,
  TransactionRecord,
  User,
  ViewportMode,
  WorkDiscovery,
  WorkItem,
  WorkflowDefinition,
  WorkflowRun,
} from '../types/domain';
import { FULL_CAPABILITIES_DEFAULT, isNavModuleEnabled } from '../utils/capabilities';

export interface ParsedDocumentClientResult {
  fileName: string;
  format: 'txt' | 'md' | 'csv' | 'log' | 'docx' | 'pdf';
  fileSize: number;
  text: string;
  pageCount?: number;
  warnings: string[];
}

export interface EligibleProjectMember {
  id: string;
  name: string;
  title: string;
  departmentId: string;
  departmentName: string;
}

export interface DynamicPlanDraft {
  planSummary: string;
  highRiskWarning?: string;
  planNodes: ExecutionPlanNode[];
  proposedSubtasks: string[];
  modelUsed?: string;
}

export interface LLMStatusInfo {
  provider: 'gemini' | 'openai_compatible';
  model: string;
  configured: boolean;
  privateMode: boolean;
  message: string;
}

export interface WeComOAuthPublicStatus {
  provider: 'wecom';
  providerName: string;
  configured: boolean;
  missingEnvVars: string[];
  callbackUrl: string;
}

export type DemoPackId = 'enterprise_general' | 'solar_pv_ci';
export type DemoPackDeployMode = 'standard' | 'playable';

export interface DemoPackDeployResult {
  ok: true;
  packId: DemoPackId;
  mode?: DemoPackDeployMode;
  packName: string;
  deployedAt: string;
  projectsCount: number;
  meetingTasksCount: number;
  pendingSignalsCount?: number;
  strategicGoalsCount: number;
  memberProfilesCount: number;
  discoveriesCount?: number;
  projectIds: string[];
  workItemIds: string[];
  signalIds: string[];
  summary: {
    projects: Array<{ id: string; code: string; name: string; departmentId: string; strategicGoalId: string }>;
    tasks: Array<{ id: string; title: string; status: string; projectId: string; ownerId: string }>;
  };
}

export interface AuthRuntimeStatus {
  mode: 'production' | 'development' | 'test';
  allowTestAccounts: boolean;
  demoResetAllowed?: boolean;
  requiresAdminClaim: boolean;
  sessionTtlMinutes: number;
  sessionIdleMinutes: number;
  wecomOAuth?: WeComOAuthPublicStatus;
  demoAccounts?: Array<{ id: string; name: string; email: string; title: string; roleName: string }>;
}

export interface RoleMatrixEntry {
  roleCode: string;
  roleName: string;
  dataScope: string;
  dataScopeLabel: string;
  resources: Record<string, { actions: string[]; scopeRule: string }>;
}

export type { AgentDistilledRule };

export interface BridgePanelState {
  jdbcDriver: 'sqlserver' | 'oracle' | 'mysql' | 'dm8';
  jdbcHost: string;
  jdbcSql: string;
  storageEngine: 'sqlite' | 'postgres_pgvector';
  pgHost: string;
  pgDatabase: string;
  pgPoolSize: string;
  pgReadReplica: boolean;
  embeddingModel: string;
  rpaExtractedDelta: Record<string, number>;
  rpaLastRunAt: Record<string, string>;
}

export interface DirectorySsoPanelState {
  selectedProviderId: 'wecom' | 'dingtalk' | 'feishu';
  providerEnabled: Record<'wecom' | 'dingtalk' | 'feishu', boolean>;
  providerFrequency: Record<'wecom' | 'dingtalk' | 'feishu', '15m' | '1h' | 'daily' | 'manual'>;
  providerScope: Record<'wecom' | 'dingtalk' | 'feishu', 'all' | 'selected'>;
  providerConflict: Record<'wecom' | 'dingtalk' | 'feishu', 'keep_local_role' | 'overwrite_all'>;
  providerAutoDisable: Record<'wecom' | 'dingtalk' | 'feishu', boolean>;
  appliedDiffIds: string[];
  ssoProtocol: 'oidc' | 'saml' | 'im_sso';
  ssoEnabled: boolean;
  forceSsoOnly: boolean;
  jitProvisioning: boolean;
  oidcIssuer: string;
  oidcClientId: string;
  samlEntityId: string;
  samlSsoUrl: string;
  defaultRoleId: string;
}

interface BootstrapPayload {
  organization: Organization;
  departments: Department[];
  roles: Role[];
  users: User[];
  agents: Agent[];
  sources: Source[];
  signals: Signal[];
  workItems: WorkItem[];
  projects: Project[];
  projectMembers?: ProjectMember[];
  dependencies: TaskDependency[];
  executions: Execution[];
  evidence: Evidence[];
  approvals: Approval[];
  events: AuditEvent[];
  metricDefinitions: MetricDefinition[];
  discoveries: WorkDiscovery[];
  riskAlerts: RiskAlert[];
  workflows: WorkflowDefinition[];
  workflowRuns: WorkflowRun[];
  transactions: TransactionRecord[];
  agentDistilledRules?: AgentDistilledRule[];
  bridgePanelConfig?: Partial<BridgePanelState> | null;
  directorySsoConfig?: Partial<DirectorySsoPanelState> | null;
  llmStatus: LLMStatusInfo;
  auditIntegrity?: AuditIntegrityStatus | null;
  currentUser: User;
  currentRole: Role;
  permissions: string[];
  rbacMatrix?: RoleMatrixEntry[];
  allPermissionActions?: string[];
  capabilities?: SystemCapabilitiesPayload;
}

export type WorkspaceMode = 'executive' | 'full';
type ToastTone = 'info' | 'success' | 'warning';

export interface NavHistoryEntry {
  kind: 'module' | 'subview';
  module: NavModule;
  label?: string;
  selectedProjectId: string | null;
  selectedWorkItemId: string | null;
  projectsWorkspaceView: 'overview' | 'tasks' | 'kanban' | 'timeline';
  restore?: () => void;
}

export interface AppState {
  activeModule: NavModule;
  navHistory: NavHistoryEntry[];
  viewportMode: ViewportMode;
  workspaceMode: WorkspaceMode;
  isAuthenticated: boolean;
  authStatus: AuthRuntimeStatus | null;
  authError: string | null;
  currentUserId: string;
  currentRole: Role | null;
  permissions: string[];
  rbacMatrix: RoleMatrixEntry[];
  allPermissionActions: string[];
  auditIntegrity: AuditIntegrityStatus | null;
  isBootstrapping: boolean;
  busyAction: string | null;
  llmStatus: LLMStatusInfo | null;
  capabilities: SystemCapabilitiesPayload;

  selectedWorkItemId: string | null;
  selectedProjectId: string | null;
  projectsWorkspaceView: 'overview' | 'tasks' | 'kanban' | 'timeline';
  selectedSignalId: string | null;
  selectedDiscoveryId: string | null;
  selectedRiskId: string | null;
  selectedExecutionId: string | null;
  dashboardIncludeDemo: boolean;
  dashboardDemoToggledByUser: boolean;
  lastDemoPackDeploy: DemoPackDeployResult | null;
  workItemFilterDeptId: string | null;
  workItemFilterOwnerId: string | null;
  workItemFilterProjectId: string | null;
  approvalAgentBucket: 'all' | PersonalApprovalDecision;
  approvalAgentTab: 'triage' | 'rules';
  approvalAgentJumpSeq: number;
  pendingGoalPrompt: string | null;
  toastMessage: { id: number; text: string; tone: ToastTone } | null;

  organization: Organization;
  departments: Department[];
  roles: Role[];
  users: User[];
  agents: Agent[];
  sources: Source[];
  signals: Signal[];
  workItems: WorkItem[];
  projects: Project[];
  projectMembers: ProjectMember[];
  dependencies: TaskDependency[];
  executions: Execution[];
  evidence: Evidence[];
  approvals: Approval[];
  events: AuditEvent[];
  metricDefinitions: MetricDefinition[];
  discoveries: WorkDiscovery[];
  riskAlerts: RiskAlert[];
  workflows: WorkflowDefinition[];
  workflowRuns: WorkflowRun[];
  transactions: TransactionRecord[];
  personalSummaries: Record<string, PersonalSummaryReport>;
  agentDistilledRules: AgentDistilledRule[];
  promotedCorrectionIds: string[];
  bridgePanelState: BridgePanelState;
  directorySsoPanelState: DirectorySsoPanelState;

  checkAuthStatus: () => Promise<void>;
  loginWithPassword: (identifier: string, password: string) => Promise<boolean>;
  requestWeComOAuthUrl: () => Promise<
    { ok: true; url: string; embedUrl: string; callbackUrl: string; pollToken: string } | { ok: false; error: string }
  >;
  completeWeComCallbackCode: (
    code: string,
    state: string
  ) => Promise<{ ok: true; exchangeCode: string; userName: string } | { ok: false; error: string }>;
  pollWeComOAuthResult: (pollToken: string) => Promise<
    | { status: 'pending' }
    | { status: 'success'; exchangeCode: string; userName: string }
    | { status: 'error'; code: string; error: string }
    | { status: 'expired' }
  >;
  completeWeComOAuthExchange: (exchangeCode: string) => Promise<boolean>;
  logout: () => Promise<void>;
  handleUnauthorized: (message?: string) => void;
  changePassword: (currentPassword: string, newPassword: string) => Promise<{ ok: boolean; error?: string }>;
  claimProductionAdmin: (newPassword: string) => Promise<{ ok: boolean; adminEmail?: string; error?: string }>;
  refreshBootstrap: () => Promise<void>;
  setViewportMode: (mode: ViewportMode) => void;
  setWorkspaceMode: (mode: WorkspaceMode) => void;
  setDashboardIncludeDemo: (includeDemo: boolean) => void;
  navigate: (
    module: NavModule,
    opts?: {
      workItemId?: string | null;
      projectId?: string | null;
      signalId?: string | null;
      discoveryId?: string | null;
      riskId?: string | null;
      executionId?: string | null;
      filterDeptId?: string | null;
      filterOwnerId?: string | null;
      filterProjectId?: string | null;
      approvalBucket?: 'all' | PersonalApprovalDecision;
      approvalTab?: 'triage' | 'rules';
      projectsView?: 'overview' | 'tasks' | 'kanban' | 'timeline';
    }
  ) => void;
  goBack: () => void;
  pushSubViewBack: (module: NavModule, label: string, restore: () => void) => void;
  clearSubViewBack: (module: NavModule) => void;
  setProjectsWorkspaceView: (view: 'overview' | 'tasks' | 'kanban' | 'timeline') => void;
  selectProject: (projectId: string | null) => void;
  selectWorkItem: (workItemId: string | null) => void;
  clearWorkItemFilters: () => void;
  setPendingGoalPrompt: (prompt: string | null) => void;
  showToast: (text: string, tone?: ToastTone) => void;
  clearToast: () => void;

  parseDocumentFile: (fileName: string, fileBase64: string) => Promise<ParsedDocumentClientResult | null>;
  runAiAnalysisOnSignal: (signalId: string) => Promise<void>;
  uploadMeetingMinutes: (params: {
    fileName: string;
    title: string;
    content: string;
    fileBase64?: string;
    sourceSystem: '腾讯会议' | '会议纪要';
    autoAnalyze: boolean;
  }) => Promise<Signal | null>;
  convertSignalToWorkItem: (
    signalId: string,
    draft: SevenElementsDraft,
    projectId: string | null,
    allowPendingConfirmation?: boolean
  ) => Promise<WorkItem | null>;
  batchConvertSignalToWorkItems: (
    signalId: string,
    items: Array<{ draftIndex: number; draft: SevenElementsDraft; allowPendingConfirmation: boolean }>
  ) => Promise<{
    created: WorkItem[];
    createdDraftIndices: Array<{ draftIndex: number; workItemId: string; status: string }>;
    formalCount: number;
    pendingCount: number;
    skipped: Array<{ draftIndex: number; title: string; reason: string }>;
  } | null>;
  linkSignalToWorkItem: (signalId: string, workItemId: string) => Promise<void>;
  linkSignalToProject: (signalId: string, projectId: string) => Promise<void>;
  mergeDuplicateSignal: (signalId: string, targetSignalId: string) => Promise<void>;
  ignoreSignal: (signalId: string, reason: string) => Promise<void>;
  transferSignalToHuman: (signalId: string, reviewerId: string, note: string) => Promise<void>;
  submitManualSignal: (title: string, content: string, priority: Priority, sourceSystem?: SourceSystem) => Promise<void>;

  synthesizeDiscoveriesWithAI: () => Promise<void>;
  approveDiscoveryCreateProject: (
    discoveryId: string,
    customProject?: {
      name: string;
      objective: string;
      ownerId: string;
      departmentId: string;
      priority: Priority;
      startDate?: string;
      endDate?: string;
      subtasks: NonNullable<WorkDiscovery['suggestedProjectDraft']>['subtasks'];
    },
    allowPendingConfirmation?: boolean
  ) => Promise<Project | null>;
  approveDiscoveryCreateTask: (
    discoveryId: string,
    draft?: Partial<NonNullable<WorkDiscovery['suggestedWorkItemDraft']>>,
    allowPendingConfirmation?: boolean
  ) => Promise<WorkItem | null>;
  approveDiscoveryLinkExisting: (discoveryId: string, targetWorkItemId: string, note: string) => Promise<void>;
  ignoreDiscovery: (discoveryId: string, reason: string) => Promise<void>;

  createProject: (input: {
    name: string;
    objective: string;
    ownerId: string;
    departmentId: string;
    startDate: string;
    endDate: string;
    priority: Priority;
    strategicGoalId: string;
  }) => Promise<Project | null>;
  createProjectWorkItem: (
    projectId: string,
    input: Partial<WorkItem> & { title: string; allowPendingConfirmation?: boolean }
  ) => Promise<WorkItem | null>;
  updateProjectStatus: (projectId: string, status: Project['status']) => Promise<void>;
  updateProject: (
    projectId: string,
    patch: Partial<Pick<Project, 'name' | 'objective' | 'ownerId' | 'startDate' | 'endDate' | 'priority' | 'status' | 'strategicGoalId' | 'riskSummary'>>
  ) => Promise<Project | null>;

  createWorkItem: (input: Partial<WorkItem> & { title: string; allowPendingConfirmation?: boolean }) => Promise<WorkItem | null>;
  updateWorkItem: (workItemId: string, patch: Partial<WorkItem>, auditDetail?: string) => Promise<void>;
  deleteWorkItem: (workItemId: string) => Promise<void>;
  toggleSubtask: (workItemId: string, subtaskId: string) => Promise<void>;
  addSubtask: (workItemId: string, title: string, assigneeType: 'human' | 'agent', assigneeId: string) => Promise<void>;
  addWorkItemComment: (workItemId: string, content: string) => Promise<void>;
  addDependency: (fromWorkItemId: string, toWorkItemId: string, type: 'blocks' | 'relates_to', note?: string) => Promise<void>;
  removeDependency: (depId: string) => Promise<void>;
  acceptWorkItem: (workItemId: string, approved: boolean, note: string) => Promise<void>;
  uploadWorkItemDeliverable: (
    workItemId: string,
    params: { title?: string; summary?: string; content?: string; fileName?: string; fileBase64?: string }
  ) => Promise<Evidence | null>;
  runAiAcceptanceReview: (
    workItemId: string,
    params?: { deliverableTitle?: string; deliverableContent?: string; fileName?: string; fileBase64?: string }
  ) => Promise<{ report: DeliverableReviewReport; evidence: Evidence } | null>;
  recommendAssigneesForWorkItem: (workItemId: string, requiredSkills?: string[]) => Promise<AssigneeRecommendationResult | null>;
  recommendAssigneesByDraft: (params: {
    title: string;
    objective: string;
    requiredSkills?: string[];
    projectId?: string | null;
    estimatedEffortPoints?: number;
  }) => Promise<AssigneeRecommendationResult | null>;
  generateDynamicPlanForWorkItem: (workItemId: string) => Promise<DynamicPlanDraft | null>;

  createCustomRole: (input: { name: string; code: string; description?: string; dataScope: RoleDataScope; customDepartmentIds?: string[]; maxConfidentialityLevel?: ConfidentialityLevel; permissions: string[] }) => Promise<Role | null>;
  updateCustomRole: (roleId: string, patch: { name?: string; description?: string; dataScope?: RoleDataScope; customDepartmentIds?: string[]; maxConfidentialityLevel?: ConfidentialityLevel; permissions?: string[] }) => Promise<Role | null>;
  deleteCustomRole: (roleId: string) => Promise<boolean>;
  assignUserRole: (userId: string, roleId: string) => Promise<boolean>;
  assignUserRoles: (
    userId: string,
    roleIds: string[],
    roleGrants?: Array<{ roleId: string; expiresAt?: string | null; scopeDepartmentIds?: string[] }>
  ) => Promise<boolean>;
  updateStrategicGoals: (strategicGoals: Organization['strategicGoals']) => Promise<boolean>;
  updateUserProfile: (
    userId: string,
    patch: { title?: string; skills?: string[]; responsibilities?: string[]; weeklyCapacityPoints?: number; availableHoursPerWeek?: number }
  ) => Promise<boolean>;
  promoteCorrectionToRule: (sampleId: string, rule: Omit<AgentDistilledRule, 'id'>) => Promise<boolean>;
  toggleDistilledRuleStatus: (ruleId: string, nextStatus: AgentDistilledRule['status']) => Promise<boolean>;
  deleteDistilledRule: (ruleId: string) => Promise<boolean>;
  updateBridgePanelState: (patch: Partial<BridgePanelState>) => void;
  saveBridgePanelConfig: () => Promise<boolean>;
  updateDirectorySsoPanelState: (patch: Partial<DirectorySsoPanelState>) => void;
  saveDirectorySsoConfig: () => Promise<boolean>;
  applyDirectorySyncChanges: (payload: {
    providerId: string;
    providerName: string;
    changes: Array<{
      id: string;
      changeType: '新增成员' | '部门调动' | '新增部门' | '离职待停用';
      targetName: string;
      departmentName: string;
      detail: string;
      email?: string;
      title?: string;
    }>;
  }) => Promise<{
    ok: boolean;
    createdDepartments: string[];
    createdUsers: string[];
    movedUsers: string[];
    deactivatedUsers: string[];
    appliedIds: string[];
  } | null>;
  createDepartment: (payload: { name: string; code: string; parentDepartmentId?: string | null; managerId?: string; description?: string; capacityHoursPerWeek?: number }) => Promise<Department | null>;
  updateDepartment: (deptId: string, patch: { name?: string; code?: string; parentDepartmentId?: string | null; managerId?: string; description?: string; capacityHoursPerWeek?: number }) => Promise<Department | null>;
  deleteDepartment: (deptId: string) => Promise<boolean>;
  createUser: (payload: {
    name: string;
    email: string;
    title: string;
    departmentId: string;
    secondaryDepartmentIds?: string[];
    directManagerId?: string | null;
    employmentType?: EmploymentType;
    roleId: string;
    roleIds?: string[];
    roleGrants?: Array<{ roleId: string; expiresAt?: string | null; scopeDepartmentIds?: string[] }>;
    weeklyCapacityPoints?: number;
    availableHoursPerWeek?: number;
    skills?: string[];
    responsibilities?: string[];
    initialPassword?: string;
  }) => Promise<User | null>;
  updateUserOrg: (
    userId: string,
    patch: {
      name?: string;
      title?: string;
      departmentId?: string;
      secondaryDepartmentIds?: string[];
      directManagerId?: string | null;
      employmentType?: EmploymentType;
      roleId?: string;
      roleIds?: string[];
      roleGrants?: Array<{ roleId: string; expiresAt?: string | null; scopeDepartmentIds?: string[] }>;
      active?: boolean;
      cleanupDerivedAccess?: boolean;
    }
  ) => Promise<User | null>;
  deleteUser: (userId: string) => Promise<boolean>;
  verifyAuditIntegrity: () => Promise<AuditIntegrityStatus | null>;
  fetchProjectEligibleMembers: (projectId: string) => Promise<EligibleProjectMember[]>;
  addProjectMember: (projectId: string, userId: string, projectRole: ProjectMemberRole) => Promise<boolean>;
  removeProjectMember: (projectId: string, userId: string) => Promise<boolean>;

  startAgentExecution: (workItemId: string, agentId: string, customPlan?: DynamicPlanDraft) => Promise<Execution | null>;
  advanceExecutionStep: (executionId: string) => Promise<void>;
  approveExecutionStep: (executionId: string, stepId: string, approved: boolean, comment?: string) => Promise<void>;
  failExecutionStep: (executionId: string, reason: string) => Promise<void>;
  replanFailedExecution: (executionId: string) => Promise<void>;
  pauseExecution: (executionId: string, note?: string) => Promise<void>;
  resumeExecution: (executionId: string) => Promise<void>;
  retryExecution: (executionId: string) => Promise<void>;
  humanTakeoverExecution: (executionId: string, newHumanUserId: string, note: string) => Promise<void>;

  scanRisksAutomated: (autoRemind: boolean, connectorId?: string) => Promise<void>;
  handleRiskAction: (
    riskId: string,
    actionType: RiskAlert['actionsTaken'][number]['actionType'],
    payload: { note: string; newAssigneeId?: string; acceptanceCriteria?: string; connectorId?: string }
  ) => Promise<void>;

  triggerConnectorSync: (sourceId: string) => Promise<void>;
  createConnector: (payload: {
    name: string;
    vendor: string;
    protocol: ConnectorProtocol;
    endpoint: string;
    integrationMode?: string;
    syncIntervalMinutes?: number;
    supportsWriteback?: boolean;
    domainSyncPolicies?: ConnectorDomainSyncPolicies;
  }) => Promise<Source | null>;
  updateConnectorConfig: (sourceId: string, patch: Partial<Source>) => Promise<void>;
  deleteConnector: (sourceId: string) => Promise<boolean>;
  testConnectorMapping: (sourceId: string, payload: Record<string, unknown>, rules?: FieldMapping[]) => Promise<{
    success: boolean;
    mapped: Record<string, unknown>;
    errors: string[];
    warnings: string[];
    appliedRuleCount: number;
  } | null>;
  ingestConnectorWebhook: (connectorCode: string, payload: Record<string, unknown>) => Promise<void>;
  saveWorkflow: (wf: Omit<WorkflowDefinition, 'id' | 'version' | 'updatedAt'> & { id?: string }) => Promise<WorkflowDefinition | null>;
  publishWorkflow: (workflowId: string) => Promise<void>;
  pauseWorkflow: (workflowId: string) => Promise<void>;
  resumeWorkflow: (workflowId: string) => Promise<void>;
  runWorkflow: (workflowId: string, inputPayload: Record<string, unknown>, simulateTargetFailure?: boolean) => Promise<WorkflowRun | null>;
  decideWorkflowApproval: (runId: string, approved: boolean, comment?: string) => Promise<WorkflowRun | null>;

  generatePersonalSummaryWithAI: (userId?: string, includeDemo?: boolean) => Promise<PersonalSummaryReport | null>;
  deployDemoPack: (packId?: DemoPackId, mode?: DemoPackDeployMode) => Promise<DemoPackDeployResult | null>;
  resetDemoData: () => Promise<void>;
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const EMPTY_ORGANIZATION: Organization = { id: '', name: '', code: '', industry: '', strategicGoals: [] };

const INITIAL_DISTILLED_RULES: AgentDistilledRule[] = [
  {
    id: 'RULE-001',
    title: '性能与压测类交付物量化指标硬校验',
    targetAgent: '交付物 AI 验收辅审引擎',
    condition: '验收标准含「压测 / 并发 / 响应时间」',
    action: '缺少并发数、错误率或 P99 延迟任一指标时，结论强制降级为「需补充材料」',
    confidence: 96,
    hitCount: 19,
    status: '已发布生效',
    version: 'v1.2',
  },
  {
    id: 'RULE-002',
    title: '高风险写回 ERP 动作双人复核边界',
    targetAgent: '主控智能体 · 执行步骤调度器',
    condition: '执行步骤调用 SAP / 用友 / 金蝶 状态写回工具且涉及金额字段',
    action: '自动插入「人工审批卡点」节点，严禁 Agent 静默自动执行',
    confidence: 99,
    hitCount: 34,
    status: '已发布生效',
    version: 'v1.1',
  },
  {
    id: 'RULE-003',
    title: '跨部门依赖阻塞 24 小时自动升级策略',
    targetAgent: '风控巡检与自动催办 Agent',
    condition: 'P0/P1 任务处于「阻塞」状态超过 24 小时且催办未响应',
    action: '自动抄送关联部门负责人并生成风险升级简报',
    confidence: 91,
    hitCount: 12,
    status: '待人工审核',
    version: 'v1.3-rc',
  },
];

const INITIAL_BRIDGE_PANEL_STATE: BridgePanelState = {
  jdbcDriver: 'sqlserver',
  jdbcHost: '10.20.4.18:1433/Kingdee_EAS_Prod',
  jdbcSql:
    'SELECT TOP 20 fnumber AS doc_no, fmodule AS system_mod, fcreator AS owner_name, famount AS amount_masked, fmodifytime AS updated_at FROM t_ar_reconcile WHERE fmodifytime > :last_cursor ORDER BY fmodifytime ASC',
  storageEngine: 'sqlite',
  pgHost: 'pg-ha-cluster.xinghai.internal:5432',
  pgDatabase: 'haflow_enterprise_prod',
  pgPoolSize: '32',
  pgReadReplica: true,
  embeddingModel: 'text-embedding-004 (768d)',
  rpaExtractedDelta: {},
  rpaLastRunAt: {},
};

const INITIAL_DIRECTORY_SSO_STATE: DirectorySsoPanelState = {
  selectedProviderId: 'wecom',
  providerEnabled: { wecom: true, dingtalk: false, feishu: false },
  providerFrequency: { wecom: '15m', dingtalk: '1h', feishu: 'daily' },
  providerScope: { wecom: 'all', dingtalk: 'all', feishu: 'selected' },
  providerConflict: { wecom: 'keep_local_role', dingtalk: 'keep_local_role', feishu: 'keep_local_role' },
  providerAutoDisable: { wecom: true, dingtalk: true, feishu: false },
  appliedDiffIds: [],
  ssoProtocol: 'oidc',
  ssoEnabled: true,
  forceSsoOnly: false,
  jitProvisioning: true,
  oidcIssuer: 'https://sso.xinghai.cn/oidc/v1',
  oidcClientId: 'haflow-enterprise-hub',
  samlEntityId: 'urn:xinghai:idp:adfs:prod',
  samlSsoUrl: 'https://adfs.xinghai.cn/adfs/ls/saml2',
  defaultRoleId: 'role-member',
};

let sessionEpoch = 0;
let inFlightBootstrap: { epoch: number; token: string | null; promise: Promise<void> } | null = null;
let trailingBootstrap: { epoch: number; token: string | null; promise: Promise<void> } | null = null;
let lastAppliedBootstrapRef: BootstrapPayload | null = null;

function readInitialWorkspaceMode(): WorkspaceMode {
  try {
    const saved = window.localStorage.getItem('haflow_workspace_mode');
    if (saved === 'full' || saved === 'executive') return saved;
  } catch { /* ignore */ }
  return 'executive';
}

function createClearedSessionState(defaultModule: NavModule = 'dashboard') {
  return {
    activeModule: defaultModule,
    navHistory: [] as NavHistoryEntry[],
    viewportMode: 'pc' as ViewportMode,
    workspaceMode: readInitialWorkspaceMode(),
    isAuthenticated: false,
    currentUserId: '',
    currentRole: null as Role | null,
    permissions: [] as string[],
    rbacMatrix: [] as RoleMatrixEntry[],
    allPermissionActions: [] as string[],
    auditIntegrity: null as AuditIntegrityStatus | null,
    isBootstrapping: false,
    busyAction: null as string | null,
    llmStatus: null as LLMStatusInfo | null,
    selectedWorkItemId: null as string | null,
    selectedProjectId: null as string | null,
    projectsWorkspaceView: 'overview' as 'overview' | 'tasks' | 'kanban' | 'timeline',
    selectedSignalId: null as string | null,
    selectedDiscoveryId: null as string | null,
    selectedRiskId: null as string | null,
    selectedExecutionId: null as string | null,
    dashboardIncludeDemo: false,
    dashboardDemoToggledByUser: false,
    lastDemoPackDeploy: null as DemoPackDeployResult | null,
    workItemFilterDeptId: null as string | null,
    workItemFilterOwnerId: null as string | null,
    workItemFilterProjectId: null as string | null,
    approvalAgentBucket: 'all' as 'all' | PersonalApprovalDecision,
    approvalAgentTab: 'triage' as 'triage' | 'rules',
    approvalAgentJumpSeq: 0,
    pendingGoalPrompt: null as string | null,
    toastMessage: null as AppState['toastMessage'],
    organization: EMPTY_ORGANIZATION,
    departments: [] as Department[],
    roles: [] as Role[],
    users: [] as User[],
    agents: [] as Agent[],
    sources: [] as Source[],
    signals: [] as Signal[],
    workItems: [] as WorkItem[],
    projects: [] as Project[],
    projectMembers: [] as ProjectMember[],
    dependencies: [] as TaskDependency[],
    executions: [] as Execution[],
    evidence: [] as Evidence[],
    approvals: [] as Approval[],
    events: [] as AuditEvent[],
    metricDefinitions: [] as MetricDefinition[],
    discoveries: [] as WorkDiscovery[],
    riskAlerts: [] as RiskAlert[],
    workflows: [] as WorkflowDefinition[],
    workflowRuns: [] as WorkflowRun[],
    transactions: [] as TransactionRecord[],
    personalSummaries: {} as Record<string, PersonalSummaryReport>,
    agentDistilledRules: INITIAL_DISTILLED_RULES.map((r) => ({ ...r })),
    promotedCorrectionIds: ['CORR-203'] as string[],
    bridgePanelState: { ...INITIAL_BRIDGE_PANEL_STATE, rpaExtractedDelta: {}, rpaLastRunAt: {} },
    directorySsoPanelState: {
      ...INITIAL_DIRECTORY_SSO_STATE,
      providerEnabled: { ...INITIAL_DIRECTORY_SSO_STATE.providerEnabled },
      providerFrequency: { ...INITIAL_DIRECTORY_SSO_STATE.providerFrequency },
      providerScope: { ...INITIAL_DIRECTORY_SSO_STATE.providerScope },
      providerConflict: { ...INITIAL_DIRECTORY_SSO_STATE.providerConflict },
      providerAutoDisable: { ...INITIAL_DIRECTORY_SSO_STATE.providerAutoDisable },
      appliedDiffIds: [],
    },
  };
}

export const useAppStore = create<AppState>()((set, get) => {
  const notifyErr = (err: unknown) => {
    if (!isSessionUnauthorizedError(err) && get().isAuthenticated) get().showToast(errText(err), 'warning');
  };
  const notifyOk = (text: string, tone: ToastTone = 'success') => {
    if (get().isAuthenticated) get().showToast(text, tone);
  };
  const clearBusy = (key?: string) => {
    if (key && get().busyAction === key) set({ busyAction: null });
  };

  async function runMut<T, R = T>(opts: {
    key?: string;
    path: string;
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: unknown;
    refresh?: boolean;
    fallback: R;
    map?: (res: T) => R;
    toast?: string | ((res: T) => { text: string; tone?: ToastTone } | string | null);
    tone?: ToastTone;
    after?: (res: T, epoch: number) => void;
  }): Promise<R> {
    const epoch = sessionEpoch;
    if (opts.key) set({ busyAction: opts.key });
    try {
      const res = await apiRequest<T>(opts.path, {
        method: opts.method ?? 'POST',
        ...(opts.body !== undefined ? { body: opts.body } : {}),
      });
      if (opts.refresh !== false) await get().refreshBootstrap();
      if (opts.after && epoch === sessionEpoch && get().isAuthenticated) opts.after(res, epoch);
      if (opts.toast) {
        const msg = typeof opts.toast === 'function' ? opts.toast(res) : opts.toast;
        if (typeof msg === 'string') notifyOk(msg, opts.tone ?? 'success');
        else if (msg) notifyOk(msg.text, msg.tone ?? 'success');
      }
      return opts.map ? opts.map(res) : (res as unknown as R);
    } catch (err) {
      notifyErr(err);
      return opts.fallback;
    } finally {
      clearBusy(opts.key);
    }
  }

  async function completeAuthFlow(
    actionKey: string,
    path: string,
    body: Record<string, unknown>,
    buildWelcome: (res: { user: User; role: Role; passwordMigrated?: boolean }) => string
  ): Promise<boolean> {
    const loginEpoch = ++sessionEpoch;
    set({ busyAction: actionKey, authError: null });
    try {
      const loginRes = await apiRequest<{
        token: string;
        user: User;
        role: Role;
        permissions: string[];
        passwordMigrated?: boolean;
      }>(path, { method: 'POST', body });
      if (loginEpoch !== sessionEpoch) return false;
      setMemoryAuthToken(loginRes.token);
      set({ currentUserId: loginRes.user.id, currentRole: loginRes.role, permissions: loginRes.permissions });
      await get().refreshBootstrap();
      if (loginEpoch !== sessionEpoch || getMemoryAuthToken() !== loginRes.token) return false;
      const caps = get().capabilities;
      const targetDefaultModule = isNavModuleEnabled(caps.enabledPacks, get().activeModule)
        ? get().activeModule
        : caps.defaultModule;
      set({
        isAuthenticated: true,
        authError: null,
        activeModule: targetDefaultModule,
        toastMessage: { id: Date.now(), text: buildWelcome(loginRes), tone: 'success' },
      });
      return true;
    } catch (err) {
      if (loginEpoch === sessionEpoch) {
        sessionEpoch += 1;
        setMemoryAuthToken(null);
        set({ ...createClearedSessionState(get().capabilities.defaultModule), authError: errText(err) });
      }
      return false;
    } finally {
      clearBusy(actionKey);
    }
  }

  return {
    ...createClearedSessionState(),
    capabilities: FULL_CAPABILITIES_DEFAULT,
    authStatus: null,
    authError: null,
    isBootstrapping: true,

    checkAuthStatus: async () => {
      const checkEpoch = ++sessionEpoch;
      const shouldRestoreSession = !get().isAuthenticated;
      try {
        const statusPromise = apiRequest<AuthRuntimeStatus>('/auth/status');
        const capsPromise = apiRequest<SystemCapabilitiesPayload>('/system/capabilities').catch(() => null);
        const sessionPromise = shouldRestoreSession
          ? apiRequest<
              { authenticated: false } | { authenticated: true; token: string; user: User; role: Role; permissions: string[] }
            >('/auth/session').catch(() => null)
          : Promise.resolve(null);

        const [status, capsRes, sessionRes] = await Promise.all([statusPromise, capsPromise, sessionPromise]);
        if (checkEpoch !== sessionEpoch) return;
        const nextCaps = capsRes && Array.isArray(capsRes.enabledPacks) ? capsRes : get().capabilities;
        set((state) => ({
          authStatus: status,
          capabilities: nextCaps,
          activeModule: isNavModuleEnabled(nextCaps.enabledPacks, state.activeModule)
            ? state.activeModule
            : nextCaps.defaultModule,
        }));
        if (shouldRestoreSession && sessionRes && sessionRes.authenticated && sessionRes.token && sessionRes.user && sessionRes.role) {
          const restoredToken = sessionRes.token;
          try {
            set({ busyAction: 'auth:login' });
            setMemoryAuthToken(restoredToken);
            set({ currentUserId: sessionRes.user.id, currentRole: sessionRes.role, permissions: sessionRes.permissions });
            await get().refreshBootstrap();
            if (checkEpoch !== sessionEpoch || getMemoryAuthToken() !== restoredToken) return;
            set({ isAuthenticated: true, authError: null });
          } catch {
            if (checkEpoch === sessionEpoch && getMemoryAuthToken() === restoredToken) {
              setMemoryAuthToken(null);
              set({ currentUserId: '', currentRole: null, permissions: [], isAuthenticated: false });
            }
          } finally {
            clearBusy('auth:login');
          }
        }
      } catch (err) {
        set({ authError: `无法连接认证服务：${errText(err)}` });
      } finally {
        set({ isBootstrapping: false });
      }
    },

    loginWithPassword: (identifier, password) =>
      completeAuthFlow('auth:login', '/auth/login', { identifier, password }, (r) =>
        r.passwordMigrated
          ? `欢迎回来，${r.user.name}。您的密码已自动升级为独立随机盐安全哈希。`
          : `欢迎回来，${r.user.name}（${r.role.name}）`
      ),

    requestWeComOAuthUrl: async () => {
      try {
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        const res = await apiRequest<{ url: string; embedUrl: string; callbackUrl: string; pollToken: string }>(
          `/auth/wecom/url${origin ? `?openerOrigin=${encodeURIComponent(origin)}` : ''}`
        );
        return { ok: true, url: res.url, embedUrl: res.embedUrl || res.url, callbackUrl: res.callbackUrl, pollToken: res.pollToken };
      } catch (err) {
        return { ok: false, error: errText(err) };
      }
    },

    completeWeComCallbackCode: async (code, state) => {
      try {
        const res = await apiRequest<{ ok: true; exchangeCode: string; userName: string }>('/auth/wecom/complete', {
          method: 'POST',
          body: { code, state },
        });
        return { ok: true, exchangeCode: res.exchangeCode, userName: res.userName };
      } catch (err) {
        return { ok: false, error: errText(err) };
      }
    },

    pollWeComOAuthResult: async (pollToken) => {
      try {
        return await apiRequest(`/auth/wecom/poll?pollToken=${encodeURIComponent(pollToken)}`);
      } catch {
        return { status: 'pending' as const };
      }
    },

    completeWeComOAuthExchange: (exchangeCode) =>
      completeAuthFlow('auth:wecom', '/auth/wecom/exchange', { exchangeCode }, (r) =>
        `企业微信扫码认证成功，欢迎回来，${r.user.name}（${r.role.name}）`
      ),

    logout: async () => {
      sessionEpoch += 1;
      lastAppliedBootstrapRef = null;
      const tokenToRevoke = getMemoryAuthToken();
      setMemoryAuthToken(null);
      set({ ...createClearedSessionState(get().capabilities.defaultModule), authError: null });
      if (tokenToRevoke) {
        try {
          await apiRequest('/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${tokenToRevoke}` } });
        } catch { /* ignore */ }
      }
      await get().checkAuthStatus();
    },

    handleUnauthorized: (message) => {
      sessionEpoch += 1;
      lastAppliedBootstrapRef = null;
      setMemoryAuthToken(null);
      const nextError = message || '服务端会话已失效或超时，请重新登录';
      set((state) => ({
        ...createClearedSessionState(state.capabilities.defaultModule),
        authError: !state.isAuthenticated && state.authError ? state.authError : nextError,
      }));
      if (!get().authStatus) void get().checkAuthStatus();
    },

    changePassword: async (currentPassword, newPassword) => {
      const key = 'auth:change-password';
      set({ busyAction: key });
      try {
        await apiRequest('/auth/change-password', { method: 'POST', body: { currentPassword, newPassword } });
        notifyOk('密码已更新，其余历史会话已自动失效', 'success');
        return { ok: true };
      } catch (err) {
        return { ok: false, error: errText(err) };
      } finally {
        clearBusy(key);
      }
    },

    claimProductionAdmin: async (newPassword) => {
      const key = 'auth:claim-admin';
      set({ busyAction: key, authError: null });
      try {
        const res = await apiRequest<{ ok: boolean; adminEmail: string }>('/auth/claim-admin', {
          method: 'POST',
          body: { newPassword },
        });
        await get().checkAuthStatus();
        return { ok: true, adminEmail: res.adminEmail };
      } catch (err) {
        return { ok: false, error: errText(err) };
      } finally {
        clearBusy(key);
      }
    },

    refreshBootstrap: async () => {
      const epochAtStart = sessionEpoch;
      const tokenAtStart = getMemoryAuthToken();

      const executeFetch = (): Promise<void> => {
        const run = (async () => {
          const data = await apiRequest<BootstrapPayload>('/bootstrap');
          if (epochAtStart !== sessionEpoch || !getMemoryAuthToken() || getMemoryAuthToken() !== tokenAtStart) return;
          if (data === lastAppliedBootstrapRef) return;
          lastAppliedBootstrapRef = data;
          set((state) => {
            const liveWorkCount = data.workItems.filter((w) => w.dataOrigin !== 'seed_demo').length;
            const allowPreview = Boolean(state.authStatus?.allowTestAccounts);
            const autoIncludeDemo = !state.dashboardDemoToggledByUser
              ? allowPreview && liveWorkCount === 0
              : state.dashboardIncludeDemo;
            const nextCaps = data.capabilities && Array.isArray(data.capabilities.enabledPacks)
              ? data.capabilities
              : state.capabilities;
            const nextActiveModule = isNavModuleEnabled(nextCaps.enabledPacks, state.activeModule)
              ? state.activeModule
              : nextCaps.defaultModule;
            return {
              capabilities: nextCaps,
              activeModule: nextActiveModule,
              organization: data.organization,
              departments: data.departments,
              roles: data.roles,
              users: data.users,
              agents: data.agents,
              sources: data.sources,
              signals: data.signals,
              workItems: data.workItems,
              projects: data.projects,
              projectMembers: data.projectMembers || [],
              dependencies: data.dependencies,
              executions: data.executions,
              evidence: data.evidence,
              approvals: data.approvals,
              events: data.events,
              metricDefinitions: data.metricDefinitions,
              discoveries: data.discoveries,
              riskAlerts: data.riskAlerts,
              workflows: data.workflows,
              workflowRuns: data.workflowRuns,
              transactions: data.transactions,
              agentDistilledRules:
                Array.isArray(data.agentDistilledRules) && data.agentDistilledRules.length > 0
                  ? data.agentDistilledRules
                  : data.agentDistilledRules ?? state.agentDistilledRules,
              promotedCorrectionIds: Array.isArray(data.agentDistilledRules)
                ? data.agentDistilledRules.map((r) => r.sourceSampleId).filter((id): id is string => Boolean(id))
                : state.promotedCorrectionIds,
              bridgePanelState: data.bridgePanelConfig
                ? { ...INITIAL_BRIDGE_PANEL_STATE, ...data.bridgePanelConfig }
                : state.bridgePanelState,
              directorySsoPanelState: data.directorySsoConfig
                ? { ...INITIAL_DIRECTORY_SSO_STATE, ...data.directorySsoConfig }
                : state.directorySsoPanelState,
              llmStatus: data.llmStatus,
              auditIntegrity: data.auditIntegrity ?? null,
              currentUserId: data.currentUser.id,
              currentRole: data.currentRole,
              permissions: data.permissions,
              rbacMatrix: data.rbacMatrix || [],
              allPermissionActions: data.allPermissionActions || [],
              dashboardIncludeDemo: autoIncludeDemo,
              selectedSignalId:
                state.selectedSignalId && data.signals.some((s) => s.id === state.selectedSignalId)
                  ? state.selectedSignalId
                  : data.signals[0]?.id || null,
              selectedDiscoveryId:
                state.selectedDiscoveryId && data.discoveries.some((d) => d.id === state.selectedDiscoveryId)
                  ? state.selectedDiscoveryId
                  : data.discoveries[0]?.id || null,
              selectedRiskId:
                state.selectedRiskId && data.riskAlerts.some((r) => r.id === state.selectedRiskId)
                  ? state.selectedRiskId
                  : data.riskAlerts[0]?.id || null,
            };
          });
        })().finally(() => {
          if (inFlightBootstrap?.promise === run) inFlightBootstrap = null;
        });

        inFlightBootstrap = { epoch: epochAtStart, token: tokenAtStart, promise: run };
        return run;
      };

      // Single-flight + trailing refresh (I3 Happens-Before)
      if (inFlightBootstrap && inFlightBootstrap.epoch === epochAtStart && inFlightBootstrap.token === tokenAtStart) {
        if (trailingBootstrap && trailingBootstrap.epoch === epochAtStart && trailingBootstrap.token === tokenAtStart) {
          return trailingBootstrap.promise;
        }
        const leader = inFlightBootstrap.promise;
        const trailingPromise = leader.catch(() => {}).then(() => {
          if (trailingBootstrap?.promise === trailingPromise) trailingBootstrap = null;
          if (epochAtStart !== sessionEpoch || !getMemoryAuthToken() || getMemoryAuthToken() !== tokenAtStart) return;
          return executeFetch();
        });
        trailingBootstrap = { epoch: epochAtStart, token: tokenAtStart, promise: trailingPromise };
        return trailingPromise;
      }
      return executeFetch();
    },

    setViewportMode: (mode) => set({ viewportMode: mode }),
    setWorkspaceMode: (mode) => {
      const state = get();
      const core: NavModule[] = ['dashboard', 'approvalagent', 'inbox', 'workitems', 'projects'];
      const keep = mode !== 'executive' || core.includes(state.activeModule);
      const nextModuleRaw = keep
        ? state.activeModule
        : isNavModuleEnabled(state.capabilities.enabledPacks, 'dashboard')
          ? 'dashboard'
          : state.capabilities.defaultModule;
      const nextModule = isNavModuleEnabled(state.capabilities.enabledPacks, nextModuleRaw)
        ? nextModuleRaw
        : state.capabilities.defaultModule;
      const commit = () => {
        try { window.localStorage.setItem('haflow_workspace_mode', mode); } catch { /* ignore */ }
        set({ workspaceMode: mode, activeModule: nextModule });
      };
      if (nextModule !== state.activeModule && hasActiveUnsavedChanges()) {
        requestGuardedNavigation(commit, '切换工作模式');
        return;
      }
      commit();
    },
    setDashboardIncludeDemo: (includeDemo) => set({ dashboardIncludeDemo: includeDemo, dashboardDemoToggledByUser: true }),

    navigate: (module, opts) => {
      const cur = get();
      const isUnifiedPm = module === 'projects' || module === 'workitems';
      const candidateModule: NavModule = isUnifiedPm ? 'projects' : module;
      const resolvedModule: NavModule = isNavModuleEnabled(cur.capabilities.enabledPacks, candidateModule)
        ? candidateModule
        : cur.capabilities.defaultModule;
      const commit = () =>
        set((s) => {
          const isUnified = module === 'projects' || module === 'workitems';
          const cand: NavModule = isUnified ? 'projects' : module;
          const resMod: NavModule = isNavModuleEnabled(s.capabilities.enabledPacks, cand)
            ? cand
            : s.capabilities.defaultModule;
          const nextProjectId =
            opts && 'projectId' in opts
              ? opts.projectId ?? null
              : module === 'projects' && !opts?.workItemId
                ? null
                : isUnified
                  ? s.selectedProjectId
                  : null;
          const nextWorkItemId =
            opts && 'workItemId' in opts
              ? opts.workItemId ?? null
              : isUnified && module === 'workitems'
                ? s.selectedWorkItemId
                : null;
          const nextView = opts?.projectsView
            ? opts.projectsView
            : module === 'workitems'
              ? 'tasks'
              : s.projectsWorkspaceView;
          const moduleChanged = s.activeModule !== resMod;
          const projectChanged = s.selectedProjectId !== nextProjectId;
          let nextHistory = moduleChanged
            ? s.navHistory.filter((entry) => !(entry.kind === 'subview' && entry.module === s.activeModule))
            : s.navHistory;
          if (moduleChanged || projectChanged) {
            const prevEntry: NavHistoryEntry = {
              kind: 'module',
              module: s.activeModule,
              selectedProjectId: s.selectedProjectId,
              selectedWorkItemId: s.selectedWorkItemId,
              projectsWorkspaceView: s.projectsWorkspaceView,
            };
            const top = nextHistory[nextHistory.length - 1];
            const isDup =
              top &&
              top.kind === 'module' &&
              top.module === prevEntry.module &&
              top.selectedProjectId === prevEntry.selectedProjectId &&
              top.selectedWorkItemId === prevEntry.selectedWorkItemId;
            if (!isDup) {
              nextHistory = [...nextHistory.slice(-24), prevEntry];
            }
          }
          return {
            activeModule: resMod,
            navHistory: nextHistory,
            selectedWorkItemId: nextWorkItemId,
            selectedProjectId: nextProjectId,
            projectsWorkspaceView: nextView,
            selectedSignalId: opts && 'signalId' in opts ? opts.signalId ?? null : s.selectedSignalId,
            selectedDiscoveryId: opts && 'discoveryId' in opts ? opts.discoveryId ?? null : s.selectedDiscoveryId,
            selectedRiskId: opts && 'riskId' in opts ? opts.riskId ?? null : s.selectedRiskId,
            selectedExecutionId: opts && 'executionId' in opts ? opts.executionId ?? null : s.selectedExecutionId,
            workItemFilterDeptId: opts && 'filterDeptId' in opts ? opts.filterDeptId ?? null : isUnified ? s.workItemFilterDeptId : null,
            workItemFilterOwnerId: opts && 'filterOwnerId' in opts ? opts.filterOwnerId ?? null : isUnified ? s.workItemFilterOwnerId : null,
            workItemFilterProjectId: opts && 'filterProjectId' in opts ? opts.filterProjectId ?? null : isUnified ? s.workItemFilterProjectId : null,
            approvalAgentBucket: opts && opts.approvalBucket ? opts.approvalBucket : s.approvalAgentBucket,
            approvalAgentTab: opts && opts.approvalTab ? opts.approvalTab : s.approvalAgentTab,
            approvalAgentJumpSeq: opts && (opts.approvalBucket || opts.approvalTab) ? s.approvalAgentJumpSeq + 1 : s.approvalAgentJumpSeq,
          };
        });
      if (resolvedModule !== cur.activeModule && hasActiveUnsavedChanges()) {
        requestGuardedNavigation(commit, '切换系统模块');
        return;
      }
      commit();
    },

    goBack: () => {
      const state = get();
      if (state.navHistory.length === 0) return;
      const commit = () => {
        const cur = get();
        if (cur.navHistory.length === 0) return;
        const target = cur.navHistory[cur.navHistory.length - 1];
        const nextHistory = cur.navHistory.slice(0, -1);
        if (target.kind === 'subview' && target.restore) {
          set({ navHistory: nextHistory });
          target.restore();
          return;
        }
        const resolvedModule: NavModule = isNavModuleEnabled(cur.capabilities.enabledPacks, target.module)
          ? target.module
          : cur.capabilities.defaultModule;
        set({
          activeModule: resolvedModule,
          navHistory: nextHistory,
          selectedProjectId: target.selectedProjectId,
          selectedWorkItemId: target.selectedWorkItemId,
          projectsWorkspaceView: target.projectsWorkspaceView,
        });
      };
      if (hasActiveUnsavedChanges()) {
        requestGuardedNavigation(commit, '返回上一页面');
        return;
      }
      commit();
    },

    pushSubViewBack: (module, label, restore) =>
      set((s) => {
        const top = s.navHistory[s.navHistory.length - 1];
        if (top && top.kind === 'subview' && top.module === module && top.label === label) {
          return {
            navHistory: [...s.navHistory.slice(0, -1), { ...top, restore }],
          };
        }
        return {
          navHistory: [
            ...s.navHistory.slice(-24),
            {
              kind: 'subview',
              module,
              label,
              selectedProjectId: s.selectedProjectId,
              selectedWorkItemId: s.selectedWorkItemId,
              projectsWorkspaceView: s.projectsWorkspaceView,
              restore,
            },
          ],
        };
      }),

    clearSubViewBack: (module) =>
      set((s) => {
        if (!s.navHistory.some((e) => e.kind === 'subview' && e.module === module)) return s;
        return {
          navHistory: s.navHistory.filter((e) => !(e.kind === 'subview' && e.module === module)),
        };
      }),

    setProjectsWorkspaceView: (view) => set({ projectsWorkspaceView: view, selectedProjectId: null }),
    selectProject: (projectId) =>
      set((s) => {
        if (projectId && projectId !== s.selectedProjectId && s.selectedProjectId === null) {
          const prevEntry: NavHistoryEntry = {
            kind: 'module',
            module: s.activeModule,
            selectedProjectId: null,
            selectedWorkItemId: s.selectedWorkItemId,
            projectsWorkspaceView: s.projectsWorkspaceView,
          };
          return {
            selectedProjectId: projectId,
            navHistory: [...s.navHistory.slice(-24), prevEntry],
          };
        }
        return { selectedProjectId: projectId };
      }),
    selectWorkItem: (workItemId) => set({ selectedWorkItemId: workItemId }),
    setPendingGoalPrompt: (prompt) => set({ pendingGoalPrompt: prompt }),
    clearWorkItemFilters: () => set({ workItemFilterDeptId: null, workItemFilterOwnerId: null, workItemFilterProjectId: null }),
    showToast: (text, tone = 'info') => set({ toastMessage: { id: Date.now(), text, tone } }),
    clearToast: () => set({ toastMessage: null }),

    // ---- Signals ----
    parseDocumentFile: (fileName, fileBase64) =>
      runMut<ParsedDocumentClientResult, ParsedDocumentClientResult | null>({
        key: 'parse-document', path: '/documents/parse', body: { fileName, fileBase64 }, refresh: false, fallback: null,
        toast: (p) => `已解析 ${p.fileName}（${p.format.toUpperCase()}，共提取 ${p.text.length} 字${p.pageCount ? ` / ${p.pageCount} 页` : ''}）`,
      }),

    runAiAnalysisOnSignal: (signalId) =>
      runMut<unknown, void>({ key: `analyze:${signalId}`, path: `/signals/${signalId}/analyze`, fallback: undefined, toast: `已完成 ${signalId} 的真实 AI 解析与严格七要素提取` }),

    uploadMeetingMinutes: (params) =>
      runMut<{ signal: Signal }, Signal | null>({
        key: 'upload-minutes', path: '/signals/upload-minutes', body: params, fallback: null,
        map: (r) => r.signal,
        after: (r) => set({ selectedSignalId: r.signal.id }),
        toast: (r) => (params.autoAnalyze ? `会议纪要已上传并由现场信息采集 Skill 完成 AI 解析 (${r.signal.id})` : `会议纪要已入库收件箱 (${r.signal.id})`),
      }),

    convertSignalToWorkItem: (signalId, draft, projectId, allowPendingConfirmation) =>
      runMut<{ workItem: WorkItem; pendingConfirmation?: boolean }, WorkItem | null>({
        path: `/signals/${signalId}/convert`,
        body: { draft, projectId, allowPendingConfirmation: Boolean(allowPendingConfirmation) },
        fallback: null,
        map: (r) => r.workItem,
        toast: (r) => ({
          text: r.pendingConfirmation
            ? `七要素尚不完整，已暂存为「待确认」任务 ${r.workItem.id}（未自动填充缺失项）`
            : `严格七要素核验通过，已创建正式任务 ${r.workItem.id}`,
          tone: r.pendingConfirmation ? 'info' : 'success',
        }),
      }),

    batchConvertSignalToWorkItems: (signalId, items) =>
      runMut({
        key: `batch-convert:${signalId}`, path: `/signals/${signalId}/convert-batch`, body: { items }, fallback: null,
        toast: (r: { created: WorkItem[]; formalCount: number; pendingCount: number; skipped: unknown[] }) =>
          `批量生成 ${r.created.length} 条任务并已关联至同一次会议（正式任务 ${r.formalCount} 条${r.pendingCount > 0 ? `，待确认暂存 ${r.pendingCount} 条` : ''}${r.skipped.length > 0 ? `，跳过 ${r.skipped.length} 条` : ''}）`,
      }),

    linkSignalToWorkItem: (signalId, workItemId) =>
      runMut<unknown, void>({ path: `/signals/${signalId}/link-workitem`, body: { workItemId }, fallback: undefined, toast: `已将 ${signalId} 关联至任务 ${workItemId}` }),

    linkSignalToProject: (signalId, projectId) =>
      runMut<unknown, void>({ path: `/signals/${signalId}/link-project`, body: { projectId }, fallback: undefined, toast: `已将信号关联至项目 ${projectId}` }),

    mergeDuplicateSignal: (signalId, targetSignalId) =>
      runMut<unknown, void>({ path: `/signals/${signalId}/merge`, body: { targetSignalId }, fallback: undefined, toast: `已合并重复信号至 ${targetSignalId}` }),

    ignoreSignal: (signalId, reason) =>
      runMut<unknown, void>({ path: `/signals/${signalId}/ignore`, body: { reason }, fallback: undefined, toast: `已将 ${signalId} 标记为无需处理`, tone: 'info' }),

    transferSignalToHuman: (signalId, reviewerId, note) =>
      runMut<unknown, void>({ path: `/signals/${signalId}/transfer`, body: { reviewerId, note }, fallback: undefined, toast: '已转交指定人员进行人工判断', tone: 'info' }),

    submitManualSignal: (title, content, _priority, sourceSystem = '人工提交') =>
      runMut<Signal, void>({
        path: '/signals/ingest', body: { title, rawContent: content, sourceSystem }, fallback: undefined,
        map: () => undefined,
        after: (sig) => set({ selectedSignalId: sig.id }),
        toast: (sig) => `新信号 ${sig.id} 已持久化进入收件箱`,
      }),

    // ---- Discoveries ----
    synthesizeDiscoveriesWithAI: () =>
      runMut<{ created: WorkDiscovery[]; rejectedHallucinations?: Array<{ title: string; reason: string }> }, void>({
        key: 'synthesize-discoveries', path: '/discoveries/synthesize', fallback: undefined,
        map: () => undefined,
        after: (res) => { if (res.created[0]) set({ selectedDiscoveryId: res.created[0].id }); },
        toast: (res) => {
          const rej = res.rejectedHallucinations?.length || 0;
          const suffix = rej > 0 ? `（已拦截 ${rej} 条无事实依据建议）` : '';
          return res.created.length > 0
            ? `全局调度主 Agent 基于库内真实数据新发现 ${res.created.length} 条建议${suffix}`
            : `已完成库内信号、任务与依赖分析，暂无新增未覆盖发现${suffix}`;
        },
      }),

    approveDiscoveryCreateProject: (discoveryId, customProject, allowPendingConfirmation) =>
      runMut<{ project: Project; workItems: WorkItem[] }, Project | null>({
        path: `/discoveries/${discoveryId}/approve-project`,
        body: { customProject, allowPendingConfirmation: Boolean(allowPendingConfirmation) },
        fallback: null,
        map: (r) => r.project,
        toast: (r) => `已批准立项 ${r.project.id} 并生成 ${r.workItems.length} 项子任务`,
      }),

    approveDiscoveryCreateTask: (discoveryId, draft, allowPendingConfirmation) =>
      runMut<WorkItem, WorkItem | null>({
        path: `/discoveries/${discoveryId}/approve-task`,
        body: { draft, allowPendingConfirmation: Boolean(allowPendingConfirmation) },
        fallback: null,
        toast: (wi) => `已人工审批创建任务 ${wi.id}（状态：${wi.status}）`,
      }),

    approveDiscoveryLinkExisting: (discoveryId, targetWorkItemId, note) =>
      runMut<unknown, void>({
        path: `/discoveries/${discoveryId}/link-existing`, body: { workItemId: targetWorkItemId, note }, fallback: undefined,
        toast: `已审批将发现 ${discoveryId} 关联至任务 ${targetWorkItemId} 并归档证据`,
      }),

    ignoreDiscovery: (discoveryId, reason) =>
      runMut<unknown, void>({ path: `/discoveries/${discoveryId}/ignore`, body: { reason }, fallback: undefined, toast: `已驳回/忽略 AI 发现 ${discoveryId}`, tone: 'info' }),

    // ---- Projects ----
    createProject: (input) =>
      runMut<Project, Project | null>({ path: '/projects', body: input, fallback: null, toast: (p) => `已创建项目 ${p.id}` }),

    createProjectWorkItem: (projectId, input) =>
      runMut<WorkItem, WorkItem | null>({
        path: `/projects/${projectId}/workitems`, body: input, fallback: null,
        toast: (wi) => ({
          text: wi.status === '待确认' ? `项目子任务 ${wi.id} 已暂存为「待确认」（待补齐七要素）` : `严格七要素核验通过，已创建项目子任务 ${wi.id}`,
          tone: wi.status === '待确认' ? 'info' : 'success',
        }),
      }),

    updateProjectStatus: (projectId, status) =>
      runMut<unknown, void>({ path: `/projects/${projectId}/status`, method: 'PATCH', body: { status }, fallback: undefined, toast: `项目 ${projectId} 状态已更新为「${status}」`, tone: 'info' }),

    updateProject: (projectId, patch) =>
      runMut<Project, Project | null>({
        key: `project:update:${projectId}`, path: `/projects/${projectId}`, method: 'PATCH', body: patch, fallback: null,
        toast: (u) => `项目「${u.name}」信息已保存并写入审计日志`,
      }),

    // ---- Work Items ----
    createWorkItem: (input) =>
      runMut<WorkItem, WorkItem | null>({
        path: '/workitems', body: input, fallback: null,
        toast: (wi) => ({
          text: wi.status === '待确认' ? `已暂存为「待确认」工作事项 ${wi.id}（七要素未齐，未进入正式执行）` : `严格七要素核验通过，已创建正式工作事项 ${wi.id}`,
          tone: wi.status === '待确认' ? 'info' : 'success',
        }),
      }),

    updateWorkItem: (workItemId, patch, auditDetail) =>
      runMut<unknown, void>({ path: `/workitems/${workItemId}`, method: 'PATCH', body: { patch, auditDetail }, fallback: undefined, toast: auditDetail || `已更新 ${workItemId}` }),

    deleteWorkItem: async (workItemId) => {
      const epoch = sessionEpoch;
      try {
        await apiRequest(`/workitems/${workItemId}`, { method: 'DELETE' });
        if (epoch === sessionEpoch && get().isAuthenticated) {
          set((s) => ({ selectedWorkItemId: s.selectedWorkItemId === workItemId ? null : s.selectedWorkItemId }));
        }
        await get().refreshBootstrap();
        notifyOk(`已删除任务 ${workItemId}`, 'info');
      } catch (err) {
        notifyErr(err);
      }
    },

    toggleSubtask: async (workItemId, subtaskId) => {
      const wi = get().workItems.find((w) => w.id === workItemId);
      if (!wi) return;
      await get().updateWorkItem(workItemId, { subtasks: wi.subtasks.map((st) => (st.id === subtaskId ? { ...st, done: !st.done } : st)) }, '更新子任务勾选状态');
    },

    addSubtask: async (workItemId, title, assigneeType, assigneeId) => {
      const wi = get().workItems.find((w) => w.id === workItemId);
      if (!wi) return;
      await get().updateWorkItem(workItemId, { subtasks: [...wi.subtasks, { id: `st-${Date.now()}`, title, done: false, assigneeType, assigneeId }] }, `新增子任务「${title}」`);
    },

    addWorkItemComment: async (workItemId, content) => {
      const wi = get().workItems.find((w) => w.id === workItemId);
      if (!wi) return;
      await get().updateWorkItem(
        workItemId,
        { comments: [...wi.comments, { id: `cm-${Date.now()}`, authorType: 'human' as const, authorId: get().currentUserId, content, createdAt: new Date().toISOString().slice(0, 16).replace('T', ' ') }] },
        '发表评论'
      );
    },

    addDependency: (fromWorkItemId, toWorkItemId, type, note) =>
      runMut<unknown, void>({ path: '/dependencies', body: { fromWorkItemId, toWorkItemId, type, note }, fallback: undefined, toast: `已建立依赖关系 ${fromWorkItemId} → ${toWorkItemId}` }),

    removeDependency: (depId) =>
      runMut<unknown, void>({ path: `/dependencies/${depId}`, method: 'DELETE', fallback: undefined }),

    acceptWorkItem: (workItemId, approved, note) =>
      runMut<unknown, void>({
        path: `/workitems/${workItemId}/accept`, body: { approved, note }, fallback: undefined,
        toast: approved ? `任务 ${workItemId} 验收通过并归档证据` : `任务 ${workItemId} 已退回继续修改`,
        tone: approved ? 'success' : 'warning',
      }),

    uploadWorkItemDeliverable: (workItemId, params) =>
      runMut<{ evidence: Evidence }, Evidence | null>({
        key: `deliverable:${workItemId}`, path: `/workitems/${workItemId}/deliverables`, body: params, fallback: null,
        map: (r) => r.evidence,
        toast: (r) => `交付物「${r.evidence.title}」已归档至任务 ${workItemId}`,
      }),

    runAiAcceptanceReview: (workItemId, params) =>
      runMut<{ report: DeliverableReviewReport; evidence: Evidence }, { report: DeliverableReviewReport; evidence: Evidence } | null>({
        key: `ai-review:${workItemId}`, path: `/workitems/${workItemId}/ai-acceptance-review`, body: params || {}, fallback: null,
        toast: (r) => ({
          text: `AI 验收合规辅审完成：结论「${r.report.verdict}」（${r.report.complianceScore}分）`,
          tone: r.report.verdict === '建议通过' ? 'success' : 'warning',
        }),
      }),

    recommendAssigneesForWorkItem: (workItemId, requiredSkills) =>
      runMut<AssigneeRecommendationResult, AssigneeRecommendationResult | null>({
        path: `/workitems/${workItemId}/recommend-assignees`, body: { requiredSkills }, refresh: false, fallback: null,
      }),

    recommendAssigneesByDraft: (params) =>
      runMut<AssigneeRecommendationResult, AssigneeRecommendationResult | null>({
        path: '/assignees/recommend', body: params, refresh: false, fallback: null,
      }),

    generateDynamicPlanForWorkItem: (workItemId) =>
      runMut<DynamicPlanDraft, DynamicPlanDraft | null>({
        key: `plan:${workItemId}`, path: `/workitems/${workItemId}/plan`, fallback: null,
        toast: (p) => `AI 已自动拆解 ${p.planNodes.length} 个执行步骤`,
      }),

    // ---- RBAC, Organization & Rules ----
    createCustomRole: (input) =>
      runMut<{ role: Role }, Role | null>({ key: 'rbac:create-role', path: '/rbac/roles', body: input, fallback: null, map: (r) => r.role, toast: (r) => `已创建自定义角色「${r.role.name}」(${r.role.code})` }),

    updateCustomRole: (roleId, patch) =>
      runMut<{ role: Role }, Role | null>({ key: `rbac:update-role:${roleId}`, path: `/rbac/roles/${roleId}`, method: 'PATCH', body: patch, fallback: null, map: (r) => r.role, toast: (r) => `已更新角色「${r.role.name}」权限策略` }),

    deleteCustomRole: (roleId) =>
      runMut<unknown, boolean>({ key: `rbac:delete-role:${roleId}`, path: `/rbac/roles/${roleId}`, method: 'DELETE', fallback: false, map: () => true, toast: '已删除自定义角色', tone: 'info' }),

    assignUserRole: (userId, roleId) =>
      runMut<{ user: User; role: Role }, boolean>({ key: `rbac:assign-user:${userId}`, path: `/users/${userId}/role`, method: 'PATCH', body: { roleId }, fallback: false, map: () => true, toast: (r) => `已将 ${r.user.name} 角色调整为「${r.role.name}」` }),

    assignUserRoles: (userId, roleIds, roleGrants) =>
      runMut<{ user: User; roles: Role[] }, boolean>({
        key: `rbac:assign-users-multi:${userId}`,
        path: `/users/${userId}/roles`,
        method: 'PATCH',
        body: roleGrants && roleGrants.length > 0 ? { roleGrants } : { roleIds },
        fallback: false,
        map: () => true,
        toast: (r) => `已更新 ${r.user.name} 角色权限：${r.roles.map((x) => x.name).join(' + ')}`,
      }),

    fetchProjectEligibleMembers: (projectId) =>
      runMut<{ candidates: EligibleProjectMember[] }, EligibleProjectMember[]>({ path: `/projects/${projectId}/eligible-members`, method: 'GET', refresh: false, fallback: [], map: (r) => r.candidates || [] }),

    addProjectMember: (projectId, userId, projectRole) =>
      runMut<unknown, boolean>({ key: `project-member:add:${projectId}`, path: `/projects/${projectId}/members`, body: { userId, projectRole }, fallback: false, map: () => true, toast: `已授予项目 ${projectId} 跨部门成员权限` }),

    removeProjectMember: (projectId, userId) =>
      runMut<unknown, boolean>({ key: `project-member:remove:${projectId}:${userId}`, path: `/projects/${projectId}/members/${userId}`, method: 'DELETE', fallback: false, map: () => true, toast: `已撤销项目 ${projectId} 成员授权`, tone: 'info' }),

    updateStrategicGoals: (strategicGoals) =>
      runMut<unknown, boolean>({ key: 'org:strategic-goals', path: '/organization/strategic-goals', method: 'PATCH', body: { strategicGoals }, fallback: false, map: () => true, toast: `企业战略目标已落库保存（共 ${strategicGoals.length} 项）` }),

    updateUserProfile: (userId, patch) =>
      runMut<{ user: User }, boolean>({ key: `user:profile:${userId}`, path: `/users/${userId}/profile`, method: 'PATCH', body: patch, fallback: false, map: () => true, toast: (r) => `已更新 ${r.user.name} 的技能与周工时能力画像（将实时影响智能选人评分）` }),

    promoteCorrectionToRule: async (sampleId, rule) => {
      if (get().promotedCorrectionIds.includes(sampleId)) return false;
      return runMut<AgentDistilledRule, boolean>({
        key: `agent-rule:promote:${sampleId}`, path: '/agent-rules', body: { ...rule, sourceSampleId: sampleId }, fallback: false,
        map: () => true, toast: (s) => `已将规则「${s.title}」持久化保存至 SQLite 规则库`,
      });
    },

    toggleDistilledRuleStatus: (ruleId, nextStatus) =>
      runMut<AgentDistilledRule, boolean>({ key: `agent-rule:status:${ruleId}`, path: `/agent-rules/${ruleId}`, method: 'PATCH', body: { status: nextStatus }, fallback: false, map: () => true, toast: `规则 ${ruleId} 状态已持久化切换为「${nextStatus}」`, tone: 'info' }),

    deleteDistilledRule: (ruleId) =>
      runMut<unknown, boolean>({ key: `agent-rule:delete:${ruleId}`, path: `/agent-rules/${ruleId}`, method: 'DELETE', fallback: false, map: () => true, toast: `已删除规则 ${ruleId}`, tone: 'info' }),

    updateBridgePanelState: (patch) => set((s) => ({ bridgePanelState: { ...s.bridgePanelState, ...patch } })),
    saveBridgePanelConfig: () =>
      runMut<unknown, boolean>({ key: 'ext-config:bridge_storage', path: '/extension-configs/bridge_storage', method: 'PUT', body: { config: get().bridgePanelState }, fallback: false, map: () => true, toast: '桥接与存储架构非敏感配置已持久化至 SQLite 并记录审计日志' }),

    updateDirectorySsoPanelState: (patch) => set((s) => ({ directorySsoPanelState: { ...s.directorySsoPanelState, ...patch } })),
    saveDirectorySsoConfig: () =>
      runMut<unknown, boolean>({ key: 'ext-config:directory_sso', path: '/extension-configs/directory_sso', method: 'PUT', body: { config: get().directorySsoPanelState }, fallback: false, map: () => true, toast: '通讯录同步与 SSO 非敏感策略已持久化至 SQLite 并记录审计日志' }),

    applyDirectorySyncChanges: (payload) =>
      runMut({
        key: `directory-sync:apply:${payload.providerId}`, path: '/directory-sync/apply', body: payload, fallback: null,
        toast: (r: { createdDepartments: string[]; createdUsers: string[]; movedUsers: string[]; deactivatedUsers: string[] }) =>
          `通讯录增量已真实落库组织架构：新增部门 ${r.createdDepartments.length} 个、新增成员 ${r.createdUsers.length} 人、调动 ${r.movedUsers.length} 人、停用 ${r.deactivatedUsers.length} 人`,
      }),

    createDepartment: (payload) =>
      runMut<{ department: Department }, Department | null>({ key: 'dept:create', path: '/departments', body: payload, fallback: null, map: (r) => r.department, toast: (r) => `已新增部门「${r.department.name}」(${r.department.code})` }),

    updateDepartment: (deptId, patch) =>
      runMut<{ department: Department }, Department | null>({ key: `dept:update:${deptId}`, path: `/departments/${deptId}`, method: 'PATCH', body: patch, fallback: null, map: (r) => r.department, toast: (r) => `已更新部门「${r.department.name}」配置` }),

    deleteDepartment: (deptId) =>
      runMut<unknown, boolean>({ key: `dept:delete:${deptId}`, path: `/departments/${deptId}`, method: 'DELETE', fallback: false, map: () => true, toast: '已删除空部门并写入审计日志', tone: 'info' }),

    createUser: (payload) =>
      runMut<{ user: User }, User | null>({ key: 'user:create', path: '/users', body: payload, fallback: null, map: (r) => r.user, toast: (r) => `已新增成员「${r.user.name}」(${r.user.email})` }),

    updateUserOrg: (userId, patch) =>
      runMut<{ user: User }, User | null>({ key: `user:org:${userId}`, path: `/users/${userId}`, method: 'PATCH', body: patch, fallback: null, map: (r) => r.user, toast: (r) => `已更新成员「${r.user.name}」组织与账号状态` }),

    deleteUser: (userId) =>
      runMut<unknown, boolean>({ key: `user:delete:${userId}`, path: `/users/${userId}`, method: 'DELETE', fallback: false, map: () => true, toast: '已删除组织成员并写入审计日志', tone: 'info' }),

    verifyAuditIntegrity: () =>
      runMut<AuditIntegrityStatus, AuditIntegrityStatus | null>({
        key: 'audit:verify-integrity', path: '/audit-logs/integrity', method: 'GET', refresh: false, fallback: null,
        after: (i) => set({ auditIntegrity: i }),
        toast: (i) => ({
          text: i.chainValid ? `审计哈希链实时校验通过（${i.chainedCount}/${i.totalCount} 条完整上链）` : `警告：审计哈希链检测到 ${i.brokenIds.length} 条异常记录`,
          tone: i.chainValid ? 'success' : 'warning',
        }),
      }),

    // ---- Executions ----
    startAgentExecution: async (workItemId, agentId, customPlan) => {
      const key = `start:${workItemId}`;
      set({ busyAction: key });
      try {
        const plan = customPlan || (await get().generateDynamicPlanForWorkItem(workItemId));
        if (!plan) return null;
        const exec = await apiRequest<Execution>('/executions/start', { method: 'POST', body: { workItemId, agentId, plan } });
        await get().refreshBootstrap();
        notifyOk(`已授权启动 Agent 执行批次 ${exec.id}`, 'success');
        return exec;
      } catch (err) {
        notifyErr(err);
        return null;
      } finally {
        clearBusy(key);
      }
    },

    advanceExecutionStep: (executionId) =>
      runMut<unknown, void>({ key: `advance:${executionId}`, path: `/executions/${executionId}/advance`, fallback: undefined }),

    approveExecutionStep: (executionId, stepId, approved, comment) =>
      runMut<unknown, void>({
        key: `approve:${executionId}:${stepId}`, path: `/executions/${executionId}/steps/${stepId}/approve`, body: { approved, comment }, fallback: undefined,
        toast: approved ? '已批准高风险执行步骤，可继续推进执行' : '已驳回高风险执行步骤并记录审计日志',
        tone: approved ? 'success' : 'warning',
      }),

    failExecutionStep: (executionId, reason) =>
      runMut<unknown, void>({ path: `/executions/${executionId}/fail`, body: { reason }, fallback: undefined, toast: '已记录执行失败中断，可触发 AI 动态重规划或人工接管', tone: 'warning' }),

    replanFailedExecution: (executionId) =>
      runMut<unknown, void>({ key: `replan:${executionId}`, path: `/executions/${executionId}/replan`, fallback: undefined, toast: 'FlowPilot 调度 Skill 已完成失败动态重规划并恢复执行' }),

    pauseExecution: (executionId, note) =>
      runMut<unknown, void>({ path: `/executions/${executionId}/pause`, body: { note }, fallback: undefined, toast: `已暂停执行 ${executionId}`, tone: 'info' }),

    resumeExecution: (executionId) =>
      runMut<unknown, void>({ path: `/executions/${executionId}/resume`, fallback: undefined, toast: `已恢复执行 ${executionId}` }),

    retryExecution: (executionId) =>
      runMut<unknown, void>({ path: `/executions/${executionId}/retry`, fallback: undefined, toast: `已触发重试 ${executionId}` }),

    humanTakeoverExecution: (executionId, newHumanUserId, note) =>
      runMut<unknown, void>({ path: `/executions/${executionId}/takeover`, body: { newHumanUserId, note }, fallback: undefined, toast: `已将执行 ${executionId} 移交人工接管`, tone: 'warning' }),

    // ---- Risks ----
    scanRisksAutomated: (autoRemind, connectorId) =>
      runMut<{ scannedWorkItems: number; newlyDetectedCount: number; notificationsDispatched?: Array<{ deliveryStatus: string }>; skippedDuplicateCount?: number }, void>({
        key: 'risk-scan', path: '/risks/scan', body: { autoRemind, connectorId }, fallback: undefined, map: () => undefined,
        toast: (res) => {
          const list = res.notificationsDispatched || [];
          const ok = list.filter((n) => n.deliveryStatus === '发送成功').length;
          const cfg = list.filter((n) => n.deliveryStatus === '待配置连接器').length;
          const fail = list.filter((n) => n.deliveryStatus === '发送失败').length;
          return {
            text: `巡检 ${res.scannedWorkItems} 项任务：新发现 ${res.newlyDetectedCount} 条风险；催办/升级送达 ${ok}、待配置 ${cfg}、失败 ${fail}、防重跳过 ${res.skippedDuplicateCount || 0}`,
            tone: fail > 0 || cfg > 0 ? 'warning' : 'success',
          };
        },
      }),

    handleRiskAction: (riskId, actionType, payload) =>
      runMut<RiskAlert, void>({
        path: `/risks/${riskId}/action`, body: { actionType, ...payload }, fallback: undefined, map: () => undefined,
        toast: (u) => {
          const last = u.actionsTaken[u.actionsTaken.length - 1];
          const tone: ToastTone = last?.deliveryStatus === '发送失败' || last?.deliveryStatus === '待配置连接器' ? 'warning' : last?.deliveryStatus === '已跳过(防重)' ? 'info' : 'success';
          return { text: `风险干预「${actionType}」已记录${last?.deliveryStatus ? `（${last.deliveryStatus}）` : ''}`, tone };
        },
      }),

    // ---- Connectors & Workflows ----
    triggerConnectorSync: (sourceId) =>
      runMut<{ message: string; delivered: boolean }, void>({
        path: `/connectors/${sourceId}/writeback`,
        body: { entityId: 'SYNC-PROBE', status: '连通性检查', summary: '连接器协议与回写契约验证' },
        fallback: undefined, map: () => undefined,
        toast: (r) => ({ text: r.message, tone: r.delivered ? 'success' : 'info' }),
      }),

    createConnector: (payload) =>
      runMut<Source, Source | null>({ key: 'connector:create', path: '/connectors', body: payload, fallback: null, toast: (c) => `已新增自定义连接器「${c.name}」并持久化至 SQLite` }),

    updateConnectorConfig: (sourceId, patch) =>
      runMut<unknown, void>({ path: `/connectors/${sourceId}`, method: 'PATCH', body: patch, fallback: undefined, toast: '连接器配置已落库保存' }),

    deleteConnector: (sourceId) =>
      runMut<unknown, boolean>({ key: `connector:delete:${sourceId}`, path: `/connectors/${sourceId}`, method: 'DELETE', fallback: false, map: () => true, toast: '自定义连接器已删除并写入审计日志', tone: 'info' }),

    testConnectorMapping: (sourceId, payload, rules) =>
      runMut({ path: `/connectors/${sourceId}/test-mapping`, body: { payload, rules }, refresh: false, fallback: null }),

    ingestConnectorWebhook: (connectorCode, payload) =>
      runMut<{ signal: Signal; deduplicated: boolean }, void>({
        path: `/webhooks/${connectorCode}`, body: payload, fallback: undefined, map: () => undefined,
        toast: (r) => (r.deduplicated ? `幂等命中：已复用既有信号 ${r.signal.id}` : `Webhook 映射成功，已生成收件箱信号 ${r.signal.id}`),
      }),

    saveWorkflow: (wf) =>
      runMut<WorkflowDefinition, WorkflowDefinition | null>({ path: '/workflows', body: wf, fallback: null, toast: (s) => `低代码流程「${s.name}」已保存 (v${s.version})` }),

    publishWorkflow: (workflowId) =>
      runMut<unknown, void>({ path: `/workflows/${workflowId}/publish`, fallback: undefined, toast: `流程 ${workflowId} 已发布上线` }),

    pauseWorkflow: (workflowId) =>
      runMut<unknown, void>({ path: `/workflows/${workflowId}/pause`, fallback: undefined, toast: `流程 ${workflowId} 已暂停运行`, tone: 'info' }),

    resumeWorkflow: (workflowId) =>
      runMut<unknown, void>({ path: `/workflows/${workflowId}/resume`, fallback: undefined, toast: `流程 ${workflowId} 已恢复发布` }),

    runWorkflow: (workflowId, inputPayload, simulateTargetFailure = false) =>
      runMut<WorkflowRun, WorkflowRun | null>({
        path: `/workflows/${workflowId}/run`, body: { inputPayload, simulateTargetFailure }, fallback: null,
        toast: (r) => ({ text: `流程运行记录 (${r.id})：状态 ${r.status}`, tone: r.status === '成功' ? 'success' : r.status === '等待审批' ? 'info' : 'warning' }),
      }),

    decideWorkflowApproval: (runId, approved, comment) =>
      runMut<WorkflowRun, WorkflowRun | null>({
        path: `/workflow-runs/${runId}/approve`, body: { approved, comment }, fallback: null,
        toast: (r) => ({
          text: approved ? `已批准工作流 ${runId}，后续执行结果：${r.status}` : `已驳回工作流 ${runId}，流程状态：${r.status}`,
          tone: r.status === '成功' ? 'success' : 'info',
        }),
      }),

    generatePersonalSummaryWithAI: (userId, includeDemo = false) => {
      const targetId = userId || get().currentUserId;
      return runMut<PersonalSummaryReport, PersonalSummaryReport | null>({
        key: 'personal-summary', path: '/analytics/personal-summary', body: { userId: targetId, includeDemo }, refresh: false, fallback: null,
        after: (report) => set((s) => ({ personalSummaries: { ...s.personalSummaries, [targetId]: report } })),
        toast: (r) => `已生成真实 AI 个人工作总结与价值台账 (${r.llmModel})`,
      });
    },

    deployDemoPack: (packId: DemoPackId = 'enterprise_general', mode: DemoPackDeployMode = 'standard') =>
      runMut<DemoPackDeployResult, DemoPackDeployResult | null>({
        key: `admin:deploy-demo-pack:${packId}`, path: '/admin/deploy-demo-pack', body: { packId, mode }, fallback: null,
        after: (res) => set({ dashboardIncludeDemo: false, dashboardDemoToggledByUser: true, lastDemoPackDeploy: res }),
        toast: (r) =>
          `已装载【${r.packName}】：${r.projectsCount} 个项目、${r.meetingTasksCount} 条任务${r.pendingSignalsCount ? `、${r.pendingSignalsCount} 条待拆解信号/纪要` : ''}${r.discoveriesCount ? `、${r.discoveriesCount} 条 AI 业务发现` : ''}`,
      }),

    resetDemoData: () =>
      runMut<{ ok: boolean; preservedAuditCount?: number }, void>({
        path: '/admin/reset', fallback: undefined, map: () => undefined,
        after: () => set({ dashboardDemoToggledByUser: false, lastDemoPackDeploy: null }),
        toast: (r) => ({ text: `演示业务数据已重置（${r.preservedAuditCount ?? 0} 条历史审计日志受只追加保护已完整保留）`, tone: 'info' }),
      }),
  };
});

// Permanent store-level fallback ensures 401 always clears global auth state even outside App mount window.
subscribeUnauthorized((message) => {
  useAppStore.getState().handleUnauthorized(message);
});
