import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from 'playwright';
import type { A11yAuditReport, A11yViolation, ImpactLevel, WcagLevel } from '../types.js';

const IMPACT_ORDER: Record<ImpactLevel, number> = {
  critical: 0,
  serious: 1,
  moderate: 2,
  minor: 3,
};

const MAX_HTML_LENGTH = 240;

function truncateHtml(html: string): string {
  const normalized = html.replace(/\s+/g, ' ').trim();
  if (normalized.length <= MAX_HTML_LENGTH) {
    return normalized;
  }
  return `${normalized.slice(0, MAX_HTML_LENGTH - 3)}...`;
}

function formatSelector(target: unknown): string {
  if (!Array.isArray(target)) {
    return String(target ?? '');
  }
  return target
    .map((part) => (Array.isArray(part) ? part.join(' >>> ') : String(part)))
    .join(', ');
}

function normalizeImpact(impact?: string | null): ImpactLevel {
  if (impact === 'critical' || impact === 'serious' || impact === 'moderate' || impact === 'minor') {
    return impact;
  }
  return 'moderate';
}

export interface A11yAuditOptions {
  wcagLevel?: WcagLevel;
  includeIncomplete?: boolean;
}

export async function runA11yAudit(
  page: Page,
  url: string,
  options: A11yAuditOptions = {}
): Promise<A11yAuditReport> {
  const wcagLevel: WcagLevel = options.wcagLevel ?? 'AA';
  const tags =
    wcagLevel === 'AAA'
      ? ['wcag2a', 'wcag2aa', 'wcag2aaa', 'wcag21a', 'wcag21aa', 'wcag21aaa', 'best-practice']
      : ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'];

  const results = await new AxeBuilder({ page }).withTags(tags).analyze();

  const mapViolations = (items: typeof results.violations): A11yViolation[] =>
    items
      .map((item) => ({
        id: item.id,
        impact: normalizeImpact(item.impact),
        description: item.description,
        help: item.help,
        helpUrl: item.helpUrl,
        tags: item.tags,
        nodes: item.nodes.map((node) => ({
          selector: formatSelector(node.target),
          html: truncateHtml(node.html),
          failureSummary: node.failureSummary?.trim(),
        })),
      }))
      .sort((a, b) => IMPACT_ORDER[a.impact] - IMPACT_ORDER[b.impact]);

  const violations = mapViolations(results.violations);
  const byImpact: Record<ImpactLevel, number> = {
    critical: 0,
    serious: 0,
    moderate: 0,
    minor: 0,
  };

  let totalAffectedNodes = 0;
  for (const v of violations) {
    byImpact[v.impact] += 1;
    totalAffectedNodes += v.nodes.length;
  }

  const report: A11yAuditReport = {
    url,
    auditedAt: new Date().toISOString(),
    wcagLevel,
    summary: {
      totalViolations: violations.length,
      totalAffectedNodes,
      byImpact,
      passesCount: results.passes.length,
      incompleteCount: results.incomplete.length,
    },
    violations,
  };

  if (options.includeIncomplete) {
    report.incomplete = mapViolations(results.incomplete);
  }

  return report;
}
