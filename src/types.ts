export type ImpactLevel = 'critical' | 'serious' | 'moderate' | 'minor';

export type WcagLevel = 'AA' | 'AAA';

export type WaitUntilStrategy = 'load' | 'domcontentloaded' | 'networkidle';

export type ColorScheme = 'light' | 'dark' | 'no-preference';

export type ReducedMotion = 'reduce' | 'no-preference';

export interface AuthCookie {
  name: string;
  value: string;
  url?: string;
  domain?: string;
  path?: string;
}

export interface PageLoadOptions {
  viewport?: {
    width: number;
    height: number;
  };
  waitUntil?: WaitUntilStrategy;
  timeoutMs?: number;
  /** Emulate prefers-color-scheme (light, dark, no-preference). */
  colorScheme?: ColorScheme;
  /** Emulate prefers-reduced-motion (reduce, no-preference). */
  reducedMotion?: ReducedMotion;
  /** Extra HTTP headers sent on every request (e.g. Authorization: Bearer ...). */
  headers?: Record<string, string>;
  /** Cookies injected into the isolated browser context before navigation. */
  cookies?: AuthCookie[];
  /** Optional init script injected before navigation (used for Core Web Vitals observers). */
  initScript?: string;
}

export interface A11yNode {
  selector: string;
  html: string;
  failureSummary?: string;
}

export interface A11yViolation {
  id: string;
  impact: ImpactLevel;
  description: string;
  help: string;
  helpUrl: string;
  tags: string[];
  nodes: A11yNode[];
}

export interface A11yAuditReport {
  url: string;
  auditedAt: string;
  wcagLevel: WcagLevel;
  summary: {
    totalViolations: number;
    totalAffectedNodes: number;
    byImpact: Record<ImpactLevel, number>;
    passesCount: number;
    incompleteCount: number;
  };
  violations: A11yViolation[];
  incomplete?: A11yViolation[];
}

export type SeoSeverity = 'error' | 'warning' | 'info';

export type SeoCategory = 'meta' | 'social' | 'headings' | 'images' | 'technical';

export interface SeoIssue {
  code: string;
  severity: SeoSeverity;
  category: SeoCategory;
  message: string;
  recommendation: string;
  selector?: string;
  html?: string;
}

export interface HeadingNode {
  level: number;
  text: string;
  selector: string;
}

export interface SeoAuditReport {
  url: string;
  auditedAt: string;
  score: number;
  meta: {
    title: string | null;
    titleLength: number;
    description: string | null;
    descriptionLength: number;
    canonical: string | null;
    lang: string | null;
    viewport: string | null;
    robots: string | null;
    openGraph: {
      title: string | null;
      description: string | null;
      image: string | null;
      url: string | null;
      type: string | null;
    };
    twitter: {
      card: string | null;
      title: string | null;
      description: string | null;
      image: string | null;
    };
  };
  headings: {
    h1Count: number;
    structure: HeadingNode[];
  };
  images: {
    total: number;
    missingAlt: number;
    emptyAlt: number;
  };
  summary: {
    errors: number;
    warnings: number;
    info: number;
  };
  issues: SeoIssue[];
}

export interface LinkOccurrence {
  text: string;
  selector: string;
  html: string;
}

export interface BrokenLink {
  url: string;
  status: number | null;
  statusText: string;
  reason: 'http_error' | 'timeout' | 'network_error';
  responseTimeMs: number;
  occurrences: LinkOccurrence[];
}

export interface BrokenLinksReport {
  url: string;
  auditedAt: string;
  summary: {
    totalLinksFound: number;
    uniqueUrlsChecked: number;
    validCount: number;
    brokenCount: number;
    skippedCount: number;
  };
  brokenLinks: BrokenLink[];
}

export type VitalRating = 'good' | 'needs-improvement' | 'poor' | 'unavailable';

export interface VitalMetric {
  value: number | null;
  unit: 'ms' | 'score';
  rating: VitalRating;
  threshold: {
    good: number;
    poor: number;
  };
}

export interface ResourceEntrySummary {
  url: string;
  initiatorType: string;
  transferBytes: number;
  durationMs: number;
}

export interface PerformanceIssue {
  code: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  recommendation: string;
  value?: number;
}

