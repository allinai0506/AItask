import {
  Department,
  Priority,
  Project,
  SevenElementsDraft,
  User,
  WorkItem,
  WorkItemStatus,
} from '../../src/types/domain';

export interface SevenElementsValidationResult {
  valid: boolean;
  missingFields: string[];
  uncertainFields: string[];
  validationErrors: string[];
}

export const FORMAL_EXECUTION_STATUSES: readonly WorkItemStatus[] = [
  '待开始',
  '进行中',
  '等待协作',
  '阻塞',
  '待验收',
  '已完成',
] as const;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_PRIORITIES: Priority[] = ['P0', 'P1', 'P2', 'P3'];
const UNCERTAIN_PATTERN = /(待定|待确认|未知|不确定|TBD|TODO|暂定|未明确|待补充|\?\?)/i;

export function isFormalWorkItemStatus(status: string | null | undefined): boolean {
  if (!status) return false;
  return (FORMAL_EXECUTION_STATUSES as readonly string[]).includes(status);
}

export function hasUncertainPlaceholder(value: string | null | undefined): boolean {
  if (!value) return false;
  return UNCERTAIN_PATTERN.test(value.trim());
}

export function isValidIsoDate(dateStr: string | null | undefined): boolean {
  const s = (dateStr || '').trim();
  if (!ISO_DATE_RE.test(s)) return false;
  const [yStr, mStr, dStr] = s.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() + 1 === m &&
    dt.getUTCDate() === d
  );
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
  context?: {
    users?: User[];
    projects?: Project[];
  }
): SevenElementsValidationResult {
  const missingFields: string[] = [];
  const uncertainFields: string[] = [];
  const validationErrors: string[] = [];

  // 1. 目标 (objective)
  const objective = (input.objective || '').trim();
  if (!objective) {
    missingFields.push('目标');
  } else if (UNCERTAIN_PATTERN.test(objective)) {
    uncertainFields.push('目标');
  } else if (objective.length < 4) {
    validationErrors.push('任务目标过于简略（至少 4 个字符）');
  }

  // 2. 责任人 (ownerId)
  const ownerId = (input.ownerId || '').trim();
  if (!ownerId) {
    missingFields.push('责任人');
  } else if (UNCERTAIN_PATTERN.test(ownerId)) {
    uncertainFields.push('责任人');
  } else if (context?.users && !context.users.some((u) => u.id === ownerId && u.active)) {
    validationErrors.push(`指定责任人 ${ownerId} 不存在或未启用`);
  }

  // 3. 开始时间 (startDate)
  const startDate = (input.startDate || '').trim();
  if (!startDate) {
    missingFields.push('开始时间');
  } else if (UNCERTAIN_PATTERN.test(startDate)) {
    uncertainFields.push('开始时间');
  } else if (!isValidIsoDate(startDate)) {
    validationErrors.push('开始时间格式无效，必须为有效 YYYY-MM-DD 日期');
  }

  // 4. 截止时间 (dueDate)
  const dueDate = (input.dueDate || '').trim();
  if (!dueDate) {
    missingFields.push('截止时间');
  } else if (UNCERTAIN_PATTERN.test(dueDate)) {
    uncertainFields.push('截止时间');
  } else if (!isValidIsoDate(dueDate)) {
    validationErrors.push('截止时间格式无效，必须为有效 YYYY-MM-DD 日期');
  }

  // Date consistency check: startDate <= dueDate
  if (startDate && dueDate && isValidIsoDate(startDate) && isValidIsoDate(dueDate) && startDate > dueDate) {
    validationErrors.push(`逻辑冲突：开始时间（${startDate}）不能晚于截止时间（${dueDate}）`);
  }

  // 5. 优先级 (priority)
  const priority = (input.priority || '').trim() as Priority;
  if (!priority) {
    missingFields.push('优先级');
  } else if (UNCERTAIN_PATTERN.test(priority)) {
    uncertainFields.push('优先级');
  } else if (!VALID_PRIORITIES.includes(priority)) {
    validationErrors.push(`优先级 ${priority} 无效，必须为 P0/P1/P2/P3`);
  }

  // 6. 交付标准 (acceptanceCriteria)
  const acceptanceCriteria = (input.acceptanceCriteria || '').trim();
  if (!acceptanceCriteria) {
    missingFields.push('交付标准');
  } else if (UNCERTAIN_PATTERN.test(acceptanceCriteria)) {
    uncertainFields.push('交付标准');
  } else if (acceptanceCriteria.length < 4) {
    validationErrors.push('交付标准过于简略，无法作为可验收依据');
  }

  // 7. 关联项目 (projectId)
  const projectId = (input.projectId || '').trim();
  if (!projectId) {
    missingFields.push('关联项目');
  } else if (UNCERTAIN_PATTERN.test(projectId)) {
    uncertainFields.push('关联项目');
  } else if (context?.projects && !context.projects.some((p) => p.id === projectId)) {
    validationErrors.push(`关联项目 ${projectId} 不存在`);
  }

  const valid =
    missingFields.length === 0 &&
    uncertainFields.length === 0 &&
    validationErrors.length === 0;

  return { valid, missingFields, uncertainFields, validationErrors };
}

