import type { Page } from 'playwright';
import type {
  PerformanceAuditReport,
  PerformanceIssue,
  ResourceEntrySummary,
  VitalMetric,
  VitalRating,
} from '../types.js';

/**
 * Injected via context.addInitScript() before page navigation so PerformanceObserver
 * captures LCP, CLS, FCP, and INP from the very first paint.
 */
export const WEB_VITALS_INIT_SCRIPT = `(() => {
  const store = {
    lcp: null,
    cls: 0,
    inp: null,
    fcp: null,
    clsSupported: false,
  };
  window.__a11yCheckVitals = store;

  try {
    const lcpObserver = new PerformanceObserver((list) => {
      const entries = list.getEntries();
      const last = entries[entries.length - 1];
      if (last) {
        store.lcp = Math.round(last.startTime);
      }
    });
    lcpObserver.observe({ type: 'largest-contentful-paint', buffered: true });
  } catch {}

  try {
    const clsObserver = new PerformanceObserver((list) => {
      store.clsSupported = true;
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) {
          store.cls += entry.value;
        }
      }
    });
    clsObserver.observe({ type: 'layout-shift', buffered: true });
    store.clsSupported = true;
  } catch {}

  try {
    const paintObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.name === 'first-contentful-paint') {
          store.fcp = Math.round(entry.startTime);
        }
      }
    });
    paintObserver.observe({ type: 'paint', buffered: true });
  } catch {}

  try {
    const inpObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.interactionId && entry.interactionId > 0) {
          const duration = Math.round(entry.duration);
          if (store.inp === null || duration > store.inp) {
            store.inp = duration;
          }
        }
      }
    });
    inpObserver.observe({ type: 'event', buffered: true, durationThreshold: 16 });
  } catch {}
})();`;

function rateMetric(value: number | null, good: number, poor: number): VitalRating {
  if (value === null || Number.isNaN(value)) {
    return 'unavailable';
  }
  if (value <= good) return 'good';
  if (value <= poor) return 'needs-improvement';
  return 'poor';
}

function buildMetric(
  value: number | null,
  unit: 'ms' | 'score',
  good: number,
  poor: number
): VitalMetric {
  const rounded =
    value === null ? null : unit === 'score' ? Math.round(value * 1000) / 1000 : Math.round(value);
  return {
    value: rounded,
    unit,
    rating: rateMetric(rounded, good, poor),
    threshold: { good, poor },
  };
}

interface RawPerfData {
  lcp: number | null;
  cls: number | null;
  inp: number | null;
  fcp: number | null;
  ttfb: number | null;
  domContentLoadedMs: number | null;
  loadEventMs: number | null;
  totalRequests: number;
  totalTransferBytes: number;
  byType: Record<string, number>;
  largestResources: ResourceEntrySummary[];
}

