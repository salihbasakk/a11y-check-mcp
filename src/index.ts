#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { runA11yAudit } from './audits/a11y.js';
import { runSitemapAudit } from './audits/crawler.js';
import { runBrokenLinksAudit } from './audits/links.js';
import { runPerformanceAudit, WEB_VITALS_INIT_SCRIPT } from './audits/performance.js';
import { captureAnnotatedScreenshot, type HighlightTarget } from './audits/screenshot.js';
import { runSeoAudit } from './audits/seo.js';
import { closeBrowser, withPage } from './browser.js';
import { exportAuditReport } from './exporters.js';
import { buildPrioritizedIssues } from './prioritize.js';
import type { FullPageAuditReport, WaitUntilStrategy, WcagLevel } from './types.js';

const waitUntilSchema = z
  .enum(['load', 'domcontentloaded', 'networkidle'])
  .optional()
  .describe('Navigation wait strategy (default: "networkidle" with safe dev-server fallback).');

const wcagLevelSchema = z
  .enum(['AA', 'AAA'])
  .optional()
  .describe('WCAG 2.1 conformance level to test against (default: "AA").');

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

async function runFullPageAuditSession(params: {
  url: string;
  wcagLevel?: WcagLevel;
  includeExternalLinks?: boolean;
  includePerformance?: boolean;
  viewportWidth?: number;
  viewportHeight?: number;
  waitUntil?: WaitUntilStrategy;
}): Promise<FullPageAuditReport> {
  const includePerformance = params.includePerformance ?? true;

  return withPage(
    params.url,
    {
      waitUntil: params.waitUntil,
      initScript: includePerformance ? WEB_VITALS_INIT_SCRIPT : undefined,
      viewport:
        params.viewportWidth || params.viewportHeight
          ? { width: params.viewportWidth ?? 1280, height: params.viewportHeight ?? 800 }
          : undefined,
    },
    async (page, resolvedUrl, loadTimeMs) => {
      const [accessibility, seo, links, performance] = await Promise.all([
        runA11yAudit(page, resolvedUrl, { wcagLevel: params.wcagLevel }),
        runSeoAudit(page, resolvedUrl),
        runBrokenLinksAudit(page, resolvedUrl, { includeExternal: params.includeExternalLinks }),
        includePerformance ? runPerformanceAudit(page, resolvedUrl) : Promise.resolve(undefined),
      ]);

      const prioritizedIssues = buildPrioritizedIssues(accessibility, seo, links, performance);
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
          performanceScore: performance?.score,
          totalPriorityIssues,
        },
        prioritizedIssues,
        accessibility,
        seo,
        links,
        ...(performance ? { performance } : {}),
      };
    }
  );
}

