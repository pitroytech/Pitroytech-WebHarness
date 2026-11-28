/**
 * Pitroytech WebHarness Node.js SDK v3.1 (`web-harness/sdk.mjs`)
 * Zero-dependency ES Module client for driving multi-agent isolated/authenticated WebView2 tabs,
 * enforcing the Anti-Bot Red-Tier Gate, sweeping virtualized DOMs (`TALVT`), diffing layout geometry,
 * capturing off-screen clipboard writes, exporting SingleFile-grade CSS-inlined fixtures,
 * querying verified 2026 site DOM/API knowledge, and diagnosing Tampermonkey userscripts
 * via C++ `ICoreWebView2::ExecuteScript`.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SDK_VERSION = '3.2.1';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

const SPA_AUTO_WAIT_SELECTORS = {
  'chatgpt.com':
    'div.ProseMirror[contenteditable="true"][role="textbox"], #prompt-textarea, button[data-composer-navigation-target="reasoning"]',
  'chat.openai.com':
    'div.ProseMirror[contenteditable="true"][role="textbox"], #prompt-textarea',
  'claude.ai':
    '[data-testid="chat-input"], div.ProseMirror[contenteditable="true"], button[data-testid="model-selector-dropdown"]',
  'gemini.google.com':
    'div.ql-editor[contenteditable="true"], rich-textarea div.ql-editor, button[data-test-id="bard-mode-menu-button"]',
  'grok.com':
    'div.tiptap.ProseMirror[contenteditable="true"][role="textbox"], button#model-select-trigger',
  'open.spotify.com':
    '[data-testid="now-playing-bar"], button[data-testid="user-widget-link"], button[data-testid="login-button"]',
};

export function resolveAutoWaitSelector(urlStr) {
  try {
    const host = new URL(String(urlStr)).hostname.replace(/^www\./i, '').toLowerCase();
    for (const [domain, sel] of Object.entries(SPA_AUTO_WAIT_SELECTORS)) {
      if (host === domain || host.endsWith(`.${domain}`)) return sel;
    }
  } catch {
    /* ignore invalid URL */
  }
  return undefined;
}

export function defaultConfigFile() {
  if (process.env.WEB_HARNESS_CONFIG && process.env.WEB_HARNESS_CONFIG.trim()) {
    return path.resolve(process.env.WEB_HARNESS_CONFIG.trim());
  }
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const standaloneCfg = path.join(localAppData, 'Pitroytech WebHarness', 'web-harness.json');
  if (fs.existsSync(standaloneCfg)) return standaloneCfg;
  return path.join(localAppData, 'Pitroytech AIO', 'web-harness.json');
}

export function findLatestBuiltExe() {
  if (process.env.WEB_HARNESS_BIN && process.env.WEB_HARNESS_BIN.trim()) {
    const explicitBin = path.resolve(process.env.WEB_HARNESS_BIN.trim());
    if (fs.existsSync(explicitBin)) return explicitBin;
  }
  const ROOT = path.resolve(__dirname, '..');
  const candidateDirs = Array.from(
    new Set([
      path.resolve(ROOT, 'dist'),
      path.resolve(ROOT, '.worktrees', 'unified-aio', 'dist'),
      path.resolve(ROOT, '..', '..', 'dist'),
    ]),
  );
  const allExes = [];
  for (const distDir of candidateDirs) {
    if (!fs.existsSync(distDir)) continue;
    for (const f of fs.readdirSync(distDir)) {
      if (f.toLowerCase().endsWith('.exe') && (f.toLowerCase().includes('pitroytech') || f.toLowerCase().includes('web-harness'))) {
        const full = path.join(distDir, f);
        try {
          allExes.push({ full, mtime: fs.statSync(full).mtimeMs });
        } catch {
          /* ignore */
        }
      }
    }
  }
  allExes.sort((a, b) => b.mtime - a.mtime);
  return allExes[0]?.full || null;
}

