import { Department, Priority, Project, SevenElementsDraft, User, WorkItem, WorkItemStatus } from '../../src/types/domain';

export interface SevenElementsValidationResult {
  valid: boolean;
  missingFields: string[];
  uncertainFields: string[];
  validationErrors: string[];
}

export const FORMAL_EXECUTION_STATUSES: readonly WorkItemStatus[] = [
  '待开始', '进行中', '等待协作', '阻塞', '待验收', '已完成',
] as const;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_PRIORITIES: Priority[] = ['P0', 'P1', 'P2', 'P3'];
const UNCERTAIN_PATTERN = /(待定|待确认|未知|不确定|TBD|TODO|暂定|未明确|待补充|\?\?)/i;

export function isFormalWorkItemStatus(status: string | null | undefined): boolean {
  return Boolean(status && (FORMAL_EXECUTION_STATUSES as readonly string[]).includes(status));
}

export function hasUncertainPlaceholder(value: string | null | undefined): boolean {
  return Boolean(value && UNCERTAIN_PATTERN.test(value.trim()));
}

export function isValidIsoDate(dateStr: string | null | undefined): boolean {
  const s = (dateStr || '').trim();
  if (!ISO_DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return !Number.isNaN(dt.getTime()) && dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

export function validateSevenElements(
  input: {
    objective?: string | null;
    ownerId?: string | null;
    startDate?: string | null;
    dueDate?: string | null;
    priority?: string | null;
    acceptanceCriteria?: string | null;
    projectId?: string | null;
  },
  context?: { users?: User[]; projects?: Project[] }
): SevenElementsValidationResult {
  const missingFields: string[] = [];
  const uncertainFields: string[] = [];
  const validationErrors: string[] = [];

  const checkField = (label: string, raw: string | null | undefined, validate?: (val: string) => string | null): string => {
    const val = (raw || '').trim();
    if (!val) { missingFields.push(label); return ''; }
    if (UNCERTAIN_PATTERN.test(val)) { uncertainFields.push(label); return val; }
    const err = validate?.(val);
    if (err) validationErrors.push(err);
    return val;
  };

  checkField('目标', input.objective, (v) => (v.length < 4 ? '任务目标过于简略（至少 4 个字符）' : null));
  checkField('责任人', input.ownerId, (v) => (context?.users && !context.users.some((u) => u.id === v && u.active) ? `指定责任人 ${v} 不存在或未启用` : null));
  const startDate = checkField('开始时间', input.startDate, (v) => (!isValidIsoDate(v) ? '开始时间格式无效，必须为有效 YYYY-MM-DD 日期' : null));
  const dueDate = checkField('截止时间', input.dueDate, (v) => (!isValidIsoDate(v) ? '截止时间格式无效，必须为有效 YYYY-MM-DD 日期' : null));
  if (startDate && dueDate && isValidIsoDate(startDate) && isValidIsoDate(dueDate) && startDate > dueDate) {
    validationErrors.push(`逻辑冲突：开始时间（${startDate}）不能晚于截止时间（${dueDate}）`);
  }
  checkField('优先级', input.priority, (v) => (!VALID_PRIORITIES.includes(v as Priority) ? `优先级 ${v} 无效，必须为 P0/P1/P2/P3` : null));
  checkField('交付标准', input.acceptanceCriteria, (v) => (v.length < 4 ? '交付标准过于简略，无法作为可验收依据' : null));
  checkField('关联项目', input.projectId, (v) => (context?.projects && !context.projects.some((p) => p.id === v) ? `关联项目 ${v} 不存在` : null));

  return {
    valid: missingFields.length === 0 && uncertainFields.length === 0 && validationErrors.length === 0,
    missingFields, uncertainFields, validationErrors,
  };
}

export function formatSevenElementsError(check: SevenElementsValidationResult, prefix = '七要素不完整'): string {
  const parts: string[] = [];
  if (check.missingFields.length > 0) parts.push(`缺失[${check.missingFields.join('、')}]`);
  if (check.uncertainFields.length > 0) parts.push(`不确定[${check.uncertainFields.join('、')}]`);
  if (check.validationErrors.length > 0) parts.push(`校验错误[${check.validationErrors.join('；')}]`);
  return `${prefix}：${parts.join('，') || '请补齐全部七要素'}`;
}

export function validateWorkItemSubtasks(subtasks: WorkItem['subtasks'] | undefined, context?: { users?: User[] }): string[] {
  if (!Array.isArray(subtasks)) return [];
  const errors: string[] = [];
  subtasks.forEach((st, idx) => {
    const label = `子项 #${idx + 1}`;
    const title = String(st.title || '').trim();
    if (!title) errors.push(`${label} 标题不能为空`);
    else if (UNCERTAIN_PATTERN.test(title)) errors.push(`${label} 标题包含待定/不确定占位词`);

    const assigneeId = String(st.assigneeId || '').trim();
    if (assigneeId) {
      if (UNCERTAIN_PATTERN.test(assigneeId)) errors.push(`${label} 执行人包含不确定占位词`);
      else if (st.assigneeType !== 'agent' && context?.users && !context.users.some((u) => u.id === assigneeId && u.active)) {
        errors.push(`${label} 执行人 ${assigneeId} 不存在或未启用`);
      }
    }

    const sDate = String(st.startDate || '').trim();
    const dDate = String(st.dueDate || '').trim();
    if (sDate && !isValidIsoDate(sDate)) errors.push(`${label} 开始时间格式无效（需 YYYY-MM-DD）`);
    if (dDate && !isValidIsoDate(dDate)) errors.push(`${label} 截止时间格式无效（需 YYYY-MM-DD）`);
    if (sDate && dDate && isValidIsoDate(sDate) && isValidIsoDate(dDate) && sDate > dDate) {
      errors.push(`${label} 开始时间（${sDate}）不能晚于截止时间（${dDate}）`);
    }
  });
  return errors;
}

export function validateProjectCreationInput(
  input: { name?: string | null; objective?: string | null; ownerId?: string | null; departmentId?: string | null; startDate?: string | null; endDate?: string | null; priority?: string | null },
  context: { users: User[]; departments: Department[] }
): string[] {
  const errors: string[] = [];
  const name = String(input.name || '').trim();
  const objective = String(input.objective || '').trim();
  const ownerId = String(input.ownerId || '').trim();
  const departmentId = String(input.departmentId || '').trim();
  const startDate = String(input.startDate || '').trim();
  const endDate = String(input.endDate || '').trim();
  const priority = String(input.priority || '').trim();

  if (!name) errors.push('项目名称不能为空');
  else if (UNCERTAIN_PATTERN.test(name)) errors.push('项目名称不能包含待定/不确定占位词');
  if (!objective) errors.push('项目目标不能为空');
  else if (UNCERTAIN_PATTERN.test(objective)) errors.push('项目目标不能包含待定/不确定占位词');

  if (!ownerId) errors.push('项目负责人不能为空（禁止静默自动指派）');
  else if (UNCERTAIN_PATTERN.test(ownerId)) errors.push('项目负责人不能为待定/不确定值');
  else if (!context.users.some((u) => u.id === ownerId && u.active)) errors.push(`项目负责人 ${ownerId} 不存在或未启用（禁止编造）`);

  if (!departmentId || !context.departments.some((d) => d.id === departmentId)) errors.push('所属部门必须为真实存在的组织部门');

  if (!startDate) errors.push('项目开始日期不能为空（禁止静默默认填充）');
  else if (UNCERTAIN_PATTERN.test(startDate)) errors.push('项目开始日期不能为待定值');
  else if (!isValidIsoDate(startDate)) errors.push('项目开始日期格式无效，必须为有效 YYYY-MM-DD');

  if (!endDate) errors.push('项目结束日期不能为空（禁止静默默认填充）');
  else if (UNCERTAIN_PATTERN.test(endDate)) errors.push('项目结束日期不能为待定值');
  else if (!isValidIsoDate(endDate)) errors.push('项目结束日期格式无效，必须为有效 YYYY-MM-DD');

  if (startDate && endDate && isValidIsoDate(startDate) && isValidIsoDate(endDate) && startDate > endDate) {
    errors.push(`项目开始日期（${startDate}）不能晚于结束日期（${endDate}）`);
  }

  if (!priority) errors.push('项目优先级不能为空');
  else if (!VALID_PRIORITIES.includes(priority as Priority)) errors.push(`项目优先级 ${priority} 无效，必须为 P0/P1/P2/P3`);

  return errors;
}

export function normalizeSevenElementsDraft(
  raw: Partial<SevenElementsDraft>,
  context?: { users?: User[]; projects?: Project[] }
): SevenElementsDraft {
  const rawPriority = String(raw.priority || '').trim();
  const normalizedPriority = VALID_PRIORITIES.includes(rawPriority as Priority) ? (rawPriority as Priority) : ('' as Priority);
  const validation = validateSevenElements(
    { objective: raw.objective, ownerId: raw.ownerId, startDate: raw.startDate, dueDate: raw.dueDate, priority: rawPriority, acceptanceCriteria: raw.acceptanceCriteria, projectId: raw.projectId },
    context
  );
  return {
    title: (raw.title || '').trim(),
    objective: (raw.objective || '').trim(),
    ownerId: (raw.ownerId || '').trim(),
    assigneeType: raw.assigneeType === 'agent' ? 'agent' : 'human',
    assigneeId: (raw.assigneeId || raw.ownerId || '').trim(),
    startDate: (raw.startDate || '').trim(),
    dueDate: (raw.dueDate || '').trim(),
    priority: normalizedPriority,
    acceptanceCriteria: (raw.acceptanceCriteria || '').trim(),
    projectId: raw.projectId ? String(raw.projectId).trim() : null,
    sourceExcerpt: raw.sourceExcerpt ? String(raw.sourceExcerpt).trim().slice(0, 220) : undefined,
    missingFields: validation.missingFields,
    uncertainFields: validation.uncertainFields,
    validationErrors: validation.validationErrors,
  };
}
