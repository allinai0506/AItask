import { create } from 'zustand';
import {
  apiRequest,
  getMemoryAuthToken,
  isSessionUnauthorizedError,
  setMemoryAuthToken,
  subscribeUnauthorized,
} from '../services/apiClient';
import {
  Agent,
  AgentDistilledRule,
  Approval,
  AssigneeRecommendationResult,
  AuditEvent,
  AuditIntegrityStatus,
  ConnectorDomainSyncPolicies,
  ConnectorProtocol,
  DeliverableReviewReport,
  Department,
  Evidence,
  Execution,
  ExecutionPlanNode,
  FieldMapping,
  MetricDefinition,
  NavModule,
  Organization,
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
  TaskDependency,
  TransactionRecord,
  User,
  ViewportMode,
  WorkDiscovery,
  WorkItem,
  WorkflowDefinition,
  WorkflowRun,
} from '../types/domain';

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

export interface DemoPackDeployResult {
  ok: true;
  packId: DemoPackId;
  packName: string;
  deployedAt: string;
  projectsCount: number;
  meetingTasksCount: number;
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
  demoAccounts?: Array<{
    id: string;
    name: string;
    email: string;
    title: string;
    roleName: string;
  }>;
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
}

export type WorkspaceMode = 'executive' | 'full';

export interface AppState {
  activeModule: NavModule;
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

  selectedWorkItemId: string | null;
  selectedProjectId: string | null;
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
  pendingGoalPrompt: string | null;
  toastMessage: { id: number; text: string; tone: 'info' | 'success' | 'warning' } | null;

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

  // Connected extension panels shared state (in-memory Zustand store)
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
    }
  ) => void;
  clearWorkItemFilters: () => void;
  setPendingGoalPrompt: (prompt: string | null) => void;
  showToast: (text: string, tone?: 'info' | 'success' | 'warning') => void;
  clearToast: () => void;

  // Signals & Field Info Collection Skill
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
    items: Array<{
      draftIndex: number;
      draft: SevenElementsDraft;
      allowPendingConfirmation: boolean;
    }>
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

  // Discoveries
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

  // Projects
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

  // Work Items & Smart Matching / Dynamic Planning
  createWorkItem: (
    input: Partial<WorkItem> & { title: string; allowPendingConfirmation?: boolean }
  ) => Promise<WorkItem | null>;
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

  // Custom RBAC Roles & Project-Level Cross-Department Membership
  createCustomRole: (input: {
    name: string;
    code: string;
    description?: string;
    dataScope: RoleDataScope;
    permissions: string[];
  }) => Promise<Role | null>;
  updateCustomRole: (
    roleId: string,
    patch: { name?: string; description?: string; dataScope?: RoleDataScope; permissions?: string[] }
  ) => Promise<Role | null>;
  deleteCustomRole: (roleId: string) => Promise<boolean>;
  assignUserRole: (userId: string, roleId: string) => Promise<boolean>;
  updateStrategicGoals: (strategicGoals: Organization['strategicGoals']) => Promise<boolean>;
  updateUserProfile: (
    userId: string,
    patch: {
      title?: string;
      skills?: string[];
      responsibilities?: string[];
      weeklyCapacityPoints?: number;
      availableHoursPerWeek?: number;
    }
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
    changes: {
      id: string;
      changeType: '新增成员' | '部门调动' | '新增部门' | '离职待停用';
      targetName: string;
      departmentName: string;
      detail: string;
      email?: string;
      title?: string;
    }[];
  }) => Promise<{
    ok: boolean;
    createdDepartments: string[];
    createdUsers: string[];
    movedUsers: string[];
    deactivatedUsers: string[];
    appliedIds: string[];
  } | null>;
  createDepartment: (payload: {
    name: string;
    code: string;
    managerId?: string;
    description?: string;
    capacityHoursPerWeek?: number;
  }) => Promise<Department | null>;
  updateDepartment: (
    deptId: string,
    patch: {
      name?: string;
      code?: string;
      managerId?: string;
      description?: string;
      capacityHoursPerWeek?: number;
    }
  ) => Promise<Department | null>;
  deleteDepartment: (deptId: string) => Promise<boolean>;
  createUser: (payload: {
    name: string;
    email: string;
    title: string;
    departmentId: string;
    roleId: string;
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
      roleId?: string;
      active?: boolean;
    }
  ) => Promise<User | null>;
  deleteUser: (userId: string) => Promise<boolean>;
  verifyAuditIntegrity: () => Promise<AuditIntegrityStatus | null>;
  fetchProjectEligibleMembers: (projectId: string) => Promise<EligibleProjectMember[]>;
  addProjectMember: (projectId: string, userId: string, projectRole: ProjectMemberRole) => Promise<boolean>;
  removeProjectMember: (projectId: string, userId: string) => Promise<boolean>;

  // Executions
  startAgentExecution: (workItemId: string, agentId: string, customPlan?: DynamicPlanDraft) => Promise<Execution | null>;
  advanceExecutionStep: (executionId: string) => Promise<void>;
  approveExecutionStep: (executionId: string, stepId: string, approved: boolean, comment?: string) => Promise<void>;
  failExecutionStep: (executionId: string, reason: string) => Promise<void>;
  replanFailedExecution: (executionId: string) => Promise<void>;
  pauseExecution: (executionId: string, note?: string) => Promise<void>;
  resumeExecution: (executionId: string) => Promise<void>;
  retryExecution: (executionId: string) => Promise<void>;
  humanTakeoverExecution: (executionId: string, newHumanUserId: string, note: string) => Promise<void>;

  // Risks
  scanRisksAutomated: (autoRemind: boolean, connectorId?: string) => Promise<void>;
  handleRiskAction: (
    riskId: string,
    actionType: RiskAlert['actionsTaken'][number]['actionType'],
    payload: { note: string; newAssigneeId?: string; acceptanceCriteria?: string; connectorId?: string }
  ) => Promise<void>;

  // Connectors, Mapping, Workflows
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

  // Analytics Personal Summary
  generatePersonalSummaryWithAI: (userId?: string, includeDemo?: boolean) => Promise<PersonalSummaryReport | null>;

  deployDemoPack: (packId?: DemoPackId) => Promise<DemoPackDeployResult | null>;
  resetDemoData: () => Promise<void>;
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const EMPTY_ORGANIZATION: Organization = {
  id: '',
  name: '',
  code: '',
  industry: '',
  strategicGoals: [],
};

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
    targetAgent: 'Master Agent · DAG 调度器',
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

// Monotonic session epoch invalidates in-flight async responses after 401/logout/re-login.
let sessionEpoch = 0;
let inFlightBootstrap: { epoch: number; token: string | null; promise: Promise<void> } | null = null;
let trailingBootstrap: { epoch: number; token: string | null; promise: Promise<void> } | null = null;

function readInitialWorkspaceMode(): WorkspaceMode {
  try {
    const saved = window.localStorage.getItem('haflow_workspace_mode');
    if (saved === 'full' || saved === 'executive') return saved;
  } catch {
    // Ignore storage restriction in sandboxed iframes
  }
  return 'executive';
}