export async function runPerformanceAudit(
  page: Page,
  url: string
): Promise<PerformanceAuditReport> {
  // Brief settle so buffered LCP & CLS observers flush before reading.
  await page.waitForTimeout(300);

  const raw: RawPerfData = await page.evaluate(() => {
    const vitals = (
      window as unknown as {
        __a11yCheckVitals?: {
          lcp: number | null;
          cls: number;
          inp: number | null;
          fcp: number | null;
          clsSupported: boolean;
        };
      }
    ).__a11yCheckVitals;

    const navEntries = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    const nav = navEntries[0];

    const ttfb =
      nav && nav.responseStart >= nav.requestStart
        ? Math.max(0, nav.responseStart - nav.requestStart)
        : null;
    const domContentLoadedMs =
      nav && nav.domContentLoadedEventEnd > 0 ? Math.round(nav.domContentLoadedEventEnd) : null;
    const loadEventMs = nav && nav.loadEventEnd > 0 ? Math.round(nav.loadEventEnd) : null;

    let fcp = vitals?.fcp ?? null;
    if (fcp === null) {
      const paintEntries = performance.getEntriesByType('paint');
      const fcpEntry = paintEntries.find((e) => e.name === 'first-contentful-paint');
      if (fcpEntry) {
        fcp = Math.round(fcpEntry.startTime);
      }
    }

    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const byType: Record<string, number> = {};
    let totalTransferBytes = nav?.transferSize ?? 0;

    const resourceSummaries: ResourceEntrySummary[] = [];
    for (const res of resources) {
      const type = res.initiatorType || 'other';
      byType[type] = (byType[type] ?? 0) + 1;
      const bytes = res.transferSize || res.encodedBodySize || 0;
      totalTransferBytes += bytes;
      resourceSummaries.push({
        url: res.name.slice(0, 200),
        initiatorType: type,
        transferBytes: bytes,
        durationMs: Math.round(res.duration),
      });
    }

    resourceSummaries.sort((a, b) => b.transferBytes - a.transferBytes);

    return {
      lcp: vitals?.lcp ?? null,
      cls: vitals?.clsSupported ? vitals.cls : null,
      inp: vitals?.inp ?? null,
      fcp,
      ttfb,
      domContentLoadedMs,
      loadEventMs,
      totalRequests: resources.length + (nav ? 1 : 0),
      totalTransferBytes,
      byType,
      largestResources: resourceSummaries.slice(0, 8),
    };
  });

  const lcp = buildMetric(raw.lcp, 'ms', 2500, 4000);
  const cls = buildMetric(raw.cls, 'score', 0.1, 0.25);
  const inp = buildMetric(raw.inp, 'ms', 200, 500);
  const fcp = buildMetric(raw.fcp, 'ms', 1800, 3000);
  const ttfb = buildMetric(raw.ttfb, 'ms', 800, 1800);

  const issues: PerformanceIssue[] = [];
  let score = 100;

  if (lcp.rating === 'poor') {
    score -= 25;
    issues.push({
      code: 'poor-lcp',
      severity: 'error',
      message: `Largest Contentful Paint (LCP) is poor (${lcp.value}ms; target <= 2500ms).`,
      recommendation:
        'Preload the hero image/font, optimize image sizes (WebP/AVIF), and reduce render-blocking CSS/JS.',
      value: lcp.value ?? undefined,
    });
  } else if (lcp.rating === 'needs-improvement') {
    score -= 12;
    issues.push({
      code: 'slow-lcp',
      severity: 'warning',
      message: `Largest Contentful Paint (LCP) needs improvement (${lcp.value}ms; target <= 2500ms).`,
      recommendation: 'Optimize above-the-fold media and server response times.',
      value: lcp.value ?? undefined,
    });
  }

  if (cls.rating === 'poor') {
    score -= 20;
    issues.push({
      code: 'poor-cls',
      severity: 'error',
      message: `Cumulative Layout Shift (CLS) is poor (${cls.value}; target <= 0.1).`,
      recommendation:
        'Set explicit width/height or aspect-ratio on images/embeds and reserve space for dynamic banners or fonts.',
      value: cls.value ?? undefined,
    });
  } else if (cls.rating === 'needs-improvement') {
    score -= 10;
    issues.push({
      code: 'moderate-cls',
      severity: 'warning',
      message: `Cumulative Layout Shift (CLS) needs improvement (${cls.value}; target <= 0.1).`,
      recommendation: 'Avoid inserting content above existing elements after initial paint.',
      value: cls.value ?? undefined,
    });
  }

  if (inp.rating === 'poor') {
    score -= 15;
    issues.push({
      code: 'poor-inp',
      severity: 'error',
      message: `Interaction to Next Paint (INP) is poor (${inp.value}ms; target <= 200ms).`,
      recommendation: 'Break up long main-thread JS tasks and defer non-critical event handlers.',
      value: inp.value ?? undefined,
    });
  } else if (inp.rating === 'needs-improvement') {
    score -= 8;
    issues.push({
      code: 'slow-inp',
      severity: 'warning',
      message: `Interaction to Next Paint (INP) needs improvement (${inp.value}ms; target <= 200ms).`,
      recommendation: 'Reduce main-thread blocking during user interactions.',
      value: inp.value ?? undefined,
    });
  }

  if (fcp.rating === 'poor') {
    score -= 12;
    issues.push({
      code: 'poor-fcp',
      severity: 'error',
      message: `First Contentful Paint (FCP) is poor (${fcp.value}ms; target <= 1800ms).`,
      recommendation: 'Inline critical CSS, eliminate render-blocking scripts, and speed up TTFB.',
      value: fcp.value ?? undefined,
    });
  } else if (fcp.rating === 'needs-improvement') {
    score -= 6;
    issues.push({
      code: 'slow-fcp',
      severity: 'warning',
      message: `First Contentful Paint (FCP) needs improvement (${fcp.value}ms; target <= 1800ms).`,
      recommendation: 'Reduce render-blocking resources in <head>.',
      value: fcp.value ?? undefined,
    });
  }

  if (ttfb.rating === 'poor') {
    score -= 15;
    issues.push({
      code: 'poor-ttfb',
      severity: 'error',
      message: `Time to First Byte (TTFB) is poor (${ttfb.value}ms; target <= 800ms).`,
      recommendation: 'Add caching/CDN, optimize backend queries, or use static/edge rendering.',
      value: ttfb.value ?? undefined,
    });
  } else if (ttfb.rating === 'needs-improvement') {
    score -= 7;
    issues.push({
      code: 'slow-ttfb',
      severity: 'warning',
      message: `Time to First Byte (TTFB) needs improvement (${ttfb.value}ms; target <= 800ms).`,
      recommendation: 'Review server response latency and HTTP caching headers.',
      value: ttfb.value ?? undefined,
    });
  }

  // Page weight & resource count heuristics
  const TWO_MB = 2 * 1024 * 1024;
  if (raw.totalTransferBytes > TWO_MB) {
    score -= 8;
    const mb = Math.round((raw.totalTransferBytes / (1024 * 1024)) * 100) / 100;
    issues.push({
      code: 'heavy-page-weight',
      severity: 'warning',
      message: `Total transferred payload is large (${mb} MB).`,
      recommendation:
        'Compress images, enable Brotli/Gzip, and code-split large JavaScript bundles.',
      value: raw.totalTransferBytes,
    });
  }

  if (raw.totalRequests > 100) {
    score -= 5;
    issues.push({
      code: 'excessive-requests',
      severity: 'info',
      message: `Page made ${raw.totalRequests} network requests.`,
      recommendation: 'Bundle or lazy-load non-critical assets to reduce request overhead.',
      value: raw.totalRequests,
    });
  }

  return {
    url,
    auditedAt: new Date().toISOString(),
    score: Math.max(0, Math.min(100, score)),
    metrics: {
      lcp,
      cls,
      inp,
      fcp,
      ttfb,
      domContentLoadedMs: raw.domContentLoadedMs,
      loadEventMs: raw.loadEventMs,
    },
    resources: {
      totalRequests: raw.totalRequests,
      totalTransferBytes: raw.totalTransferBytes,
      byType: raw.byType,
      largestResources: raw.largestResources,
    },
    issues,
  };
}