export interface PerformanceAuditReport {
  url: string;
  auditedAt: string;
  score: number;
  metrics: {
    lcp: VitalMetric;
    cls: VitalMetric;
    inp: VitalMetric;
    fcp: VitalMetric;
    ttfb: VitalMetric;
    domContentLoadedMs: number | null;
    loadEventMs: number | null;
  };
  resources: {
    totalRequests: number;
    totalTransferBytes: number;
    byType: Record<string, number>;
    largestResources: ResourceEntrySummary[];
  };
  issues: PerformanceIssue[];
}

export type PriorityLevel = 'critical' | 'high' | 'medium' | 'low';

export interface PriorityItem {
  priority: PriorityLevel;
  source: 'accessibility' | 'seo' | 'links' | 'performance';
  title: string;
  detail: string;
  selector?: string;
  html?: string;
  helpUrl?: string;
}

export interface FullPageAuditReport {
  url: string;
  auditedAt: string;
  loadTimeMs: number;
  summary: {
    accessibilityViolations: number;
    criticalA11yViolations: number;
    seoScore: number;
    seoErrors: number;
    seoWarnings: number;
    brokenLinksCount: number;
    performanceScore?: number;
    totalPriorityIssues: number;
  };
  prioritizedIssues: Record<PriorityLevel, PriorityItem[]>;
  accessibility: A11yAuditReport;
  seo: SeoAuditReport;
  links: BrokenLinksReport;
  performance?: PerformanceAuditReport;
}

export interface ScreenshotAnnotation {
  index: number;
  selector: string;
  source: 'accessibility' | 'seo' | 'links';
  severity: PriorityLevel;
  label: string;
  boundingBox?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export interface AnnotatedScreenshotResult {
  url: string;
  auditedAt: string;
  savedPath?: string;
  mimeType: 'image/png';
  fullPage: boolean;
  viewport: {
    width: number;
    height: number;
  };
  totalAnnotated: number;
  annotations: ScreenshotAnnotation[];
  imageBase64: string;
}

export interface PageCrawlResult {
  url: string;
  status: 'ok' | 'error';
  error?: string;
  loadTimeMs?: number;
  summary?: {
    accessibilityViolations: number;
    criticalA11yViolations: number;
    seoScore: number;
    brokenLinksCount: number;
    performanceScore?: number;
  };
  topIssues?: PriorityItem[];
}

export interface SitemapAuditReport {
  startUrl: string;
  auditedAt: string;
  discoveryMode: 'sitemap' | 'crawl';
  maxPages: number;
  pagesDiscovered: number;
  pagesAudited: number;
  pagesFailed: number;
  aggregate: {
    totalA11yViolations: number;
    totalCriticalA11y: number;
    averageSeoScore: number;
    totalBrokenLinks: number;
    averagePerformanceScore?: number;
    worstPages: Array<{
      url: string;
      criticalCount: number;
      seoScore: number;
      brokenLinks: number;
    }>;
  };
  pages: PageCrawlResult[];
}

export type ExportFormat = 'markdown' | 'sarif';

export interface ExportReportResult {
  url: string;
  format: ExportFormat;
  savedPath?: string;
  summary: FullPageAuditReport['summary'];
  content: string;
}

export interface TabStopItem {
  step: number;
  tag: string;
  role: string | null;
  text: string;
  tabIndex: number;
  selector: string;
  html: string;
  hasVisibleFocus: boolean;
  focusStyle: {
    outlineStyle: string;
    outlineWidth: string;
    outlineColor: string;
    boxShadow: string;
  };
}

export interface KeyboardIssue {
  code:
    | 'focus-trap'
    | 'invisible-focus-indicator'
    | 'positive-tabindex'
    | 'missing-skip-link'
    | 'unreachable-interactive-element';
  severity: 'error' | 'warning' | 'info';
  message: string;
  recommendation: string;
  selector?: string;
  html?: string;
}

export interface KeyboardAuditReport {
  url: string;
  auditedAt: string;
  summary: {
    tabStopsVisited: number;
    uniqueElementsFocused: number;
    invisibleFocusCount: number;
    positiveTabIndexCount: number;
    unreachableInteractiveCount: number;
    focusTrapDetected: boolean;
    hasSkipLink: boolean;
  };
  tabOrder: TabStopItem[];
  issues: KeyboardIssue[];
}
