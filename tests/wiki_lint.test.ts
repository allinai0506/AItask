import assert from 'node:assert/strict';
import test from 'node:test';
import { checkWikiDiffDrift, runWikiLint } from '../scripts/wiki-lint';

test('Wiki integrity lint: all pages have valid frontmatter, links, reachability, and verified Evidence paths/symbols', () => {
  const report = runWikiLint(process.cwd());
  assert.ok(report.totalPages >= 20, `expected at least 20 wiki pages, got ${report.totalPages}`);
  assert.deepEqual(report.invalidFrontmatter, [], `invalid frontmatter: ${report.invalidFrontmatter.join('; ')}`);
  assert.deepEqual(report.brokenLinks, [], `broken wiki links: ${report.brokenLinks.join('; ')}`);
  assert.deepEqual(report.orphans, [], `orphan wiki pages: ${report.orphans.join('; ')}`);
  assert.deepEqual(report.missingEvidence, [], `pages missing Evidence: ${report.missingEvidence.join('; ')}`);
  assert.deepEqual(report.missingPaths, [], `missing cited files: ${report.missingPaths.join('; ')}`);
  assert.deepEqual(report.missingSymbols, [], `missing cited symbols: ${report.missingSymbols.join('; ')}`);
  assert.equal(report.ok, true);
});

test('Wiki diff drift check: warns when core domain files change without matching wiki page, clears once synced', () => {
  const unsynced = checkWikiDiffDrift([
    'db/migrations/027_example.sql',
    'server/security/auditAndRbac.ts',
  ]);
  assert.equal(unsynced.warnings.length, 2);
  assert.ok(unsynced.warnings.some((w) => w.suggestedWikiPages.includes('wiki/data-model.md')));
  assert.ok(unsynced.warnings.some((w) => w.suggestedWikiPages.includes('wiki/auth-rbac-audit.md')));
  assert.equal(unsynced.warnings[0].missingLogEntry, true);

  const synced = checkWikiDiffDrift([
    'db/migrations/027_example.sql',
    'server/security/auditAndRbac.ts',
    'wiki/data-model.md',
    'wiki/auth-rbac-audit.md',
    'wiki/log.md',
  ]);
  assert.equal(synced.warnings.length, 0);
});
