import { ExecutionStep, WorkItem } from '../../src/types/domain';

/**
 * Safe, deterministic recursive-descent AST expression parser & evaluator for DAG conditional branches.
 * Security guarantees:
 * - Zero dynamic code execution (no eval, no Function constructor, no vm).
 * - Blocks prototype-chain access (__proto__, constructor, prototype).
 * - Rejects function calls, assignment operators, semicolons, and script injection payloads.
 * - Enforces maximum expression length and AST recursion depth.
 */

const MAX_EXPR_LENGTH = 1000;
const MAX_AST_DEPTH = 20;
const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const UNSAFE_CODE_INJECTION_PATTERN =
  /(?:__proto__|constructor|prototype|\bprocess\b|\bglobal\b|\bglobalThis\b|\brequire\b|\bimport\b|\beval\b|\bFunction\b|\breturn\b|\bwhile\b|\bfor\b|;|=>|`|\$\{)/i;

type TokenType =
  | 'LPAREN'
  | 'RPAREN'
  | 'LBRACKET'
  | 'RBRACKET'
  | 'COMMA'
  | 'AND'
  | 'OR'
  | 'NOT'
  | 'OP'
  | 'STRING'
  | 'NUMBER'
  | 'BOOLEAN'
  | 'NULL'
  | 'IDENT'
  | 'EOF';

interface Token {
  type: TokenType;
  value: string;
  pos: number;
}

type AstNode =
  | { kind: 'literal'; value: unknown }
  | { kind: 'array'; elements: AstNode[] }
  | { kind: 'path'; segments: string[]; raw: string }
  | { kind: 'not'; operand: AstNode }
  | { kind: 'logical'; op: '&&' | '||'; left: AstNode; right: AstNode }
  | {
      kind: 'compare';
      op: '==' | '!=' | '>' | '>=' | '<' | '<=' | 'in' | 'contains' | 'startsWith';
      left: AstNode;
      right: AstNode;
    };

export class UnsafeConditionExpressionError extends Error {
  public readonly code: string;
  constructor(message: string, code = 'UNSAFE_CONDITION_EXPRESSION') {
    super(message);
    this.name = 'UnsafeConditionExpressionError';
    this.code = code;
  }
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    // Skip whitespace
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Reject dangerous characters immediately
    if (ch === ';' || ch === '`' || ch === '{' || ch === '}') {
      throw new UnsafeConditionExpressionError(`条件表达式包含非法字符「${ch}」`, 'INVALID_CONDITION_SYNTAX');
    }

    if (ch === '(') {
      tokens.push({ type: 'LPAREN', value: '(', pos: i });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'RPAREN', value: ')', pos: i });
      i += 1;
      continue;
    }
    if (ch === '[') {
      tokens.push({ type: 'LBRACKET', value: '[', pos: i });
      i += 1;
      continue;
    }
    if (ch === ']') {
      tokens.push({ type: 'RBRACKET', value: ']', pos: i });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'COMMA', value: ',', pos: i });
      i += 1;
      continue;
    }

    // Two-character operators
    const two = input.slice(i, i + 2);
    if (two === '&&') {
      tokens.push({ type: 'AND', value: '&&', pos: i });
      i += 2;
      continue;
    }
    if (two === '||') {
      tokens.push({ type: 'OR', value: '||', pos: i });
      i += 2;
      continue;
    }
    if (two === '==' || two === '!=' || two === '>=' || two === '<=') {
      tokens.push({ type: 'OP', value: two, pos: i });
      i += 2;
      continue;
    }

    if (ch === '>' || ch === '<') {
      tokens.push({ type: 'OP', value: ch, pos: i });
      i += 1;
      continue;
    }

    if (ch === '!') {
      tokens.push({ type: 'NOT', value: '!', pos: i });
      i += 1;
      continue;
    }

    // Single '=' assignment is forbidden
    if (ch === '=') {
      throw new UnsafeConditionExpressionError('条件表达式禁止使用赋值运算符「=」，请使用「==」进行比较');
    }

    // Chinese logical operators
    if (ch === '且') {
      tokens.push({ type: 'AND', value: '&&', pos: i });
      i += 1;
      continue;
    }
    if (ch === '或') {
      tokens.push({ type: 'OR', value: '||', pos: i });
      i += 1;
      continue;
    }

    // String literals ('...' or "...")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;
      let buf = '';
      let closed = false;
      while (i < input.length) {
        const curr = input[i];
        if (curr === '\\' && i + 1 < input.length) {
          buf += input[i + 1];
          i += 2;
          continue;
        }
        if (curr === quote) {
          closed = true;
          i += 1;
          break;
        }
        buf += curr;
        i += 1;
      }
      if (!closed) {
        throw new UnsafeConditionExpressionError('条件表达式字符串字面量未闭合', 'INVALID_CONDITION_SYNTAX');
      }
      tokens.push({ type: 'STRING', value: buf, pos: start });
      continue;
    }

    // Number literals (including negative numbers when preceded by start/operator/paren/bracket/comma)
    const prev = tokens[tokens.length - 1];
    const canBeNegative =
      ch === '-' &&
      i + 1 < input.length &&
      /[0-9]/.test(input[i + 1]) &&
      (!prev ||
        prev.type === 'OP' ||
        prev.type === 'LPAREN' ||
        prev.type === 'LBRACKET' ||
        prev.type === 'COMMA' ||
        prev.type === 'AND' ||
        prev.type === 'OR' ||
        prev.type === 'NOT');

    if (/[0-9]/.test(ch) || canBeNegative) {
      const start = i;
      if (ch === '-') i += 1;
      let dotCount = 0;
      while (i < input.length && (/[0-9]/.test(input[i]) || input[i] === '.')) {
        if (input[i] === '.') {
          dotCount += 1;
          if (dotCount > 1) break;
        }
        i += 1;
      }
      tokens.push({ type: 'NUMBER', value: input.slice(start, i), pos: start });
      continue;
    }

    // Identifiers, dotted paths (e.g., steps.STEP-2A.output.activeBlockerCount), or keywords
    if (/[a-zA-Z_]/.test(ch)) {
      const start = i;
      while (i < input.length && /[a-zA-Z0-9_.\-]/.test(input[i])) {
        i += 1;
      }
      const raw = input.slice(start, i);
      if (raw === 'true' || raw === 'false') {
        tokens.push({ type: 'BOOLEAN', value: raw, pos: start });
      } else if (raw === 'null') {
        tokens.push({ type: 'NULL', value: raw, pos: start });
      } else if (raw === 'and' || raw === 'AND') {
        tokens.push({ type: 'AND', value: '&&', pos: start });
      } else if (raw === 'or' || raw === 'OR') {
        tokens.push({ type: 'OR', value: '||', pos: start });
      } else if (raw === 'not' || raw === 'NOT') {
        tokens.push({ type: 'NOT', value: '!', pos: start });
      } else if (raw === 'in' || raw === 'contains' || raw === 'startsWith') {
        tokens.push({ type: 'OP', value: raw, pos: start });
      } else {
        tokens.push({ type: 'IDENT', value: raw, pos: start });
      }
      continue;
    }

    throw new UnsafeConditionExpressionError(
      `条件表达式在位置 ${i} 出现无法解析的符号「${ch}」`,
      'INVALID_CONDITION_SYNTAX'
    );
  }

  tokens.push({ type: 'EOF', value: '', pos: input.length });
  return tokens;
}

