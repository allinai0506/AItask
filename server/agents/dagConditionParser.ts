import { ExecutionStep, WorkItem } from '../../src/types/domain';

const MAX_EXPR_LENGTH = 1000;
const MAX_AST_DEPTH = 20;
const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const UNSAFE_CODE_INJECTION_PATTERN =
  /(?:__proto__|constructor|prototype|\bprocess\b|\bglobal\b|\bglobalThis\b|\brequire\b|\bimport\b|\beval\b|\bFunction\b|\breturn\b|\bwhile\b|\bfor\b|;|=>|`|\$\{)/i;

type TokenType =
  | 'LPAREN' | 'RPAREN' | 'LBRACKET' | 'RBRACKET' | 'COMMA'
  | 'AND' | 'OR' | 'NOT' | 'OP'
  | 'STRING' | 'NUMBER' | 'BOOLEAN' | 'NULL' | 'IDENT' | 'EOF';

type CompareOp = '==' | '!=' | '>' | '>=' | '<' | '<=' | 'in' | 'contains' | 'startsWith';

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
  | { kind: 'compare'; op: CompareOp; left: AstNode; right: AstNode };

export class UnsafeConditionExpressionError extends Error {
  public readonly code: string;
  constructor(message: string, code = 'UNSAFE_CONDITION_EXPRESSION') {
    super(message);
    this.name = 'UnsafeConditionExpressionError';
    this.code = code;
  }
}

const SINGLE_CHAR_TOKENS: Record<string, [TokenType, string]> = {
  '(': ['LPAREN', '('], ')': ['RPAREN', ')'], '[': ['LBRACKET', '['], ']': ['RBRACKET', ']'],
  ',': ['COMMA', ','], '>': ['OP', '>'], '<': ['OP', '<'], '!': ['NOT', '!'],
  '且': ['AND', '&&'], '或': ['OR', '||'],
};
const TWO_CHAR_TOKENS: Record<string, [TokenType, string]> = {
  '&&': ['AND', '&&'], '||': ['OR', '||'], '==': ['OP', '=='], '!=': ['OP', '!='], '>=': ['OP', '>='], '<=': ['OP', '<='],
};
const KEYWORD_TOKENS: Record<string, [TokenType, string]> = {
  true: ['BOOLEAN', 'true'], false: ['BOOLEAN', 'false'], null: ['NULL', 'null'],
  and: ['AND', '&&'], AND: ['AND', '&&'], or: ['OR', '||'], OR: ['OR', '||'],
  not: ['NOT', '!'], NOT: ['NOT', '!'], in: ['OP', 'in'], contains: ['OP', 'contains'], startsWith: ['OP', 'startsWith'],
};
const NEGATIVE_PREV_TYPES = new Set<TokenType>(['OP', 'LPAREN', 'LBRACKET', 'COMMA', 'AND', 'OR', 'NOT']);

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === ';' || ch === '`' || ch === '{' || ch === '}') {
      throw new UnsafeConditionExpressionError(`条件表达式包含非法字符「${ch}」`, 'INVALID_CONDITION_SYNTAX');
    }

    const two = TWO_CHAR_TOKENS[input.slice(i, i + 2)];
    if (two) { tokens.push({ type: two[0], value: two[1], pos: i }); i += 2; continue; }

    if (ch === '=') {
      throw new UnsafeConditionExpressionError('条件表达式禁止使用赋值运算符「=」，请使用「==」进行比较');
    }

    const single = SINGLE_CHAR_TOKENS[ch];
    if (single) { tokens.push({ type: single[0], value: single[1], pos: i }); i += 1; continue; }

    if (ch === "'" || ch === '"') {
      const start = i;
      i += 1;
      let buf = '';
      let closed = false;
      while (i < input.length) {
        if (input[i] === '\\' && i + 1 < input.length) { buf += input[i + 1]; i += 2; continue; }
        if (input[i] === ch) { closed = true; i += 1; break; }
        buf += input[i];
        i += 1;
      }
      if (!closed) throw new UnsafeConditionExpressionError('条件表达式字符串字面量未闭合', 'INVALID_CONDITION_SYNTAX');
      tokens.push({ type: 'STRING', value: buf, pos: start });
      continue;
    }

    const prev = tokens[tokens.length - 1];
    const canBeNegative = ch === '-' && i + 1 < input.length && /[0-9]/.test(input[i + 1]) && (!prev || NEGATIVE_PREV_TYPES.has(prev.type));
    if (/[0-9]/.test(ch) || canBeNegative) {
      const start = i;
      if (ch === '-') i += 1;
      let dotCount = 0;
      while (i < input.length && (/[0-9]/.test(input[i]) || input[i] === '.')) {
        if (input[i] === '.' && ++dotCount > 1) break;
        i += 1;
      }
      tokens.push({ type: 'NUMBER', value: input.slice(start, i), pos: start });
      continue;
    }

    if (/[a-zA-Z_]/.test(ch)) {
      const start = i;
      while (i < input.length && /[a-zA-Z0-9_.\-]/.test(input[i])) i += 1;
      const raw = input.slice(start, i);
      const kw = KEYWORD_TOKENS[raw];
      tokens.push(kw ? { type: kw[0], value: kw[1], pos: start } : { type: 'IDENT', value: raw, pos: start });
      continue;
    }

    throw new UnsafeConditionExpressionError(`条件表达式在位置 ${i} 出现无法解析的符号「${ch}」`, 'INVALID_CONDITION_SYNTAX');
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
  private assertDepth(depth: number) {
    if (depth > MAX_AST_DEPTH) throw new UnsafeConditionExpressionError('条件表达式嵌套层级超过安全上限');
  }

  public parse(): AstNode {
    const node = this.parseOr(0);
    if (this.peek().type !== 'EOF') {
      const unexpected = this.peek();
      if (unexpected.type === 'LPAREN') throw new UnsafeConditionExpressionError('条件表达式禁止函数调用语法');
      throw new UnsafeConditionExpressionError(`条件表达式存在多余标记「${unexpected.value}」`, 'INVALID_CONDITION_SYNTAX');
    }
    return node;
  }

  private parseOr(depth: number): AstNode {
    this.assertDepth(depth);
    let left = this.parseAnd(depth + 1);
    while (this.peek().type === 'OR') {
      this.consume();
      left = { kind: 'logical', op: '||', left, right: this.parseAnd(depth + 1) };
    }
    return left;
  }

  private parseAnd(depth: number): AstNode {
    this.assertDepth(depth);
    let left = this.parseNot(depth + 1);
    while (this.peek().type === 'AND') {
      this.consume();
      left = { kind: 'logical', op: '&&', left, right: this.parseNot(depth + 1) };
    }
    return left;
  }

  private parseNot(depth: number): AstNode {
    this.assertDepth(depth);
    if (this.peek().type === 'NOT') {
      this.consume();
      return { kind: 'not', operand: this.parseNot(depth + 1) };
    }
    const left = this.parsePrimary(depth + 1);
    if (this.peek().type === 'OP') {
      const op = this.consume().value as CompareOp;
      return { kind: 'compare', op, left, right: this.parsePrimary(depth + 1) };
    }
    return left;
  }

  private parsePrimary(depth: number): AstNode {
    this.assertDepth(depth);
    const tok = this.peek();

    if (tok.type === 'LPAREN') {
      this.consume();
      const inner = this.parseOr(depth + 1);
      if (this.peek().type !== 'RPAREN') throw new UnsafeConditionExpressionError('条件表达式缺少闭合右括号「)」', 'INVALID_CONDITION_SYNTAX');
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
      if (this.peek().type !== 'RBRACKET') throw new UnsafeConditionExpressionError('条件表达式数组字面量缺少闭合「]」', 'INVALID_CONDITION_SYNTAX');
      this.consume();
      return { kind: 'array', elements };
    }
    if (tok.type === 'STRING') { this.consume(); return { kind: 'literal', value: tok.value }; }
    if (tok.type === 'NUMBER') { this.consume(); return { kind: 'literal', value: Number(tok.value) }; }
    if (tok.type === 'BOOLEAN') { this.consume(); return { kind: 'literal', value: tok.value === 'true' }; }
    if (tok.type === 'NULL') { this.consume(); return { kind: 'literal', value: null }; }
    if (tok.type === 'IDENT') {
      this.consume();
      if (this.peek().type === 'LPAREN') throw new UnsafeConditionExpressionError(`安全策略禁止在条件表达式中调用函数「${tok.value}(...)」`);
      const segments = tok.value.split('.').filter(Boolean);
      for (const seg of segments) {
        if (FORBIDDEN_PATH_SEGMENTS.has(seg)) throw new UnsafeConditionExpressionError(`安全策略禁止访问原型链属性「${seg}」`);
      }
      return { kind: 'path', segments, raw: tok.value };
    }
    throw new UnsafeConditionExpressionError(`条件表达式语法无效，意外的标记「${tok.value || 'EOF'}」`, 'INVALID_CONDITION_SYNTAX');
  }
}

