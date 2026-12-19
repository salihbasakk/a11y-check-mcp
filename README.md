<div align="center">

# ♿ a11y-check-mcp

**Give Cursor, Claude Code & Claude Desktop eyes for Accessibility (WCAG), SEO, and Broken Links.**

Audit any live URL or `localhost` dev server in a real headless browser—and get exact **CSS selectors** and **HTML snippets** so your AI assistant can find the component and fix the code for you.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Playwright](https://img.shields.io/badge/Playwright-Chromium-2EAD33?logo=playwright&logoColor=white)](https://playwright.dev/)
[![axe-core](https://img.shields.io/badge/WCAG%202.1-AA%20%2F%20AAA-6B4FBB)](https://github.com/dequelabs/axe-core)
[![MCP](https://img.shields.io/badge/MCP-Compatible-000000)](https://modelcontextprotocol.io/)

[Quick Start](#-quick-start) •
[Why This MCP?](#-why-a11y-check-mcp) •
[Tools](#-tools) •
[Example Prompts](#-prompts-to-try) •
[Architecture](#-how-it-works) •
[Roadmap](#-roadmap)

</div>

---

<!-- Replace this block with a 15s demo GIF of Cursor/Claude fixing a localhost page -->
```text
You:   "Scan http://localhost:3000 with full_page_audit, list critical issues, and fix them in code."

MCP:   🔍 Loaded http://localhost:3000 in 612ms (Chromium)
       ❌ [critical] button-name   → #navbar > button.icon-btn   (<button class="icon-btn"><svg.../></button>)
       ❌ [serious]  color-contrast → #hero-cta > p.subtitle     (contrast 2.41:1, expected 4.5:1)
       ❌ [high]     broken-link    → footer > a.docs-link       (HTTP 404 → /docs/v1)
       ⚠️ [warning]  seo (74/100)   → head                       (missing meta description & og:image)

Agent: "Found all 4 issues in src/components/Navbar.tsx, Hero.tsx, Footer.tsx, and app/layout.tsx.
        Applying fixes now..." ✅
```

## ✨ Why `a11y-check-mcp`?

Most audit tools stop at *"3 contrast errors found"*, forcing you to hunt down elements manually. `a11y-check-mcp` is built specifically for **AI-assisted development loops**:

| Feature | Traditional CLI / Web Scanners | `a11y-check-mcp` |
| --- | :---: | :---: |
| Scans `localhost` & client-rendered SPAs (React, Next.js, Vue, Vite) | ⚠️ Often fails on CSR / HMR | ✅ Real Playwright Chromium + HMR-safe loading |
| Exact CSS selector + HTML snippet per issue | ⚠️ Buried in HTML reports | ✅ Structured JSON designed for LLM code-patching |
| Real computed color contrast & ARIA rules (`axe-core`) | ✅ | ✅ WCAG 2.1 **AA** & **AAA** |
| SEO metadata, heading hierarchy (`h1`–`h6`) & `img[alt]` | Separate tool | ✅ Built-in with 0–100 score |
| Parallel broken link checker (`HEAD` + `GET` fallback) | Separate tool | ✅ Built-in with all link locations |
| Single-session combined audit with priority buckets | ❌ | ✅ `full_page_audit` (`critical` → `low`) |

---

## ⚡ Quick Start

### 1. Install Chromium for Playwright (one-time)

```bash
npx playwright install chromium
```

### 2. Add to your AI client

<details open>
<summary><strong>Cursor</strong> (<code>~/.cursor/mcp.json</code> or project <code>.cursor/mcp.json</code>)</summary>

```json
{
  "mcpServers": {
    "a11y-check-mcp": {
      "command": "npx",
      "args": ["-y", "a11y-check-mcp"]
    }
  }
}
```

</details>

<details>
<summary><strong>Claude Code</strong> (CLI)</summary>

```bash
claude mcp add a11y-check-mcp -- npx -y a11y-check-mcp
```

</details>

<details>
<summary><strong>Claude Desktop</strong> (<code>claude_desktop_config.json</code>)</summary>

```json
{
  "mcpServers": {
    "a11y-check-mcp": {
      "command": "npx",
      "args": ["-y", "a11y-check-mcp"]
    }
  }
}
```

</details>

<details>
<summary><strong>VS Code / GitHub Copilot</strong> (<code>.vscode/mcp.json</code>)</summary>

```json
{
  "servers": {
    "a11y-check-mcp": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "a11y-check-mcp"]
    }
  }
}
```

</details>

<details>
<summary><strong>From Source</strong> (local clone)</summary>

```bash
git clone https://github.com/salihbasakk/a11y-check-mcp.git
cd a11y-check-mcp
npm install
npx playwright install chromium
npm run build
```

Then point your MCP client to `dist/index.js`:

```json
{
  "mcpServers": {
    "a11y-check-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/a11y-check-mcp/dist/index.js"]
    }
  }
}
```

</details>

---

## 🛠️ Tools

Eight focused tools designed to keep model context clean and actionable:

| Tool | Description | Best Used For |
| --- | --- | --- |
| `audit_accessibility` | Runs `axe-core` WCAG 2.1 `AA`/`AAA` checks (ARIA, contrast, labels, landmarks). | Fixing a11y bugs in components |
| `audit_seo` | Audits `<title>`, meta description, canonical, Open Graph, Twitter Card, `viewport`, `lang`, `h1`–`h6` hierarchy, and `img[alt]`. | Pre-launch SEO & social preview checks |
| `check_broken_links` | Checks every `<a href>` in parallel via `HEAD` (auto-fallback to `GET` on `400/403/405/501`). | Catching dead internal/external links |
| `audit_performance` | Measures **Core Web Vitals** (`LCP`, `CLS`, `INP`, `FCP`, `TTFB`), page weight & largest resources. | Catching slow loads & layout shifts |
| `full_page_audit` | Runs a11y, SEO, broken links & Web Vitals in **one browser session** grouped into `critical` → `low`. | Full pre-PR or localhost health check |
| `capture_annotated_screenshot` | Highlights failing elements with numbered, severity-coded bounding boxes (`#1`, `#2`, ...) and returns a PNG + legend. | Visual debugging & stakeholder reviews |
| `audit_sitemap` | Crawls `sitemap.xml` or internal links breadth-first up to 50 pages and ranks worst-performing routes. | Multi-page site audits |
| `export_audit_report` | Exports a full audit as **GitHub-flavored Markdown** or **SARIF v2.1.0** (with optional `outputPath`). | GitHub Actions CI, PR comments & Code Scanning |

<details>
<summary><strong>📋 Parameters & Sample Output: <code>audit_accessibility</code></strong></summary>

**Parameters**
- `url` *(string, required)* — Target URL or shorthand like `localhost:3000`
- `wcagLevel` *(`"AA"` | `"AAA"`, default `"AA"`)* — WCAG 2.1 conformance level
- `includeIncomplete` *(boolean, default `false`)* — Include manual-review items
- `viewportWidth` / `viewportHeight` *(number, default `1280`×`800`)* — Test desktop or mobile viewports
- `waitUntil` *(`"load"` | `"domcontentloaded"` | `"networkidle"`)* — Page load strategy

**Sample Output**
```json
{
  "id": "color-contrast",
  "impact": "serious",
  "help": "Elements must meet minimum color contrast ratio thresholds",
  "helpUrl": "https://dequeuniversity.com/rules/axe/4.10/color-contrast",
  "nodes": [
    {
      "selector": "#low-contrast",
      "html": "<p id=\"low-contrast\" style=\"color: #999999; background-color: #aaaaaa;\">Hard to read text</p>",
      "failureSummary": "Fix any of the following:\n  Element has insufficient color contrast of 1.24 (expected 4.5:1)"
    }
  ]
}
```

</details>

<details>
<summary><strong>📋 Parameters & Sample Output: <code>audit_seo</code></strong></summary>

**Parameters**
- `url` *(string, required)*
- `waitUntil` *(optional)*

**Sample Output**
```json
{
  "score": 68,
  "headings": { "h1Count": 1, "structure": [{ "level": 1, "text": "Welcome", "selector": "main > h1" }] },
  "images": { "total": 4, "missingAlt": 1, "emptyAlt": 0 },
  "issues": [
    {
      "code": "img-missing-alt",
      "severity": "error",
      "category": "images",
      "message": "Image element is missing the alt attribute.",
      "recommendation": "Add a descriptive alt=\"...\" attribute, or alt=\"\" if decorative.",
      "selector": "#hero-img",
      "html": "<img id=\"hero-img\" src=\"/banner.png\">"
    }
  ]
}
```

</details>

<details>
<summary><strong>📋 Parameters & Sample Output: <code>check_broken_links</code></strong></summary>

**Parameters**
- `url` *(string, required)*
- `includeExternal` *(boolean, default `true`)* — Set `false` for fast internal-only scans
- `concurrency` *(number `1`–`30`, default `10`)* — Parallel HTTP requests
- `linkTimeoutMs` *(number `1000`–`30000`, default `8000`)* — Per-link timeout

**Sample Output**
```json
{
  "summary": { "totalLinksFound": 24, "uniqueUrlsChecked": 19, "validCount": 17, "brokenCount": 2, "skippedCount": 3 },
  "brokenLinks": [
    {
      "url": "http://localhost:3000/missing",
      "status": 404,
      "statusText": "Not Found",
      "reason": "http_error",
      "responseTimeMs": 12,
      "occurrences": [
        {
          "text": "Pricing FAQ",
          "selector": "footer > nav > a:nth-of-type(3)",
          "html": "<a href=\"/missing\">Pricing FAQ</a>"
        }
      ]
    }
  ]
}
```

</details>

<details>
<summary><strong>📋 Parameters: <code>full_page_audit</code></strong></summary>

- `url` *(string, required)*
- `wcagLevel` *(`"AA"` | `"AAA"`, default `"AA"`)*
- `includeExternalLinks` *(boolean, default `true`)*
- `viewportWidth` / `viewportHeight` *(number, default `1280`×`800`)*
- `waitUntil` *(optional)*

</details>

---

## 💬 Prompts to Try

Copy and paste these into **Cursor** or **Claude Code** while your dev server is running:

- *"Run `full_page_audit` on `localhost:3000`, group the fixes by file, and patch all critical accessibility and broken-link issues."*
- *"Audit `http://localhost:5173/pricing` at mobile width (`viewportWidth: 390`, `viewportHeight: 844`) with `wcagLevel: "AAA"` and update my Tailwind classes to pass color contrast."*
- *"Run `audit_seo` on `http://localhost:3000` and update `app/layout.tsx` to get our SEO score above 95."*
- *"Check `http://localhost:3000/docs` for broken internal links (`includeExternal: false`) and fix any dead routes."*

---

## 🏗️ How It Works

```mermaid
flowchart LR
    A["Cursor / Claude Code"] <-->|"MCP (stdio)"| B["a11y-check-mcp"]
    B --> C["Playwright Chromium<br/>(Singleton + Isolated Context)"]
    C --> D["axe-core<br/>WCAG 2.1 AA/AAA"]
    C --> E["DOM SEO Analyzer<br/>Meta, Headings, Alt"]
    C --> F["Parallel Link Checker<br/>HEAD + GET Fallback"]
    D & E & F --> G["Prioritized JSON Report<br/>CSS Selectors + HTML Snippets"]
    G --> A
```

- **Dev-server friendly:** Automatically normalizes `localhost:3000`, accepts self-signed HTTPS certs on localhost, and avoids hanging on Vite/Next.js HMR sockets.
- **Fast & clean:** Reuses a single Chromium process across calls while isolating every audit in a fresh `BrowserContext` that closes immediately after completion.

---

## 🧪 Development & Testing

```bash
npm install                   # Install dependencies
npx playwright install chromium  # Install Chromium binary
npm run build                 # Compile TypeScript -> dist/
npm run typecheck             # Type-check without emitting
npm test                      # Run end-to-end MCP stdio tests against a local HTTP server
```

---

## 🗺️ Roadmap

- [x] Multi-page site crawler (`audit_sitemap` via `sitemap.xml` or BFS internal crawl)
- [x] Core Web Vitals & performance metrics (`audit_performance`: LCP, CLS, INP, FCP, TTFB)
- [x] Annotated screenshot capture highlighting failing elements (`capture_annotated_screenshot`)
- [x] Exportable Markdown & SARIF v2.1.0 reports for GitHub Actions CI (`export_audit_report`)

---

## 🤝 Contributing

Contributions, bug reports, and feature requests are welcome! Feel free to open an [issue](https://github.com/salihbasakk/a11y-check-mcp/issues) or submit a pull request.

If this project saved you time fixing accessibility or SEO bugs, consider giving it a **⭐ on GitHub**!

## 📄 License

[MIT](https://opensource.org/licenses/MIT) © [Salih Başak](https://github.com/salihbasakk)
