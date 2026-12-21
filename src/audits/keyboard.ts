import type { Page } from 'playwright';
import type { KeyboardAuditReport, KeyboardIssue, TabStopItem } from '../types.js';

export interface KeyboardAuditOptions {
  maxTabs?: number;
}

const DEFAULT_MAX_TABS = 40;
const MAX_REPORTED_ISSUES_PER_KIND = 15;

interface ActiveElementSnapshot {
  isBodyOrNull: boolean;
  tag: string;
  role: string | null;
  text: string;
  href: string | null;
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

interface StaticKeyboardCheck {
  hasNavAndMain: boolean;
  totalFocusableCount: number;
  positiveTabIndexes: Array<{ selector: string; html: string; tabIndex: number }>;
  unreachableInteractive: Array<{ selector: string; html: string; reason: string }>;
}

export async function runKeyboardAudit(
  page: Page,
  url: string,
  options: KeyboardAuditOptions = {}
): Promise<KeyboardAuditReport> {
  const maxTabs = Math.max(5, Math.min(100, options.maxTabs ?? DEFAULT_MAX_TABS));

  const staticChecks: StaticKeyboardCheck = await page.evaluate(() => {
    const truncateHtml = (el: Element): string => {
      const normalized = el.outerHTML.replace(/\s+/g, ' ').trim();
      return normalized.length <= 240 ? normalized : `${normalized.slice(0, 237)}...`;
    };

    const getCssSelector = (el: Element): string => {
      if (el.id) return `#${CSS.escape(el.id)}`;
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
          const sameTag = Array.from(parent.children).filter(
            (child) => child.tagName === current!.tagName
          );
          if (sameTag.length > 1) {
            part += `:nth-of-type(${sameTag.indexOf(current) + 1})`;
          }
        }
        parts.unshift(part);
        current = parent;
        depth += 1;
      }
      return parts.join(' > ');
    };

    const isVisible = (el: Element): boolean => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = window.getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    };