class AstParser {
  private index = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.index] || { type: 'EOF', value: '', pos: -1 };
  }

  private consume(): Token {
    const tok = this.peek();
    this.index += 1;
    return tok;
  }

  public parse(): AstNode {
    const node = this.parseOr(0);
    if (this.peek().type !== 'EOF') {
      const unexpected = this.peek();
      if (unexpected.type === 'LPAREN') {
        throw new UnsafeConditionExpressionError('条件表达式禁止函数调用语法');
      }
      throw new UnsafeConditionExpressionError(
        `条件表达式存在多余标记「${unexpected.value}」`,
        'INVALID_CONDITION_SYNTAX'
      );
    }
    return node;
  }

  private parseOr(depth: number): AstNode {
    if (depth > MAX_AST_DEPTH) {
      throw new UnsafeConditionExpressionError('条件表达式嵌套层级超过安全上限');
    }
    let left = this.parseAnd(depth + 1);
    while (this.peek().type === 'OR') {
      this.consume();
      const right = this.parseAnd(depth + 1);
      left = { kind: 'logical', op: '||', left, right };
    }
    return left;
  }

  private parseAnd(depth: number): AstNode {
    if (depth > MAX_AST_DEPTH) {
      throw new UnsafeConditionExpressionError('条件表达式嵌套层级超过安全上限');
    }
    let left = this.parseNot(depth + 1);
    while (this.peek().type === 'AND') {
      this.consume();
      const right = this.parseNot(depth + 1);
      left = { kind: 'logical', op: '&&', left, right };
    }
    return left;
  }

  private parseNot(depth: number): AstNode {
    if (depth > MAX_AST_DEPTH) {
      throw new UnsafeConditionExpressionError('条件表达式嵌套层级超过安全上限');
    }
    if (this.peek().type === 'NOT') {
      this.consume();
      return { kind: 'not', operand: this.parseNot(depth + 1) };
    }
    return this.parseComparison(depth + 1);
  }

  private parseComparison(depth: number): AstNode {
    const left = this.parsePrimary(depth + 1);
    if (this.peek().type === 'OP') {
      const op = this.consume().value as
        | '=='
        | '!='
        | '>'
        | '>='
        | '<'
        | '<='
        | 'in'
        | 'contains'
        | 'startsWith';
      const right = this.parsePrimary(depth + 1);
      return { kind: 'compare', op, left, right };
    }
    return left;
  }

  private parsePrimary(depth: number): AstNode {
    if (depth > MAX_AST_DEPTH) {
      throw new UnsafeConditionExpressionError('条件表达式嵌套层级超过安全上限');
    }
    const tok = this.peek();

    if (tok.type === 'LPAREN') {
      this.consume();
      const inner = this.parseOr(depth + 1);
      if (this.peek().type !== 'RPAREN') {
        throw new UnsafeConditionExpressionError('条件表达式缺少闭合右括号「)」', 'INVALID_CONDITION_SYNTAX');
      }
      this.consume();
      return inner;
    }

    if (tok.type === 'LBRACKET') {
      this.consume();
      const elements: AstNode[] = [];
      if (this.peek().type !== 'RBRACKET') {
        elements.push(this.parsePrimary(depth + 1));
        while (this.peek().type === 'COMMA') {
          this.consume();
          elements.push(this.parsePrimary(depth + 1));
        }
      }
      if (this.peek().type !== 'RBRACKET') {
        throw new UnsafeConditionExpressionError('条件表达式数组字面量缺少闭合「]」', 'INVALID_CONDITION_SYNTAX');
      }
      this.consume();
      return { kind: 'array', elements };
    }

    if (tok.type === 'STRING') {
      this.consume();
      return { kind: 'literal', value: tok.value };
    }
    if (tok.type === 'NUMBER') {
      this.consume();
      return { kind: 'literal', value: Number(tok.value) };
    }
    if (tok.type === 'BOOLEAN') {
      this.consume();
      return { kind: 'literal', value: tok.value === 'true' };
    }
    if (tok.type === 'NULL') {
      this.consume();
      return { kind: 'literal', value: null };
    }

    if (tok.type === 'IDENT') {
      this.consume();
      // Reject function call attempts like foo(...)
      if (this.peek().type === 'LPAREN') {
        throw new UnsafeConditionExpressionError(
          `安全策略禁止在条件表达式中调用函数「${tok.value}(...)」`
        );
      }
      const segments = tok.value.split('.').filter(Boolean);
      for (const seg of segments) {
        if (FORBIDDEN_PATH_SEGMENTS.has(seg)) {
          throw new UnsafeConditionExpressionError(
            `安全策略禁止访问原型链属性「${seg}」`
          );
        }
      }
      return { kind: 'path', segments, raw: tok.value };
    }

    throw new UnsafeConditionExpressionError(
      `条件表达式语法无效，意外的标记「${tok.value || 'EOF'}」`,
      'INVALID_CONDITION_SYNTAX'
    );
  }
}