export function formatSevenElementsError(
  check: SevenElementsValidationResult,
  prefix = '七要素不完整'
): string {
  const parts: string[] = [];
  if (check.missingFields.length > 0) parts.push(`缺失[${check.missingFields.join('、')}]`);
  if (check.uncertainFields.length > 0) parts.push(`不确定[${check.uncertainFields.join('、')}]`);
  if (check.validationErrors.length > 0) parts.push(`校验错误[${check.validationErrors.join('；')}]`);
  return `${prefix}：${parts.join('，') || '请补齐全部七要素'}`;
}

export function validateWorkItemSubtasks(
  subtasks: WorkItem['subtasks'] | undefined,
  context?: { users?: User[] }
): string[] {
  if (!Array.isArray(subtasks)) return [];
  const errors: string[] = [];
  subtasks.forEach((st, idx) => {
    const label = `子项 #${idx + 1}`;
    const title = String(st.title || '').trim();
    if (!title) {
      errors.push(`${label} 标题不能为空`);
    } else if (UNCERTAIN_PATTERN.test(title)) {
      errors.push(`${label} 标题包含待定/不确定占位词`);
    }
    const assigneeId = String(st.assigneeId || '').trim();
    if (assigneeId) {
      if (UNCERTAIN_PATTERN.test(assigneeId)) {
        errors.push(`${label} 执行人包含不确定占位词`);
      } else if (
        st.assigneeType !== 'agent' &&
        context?.users &&
        !context.users.some((u) => u.id === assigneeId && u.active)
      ) {
        errors.push(`${label} 执行人 ${assigneeId} 不存在或未启用`);
      }
    }
    const sDate = String(st.startDate || '').trim();
    const dDate = String(st.dueDate || '').trim();
    if (sDate && !isValidIsoDate(sDate)) {
      errors.push(`${label} 开始时间格式无效（需 YYYY-MM-DD）`);
    }
    if (dDate && !isValidIsoDate(dDate)) {
      errors.push(`${label} 截止时间格式无效（需 YYYY-MM-DD）`);
    }
    if (sDate && dDate && isValidIsoDate(sDate) && isValidIsoDate(dDate) && sDate > dDate) {
      errors.push(`${label} 开始时间（${sDate}）不能晚于截止时间（${dDate}）`);
    }
  });
  return errors;
}

export function validateProjectCreationInput(
  input: {
    name?: string | null;
    objective?: string | null;
    ownerId?: string | null;
    departmentId?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    priority?: string | null;
  },
  context: {
    users: User[];
    departments: Department[];
  }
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

  if (!ownerId) {
    errors.push('项目负责人不能为空（禁止静默自动指派）');
  } else if (UNCERTAIN_PATTERN.test(ownerId)) {
    errors.push('项目负责人不能为待定/不确定值');
  } else if (!context.users.some((u) => u.id === ownerId && u.active)) {
    errors.push(`项目负责人 ${ownerId} 不存在或未启用（禁止编造）`);
  }

  if (!departmentId || !context.departments.some((d) => d.id === departmentId)) {
    errors.push('所属部门必须为真实存在的组织部门');
  }

  if (!startDate) {
    errors.push('项目开始日期不能为空（禁止静默默认填充）');
  } else if (UNCERTAIN_PATTERN.test(startDate)) {
    errors.push('项目开始日期不能为待定值');
  } else if (!isValidIsoDate(startDate)) {
    errors.push('项目开始日期格式无效，必须为有效 YYYY-MM-DD');
  }

  if (!endDate) {
    errors.push('项目结束日期不能为空（禁止静默默认填充）');
  } else if (UNCERTAIN_PATTERN.test(endDate)) {
    errors.push('项目结束日期不能为待定值');
  } else if (!isValidIsoDate(endDate)) {
    errors.push('项目结束日期格式无效，必须为有效 YYYY-MM-DD');
  }

  if (startDate && endDate && isValidIsoDate(startDate) && isValidIsoDate(endDate) && startDate > endDate) {
    errors.push(`项目开始日期（${startDate}）不能晚于结束日期（${endDate}）`);
  }

  if (!priority) {
    errors.push('项目优先级不能为空');
  } else if (!VALID_PRIORITIES.includes(priority as Priority)) {
    errors.push(`项目优先级 ${priority} 无效，必须为 P0/P1/P2/P3`);
  }

  return errors;
}

export function normalizeSevenElementsDraft(
  raw: Partial<SevenElementsDraft>,
  context?: { users?: User[]; projects?: Project[] }
): SevenElementsDraft {
  const rawPriority = String(raw.priority || '').trim();
  const normalizedPriority = VALID_PRIORITIES.includes(rawPriority as Priority)
    ? (rawPriority as Priority)
    : ('' as Priority);

  const validation = validateSevenElements(
    {
      objective: raw.objective,
      ownerId: raw.ownerId,
      startDate: raw.startDate,
      dueDate: raw.dueDate,
      priority: rawPriority,
      acceptanceCriteria: raw.acceptanceCriteria,
      projectId: raw.projectId,
    },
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
