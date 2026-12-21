import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const execFileAsync = promisify(execFile);

const TEST_HTML = `<!DOCTYPE html>
<html>
<head>
  <title>Short</title>
  <style>
    #no-focus-btn:focus { outline: none; box-shadow: none; }
    @media (prefers-color-scheme: dark) {
      body { background-color: #111111; color: #222222; }
    }
  </style>
</head>
<body>
  <main>
    <h1>Welcome</h1>
    <h3>Skipped H2 Heading</h3>
    <p id="low-contrast" style="color: #999999; background-color: #aaaaaa;">Hard to read text</p>
    <button id="empty-btn" style="width: 40px; height: 24px;"></button>
    <button id="no-focus-btn">No Focus Ring</button>
    <button id="positive-tab-btn" tabindex="5">Bad Tabindex</button>
    <div id="clickable-div" onclick="void(0)">Clickable Div</div>
    <img id="hero-img" width="20" height="20" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" />
    <nav>
      <a id="ok-link" href="/ok">Valid Page</a>
      <a id="about-link" href="/about">About Page</a>
      <a id="get-only-link" href="/get-only">GET Only Page</a>
      <a id="not-found-link" href="/missing">Broken 404 Link</a>
      <a id="server-err-link" href="/error">Broken 500 Link</a>
      <a href="mailto:test@example.com">Email</a>
      <a href="#top">Top</a>
    </nav>
  </main>
</body>
</html>`;

const ABOUT_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>About Us - A Great Accessible Page Example</title>
  <meta name="description" content="Learn more about our team, mission, and commitment to web accessibility and fast performance across all devices.">
</head>
<body>
  <main>
    <h1>About Us</h1>
    <p>Everything here is clean and accessible.</p>
    <a href="/">Home</a>
  </main>
</body>
</html>`;

const PROTECTED_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Protected Dashboard - Authenticated Page Title</title>
  <meta name="description" content="Authenticated dashboard page verifying custom Authorization headers and session cookies in a11y-check-mcp.">
</head>
<body>
  <main>
    <h1>Protected Dashboard</h1>
    <p>Authenticated content loaded successfully.</p>
  </main>
</body>
</html>`;