    const focusableSelector =
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), summary';
    const focusableElements = Array.from(document.querySelectorAll(focusableSelector)).filter(
      isVisible
    );

    const positiveTabIndexes = Array.from(document.querySelectorAll('[tabindex]'))
      .filter((el) => {
        const val = Number(el.getAttribute('tabindex'));
        return Number.isFinite(val) && val > 0 && isVisible(el);
      })
      .map((el) => ({
        selector: getCssSelector(el),
        html: truncateHtml(el),
        tabIndex: Number(el.getAttribute('tabindex')),
      }));

    const nativeInteractive = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY']);
    const unreachableInteractive: Array<{ selector: string; html: string; reason: string }> = [];

    for (const el of Array.from(document.querySelectorAll('[onclick], [role="button"], [role="link"]'))) {
      if (nativeInteractive.has(el.tagName) || !isVisible(el)) continue;
      const tabIndexAttr = el.getAttribute('tabindex');
      const tabIndexVal = tabIndexAttr !== null ? Number(tabIndexAttr) : NaN;
      if (!Number.isFinite(tabIndexVal) || tabIndexVal < 0) {
        const reason = el.hasAttribute('onclick')
          ? 'Has onclick handler without keyboard tabindex'
          : `Has role="${el.getAttribute('role')}" without keyboard tabindex="0"`;
        unreachableInteractive.push({
          selector: getCssSelector(el),
          html: truncateHtml(el),
          reason,
        });
      }
    }

    return {
      hasNavAndMain: Boolean(document.querySelector('nav') && document.querySelector('main')),
      totalFocusableCount: focusableElements.length,
      positiveTabIndexes,
      unreachableInteractive,
    };
  });

  // Reset focus to document body before starting Tab traversal.
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });

  const tabOrder: TabStopItem[] = [];
  const seenSelectors = new Set<string>();
  let consecutiveSameSelector = 0;
  let lastSelector = '';
  let focusTrapDetected = false;
  let focusTrapSelector: string | undefined;
  let focusTrapHtml: string | undefined;
  let hasSkipLink = false;

  for (let step = 1; step <= maxTabs; step += 1) {
    await page.keyboard.press('Tab');

    const snap: ActiveElementSnapshot = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) {
        return {
          isBodyOrNull: true,
          tag: 'body',
          role: null,
          text: '',
          href: null,
          tabIndex: -1,
          selector: 'body',
          html: '<body>',
          hasVisibleFocus: false,
          focusStyle: {
            outlineStyle: 'none',
            outlineWidth: '0px',
            outlineColor: 'rgba(0, 0, 0, 0)',
            boxShadow: 'none',
          },
        };
      }

      const truncateHtml = (node: Element): string => {
        const normalized = node.outerHTML.replace(/\s+/g, ' ').trim();
        return normalized.length <= 240 ? normalized : `${normalized.slice(0, 237)}...`;
      };

      const getCssSelector = (node: Element): string => {
        if (node.id) return `#${CSS.escape(node.id)}`;
        const parts: string[] = [];
        let current: Element | null = node;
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
            const sameTag = Array.from(parent.children).filter(
              (child) => child.tagName === current!.tagName
            );
            if (sameTag.length > 1) {
              part += `:nth-of-type(${sameTag.indexOf(current) + 1})`;
            }
          }
          parts.unshift(part);
          current = parent;
          depth += 1;
        }
        return parts.join(' > ');
      };

      const style = window.getComputedStyle(el);
      const outlineWidthPx = parseFloat(style.outlineWidth || '0');
      const hasOutline =
        style.outlineStyle !== 'none' &&
        outlineWidthPx > 0 &&
        style.outlineColor !== 'rgba(0, 0, 0, 0)' &&
        style.outlineColor !== 'transparent';
      const hasBoxShadow = Boolean(style.boxShadow && style.boxShadow !== 'none');

      const labelText =
        el.getAttribute('aria-label') ||
        (el.textContent || '').replace(/\s+/g, ' ').trim() ||
        el.getAttribute('title') ||
        el.getAttribute('placeholder') ||
        '';

      return {
        isBodyOrNull: false,
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role'),
        text: labelText.slice(0, 80),
        href: el.getAttribute('href'),
        tabIndex: (el as HTMLElement).tabIndex ?? 0,
        selector: getCssSelector(el),
        html: truncateHtml(el),
        hasVisibleFocus: hasOutline || hasBoxShadow,
        focusStyle: {
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
          outlineColor: style.outlineColor,
          boxShadow: style.boxShadow,
        },
      };
    });

    if (snap.isBodyOrNull) {
      // Reached the end of the page's tab order cleanly.
      break;
    }

    if (
      step <= 2 &&
      snap.tag === 'a' &&
      ((snap.href && snap.href.startsWith('#')) || /skip/i.test(snap.text))
    ) {
      hasSkipLink = true;
    }

    if (snap.selector === lastSelector) {
      consecutiveSameSelector += 1;
      if (consecutiveSameSelector >= 2 && staticChecks.totalFocusableCount > 1) {
        focusTrapDetected = true;
        focusTrapSelector = snap.selector;
        focusTrapHtml = snap.html;
        break;
      }
    } else {
      consecutiveSameSelector = 0;
    }

    // Stop once we cleanly wrap back to the very first tab stop after visiting all focusable elements.
    if (step > 1 && tabOrder.length > 0 && snap.selector === tabOrder[0].selector) {
      if (seenSelectors.size <= 2 && staticChecks.totalFocusableCount > 3) {
        focusTrapDetected = true;
        focusTrapSelector = snap.selector;
        focusTrapHtml = snap.html;
      }
      break;
    }

    lastSelector = snap.selector;
    seenSelectors.add(snap.selector);

    tabOrder.push({
      step,
      tag: snap.tag,
      role: snap.role,
      text: snap.text || '(no text)',
      tabIndex: snap.tabIndex,
      selector: snap.selector,
      html: snap.html,
      hasVisibleFocus: snap.hasVisibleFocus,
      focusStyle: snap.focusStyle,
    });
  }

  const issues: KeyboardIssue[] = [];

  if (focusTrapDetected) {
    issues.push({
      code: 'focus-trap',
      severity: 'error',
      message: `Potential keyboard focus trap detected at "${focusTrapSelector}".`,
      recommendation:
        'Ensure keyboard users can Tab out of the component or close it with Escape (WCAG 2.1.2 No Keyboard Trap).',
      selector: focusTrapSelector,
      html: focusTrapHtml,
    });
  }

  const invisibleFocusItems = tabOrder.filter((item) => !item.hasVisibleFocus);
  for (const item of invisibleFocusItems.slice(0, MAX_REPORTED_ISSUES_PER_KIND)) {
    issues.push({
      code: 'invisible-focus-indicator',
      severity: 'error',
      message: `Element <${item.tag}> ("${item.text}") has no visible focus indicator (outline/box-shadow).`,
      recommendation:
        'Avoid "outline: none" without a visible replacement; add a high-contrast :focus-visible outline or ring (WCAG 2.4.7).',
      selector: item.selector,
      html: item.html,
    });
  }

  for (const pos of staticChecks.positiveTabIndexes.slice(0, MAX_REPORTED_ISSUES_PER_KIND)) {
    issues.push({
      code: 'positive-tabindex',
      severity: 'warning',
      message: `Element has positive tabindex="${pos.tabIndex}", which disrupts natural DOM focus order.`,
      recommendation:
        'Use tabindex="0" or reorder elements in the DOM instead of positive tabindex values.',
      selector: pos.selector,
      html: pos.html,
    });
  }

  for (const item of staticChecks.unreachableInteractive.slice(0, MAX_REPORTED_ISSUES_PER_KIND)) {
    issues.push({
      code: 'unreachable-interactive-element',
      severity: 'error',
      message: `Interactive element is not reachable via keyboard: ${item.reason}.`,
      recommendation:
        'Use a native <button> or <a href>, or add tabindex="0" plus Enter/Space key handlers.',
      selector: item.selector,
      html: item.html,
    });
  }

  if (staticChecks.hasNavAndMain && !hasSkipLink) {
    issues.push({
      code: 'missing-skip-link',
      severity: 'info',
      message: 'Page has <nav> and <main> landmarks but no "Skip to main content" link at the top of the tab order.',
      recommendation:
        'Add a visually-hidden-until-focused <a href="#main">Skip to main content</a> as the first focusable element.',
      selector: 'body',
    });
  }

  return {
    url,
    auditedAt: new Date().toISOString(),
    summary: {
      tabStopsVisited: tabOrder.length,
      uniqueElementsFocused: seenSelectors.size,
      invisibleFocusCount: invisibleFocusItems.length,
      positiveTabIndexCount: staticChecks.positiveTabIndexes.length,
      unreachableInteractiveCount: staticChecks.unreachableInteractive.length,
      focusTrapDetected,
      hasSkipLink,
    },
    tabOrder,
    issues,
  };
}
