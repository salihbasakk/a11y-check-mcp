import type { Page } from 'playwright';
import type { BrokenLink, BrokenLinksReport, LinkOccurrence } from '../types.js';

interface RawLink {
  rawHref: string;
  resolvedHref: string;
  text: string;
  selector: string;
  html: string;
}

export interface BrokenLinksOptions {
  concurrency?: number;
  linkTimeoutMs?: number;
  includeExternal?: boolean;
}

const DEFAULT_CONCURRENCY = 10;
const DEFAULT_LINK_TIMEOUT_MS = 8_000;
const HEAD_FALLBACK_STATUSES = new Set([400, 403, 405, 501]);

interface LinkCheckResult {
  ok: boolean;
  status: number | null;
  statusText: string;
  reason?: 'http_error' | 'timeout' | 'network_error';
  responseTimeMs: number;
}

async function checkSingleUrl(targetUrl: string, timeoutMs: number): Promise<LinkCheckResult> {
  const startedAt = Date.now();

  const attempt = async (method: 'HEAD' | 'GET'): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(targetUrl, {
        method,
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'user-agent': 'a11y-check-mcp/1.0 (+https://github.com/salihbasakk/a11y-check-mcp)',
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
      });
      // Immediately cancel body stream on GET so large payloads are not downloaded.
      if (method === 'GET' && response.body) {
        await response.body.cancel().catch(() => {});
      }
      return response;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let response = await attempt('HEAD');

    if (HEAD_FALLBACK_STATUSES.has(response.status)) {
      response = await attempt('GET');
    }

    const responseTimeMs = Date.now() - startedAt;
    if (response.status >= 400) {
      return {
        ok: false,
        status: response.status,
        statusText: response.statusText || `HTTP ${response.status}`,
        reason: 'http_error',
        responseTimeMs,
      };
    }

    return {
      ok: true,
      status: response.status,
      statusText: response.statusText || 'OK',
      responseTimeMs,
    };
  } catch (err: unknown) {
    const responseTimeMs = Date.now() - startedAt;
    const isAbort =
      err instanceof Error && (err.name === 'AbortError' || err.message.toLowerCase().includes('abort'));

    return {
      ok: false,
      status: null,
      statusText: isAbort
        ? `Timed out after ${timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : 'Network error',
      reason: isAbort ? 'timeout' : 'network_error',
      responseTimeMs,
    };
  }
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await worker(items[currentIndex]);
    }
  });

  await Promise.all(workers);
  return results;
}

export async function runBrokenLinksAudit(
  page: Page,
  pageUrl: string,
  options: BrokenLinksOptions = {}
): Promise<BrokenLinksReport> {
  const concurrency = Math.max(1, Math.min(30, options.concurrency ?? DEFAULT_CONCURRENCY));
  const linkTimeoutMs = options.linkTimeoutMs ?? DEFAULT_LINK_TIMEOUT_MS;
  const includeExternal = options.includeExternal ?? true;

  const rawLinks: RawLink[] = await page.evaluate(() => {
    const truncateHtml = (el: Element): string => {
      const normalized = el.outerHTML.replace(/\s+/g, ' ').trim();
      return normalized.length <= 240 ? normalized : `${normalized.slice(0, 237)}...`;
    };

    const getCssSelector = (el: Element): string => {
      if (el.id) {
        return `#${CSS.escape(el.id)}`;
      }
      const parts: string[] = [];
      let current: Element | null = el;
      let depth = 0;

      while (current && current.nodeType === Node.ELEMENT_NODE && depth < 4) {
        let part = current.tagName.toLowerCase();
        if (current.id) {
          parts.unshift(`#${CSS.escape(current.id)}`);
          break;
        }
        const classList = Array.from(current.classList)
          .filter((cls) => cls.length > 0 && cls.length < 40)
          .slice(0, 2);
        if (classList.length > 0) {
          part += classList.map((cls) => `.${CSS.escape(cls)}`).join('');
        }
        const parent: Element | null = current.parentElement;
        if (parent) {
          const sameTagSiblings = Array.from(parent.children).filter(
            (child) => child.tagName === current!.tagName
          );
          if (sameTagSiblings.length > 1) {
            const index = sameTagSiblings.indexOf(current) + 1;
            part += `:nth-of-type(${index})`;
          }
        }
        parts.unshift(part);
        current = parent;
        depth += 1;
      }

      return parts.join(' > ');
    };

    return Array.from(document.querySelectorAll('a[href]')).map((el) => {
      const anchor = el as HTMLAnchorElement;
      return {
        rawHref: (anchor.getAttribute('href') || '').trim(),
        resolvedHref: anchor.href || '',
        text: (anchor.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100),
        selector: getCssSelector(anchor),
        html: truncateHtml(anchor),
      };
    });
  });

  const pageOrigin = new URL(pageUrl).origin;
  const urlToOccurrences = new Map<string, LinkOccurrence[]>();
  let skippedCount = 0;

  for (const link of rawLinks) {
    if (
      !link.rawHref ||
      link.rawHref.startsWith('#') ||
      /^(mailto:|tel:|javascript:|data:|blob:)/i.test(link.rawHref)
    ) {
      skippedCount += 1;
      continue;
    }

    let parsed: URL;
    try {
      parsed = new URL(link.resolvedHref);
    } catch {
      skippedCount += 1;
      continue;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      skippedCount += 1;
      continue;
    }

    if (!includeExternal && parsed.origin !== pageOrigin) {
      skippedCount += 1;
      continue;
    }

    // Strip hash fragment for deduplicated HTTP checking.
    parsed.hash = '';
    const normalizedUrl = parsed.toString();

    const list = urlToOccurrences.get(normalizedUrl) ?? [];
    list.push({
      text: link.text || '(no text)',
      selector: link.selector,
      html: link.html,
    });
    urlToOccurrences.set(normalizedUrl, list);
  }

  const uniqueUrls = Array.from(urlToOccurrences.keys());
  const checkResults = await runWithConcurrency(uniqueUrls, concurrency, async (targetUrl) => ({
    url: targetUrl,
    result: await checkSingleUrl(targetUrl, linkTimeoutMs),
  }));

  const brokenLinks: BrokenLink[] = [];
  let validCount = 0;

  for (const { url, result } of checkResults) {
    if (result.ok) {
      validCount += 1;
    } else {
      brokenLinks.push({
        url,
        status: result.status,
        statusText: result.statusText,
        reason: result.reason ?? 'network_error',
        responseTimeMs: result.responseTimeMs,
        occurrences: urlToOccurrences.get(url) ?? [],
      });
    }
  }

  // Sort broken links: 5xx first, then 4xx, then timeouts/network errors.
  brokenLinks.sort((a, b) => {
    const scoreA = a.status === null ? 0 : a.status >= 500 ? 2 : 1;
    const scoreB = b.status === null ? 0 : b.status >= 500 ? 2 : 1;
    return scoreB - scoreA;
  });

  return {
    url: pageUrl,
    auditedAt: new Date().toISOString(),
    summary: {
      totalLinksFound: rawLinks.length,
      uniqueUrlsChecked: uniqueUrls.length,
      validCount,
      brokenCount: brokenLinks.length,
      skippedCount,
    },
    brokenLinks,
  };
}
