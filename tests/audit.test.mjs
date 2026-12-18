import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const TEST_HTML = `<!DOCTYPE html>
<html>
<head>
  <title>Short</title>
</head>
<body>
  <main>
    <h1>Welcome</h1>
    <h3>Skipped H2 Heading</h3>
    <p id="low-contrast" style="color: #999999; background-color: #aaaaaa;">Hard to read text</p>
    <button id="empty-btn"></button>
    <img id="hero-img" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" />
    <nav>
      <a id="ok-link" href="/ok">Valid Page</a>
      <a id="get-only-link" href="/get-only">GET Only Page</a>
      <a id="not-found-link" href="/missing">Broken 404 Link</a>
      <a id="server-err-link" href="/error">Broken 500 Link</a>
      <a href="mailto:test@example.com">Email</a>
      <a href="#top">Top</a>
    </nav>
  </main>
</body>
</html>`;

describe('a11y-check-mcp end-to-end', () => {
  let httpServer;
  let baseUrl;
  let client;
  let transport;

  before(async () => {
    httpServer = http.createServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(TEST_HTML);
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

    client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(transport);
  });

  after(async () => {
    await client?.close().catch(() => {});
    await new Promise((resolve) => httpServer?.close(resolve));
  });

  it('registers all 4 MCP tools', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'audit_accessibility',
      'audit_seo',
      'check_broken_links',
      'full_page_audit',
    ]);
  });

  it('audit_accessibility reports violations with CSS selectors and HTML snippets', async () => {
    const result = await client.callTool({
      name: 'audit_accessibility',
      arguments: { url: baseUrl, wcagLevel: 'AA' },
    });

    assert.equal(result.isError, undefined);
    const report = JSON.parse(result.content[0].text);
    assert.ok(report.summary.totalViolations >= 3, 'Expected at least 3 accessibility violations');

    const ruleIds = report.violations.map((v) => v.id);
    assert.ok(ruleIds.includes('color-contrast'), 'Expected color-contrast violation');
    assert.ok(ruleIds.includes('button-name'), 'Expected button-name violation');
    assert.ok(ruleIds.includes('image-alt'), 'Expected image-alt violation');

    const contrast = report.violations.find((v) => v.id === 'color-contrast');
    assert.equal(contrast.nodes[0].selector, '#low-contrast');
    assert.ok(contrast.nodes[0].html.includes('Hard to read text'));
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

    assert.equal(report.summary.totalLinksFound, 6);
    assert.equal(report.summary.skippedCount, 2);
    assert.equal(report.summary.uniqueUrlsChecked, 4);
    assert.equal(report.summary.validCount, 2); // /ok and /get-only
    assert.equal(report.summary.brokenCount, 2); // /missing (404) and /error (500)

    const brokenStatuses = report.brokenLinks.map((b) => b.status).sort();
    assert.deepEqual(brokenStatuses, [404, 500]);

    const broken404 = report.brokenLinks.find((b) => b.status === 404);
    assert.equal(broken404.occurrences[0].selector, '#not-found-link');
    assert.equal(broken404.occurrences[0].text, 'Broken 404 Link');
  });

  it('full_page_audit combines all three audits in one session with prioritized issues', async () => {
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
    assert.ok(report.prioritizedIssues.critical.length >= 1);
    assert.ok(report.prioritizedIssues.high.length >= 1);
    assert.ok(report.accessibility && report.seo && report.links);
  });
});
