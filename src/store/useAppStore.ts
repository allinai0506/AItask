import { create } from 'zustand';
import {
  SEED_APPROVALS,
  SEED_DISCOVERIES,
  SEED_EVENTS,
  SEED_EVIDENCE,
  SEED_EXECUTIONS,
  SEED_METRIC_DEFINITIONS,
  SEED_RISK_ALERTS,
} from '../data/seedAiAndGovernance';
import {
  SEED_AGENTS,
  SEED_DEPARTMENTS,
  SEED_ORGANIZATION,
  SEED_ROLES,
  SEED_SOURCES,
  SEED_USERS,
} from '../data/seedOrgAndSources';
import {
  SEED_DEPENDENCIES,
  SEED_PROJECTS,
  SEED_SIGNALS,
  SEED_WORK_ITEMS,
} from '../data/seedWorkAndProjects';
import { apiRequest, setMemoryAuthToken } from '../services/apiClient';
import {
  Agent,
  Approval,
  AssigneeRecommendationResult,
  AuditEvent,
  AuditIntegrityStatus,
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
  RiskAlert,
  Role,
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

export interface AuthRuntimeStatus {
  mode: 'production' | 'development' | 'test';
  allowTestAccounts: boolean;
  demoResetAllowed?: boolean;
  requiresAdminClaim: boolean;
  sessionTtlMinutes: number;
  sessionIdleMinutes: number;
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
  llmStatus: LLMStatusInfo;
  auditIntegrity?: AuditIntegrityStatus | null;
  currentUser: User;
  currentRole: Role;
  permissions: string[];
  rbacMatrix?: RoleMatrixEntry[];
}

export interface AppState {
  activeModule: NavModule;
  viewportMode: ViewportMode;
  isAuthenticated: boolean;
  authStatus: AuthRuntimeStatus | null;
  authError: string | null;
  currentUserId: string;
  currentRole: Role | null;
  permissions: string[];
  rbacMatrix: RoleMatrixEntry[];
  auditIntegrity: AuditIntegrityStatus | null;
  isBootstrapping: boolean;
  busyAction: string | null;
  llmStatus: LLMStatusInfo | null;

  selectedWorkItemId: string | null;
  selectedProjectId: string | null;
  selectedSignalId: string | null;
  selectedDiscoveryId: string | null;
  selectedRiskId: string | null;
  workItemFilterDeptId: string | null;
  workItemFilterOwnerId: string | null;
  workItemFilterProjectId: string | null;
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

  checkAuthStatus: () => Promise<void>;
  loginWithPassword: (identifier: string, password: string) => Promise<boolean>;
  logout: () => Promise<void>;
  handleUnauthorized: (message?: string) => void;
  changePassword: (currentPassword: string, newPassword: string) => Promise<{ ok: boolean; error?: string }>;
  claimProductionAdmin: (newPassword: string) => Promise<{ ok: boolean; adminEmail?: string; error?: string }>;
  refreshBootstrap: () => Promise<void>;
  setViewportMode: (mode: ViewportMode) => void;
  navigate: (
    module: NavModule,
    opts?: {
      workItemId?: string | null;
      projectId?: string | null;
      signalId?: string | null;
      discoveryId?: string | null;
      riskId?: string | null;
      filterDeptId?: string | null;
      filterOwnerId?: string | null;
      filterProjectId?: string | null;
    }
  ) => void;
  clearWorkItemFilters: () => void;
  showToast: (text: string, tone?: 'info' | 'success' | 'warning') => void;
  clearToast: () => void;

  // Signals & Field Info Collection Skill
  runAiAnalysisOnSignal: (signalId: string) => Promise<void>;
  uploadMeetingMinutes: (params: {
    fileName: string;
    title: string;
    content: string;
    sourceSystem: '腾讯会议' | '会议纪要';
    autoAnalyze: boolean;
  }) => Promise<Signal | null>;
  convertSignalToWorkItem: (
    signalId: string,
    draft: SevenElementsDraft,
    projectId: string | null,
    allowPendingConfirmation?: boolean
  ) => Promise<WorkItem | null>;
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
  recommendAssigneesForWorkItem: (workItemId: string, requiredSkills?: string[]) => Promise<AssigneeRecommendationResult | null>;
  generateDynamicPlanForWorkItem: (workItemId: string) => Promise<DynamicPlanDraft | null>;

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
  updateConnectorConfig: (sourceId: string, patch: Partial<Source>) => Promise<void>;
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

  resetDemoData: () => Promise<void>;
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const useAppStore = create<AppState>()((set, get) => ({
  activeModule: 'dashboard',
  viewportMode: 'pc',
  isAuthenticated: false,
  authStatus: null,
  authError: null,
  currentUserId: '',
  currentRole: null,
  permissions: [],
  rbacMatrix: [],
  auditIntegrity: null,
  isBootstrapping: true,
  busyAction: null,
  llmStatus: null,

  selectedWorkItemId: null,
  selectedProjectId: null,
  selectedSignalId: null,
  selectedDiscoveryId: null,
  selectedRiskId: null,
  workItemFilterDeptId: null,
  workItemFilterOwnerId: null,
  workItemFilterProjectId: null,
  toastMessage: null,

  // Fallback shapes overwritten on authenticated /bootstrap load (UI is gated by isAuthenticated)
  organization: SEED_ORGANIZATION,
  departments: SEED_DEPARTMENTS,
  roles: SEED_ROLES,
  users: SEED_USERS,
  agents: SEED_AGENTS,
  sources: SEED_SOURCES,
  signals: SEED_SIGNALS,
  workItems: SEED_WORK_ITEMS,
  projects: SEED_PROJECTS,
  dependencies: SEED_DEPENDENCIES,
  executions: SEED_EXECUTIONS,
  evidence: SEED_EVIDENCE,
  approvals: SEED_APPROVALS,
  events: SEED_EVENTS,
  metricDefinitions: SEED_METRIC_DEFINITIONS,
  discoveries: SEED_DISCOVERIES,
  riskAlerts: SEED_RISK_ALERTS,
  workflows: [],
  workflowRuns: [],
  transactions: [],
  personalSummaries: {},

  checkAuthStatus: async () => {
    try {
      const status = await apiRequest<AuthRuntimeStatus>('/auth/status');
      set({ authStatus: status });
    } catch (err) {
      set({
        authError: `无法连接认证服务：${errText(err)}`,
      });
    } finally {
      set({ isBootstrapping: false });
    }
  },

  loginWithPassword: async (identifier, password) => {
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
      setMemoryAuthToken(loginRes.token);
      set({
        currentUserId: loginRes.user.id,
        currentRole: loginRes.role,
        permissions: loginRes.permissions,
      });
      await get().refreshBootstrap();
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
      setMemoryAuthToken(null);
      set({
        isAuthenticated: false,
        currentUserId: '',
        currentRole: null,
        permissions: [],
        authError: errText(err),
      });
      return false;
    } finally {
      set({ busyAction: null });
    }
  },

  logout: async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // Ignore error if session was already expired or revoked server-side
    }
    setMemoryAuthToken(null);
    set({
      isAuthenticated: false,
      currentUserId: '',
      currentRole: null,
      permissions: [],
      authError: null,
      activeModule: 'dashboard',
      viewportMode: 'pc',
      selectedWorkItemId: null,
      selectedProjectId: null,
      toastMessage: null,
    });
    await get().checkAuthStatus();
  },

  handleUnauthorized: (message) => {
    setMemoryAuthToken(null);
    set({
      isAuthenticated: false,
      currentUserId: '',
      currentRole: null,
      permissions: [],
      authError: message || '服务端会话已失效或超时，请重新登录',
      viewportMode: 'pc',
      toastMessage: null,
    });
    if (!get().authStatus) {
      void get().checkAuthStatus();
    }
  },

  changePassword: async (currentPassword, newPassword) => {
    set({ busyAction: 'auth:change-password' });
    try {
      await apiRequest('/auth/change-password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      get().showToast('密码已更新，其余历史会话已自动失效', 'success');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errText(err) };
    } finally {
      set({ busyAction: null });
    }
  },

  claimProductionAdmin: async (newPassword) => {
    set({ busyAction: 'auth:claim-admin', authError: null });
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
      set({ busyAction: null });
    }
  },

  refreshBootstrap: async () => {
    const data = await apiRequest<BootstrapPayload>('/bootstrap');
    set((state) => ({
      organization: data.organization,
      departments: data.departments,
      roles: data.roles,
      users: data.users,
      agents: data.agents,
      sources: data.sources,
      signals: data.signals,
      workItems: data.workItems,
      projects: data.projects,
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
      llmStatus: data.llmStatus,
      auditIntegrity: data.auditIntegrity ?? null,
      currentUserId: data.currentUser.id,
      currentRole: data.currentRole,
      permissions: data.permissions,
      rbacMatrix: data.rbacMatrix || [],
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
    }));
  },

  setViewportMode: (mode) => set({ viewportMode: mode }),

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

  clearWorkItemFilters: () =>
    set({ workItemFilterDeptId: null, workItemFilterOwnerId: null, workItemFilterProjectId: null }),

  showToast: (text, tone = 'info') => set({ toastMessage: { id: Date.now(), text, tone } }),
  clearToast: () => set({ toastMessage: null }),

  // ---- Signals ----
  runAiAnalysisOnSignal: async (signalId) => {
    set({ busyAction: `analyze:${signalId}` });
    try {
      await apiRequest(`/signals/${signalId}/analyze`, { method: 'POST' });
      await get().refreshBootstrap();
      get().showToast(`已完成 ${signalId} 的真实 AI 解析与严格七要素提取`, 'success');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    } finally {
      set({ busyAction: null });
    }
  },

  uploadMeetingMinutes: async (params) => {
    set({ busyAction: 'upload-minutes' });
    try {
      const res = await apiRequest<{ signal: Signal }>('/signals/upload-minutes', {
        method: 'POST',
        body: params,
      });
      await get().refreshBootstrap();
      set({ selectedSignalId: res.signal.id });
      get().showToast(
        params.autoAnalyze
          ? `会议纪要已上传并由现场信息采集 Skill 完成 AI 解析 (${res.signal.id})`
          : `会议纪要已入库收件箱 (${res.signal.id})`,
        'success'
      );
      return res.signal;
    } catch (err) {
      get().showToast(errText(err), 'warning');
      return null;
    } finally {
      set({ busyAction: null });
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
      get().showToast(
        res.pendingConfirmation
          ? `七要素尚不完整，已暂存为「待确认」任务 ${res.workItem.id}（未自动填充缺失项）`
          : `严格七要素核验通过，已创建正式任务 ${res.workItem.id}`,
        res.pendingConfirmation ? 'info' : 'success'
      );
      return res.workItem;
    } catch (err) {
      get().showToast(errText(err), 'warning');
      return null;
    }
  },

  linkSignalToWorkItem: async (signalId, workItemId) => {
    try {
      await apiRequest(`/signals/${signalId}/link-workitem`, { method: 'POST', body: { workItemId } });
      await get().refreshBootstrap();
      get().showToast(`已将 ${signalId} 关联至任务 ${workItemId}`, 'success');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  linkSignalToProject: async (signalId, projectId) => {
    try {
      await apiRequest(`/signals/${signalId}/link-project`, { method: 'POST', body: { projectId } });
      await get().refreshBootstrap();
      get().showToast(`已将信号关联至项目 ${projectId}`, 'success');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  mergeDuplicateSignal: async (signalId, targetSignalId) => {
    try {
      await apiRequest(`/signals/${signalId}/merge`, { method: 'POST', body: { targetSignalId } });
      await get().refreshBootstrap();
      get().showToast(`已合并重复信号至 ${targetSignalId}`, 'success');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  ignoreSignal: async (signalId, reason) => {
    try {
      await apiRequest(`/signals/${signalId}/ignore`, { method: 'POST', body: { reason } });
      await get().refreshBootstrap();
      get().showToast(`已将 ${signalId} 标记为无需处理`, 'info');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  transferSignalToHuman: async (signalId, reviewerId, note) => {
    try {
      await apiRequest(`/signals/${signalId}/transfer`, { method: 'POST', body: { reviewerId, note } });
      await get().refreshBootstrap();
      get().showToast(`已转交指定人员进行人工判断`, 'info');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  submitManualSignal: async (title, content, _priority, sourceSystem = '人工提交') => {
    try {
      const sig = await apiRequest<Signal>('/signals/ingest', {
        method: 'POST',
        body: { title, rawContent: content, sourceSystem },
      });
      await get().refreshBootstrap();
      set({ selectedSignalId: sig.id });
      get().showToast(`新信号 ${sig.id} 已持久化进入收件箱`, 'success');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  // ---- Discoveries ----
  synthesizeDiscoveriesWithAI: async () => {
    set({ busyAction: 'synthesize-discoveries' });
    try {
      const res = await apiRequest<{
        created: WorkDiscovery[];
        rejectedHallucinations?: Array<{ title: string; reason: string }>;
        skippedDuplicates?: string[];
      }>('/discoveries/synthesize', { method: 'POST' });
      await get().refreshBootstrap();
      if (res.created[0]) set({ selectedDiscoveryId: res.created[0].id });
      const rejected = res.rejectedHallucinations?.length || 0;
      const suffix = rejected > 0 ? `（已拦截 ${rejected} 条无事实依据建议）` : '';
      get().showToast(
        res.created.length > 0
          ? `全局调度主 Agent 基于库内真实数据新发现 ${res.created.length} 条建议${suffix}`
          : `已完成库内信号、任务与依赖分析，暂无新增未覆盖发现${suffix}`,
        'success'
      );
    } catch (err) {
      get().showToast(errText(err), 'warning');
    } finally {
      set({ busyAction: null });
    }
  },

  approveDiscoveryCreateProject: async (discoveryId, customProject, allowPendingConfirmation) => {
    try {
      const res = await apiRequest<{ project: Project; workItems: WorkItem[] }>(
        `/discoveries/${discoveryId}/approve-project`,
        { method: 'POST', body: { customProject, allowPendingConfirmation: Boolean(allowPendingConfirmation) } }
      );
      await get().refreshBootstrap();
      get().showToast(`已批准立项 ${res.project.id} 并生成 ${res.workItems.length} 项子任务`, 'success');
      return res.project;
    } catch (err) {
      get().showToast(errText(err), 'warning');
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
      get().showToast(`已人工审批创建任务 ${wi.id}（状态：${wi.status}）`, 'success');
      return wi;
    } catch (err) {
      get().showToast(errText(err), 'warning');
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
      get().showToast(`已审批将发现 ${discoveryId} 关联至任务 ${targetWorkItemId} 并归档证据`, 'success');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  ignoreDiscovery: async (discoveryId, reason) => {
    try {
      await apiRequest(`/discoveries/${discoveryId}/ignore`, { method: 'POST', body: { reason } });
      await get().refreshBootstrap();
      get().showToast(`已驳回/忽略 AI 发现 ${discoveryId}`, 'info');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  // ---- Projects ----
  createProject: async (input) => {
    try {
      const prj = await apiRequest<Project>('/projects', { method: 'POST', body: input });
      await get().refreshBootstrap();
      get().showToast(`已创建项目 ${prj.id}`, 'success');
      return prj;
    } catch (err) {
      get().showToast(errText(err), 'warning');
      return null;
    }
  },

  createProjectWorkItem: async (projectId, input) => {
    try {
      const wi = await apiRequest<WorkItem>(`/projects/${projectId}/workitems`, { method: 'POST', body: input });
      await get().refreshBootstrap();
      get().showToast(
        wi.status === '待确认'
          ? `项目子任务 ${wi.id} 已暂存为「待确认」（待补齐七要素）`
          : `严格七要素核验通过，已创建项目子任务 ${wi.id}`,
        wi.status === '待确认' ? 'info' : 'success'
      );
      return wi;
    } catch (err) {
      get().showToast(errText(err), 'warning');
      return null;
    }
  },

  updateProjectStatus: async (projectId, status) => {
    try {
      await apiRequest(`/projects/${projectId}/status`, { method: 'PATCH', body: { status } });
      await get().refreshBootstrap();
      get().showToast(`项目 ${projectId} 状态已更新为「${status}」`, 'info');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  // ---- Work Items ----
  createWorkItem: async (input) => {
    try {
      const wi = await apiRequest<WorkItem>('/workitems', { method: 'POST', body: input });
      await get().refreshBootstrap();
      get().showToast(
        wi.status === '待确认'
          ? `已暂存为「待确认」工作事项 ${wi.id}（七要素未齐，未进入正式执行）`
          : `严格七要素核验通过，已创建正式工作事项 ${wi.id}`,
        wi.status === '待确认' ? 'info' : 'success'
      );
      return wi;
    } catch (err) {
      get().showToast(errText(err), 'warning');
      return null;
    }
  },

  updateWorkItem: async (workItemId, patch, auditDetail) => {
    try {
      await apiRequest(`/workitems/${workItemId}`, { method: 'PATCH', body: { patch, auditDetail } });
      await get().refreshBootstrap();
      get().showToast(auditDetail || `已更新 ${workItemId}`, 'success');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  deleteWorkItem: async (workItemId) => {
    try {
      await apiRequest(`/workitems/${workItemId}`, { method: 'DELETE' });
      set((s) => ({ selectedWorkItemId: s.selectedWorkItemId === workItemId ? null : s.selectedWorkItemId }));
      await get().refreshBootstrap();
      get().showToast(`已删除任务 ${workItemId}`, 'info');
    } catch (err) {
      get().showToast(errText(err), 'warning');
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
      get().showToast(`已建立依赖关系 ${fromWorkItemId} → ${toWorkItemId}`, 'success');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  removeDependency: async (depId) => {
    try {
      await apiRequest(`/dependencies/${depId}`, { method: 'DELETE' });
      await get().refreshBootstrap();
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  acceptWorkItem: async (workItemId, approved, note) => {
    try {
      await apiRequest(`/workitems/${workItemId}/accept`, { method: 'POST', body: { approved, note } });
      await get().refreshBootstrap();
      get().showToast(
        approved ? `任务 ${workItemId} 验收通过并归档证据` : `任务 ${workItemId} 已退回继续修改`,
        approved ? 'success' : 'warning'
      );
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  recommendAssigneesForWorkItem: async (workItemId, requiredSkills) => {
    try {
      return await apiRequest<AssigneeRecommendationResult>(`/workitems/${workItemId}/recommend-assignees`, {
        method: 'POST',
        body: { requiredSkills },
      });
    } catch (err) {
      get().showToast(errText(err), 'warning');
      return null;
    }
  },

  generateDynamicPlanForWorkItem: async (workItemId) => {
    set({ busyAction: `plan:${workItemId}` });
    try {
      const plan = await apiRequest<DynamicPlanDraft>(`/workitems/${workItemId}/plan`, { method: 'POST' });
      await get().refreshBootstrap();
      get().showToast(`FlowPilot 调度 Skill 已动态拆解 ${plan.planNodes.length} 个 DAG 节点`, 'success');
      return plan;
    } catch (err) {
      get().showToast(errText(err), 'warning');
      return null;
    } finally {
      set({ busyAction: null });
    }
  },

  // ---- Executions ----
  startAgentExecution: async (workItemId, agentId, customPlan) => {
    set({ busyAction: `start:${workItemId}` });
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
      get().showToast(`已授权启动 Agent 执行批次 ${exec.id}`, 'success');
      return exec;
    } catch (err) {
      get().showToast(errText(err), 'warning');
      return null;
    } finally {
      set({ busyAction: null });
    }
  },

  advanceExecutionStep: async (executionId) => {
    set({ busyAction: `advance:${executionId}` });
    try {
      await apiRequest(`/executions/${executionId}/advance`, { method: 'POST' });
      await get().refreshBootstrap();
    } catch (err) {
      get().showToast(errText(err), 'warning');
    } finally {
      set({ busyAction: null });
    }
  },

  approveExecutionStep: async (executionId, stepId, approved, comment) => {
    set({ busyAction: `approve:${executionId}:${stepId}` });
    try {
      await apiRequest(`/executions/${executionId}/steps/${stepId}/approve`, {
        method: 'POST',
        body: { approved, comment },
      });
      await get().refreshBootstrap();
      get().showToast(
        approved ? '已批准高风险执行步骤，可继续推进执行' : '已驳回高风险执行步骤并记录审计日志',
        approved ? 'success' : 'warning'
      );
    } catch (err) {
      get().showToast(errText(err), 'warning');
    } finally {
      set({ busyAction: null });
    }
  },

  failExecutionStep: async (executionId, reason) => {
    try {
      await apiRequest(`/executions/${executionId}/fail`, { method: 'POST', body: { reason } });
      await get().refreshBootstrap();
      get().showToast(`已记录执行失败中断，可触发 AI 动态重规划或人工接管`, 'warning');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  replanFailedExecution: async (executionId) => {
    set({ busyAction: `replan:${executionId}` });
    try {
      await apiRequest(`/executions/${executionId}/replan`, { method: 'POST' });
      await get().refreshBootstrap();
      get().showToast(`FlowPilot 调度 Skill 已完成失败动态重规划并恢复执行`, 'success');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    } finally {
      set({ busyAction: null });
    }
  },

  pauseExecution: async (executionId, note) => {
    try {
      await apiRequest(`/executions/${executionId}/pause`, { method: 'POST', body: { note } });
      await get().refreshBootstrap();
      get().showToast(`已暂停执行 ${executionId}`, 'info');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  resumeExecution: async (executionId) => {
    try {
      await apiRequest(`/executions/${executionId}/resume`, { method: 'POST' });
      await get().refreshBootstrap();
      get().showToast(`已恢复执行 ${executionId}`, 'success');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  retryExecution: async (executionId) => {
    try {
      await apiRequest(`/executions/${executionId}/retry`, { method: 'POST' });
      await get().refreshBootstrap();
      get().showToast(`已触发重试 ${executionId}`, 'success');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  humanTakeoverExecution: async (executionId, newHumanUserId, note) => {
    try {
      await apiRequest(`/executions/${executionId}/takeover`, {
        method: 'POST',
        body: { newHumanUserId, note },
      });
      await get().refreshBootstrap();
      get().showToast(`已将执行 ${executionId} 移交人工接管`, 'warning');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  // ---- Risks ----
  scanRisksAutomated: async (autoRemind, connectorId) => {
    set({ busyAction: 'risk-scan' });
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
      get().showToast(
        `巡检 ${res.scannedWorkItems} 项任务：新发现 ${res.newlyDetectedCount} 条风险；催办/升级送达 ${okCnt}、待配置 ${cfgCnt}、失败 ${failCnt}、防重跳过 ${skipCnt}`,
        failCnt > 0 || cfgCnt > 0 ? 'warning' : 'success'
      );
    } catch (err) {
      get().showToast(errText(err), 'warning');
    } finally {
      set({ busyAction: null });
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
      get().showToast(`风险干预「${actionType}」已记录${statusSuffix}`, tone);
    } catch (err) {
      get().showToast(errText(err), 'warning');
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
      get().showToast(res.message, res.delivered ? 'success' : 'info');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  updateConnectorConfig: async (sourceId, patch) => {
    try {
      await apiRequest(`/connectors/${sourceId}`, { method: 'PATCH', body: patch });
      await get().refreshBootstrap();
      get().showToast(`连接器配置已落库保存`, 'success');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  testConnectorMapping: async (sourceId, payload, rules) => {
    try {
      return await apiRequest(`/connectors/${sourceId}/test-mapping`, {
        method: 'POST',
        body: { payload, rules },
      });
    } catch (err) {
      get().showToast(errText(err), 'warning');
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
      get().showToast(
        res.deduplicated
          ? `幂等命中：已复用既有信号 ${res.signal.id}`
          : `Webhook 映射成功，已生成收件箱信号 ${res.signal.id}`,
        'success'
      );
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  saveWorkflow: async (wf) => {
    try {
      const saved = await apiRequest<WorkflowDefinition>('/workflows', { method: 'POST', body: wf });
      await get().refreshBootstrap();
      get().showToast(`低代码流程「${saved.name}」已保存 (v${saved.version})`, 'success');
      return saved;
    } catch (err) {
      get().showToast(errText(err), 'warning');
      return null;
    }
  },

  publishWorkflow: async (workflowId) => {
    try {
      await apiRequest(`/workflows/${workflowId}/publish`, { method: 'POST' });
      await get().refreshBootstrap();
      get().showToast(`流程 ${workflowId} 已发布上线`, 'success');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  pauseWorkflow: async (workflowId) => {
    try {
      await apiRequest(`/workflows/${workflowId}/pause`, { method: 'POST' });
      await get().refreshBootstrap();
      get().showToast(`流程 ${workflowId} 已暂停运行`, 'info');
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },

  resumeWorkflow: async (workflowId) => {
    try {
      await apiRequest(`/workflows/${workflowId}/resume`, { method: 'POST' });
      await get().refreshBootstrap();
      get().showToast(`流程 ${workflowId} 已恢复发布`, 'success');
    } catch (err) {
      get().showToast(errText(err), 'warning');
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
      get().showToast(`流程运行记录 (${run.id})：状态 ${run.status}`, tone);
      return run;
    } catch (err) {
      get().showToast(errText(err), 'warning');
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
      get().showToast(
        approved
          ? `已批准工作流 ${runId}，后续执行结果：${run.status}`
          : `已驳回工作流 ${runId}，流程状态：${run.status}`,
        run.status === '成功' ? 'success' : 'info'
      );
      return run;
    } catch (err) {
      get().showToast(errText(err), 'warning');
      return null;
    }
  },

  generatePersonalSummaryWithAI: async (userId, includeDemo = false) => {
    set({ busyAction: 'personal-summary' });
    try {
      const targetId = userId || get().currentUserId;
      const report = await apiRequest<PersonalSummaryReport>('/analytics/personal-summary', {
        method: 'POST',
        body: { userId: targetId, includeDemo },
      });
      set((s) => ({ personalSummaries: { ...s.personalSummaries, [targetId]: report } }));
      get().showToast(`已生成真实 AI 个人工作总结与价值台账 (${report.llmModel})`, 'success');
      return report;
    } catch (err) {
      get().showToast(errText(err), 'warning');
      return null;
    } finally {
      set({ busyAction: null });
    }
  },

  resetDemoData: async () => {
    try {
      const res = await apiRequest<{ ok: boolean; preservedAuditCount?: number }>('/admin/reset', {
        method: 'POST',
      });
      await get().refreshBootstrap();
      get().showToast(
        `演示业务数据已重置（${res.preservedAuditCount ?? 0} 条历史审计日志受只追加保护已完整保留）`,
        'info'
      );
    } catch (err) {
      get().showToast(errText(err), 'warning');
    }
  },
}));