export function loadSiteKnowledge(domainFilter = '') {
  const candidates = [
    path.join(__dirname, 'site-knowledge.json'),
    path.resolve(__dirname, '..', 'knowledge', 'site-knowledge.json'),
    path.resolve(__dirname, '..', '.harness', 'memory', 'site-knowledge.json'),
  ];
  let data = null;
  let sourcePath = null;
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      try {
        data = JSON.parse(fs.readFileSync(p, 'utf8'));
        sourcePath = p;
        break;
      } catch {
        /* ignore malformed */
      }
    }
  }
  if (!data || !data.sites) {
    return { ok: false, error: 'site-knowledge.json not found' };
  }
  const clean = String(domainFilter || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0];
  if (!clean) {
    return {
      ok: true,
      version: data.version,
      updatedAt: data.updatedAt,
      globalRules: data.globalRules || {},
      domains: Object.keys(data.sites),
      sites: data.sites,
      sourcePath,
    };
  }
  const exact =
    data.sites[clean] ||
    Object.entries(data.sites).find(([k, v]) => clean.endsWith(`.${k}`) || v?.id === clean)?.[1] ||
    null;
  return {
    ok: Boolean(exact),
    version: data.version,
    domain: clean,
    globalRules: data.globalRules || {},
    site: exact,
    ...(exact ? {} : { availableDomains: Object.keys(data.sites) }),
  };
}

export function parseViewportSpec(spec) {
  if (!spec) return {};
  if (typeof spec === 'object' && spec.width && spec.height) {
    return { width: Number(spec.width), height: Number(spec.height) };
  }
  const m = String(spec)
    .trim()
    .match(/^(\d{3,4})\s*[xX×,]\s*(\d{3,4})$/);
  if (!m) {
    throw new Error(`Invalid viewport "${spec}" (expected WxH, e.g. 1920x1080 or 1440x900)`);
  }
  return { width: Number(m[1]), height: Number(m[2]) };
}

/**
 * Syntax-verify JS code locally in Node using `AsyncFunction` so IIFEs like
 * `(async () => { ... return x; })();` are ALWAYS wrapped as expressions (`return (...)`)
 * instead of silently returning `null`!
 */
export function classifyJsWrapMode(rawJs, forceBody = false) {
  const trimmed = String(rawJs || '').trim();
  if (!trimmed) return { js: 'null', wrapMode: 'expr', warning: null };

  if (forceBody || /^return\b/.test(trimmed)) {
    const hasReturn = /\breturn\b/.test(trimmed);
    return {
      js: trimmed,
      wrapMode: 'body',
      warning: hasReturn
        ? null
        : 'Statement body (--body) contains no `return` statement; result will be null.',
    };
  }

  const exprCandidate = trimmed.replace(/;+\s*$/, '');
  try {
    // Test if `exprCandidate` parses cleanly as a single JS expression (handles all IIFEs, arrows, ternaries, calls!)
    new AsyncFunction(`return (\n${exprCandidate}\n);`);
    return { js: exprCandidate, wrapMode: 'expr', warning: null };
  } catch {
    // Not a single expression — verify multi-statement function body syntax
    new AsyncFunction(trimmed);
    const hasTopReturn = /(?:^|\n|;|\})\s*return\b/.test(trimmed);
    return {
      js: trimmed,
      wrapMode: 'body',
      warning: hasTopReturn
        ? null
        : 'Multi-statement script has no top-level `return` statement; prefix the final expression with `return ` to receive its value.',
    };
  }
}

function rawHttpRequest(port, token, method, route, bodyObj = null, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const payload =
      bodyObj !== null && bodyObj !== undefined ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: route,
        method,
        headers: {
          'x-pms-harness-token': token,
          ...(payload
            ? {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Length': String(payload.length),
              }
            : {}),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json;
          try {
            json = JSON.parse(text);
          } catch {
            json = { ok: false, raw: text };
          }
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(json.error || `HTTP ${res.statusCode}: ${text}`));
            return;
          }
          resolve(json);
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`WebHarness request timed out after ${timeoutMs}ms: ${method} ${route}`));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

export class WebHarnessClient {
  constructor(opts = {}) {
    this.configPath = opts.configPath || defaultConfigFile();
    this.binaryPath = opts.binaryPath || null;
    this.explicitPort = Number(opts.port || process.env.WEB_HARNESS_PORT || 0) || 0;
    this.explicitToken = opts.token || process.env.WEB_HARNESS_TOKEN || '';
    this.autoStart = opts.autoStart !== false;
    this.defaultNs = opts.ns || process.env.WEB_HARNESS_NS || process.env.PMS_HARNESS_NS || 'default';
    this._conn = null;
  }

