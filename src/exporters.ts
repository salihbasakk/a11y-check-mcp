import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type {
  ExportFormat,
  ExportReportResult,
  FullPageAuditReport,
  PriorityItem,
  PriorityLevel,
} from './types.js';

function escapeMdCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

export function formatAsMarkdown(report: FullPageAuditReport): string {
  const lines: string[] = [];

  lines.push(`# Audit Report: ${report.url}`);
  lines.push('');
  lines.push(`- **Audited at:** ${report.auditedAt}`);
  lines.push(`- **Page load time:** ${report.loadTimeMs}ms`);
  lines.push('');

  lines.push('## Summary');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | --- |');
  lines.push(
    `| Accessibility Violations | ${report.summary.accessibilityViolations} (${report.summary.criticalA11yViolations} critical) |`
  );
  lines.push(
    `| SEO Score | **${report.summary.seoScore}/100** (${report.summary.seoErrors} errors, ${report.summary.seoWarnings} warnings) |`
  );
  lines.push(`| Broken Links | ${report.summary.brokenLinksCount} |`);
  if (report.summary.performanceScore !== undefined) {
    lines.push(`| Performance Score | **${report.summary.performanceScore}/100** |`);
  }
  lines.push(`| Total Prioritized Issues | ${report.summary.totalPriorityIssues} |`);
  lines.push('');

  if (report.performance) {
    const m = report.performance.metrics;
    lines.push('## Core Web Vitals & Performance');
    lines.push('');
    lines.push('| Metric | Value | Rating | Target |');
    lines.push('| --- | --- | --- | --- |');
    const formatVital = (name: string, metric: typeof m.lcp) => {
      const val =
        metric.value === null
          ? 'N/A'
          : metric.unit === 'ms'
            ? `${metric.value}ms`
            : String(metric.value);
      const target =
        metric.unit === 'ms' ? `<= ${metric.threshold.good}ms` : `<= ${metric.threshold.good}`;
      return `| ${name} | ${val} | ${metric.rating} | ${target} |`;
    };
    lines.push(formatVital('LCP', m.lcp));
    lines.push(formatVital('CLS', m.cls));
    lines.push(formatVital('INP', m.inp));
    lines.push(formatVital('FCP', m.fcp));
    lines.push(formatVital('TTFB', m.ttfb));
    lines.push('');
  }

  const sections: Array<{ level: PriorityLevel; heading: string }> = [
    { level: 'critical', heading: 'Critical Priority' },
    { level: 'high', heading: 'High Priority' },
    { level: 'medium', heading: 'Medium Priority' },
    { level: 'low', heading: 'Low Priority' },
  ];

  lines.push('## Prioritized Issues');
  lines.push('');

  let hasAnyIssue = false;
  for (const { level, heading } of sections) {
    const items: PriorityItem[] = report.prioritizedIssues[level];
    if (items.length === 0) continue;
    hasAnyIssue = true;

    lines.push(`### ${heading} (${items.length})`);
    lines.push('');
    for (const item of items) {
      lines.push(`- **[${item.source}] ${item.title}**`);
      lines.push(`  - ${item.detail.replace(/\r?\n/g, ' ')}`);
      if (item.selector) {
        lines.push(`  - Selector: \`${item.selector}\``);
      }
      if (item.html) {
        lines.push(`  - HTML: \`${item.html.replace(/`/g, "'")}\``);
      }
      if (item.helpUrl) {
        lines.push(`  - Reference: ${item.helpUrl}`);
      }
    }
    lines.push('');
  }

  if (!hasAnyIssue) {
    lines.push('No issues found! All checks passed.');
    lines.push('');
  }

  if (report.links.brokenLinks.length > 0) {
    lines.push('## Broken Links');
    lines.push('');
    lines.push('| URL | Status | Occurrences | First Selector |');
    lines.push('| --- | --- | --- | --- |');
    for (const broken of report.links.brokenLinks) {
      const status = broken.status !== null ? `HTTP ${broken.status}` : broken.reason;
      const selector = broken.occurrences[0]?.selector ?? '-';
      lines.push(
        `| ${escapeMdCell(broken.url)} | ${escapeMdCell(status)} | ${broken.occurrences.length} | \`${escapeMdCell(selector)}\` |`
      );
    }
    lines.push('');
  }

  return lines.join('\n');
}

interface SarifRule {
  id: string;
  name: string;
  shortDescription: { text: string };
  helpUri?: string;
  defaultConfiguration: { level: 'error' | 'warning' | 'note' };
}

interface SarifResult {
  ruleId: string;
  level: 'error' | 'warning' | 'note';
  message: { text: string };
  locations: Array<{
    physicalLocation: {
      artifactLocation: { uri: string };
    };
    logicalLocations?: Array<{
      name: string;
      fullyQualifiedName: string;
      kind: string;
    }>;
  }>;
  properties?: Record<string, unknown>;
}

