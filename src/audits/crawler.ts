import { normalizeUrl, withPage } from '../browser.js';
import { buildPrioritizedIssues, flattenTopPriorityIssues } from '../prioritize.js';
import type {
  AuthCookie,
  ColorScheme,
  PageCrawlResult,
  ReducedMotion,
  SitemapAuditReport,
  WaitUntilStrategy,
  WcagLevel,
} from '../types.js';
import { runA11yAudit } from './a11y.js';
import { runBrokenLinksAudit } from './links.js';
import { runPerformanceAudit, WEB_VITALS_INIT_SCRIPT } from './performance.js';
import { runSeoAudit } from './seo.js';

export interface SitemapAuditOptions {
  maxPages?: number;
  maxDepth?: number;
  wcagLevel?: WcagLevel;
  includeExternalLinks?: boolean;
  includePerformance?: boolean;
  useSitemap?: boolean;
  waitUntil?: WaitUntilStrategy;
  colorScheme?: ColorScheme;
  reducedMotion?: ReducedMotion;
  headers?: Record<string, string>;
  cookies?: AuthCookie[];
}

const DEFAULT_MAX_PAGES = 10;
const MAX_ALLOWED_PAGES = 50;
const DEFAULT_MAX_DEPTH = 2;
const ASSET_EXT_REGEX =
  /\.(png|jpe?g|gif|webp|avif|svg|ico|pdf|zip|gz|tar|mp4|webm|mp3|wav|woff2?|ttf|eot|css|js|mjs|map|json|xml)$/i;

function canonicalizeInternalUrl(raw: string, expectedOrigin: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.origin !== expectedOrigin) return null;
    if (ASSET_EXT_REGEX.test(parsed.pathname)) return null;
    parsed.hash = '';
    // Normalize trailing slash on non-root paths to avoid duplicate crawls.
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function extractLocUrls(xml: string): string[] {
  const matches: string[] = [];
  const regex = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let match: RegExpExecArray | null = regex.exec(xml);
  while (match !== null) {
    matches.push(match[1].trim());
    match = regex.exec(xml);
  }
  return matches;
}

