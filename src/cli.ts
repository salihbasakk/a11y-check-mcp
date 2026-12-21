import { runA11yAudit } from './audits/a11y.js';
import { runBrokenLinksAudit } from './audits/links.js';
import { runPerformanceAudit, WEB_VITALS_INIT_SCRIPT } from './audits/performance.js';
import { captureAnnotatedScreenshot, type HighlightTarget } from './audits/screenshot.js';
import { runSeoAudit } from './audits/seo.js';
import { closeBrowser, withPage } from './browser.js';
import { exportAuditReport } from './exporters.js';
import { buildPrioritizedIssues } from './prioritize.js';
import type { ColorScheme, FullPageAuditReport, PriorityLevel, ReducedMotion, WcagLevel } from './types.js';

const VERSION = '1.2.0';

const HELP_TEXT = `a11y-check-mcp v${VERSION} — Accessibility (WCAG), SEO, Broken Links & Web Vitals

Usage:
  a11y-check-mcp                       Start MCP server over stdio (default for Cursor / Claude)
  a11y-check-mcp --ci <url> [options]  Run one-shot audit in CLI / CI mode

Options:
  --ci <url>               Run CI audit against target URL (or pass URL as first argument)
  --wcag <AA|AAA>          WCAG 2.1 level (default: AA)
  --dark                   Emulate prefers-color-scheme: dark
  --reduced-motion         Emulate prefers-reduced-motion: reduce
  --header "Key: Value"    Add custom HTTP header (repeatable, e.g. Authorization)
  --fail-on <level>        Exit code 1 if issues >= level (critical|high|medium|low|none, default: critical)
  --markdown <path>        Write GitHub-flavored Markdown report to file
  --sarif <path>           Write SARIF v2.1.0 report to file (for GitHub Code Scanning)
  --screenshot <path>      Save annotated PNG screenshot highlighting failing elements
  --no-external-links      Skip external links for faster CI runs
  --json                   Print full JSON report to stdout
  -v, --version            Show version
  -h, --help               Show this help message
`;

type FailOnLevel = PriorityLevel | 'none';

interface ParsedCliArgs {
  showHelp: boolean;
  showVersion: boolean;
  url?: string;
  wcagLevel: WcagLevel;
  colorScheme?: ColorScheme;
  reducedMotion?: ReducedMotion;
  headers: Record<string, string>;
  failOn: FailOnLevel;
  markdownPath?: string;
  sarifPath?: string;
  screenshotPath?: string;
  includeExternalLinks: boolean;
  outputJson: boolean;
}

function parseArgs(argv: string[]): ParsedCliArgs {
  const parsed: ParsedCliArgs = {
    showHelp: false,
    showVersion: false,
    wcagLevel: 'AA',
    headers: {},
    failOn: 'critical',
    includeExternalLinks: true,
    outputJson: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      parsed.showHelp = true;
    } else if (arg === '-v' || arg === '--version') {
      parsed.showVersion = true;
    } else if (arg === '--ci' || arg === 'audit') {
      if (argv[i + 1] && !argv[i + 1].startsWith('-')) {
        parsed.url = argv[++i];
      }
    } else if (arg === '--wcag' && argv[i + 1]) {
      const val = argv[++i].toUpperCase();
      if (val === 'AA' || val === 'AAA') parsed.wcagLevel = val;
    } else if (arg === '--dark') {
      parsed.colorScheme = 'dark';
    } else if (arg === '--reduced-motion') {
      parsed.reducedMotion = 'reduce';
    } else if (arg === '--header' && argv[i + 1]) {
      const raw = argv[++i];
      const colonIdx = raw.indexOf(':');
      if (colonIdx > 0) {
        const key = raw.slice(0, colonIdx).trim();
        const val = raw.slice(colonIdx + 1).trim();
        if (key) parsed.headers[key] = val;
      }
    } else if (arg === '--fail-on' && argv[i + 1]) {
      const val = argv[++i].toLowerCase();
      if (val === 'critical' || val === 'high' || val === 'medium' || val === 'low' || val === 'none') {
        parsed.failOn = val;
      }
    } else if (arg === '--markdown' && argv[i + 1]) {
      parsed.markdownPath = argv[++i];
    } else if (arg === '--sarif' && argv[i + 1]) {
      parsed.sarifPath = argv[++i];
    } else if (arg === '--screenshot' && argv[i + 1]) {
      parsed.screenshotPath = argv[++i];
    } else if (arg === '--no-external-links') {
      parsed.includeExternalLinks = false;
    } else if (arg === '--json') {
      parsed.outputJson = true;
    } else if (!arg.startsWith('-') && !parsed.url) {
      parsed.url = arg;
    }
  }

  return parsed;
}

