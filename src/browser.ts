import { chromium, type Browser, type Page } from 'playwright';
import type { PageLoadOptions } from './types.js';

const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
const DEFAULT_TIMEOUT_MS = 30_000;
const NETWORK_IDLE_SETTLE_MS = 5_000;

let browserInstance: Browser | null = null;
let launchingPromise: Promise<Browser> | null = null;

/**
 * Normalizes a user-provided URL, allowing shorthand localhost inputs like "localhost:3000".
 */
export function normalizeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('URL must not be empty.');
  }

  const withProtocol = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.startsWith('localhost') || trimmed.startsWith('127.0.0.1')
      ? `http://${trimmed}`
      : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withProtocol);
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}"`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported protocol "${parsed.protocol}". Only http and https are supported.`);
  }

  return parsed.toString();
}

/**
 * Lazily launches and returns a shared Chromium browser instance.
 */
export async function getBrowser(): Promise<Browser> {
  if (browserInstance && browserInstance.isConnected()) {
    return browserInstance;
  }

  if (launchingPromise) {
    return launchingPromise;
  }

  launchingPromise = chromium
    .launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    })
    .then((browser) => {
      browserInstance = browser;
      browser.on('disconnected', () => {
        browserInstance = null;
      });
      return browser;
    })
    .finally(() => {
      launchingPromise = null;
    });

  return launchingPromise;
}

/**
 * Closes the shared Chromium browser instance if open.
 */
export async function closeBrowser(): Promise<void> {
  if (browserInstance) {
    const instance = browserInstance;
    browserInstance = null;
    await instance.close().catch(() => {});
  }
}

/**
 * Opens an isolated browser context & page, navigates to the URL, runs the callback,
 * and guarantees cleanup of the context.
 */
export async function withPage<T>(
  rawUrl: string,
  options: PageLoadOptions = {},
  fn: (page: Page, resolvedUrl: string, loadTimeMs: number) => Promise<T>
): Promise<T> {
  const url = normalizeUrl(rawUrl);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
  const waitUntil = options.waitUntil ?? 'networkidle';

  const browser = await getBrowser();
  const context = await browser.newContext({
    viewport,
    ignoreHTTPSErrors: true,
    colorScheme: options.colorScheme,
    reducedMotion: options.reducedMotion,
    extraHTTPHeaders: options.headers,
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 AccessibilityMCP/1.0',
  });

  if (options.cookies && options.cookies.length > 0) {
    const normalizedCookies = options.cookies.map((cookie) => ({
      name: cookie.name,
      value: cookie.value,
      ...(cookie.domain
        ? { domain: cookie.domain, path: cookie.path ?? '/' }
        : { url: cookie.url ?? url }),
    }));
    await context.addCookies(normalizedCookies);
  }

  if (options.initScript) {
    await context.addInitScript(options.initScript);
  }

  const page = await context.newPage();
  page.setDefaultTimeout(timeoutMs);

  try {
    const startedAt = Date.now();

    if (waitUntil === 'networkidle') {
      // Load first so dev servers with SSE/polling (e.g. Next.js/Vite HMR) never hang indefinitely.
      await page.goto(url, { waitUntil: 'load', timeout: timeoutMs });
      await page
        .waitForLoadState('networkidle', { timeout: Math.min(NETWORK_IDLE_SETTLE_MS, timeoutMs) })
        .catch(() => {
          // Best-effort networkidle settle; continue with rendered DOM.
        });
    } else {
      await page.goto(url, { waitUntil, timeout: timeoutMs });
    }

    const loadTimeMs = Date.now() - startedAt;
    const resolvedUrl = page.url();
    return await fn(page, resolvedUrl, loadTimeMs);
  } finally {
    await context.close().catch(() => {});
  }
}
