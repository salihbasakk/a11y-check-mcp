import type {
  A11yAuditReport,
  BrokenLinksReport,
  PerformanceAuditReport,
  PriorityItem,
  PriorityLevel,
  SeoAuditReport,
} from './types.js';

export function buildPrioritizedIssues(
  a11y: A11yAuditReport,
  seo: SeoAuditReport,
  links: BrokenLinksReport,
  performance?: PerformanceAuditReport
): Record<PriorityLevel, PriorityItem[]> {
  const buckets: Record<PriorityLevel, PriorityItem[]> = {
    critical: [],
    high: [],
    medium: [],
    low: [],
  };

  for (const violation of a11y.violations) {
    const priority: PriorityLevel =
      violation.impact === 'critical'
        ? 'critical'
        : violation.impact === 'serious'
          ? 'high'
          : violation.impact === 'moderate'
            ? 'medium'
            : 'low';

    const firstNode = violation.nodes[0];
    const extraCount =
      violation.nodes.length > 1 ? ` (+${violation.nodes.length - 1} more elements)` : '';

    buckets[priority].push({
      priority,
      source: 'accessibility',
      title: `[${violation.id}] ${violation.help}${extraCount}`,
      detail: firstNode?.failureSummary || violation.description,
      selector: firstNode?.selector,
      html: firstNode?.html,
      helpUrl: violation.helpUrl,
    });
  }

  for (const broken of links.brokenLinks) {
    const priority: PriorityLevel =
      broken.status !== null && broken.status >= 500 ? 'critical' : 'high';
    const firstOccurrence = broken.occurrences[0];
    const statusLabel = broken.status !== null ? `HTTP ${broken.status}` : broken.reason;

    buckets[priority].push({
      priority,
      source: 'links',
      title: `Broken link (${statusLabel}): ${broken.url}`,
      detail: `${broken.statusText} (found ${broken.occurrences.length}x on page)`,
      selector: firstOccurrence?.selector,
      html: firstOccurrence?.html,
    });
  }

  for (const issue of seo.issues) {
    const priority: PriorityLevel =
      issue.severity === 'error' ? 'high' : issue.severity === 'warning' ? 'medium' : 'low';

    buckets[priority].push({
      priority,
      source: 'seo',
      title: `[${issue.code}] ${issue.message}`,
      detail: issue.recommendation,
      selector: issue.selector,
      html: issue.html,
    });
  }

  if (performance) {
    for (const issue of performance.issues) {
      const priority: PriorityLevel =
        issue.severity === 'error' ? 'high' : issue.severity === 'warning' ? 'medium' : 'low';

      buckets[priority].push({
        priority,
        source: 'performance',
        title: `[${issue.code}] ${issue.message}`,
        detail: issue.recommendation,
      });
    }
  }

  return buckets;
}

export function flattenTopPriorityIssues(
  buckets: Record<PriorityLevel, PriorityItem[]>,
  limit = 5
): PriorityItem[] {
  return [
    ...buckets.critical,
    ...buckets.high,
    ...buckets.medium,
    ...buckets.low,
  ].slice(0, limit);
}