function resolveSafePath(context: Record<string, unknown>, segments: string[]): { found: boolean; value: unknown } {
  let curr: unknown = context;
  for (const seg of segments) {
    if (FORBIDDEN_PATH_SEGMENTS.has(seg)) {
      throw new UnsafeConditionExpressionError(`安全策略禁止访问原型链属性「${seg}」`);
    }
    if (curr === null || curr === undefined || typeof curr !== 'object') {
      return { found: false, value: undefined };
    }
    if (!Object.prototype.hasOwnProperty.call(curr, seg)) {
      return { found: false, value: undefined };
    }
    curr = (curr as Record<string, unknown>)[seg];
  }
  return { found: true, value: curr };
}

function evaluateAstNode(
  node: AstNode,
  context: Record<string, unknown>,
  trace: string[]
): unknown {
  switch (node.kind) {
    case 'literal':
      return node.value;
    case 'array':
      return node.elements.map((el) => evaluateAstNode(el, context, trace));
    case 'path': {
      const resolved = resolveSafePath(context, node.segments);
      // Support bare enum identifier literals on RHS like `workItem.priority == P0`
      if (!resolved.found && node.segments.length === 1) {
        return node.raw;
      }
      return resolved.value;
    }
    case 'not': {
      const v = !Boolean(evaluateAstNode(node.operand, context, trace));
      trace.push(`!(...) => ${v}`);
      return v;
    }
    case 'logical': {
      const leftVal = Boolean(evaluateAstNode(node.left, context, trace));
      if (node.op === '&&') {
        if (!leftVal) return false;
        return Boolean(evaluateAstNode(node.right, context, trace));
      }
      if (leftVal) return true;
      return Boolean(evaluateAstNode(node.right, context, trace));
    }
    case 'compare': {
      const leftVal =
        node.left.kind === 'path'
          ? resolveSafePath(context, node.left.segments).value
          : evaluateAstNode(node.left, context, trace);
      const rightVal = evaluateAstNode(node.right, context, trace);
      let matched = false;
      switch (node.op) {
        case '==':
          matched =
            leftVal === rightVal ||
            (leftVal !== undefined &&
              leftVal !== null &&
              rightVal !== undefined &&
              rightVal !== null &&
              String(leftVal) === String(rightVal));
          break;
        case '!=':
          matched = !(
            leftVal === rightVal ||
            (leftVal !== undefined &&
              leftVal !== null &&
              rightVal !== undefined &&
              rightVal !== null &&
              String(leftVal) === String(rightVal))
          );
          break;
        case '>':
          matched = typeof leftVal !== 'undefined' && Number(leftVal) > Number(rightVal);
          break;
        case '>=':
          matched = typeof leftVal !== 'undefined' && Number(leftVal) >= Number(rightVal);
          break;
        case '<':
          matched = typeof leftVal !== 'undefined' && Number(leftVal) < Number(rightVal);
          break;
        case '<=':
          matched = typeof leftVal !== 'undefined' && Number(leftVal) <= Number(rightVal);
          break;
        case 'in':
          matched = Array.isArray(rightVal)
            ? rightVal.some((item) => item === leftVal || String(item) === String(leftVal))
            : typeof rightVal === 'string' && leftVal !== undefined
              ? rightVal.includes(String(leftVal))
              : false;
          break;
        case 'contains':
          matched = Array.isArray(leftVal)
            ? leftVal.some((item) => item === rightVal || String(item) === String(rightVal))
            : typeof leftVal === 'string' && rightVal !== undefined
              ? leftVal.includes(String(rightVal))
              : false;
          break;
        case 'startsWith':
          matched =
            typeof leftVal === 'string' &&
            rightVal !== undefined &&
            leftVal.startsWith(String(rightVal));
          break;
      }
      const leftLabel = node.left.kind === 'path' ? node.left.raw : JSON.stringify(leftVal);
      trace.push(`${leftLabel}(实际=${JSON.stringify(leftVal)}) ${node.op} ${JSON.stringify(rightVal)} => ${matched}`);
      return matched;
    }
  }
}