function resolveSafePath(context: Record<string, unknown>, segments: string[]): { found: boolean; value: unknown } {
  let curr: unknown = context;
  for (const seg of segments) {
    if (FORBIDDEN_PATH_SEGMENTS.has(seg)) throw new UnsafeConditionExpressionError(`安全策略禁止访问原型链属性「${seg}」`);
    if (curr === null || curr === undefined || typeof curr !== 'object' || !Object.prototype.hasOwnProperty.call(curr, seg)) {
      return { found: false, value: undefined };
    }
    curr = (curr as Record<string, unknown>)[seg];
  }
  return { found: true, value: curr };
}

function looseEqual(a: unknown, b: unknown): boolean {
  return a === b || (a !== undefined && a !== null && b !== undefined && b !== null && String(a) === String(b));
}

function evaluateAstNode(node: AstNode, context: Record<string, unknown>, trace: string[]): unknown {
  switch (node.kind) {
    case 'literal': return node.value;
    case 'array': return node.elements.map((el) => evaluateAstNode(el, context, trace));
    case 'path': {
      const resolved = resolveSafePath(context, node.segments);
      return !resolved.found && node.segments.length === 1 ? node.raw : resolved.value;
    }
    case 'not': {
      const v = !Boolean(evaluateAstNode(node.operand, context, trace));
      trace.push(`!(...) => ${v}`);
      return v;
    }
    case 'logical': {
      const leftVal = Boolean(evaluateAstNode(node.left, context, trace));
      if (node.op === '&&') return leftVal ? Boolean(evaluateAstNode(node.right, context, trace)) : false;
      return leftVal ? true : Boolean(evaluateAstNode(node.right, context, trace));
    }
    case 'compare': {
      const leftVal = node.left.kind === 'path' ? resolveSafePath(context, node.left.segments).value : evaluateAstNode(node.left, context, trace);
      const rightVal = evaluateAstNode(node.right, context, trace);
      let matched = false;
      switch (node.op) {
        case '==': matched = looseEqual(leftVal, rightVal); break;
        case '!=': matched = !looseEqual(leftVal, rightVal); break;
        case '>': matched = leftVal !== undefined && Number(leftVal) > Number(rightVal); break;
        case '>=': matched = leftVal !== undefined && Number(leftVal) >= Number(rightVal); break;
        case '<': matched = leftVal !== undefined && Number(leftVal) < Number(rightVal); break;
        case '<=': matched = leftVal !== undefined && Number(leftVal) <= Number(rightVal); break;
        case 'in':
          matched = Array.isArray(rightVal) ? rightVal.some((item) => item === leftVal || String(item) === String(leftVal))
            : typeof rightVal === 'string' && leftVal !== undefined ? rightVal.includes(String(leftVal)) : false;
          break;
        case 'contains':
          matched = Array.isArray(leftVal) ? leftVal.some((item) => item === rightVal || String(item) === String(rightVal))
            : typeof leftVal === 'string' && rightVal !== undefined ? leftVal.includes(String(rightVal)) : false;
          break;
        case 'startsWith':
          matched = typeof leftVal === 'string' && rightVal !== undefined && leftVal.startsWith(String(rightVal));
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
  if (trimmed.length > MAX_EXPR_LENGTH) return { valid: false, mode: 'ast', error: `条件表达式长度超过上限（${MAX_EXPR_LENGTH} 字符）` };
  if (UNSAFE_CODE_INJECTION_PATTERN.test(trimmed)) return { valid: false, mode: 'ast', error: `条件表达式包含被安全策略禁止的脚本/原型链关键字：${trimmed}` };
  if (/[a-zA-Z_][a-zA-Z0-9_.\-]*\s*\(/.test(trimmed)) return { valid: false, mode: 'ast', error: `安全策略禁止在条件表达式中调用函数：${trimmed}` };

  try {
    new AstParser(tokenize(trimmed)).parse();
    return { valid: true, mode: 'ast' };
  } catch (err) {
    if (/[\u4e00-\u9fa5]/.test(trimmed) && !/[;`{}]|(?<![=!<>])=(?!=)/.test(trimmed)) {
      return { valid: true, mode: 'descriptive_prerequisite' };
    }
    return { valid: false, mode: 'ast', error: err instanceof Error ? err.message : '条件表达式解析失败' };
  }
}

export interface ConditionEvaluationResult {
  matched: boolean;
  reason: string;
  mode: 'empty' | 'ast' | 'descriptive_prerequisite';
  rejectedUnsafe?: boolean;
}

export function evaluateDagConditionExpression(
  expr: string | undefined,
  steps: ExecutionStep[],
  workItem: WorkItem,
  runtimeState: Record<string, unknown>,
  dependsOnStepIds: string[] = []
): ConditionEvaluationResult {
  const trimmed = String(expr || '').trim();
  if (!trimmed) return { matched: true, reason: '无额外条件约束，默认满足', mode: 'empty' };

  const safety = validateConditionExpressionSafety(trimmed);
  if (!safety.valid) throw new UnsafeConditionExpressionError(safety.error || '条件表达式未通过安全解析校验');

  const stepMap: Record<string, unknown> = {};
  const stepOutputs = (runtimeState.stepOutputs as Record<string, unknown>) || {};
  for (const s of steps) {
    const entry = {
      id: s.id, planNodeId: s.planNodeId, status: s.status, ok: s.status === '已完成',
      skipped: s.status === '已跳过', failed: s.status === '失败', blocked: s.status === '已阻断',
      errorCode: s.errorCode || null, output: s.toolOutput || stepOutputs[s.planNodeId || s.id] || {},
    };
    stepMap[s.id] = entry;
    if (s.planNodeId) stepMap[s.planNodeId] = entry;
  }

  const context: Record<string, unknown> = {
    workItem: {
      id: workItem.id, status: workItem.status, priority: workItem.priority, projectId: workItem.projectId,
      departmentId: workItem.departmentId, effortPoints: workItem.effortPoints, complexity: workItem.complexity,
    },
    steps: stepMap,
    stepOutputs,
  };

  if (safety.mode === 'ast') {
    const ast = new AstParser(tokenize(trimmed)).parse();
    const trace: string[] = [];
    const matched = Boolean(evaluateAstNode(ast, context, trace));
    return { matched, reason: trace.length > 0 ? trace.join('；') : `AST 安全求值结果 => ${matched}`, mode: 'ast' };
  }

  const clauses = trimmed.split(/&&|且/).map((c) => c.trim()).filter(Boolean);
  const evaluations = clauses.map((clause) => {
    const referencedSteps = steps.filter(
      (s) => (s.planNodeId && clause.includes(s.planNodeId)) || clause.includes(s.id) || dependsOnStepIds.includes(s.planNodeId || '') || dependsOnStepIds.includes(s.id)
    );
    if (referencedSteps.length > 0) {
      const ok = referencedSteps.every((s) => s.status === '已完成' && !s.errorCode);
      return { ok, detail: `关联前置节点 [${referencedSteps.map((s) => `${s.planNodeId || s.id}:${s.status}`).join(', ')}] 核验 => ${ok}` };
    }
    const ok = steps.every((s) => s.status !== '失败' && s.status !== '已阻断');
    return { ok, detail: `前序步骤无失败或阻断记录 => ${ok}` };
  });

  return { matched: evaluations.every((e) => e.ok), reason: evaluations.map((e) => e.detail).join('；'), mode: 'descriptive_prerequisite' };
}