describe('a11y-check-mcp end-to-end', () => {
  let httpServer;
  let baseUrl;
  let client;
  let transport;
  let tempDir;

  before(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'a11y-check-mcp-test-'));

    httpServer = http.createServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(TEST_HTML);
        return;
      }
      if (req.url === '/about') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(ABOUT_HTML);
        return;
      }
      if (req.url === '/protected') {
        const hasAuth = req.headers.authorization === 'Bearer secret-token';
        const hasCookie = (req.headers.cookie || '').includes('session=valid');
        if (!hasAuth || !hasCookie) {
          res.writeHead(401, { 'Content-Type': 'text/plain' });
          res.end('Unauthorized');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(PROTECTED_HTML);
        return;
      }
      if (req.url === '/sitemap.xml') {
        res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${baseUrl}</loc></url>
  <url><loc>${baseUrl}about</loc></url>
</urlset>`);
        return;
      }
      if (req.url === '/ok') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('OK');
        return;
      }
      if (req.url === '/get-only') {
        if (req.method === 'HEAD') {
          res.writeHead(405, { 'Content-Type': 'text/plain' });
          res.end('Method Not Allowed');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('GET OK');
        return;
      }
      if (req.url === '/error') {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal Server Error');
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    });

    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address();
    baseUrl = `http://127.0.0.1:${address.port}/`;

    transport = new StdioClientTransport({
      command: 'node',
      args: ['dist/index.js'],
      cwd: process.cwd(),
    });

    client = new Client({ name: 'test-client', version: '1.2.0' });
    await client.connect(transport);
  });

  after(async () => {
    await client?.close().catch(() => {});
    await new Promise((resolve) => httpServer?.close(resolve));
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  it('registers all 9 MCP tools', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'audit_accessibility',
      'audit_keyboard_navigation',
      'audit_performance',
      'audit_seo',
      'audit_sitemap',
      'capture_annotated_screenshot',
      'check_broken_links',
      'export_audit_report',
      'full_page_audit',
    ]);
  });

  it('audit_accessibility reports violations with CSS selectors and supports dark mode', async () => {
    const result = await client.callTool({
      name: 'audit_accessibility',
      arguments: { url: baseUrl, wcagLevel: 'AA', colorScheme: 'dark' },
    });

    assert.equal(result.isError, undefined);
    const report = JSON.parse(result.content[0].text);
    assert.ok(report.summary.totalViolations >= 3, 'Expected at least 3 accessibility violations');

    const ruleIds = report.violations.map((v) => v.id);
    assert.ok(ruleIds.includes('color-contrast'), 'Expected color-contrast violation');
    assert.ok(ruleIds.includes('button-name'), 'Expected button-name violation');
    assert.ok(ruleIds.includes('image-alt'), 'Expected image-alt violation');

    const contrast = report.violations.find((v) => v.id === 'color-contrast');
    assert.ok(contrast.nodes.some((n) => n.selector === '#low-contrast'));
  });

  it('supports auth headers and cookies on protected pages', async () => {
    const result = await client.callTool({
      name: 'audit_seo',
      arguments: {
        url: `${baseUrl}protected`,
        headers: { Authorization: 'Bearer secret-token' },
        cookies: [{ name: 'session', value: 'valid' }],
      },
    });

    assert.equal(result.isError, undefined);
    const report = JSON.parse(result.content[0].text);
    assert.equal(report.meta.title, 'Protected Dashboard - Authenticated Page Title');
    assert.equal(report.headings.h1Count, 1);
  });

  it('audit_seo reports metadata, heading hierarchy, and image alt issues', async () => {
    const result = await client.callTool({
      name: 'audit_seo',
      arguments: { url: baseUrl },
    });

    assert.equal(result.isError, undefined);
    const report = JSON.parse(result.content[0].text);
    assert.ok(report.score < 70, `Expected low SEO score, got ${report.score}`);

    const codes = report.issues.map((i) => i.code);
    assert.ok(codes.includes('title-too-short'));
    assert.ok(codes.includes('missing-meta-description'));
    assert.ok(codes.includes('missing-viewport'));
    assert.ok(codes.includes('skipped-heading-level'));
    assert.ok(codes.includes('img-missing-alt'));

    const imgIssue = report.issues.find((i) => i.code === 'img-missing-alt');
    assert.equal(imgIssue.selector, '#hero-img');
    assert.ok(imgIssue.html.includes('<img'));
  });

  it('check_broken_links detects 404/500, falls back to GET on 405, and skips mailto/#', async () => {
    const result = await client.callTool({
      name: 'check_broken_links',
      arguments: { url: baseUrl },
    });

    assert.equal(result.isError, undefined);
    const report = JSON.parse(result.content[0].text);

    assert.equal(report.summary.totalLinksFound, 7);
    assert.equal(report.summary.skippedCount, 2);
    assert.equal(report.summary.uniqueUrlsChecked, 5);
    assert.equal(report.summary.validCount, 3);
    assert.equal(report.summary.brokenCount, 2);

    const brokenStatuses = report.brokenLinks.map((b) => b.status).sort();
    assert.deepEqual(brokenStatuses, [404, 500]);

    const broken404 = report.brokenLinks.find((b) => b.status === 404);
    assert.equal(broken404.occurrences[0].selector, '#not-found-link');
    assert.equal(broken404.occurrences[0].text, 'Broken 404 Link');
  });

  it('audit_performance measures Core Web Vitals and returns a score', async () => {
    const result = await client.callTool({
      name: 'audit_performance',
      arguments: { url: baseUrl },
    });

    assert.equal(result.isError, undefined);
    const report = JSON.parse(result.content[0].text);

    assert.ok(report.score >= 0 && report.score <= 100);
    assert.ok(report.metrics.ttfb.value !== null);
    assert.ok(report.metrics.fcp.value !== null);
    assert.ok(report.resources.totalRequests >= 1);
  });

  it('audit_keyboard_navigation detects invisible focus, positive tabindex, and unreachable onclick elements', async () => {
    const result = await client.callTool({
      name: 'audit_keyboard_navigation',
      arguments: { url: baseUrl, maxTabs: 20 },
    });

    assert.equal(result.isError, undefined);
    const report = JSON.parse(result.content[0].text);

    assert.ok(report.summary.tabStopsVisited >= 3);
    assert.ok(report.summary.positiveTabIndexCount >= 1);
    assert.ok(report.summary.unreachableInteractiveCount >= 1);

    const codes = report.issues.map((i) => i.code);
    assert.ok(codes.includes('positive-tabindex'));
    assert.ok(codes.includes('unreachable-interactive-element'));
    assert.ok(codes.includes('missing-skip-link'));
  });

  it('full_page_audit combines a11y, SEO, links, and performance in one session', async () => {
    const result = await client.callTool({
      name: 'full_page_audit',
      arguments: { url: baseUrl },
    });

    assert.equal(result.isError, undefined);
    const report = JSON.parse(result.content[0].text);

    assert.ok(report.loadTimeMs >= 0);
    assert.ok(report.summary.accessibilityViolations >= 3);
    assert.equal(report.summary.brokenLinksCount, 2);
    assert.ok(report.summary.seoErrors >= 2);
    assert.equal(typeof report.summary.performanceScore, 'number');
    assert.ok(report.prioritizedIssues.critical.length >= 1);
    assert.ok(report.prioritizedIssues.high.length >= 1);
  });

  it('capture_annotated_screenshot highlights failing elements and saves PNG', async () => {
    const outputPath = join(tempDir, 'annotated.png');
    const result = await client.callTool({
      name: 'capture_annotated_screenshot',
      arguments: { url: baseUrl, outputPath },
    });

    assert.equal(result.isError, undefined);
    assert.equal(result.content[0].type, 'image');
    assert.equal(result.content[0].mimeType, 'image/png');
    assert.ok(result.content[0].data.length > 100);

    const metadata = JSON.parse(result.content[1].text);
    assert.ok(metadata.totalAnnotated >= 3);
    assert.equal(metadata.savedPath, outputPath);

    const fileBuf = await readFile(outputPath);
    assert.ok(fileBuf.length > 100);
  });

  it('audit_sitemap audits multiple pages via sitemap.xml', async () => {
    const result = await client.callTool({
      name: 'audit_sitemap',
      arguments: { url: baseUrl, maxPages: 5, useSitemap: true },
    });

    assert.equal(result.isError, undefined);
    const report = JSON.parse(result.content[0].text);

    assert.equal(report.discoveryMode, 'sitemap');
    assert.equal(report.pagesAudited, 2);
    assert.equal(report.pagesFailed, 0);
    assert.ok(report.aggregate.totalA11yViolations >= 3);
  });

  it('export_audit_report exports Markdown and valid SARIF 2.1.0', async () => {
    const mdPath = join(tempDir, 'report.md');
    const mdResult = await client.callTool({
      name: 'export_audit_report',
      arguments: { url: baseUrl, format: 'markdown', outputPath: mdPath },
    });

    assert.equal(mdResult.isError, undefined);
    const mdExport = JSON.parse(mdResult.content[0].text);
    assert.ok(mdExport.content.includes('# Audit Report:'));
    assert.equal(await readFile(mdPath, 'utf-8'), mdExport.content);

    const sarifPath = join(tempDir, 'report.sarif');
    const sarifResult = await client.callTool({
      name: 'export_audit_report',
      arguments: { url: baseUrl, format: 'sarif', outputPath: sarifPath },
    });

    assert.equal(sarifResult.isError, undefined);
    const sarifExport = JSON.parse(sarifResult.content[0].text);
    const sarif = JSON.parse(sarifExport.content);
    assert.equal(sarif.version, '2.1.0');
    assert.ok(sarif.runs[0].results.length >= 5);
    assert.equal(await readFile(sarifPath, 'utf-8'), sarifExport.content);
  });

  it('CLI --ci mode exports SARIF and exits 1 on critical violations, 0 with --fail-on none', async () => {
    const cliSarifPath = join(tempDir, 'cli.sarif');

    let exitCode = 0;
    try {
      await execFileAsync('node', [
        'dist/index.js',
        '--ci',
        baseUrl,
        '--fail-on',
        'critical',
        '--sarif',
        cliSarifPath,
        '--no-external-links',
      ]);
    } catch (err) {
      exitCode = err.code;
    }

    assert.equal(exitCode, 1, 'Expected exit code 1 when critical issues are present');
    const sarifContent = JSON.parse(await readFile(cliSarifPath, 'utf-8'));
    assert.equal(sarifContent.version, '2.1.0');

    const { stdout } = await execFileAsync('node', [
      'dist/index.js',
      '--ci',
      `${baseUrl}about`,
      '--fail-on',
      'none',
      '--no-external-links',
    ]);
    assert.ok(stdout.includes('Audit complete for'));
  });
});