export function validateConditionExpressionSafety(expr: string | undefined): {
  valid: boolean;
  mode: 'empty' | 'ast' | 'descriptive_prerequisite';
  error?: string;
} {
  const trimmed = String(expr || '').trim();
  if (!trimmed) return { valid: true, mode: 'empty' };
  if (trimmed.length > MAX_EXPR_LENGTH) {
    return { valid: false, mode: 'ast', error: `条件表达式长度超过上限（${MAX_EXPR_LENGTH} 字符）` };
  }
  if (UNSAFE_CODE_INJECTION_PATTERN.test(trimmed)) {
    return {
      valid: false,
      mode: 'ast',
      error: `条件表达式包含被安全策略禁止的脚本/原型链关键字：${trimmed}`,
    };
  }
  // Reject explicit function call patterns like foo(...)
  if (/[a-zA-Z_][a-zA-Z0-9_.\-]*\s*\(/.test(trimmed)) {
    return {
      valid: false,
      mode: 'ast',
      error: `安全策略禁止在条件表达式中调用函数：${trimmed}`,
    };
  }

  try {
    const tokens = tokenize(trimmed);
    const parser = new AstParser(tokens);
    parser.parse();
    return { valid: true, mode: 'ast' };
  } catch (err) {
    // Allow legacy Chinese descriptive prerequisite assertions ONLY when they contain CJK characters and no unsafe syntax
    const hasCjk = /[\u4e00-\u9fa5]/.test(trimmed);
    const hasUnsafeChar = /[;`{}]|(?<![=!<>])=(?!=)/.test(trimmed);
    if (hasCjk && !hasUnsafeChar) {
      return { valid: true, mode: 'descriptive_prerequisite' };
    }
    return {
      valid: false,
      mode: 'ast',
      error: err instanceof Error ? err.message : '条件表达式解析失败',
    };
  }
}

export interface ConditionEvaluationResult {
  matched: boolean;
  reason: string;
  mode: 'empty' | 'ast' | 'descriptive_prerequisite';
  rejectedUnsafe?: boolean;
}

/**
 * Evaluates a DAG step condition expression safely against real execution state (ZERO eval / Function).
 */
export function evaluateDagConditionExpression(
  expr: string | undefined,
  steps: ExecutionStep[],
  workItem: WorkItem,
  runtimeState: Record<string, unknown>,
  dependsOnStepIds: string[] = []
): ConditionEvaluationResult {
  const trimmed = String(expr || '').trim();
  if (!trimmed) {
    return { matched: true, reason: '无额外条件约束，默认满足', mode: 'empty' };
  }

  const safety = validateConditionExpressionSafety(trimmed);
  if (!safety.valid) {
    throw new UnsafeConditionExpressionError(safety.error || '条件表达式未通过安全解析校验');
  }

  const stepMap: Record<string, unknown> = {};
  const stepOutputs = (runtimeState.stepOutputs as Record<string, unknown>) || {};
  for (const s of steps) {
    const entry = {
      id: s.id,
      planNodeId: s.planNodeId,
      status: s.status,
      ok: s.status === '已完成',
      skipped: s.status === '已跳过',
      failed: s.status === '失败',
      blocked: s.status === '已阻断',
      errorCode: s.errorCode || null,
      output: s.toolOutput || stepOutputs[s.planNodeId || s.id] || {},
    };
    stepMap[s.id] = entry;
    if (s.planNodeId) stepMap[s.planNodeId] = entry;
  }

  const context: Record<string, unknown> = {
    workItem: {
      id: workItem.id,
      status: workItem.status,
      priority: workItem.priority,
      projectId: workItem.projectId,
      departmentId: workItem.departmentId,
      effortPoints: workItem.effortPoints,
      complexity: workItem.complexity,
    },
    steps: stepMap,
    stepOutputs,
  };

  if (safety.mode === 'ast') {
    const tokens = tokenize(trimmed);
    const parser = new AstParser(tokens);
    const ast = parser.parse();
    const trace: string[] = [];
    const matched = Boolean(evaluateAstNode(ast, context, trace));
    return {
      matched,
      reason: trace.length > 0 ? trace.join('；') : `AST 安全求值结果 => ${matched}`,
      mode: 'ast',
    };
  }

  // Backward-compatible safe evaluation for descriptive Chinese prerequisite expressions
  // e.g. "STEP-2A 错误率 == 0% && STEP-2B 口径通过"
  const clauses = trimmed
    .split(/&&|且/)
    .map((c) => c.trim())
    .filter(Boolean);

  const evaluations: { ok: boolean; detail: string }[] = [];
  for (const clause of clauses) {
    const referencedSteps = steps.filter(
      (s) =>
        (s.planNodeId && clause.includes(s.planNodeId)) ||
        clause.includes(s.id) ||
        dependsOnStepIds.includes(s.planNodeId || '') ||
        dependsOnStepIds.includes(s.id)
    );
    if (referencedSteps.length > 0) {
      const allSucceeded = referencedSteps.every((s) => s.status === '已完成' && !s.errorCode);
      evaluations.push({
        ok: allSucceeded,
        detail: `关联前置节点 [${referencedSteps.map((s) => `${s.planNodeId || s.id}:${s.status}`).join(', ')}] 核验 => ${allSucceeded}`,
      });
    } else {
      const noFailure = steps.every((s) => s.status !== '失败' && s.status !== '已阻断');
      evaluations.push({
        ok: noFailure,
        detail: `前序步骤无失败或阻断记录 => ${noFailure}`,
      });
    }
  }

  const matched = evaluations.every((e) => e.ok);
  return {
    matched,
    reason: evaluations.map((e) => e.detail).join('；'),
    mode: 'descriptive_prerequisite',
  };
}
