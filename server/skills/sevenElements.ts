import { Priority, Project, SevenElementsDraft, User } from '../../src/types/domain';

export interface SevenElementsValidationResult {
  valid: boolean;
  missingFields: string[];
  uncertainFields: string[];
  validationErrors: string[];
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_PRIORITIES: Priority[] = ['P0', 'P1', 'P2', 'P3'];
const UNCERTAIN_PATTERN = /(待定|待确认|未知|不确定|TBD|TODO|暂定|\?\?)/i;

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
  } else if (!ISO_DATE_RE.test(startDate) || Number.isNaN(Date.parse(`${startDate}T00:00:00Z`))) {
    validationErrors.push('开始时间格式无效，必须为 YYYY-MM-DD');
  }

  // 4. 截止时间 (dueDate)
  const dueDate = (input.dueDate || '').trim();
  if (!dueDate) {
    missingFields.push('截止时间');
  } else if (UNCERTAIN_PATTERN.test(dueDate)) {
    uncertainFields.push('截止时间');
  } else if (!ISO_DATE_RE.test(dueDate) || Number.isNaN(Date.parse(`${dueDate}T00:00:00Z`))) {
    validationErrors.push('截止时间格式无效，必须为 YYYY-MM-DD');
  }

  // Date consistency check: startDate <= dueDate
  if (
    startDate &&
    dueDate &&
    ISO_DATE_RE.test(startDate) &&
    ISO_DATE_RE.test(dueDate) &&
    startDate > dueDate
  ) {
    validationErrors.push(`逻辑冲突：开始时间（${startDate}）不能晚于截止时间（${dueDate}）`);
  }

  // 5. 优先级 (priority)
  const priority = (input.priority || '').trim() as Priority;
  if (!priority) {
    missingFields.push('优先级');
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

export function normalizeSevenElementsDraft(
  raw: Partial<SevenElementsDraft>,
  context?: { users?: User[]; projects?: Project[] }
): SevenElementsDraft {
  const validation = validateSevenElements(
    {
      objective: raw.objective,
      ownerId: raw.ownerId,
      startDate: raw.startDate,
      dueDate: raw.dueDate,
      priority: raw.priority,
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
    priority: VALID_PRIORITIES.includes(raw.priority as Priority) ? (raw.priority as Priority) : 'P2',
    acceptanceCriteria: (raw.acceptanceCriteria || '').trim(),
    projectId: raw.projectId ? String(raw.projectId).trim() : null,
    missingFields: validation.missingFields,
    uncertainFields: validation.uncertainFields,
    validationErrors: validation.validationErrors,
  };
}