  readEndpointInfo() {
    if (this.explicitPort > 0 && this.explicitToken) {
      return { port: this.explicitPort, token: this.explicitToken, sdkVersion: SDK_VERSION };
    }
    if (!fs.existsSync(this.configPath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      if (parsed && typeof parsed.port === 'number' && typeof parsed.token === 'string') {
        return parsed;
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  siteKnowledge(domain = '') {
    return loadSiteKnowledge(domain);
  }

  async connect() {
    const info = this.readEndpointInfo();
    if (info) {
      try {
        const pingRes = await rawHttpRequest(info.port, info.token, 'GET', '/ping', null, 2500);
        const remoteMajor = String(pingRes?.sdkVersion || '').split('.')[0];
        const localMajor = SDK_VERSION.split('.')[0];
        if (pingRes && (pingRes.sdkVersion === SDK_VERSION || (remoteMajor && remoteMajor === localMajor))) {
          this._conn = info;
          return info;
        }
        // Running daemon is an older SDK version; if we have a newer built .exe, upgrade seamlessly!
        if (!this.autoStart || !findLatestBuiltExe()) {
          this._conn = info;
          return info;
        }
      } catch {
        /* stale endpoint; will auto-start if enabled */
      }
    }

    if (!this.autoStart) {
      throw new Error(
        `WebHarness daemon is not reachable (checked ${this.configPath}). Start Pitroytech Multi AI Search with --headless-harness or normally.`,
      );
    }

    const exe = this.binaryPath || findLatestBuiltExe();
    if (!exe) {
      throw new Error(
        'No WebHarness host binary found (set WEB_HARNESS_BIN or start the Tauri WebView2 host with --headless-harness).',
      );
    }

    const prevPid = info?.pid || 0;
    const child = spawn(exe, ['--headless-harness'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();

    const deadline = Date.now() + 14000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 350));
      const next = this.readEndpointInfo();
      if (!next || (prevPid && next.pid === prevPid && next.sdkVersion !== SDK_VERSION)) continue;
      try {
        await rawHttpRequest(next.port, next.token, 'GET', '/ping', null, 2000);
        this._conn = next;
        return next;
      } catch {
        /* wait */
      }
    }
    throw new Error(`Timed out waiting for WebHarness v${SDK_VERSION} daemon from ${exe}`);
  }

  async request(method, route, body = null, timeoutMs = 45000) {
    const conn = this._conn || (await this.connect());
    try {
      return await rawHttpRequest(conn.port, conn.token, method, route, body, timeoutMs);
    } catch (err) {
      const msg = String(err.message || err);
      if (
        msg.includes('ANTI_BOT_GUARD') ||
        msg.includes('CAPTCHA_GATE_BLOCKED') ||
        msg.includes('PLAN_LOCK_GUARD') ||
        msg.includes('CDP_METHOD_BLOCKED') ||
        msg.includes('is not open') ||
        msg.includes('Async evaluation error')
      ) {
        throw err;
      }
      this._conn = null;
      const fresh = await this.connect();
      return await rawHttpRequest(fresh.port, fresh.token, method, route, body, timeoutMs);
    }
  }

  async _withTabRecovery(opts, actionFn) {
    try {
      return await actionFn();
    } catch (err) {
      const msg = String(err.message || err);
      if (opts && opts.url && msg.includes('is not open')) {
        await this.open(opts.url, {
          tabId: opts.tabId || 'main',
          ns: opts.ns || this.defaultNs,
          ensure: true,
          profile: opts.profile || 'auto',
          viewport: opts.viewport,
          settleMs: opts.reopenSettleMs ?? 2500,
        });
        return await actionFn();
      }
      throw err;
    }
  }

  _ns(opts = {}) {
    return opts.ns || this.defaultNs || 'default';
  }

  ensureDaemon() {
    return this.connect();
  }

  ping() {
    return this.request('GET', '/ping');
  }

  tabs(opts = {}) {
    if (opts.ns) {
      return this.request('POST', '/tabs', { ns: opts.ns });
    }
    return this.request('GET', '/tabs');
  }

  discoverUrls(domain = '') {
    return this.request('POST', '/discover-urls', { domain });
  }

  setWindow({ visible, width, height, navBar, tabId, ns } = {}) {
    return this.request('POST', '/window', {
      visible,
      width,
      height,
      navBar,
      tabId,
      ns: ns || this.defaultNs,
    });
  }

  nav(action = 'status', opts = {}) {
    return this.request('POST', '/nav', {
      ns: this._ns(opts),
      tabId: opts.tabId || 'main',
      action,
      url: opts.url,
      navBar: opts.navBar,
    });
  }

  setViewport(viewportSpec, opts = {}) {
    const { width, height } = parseViewportSpec(viewportSpec);
    return this.request('POST', '/viewport', {
      ns: this._ns(opts),
      tabId: opts.tabId || 'main',
      width,
      height,
    });
  }

  open(url, opts = {}) {
    const vp = opts.viewport ? parseViewportSpec(opts.viewport) : {};
    const waitReadyMs = opts.waitReadyMs ?? 18000;
    const settleMs = opts.settleMs ?? 1500;
    const waitSelector = opts.waitSelector || (opts.autoWait ? resolveAutoWaitSelector(url) : undefined);
    return this.request(
      'POST',
      '/open',
      {
        url,
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        ensure: Boolean(opts.ensure),
        visible: opts.visible,
        navBar: opts.navBar,
        width: opts.width ?? vp.width,
        height: opts.height ?? vp.height,
        profile: opts.profile || 'auto',
        ackAntiBot: Boolean(opts.ackAntiBot),
        stealthPassive: Boolean(opts.stealthPassive),
        waitReadyMs,
        settleMs,
        waitSelector,
      },
      waitReadyMs + settleMs + 15000,
    );
  }

  close(tabId = 'main', opts = {}) {
    return this.request('POST', '/close', {
      ns: this._ns(opts),
      tabId,
      all: Boolean(opts.all),
      forceAllNamespaces: Boolean(opts.forceAllNamespaces),
    });
  }

  closeAll(opts = {}) {
    return this.close('*', { ...opts, all: true });
  }

  async blueprint(opts = {}) {
    const res = await this._withTabRecovery(opts, () =>
      this.request('POST', '/blueprint', {
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        rootSelector: opts.rootSelector,
      }),
    );
    return { _trust: 'untrusted_web_dom', ...res };
  }

  async query(selector, opts = {}) {
    const res = await this._withTabRecovery(opts, () =>
      this.request('POST', '/query', {
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        selector,
        limit: opts.limit ?? 12,
        includeHtml: Boolean(opts.includeHtml),
        includeStyles: opts.includeStyles !== false,
        includeReact: Boolean(opts.includeReact),
        reactDepth: opts.reactDepth ?? 10,
        pierceShadow: Boolean(opts.pierceShadow),
      }),
    );
    return { _trust: 'untrusted_web_dom', ...res };
  }

  async eval(arg1, arg2) {
    if (typeof arg2 === 'string') {
      throw new TypeError(
        `[WHAT] Invalid call client.eval(tabId, js). [WHY] WebHarness SDK expects JS code as arg1 and options { tabId, timeoutMs } as arg2. [FIX] Call client.eval(jsCode, { tabId: '${arg1}' }).`,
      );
    }
    let rawJs = arg1;
    let opts = arg2 || {};
    if (typeof arg1 === 'object' && arg1 !== null && typeof arg1.js === 'string') {
      const { js: innerJs, ...rest } = arg1;
      rawJs = innerJs;
      opts = { ...rest, ...(typeof arg2 === 'object' && arg2 !== null ? arg2 : {}) };
    }
    if (typeof rawJs !== 'string') {
      throw new TypeError(
        '[WHAT] Invalid call client.eval(js, opts). [WHY] First argument must be a JS string or an object { js, tabId, timeoutMs }. [FIX] Pass JS code string as arg1.',
      );
    }
    const timeoutMs = opts.timeoutMs ?? opts.waitMs ?? 20000;
    const { js, wrapMode, warning } = classifyJsWrapMode(rawJs, Boolean(opts.bodyMode));
    const res = await this._withTabRecovery(opts, () =>
      this.request(
        'POST',
        '/eval',
        {
          ns: this._ns(opts),
          tabId: opts.tabId || 'main',
          js,
          wrapMode,
          awaitPromise: opts.awaitPromise !== false,
          timeoutMs,
        },
        timeoutMs + 8000,
      ),
    );
    if (warning && (res.result === null || res.result === undefined)) {
      res.warning = warning;
    }
    return res;
  }

  async sweep(opts = {}) {
    const timeoutMs = opts.timeoutMs ?? 45000;
    const res = await this._withTabRecovery(opts, () =>
      this.request(
        'POST',
        '/sweep',
        {
          ns: this._ns(opts),
          tabId: opts.tabId || 'main',
          scrollerSelector: opts.scrollerSelector || 'auto',
          itemSelector: opts.itemSelector || 'article, [data-virtualized-turn], table',
          stepRatio: opts.stepRatio ?? 0.72,
          settleMs: opts.settleMs ?? 180,
          maxSteps: opts.maxSteps ?? 80,
          keyAttr: opts.keyAttr || undefined,
          restoreScroll: opts.restoreScroll !== false,
          collectorJs: opts.collectorJs || undefined,
          timeoutMs,
        },
        timeoutMs + 10000,
      ),
    );
    return { _trust: 'untrusted_web_dom', ...res };
  }

  layoutSnapshot(opts = {}) {
    return this._withTabRecovery(opts, () =>
      this.request('POST', '/layout-snapshot', {
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        targetSelector: opts.targetSelector || 'table',
        limit: opts.limit ?? 20,
      }),
    );
  }

  async layoutDiff(code, opts = {}) {
    const targetSelector = opts.targetSelector || 'table';
    const limit = opts.limit ?? 20;
    // Ensure clean baseline if requested or if same scriptId was previously active
    if (opts.cleanBaseline !== false) {
      await this.teardownUserscript({
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        scriptId: opts.scriptId || 'auto',
      }).catch(() => {});
    }
    const beforeWrap = await this.layoutSnapshot({ ...opts, targetSelector, limit });
    const diag = await this.diagnoseUserscript(code, opts);
    const afterWrap = await this.layoutSnapshot({ ...opts, targetSelector, limit });

    const beforeItems = beforeWrap.snapshot?.items || [];
    const afterItems = afterWrap.snapshot?.items || [];

    const diffs = afterItems.map((aft, idx) => {
      const bef = beforeItems.find((b) => b.key === aft.key) || beforeItems[idx] || null;
      if (!bef) {
        return { index: idx, key: aft.key, status: 'added-after-inject', after: aft };
      }
      return {
        index: idx,
        key: aft.key,
        selector: aft.selector,
        textPreview: aft.textPreview,
        beforeRect: bef.rect,
        afterRect: aft.rect,
        deltas: {
          left: aft.rect.left - bef.rect.left,
          width: aft.rect.width - bef.rect.width,
          right: aft.rect.right - bef.rect.right,
          height: aft.rect.height - bef.rect.height,
        },
        horizontalOverflow: {
          before: bef.hasHorizontalOverflow,
          after: aft.hasHorizontalOverflow,
          beforeScrollVsClient: `${bef.scrollerScrollWidth}/${bef.scrollerClientWidth}`,
          afterScrollVsClient: `${aft.scrollerScrollWidth}/${aft.scrollerClientWidth}`,
        },
        columnWidths: {
          before: bef.columnWidths,
          after: aft.columnWidths,
        },
        styles: {
          before: bef.styles,
          after: aft.styles,
        },
      };
    });

    return {
      ok: true,
      viewport: afterWrap.snapshot?.viewport || beforeWrap.snapshot?.viewport,
      targetSelector,
      countBefore: beforeItems.length,
      countAfter: afterItems.length,
      diffs,
      diagnoseSummary: {
        scriptId: diag.report?.scriptId,
        syncError: diag.report?.syncError,
        asyncErrors: diag.report?.asyncErrors,
        pageErrors: diag.report?.pageErrors,
        compatWarnings: diag.report?.compatWarnings,
        deadSelectors: diag.report?.selectorAudit?.deadSelectors,
        injectedDomTotalCount: diag.report?.injectedDomTotalCount,
      },
    };
  }

  clipboard(opts = {}) {
    return this._withTabRecovery(opts, () =>
      this.request('POST', '/clipboard', {
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        clear: Boolean(opts.clear),
      }),
    );
  }

  mutations(opts = {}) {
    const durationMs = opts.durationMs ?? 2500;
    return this._withTabRecovery(opts, () =>
      this.request(
        'POST',
        '/mutations',
        {
          ns: this._ns(opts),
          tabId: opts.tabId || 'main',
          durationMs,
          rootSelector: opts.rootSelector,
          actionJs: opts.actionJs,
        },
        durationMs + 10000,
      ),
    );
  }

  exportFixture(opts = {}) {
    return this._withTabRecovery(opts, () =>
      this.request('POST', '/export-fixture', {
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        rootSelector: opts.rootSelector,
        inlineCss: opts.inlineCss !== false,
        maxHtmlChars: opts.maxHtmlChars ?? 750000,
      }),
    );
  }

  netLog(opts = {}) {
    return this._withTabRecovery(opts, () =>
      this.request('POST', '/net-log', {
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        filter: opts.filter || '',
        includeJson: Boolean(opts.includeJson),
        clear: Boolean(opts.clear),
      }),
    );
  }

  consoleLog(opts = {}) {
    return this._withTabRecovery(opts, () =>
      this.request('POST', '/console', {
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        clear: Boolean(opts.clear),
      }),
    );
  }

  diagnoseUserscript(code, opts = {}) {
    const settleMs = opts.settleMs ?? 2500;
    const preScroll = opts.preScroll !== undefined && opts.preScroll !== null ? opts.preScroll : undefined;
    return this._withTabRecovery(opts, () =>
      this.request(
        'POST',
        '/inject',
        {
          ns: this._ns(opts),
          tabId: opts.tabId || 'main',
          scriptId: opts.scriptId || 'default',
          code,
          settleMs,
          preScroll,
          preScrollWaitMs: opts.preScrollWaitMs ?? undefined,
          persist: Boolean(opts.persist),
          autoTeardown: Boolean(opts.autoTeardown),
          confirmResult: Boolean(opts.confirmResult),
          allowLocalPorts: Array.isArray(opts.allowLocalPorts) ? opts.allowLocalPorts : [],
          storage: opts.storage || undefined,
        },
        settleMs + 15000 + (preScroll !== undefined ? 2000 : 0),
      ),
    );
  }

  auditSelectors(opts = {}) {
    return this._withTabRecovery(opts, () =>
      this.request('POST', '/audit-selectors', {
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        scriptId: opts.scriptId || 'auto',
      }),
    );
  }

  teardownUserscript(opts = {}) {
    return this.request('POST', '/userscript/teardown', {
      ns: this._ns(opts),
      tabId: opts.tabId || 'main',
      scriptId: opts.scriptId || 'auto',
    });
  }

  triggerMenuCommand(command = 0, opts = {}) {
    return this._withTabRecovery(opts, () =>
      this.request('POST', '/userscript/menu', {
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        scriptId: opts.scriptId || 'auto',
        command,
      }),
    );
  }

  async a11ySnapshot(opts = {}) {
    const res = await this._withTabRecovery(opts, () =>
      this.request('POST', '/a11y-snapshot', {
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        rootSelector: opts.rootSelector,
        viewportOnly: Boolean(opts.viewportOnly),
        limit: opts.limit ?? 140,
        filter: opts.filter || undefined,
      }),
    );
    return { _trust: 'untrusted_web_dom', ...res };
  }

  act(action, targetOrOpts = {}, maybeOpts = {}) {
    const opts =
      typeof targetOrOpts === 'string'
        ? { ...maybeOpts, target: targetOrOpts }
        : { ...(targetOrOpts || {}) };
    return this._withTabRecovery(opts, () =>
      this.request('POST', '/act', {
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        action: String(action || 'click'),
        target: opts.target || opts.ref || opts.selector,
        matchText: opts.matchText,
        text: opts.text,
        key: opts.key,
        clear: Boolean(opts.clear),
        submit: Boolean(opts.submit),
        deltaX: opts.deltaX ?? 0,
        deltaY: opts.deltaY ?? 0,
        x: opts.x,
        y: opts.y,
        guardPlanLock: opts.guardPlanLock !== false,
        settleMs: opts.settleMs ?? 120,
      }),
    );
  }

  cdp(method, params = {}, opts = {}) {
    return this._withTabRecovery(opts, () =>
      this.request('POST', '/cdp', {
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        method,
        params: params || {},
      }),
    );
  }

  async screenshot(opts = {}) {
    const format = opts.format === 'jpeg' ? 'jpeg' : 'png';
    const params = { format, ...(format === 'jpeg' ? { quality: opts.quality ?? 85 } : {}) };
    const res = await this.cdp('Page.captureScreenshot', params, opts);
    const b64 = res?.result?.data || '';
    if (opts.outFile && b64) {
      const abs = path.resolve(opts.outFile);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const buf = Buffer.from(b64, 'base64');
      fs.writeFileSync(abs, buf);
      return { ok: true, format, savedTo: abs, bytes: buf.length };
    }
    return { ok: true, format, base64Length: b64.length, data: b64 };
  }

  spaNavigate(targetUrlOrPath, opts = {}) {
    return this._withTabRecovery(opts, () =>
      this.request('POST', '/spa-nav', {
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
        url: String(targetUrlOrPath || ''),
        staleSelector: opts.staleSelector,
        waitSelector: opts.waitSelector,
        timeoutMs: opts.timeoutMs ?? 8000,
      }),
    );
  }

  mediaState(opts = {}) {
    return this._withTabRecovery(opts, () =>
      this.request('POST', '/media-state', {
        ns: this._ns(opts),
        tabId: opts.tabId || 'main',
      }),
    );
  }

  async sessionStatus(opts = {}) {
    const ns = this._ns(opts);
    const tabId = opts.tabId || 'main';
    const tabsRes = await this.tabs({ ns });
    const tabMeta =
      (tabsRes?.tabs || []).find(
        (t) => t.tabId === tabId || t.tabId === `${ns}__${tabId}` || String(t.tabId || '').endsWith(`__${tabId}`),
      ) || null;
    const probeJs = `(() => {
      const rawCookie = String(document.cookie || '');
      const pairs = rawCookie
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((kv) => {
          const eq = kv.indexOf('=');
          return eq > 0 ? kv.slice(0, eq).trim() : kv;
        });
      let lsKeys = [];
      let ssKeys = [];
      try { lsKeys = Object.keys(window.localStorage || {}); } catch (_) {}
      try { ssKeys = Object.keys(window.sessionStorage || {}); } catch (_) {}
      return {
        url: location.href,
        origin: location.origin,
        title: document.title,
        readyState: document.readyState,
        visibleCookieCount: pairs.length,
        visibleCookieNames: pairs.slice(0, 60),
        localStorageCount: lsKeys.length,
        localStorageKeys: lsKeys.slice(0, 60),
        sessionStorageCount: ssKeys.length,
      };
    })()`;
    const evalRes = await this.eval(probeJs, { ...opts, ns, tabId });
    const profileMode = tabMeta?.profile || 'unknown';
    const isEphemeralTabIsolated = profileMode === 'isolated';
    return {
      ok: true,
      ns,
      tabId: tabMeta?.tabId || tabId,
      profile: profileMode,
      persistentAcrossConversations: !isEphemeralTabIsolated,
      persistenceHint: isEphemeralTabIsolated
        ? 'WARNING: Exact `--profile isolated` scopes storage to <ns>__<tab>. Use `--profile <custom-name>`, `--profile burner:<name>`, or `--profile auto` so other conversations share saved cookies!'
        : 'All cookies (including HttpOnly/Secure), localStorage, and IndexedDB are automatically persisted on disk inside this WebView2 profile.',
      state: evalRes?.result || null,
    };
  }

  async saveSessionBundle(outFile, opts = {}) {
    if (!outFile) {
      throw new Error('saveSessionBundle requires an output file path (e.g. "scratch/site-session.json").');
    }
    const ns = this._ns(opts);
    const tabId = opts.tabId || 'main';
    const status = await this.sessionStatus({ ...opts, ns, tabId });
    const dumpJs = `(() => {
      const cookies = String(document.cookie || '')
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((kv) => {
          const eq = kv.indexOf('=');
          return eq > 0
            ? { name: kv.slice(0, eq).trim(), value: kv.slice(eq + 1) }
            : { name: kv, value: '' };
        });
      const local = {};
      const session = {};
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k !== null) local[k] = localStorage.getItem(k);
        }
      } catch (_) {}
      try {
        for (let i = 0; i < sessionStorage.length; i++) {
          const k = sessionStorage.key(i);
          if (k !== null) session[k] = sessionStorage.getItem(k);
        }
      } catch (_) {}
      return {
        url: location.href,
        origin: location.origin,
        title: document.title,
        capturedAt: new Date().toISOString(),
        cookies,
        localStorage: local,
        sessionStorage: session,
      };
    })()`;
    const evalRes = await this.eval(dumpJs, { ...opts, ns, tabId });
    const payload = {
      schema: 'pitroytech.webharness.session.v1',
      sdkVersion: SDK_VERSION,
      profile: status.profile,
      persistentAcrossConversations: status.persistentAcrossConversations,
      note: 'HttpOnly cookies remain securely stored inside the native WebView2 `--profile` folder on disk; this bundle captures JS-accessible cookies + localStorage + sessionStorage.',
      snapshot: evalRes?.result || {},
    };
    const abs = path.resolve(String(outFile));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify(payload, null, 2), 'utf8');
    return {
      ok: true,
      savedTo: abs,
      profile: status.profile,
      persistentAcrossConversations: status.persistentAcrossConversations,
      origin: payload.snapshot?.origin || '',
      visibleCookiesSaved: payload.snapshot?.cookies?.length || 0,
      localStorageKeysSaved: Object.keys(payload.snapshot?.localStorage || {}).length,
      sessionStorageKeysSaved: Object.keys(payload.snapshot?.sessionStorage || {}).length,
    };
  }

  async loadSessionBundle(inFile, opts = {}) {
    if (!inFile) {
      throw new Error('loadSessionBundle requires an input JSON file path.');
    }
    const abs = path.resolve(String(inFile));
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf8'));
    const snap = parsed?.snapshot || parsed || {};
    const hydrateJs = `((data) => {
      let cookiesApplied = 0;
      let localApplied = 0;
      let sessionApplied = 0;
      if (Array.isArray(data.cookies)) {
        for (const c of data.cookies) {
          if (c && c.name) {
            document.cookie = c.name + '=' + (c.value ?? '') + '; path=/; max-age=31536000';
            cookiesApplied++;
          }
        }
      }
      if (data.localStorage && typeof data.localStorage === 'object') {
        try {
          for (const [k, v] of Object.entries(data.localStorage)) {
            localStorage.setItem(k, String(v ?? ''));
            localApplied++;
          }
        } catch (_) {}
      }
      if (data.sessionStorage && typeof data.sessionStorage === 'object') {
        try {
          for (const [k, v] of Object.entries(data.sessionStorage)) {
            sessionStorage.setItem(k, String(v ?? ''));
            sessionApplied++;
          }
        } catch (_) {}
      }
      return { origin: location.origin, cookiesApplied, localApplied, sessionApplied };
    })(${JSON.stringify({
      cookies: snap.cookies || [],
      localStorage: snap.localStorage || {},
      sessionStorage: snap.sessionStorage || {},
    })})`;
    const ns = this._ns(opts);
    const tabId = opts.tabId || 'main';
    const evalRes = await this.eval(hydrateJs, { ...opts, ns, tabId });
    if (opts.reload) {
      await this.nav('reload', { ns, tabId });
    }
    return {
      ok: true,
      loadedFrom: abs,
      reloaded: Boolean(opts.reload),
      ...(evalRes?.result || {}),
    };
  }
}

export function createHarnessClient(opts = {}) {
  const normalized = { ...opts };
  if (normalized.namespace && !normalized.ns) {
    normalized.ns = normalized.namespace;
  }
  return new WebHarnessClient(normalized);
}
