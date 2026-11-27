import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  SDK_VERSION,
  WebHarnessClient,
  classifyJsWrapMode,
  loadSiteKnowledge,
  parseViewportSpec,
  resolveAutoWaitSelector,
} from '../web-harness/sdk.mjs';
import { runCheckEvalCallers, scanEvalCallersContent } from '../sensors/check-eval-callers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function walkAllFiles(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.git' || ent.name === 'node_modules' || ent.name === 'target') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkAllFiles(full, acc);
    else if (ent.isFile()) acc.push(full);
  }
  return acc;
}

const tests = [
  {
    name: 'SDK v3.2.0 version & Poka-Yoke eval(js, opts) guard',
    run: async () => {
      assert.equal(SDK_VERSION, '3.2.0');
      const client = new WebHarnessClient({ autoStart: false, ns: 'unit' });
      let caught = null;
      try {
        await Reflect.apply(client.eval, client, ['tab1', 'document.title']);
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof TypeError);
      assert.match(caught.message, /\[WHAT\]/);
      assert.match(caught.message, /\[WHY\]/);
      assert.match(caught.message, /\[FIX\]/);
    },
  },
  {
    name: 'classifyJsWrapMode accurately distinguishes async IIFEs/expressions vs statement bodies',
    run: () => {
      const iife = classifyJsWrapMode('(async () => { const x = 1; return x + 2; })();');
      assert.equal(iife.wrapMode, 'expr');
      assert.equal(iife.warning, null);

      const multi = classifyJsWrapMode('const a = 10;\nreturn a * 2;');
      assert.equal(multi.wrapMode, 'body');
      assert.equal(multi.warning, null);

      const missingRet = classifyJsWrapMode('const a = 10;\nconst b = 20;');
      assert.equal(missingRet.wrapMode, 'body');
      assert.ok(missingRet.warning && missingRet.warning.includes('return'));
    },
  },
  {
    name: 'parseViewportSpec & resolveAutoWaitSelector work across 2026 AI domains',
    run: () => {
      assert.deepEqual(parseViewportSpec('1440x900'), { width: 1440, height: 900 });
      assert.ok(resolveAutoWaitSelector('https://chatgpt.com/c/abc')?.includes('ProseMirror'));
      assert.ok(resolveAutoWaitSelector('https://claude.ai/new')?.includes('chat-input'));
      assert.ok(resolveAutoWaitSelector('https://gemini.google.com/app')?.includes('ql-editor'));
      assert.ok(resolveAutoWaitSelector('https://grok.com/')?.includes('ProseMirror'));
      assert.ok(resolveAutoWaitSelector('https://open.spotify.com/')?.includes('now-playing-bar'));
    },
  },
  {
    name: 'loadSiteKnowledge & CLI `knowledge` return verified 2026 selectors, quota APIs & Spotify traps',
    run: () => {
      const all = loadSiteKnowledge();
      assert.equal(all.ok, true);
      assert.equal(all.version, '3.2.0');
      assert.ok(
        all.domains.includes('chatgpt.com') &&
          all.domains.includes('claude.ai') &&
          all.domains.includes('open.spotify.com'),
      );

      const outFile = path.join(os.tmpdir(), `wh-test-${process.pid}.json`);
      try {
        const stdout = execFileSync(
          process.execPath,
          [
            path.join(ROOT, 'web-harness', 'pms-harness.mjs'),
            'knowledge',
            'claude.ai',
            '--pick',
            'version,site.quotaApi.endpoint',
            '--out',
            outFile,
          ],
          { encoding: 'utf8' },
        );
        const summary = JSON.parse(stdout);
        assert.equal(summary.ok, true);
        const rawBuf = fs.readFileSync(outFile);
        assert.notEqual(rawBuf[0], 0xef, 'Output file must not contain UTF-8 BOM');
        const saved = JSON.parse(rawBuf.toString('utf8'));
        assert.equal(saved.version, '3.2.0');
        assert.equal(saved['site.quotaApi.endpoint'], 'GET /api/organizations/{orgId}/usage');
      } finally {
        if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
      }
    },
  },
  {
    name: 'harness_preload.js mounts cleanly in VM DOM stub with version 3.2.0 & @ref/SPA/Media APIs',
    run: () => {
      const preloadCode = fs.readFileSync(path.join(ROOT, 'web-harness', 'harness_preload.js'), 'utf8');
      const win = {
        location: { href: 'https://example.com/' },
        navigator: { clipboard: {} },
        console: { log() {}, warn() {}, error() {} },
        addEventListener() {},
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        requestAnimationFrame: (fn) => setTimeout(() => fn(0), 1),
        cancelAnimationFrame: clearTimeout,
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', overflowY: 'visible' }),
        CSS: { escape: (s) => String(s) },
        innerWidth: 1440,
        innerHeight: 900,
      };
      const doc = {
        title: 'Test',
        readyState: 'complete',
        documentElement: { lang: 'en', className: '', clientWidth: 1440, clientHeight: 900, scrollHeight: 900 },
        body: { children: [] },
        styleSheets: [],
        addEventListener() {},
      };
      win.window = win;
      win.document = doc;
      const ctx = vm.createContext({
        ...win,
        window: win,
        document: doc,
        Element: function Element() {},
        Document: function Document() {},
        Node: function Node() {},
        EventTarget: function EventTarget() {},
        XMLHttpRequest: function XMLHttpRequest() {},
        MutationObserver: class { observe() {} disconnect() {} },
        WeakMap,
        WeakSet,
        WeakRef,
        Map,
        Set,
        Promise,
        Object,
        Function,
        Array,
        String,
        Number,
        Boolean,
        RegExp,
        Error,
        TypeError,
        Date,
        Math,
        JSON,
        URL,
      });
      vm.runInContext(preloadCode, ctx);
      assert.equal(ctx.window.__PMS_HARNESS__?.version, '3.2.0');
      assert.equal(typeof ctx.window.__PMS_HARNESS__.captureBlueprint, 'function');
      assert.equal(typeof ctx.window.__PMS_HARNESS__.snapshotInteractive, 'function');
      assert.equal(typeof ctx.window.__PMS_HARNESS__.resolveActionTarget, 'function');
      assert.equal(typeof ctx.window.__PMS_HARNESS__.spaNavigate, 'function');
      assert.equal(typeof ctx.window.__PMS_HARNESS__.readMediaState, 'function');
      assert.equal(typeof ctx.window.__PMS_HARNESS__.sweepVirtualized, 'function');
      assert.equal(typeof ctx.window.__PMS_HARNESS__.executeCompiledUserscript, 'function');
    },
  },
  {
    name: 'Static sensor check-eval-callers passes across entire repository',
    run: () => {
      const badSample = ['cli', '.eval("gpt", "1+1")'].join('');
      assert.equal(scanEvalCallersContent(badSample, 'sample.mjs').length, 1);
      const res = runCheckEvalCallers(ROOT);
      assert.equal(res.ok, true, `Eval caller violations: ${JSON.stringify(res.violations)}`);
    },
  },
  {
    name: 'Secret & Privacy Shield: zero leaked tokens, local user paths, Dropbox paths, or private emails',
    run: () => {
      const allFiles = walkAllFiles(ROOT);
      const bannedPatterns = [
        { name: 'GitHub PAT', re: /gh[pousr]_[A-Za-z0-9_]{20,}/ },
        { name: 'OpenAI/Anthropic Key', re: /sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/ },
        { name: 'AWS Key', re: /AKIA[0-9A-Z]{16}/ },
        { name: 'Private Key Block', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
        { name: 'Local Windows User Path', re: /C:[/\\]Users[/\\](?!<|YourName)/i },
        { name: 'Dropbox Path', re: /Dropbox[/\\]ALL MY SOFTWARE/i },
        { name: 'Personal Gmail', re: /(?:pitroytech|thangkq185)@gmail\.com/i },
      ];

      for (const file of allFiles) {
        const rel = path.relative(ROOT, file).replace(/\\/g, '/');
        if (rel === 'test/run-tests.mjs') continue;
        const raw = fs.readFileSync(file);
        assert.notEqual(raw[0], 0xff, `UTF-16 LE BOM forbidden in ${rel}`);
        if (rel.endsWith('.json')) {
          assert.notEqual(raw[0], 0xef, `UTF-8 BOM forbidden in JSON ${rel}`);
          JSON.parse(raw.toString('utf8'));
        }
        const txt = raw.toString('utf8');
        for (const pat of bannedPatterns) {
          assert.ok(!pat.re.test(txt), `Privacy/Secret shield triggered (${pat.name}) in ${rel}`);
        }
      }
    },
  },
];

let passed = 0;
for (const t of tests) {
  await t.run();
  passed++;
  console.log(`PASS: ${t.name}`);
}
console.log(`\nAll ${passed}/${tests.length} standalone WebHarness v3.2.0 checks passed.`);
