import type { Page } from 'playwright';
import type { HeadingNode, SeoAuditReport, SeoIssue } from '../types.js';

interface RawSeoData {
  title: string | null;
  description: string | null;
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
  headings: Array<{
    level: number;
    text: string;
    selector: string;
    html: string;
  }>;
  images: Array<{
    hasAltAttr: boolean;
    alt: string | null;
    selector: string;
    html: string;
  }>;
}

const MAX_IMAGE_ISSUES = 20;

export async function runSeoAudit(page: Page, url: string): Promise<SeoAuditReport> {
  const raw: RawSeoData = await page.evaluate(() => {
    const getMeta = (selector: string): string | null => {
      const el = document.querySelector(selector);
      const content = el?.getAttribute('content')?.trim();
      return content ? content : null;
    };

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

    const titleText = document.title?.trim() || null;
    const canonicalEl = document.querySelector('link[rel="canonical"]');
    const canonical = canonicalEl?.getAttribute('href')?.trim() || null;
    const lang = document.documentElement.getAttribute('lang')?.trim() || null;

    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6')).map((el) => ({
      level: Number(el.tagName.substring(1)),
      text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      selector: getCssSelector(el),
      html: truncateHtml(el),
    }));

    const images = Array.from(document.querySelectorAll('img')).map((el) => ({
      hasAltAttr: el.hasAttribute('alt'),
      alt: el.getAttribute('alt'),
      selector: getCssSelector(el),
      html: truncateHtml(el),
    }));

    return {
      title: titleText,
      description: getMeta('meta[name="description"]'),
      canonical,
      lang,
      viewport: getMeta('meta[name="viewport"]'),
      robots: getMeta('meta[name="robots"]'),
      openGraph: {
        title: getMeta('meta[property="og:title"]'),
        description: getMeta('meta[property="og:description"]'),
        image: getMeta('meta[property="og:image"]'),
        url: getMeta('meta[property="og:url"]'),
        type: getMeta('meta[property="og:type"]'),
      },
      twitter: {
        card: getMeta('meta[name="twitter:card"]'),
        title: getMeta('meta[name="twitter:title"]'),
        description: getMeta('meta[name="twitter:description"]'),
        image: getMeta('meta[name="twitter:image"]'),
      },
      headings,
      images,
    };
  });

  const issues: SeoIssue[] = [];
  let score = 100;

  // 1. Title checks
  const titleLength = raw.title?.length ?? 0;
  if (!raw.title) {
    score -= 15;
    issues.push({
      code: 'missing-title',
      severity: 'error',
      category: 'meta',
      message: 'Page is missing a <title> tag or it is empty.',
      recommendation: 'Add a unique, descriptive <title> between 30 and 60 characters.',
      selector: 'head',
    });
  } else if (titleLength < 30) {
    score -= 5;
    issues.push({
      code: 'title-too-short',
      severity: 'warning',
      category: 'meta',
      message: `<title> is too short (${titleLength} chars).`,
      recommendation: 'Expand the <title> to 30-60 characters to improve search visibility.',
      selector: 'head > title',
      html: `<title>${raw.title}</title>`,
    });
  } else if (titleLength > 60) {
    score -= 5;
    issues.push({
      code: 'title-too-long',
      severity: 'warning',
      category: 'meta',
      message: `<title> is too long (${titleLength} chars) and may be truncated in search results.`,
      recommendation: 'Keep the <title> concise (ideally 30-60 characters).',
      selector: 'head > title',
      html: `<title>${raw.title}</title>`,
    });
  }

  // 2. Meta description checks
  const descriptionLength = raw.description?.length ?? 0;
  if (!raw.description) {
    score -= 12;
    issues.push({
      code: 'missing-meta-description',
      severity: 'error',
      category: 'meta',
      message: 'Page is missing a meta description.',
      recommendation: 'Add <meta name="description" content="..."> with 70-160 characters.',
      selector: 'head',
    });
  } else if (descriptionLength < 70) {
    score -= 4;
    issues.push({
      code: 'meta-description-too-short',
      severity: 'warning',
      category: 'meta',
      message: `Meta description is too short (${descriptionLength} chars).`,
      recommendation: 'Aim for 70-160 characters to give search engines a clear page summary.',
      selector: 'meta[name="description"]',
    });
  } else if (descriptionLength > 160) {
    score -= 4;
    issues.push({
      code: 'meta-description-too-long',
      severity: 'warning',
      category: 'meta',
      message: `Meta description is too long (${descriptionLength} chars) and may be truncated.`,
      recommendation: 'Shorten the meta description to 70-160 characters.',
      selector: 'meta[name="description"]',
    });
  }

  // 3. Technical SEO checks
  if (!raw.viewport) {
    score -= 8;
    issues.push({
      code: 'missing-viewport',
      severity: 'error',
      category: 'technical',
      message: 'Missing responsive viewport meta tag.',
      recommendation: 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.',
      selector: 'head',
    });
  }

  if (!raw.lang) {
    score -= 5;
    issues.push({
      code: 'missing-html-lang',
      severity: 'warning',
      category: 'technical',
      message: 'The <html> element is missing a lang attribute.',
      recommendation: 'Set a valid language attribute, e.g. <html lang="en"> or <html lang="tr">.',
      selector: 'html',
    });
  }

  if (!raw.canonical) {
    score -= 5;
    issues.push({
      code: 'missing-canonical',
      severity: 'warning',
      category: 'technical',
      message: 'Missing canonical link tag.',
      recommendation: 'Add <link rel="canonical" href="..."> to prevent duplicate content issues.',
      selector: 'head',
    });
  }

  if (raw.robots && /noindex/i.test(raw.robots)) {
    issues.push({
      code: 'robots-noindex',
      severity: 'info',
      category: 'technical',
      message: `Robots meta tag contains "noindex" (${raw.robots}).`,
      recommendation: 'Ensure noindex is intentional so search engines can index production pages.',
      selector: 'meta[name="robots"]',
    });
  }

  // 4. Open Graph & Twitter checks
  const missingOg: string[] = [];
  if (!raw.openGraph.title) missingOg.push('og:title');
  if (!raw.openGraph.description) missingOg.push('og:description');
  if (!raw.openGraph.image) missingOg.push('og:image');

  if (missingOg.length > 0) {
    score -= Math.min(9, missingOg.length * 3);
    issues.push({
      code: 'missing-open-graph',
      severity: 'warning',
      category: 'social',
      message: `Missing Open Graph tags: ${missingOg.join(', ')}.`,
      recommendation: 'Add og:title, og:description, and og:image meta tags for rich link previews.',
      selector: 'head',
    });
  }

  if (!raw.twitter.card) {
    score -= 2;
    issues.push({
      code: 'missing-twitter-card',
      severity: 'info',
      category: 'social',
      message: 'Missing twitter:card meta tag.',
      recommendation: 'Add <meta name="twitter:card" content="summary_large_image"> for X/Twitter previews.',
      selector: 'head',
    });
  }

  // 5. Heading hierarchy checks
  const h1s = raw.headings.filter((h) => h.level === 1);
  if (h1s.length === 0) {
    score -= 12;
    issues.push({
      code: 'missing-h1',
      severity: 'error',
      category: 'headings',
      message: 'Page does not have an <h1> heading.',
      recommendation: 'Add a single <h1> that clearly describes the main topic of the page.',
      selector: 'body',
    });
  } else if (h1s.length > 1) {
    score -= 6;
    for (const extraH1 of h1s.slice(1)) {
      issues.push({
        code: 'multiple-h1',
        severity: 'warning',
        category: 'headings',
        message: `Page has ${h1s.length} <h1> headings; prefer a single primary <h1>.`,
        recommendation: 'Demote secondary <h1> elements to <h2> or lower.',
        selector: extraH1.selector,
        html: extraH1.html,
      });
    }
  }

  let skippedPenalty = 0;
  for (let i = 1; i < raw.headings.length; i += 1) {
    const prev = raw.headings[i - 1];
    const curr = raw.headings[i];
    if (curr.level - prev.level > 1) {
      if (skippedPenalty < 10) {
        score -= 3;
        skippedPenalty += 3;
      }
      issues.push({
        code: 'skipped-heading-level',
        severity: 'warning',
        category: 'headings',
        message: `Heading level skipped from <h${prev.level}> to <h${curr.level}> ("${curr.text || 'empty'}").`,
        recommendation: `Use <h${prev.level + 1}> instead of <h${curr.level}> to maintain sequential heading hierarchy.`,
        selector: curr.selector,
        html: curr.html,
      });
    }
  }

  // 6. Image alt attribute checks
  const missingAltImages = raw.images.filter((img) => !img.hasAltAttr);
  const emptyAltImages = raw.images.filter((img) => img.hasAltAttr && (img.alt ?? '').trim() === '');

  if (missingAltImages.length > 0) {
    score -= Math.min(15, missingAltImages.length * 5);
    for (const img of missingAltImages.slice(0, MAX_IMAGE_ISSUES)) {
      issues.push({
        code: 'img-missing-alt',
        severity: 'error',
        category: 'images',
        message: 'Image element is missing the alt attribute.',
        recommendation: 'Add a descriptive alt="..." attribute, or alt="" if the image is purely decorative.',
        selector: img.selector,
        html: img.html,
      });
    }
  }

  const finalScore = Math.max(0, Math.min(100, score));
  const summary = {
    errors: issues.filter((i) => i.severity === 'error').length,
    warnings: issues.filter((i) => i.severity === 'warning').length,
    info: issues.filter((i) => i.severity === 'info').length,
  };

  const headingStructure: HeadingNode[] = raw.headings.map(({ level, text, selector }) => ({
    level,
    text,
    selector,
  }));

  return {
    url,
    auditedAt: new Date().toISOString(),
    score: finalScore,
    meta: {
      title: raw.title,
      titleLength,
      description: raw.description,
      descriptionLength,
      canonical: raw.canonical,
      lang: raw.lang,
      viewport: raw.viewport,
      robots: raw.robots,
      openGraph: raw.openGraph,
      twitter: raw.twitter,
    },
    headings: {
      h1Count: h1s.length,
      structure: headingStructure,
    },
    images: {
      total: raw.images.length,
      missingAlt: missingAltImages.length,
      emptyAlt: emptyAltImages.length,
    },
    summary,
    issues,
  };
}
