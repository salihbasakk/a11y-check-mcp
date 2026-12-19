import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { Page } from 'playwright';
import type {
  AnnotatedScreenshotResult,
  PriorityLevel,
  ScreenshotAnnotation,
} from '../types.js';

export interface HighlightTarget {
  selector: string;
  source: 'accessibility' | 'seo' | 'links';
  severity: PriorityLevel;
  label: string;
}

export interface AnnotatedScreenshotOptions {
  fullPage?: boolean;
  outputPath?: string;
  maxAnnotations?: number;
}

const DEFAULT_MAX_ANNOTATIONS = 30;

export async function captureAnnotatedScreenshot(
  page: Page,
  url: string,
  targets: HighlightTarget[],
  options: AnnotatedScreenshotOptions = {}
): Promise<AnnotatedScreenshotResult> {
  const fullPage = options.fullPage ?? true;
  const maxAnnotations = options.maxAnnotations ?? DEFAULT_MAX_ANNOTATIONS;
  const candidates = targets.slice(0, maxAnnotations);

  const annotations: ScreenshotAnnotation[] = await page.evaluate((items) => {
    const SEVERITY_COLORS: Record<string, { border: string; bg: string }> = {
      critical: { border: '#dc2626', bg: 'rgba(220, 38, 38, 0.14)' },
      high: { border: '#ea580c', bg: 'rgba(234, 88, 12, 0.14)' },
      medium: { border: '#ca8a04', bg: 'rgba(202, 138, 4, 0.14)' },
      low: { border: '#2563eb', bg: 'rgba(37, 99, 235, 0.14)' },
    };

    const existing = document.getElementById('__a11y-check-overlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = '__a11y-check-overlay';
    overlay.style.cssText =
      'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:2147483647;';
    document.body.appendChild(overlay);

    const placed: Array<{
      index: number;
      selector: string;
      source: 'accessibility' | 'seo' | 'links';
      severity: 'critical' | 'high' | 'medium' | 'low';
      label: string;
      boundingBox: { x: number; y: number; width: number; height: number };
    }> = [];

    const seenElements = new Set<Element>();
    let counter = 1;

    for (const item of items) {
      if (!item.selector || /^(head|html|body)$/i.test(item.selector.trim())) {
        continue;
      }

      let el: Element | null = null;
      try {
        el = document.querySelector(item.selector);
      } catch {
        continue;
      }

      if (!el || seenElements.has(el)) {
        continue;
      }

      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        continue;
      }

      seenElements.add(el);
      const colors = SEVERITY_COLORS[item.severity] || SEVERITY_COLORS.medium;
      const x = Math.round(rect.left + window.scrollX);
      const y = Math.round(rect.top + window.scrollY);
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);

      const box = document.createElement('div');
      box.style.cssText = `
        position: absolute;
        left: ${x}px;
        top: ${y}px;
        width: ${width}px;
        height: ${height}px;
        border: 3px solid ${colors.border};
        background: ${colors.bg};
        box-sizing: border-box;
        border-radius: 3px;
        pointer-events: none;
      `;

      const badge = document.createElement('div');
      badge.textContent = `#${counter}`;
      badge.style.cssText = `
        position: absolute;
        left: -3px;
        top: -22px;
        background: ${colors.border};
        color: #ffffff;
        font: 700 12px/18px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        padding: 1px 6px;
        border-radius: 3px;
        white-space: nowrap;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35);
      `;

      box.appendChild(badge);
      overlay.appendChild(box);

      placed.push({
        index: counter,
        selector: item.selector,
        source: item.source,
        severity: item.severity,
        label: item.label,
        boundingBox: { x, y, width, height },
      });
      counter += 1;
    }

    return placed;
  }, candidates);

  const buffer = await page.screenshot({ fullPage, type: 'png' });

  // Clean up injected overlay so subsequent audits on the same page are unaffected.
  await page
    .evaluate(() => {
      document.getElementById('__a11y-check-overlay')?.remove();
    })
    .catch(() => {});

  let savedPath: string | undefined;
  if (options.outputPath) {
    const resolvedPath = resolve(options.outputPath);
    await mkdir(dirname(resolvedPath), { recursive: true });
    await writeFile(resolvedPath, buffer);
    savedPath = resolvedPath;
  }

  const viewport = page.viewportSize() ?? { width: 1280, height: 800 };

  return {
    url,
    auditedAt: new Date().toISOString(),
    savedPath,
    mimeType: 'image/png',
    fullPage,
    viewport,
    totalAnnotated: annotations.length,
    annotations,
    imageBase64: buffer.toString('base64'),
  };
}
