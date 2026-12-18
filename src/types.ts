export type ImpactLevel = 'critical' | 'serious' | 'moderate' | 'minor';

export type WcagLevel = 'AA' | 'AAA';

export type WaitUntilStrategy = 'load' | 'domcontentloaded' | 'networkidle';

export interface PageLoadOptions {
  viewport?: {
    width: number;
    height: number;
  };
  waitUntil?: WaitUntilStrategy;
  timeoutMs?: number;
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

export type PriorityLevel = 'critical' | 'high' | 'medium' | 'low';

export interface PriorityItem {
  priority: PriorityLevel;
  source: 'accessibility' | 'seo' | 'links';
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
    totalPriorityIssues: number;
  };
  prioritizedIssues: Record<PriorityLevel, PriorityItem[]>;
  accessibility: A11yAuditReport;
  seo: SeoAuditReport;
  links: BrokenLinksReport;
}