async function fetchSitemapUrls(
  sitemapUrl: string,
  expectedOrigin: string,
  maxPages: number,
  depth = 0
): Promise<string[]> {
  if (depth > 1) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch(sitemapUrl, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { accept: 'application/xml, text/xml, */*' },
    });
    if (!res.ok) return [];
    const text = await res.text();
    const locs = extractLocUrls(text);
    if (locs.length === 0) return [];

    const collected: string[] = [];
    const seen = new Set<string>();

    // Handle sitemap index files (<sitemapindex>) by following up to 3 child sitemaps.
    if (/<sitemapindex/i.test(text)) {
      for (const childUrl of locs.slice(0, 3)) {
        if (collected.length >= maxPages) break;
        const childUrls = await fetchSitemapUrls(
          childUrl,
          expectedOrigin,
          maxPages - collected.length,
          depth + 1
        );
        for (const u of childUrls) {
          if (!seen.has(u) && collected.length < maxPages) {
            seen.add(u);
            collected.push(u);
          }
        }
      }
      return collected;
    }

    for (const loc of locs) {
      const normalized = canonicalizeInternalUrl(loc, expectedOrigin);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        collected.push(normalized);
        if (collected.length >= maxPages) break;
      }
    }

    return collected;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function runSitemapAudit(
  rawStartUrl: string,
  options: SitemapAuditOptions = {}
): Promise<SitemapAuditReport> {
  const startUrl = normalizeUrl(rawStartUrl);
  const startParsed = new URL(startUrl);
  const origin = startParsed.origin;
  const maxPages = Math.max(1, Math.min(MAX_ALLOWED_PAGES, options.maxPages ?? DEFAULT_MAX_PAGES));
  const maxDepth = Math.max(0, Math.min(5, options.maxDepth ?? DEFAULT_MAX_DEPTH));
  const useSitemap = options.useSitemap ?? true;
  const includeExternalLinks = options.includeExternalLinks ?? false;
  const includePerformance = options.includePerformance ?? false;

  let discoveryMode: 'sitemap' | 'crawl' = 'crawl';
  let queue: Array<{ url: string; depth: number }> = [];
  const visited = new Set<string>();

  if (useSitemap) {
    const sitemapCandidate = startParsed.pathname.endsWith('.xml')
      ? startUrl
      : `${origin}/sitemap.xml`;
    const sitemapUrls = await fetchSitemapUrls(sitemapCandidate, origin, maxPages);
    if (sitemapUrls.length > 0) {
      discoveryMode = 'sitemap';
      queue = sitemapUrls.map((url) => ({ url, depth: 0 }));
    }
  }

  if (queue.length === 0) {
    const normalizedStart = canonicalizeInternalUrl(startUrl, origin) ?? startUrl;
    queue = [{ url: normalizedStart, depth: 0 }];
  }

  const pages: PageCrawlResult[] = [];
  let pagesDiscovered = queue.length;

  while (queue.length > 0 && pages.length < maxPages) {
    const current = queue.shift()!;
    if (visited.has(current.url)) continue;
    visited.add(current.url);

    try {
      const outcome = await withPage(
        current.url,
        {
          waitUntil: options.waitUntil,
          colorScheme: options.colorScheme,
          reducedMotion: options.reducedMotion,
          headers: options.headers,
          cookies: options.cookies,
          initScript: includePerformance ? WEB_VITALS_INIT_SCRIPT : undefined,
        },
        async (page, resolvedUrl, loadTimeMs) => {
          const [a11y, seo, links, perf] = await Promise.all([
            runA11yAudit(page, resolvedUrl, { wcagLevel: options.wcagLevel }),
            runSeoAudit(page, resolvedUrl),
            runBrokenLinksAudit(page, resolvedUrl, { includeExternal: includeExternalLinks }),
            includePerformance ? runPerformanceAudit(page, resolvedUrl) : Promise.resolve(undefined),
          ]);

          let discoveredLinks: string[] = [];
          if (discoveryMode === 'crawl' && current.depth < maxDepth) {
            discoveredLinks = await page.evaluate(() =>
              Array.from(document.querySelectorAll('a[href]'))
                .map((a) => (a as HTMLAnchorElement).href)
                .filter(Boolean)
            );
          }

          return { a11y, seo, links, perf, resolvedUrl, loadTimeMs, discoveredLinks };
        }
      );

      if (discoveryMode === 'crawl' && current.depth < maxDepth) {
        for (const href of outcome.discoveredLinks) {
          const nextUrl = canonicalizeInternalUrl(href, origin);
          if (
            nextUrl &&
            !visited.has(nextUrl) &&
            !queue.some((q) => q.url === nextUrl) &&
            visited.size + queue.length < maxPages * 2
          ) {
            queue.push({ url: nextUrl, depth: current.depth + 1 });
            pagesDiscovered += 1;
          }
        }
      }

      const prioritized = buildPrioritizedIssues(
        outcome.a11y,
        outcome.seo,
        outcome.links,
        outcome.perf
      );

      pages.push({
        url: outcome.resolvedUrl,
        status: 'ok',
        loadTimeMs: outcome.loadTimeMs,
        summary: {
          accessibilityViolations: outcome.a11y.summary.totalViolations,
          criticalA11yViolations: outcome.a11y.summary.byImpact.critical,
          seoScore: outcome.seo.score,
          brokenLinksCount: outcome.links.summary.brokenCount,
          performanceScore: outcome.perf?.score,
        },
        topIssues: flattenTopPriorityIssues(prioritized, 5),
      });
    } catch (err: unknown) {
      pages.push({
        url: current.url,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const okPages = pages.filter((p) => p.status === 'ok' && p.summary);
  const failedPages = pages.filter((p) => p.status === 'error');

  const totalA11yViolations = okPages.reduce(
    (sum, p) => sum + (p.summary?.accessibilityViolations ?? 0),
    0
  );
  const totalCriticalA11y = okPages.reduce(
    (sum, p) => sum + (p.summary?.criticalA11yViolations ?? 0),
    0
  );
  const totalBrokenLinks = okPages.reduce(
    (sum, p) => sum + (p.summary?.brokenLinksCount ?? 0),
    0
  );
  const averageSeoScore =
    okPages.length > 0
      ? Math.round(
          okPages.reduce((sum, p) => sum + (p.summary?.seoScore ?? 0), 0) / okPages.length
        )
      : 0;

  const perfScores = okPages
    .map((p) => p.summary?.performanceScore)
    .filter((s): s is number => typeof s === 'number');
  const averagePerformanceScore =
    perfScores.length > 0
      ? Math.round(perfScores.reduce((sum, s) => sum + s, 0) / perfScores.length)
      : undefined;

  const worstPages = [...okPages]
    .sort((a, b) => {
      const scoreA =
        (a.summary?.criticalA11yViolations ?? 0) * 10 +
        (a.summary?.brokenLinksCount ?? 0) * 5 +
        (100 - (a.summary?.seoScore ?? 100));
      const scoreB =
        (b.summary?.criticalA11yViolations ?? 0) * 10 +
        (b.summary?.brokenLinksCount ?? 0) * 5 +
        (100 - (b.summary?.seoScore ?? 100));
      return scoreB - scoreA;
    })
    .slice(0, 5)
    .map((p) => ({
      url: p.url,
      criticalCount: p.summary?.criticalA11yViolations ?? 0,
      seoScore: p.summary?.seoScore ?? 0,
      brokenLinks: p.summary?.brokenLinksCount ?? 0,
    }));

  return {
    startUrl,
    auditedAt: new Date().toISOString(),
    discoveryMode,
    maxPages,
    pagesDiscovered,
    pagesAudited: okPages.length,
    pagesFailed: failedPages.length,
    aggregate: {
      totalA11yViolations,
      totalCriticalA11y,
      averageSeoScore,
      totalBrokenLinks,
      averagePerformanceScore,
      worstPages,
    },
    pages,
  };
}
