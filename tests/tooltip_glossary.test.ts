import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findGlossaryEntriesInText,
  getGlossaryEntry,
  resolveTooltipForElement,
  TERM_GLOSSARY,
} from '../src/utils/tooltipGlossary';

test('Enterprise Glossary covers all core security/database acronyms and avoids false-positive substring matches', () => {
  const requiredTerms = [
    'OBO',
    'SoD',
    'JIT',
    'Fail-Closed',
    'WAL',
    'ABAC',
    'Four-Eyes Principle',
    'Access Recertification',
    'RBAC',
    'ACL',
    'Deny-Overrides',
    'JML',
    'Kill-Switch',
    'SSO',
    'RAG',
    'DAG',
    'SQLite',
    'CSV',
    'JSON',
  ];

  for (const term of requiredTerms) {
    const entry = getGlossaryEntry(term);
    assert.ok(entry, `Missing glossary entry for ${term}`);
    assert.ok(entry.summary.length >= 10, `Summary too short for ${term}`);
  }

  assert.ok(TERM_GLOSSARY.length >= 40, 'Expected comprehensive enterprise glossary coverage');

  // Word-boundary accuracy: should NOT match "OA" inside "BOARD" or "WAL" inside "WALL"
  assert.equal(findGlossaryEntriesInText('DASHBOARD OVERVIEW').length, 0);
  assert.equal(findGlossaryEntriesInText('FIREWALL SETTINGS').length, 0);

  // Mixed Chinese + English acronym detection
  const matched = findGlossaryEntriesInText('智能体 OBO 密级护栏与 SoD 硬拦截（Fail-Closed）', 3);
  const terms = matched.map((m) => m.term);
  assert.deepEqual(terms, ['OBO', 'SoD', 'Fail-Closed']);

  // Multi-word enterprise term detection
  const multi = findGlossaryEntriesInText('权限变更双人复核审批流（Four-Eyes Principle）');
  assert.equal(multi[0]?.term, 'Four-Eyes Principle');

  const recert = findGlossaryEntriesInText('季度权限存量复核（Access Recertification）');
  assert.equal(recert[0]?.term, 'Access Recertification');
});

test('resolveTooltipForElement strictly requires explicit ? help trigger ([data-tooltip-trigger="help"])', () => {
  class FakeElement {
    private attrs: Record<string, string>;
    constructor(attrs: Record<string, string>) {
      this.attrs = attrs;
    }
    getAttribute(name: string): string | null {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    }
    closest(selector: string): FakeElement | null {
      if (selector === '[data-tooltip-trigger="help"]' && this.attrs['data-tooltip-trigger'] === 'help') {
        return this;
      }
      return null;
    }
  }

  const origHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  try {
    // Plain button / text without help trigger must NEVER show a tooltip
    const plainBtn = new FakeElement({ 'data-tooltip': 'hidden', 'data-term': 'OBO' });
    assert.equal(resolveTooltipForElement(plainBtn as unknown as EventTarget), null);

    // Explicit ? icon with data-term resolves glossary entry
    const termHelpIcon = new FakeElement({ 'data-tooltip-trigger': 'help', 'data-term': 'OBO' });
    const termTip = resolveTooltipForElement(termHelpIcon as unknown as EventTarget);
    assert.ok(termTip);
    assert.match(termTip.tooltip.title, /^OBO ·/);
    assert.equal(termTip.tooltip.tone, 'info');

    // Explicit ? icon with caution tone & custom copy resolves properly
    const cautionHelpIcon = new FakeElement({
      'data-tooltip-trigger': 'help',
      'data-tooltip-title': '高危注意 · 立即熔断',
      'data-tooltip': '将立刻全局阻断所有智能体调用此技能。',
      'data-tooltip-tone': 'caution',
    });
    const cautionTip = resolveTooltipForElement(cautionHelpIcon as unknown as EventTarget);
    assert.ok(cautionTip);
    assert.equal(cautionTip.tooltip.tone, 'caution');
    assert.equal(cautionTip.tooltip.title, '高危注意 · 立即熔断');

    // SVGElement child (NOT instanceof HTMLElement) inside HelpTip span must resolve parent trigger
    const fakeSvgChild = {
      closest(selector: string) {
        return selector === '[data-tooltip-trigger="help"]' ? cautionHelpIcon : null;
      },
    };
    const svgTip = resolveTooltipForElement(fakeSvgChild as unknown as EventTarget);
    assert.ok(svgTip);
    assert.equal(svgTip.anchor, cautionHelpIcon as unknown as HTMLElement);
    assert.equal(svgTip.tooltip.title, '高危注意 · 立即熔断');
  } finally {
    if (origHTMLElement === undefined) {
      delete (globalThis as Record<string, unknown>).HTMLElement;
    } else {
      (globalThis as Record<string, unknown>).HTMLElement = origHTMLElement;
    }
  }
});