function shouldFail(report: FullPageAuditReport, failOn: FailOnLevel): boolean {
  if (failOn === 'none') return false;
  const p = report.prioritizedIssues;
  if (failOn === 'critical') return p.critical.length > 0;
  if (failOn === 'high') return p.critical.length + p.high.length > 0;
  if (failOn === 'medium') return p.critical.length + p.high.length + p.medium.length > 0;
  return report.summary.totalPriorityIssues > 0;
}

export async function runCli(argv: string[]): Promise<number> {
  const args = parseArgs(argv);

  if (args.showVersion) {
    console.log(VERSION);
    return 0;
  }

  if (args.showHelp || !args.url) {
    console.log(HELP_TEXT);
    return args.showHelp ? 0 : 1;
  }

  try {
    const report: FullPageAuditReport = await withPage(
      args.url,
      {
        colorScheme: args.colorScheme,
        reducedMotion: args.reducedMotion,
        headers: Object.keys(args.headers).length > 0 ? args.headers : undefined,
        initScript: WEB_VITALS_INIT_SCRIPT,
      },
      async (page, resolvedUrl, loadTimeMs) => {
        const [accessibility, seo, links, performance] = await Promise.all([
          runA11yAudit(page, resolvedUrl, { wcagLevel: args.wcagLevel }),
          runSeoAudit(page, resolvedUrl),
          runBrokenLinksAudit(page, resolvedUrl, { includeExternal: args.includeExternalLinks }),
          runPerformanceAudit(page, resolvedUrl),
        ]);

        if (args.screenshotPath) {
          const targets: HighlightTarget[] = [];
          for (const v of accessibility.violations) {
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
          await captureAnnotatedScreenshot(page, resolvedUrl, targets, {
            outputPath: args.screenshotPath,
          });
        }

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
            performanceScore: performance.score,
            totalPriorityIssues,
          },
          prioritizedIssues,
          accessibility,
          seo,
          links,
          performance,
        };
      }
    );

    if (args.markdownPath) {
      await exportAuditReport(report, 'markdown', args.markdownPath);
    }
    if (args.sarifPath) {
      await exportAuditReport(report, 'sarif', args.sarifPath);
    }

    if (args.outputJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`\nAudit complete for ${report.url} (${report.loadTimeMs}ms)`);
      console.log(
        `  Accessibility : ${report.summary.accessibilityViolations} violations (${report.summary.criticalA11yViolations} critical)`
      );
      console.log(
        `  SEO Score     : ${report.summary.seoScore}/100 (${report.summary.seoErrors} errors, ${report.summary.seoWarnings} warnings)`
      );
      console.log(`  Broken Links  : ${report.summary.brokenLinksCount}`);
      console.log(`  Performance   : ${report.summary.performanceScore ?? 'N/A'}/100`);
      console.log(
        `  Priority      : critical=${report.prioritizedIssues.critical.length}, high=${report.prioritizedIssues.high.length}, medium=${report.prioritizedIssues.medium.length}, low=${report.prioritizedIssues.low.length}`
      );
      if (args.markdownPath) console.log(`  Markdown      : ${args.markdownPath}`);
      if (args.sarifPath) console.log(`  SARIF         : ${args.sarifPath}`);
      if (args.screenshotPath) console.log(`  Screenshot    : ${args.screenshotPath}`);
      console.log('');
    }

    return shouldFail(report, args.failOn) ? 1 : 0;
  } catch (err: unknown) {
    console.error(`Audit failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  } finally {
    await closeBrowser();
  }
}
