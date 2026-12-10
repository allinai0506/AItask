import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const VALID_CATEGORIES = new Set([
  'overview',
  'domain',
  'engine',
  'integration',
  'infra',
  'dev',
  'meta',
]);

const MAX_RECOMMENDED_LINES = 250;

export interface WikiSyncRule {
  label: string;
  match: (filePath: string) => boolean;
  wikiPages: string[];
}

export const WIKI_SYNC_RULES: WikiSyncRule[] = [
  {
    label: '数据库结构与迁移',
    match: (p) => p.startsWith('db/migrations/') || p === 'server/db/database.ts',
    wikiPages: ['wiki/data-model.md', 'wiki/domain-model.md'],
  },
  {
    label: '认证、企业级 RBAC、密级/OBO/SoD/JIT 与审计',
    match: (p) => p.startsWith('server/security/') || p === 'server/routes/rbacGovernanceRoutes.ts',
    wikiPages: ['wiki/auth-rbac-audit.md'],
  },
  {
    label: '七要素门禁',
    match: (p) => p === 'server/skills/sevenElements.ts',
    wikiPages: ['wiki/seven-elements-gate.md'],
  },
  {
    label: '工作事项状态机、DAG 与执行运行时',
    match: (p) =>
      p === 'server/agents/executionRuntime.ts' ||
      p === 'server/agents/dagScheduler.ts' ||
      p === 'server/agents/dagConditionParser.ts' ||
      p === 'server/agents/toolExecutor.ts',
    wikiPages: ['wiki/agent-execution.md', 'wiki/work-item-lifecycle.md'],
  },
  {
    label: '自主智能体、技能工厂、AI 治理与连接器动作模板',
    match: (p) =>
      p === 'server/agents/goalAgentEngine.ts' ||
      p === 'server/agents/enterpriseSkills.ts' ||
      p.startsWith('server/platform/') ||
      p === 'server/routes/goalAgentRoutes.ts' ||
      p === 'server/routes/platformAdminRoutes.ts',
    wikiPages: ['wiki/goal-agent-and-skills.md'],
  },
  {
    label: '个人审批代理',
    match: (p) =>
      p === 'server/agents/personalApprovalAgent.ts' ||
      p === 'server/agents/approvalProcessCatalog.ts' ||
      p === 'server/routes/personalApprovalRoutes.ts',
    wikiPages: ['wiki/personal-approval-agent.md'],
  },
  {
    label: '风险监控与通知闭环',
    match: (p) => p === 'server/agents/riskMonitor.ts',
    wikiPages: ['wiki/risk-monitoring.md'],
  },
  {
    label: 'AI 主动工作发现',
    match: (p) => p === 'server/agents/workDiscoveryEngine.ts',
    wikiPages: ['wiki/ai-work-discovery.md'],
  },
  {
    label: '企业分类知识文档库',
    match: (p) => p.startsWith('server/knowledge/') || p === 'server/routes/knowledgeRoutes.ts',
    wikiPages: ['wiki/knowledge-hub.md'],
  },
  {
    label: '智能合规审查与文书工作台',
    match: (p) => p.startsWith('server/docstudio/') || p === 'server/routes/docStudioRoutes.ts',
    wikiPages: ['wiki/doc-studio.md'],
  },
  {
    label: '企业连接器、低代码工作流与事务一致性',
    match: (p) => p.startsWith('server/connectors/'),
    wikiPages: ['wiki/connectors-integrations.md'],
  },
  {
    label: '管理看板与经营分析',
    match: (p) => p.startsWith('server/analytics/'),
    wikiPages: ['wiki/analytics-dashboards.md'],
  },
  {
    label: '路由装配、热读缓存与运行时架构',
    match: (p) =>
      p === 'server/app.ts' ||
      p === 'server/runtimeEntry.ts' ||
      p === 'server/http/responseCache.ts',
    wikiPages: ['wiki/architecture.md', 'wiki/api-surface.md'],
  },
  {
    label: '前端应用壳层、导航与请求缓存',
    match: (p) =>
      p === 'src/App.tsx' ||
      p === 'src/components/layout/AppShell.tsx' ||
      p === 'src/services/apiClient.ts' ||
      p === 'src/store/useAppStore.ts',
    wikiPages: ['wiki/frontend.md'],
  },
];

