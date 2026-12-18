#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { runA11yAudit } from './audits/a11y.js';
import { runBrokenLinksAudit } from './audits/links.js';
import { runSeoAudit } from './audits/seo.js';
import { closeBrowser, withPage } from './browser.js';
import type {
  A11yAuditReport,
  BrokenLinksReport,
  FullPageAuditReport,
  PriorityItem,
  PriorityLevel,
  SeoAuditReport,
} from './types.js';

const waitUntilSchema = z
  .enum(['load', 'domcontentloaded', 'networkidle'])
  .optional()
  .describe('Navigation wait strategy (default: "networkidle" with safe dev-server fallback).');

const wcagLevelSchema = z
  .enum(['AA', 'AAA'])
  .optional()
  .describe('WCAG 2.1 conformance level to test against (default: "AA").');

function buildPrioritizedIssues(
  a11y: A11yAuditReport,
  seo: SeoAuditReport,
  links: BrokenLinksReport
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
    const extraCount = violation.nodes.length > 1 ? ` (+${violation.nodes.length - 1} more elements)` : '';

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

  return buckets;
}

function formatErrorResult(toolName: string, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(
          {
            error: true,
            tool: toolName,
            message,
          },
          null,
          2
        ),
      },
    ],
  };
}

function formatJsonResult(payload: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

const server = new McpServer({
  name: 'a11y-check-mcp',
  version: '1.0.0',
});

// 1. audit_accessibility
server.registerTool(
  'audit_accessibility',
  {
    title: 'Audit Accessibility (WCAG / axe-core)',
    description:
      'Runs an axe-core WCAG 2.1 AA/AAA accessibility audit on a URL or localhost dev server. Returns violations with severity (critical, serious, moderate, minor), rule explanation, CSS selector, and failing HTML snippet so issues can be located and fixed in source code.',
    inputSchema: {
      url: z
        .string()
        .min(1)
        .describe('Target URL or local dev server (e.g. "http://localhost:3000" or "https://example.com").'),
      wcagLevel: wcagLevelSchema,
      includeIncomplete: z
        .boolean()
        .optional()
        .describe('Include incomplete checks requiring manual review (default: false).'),
      viewportWidth: z.number().int().min(320).max(3840).optional().describe('Viewport width in px (default: 1280).'),
      viewportHeight: z.number().int().min(320).max(2160).optional().describe('Viewport height in px (default: 800).'),
      waitUntil: waitUntilSchema,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
    },
  },
  async ({ url, wcagLevel, includeIncomplete, viewportWidth, viewportHeight, waitUntil }) => {
    try {
      const report = await withPage(
        url,
        {
          waitUntil,
          viewport:
            viewportWidth || viewportHeight
              ? { width: viewportWidth ?? 1280, height: viewportHeight ?? 800 }
              : undefined,
        },
        async (page, resolvedUrl) =>
          runA11yAudit(page, resolvedUrl, { wcagLevel, includeIncomplete })
      );
      return formatJsonResult(report);
    } catch (err) {
      return formatErrorResult('audit_accessibility', err);
    }
  }
);

// 2. audit_seo
server.registerTool(
  'audit_seo',
  {
    title: 'Audit SEO & Metadata',
    description:
      'Audits a URL or localhost page for SEO fundamentals: title, meta description, canonical, Open Graph, Twitter Card, viewport, html lang, heading hierarchy (h1-h6), and image alt attributes. Returns an SEO score (0-100) and actionable issues with CSS selectors and HTML snippets.',
    inputSchema: {
      url: z.string().min(1).describe('Target URL or localhost server to audit.'),
      waitUntil: waitUntilSchema,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
    },
  },
  async ({ url, waitUntil }) => {
    try {
      const report = await withPage(url, { waitUntil }, async (page, resolvedUrl) =>
        runSeoAudit(page, resolvedUrl)
      );
      return formatJsonResult(report);
    } catch (err) {
      return formatErrorResult('audit_seo', err);
    }
  }
);

// 3. check_broken_links
server.registerTool(
  'check_broken_links',
  {
    title: 'Check Broken Links',
    description:
      'Extracts all links (<a href>) on a page and checks them in parallel using HEAD requests (with GET fallback). Reports 4xx, 5xx, timed-out, or unreachable URLs along with link text, CSS selectors, and HTML snippets.',
    inputSchema: {
      url: z.string().min(1).describe('Target URL or localhost server to scan for broken links.'),
      includeExternal: z
        .boolean()
        .optional()
        .describe('Whether to check links pointing to external domains (default: true).'),
      concurrency: z
        .number()
        .int()
        .min(1)
        .max(30)
        .optional()
        .describe('Maximum parallel HTTP requests (default: 10).'),
      linkTimeoutMs: z
        .number()
        .int()
        .min(1000)
        .max(30000)
        .optional()
        .describe('Per-link timeout in milliseconds (default: 8000).'),
      waitUntil: waitUntilSchema,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
    },
  },
  async ({ url, includeExternal, concurrency, linkTimeoutMs, waitUntil }) => {
    try {
      const report = await withPage(url, { waitUntil }, async (page, resolvedUrl) =>
        runBrokenLinksAudit(page, resolvedUrl, { includeExternal, concurrency, linkTimeoutMs })
      );
      return formatJsonResult(report);
    } catch (err) {
      return formatErrorResult('check_broken_links', err);
    }
  }
);

// 4. full_page_audit
server.registerTool(
  'full_page_audit',
  {
    title: 'Full Page Audit (a11y + SEO + Broken Links)',
    description:
      'Runs accessibility (axe-core), SEO, and broken-link audits together in a single browser session. Returns a prioritized summary report (critical, high, medium, low) with CSS selectors and HTML snippets, plus full detailed reports for each category.',
    inputSchema: {
      url: z.string().min(1).describe('Target URL or localhost server to audit.'),
      wcagLevel: wcagLevelSchema,
      includeExternalLinks: z
        .boolean()
        .optional()
        .describe('Whether to check external links in the broken links scan (default: true).'),
      viewportWidth: z.number().int().min(320).max(3840).optional().describe('Viewport width in px (default: 1280).'),
      viewportHeight: z.number().int().min(320).max(2160).optional().describe('Viewport height in px (default: 800).'),
      waitUntil: waitUntilSchema,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
    },
  },
  async ({ url, wcagLevel, includeExternalLinks, viewportWidth, viewportHeight, waitUntil }) => {
    try {
      const report: FullPageAuditReport = await withPage(
        url,
        {
          waitUntil,
          viewport:
            viewportWidth || viewportHeight
              ? { width: viewportWidth ?? 1280, height: viewportHeight ?? 800 }
              : undefined,
        },
        async (page, resolvedUrl, loadTimeMs) => {
          const [accessibility, seo, links] = await Promise.all([
            runA11yAudit(page, resolvedUrl, { wcagLevel }),
            runSeoAudit(page, resolvedUrl),
            runBrokenLinksAudit(page, resolvedUrl, { includeExternal: includeExternalLinks }),
          ]);

          const prioritizedIssues = buildPrioritizedIssues(accessibility, seo, links);
          const totalPriorityIssues =
            prioritizedIssues.critical.length +
            prioritizedIssues.high.length +
            prioritizedIssues.medium.length +
            prioritizedIssues.low.length;

          return {
            url: resolvedUrl,
            auditedAt: new Date().toISOString(),
            loadTimeMs,
            summary: {
              accessibilityViolations: accessibility.summary.totalViolations,
              criticalA11yViolations: accessibility.summary.byImpact.critical,
              seoScore: seo.score,
              seoErrors: seo.summary.errors,
              seoWarnings: seo.summary.warnings,
              brokenLinksCount: links.summary.brokenCount,
              totalPriorityIssues,
            },
            prioritizedIssues,
            accessibility,
            seo,
            links,
          };
        }
      );

      return formatJsonResult(report);
    } catch (err) {
      return formatErrorResult('full_page_audit', err);
    }
  }
);

async function shutdown() {
  await closeBrowser();
  await server.close().catch(() => {});
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('a11y-check-mcp server running on stdio');
}

main().catch(async (err) => {
  console.error('Fatal error starting a11y-check-mcp:', err);
  await closeBrowser();
  process.exit(1);
});