function createClearedSessionState() {
  return {
    activeModule: 'dashboard' as NavModule,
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
  const notifyActionError = (err: unknown) => {
    if (isSessionUnauthorizedError(err) || !get().isAuthenticated) {
      return;
    }
    get().showToast(errText(err), 'warning');
  };

  const notifyActionSuccess = (text: string, tone: 'info' | 'success' | 'warning' = 'success') => {
    if (!get().isAuthenticated) {
      return;
    }
    get().showToast(text, tone);
  };

  const clearBusyIfMatches = (actionKey: string) => {
    if (get().busyAction === actionKey) {
      set({ busyAction: null });
    }
  };

  return {
    ...createClearedSessionState(),
    authStatus: null,
    authError: null,
    isBootstrapping: true,

    checkAuthStatus: async () => {
      const checkEpoch = ++sessionEpoch;
      try {
        const status = await apiRequest<AuthRuntimeStatus>('/auth/status');
        if (checkEpoch !== sessionEpoch) return;
        set({ authStatus: status });

        if (!get().isAuthenticated) {
          let restoredToken: string | null = null;
          try {
            const sessionRes = await apiRequest<
              | { authenticated: false }
              | { authenticated: true; token: string; user: User; role: Role; permissions: string[] }
            >('/auth/session');
            if (checkEpoch !== sessionEpoch) return;
            if (sessionRes.authenticated && sessionRes.token && sessionRes.user && sessionRes.role) {
              restoredToken = sessionRes.token;
              set({ busyAction: 'auth:login' });
              setMemoryAuthToken(sessionRes.token);
              set({
                currentUserId: sessionRes.user.id,
                currentRole: sessionRes.role,
                permissions: sessionRes.permissions,
              });
              await get().refreshBootstrap();
              if (checkEpoch !== sessionEpoch || getMemoryAuthToken() !== sessionRes.token) {
                return;
              }
              set({
                isAuthenticated: true,
                authError: null,
              });
            }
          } catch {
            if (restoredToken && checkEpoch === sessionEpoch && getMemoryAuthToken() === restoredToken) {
              setMemoryAuthToken(null);
              set({
                currentUserId: '',
                currentRole: null,
                permissions: [],
                isAuthenticated: false,
              });
            }
          } finally {
            clearBusyIfMatches('auth:login');
          }
        }
      } catch (err) {
        set({
          authError: `无法连接认证服务：${errText(err)}`,
        });
      } finally {
        set({ isBootstrapping: false });
      }
    },

    loginWithPassword: async (identifier, password) => {
      const loginEpoch = ++sessionEpoch;
      set({ busyAction: 'auth:login', authError: null });
      try {
        const loginRes = await apiRequest<{
          token: string;
          user: User;
          role: Role;
          permissions: string[];
          passwordMigrated?: boolean;
        }>('/auth/login', {
          method: 'POST',
          body: { identifier, password },
        });
        if (loginEpoch !== sessionEpoch) {
          return false;
        }
        setMemoryAuthToken(loginRes.token);
        set({
          currentUserId: loginRes.user.id,
          currentRole: loginRes.role,
          permissions: loginRes.permissions,
        });
        await get().refreshBootstrap();
        if (loginEpoch !== sessionEpoch || getMemoryAuthToken() !== loginRes.token) {
          return false;
        }
        set({
          isAuthenticated: true,
          authError: null,
          activeModule: 'dashboard',
          toastMessage: {
            id: Date.now(),
            text: loginRes.passwordMigrated
              ? `欢迎回来，${loginRes.user.name}。您的密码已自动升级为独立随机盐安全哈希。`
              : `欢迎回来，${loginRes.user.name}（${loginRes.role.name}）`,
            tone: 'success',
          },
        });
        return true;
      } catch (err) {
        if (loginEpoch === sessionEpoch) {
          sessionEpoch += 1;
          setMemoryAuthToken(null);
          set({
            ...createClearedSessionState(),
            authError: errText(err),
          });
        }
        return false;
      } finally {
        clearBusyIfMatches('auth:login');
      }
    },

    requestWeComOAuthUrl: async () => {
      try {
        const openerOrigin = typeof window !== 'undefined' ? window.location.origin : '';
        const query = openerOrigin ? `?openerOrigin=${encodeURIComponent(openerOrigin)}` : '';
        const res = await apiRequest<{ url: string; embedUrl: string; callbackUrl: string; pollToken: string }>(
          `/auth/wecom/url${query}`
        );
        return {
          ok: true,
          url: res.url,
          embedUrl: res.embedUrl || res.url,
          callbackUrl: res.callbackUrl,
          pollToken: res.pollToken,
        };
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
        return await apiRequest<
          | { status: 'pending' }
          | { status: 'success'; exchangeCode: string; userName: string }
          | { status: 'error'; code: string; error: string }
          | { status: 'expired' }
        >(`/auth/wecom/poll?pollToken=${encodeURIComponent(pollToken)}`);
      } catch {
        return { status: 'pending' };
      }
    },

    completeWeComOAuthExchange: async (exchangeCode) => {
      const loginEpoch = ++sessionEpoch;
      set({ busyAction: 'auth:wecom', authError: null });
      try {
        const loginRes = await apiRequest<{
          token: string;
          user: User;
          role: Role;
          permissions: string[];
        }>('/auth/wecom/exchange', {
          method: 'POST',
          body: { exchangeCode },
        });
        if (loginEpoch !== sessionEpoch) {
          return false;
        }
        setMemoryAuthToken(loginRes.token);
        set({
          currentUserId: loginRes.user.id,
          currentRole: loginRes.role,
          permissions: loginRes.permissions,
        });
        await get().refreshBootstrap();
        if (loginEpoch !== sessionEpoch || getMemoryAuthToken() !== loginRes.token) {
          return false;
        }
        set({
          isAuthenticated: true,
          authError: null,
          activeModule: 'dashboard',
          toastMessage: {
            id: Date.now(),
            text: `企业微信扫码认证成功，欢迎回来，${loginRes.user.name}（${loginRes.role.name}）`,
            tone: 'success',
          },
        });
        return true;
      } catch (err) {
        if (loginEpoch === sessionEpoch) {
          sessionEpoch += 1;
          setMemoryAuthToken(null);
          set({
            ...createClearedSessionState(),
            authError: errText(err),
          });
        }
        return false;
      } finally {
        clearBusyIfMatches('auth:wecom');
      }
    },

    logout: async () => {
      sessionEpoch += 1;
      const tokenToRevoke = getMemoryAuthToken();
      setMemoryAuthToken(null);
      set({
        ...createClearedSessionState(),
        authError: null,
      });
      if (tokenToRevoke) {
        try {
          await apiRequest('/auth/logout', {
            method: 'POST',
            headers: { Authorization: `Bearer ${tokenToRevoke}` },
          });
        } catch {
          // Ignore error if session was already expired or revoked server-side
        }
      }
      await get().checkAuthStatus();
    },

    handleUnauthorized: (message) => {
      sessionEpoch += 1;
      setMemoryAuthToken(null);
      const nextError = message || '服务端会话已失效或超时，请重新登录';
      set((state) => ({
        ...createClearedSessionState(),
        authError: !state.isAuthenticated && state.authError ? state.authError : nextError,
      }));
      if (!get().authStatus) {
        void get().checkAuthStatus();
      }
    },

    changePassword: async (currentPassword, newPassword) => {
      const actionKey = 'auth:change-password';
      set({ busyAction: actionKey });
      try {
        await apiRequest('/auth/change-password', {
          method: 'POST',
          body: { currentPassword, newPassword },
        });
        notifyActionSuccess('密码已更新，其余历史会话已自动失效', 'success');
        return { ok: true };
      } catch (err) {
        return { ok: false, error: errText(err) };
      } finally {
        clearBusyIfMatches(actionKey);
      }
    },

    claimProductionAdmin: async (newPassword) => {
      const actionKey = 'auth:claim-admin';
      set({ busyAction: actionKey, authError: null });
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
        clearBusyIfMatches(actionKey);
      }
    },

    refreshBootstrap: async () => {
      const epochAtStart = sessionEpoch;
      const tokenAtStart = getMemoryAuthToken();

      const executeFetch = (): Promise<void> => {
        const run = (async () => {
          const data = await apiRequest<BootstrapPayload>('/bootstrap');
          if (epochAtStart !== sessionEpoch || !getMemoryAuthToken() || getMemoryAuthToken() !== tokenAtStart) {
            return;
          }
          set((state) => {
        const liveWorkCount = data.workItems.filter((w) => w.dataOrigin !== 'seed_demo').length;
        const allowPreview = Boolean(state.authStatus?.allowTestAccounts);
        const autoIncludeDemo = !state.dashboardDemoToggledByUser
          ? allowPreview && liveWorkCount === 0
          : state.dashboardIncludeDemo;
        return {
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
            ? data.agentDistilledRules
                .map((r) => r.sourceSampleId)
                .filter((id): id is string => Boolean(id))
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
          if (inFlightBootstrap?.promise === run) {
            inFlightBootstrap = null;
          }
        });

        inFlightBootstrap = { epoch: epochAtStart, token: tokenAtStart, promise: run };
        return run;
      };

      // Single-flight + trailing refresh (fixes I3 Happens-Before):
      // If a fetch B1 is already in flight, callers arriving after a new mutation M2 MUST NOT
      // settle on B1's pre-M2 snapshot. Coalesce all trailing callers onto one fresh fetch B2
      // that starts strictly AFTER B1 completes.
      if (
        inFlightBootstrap &&
        inFlightBootstrap.epoch === epochAtStart &&
        inFlightBootstrap.token === tokenAtStart
      ) {
        if (
          trailingBootstrap &&
          trailingBootstrap.epoch === epochAtStart &&
          trailingBootstrap.token === tokenAtStart
        ) {
          return trailingBootstrap.promise;
        }
        const leader = inFlightBootstrap.promise;
        const trailingPromise = leader
          .catch(() => {
            // Still run trailing refresh even if leader failed
          })
          .then(() => {
            if (trailingBootstrap?.promise === trailingPromise) {
              trailingBootstrap = null;
            }
            if (epochAtStart !== sessionEpoch || !getMemoryAuthToken() || getMemoryAuthToken() !== tokenAtStart) {
              return;
            }
            return executeFetch();
          });
        trailingBootstrap = { epoch: epochAtStart, token: tokenAtStart, promise: trailingPromise };
        return trailingPromise;
      }

      return executeFetch();
    },

  setViewportMode: (mode) => set({ viewportMode: mode }),
  setWorkspaceMode: (mode) =>
    set((state) => {
      try {
        window.localStorage.setItem('haflow_workspace_mode', mode);
      } catch {
        // Ignore storage restriction
      }
      const executiveCoreModules: NavModule[] = ['dashboard', 'approvalagent', 'inbox', 'workitems', 'projects'];
      const nextModule =
        mode === 'executive' && !executiveCoreModules.includes(state.activeModule)
          ? 'dashboard'
          : state.activeModule;
      return {
        workspaceMode: mode,
        activeModule: nextModule,
      };
    }),
  setDashboardIncludeDemo: (includeDemo) =>
    set({ dashboardIncludeDemo: includeDemo, dashboardDemoToggledByUser: true }),

  navigate: (module, opts) =>
    set((state) => ({
      activeModule: module,
      selectedWorkItemId:
        opts && 'workItemId' in opts
          ? opts.workItemId ?? null
          : module === 'workitems'
            ? state.selectedWorkItemId
            : null,
      selectedProjectId:
        opts && 'projectId' in opts
          ? opts.projectId ?? null
          : module === 'projects'
            ? state.selectedProjectId
            : null,
      selectedSignalId: opts && 'signalId' in opts ? opts.signalId ?? null : state.selectedSignalId,
      selectedDiscoveryId: opts && 'discoveryId' in opts ? opts.discoveryId ?? null : state.selectedDiscoveryId,
      selectedRiskId: opts && 'riskId' in opts ? opts.riskId ?? null : state.selectedRiskId,
      selectedExecutionId: opts && 'executionId' in opts ? opts.executionId ?? null : state.selectedExecutionId,
      workItemFilterDeptId:
        opts && 'filterDeptId' in opts
          ? opts.filterDeptId ?? null
          : module === 'workitems'
            ? state.workItemFilterDeptId
            : null,
      workItemFilterOwnerId:
        opts && 'filterOwnerId' in opts
          ? opts.filterOwnerId ?? null
          : module === 'workitems'
            ? state.workItemFilterOwnerId
            : null,
      workItemFilterProjectId:
        opts && 'filterProjectId' in opts
          ? opts.filterProjectId ?? null
          : module === 'workitems'
            ? state.workItemFilterProjectId
            : null,
    })),

  setPendingGoalPrompt: (prompt) => set({ pendingGoalPrompt: prompt }),

  clearWorkItemFilters: () =>
    set({ workItemFilterDeptId: null, workItemFilterOwnerId: null, workItemFilterProjectId: null }),

  showToast: (text, tone = 'info') => set({ toastMessage: { id: Date.now(), text, tone } }),
  clearToast: () => set({ toastMessage: null }),

  // ---- Signals ----
  parseDocumentFile: async (fileName, fileBase64) => {
    const actionKey = 'parse-document';
    set({ busyAction: actionKey });
    try {
      const parsed = await apiRequest<ParsedDocumentClientResult>('/documents/parse', {
        method: 'POST',
        body: { fileName, fileBase64 },
      });
      notifyActionSuccess(
        `已解析 ${parsed.fileName}（${parsed.format.toUpperCase()}，共提取 ${parsed.text.length} 字${parsed.pageCount ? ` / ${parsed.pageCount} 页` : ''}）`,
        'success'
      );
      return parsed;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  runAiAnalysisOnSignal: async (signalId) => {
    const actionKey = `analyze:${signalId}`;
    set({ busyAction: actionKey });
    try {
      await apiRequest(`/signals/${signalId}/analyze`, { method: 'POST' });
      await get().refreshBootstrap();
      notifyActionSuccess(`已完成 ${signalId} 的真实 AI 解析与严格七要素提取`, 'success');
    } catch (err) {
      notifyActionError(err);
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  uploadMeetingMinutes: async (params) => {
    const epoch = sessionEpoch;
    const actionKey = 'upload-minutes';
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{ signal: Signal }>('/signals/upload-minutes', {
        method: 'POST',
        body: params,
      });
      await get().refreshBootstrap();
      if (epoch === sessionEpoch && get().isAuthenticated) {
        set({ selectedSignalId: res.signal.id });
      }
      notifyActionSuccess(
        params.autoAnalyze
          ? `会议纪要已上传并由现场信息采集 Skill 完成 AI 解析 (${res.signal.id})`
          : `会议纪要已入库收件箱 (${res.signal.id})`,
        'success'
      );
      return res.signal;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  convertSignalToWorkItem: async (signalId, draft, projectId, allowPendingConfirmation) => {
    try {
      const res = await apiRequest<{ workItem: WorkItem; pendingConfirmation?: boolean }>(
        `/signals/${signalId}/convert`,
        {
          method: 'POST',
          body: { draft, projectId, allowPendingConfirmation: Boolean(allowPendingConfirmation) },
        }
      );
      await get().refreshBootstrap();
      notifyActionSuccess(
        res.pendingConfirmation
          ? `七要素尚不完整，已暂存为「待确认」任务 ${res.workItem.id}（未自动填充缺失项）`
          : `严格七要素核验通过，已创建正式任务 ${res.workItem.id}`,
        res.pendingConfirmation ? 'info' : 'success'
      );
      return res.workItem;
    } catch (err) {
      notifyActionError(err);
      return null;
    }
  },

  batchConvertSignalToWorkItems: async (signalId, items) => {
    const actionKey = `batch-convert:${signalId}`;
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{
        created: WorkItem[];
        createdDraftIndices: Array<{ draftIndex: number; workItemId: string; status: string }>;
        formalCount: number;
        pendingCount: number;
        skipped: Array<{ draftIndex: number; title: string; reason: string }>;
      }>(`/signals/${signalId}/convert-batch`, {
        method: 'POST',
        body: { items },
      });
      await get().refreshBootstrap();
      notifyActionSuccess(
        `批量生成 ${res.created.length} 条任务并已关联至同一次会议（正式任务 ${res.formalCount} 条${
          res.pendingCount > 0 ? `，待确认暂存 ${res.pendingCount} 条` : ''
        }${res.skipped.length > 0 ? `，跳过 ${res.skipped.length} 条` : ''}）`,
        'success'
      );
      return res;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  linkSignalToWorkItem: async (signalId, workItemId) => {
    try {
      await apiRequest(`/signals/${signalId}/link-workitem`, { method: 'POST', body: { workItemId } });
      await get().refreshBootstrap();
      notifyActionSuccess(`已将 ${signalId} 关联至任务 ${workItemId}`, 'success');
    } catch (err) {
      notifyActionError(err);
    }
  },

  linkSignalToProject: async (signalId, projectId) => {
    try {
      await apiRequest(`/signals/${signalId}/link-project`, { method: 'POST', body: { projectId } });
      await get().refreshBootstrap();
      notifyActionSuccess(`已将信号关联至项目 ${projectId}`, 'success');
    } catch (err) {
      notifyActionError(err);
    }
  },

  mergeDuplicateSignal: async (signalId, targetSignalId) => {
    try {
      await apiRequest(`/signals/${signalId}/merge`, { method: 'POST', body: { targetSignalId } });
      await get().refreshBootstrap();
      notifyActionSuccess(`已合并重复信号至 ${targetSignalId}`, 'success');
    } catch (err) {
      notifyActionError(err);
    }
  },

  ignoreSignal: async (signalId, reason) => {
    try {
      await apiRequest(`/signals/${signalId}/ignore`, { method: 'POST', body: { reason } });
      await get().refreshBootstrap();
      notifyActionSuccess(`已将 ${signalId} 标记为无需处理`, 'info');
    } catch (err) {
      notifyActionError(err);
    }
  },

  transferSignalToHuman: async (signalId, reviewerId, note) => {
    try {
      await apiRequest(`/signals/${signalId}/transfer`, { method: 'POST', body: { reviewerId, note } });
      await get().refreshBootstrap();
      notifyActionSuccess(`已转交指定人员进行人工判断`, 'info');
    } catch (err) {
      notifyActionError(err);
    }
  },

  submitManualSignal: async (title, content, _priority, sourceSystem = '人工提交') => {
    const epoch = sessionEpoch;
    try {
      const sig = await apiRequest<Signal>('/signals/ingest', {
        method: 'POST',
        body: { title, rawContent: content, sourceSystem },
      });
      await get().refreshBootstrap();
      if (epoch === sessionEpoch && get().isAuthenticated) {
        set({ selectedSignalId: sig.id });
      }
      notifyActionSuccess(`新信号 ${sig.id} 已持久化进入收件箱`, 'success');
    } catch (err) {
      notifyActionError(err);
    }
  },

  // ---- Discoveries ----
  synthesizeDiscoveriesWithAI: async () => {
    const epoch = sessionEpoch;
    const actionKey = 'synthesize-discoveries';
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{
        created: WorkDiscovery[];
        rejectedHallucinations?: Array<{ title: string; reason: string }>;
        skippedDuplicates?: string[];
      }>('/discoveries/synthesize', { method: 'POST' });
      await get().refreshBootstrap();
      if (res.created[0] && epoch === sessionEpoch && get().isAuthenticated) {
        set({ selectedDiscoveryId: res.created[0].id });
      }
      const rejected = res.rejectedHallucinations?.length || 0;
      const suffix = rejected > 0 ? `（已拦截 ${rejected} 条无事实依据建议）` : '';
      notifyActionSuccess(
        res.created.length > 0
          ? `全局调度主 Agent 基于库内真实数据新发现 ${res.created.length} 条建议${suffix}`
          : `已完成库内信号、任务与依赖分析，暂无新增未覆盖发现${suffix}`,
        'success'
      );
    } catch (err) {
      notifyActionError(err);
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  approveDiscoveryCreateProject: async (discoveryId, customProject, allowPendingConfirmation) => {
    try {
      const res = await apiRequest<{ project: Project; workItems: WorkItem[] }>(
        `/discoveries/${discoveryId}/approve-project`,
        { method: 'POST', body: { customProject, allowPendingConfirmation: Boolean(allowPendingConfirmation) } }
      );
      await get().refreshBootstrap();
      notifyActionSuccess(`已批准立项 ${res.project.id} 并生成 ${res.workItems.length} 项子任务`, 'success');
      return res.project;
    } catch (err) {
      notifyActionError(err);
      return null;
    }
  },

  approveDiscoveryCreateTask: async (discoveryId, draft, allowPendingConfirmation) => {
    try {
      const wi = await apiRequest<WorkItem>(`/discoveries/${discoveryId}/approve-task`, {
        method: 'POST',
        body: { draft, allowPendingConfirmation: Boolean(allowPendingConfirmation) },
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`已人工审批创建任务 ${wi.id}（状态：${wi.status}）`, 'success');
      return wi;
    } catch (err) {
      notifyActionError(err);
      return null;
    }
  },

  approveDiscoveryLinkExisting: async (discoveryId, targetWorkItemId, note) => {
    try {
      await apiRequest(`/discoveries/${discoveryId}/link-existing`, {
        method: 'POST',
        body: { workItemId: targetWorkItemId, note },
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`已审批将发现 ${discoveryId} 关联至任务 ${targetWorkItemId} 并归档证据`, 'success');
    } catch (err) {
      notifyActionError(err);
    }
  },

  ignoreDiscovery: async (discoveryId, reason) => {
    try {
      await apiRequest(`/discoveries/${discoveryId}/ignore`, { method: 'POST', body: { reason } });
      await get().refreshBootstrap();
      notifyActionSuccess(`已驳回/忽略 AI 发现 ${discoveryId}`, 'info');
    } catch (err) {
      notifyActionError(err);
    }
  },

  // ---- Projects ----
  createProject: async (input) => {
    try {
      const prj = await apiRequest<Project>('/projects', { method: 'POST', body: input });
      await get().refreshBootstrap();
      notifyActionSuccess(`已创建项目 ${prj.id}`, 'success');
      return prj;
    } catch (err) {
      notifyActionError(err);
      return null;
    }
  },

  createProjectWorkItem: async (projectId, input) => {
    try {
      const wi = await apiRequest<WorkItem>(`/projects/${projectId}/workitems`, { method: 'POST', body: input });
      await get().refreshBootstrap();
      notifyActionSuccess(
        wi.status === '待确认'
          ? `项目子任务 ${wi.id} 已暂存为「待确认」（待补齐七要素）`
          : `严格七要素核验通过，已创建项目子任务 ${wi.id}`,
        wi.status === '待确认' ? 'info' : 'success'
      );
      return wi;
    } catch (err) {
      notifyActionError(err);
      return null;
    }
  },

  updateProjectStatus: async (projectId, status) => {
    try {
      await apiRequest(`/projects/${projectId}/status`, { method: 'PATCH', body: { status } });
      await get().refreshBootstrap();
      notifyActionSuccess(`项目 ${projectId} 状态已更新为「${status}」`, 'info');
    } catch (err) {
      notifyActionError(err);
    }
  },

  // ---- Work Items ----
  createWorkItem: async (input) => {
    try {
      const wi = await apiRequest<WorkItem>('/workitems', { method: 'POST', body: input });
      await get().refreshBootstrap();
      notifyActionSuccess(
        wi.status === '待确认'
          ? `已暂存为「待确认」工作事项 ${wi.id}（七要素未齐，未进入正式执行）`
          : `严格七要素核验通过，已创建正式工作事项 ${wi.id}`,
        wi.status === '待确认' ? 'info' : 'success'
      );
      return wi;
    } catch (err) {
      notifyActionError(err);
      return null;
    }
  },

  updateWorkItem: async (workItemId, patch, auditDetail) => {
    try {
      await apiRequest(`/workitems/${workItemId}`, { method: 'PATCH', body: { patch, auditDetail } });
      await get().refreshBootstrap();
      notifyActionSuccess(auditDetail || `已更新 ${workItemId}`, 'success');
    } catch (err) {
      notifyActionError(err);
    }
  },

  deleteWorkItem: async (workItemId) => {
    const epoch = sessionEpoch;
    try {
      await apiRequest(`/workitems/${workItemId}`, { method: 'DELETE' });
      if (epoch === sessionEpoch && get().isAuthenticated) {
        set((s) => ({ selectedWorkItemId: s.selectedWorkItemId === workItemId ? null : s.selectedWorkItemId }));
      }
      await get().refreshBootstrap();
      notifyActionSuccess(`已删除任务 ${workItemId}`, 'info');
    } catch (err) {
      notifyActionError(err);
    }
  },

  toggleSubtask: async (workItemId, subtaskId) => {
    const wi = get().workItems.find((w) => w.id === workItemId);
    if (!wi) return;
    const subtasks = wi.subtasks.map((st) => (st.id === subtaskId ? { ...st, done: !st.done } : st));
    await get().updateWorkItem(workItemId, { subtasks }, `更新子任务勾选状态`);
  },

  addSubtask: async (workItemId, title, assigneeType, assigneeId) => {
    const wi = get().workItems.find((w) => w.id === workItemId);
    if (!wi) return;
    const subtasks = [...wi.subtasks, { id: `st-${Date.now()}`, title, done: false, assigneeType, assigneeId }];
    await get().updateWorkItem(workItemId, { subtasks }, `新增子任务「${title}」`);
  },

  addWorkItemComment: async (workItemId, content) => {
    const wi = get().workItems.find((w) => w.id === workItemId);
    if (!wi) return;
    const comments = [
      ...wi.comments,
      {
        id: `cm-${Date.now()}`,
        authorType: 'human' as const,
        authorId: get().currentUserId,
        content,
        createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
      },
    ];
    await get().updateWorkItem(workItemId, { comments }, `发表评论`);
  },

  addDependency: async (fromWorkItemId, toWorkItemId, type, note) => {
    try {
      await apiRequest('/dependencies', { method: 'POST', body: { fromWorkItemId, toWorkItemId, type, note } });
      await get().refreshBootstrap();
      notifyActionSuccess(`已建立依赖关系 ${fromWorkItemId} → ${toWorkItemId}`, 'success');
    } catch (err) {
      notifyActionError(err);
    }
  },

  removeDependency: async (depId) => {
    try {
      await apiRequest(`/dependencies/${depId}`, { method: 'DELETE' });
      await get().refreshBootstrap();
    } catch (err) {
      notifyActionError(err);
    }
  },

  acceptWorkItem: async (workItemId, approved, note) => {
    try {
      await apiRequest(`/workitems/${workItemId}/accept`, { method: 'POST', body: { approved, note } });
      await get().refreshBootstrap();
      notifyActionSuccess(
        approved ? `任务 ${workItemId} 验收通过并归档证据` : `任务 ${workItemId} 已退回继续修改`,
        approved ? 'success' : 'warning'
      );
    } catch (err) {
      notifyActionError(err);
    }
  },

  uploadWorkItemDeliverable: async (workItemId, params) => {
    const actionKey = `deliverable:${workItemId}`;
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{ evidence: Evidence }>(`/workitems/${workItemId}/deliverables`, {
        method: 'POST',
        body: params,
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`交付物「${res.evidence.title}」已归档至任务 ${workItemId}`, 'success');
      return res.evidence;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  runAiAcceptanceReview: async (workItemId, params) => {
    const actionKey = `ai-review:${workItemId}`;
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{ report: DeliverableReviewReport; evidence: Evidence }>(
        `/workitems/${workItemId}/ai-acceptance-review`,
        {
          method: 'POST',
          body: params || {},
        }
      );
      await get().refreshBootstrap();
      notifyActionSuccess(
        `AI 验收合规辅审完成：结论「${res.report.verdict}」（${res.report.complianceScore}分）`,
        res.report.verdict === '建议通过' ? 'success' : 'warning'
      );
      return res;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  // ---- Custom RBAC Roles & Project Members ----
  createCustomRole: async (input) => {
    const actionKey = 'rbac:create-role';
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{ role: Role }>('/rbac/roles', { method: 'POST', body: input });
      await get().refreshBootstrap();
      notifyActionSuccess(`已创建自定义角色「${res.role.name}」(${res.role.code})`, 'success');
      return res.role;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  updateCustomRole: async (roleId, patch) => {
    const actionKey = `rbac:update-role:${roleId}`;
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{ role: Role }>(`/rbac/roles/${roleId}`, { method: 'PATCH', body: patch });
      await get().refreshBootstrap();
      notifyActionSuccess(`已更新角色「${res.role.name}」权限策略`, 'success');
      return res.role;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  deleteCustomRole: async (roleId) => {
    const actionKey = `rbac:delete-role:${roleId}`;
    set({ busyAction: actionKey });
    try {
      await apiRequest(`/rbac/roles/${roleId}`, { method: 'DELETE' });
      await get().refreshBootstrap();
      notifyActionSuccess('已删除自定义角色', 'info');
      return true;
    } catch (err) {
      notifyActionError(err);
      return false;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  assignUserRole: async (userId, roleId) => {
    const actionKey = `rbac:assign-user:${userId}`;
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{ user: User; role: Role }>(`/users/${userId}/role`, {
        method: 'PATCH',
        body: { roleId },
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`已将 ${res.user.name} 角色调整为「${res.role.name}」`, 'success');
      return true;
    } catch (err) {
      notifyActionError(err);
      return false;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  fetchProjectEligibleMembers: async (projectId) => {
    try {
      const res = await apiRequest<{ candidates: EligibleProjectMember[] }>(
        `/projects/${projectId}/eligible-members`
      );
      return res.candidates || [];
    } catch (err) {
      notifyActionError(err);
      return [];
    }
  },

  addProjectMember: async (projectId, userId, projectRole) => {
    const actionKey = `project-member:add:${projectId}`;
    set({ busyAction: actionKey });
    try {
      await apiRequest(`/projects/${projectId}/members`, {
        method: 'POST',
        body: { userId, projectRole },
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`已授予项目 ${projectId} 跨部门成员权限`, 'success');
      return true;
    } catch (err) {
      notifyActionError(err);
      return false;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  removeProjectMember: async (projectId, userId) => {
    const actionKey = `project-member:remove:${projectId}:${userId}`;
    set({ busyAction: actionKey });
    try {
      await apiRequest(`/projects/${projectId}/members/${userId}`, { method: 'DELETE' });
      await get().refreshBootstrap();
      notifyActionSuccess(`已撤销项目 ${projectId} 成员授权`, 'info');
      return true;
    } catch (err) {
      notifyActionError(err);
      return false;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  recommendAssigneesForWorkItem: async (workItemId, requiredSkills) => {
    try {
      return await apiRequest<AssigneeRecommendationResult>(`/workitems/${workItemId}/recommend-assignees`, {
        method: 'POST',
        body: { requiredSkills },
      });
    } catch (err) {
      notifyActionError(err);
      return null;
    }
  },

  recommendAssigneesByDraft: async (params) => {
    try {
      return await apiRequest<AssigneeRecommendationResult>('/assignees/recommend', {
        method: 'POST',
        body: params,
      });
    } catch (err) {
      notifyActionError(err);
      return null;
    }
  },

  generateDynamicPlanForWorkItem: async (workItemId) => {
    const actionKey = `plan:${workItemId}`;
    set({ busyAction: actionKey });
    try {
      const plan = await apiRequest<DynamicPlanDraft>(`/workitems/${workItemId}/plan`, { method: 'POST' });
      await get().refreshBootstrap();
      notifyActionSuccess(`FlowPilot 调度 Skill 已动态拆解 ${plan.planNodes.length} 个 DAG 节点`, 'success');
      return plan;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  // ---- Executions ----
  startAgentExecution: async (workItemId, agentId, customPlan) => {
    const actionKey = `start:${workItemId}`;
    set({ busyAction: actionKey });
    try {
      let plan = customPlan;
      if (!plan) {
        const generated = await get().generateDynamicPlanForWorkItem(workItemId);
        if (!generated) return null;
        plan = generated;
      }
      const exec = await apiRequest<Execution>('/executions/start', {
        method: 'POST',
        body: { workItemId, agentId, plan },
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`已授权启动 Agent 执行批次 ${exec.id}`, 'success');
      return exec;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  advanceExecutionStep: async (executionId) => {
    const actionKey = `advance:${executionId}`;
    set({ busyAction: actionKey });
    try {
      await apiRequest(`/executions/${executionId}/advance`, { method: 'POST' });
      await get().refreshBootstrap();
    } catch (err) {
      notifyActionError(err);
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  approveExecutionStep: async (executionId, stepId, approved, comment) => {
    const actionKey = `approve:${executionId}:${stepId}`;
    set({ busyAction: actionKey });
    try {
      await apiRequest(`/executions/${executionId}/steps/${stepId}/approve`, {
        method: 'POST',
        body: { approved, comment },
      });
      await get().refreshBootstrap();
      notifyActionSuccess(
        approved ? '已批准高风险执行步骤，可继续推进执行' : '已驳回高风险执行步骤并记录审计日志',
        approved ? 'success' : 'warning'
      );
    } catch (err) {
      notifyActionError(err);
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  failExecutionStep: async (executionId, reason) => {
    try {
      await apiRequest(`/executions/${executionId}/fail`, { method: 'POST', body: { reason } });
      await get().refreshBootstrap();
      notifyActionSuccess(`已记录执行失败中断，可触发 AI 动态重规划或人工接管`, 'warning');
    } catch (err) {
      notifyActionError(err);
    }
  },

  replanFailedExecution: async (executionId) => {
    const actionKey = `replan:${executionId}`;
    set({ busyAction: actionKey });
    try {
      await apiRequest(`/executions/${executionId}/replan`, { method: 'POST' });
      await get().refreshBootstrap();
      notifyActionSuccess(`FlowPilot 调度 Skill 已完成失败动态重规划并恢复执行`, 'success');
    } catch (err) {
      notifyActionError(err);
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  pauseExecution: async (executionId, note) => {
    try {
      await apiRequest(`/executions/${executionId}/pause`, { method: 'POST', body: { note } });
      await get().refreshBootstrap();
      notifyActionSuccess(`已暂停执行 ${executionId}`, 'info');
    } catch (err) {
      notifyActionError(err);
    }
  },

  resumeExecution: async (executionId) => {
    try {
      await apiRequest(`/executions/${executionId}/resume`, { method: 'POST' });
      await get().refreshBootstrap();
      notifyActionSuccess(`已恢复执行 ${executionId}`, 'success');
    } catch (err) {
      notifyActionError(err);
    }
  },

  retryExecution: async (executionId) => {
    try {
      await apiRequest(`/executions/${executionId}/retry`, { method: 'POST' });
      await get().refreshBootstrap();
      notifyActionSuccess(`已触发重试 ${executionId}`, 'success');
    } catch (err) {
      notifyActionError(err);
    }
  },

  humanTakeoverExecution: async (executionId, newHumanUserId, note) => {
    try {
      await apiRequest(`/executions/${executionId}/takeover`, {
        method: 'POST',
        body: { newHumanUserId, note },
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`已将执行 ${executionId} 移交人工接管`, 'warning');
    } catch (err) {
      notifyActionError(err);
    }
  },

  // ---- Risks ----
  scanRisksAutomated: async (autoRemind, connectorId) => {
    const actionKey = 'risk-scan';
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{
        scannedWorkItems: number;
        newlyDetectedCount: number;
        autoActionsExecuted: string[];
        notificationsDispatched?: Array<{ deliveryStatus: string }>;
        skippedDuplicateCount?: number;
      }>('/risks/scan', { method: 'POST', body: { autoRemind, connectorId } });
      await get().refreshBootstrap();
      const dispatched = res.notificationsDispatched || [];
      const okCnt = dispatched.filter((n) => n.deliveryStatus === '发送成功').length;
      const cfgCnt = dispatched.filter((n) => n.deliveryStatus === '待配置连接器').length;
      const failCnt = dispatched.filter((n) => n.deliveryStatus === '发送失败').length;
      const skipCnt = res.skippedDuplicateCount || 0;
      notifyActionSuccess(
        `巡检 ${res.scannedWorkItems} 项任务：新发现 ${res.newlyDetectedCount} 条风险；催办/升级送达 ${okCnt}、待配置 ${cfgCnt}、失败 ${failCnt}、防重跳过 ${skipCnt}`,
        failCnt > 0 || cfgCnt > 0 ? 'warning' : 'success'
      );
    } catch (err) {
      notifyActionError(err);
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  handleRiskAction: async (riskId, actionType, payload) => {
    try {
      const updated = await apiRequest<RiskAlert>(`/risks/${riskId}/action`, {
        method: 'POST',
        body: { actionType, ...payload },
      });
      await get().refreshBootstrap();
      const last = updated.actionsTaken[updated.actionsTaken.length - 1];
      const statusSuffix = last?.deliveryStatus ? `（${last.deliveryStatus}）` : '';
      const tone =
        last?.deliveryStatus === '发送失败' || last?.deliveryStatus === '待配置连接器'
          ? 'warning'
          : last?.deliveryStatus === '已跳过(防重)'
            ? 'info'
            : 'success';
      notifyActionSuccess(`风险干预「${actionType}」已记录${statusSuffix}`, tone);
    } catch (err) {
      notifyActionError(err);
    }
  },

  // ---- Connectors & Workflows ----
  triggerConnectorSync: async (sourceId) => {
    try {
      const res = await apiRequest<{ message: string; delivered: boolean }>(`/connectors/${sourceId}/writeback`, {
        method: 'POST',
        body: { entityId: 'SYNC-PROBE', status: '连通性检查', summary: '连接器协议与回写契约验证' },
      });
      await get().refreshBootstrap();
      notifyActionSuccess(res.message, res.delivered ? 'success' : 'info');
    } catch (err) {
      notifyActionError(err);
    }
  },

  updateConnectorConfig: async (sourceId, patch) => {
    try {
      await apiRequest(`/connectors/${sourceId}`, { method: 'PATCH', body: patch });
      await get().refreshBootstrap();
      notifyActionSuccess(`连接器配置已落库保存`, 'success');
    } catch (err) {
      notifyActionError(err);
    }
  },

  testConnectorMapping: async (sourceId, payload, rules) => {
    try {
      return await apiRequest(`/connectors/${sourceId}/test-mapping`, {
        method: 'POST',
        body: { payload, rules },
      });
    } catch (err) {
      notifyActionError(err);
      return null;
    }
  },

  ingestConnectorWebhook: async (connectorCode, payload) => {
    try {
      const res = await apiRequest<{ signal: Signal; deduplicated: boolean }>(`/webhooks/${connectorCode}`, {
        method: 'POST',
        body: payload,
      });
      await get().refreshBootstrap();
      notifyActionSuccess(
        res.deduplicated
          ? `幂等命中：已复用既有信号 ${res.signal.id}`
          : `Webhook 映射成功，已生成收件箱信号 ${res.signal.id}`,
        'success'
      );
    } catch (err) {
      notifyActionError(err);
    }
  },

  saveWorkflow: async (wf) => {
    try {
      const saved = await apiRequest<WorkflowDefinition>('/workflows', { method: 'POST', body: wf });
      await get().refreshBootstrap();
      notifyActionSuccess(`低代码流程「${saved.name}」已保存 (v${saved.version})`, 'success');
      return saved;
    } catch (err) {
      notifyActionError(err);
      return null;
    }
  },

  publishWorkflow: async (workflowId) => {
    try {
      await apiRequest(`/workflows/${workflowId}/publish`, { method: 'POST' });
      await get().refreshBootstrap();
      notifyActionSuccess(`流程 ${workflowId} 已发布上线`, 'success');
    } catch (err) {
      notifyActionError(err);
    }
  },

  pauseWorkflow: async (workflowId) => {
    try {
      await apiRequest(`/workflows/${workflowId}/pause`, { method: 'POST' });
      await get().refreshBootstrap();
      notifyActionSuccess(`流程 ${workflowId} 已暂停运行`, 'info');
    } catch (err) {
      notifyActionError(err);
    }
  },

  resumeWorkflow: async (workflowId) => {
    try {
      await apiRequest(`/workflows/${workflowId}/resume`, { method: 'POST' });
      await get().refreshBootstrap();
      notifyActionSuccess(`流程 ${workflowId} 已恢复发布`, 'success');
    } catch (err) {
      notifyActionError(err);
    }
  },

  runWorkflow: async (workflowId, inputPayload, simulateTargetFailure = false) => {
    try {
      const run = await apiRequest<WorkflowRun>(`/workflows/${workflowId}/run`, {
        method: 'POST',
        body: { inputPayload, simulateTargetFailure },
      });
      await get().refreshBootstrap();
      const tone = run.status === '成功' ? 'success' : run.status === '等待审批' ? 'info' : 'warning';
      notifyActionSuccess(`流程运行记录 (${run.id})：状态 ${run.status}`, tone);
      return run;
    } catch (err) {
      notifyActionError(err);
      return null;
    }
  },

  decideWorkflowApproval: async (runId, approved, comment) => {
    try {
      const run = await apiRequest<WorkflowRun>(`/workflow-runs/${runId}/approve`, {
        method: 'POST',
        body: { approved, comment },
      });
      await get().refreshBootstrap();
      notifyActionSuccess(
        approved
          ? `已批准工作流 ${runId}，后续执行结果：${run.status}`
          : `已驳回工作流 ${runId}，流程状态：${run.status}`,
        run.status === '成功' ? 'success' : 'info'
      );
      return run;
    } catch (err) {
      notifyActionError(err);
      return null;
    }
  },

  generatePersonalSummaryWithAI: async (userId, includeDemo = false) => {
    const epoch = sessionEpoch;
    const actionKey = 'personal-summary';
    set({ busyAction: actionKey });
    try {
      const targetId = userId || get().currentUserId;
      const report = await apiRequest<PersonalSummaryReport>('/analytics/personal-summary', {
        method: 'POST',
        body: { userId: targetId, includeDemo },
      });
      if (epoch === sessionEpoch && get().isAuthenticated) {
        set((s) => ({ personalSummaries: { ...s.personalSummaries, [targetId]: report } }));
      }
      notifyActionSuccess(`已生成真实 AI 个人工作总结与价值台账 (${report.llmModel})`, 'success');
      return report;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  updateStrategicGoals: async (strategicGoals) => {
    const actionKey = 'org:strategic-goals';
    set({ busyAction: actionKey });
    try {
      await apiRequest<{ organization: Organization }>('/organization/strategic-goals', {
        method: 'PATCH',
        body: { strategicGoals },
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`企业战略目标已落库保存（共 ${strategicGoals.length} 项）`, 'success');
      return true;
    } catch (err) {
      notifyActionError(err);
      return false;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  updateUserProfile: async (userId, patch) => {
    const actionKey = `user:profile:${userId}`;
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{ user: User }>(`/users/${userId}/profile`, {
        method: 'PATCH',
        body: patch,
      });
      await get().refreshBootstrap();
      notifyActionSuccess(
        `已更新 ${res.user.name} 的技能与周工时能力画像（将实时影响智能选人评分）`,
        'success'
      );
      return true;
    } catch (err) {
      notifyActionError(err);
      return false;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  updateProject: async (projectId, patch) => {
    const actionKey = `project:update:${projectId}`;
    set({ busyAction: actionKey });
    try {
      const updated = await apiRequest<Project>(`/projects/${projectId}`, {
        method: 'PATCH',
        body: patch,
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`项目「${updated.name}」信息已保存并写入审计日志`, 'success');
      return updated;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  promoteCorrectionToRule: async (sampleId, rule) => {
    if (get().promotedCorrectionIds.includes(sampleId)) return false;
    const actionKey = `agent-rule:promote:${sampleId}`;
    set({ busyAction: actionKey });
    try {
      const saved = await apiRequest<AgentDistilledRule>('/agent-rules', {
        method: 'POST',
        body: { ...rule, sourceSampleId: sampleId },
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`已将规则「${saved.title}」持久化保存至 SQLite 规则库`, 'success');
      return true;
    } catch (err) {
      notifyActionError(err);
      return false;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  toggleDistilledRuleStatus: async (ruleId, nextStatus) => {
    const actionKey = `agent-rule:status:${ruleId}`;
    set({ busyAction: actionKey });
    try {
      await apiRequest<AgentDistilledRule>(`/agent-rules/${ruleId}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`规则 ${ruleId} 状态已持久化切换为「${nextStatus}」`, 'info');
      return true;
    } catch (err) {
      notifyActionError(err);
      return false;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  deleteDistilledRule: async (ruleId) => {
    const actionKey = `agent-rule:delete:${ruleId}`;
    set({ busyAction: actionKey });
    try {
      await apiRequest(`/agent-rules/${ruleId}`, { method: 'DELETE' });
      await get().refreshBootstrap();
      notifyActionSuccess(`已删除规则 ${ruleId}`, 'info');
      return true;
    } catch (err) {
      notifyActionError(err);
      return false;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  updateBridgePanelState: (patch) => {
    set((s) => ({
      bridgePanelState: { ...s.bridgePanelState, ...patch },
    }));
  },

  saveBridgePanelConfig: async () => {
    const actionKey = 'ext-config:bridge_storage';
    set({ busyAction: actionKey });
    try {
      await apiRequest('/extension-configs/bridge_storage', {
        method: 'PUT',
        body: { config: get().bridgePanelState },
      });
      await get().refreshBootstrap();
      notifyActionSuccess('桥接与存储架构非敏感配置已持久化至 SQLite 并记录审计日志', 'success');
      return true;
    } catch (err) {
      notifyActionError(err);
      return false;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  updateDirectorySsoPanelState: (patch) => {
    set((s) => ({
      directorySsoPanelState: { ...s.directorySsoPanelState, ...patch },
    }));
  },

  saveDirectorySsoConfig: async () => {
    const actionKey = 'ext-config:directory_sso';
    set({ busyAction: actionKey });
    try {
      await apiRequest('/extension-configs/directory_sso', {
        method: 'PUT',
        body: { config: get().directorySsoPanelState },
      });
      await get().refreshBootstrap();
      notifyActionSuccess('通讯录同步与 SSO 非敏感策略已持久化至 SQLite 并记录审计日志', 'success');
      return true;
    } catch (err) {
      notifyActionError(err);
      return false;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  applyDirectorySyncChanges: async (payload) => {
    const actionKey = `directory-sync:apply:${payload.providerId}`;
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{
        ok: boolean;
        createdDepartments: string[];
        createdUsers: string[];
        movedUsers: string[];
        deactivatedUsers: string[];
        appliedIds: string[];
      }>('/directory-sync/apply', {
        method: 'POST',
        body: payload,
      });
      await get().refreshBootstrap();
      notifyActionSuccess(
        `通讯录增量已真实落库组织架构：新增部门 ${res.createdDepartments.length} 个、新增成员 ${res.createdUsers.length} 人、调动 ${res.movedUsers.length} 人、停用 ${res.deactivatedUsers.length} 人`,
        'success'
      );
      return res;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  createConnector: async (payload) => {
    const actionKey = 'connector:create';
    set({ busyAction: actionKey });
    try {
      const created = await apiRequest<Source>('/connectors', {
        method: 'POST',
        body: payload,
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`已新增自定义连接器「${created.name}」并持久化至 SQLite`, 'success');
      return created;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  deleteConnector: async (sourceId) => {
    const actionKey = `connector:delete:${sourceId}`;
    set({ busyAction: actionKey });
    try {
      await apiRequest(`/connectors/${sourceId}`, { method: 'DELETE' });
      await get().refreshBootstrap();
      notifyActionSuccess('自定义连接器已删除并写入审计日志', 'info');
      return true;
    } catch (err) {
      notifyActionError(err);
      return false;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  createDepartment: async (payload) => {
    const actionKey = 'dept:create';
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{ department: Department }>('/departments', {
        method: 'POST',
        body: payload,
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`已新增部门「${res.department.name}」(${res.department.code})`, 'success');
      return res.department;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  updateDepartment: async (deptId, patch) => {
    const actionKey = `dept:update:${deptId}`;
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{ department: Department }>(`/departments/${deptId}`, {
        method: 'PATCH',
        body: patch,
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`已更新部门「${res.department.name}」配置`, 'success');
      return res.department;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  deleteDepartment: async (deptId) => {
    const actionKey = `dept:delete:${deptId}`;
    set({ busyAction: actionKey });
    try {
      await apiRequest(`/departments/${deptId}`, { method: 'DELETE' });
      await get().refreshBootstrap();
      notifyActionSuccess('已删除空部门并写入审计日志', 'info');
      return true;
    } catch (err) {
      notifyActionError(err);
      return false;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  createUser: async (payload) => {
    const actionKey = 'user:create';
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{ user: User }>('/users', {
        method: 'POST',
        body: payload,
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`已新增成员「${res.user.name}」(${res.user.email})`, 'success');
      return res.user;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  updateUserOrg: async (userId, patch) => {
    const actionKey = `user:org:${userId}`;
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<{ user: User }>(`/users/${userId}`, {
        method: 'PATCH',
        body: patch,
      });
      await get().refreshBootstrap();
      notifyActionSuccess(`已更新成员「${res.user.name}」组织与账号状态`, 'success');
      return res.user;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  deleteUser: async (userId) => {
    const actionKey = `user:delete:${userId}`;
    set({ busyAction: actionKey });
    try {
      await apiRequest(`/users/${userId}`, { method: 'DELETE' });
      await get().refreshBootstrap();
      notifyActionSuccess('已删除组织成员并写入审计日志', 'info');
      return true;
    } catch (err) {
      notifyActionError(err);
      return false;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  verifyAuditIntegrity: async () => {
    const actionKey = 'audit:verify-integrity';
    set({ busyAction: actionKey });
    try {
      const integrity = await apiRequest<AuditIntegrityStatus>('/audit-logs/integrity');
      set({ auditIntegrity: integrity });
      notifyActionSuccess(
        integrity.chainValid
          ? `审计哈希链实时校验通过（${integrity.chainedCount}/${integrity.totalCount} 条完整上链）`
          : `警告：审计哈希链检测到 ${integrity.brokenIds.length} 条异常记录`,
        integrity.chainValid ? 'success' : 'warning'
      );
      return integrity;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  deployDemoPack: async (packId: DemoPackId = 'enterprise_general') => {
    const actionKey = 'admin:deploy-demo-pack';
    set({ busyAction: actionKey });
    try {
      const res = await apiRequest<DemoPackDeployResult>('/admin/deploy-demo-pack', {
        method: 'POST',
        body: { packId },
      });
      set({
        dashboardIncludeDemo: false,
        dashboardDemoToggledByUser: true,
        lastDemoPackDeploy: res,
      });
      await get().refreshBootstrap();
      const extraDiscoveryText =
        res.discoveriesCount && res.discoveriesCount > 0 ? `、${res.discoveriesCount} 条 AI 业务发现` : '';
      notifyActionSuccess(
        `已切换【${res.packName}】：写入 ${res.projectsCount} 个跨部门项目、${res.meetingTasksCount} 条合规任务、${res.strategicGoalsCount} 项战略目标、${res.memberProfilesCount} 名岗位技能画像${extraDiscoveryText}`,
        'success'
      );
      return res;
    } catch (err) {
      notifyActionError(err);
      return null;
    } finally {
      clearBusyIfMatches(actionKey);
    }
  },

  resetDemoData: async () => {
    try {
      const res = await apiRequest<{ ok: boolean; preservedAuditCount?: number }>('/admin/reset', {
        method: 'POST',
      });
      set({ dashboardDemoToggledByUser: false, lastDemoPackDeploy: null });
      await get().refreshBootstrap();
      notifyActionSuccess(
        `演示业务数据已重置（${res.preservedAuditCount ?? 0} 条历史审计日志受只追加保护已完整保留）`,
        'info'
      );
    } catch (err) {
      notifyActionError(err);
    }
  },
  };
});

// Permanent store-level fallback ensures 401 always clears global auth state even outside App mount window.
subscribeUnauthorized((message) => {
  useAppStore.getState().handleUnauthorized(message);
});