export interface WikiLintReport {
  ok: boolean;
  totalPages: number;
  brokenLinks: string[];
  orphans: string[];
  invalidFrontmatter: string[];
  missingEvidence: string[];
  missingPaths: string[];
  missingSymbols: string[];
  longPages: string[];
}

export interface WikiDiffDriftWarning {
  ruleLabel: string;
  changedCodeFiles: string[];
  suggestedWikiPages: string[];
  missingLogEntry: boolean;
}

export interface WikiDiffDriftReport {
  checkedFiles: number;
  warnings: WikiDiffDriftWarning[];
}

export function runWikiLint(rootDir = process.cwd()): WikiLintReport {
  const wikiDir = path.join(rootDir, 'wiki');
  if (!fs.existsSync(wikiDir)) {
    return {
      ok: false,
      totalPages: 0,
      brokenLinks: [],
      orphans: [],
      invalidFrontmatter: ['wiki/ directory does not exist'],
      missingEvidence: [],
      missingPaths: [],
      missingSymbols: [],
      longPages: [],
    };
  }

  const files = fs
    .readdirSync(wikiDir)
    .filter((f) => f.endsWith('.md'))
    .sort();
  const slugs = new Set(files.map((f) => f.replace(/\.md$/, '')));

  const brokenLinks: string[] = [];
  const invalidFrontmatter: string[] = [];
  const missingEvidence: string[] = [];
  const missingPaths: string[] = [];
  const missingSymbols: string[] = [];
  const longPages: string[] = [];

  for (const file of files) {
    const fullPath = path.join(wikiDir, file);
    const text = fs.readFileSync(fullPath, 'utf8');
    const lineCount = text.split('\n').length;

    if (file !== 'log.md' && lineCount > MAX_RECOMMENDED_LINES) {
      longPages.push(`${file} (${lineCount} lines > ${MAX_RECOMMENDED_LINES})`);
    }

    const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fmMatch) {
      invalidFrontmatter.push(`${file}: missing YAML frontmatter`);
    } else {
      const fm = fmMatch[1];
      const hasTitle = /^title:\s*.+/m.test(fm);
      const catMatch = fm.match(/^category:\s*([a-zA-Z0-9_-]+)/m);
      const hasTags = /^tags:\s*\[.+\]/m.test(fm);
      const hasUpdated = /^updated:\s*\d{4}-\d{2}-\d{2}/m.test(fm);

      if (!hasTitle) invalidFrontmatter.push(`${file}: missing frontmatter title`);
      if (!catMatch || !VALID_CATEGORIES.has(catMatch[1])) {
        invalidFrontmatter.push(`${file}: invalid frontmatter category`);
      }
      if (!hasTags) invalidFrontmatter.push(`${file}: missing frontmatter tags`);
      if (!hasUpdated) invalidFrontmatter.push(`${file}: missing/invalid frontmatter updated (YYYY-MM-DD)`);

      const isMeta = catMatch?.[1] === 'meta';
      if (!isMeta && !/Evidence:/i.test(text)) {
        missingEvidence.push(file);
      }
    }

    // Check [[slug]] wiki links (ignore fenced code blocks and inline backtick code spans)
    const textWithoutCode = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]+`/g, '');
    for (const m of textWithoutCode.matchAll(/\[\[([a-zA-Z0-9_-]+)\]\]/g)) {
      const target = m[1];
      if (!slugs.has(target)) {
        brokenLinks.push(`${file} -> [[${target}]]`);
      }
    }

    // Reverse-verify cited file paths and #Symbol references (skip append-only historical log.md)
    if (file !== 'log.md') {
      const refRegex =
        /`((?:server|src|db\/migrations|tests|scripts|docs|\.github)\/[a-zA-Z0-9_.\-/]+\.[a-z]+)(?:#([^`]+))?`/g;
      for (const m of text.matchAll(refRegex)) {
        const relPath = m[1];
        const symExpr = m[2];
        if (relPath.includes('*') || relPath.includes('~') || relPath.includes('<')) continue;
        const absPath = path.join(rootDir, relPath);
        if (!fs.existsSync(absPath)) {
          missingPaths.push(`${file} -> ${relPath}`);
          continue;
        }
        if (symExpr && !symExpr.includes(' ')) {
          const srcText = fs.readFileSync(absPath, 'utf8');
          for (const rawSym of symExpr.split(/\s*\/\s*/)) {
            const sym = rawSym.replace(/^#/, '').trim();
            if (!sym) continue;
            if (!srcText.includes(sym)) {
              missingSymbols.push(`${file} -> ${relPath}#${sym}`);
            }
          }
        }
      }
    }
  }

  // Reachability BFS from index.md
  const orphans: string[] = [];
  if (slugs.has('index')) {
    const visited = new Set<string>(['index']);
    const queue: string[] = ['index'];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const text = fs.readFileSync(path.join(wikiDir, `${cur}.md`), 'utf8');
      for (const m of text.matchAll(/\[\[([a-zA-Z0-9_-]+)\]\]/g)) {
        const target = m[1];
        if (slugs.has(target) && !visited.has(target)) {
          visited.add(target);
          queue.push(target);
        }
      }
    }
    for (const slug of slugs) {
      if (!visited.has(slug)) orphans.push(`${slug}.md`);
    }
  } else {
    invalidFrontmatter.push('wiki/index.md is missing');
  }

  const ok =
    brokenLinks.length === 0 &&
    orphans.length === 0 &&
    invalidFrontmatter.length === 0 &&
    missingEvidence.length === 0 &&
    missingPaths.length === 0 &&
    missingSymbols.length === 0;

  return {
    ok,
    totalPages: files.length,
    brokenLinks,
    orphans,
    invalidFrontmatter,
    missingEvidence,
    missingPaths,
    missingSymbols,
    longPages,
  };
}