function impactToSarifLevel(impact: string): 'error' | 'warning' | 'note' {
  if (impact === 'critical' || impact === 'serious' || impact === 'error') return 'error';
  if (impact === 'moderate' || impact === 'warning') return 'warning';
  return 'note';
}

export function formatAsSarif(report: FullPageAuditReport): string {
  const rulesMap = new Map<string, SarifRule>();
  const results: SarifResult[] = [];

  const registerRule = (
    id: string,
    description: string,
    level: 'error' | 'warning' | 'note',
    helpUri?: string
  ) => {
    if (!rulesMap.has(id)) {
      rulesMap.set(id, {
        id,
        name: id,
        shortDescription: { text: description },
        ...(helpUri ? { helpUri } : {}),
        defaultConfiguration: { level },
      });
    }
  };

  // 1. Accessibility violations
  for (const v of report.accessibility.violations) {
    const ruleId = `a11y/${v.id}`;
    const level = impactToSarifLevel(v.impact);
    registerRule(ruleId, v.help, level, v.helpUrl);

    for (const node of v.nodes) {
      results.push({
        ruleId,
        level,
        message: {
          text: `${v.help}. ${node.failureSummary ?? v.description}`,
        },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: report.url },
            },
            ...(node.selector
              ? {
                  logicalLocations: [
                    {
                      name: node.selector,
                      fullyQualifiedName: node.selector,
                      kind: 'css-selector',
                    },
                  ],
                }
              : {}),
          },
        ],
        properties: {
          source: 'accessibility',
          impact: v.impact,
          html: node.html,
          tags: v.tags,
        },
      });
    }
  }

  // 2. SEO issues
  for (const issue of report.seo.issues) {
    const ruleId = `seo/${issue.code}`;
    const level = impactToSarifLevel(issue.severity);
    registerRule(ruleId, issue.message, level);

    results.push({
      ruleId,
      level,
      message: { text: `${issue.message} ${issue.recommendation}` },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: report.url },
          },
          ...(issue.selector
            ? {
                logicalLocations: [
                  {
                    name: issue.selector,
                    fullyQualifiedName: issue.selector,
                    kind: 'css-selector',
                  },
                ],
              }
            : {}),
        },
      ],
      properties: {
        source: 'seo',
        category: issue.category,
        ...(issue.html ? { html: issue.html } : {}),
      },
    });
  }

  // 3. Broken links
  for (const broken of report.links.brokenLinks) {
    const ruleId = `links/${broken.reason}`;
    const level = broken.status !== null && broken.status >= 500 ? 'error' : 'warning';
    registerRule(ruleId, 'Broken hyperlink detected on page', level);

    const first = broken.occurrences[0];
    results.push({
      ruleId,
      level,
      message: {
        text: `Broken link ${broken.url} (${broken.status !== null ? `HTTP ${broken.status}` : broken.reason}: ${broken.statusText})`,
      },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: report.url },
          },
          ...(first?.selector
            ? {
                logicalLocations: [
                  {
                    name: first.selector,
                    fullyQualifiedName: first.selector,
                    kind: 'css-selector',
                  },
                ],
              }
            : {}),
        },
      ],
      properties: {
        source: 'links',
        brokenUrl: broken.url,
        status: broken.status,
        occurrences: broken.occurrences.length,
        ...(first?.html ? { html: first.html } : {}),
      },
    });
  }

  // 4. Performance issues (if included)
  if (report.performance) {
    for (const issue of report.performance.issues) {
      const ruleId = `perf/${issue.code}`;
      const level = impactToSarifLevel(issue.severity);
      registerRule(ruleId, issue.message, level);

      results.push({
        ruleId,
        level,
        message: { text: `${issue.message} ${issue.recommendation}` },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: report.url },
            },
          },
        ],
        properties: {
          source: 'performance',
          ...(issue.value !== undefined ? { value: issue.value } : {}),
        },
      });
    }
  }

  const sarif = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'a11y-check-mcp',
            version: '1.1.0',
            informationUri: 'https://github.com/salihbasakk/a11y-check-mcp',
            rules: Array.from(rulesMap.values()),
          },
        },
        results,
      },
    ],
  };

  return JSON.stringify(sarif, null, 2);
}

export async function exportAuditReport(
  report: FullPageAuditReport,
  format: ExportFormat,
  outputPath?: string
): Promise<ExportReportResult> {
  const content = format === 'sarif' ? formatAsSarif(report) : formatAsMarkdown(report);

  let savedPath: string | undefined;
  if (outputPath) {
    const resolvedPath = resolve(outputPath);
    await mkdir(dirname(resolvedPath), { recursive: true });
    await writeFile(resolvedPath, content, 'utf-8');
    savedPath = resolvedPath;
  }

  return {
    url: report.url,
    format,
    savedPath,
    summary: report.summary,
    content,
  };
}