const server = new McpServer({
  name: 'a11y-check-mcp',
  version: '1.1.0',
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

// 4. audit_performance
server.registerTool(
  'audit_performance',
  {
    title: 'Audit Core Web Vitals & Performance',
    description:
      'Measures Core Web Vitals (LCP, CLS, INP, FCP, TTFB), DOM load timings, total page weight, and largest network resources. Returns a 0-100 performance score and actionable optimization recommendations.',
    inputSchema: {
      url: z.string().min(1).describe('Target URL or localhost server to benchmark.'),
      viewportWidth: z.number().int().min(320).max(3840).optional().describe('Viewport width in px (default: 1280).'),
      viewportHeight: z.number().int().min(320).max(2160).optional().describe('Viewport height in px (default: 800).'),
      waitUntil: waitUntilSchema,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
    },
  },
  async ({ url, viewportWidth, viewportHeight, waitUntil }) => {
    try {
      const report = await withPage(
        url,
        {
          waitUntil,
          initScript: WEB_VITALS_INIT_SCRIPT,
          viewport:
            viewportWidth || viewportHeight
              ? { width: viewportWidth ?? 1280, height: viewportHeight ?? 800 }
              : undefined,
        },
        async (page, resolvedUrl) => runPerformanceAudit(page, resolvedUrl)
      );
      return formatJsonResult(report);
    } catch (err) {
      return formatErrorResult('audit_performance', err);
    }
  }
);

// 5. full_page_audit
server.registerTool(
  'full_page_audit',
  {
    title: 'Full Page Audit (a11y + SEO + Broken Links + Web Vitals)',
    description:
      'Runs accessibility (axe-core), SEO, broken-link, and Core Web Vitals performance audits together in a single browser session. Returns a prioritized summary report (critical, high, medium, low) with CSS selectors and HTML snippets, plus full detailed reports.',
    inputSchema: {
      url: z.string().min(1).describe('Target URL or localhost server to audit.'),
      wcagLevel: wcagLevelSchema,
      includeExternalLinks: z
        .boolean()
        .optional()
        .describe('Whether to check external links in the broken links scan (default: true).'),
      includePerformance: z
        .boolean()
        .optional()
        .describe('Include Core Web Vitals & performance metrics (default: true).'),
      viewportWidth: z.number().int().min(320).max(3840).optional().describe('Viewport width in px (default: 1280).'),
      viewportHeight: z.number().int().min(320).max(2160).optional().describe('Viewport height in px (default: 800).'),
      waitUntil: waitUntilSchema,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
    },
  },
  async ({
    url,
    wcagLevel,
    includeExternalLinks,
    includePerformance,
    viewportWidth,
    viewportHeight,
    waitUntil,
  }) => {
    try {
      const report = await runFullPageAuditSession({
        url,
        wcagLevel,
        includeExternalLinks,
        includePerformance,
        viewportWidth,
        viewportHeight,
        waitUntil,
      });
      return formatJsonResult(report);
    } catch (err) {
      return formatErrorResult('full_page_audit', err);
    }
  }
);

// 6. capture_annotated_screenshot
server.registerTool(
  'capture_annotated_screenshot',
  {
    title: 'Capture Annotated Audit Screenshot',
    description:
      'Audits a page for accessibility, SEO, and broken links, draws numbered severity-coded bounding boxes (#1, #2, ...) over failing elements, and returns the PNG screenshot along with the annotation legend. Optionally saves the PNG to outputPath.',
    inputSchema: {
      url: z.string().min(1).describe('Target URL or localhost server to capture.'),
      wcagLevel: wcagLevelSchema,
      fullPage: z
        .boolean()
        .optional()
        .describe('Capture the entire scrollable page instead of only the viewport (default: true).'),
      outputPath: z
        .string()
        .optional()
        .describe('Optional file path to save the annotated PNG screenshot (e.g. "./audit-screenshot.png").'),
      maxAnnotations: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe('Maximum number of failing elements to highlight (default: 30).'),
      viewportWidth: z.number().int().min(320).max(3840).optional().describe('Viewport width in px (default: 1280).'),
      viewportHeight: z.number().int().min(320).max(2160).optional().describe('Viewport height in px (default: 800).'),
      waitUntil: waitUntilSchema,
    },
    annotations: {
      readOnlyHint: false,
      openWorldHint: true,
    },
  },
  async ({
    url,
    wcagLevel,
    fullPage,
    outputPath,
    maxAnnotations,
    viewportWidth,
    viewportHeight,
    waitUntil,
  }) => {
    try {
      const result = await withPage(
        url,
        {
          waitUntil,
          viewport:
            viewportWidth || viewportHeight
              ? { width: viewportWidth ?? 1280, height: viewportHeight ?? 800 }
              : undefined,
        },
        async (page, resolvedUrl) => {
          const [a11y, seo, links] = await Promise.all([
            runA11yAudit(page, resolvedUrl, { wcagLevel }),
            runSeoAudit(page, resolvedUrl),
            runBrokenLinksAudit(page, resolvedUrl, { includeExternal: false }),
          ]);

          const targets: HighlightTarget[] = [];

          for (const v of a11y.violations) {
            const severity =
              v.impact === 'critical'
                ? 'critical'
                : v.impact === 'serious'
                  ? 'high'
                  : v.impact === 'moderate'
                    ? 'medium'
                    : 'low';
            for (const node of v.nodes) {
              targets.push({
                selector: node.selector,
                source: 'accessibility',
                severity,
                label: `[a11y:${v.id}] ${v.help}`,
              });
            }
          }

          for (const broken of links.brokenLinks) {
            const severity = broken.status !== null && broken.status >= 500 ? 'critical' : 'high';
            for (const occ of broken.occurrences) {
              targets.push({
                selector: occ.selector,
                source: 'links',
                severity,
                label: `[link:${broken.status ?? broken.reason}] ${broken.url}`,
              });
            }
          }

          for (const issue of seo.issues) {
            if (!issue.selector) continue;
            const severity =
              issue.severity === 'error' ? 'high' : issue.severity === 'warning' ? 'medium' : 'low';
            targets.push({
              selector: issue.selector,
              source: 'seo',
              severity,
              label: `[seo:${issue.code}] ${issue.message}`,
            });
          }

          return captureAnnotatedScreenshot(page, resolvedUrl, targets, {
            fullPage,
            outputPath,
            maxAnnotations,
          });
        }
      );

      const { imageBase64, ...metadata } = result;
      return {
        content: [
          {
            type: 'image' as const,
            data: imageBase64,
            mimeType: 'image/png',
          },
          {
            type: 'text' as const,
            text: JSON.stringify(metadata, null, 2),
          },
        ],
      };
    } catch (err) {
      return formatErrorResult('capture_annotated_screenshot', err);
    }
  }
);

// 7. audit_sitemap
server.registerTool(
  'audit_sitemap',
  {
    title: 'Multi-Page Site Crawler & Sitemap Audit',
    description:
      'Audits multiple pages across a site by reading sitemap.xml (if available) or crawling internal links breadth-first from startUrl. Returns aggregated accessibility, SEO, broken link, and optional performance scores plus the worst-performing pages.',
    inputSchema: {
      url: z
        .string()
        .min(1)
        .describe('Start URL or sitemap.xml URL (e.g. "http://localhost:3000" or "https://example.com/sitemap.xml").'),
      maxPages: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe('Maximum number of pages to audit (default: 10, max: 50).'),
      maxDepth: z
        .number()
        .int()
        .min(0)
        .max(5)
        .optional()
        .describe('Maximum BFS crawl depth when discovering internal links (default: 2).'),
      useSitemap: z
        .boolean()
        .optional()
        .describe('Try discovering URLs from /sitemap.xml first before crawling links (default: true).'),
      wcagLevel: wcagLevelSchema,
      includeExternalLinks: z
        .boolean()
        .optional()
        .describe('Check external links on every crawled page (default: false for speed).'),
      includePerformance: z
        .boolean()
        .optional()
        .describe('Measure Core Web Vitals on every crawled page (default: false).'),
      waitUntil: waitUntilSchema,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: true,
    },
  },
  async ({
    url,
    maxPages,
    maxDepth,
    useSitemap,
    wcagLevel,
    includeExternalLinks,
    includePerformance,
    waitUntil,
  }) => {
    try {
      const report = await runSitemapAudit(url, {
        maxPages,
        maxDepth,
        useSitemap,
        wcagLevel,
        includeExternalLinks,
        includePerformance,
        waitUntil,
      });
      return formatJsonResult(report);
    } catch (err) {
      return formatErrorResult('audit_sitemap', err);
    }
  }
);

// 8. export_audit_report
server.registerTool(
  'export_audit_report',
  {
    title: 'Export Audit Report (Markdown / SARIF)',
    description:
      'Runs a full page audit (accessibility, SEO, broken links, Core Web Vitals) and exports it as GitHub-flavored Markdown (for PR comments / CI job summaries) or SARIF v2.1.0 JSON (for GitHub Code Scanning). Optionally writes the report to outputPath.',
    inputSchema: {
      url: z.string().min(1).describe('Target URL or localhost server to audit and export.'),
      format: z
        .enum(['markdown', 'sarif'])
        .describe('Export format: "markdown" for PR/CI summaries or "sarif" for GitHub Code Scanning.'),
      outputPath: z
        .string()
        .optional()
        .describe('Optional file path to save the exported report (e.g. "./audit-report.md" or "./audit.sarif").'),
      wcagLevel: wcagLevelSchema,
      includeExternalLinks: z
        .boolean()
        .optional()
        .describe('Whether to check external links (default: true).'),
      includePerformance: z
        .boolean()
        .optional()
        .describe('Include Core Web Vitals & performance checks (default: true).'),
      waitUntil: waitUntilSchema,
    },
    annotations: {
      readOnlyHint: false,
      openWorldHint: true,
    },
  },
  async ({
    url,
    format,
    outputPath,
    wcagLevel,
    includeExternalLinks,
    includePerformance,
    waitUntil,
  }) => {
    try {
      const fullReport = await runFullPageAuditSession({
        url,
        wcagLevel,
        includeExternalLinks,
        includePerformance,
        waitUntil,
      });
      const exported = await exportAuditReport(fullReport, format, outputPath);
      return formatJsonResult(exported);
    } catch (err) {
      return formatErrorResult('export_audit_report', err);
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