export function checkWikiDiffDrift(changedFiles: string[]): WikiDiffDriftReport {
  const normalized = Array.from(
    new Set(changedFiles.map((f) => f.trim().replace(/\\/g, '/').replace(/^\.\//, '')).filter(Boolean))
  );
  const changedSet = new Set(normalized);
  const touchedLog = changedSet.has('wiki/log.md');
  const warnings: WikiDiffDriftWarning[] = [];

  for (const rule of WIKI_SYNC_RULES) {
    const hitCodeFiles = normalized.filter((f) => rule.match(f));
    if (hitCodeFiles.length === 0) continue;

    const touchedAnyTargetWiki = rule.wikiPages.some((wp) => changedSet.has(wp));
    if (!touchedAnyTargetWiki) {
      warnings.push({
        ruleLabel: rule.label,
        changedCodeFiles: hitCodeFiles,
        suggestedWikiPages: rule.wikiPages,
        missingLogEntry: !touchedLog,
      });
    }
  }

  return {
    checkedFiles: normalized.length,
    warnings,
  };
}

function collectGitChangedFiles(rootDir: string, explicitBaseRef?: string): string[] | null {
  const tryGit = (args: string[]): string[] | null => {
    try {
      const out = execFileSync('git', args, {
        cwd: rootDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    } catch {
      return null;
    }
  };

  if (explicitBaseRef) {
    return tryGit(['diff', '--name-only', `${explicitBaseRef}...HEAD`]) ?? tryGit(['diff', '--name-only', explicitBaseRef]);
  }

  // GitHub Actions PR context
  const ghBaseRef = process.env.GITHUB_BASE_REF?.trim();
  if (ghBaseRef) {
    const prDiff =
      tryGit(['diff', '--name-only', `origin/${ghBaseRef}...HEAD`]) ??
      tryGit(['diff', '--name-only', `${ghBaseRef}...HEAD`]);
    if (prDiff) return prDiff;
  }

  // Local working tree changes (staged + unstaged) first
  const workingDiff = tryGit(['diff', '--name-only', 'HEAD']);
  if (workingDiff && workingDiff.length > 0) return workingDiff;

  // Fallback to latest commit diff (e.g. push CI event)
  return tryGit(['diff', '--name-only', 'HEAD~1', 'HEAD']);
}

const USAGE = `用法:
  npm run wiki:lint -- [--check-diff [baseRef]] [--strict-diff] [--json]
  npx tsx scripts/wiki-lint.ts [--check-diff [baseRef]] [--strict-diff] [--json]

功能:
  1. 校验 wiki/*.md 的 YAML frontmatter、[[slug]] 断链、index.md 孤儿页、Evidence 完整性
  2. 反向核验 Wiki 中引用的代码文件路径与 #Symbol 是否真实存在于当前仓库
  3. 配合 --check-diff 检查核心业务域代码改动是否同步更新对应 Wiki 页面（默认告警不阻断，--strict-diff 可转为硬拦截）

参数:
  --check-diff [ref]  对照 git diff 检查核心域变更是否遗漏 Wiki 同步
  --strict-diff       当 --check-diff 检测到遗漏时返回非零退出码
  --json              以 JSON 格式输出完整报告
  -h, --help          显示帮助信息`;

function runCli() {
  const args = process.argv.slice(2);
  let checkDiff = false;
  let strictDiff = false;
  let jsonOutput = false;
  let baseRef: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else if (arg === '--check-diff') {
      checkDiff = true;
      const next = args[i + 1];
      if (next && !next.startsWith('-')) {
        baseRef = next;
        i += 1;
      }
    } else if (arg === '--strict-diff') {
      strictDiff = true;
      checkDiff = true;
    } else if (arg === '--json') {
      jsonOutput = true;
    } else {
      console.error(`未知参数: ${arg}\n${USAGE}`);
      process.exit(2);
    }
  }

  const rootDir = process.cwd();
  const report = runWikiLint(rootDir);
  let diffReport: WikiDiffDriftReport | null = null;

  if (checkDiff) {
    const changedFiles = collectGitChangedFiles(rootDir, baseRef);
    if (changedFiles) {
      diffReport = checkWikiDiffDrift(changedFiles);
    }
  }

  if (jsonOutput) {
    console.log(JSON.stringify({ lint: report, diffDrift: diffReport }, null, 2));
  } else {
    const printList = (label: string, items: string[]) => {
      if (items.length === 0) return;
      console.error(`✗ ${label} (${items.length}):`);
      for (const item of items) console.error(`  - ${item}`);
    };

    if (report.ok) {
      console.log(`✓ Wiki lint passed (${report.totalPages} pages, 0 broken links, 0 orphans, 0 missing paths/symbols)`);
    } else {
      console.error(`✗ Wiki lint failed across ${report.totalPages} pages:`);
      printList('Invalid frontmatter', report.invalidFrontmatter);
      printList('Broken [[slug]] links', report.brokenLinks);
      printList('Orphan pages unreachable from wiki/index.md', report.orphans);
      printList('Missing Evidence section', report.missingEvidence);
      printList('Cited file paths not found on disk', report.missingPaths);
      printList('Cited #Symbol not found in file', report.missingSymbols);
    }

    if (report.longPages.length > 0) {
      console.warn(`⚠ Recommended split (> ${MAX_RECOMMENDED_LINES} lines): ${report.longPages.join(', ')}`);
    }

    if (diffReport && diffReport.warnings.length > 0) {
      const isGhActions = process.env.GITHUB_ACTIONS === 'true';
      for (const w of diffReport.warnings) {
        const msg = `检测到「${w.ruleLabel}」变更（${w.changedCodeFiles.slice(0, 3).join(', ')}），建议评估是否同步更新 ${w.suggestedWikiPages.join(' / ')}${w.missingLogEntry ? ' 并追加 wiki/log.md' : ''}`;
        if (isGhActions) {
          console.warn(`::warning title=Wiki Sync Reminder::${msg}`);
        } else {
          console.warn(`⚠ [Wiki Sync Reminder] ${msg}`);
        }
      }
    } else if (diffReport) {
      console.log(`✓ Wiki diff drift check clean (${diffReport.checkedFiles} changed files inspected)`);
    }
  }

  if (!report.ok) {
    process.exit(1);
  }
  if (strictDiff && diffReport && diffReport.warnings.length > 0) {
    process.exit(1);
  }
}

const invokedAsScript =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (invokedAsScript) {
  runCli();
}
