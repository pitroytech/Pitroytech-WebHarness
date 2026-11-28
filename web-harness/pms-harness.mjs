#!/usr/bin/env node
/**
 * Pitroytech WebHarness CLI v3.1 (`web-harness/pms-harness.mjs`)
 * PowerShell-safe, Multi-Agent Headless / Studio Dev Channel CLI.
 * Quick Reference: `web-harness/INDEX.md` | Full Guide: `web-harness/SPEC_AND_GUIDE.md`
 */
import fs from 'node:fs';
import path from 'node:path';
import { SDK_VERSION, WebHarnessClient, loadSiteKnowledge } from './sdk.mjs';

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const eqIdx = tok.indexOf('=');
      if (eqIdx > 2) {
        flags[tok.slice(2, eqIdx)] = tok.slice(eqIdx + 1);
      } else {
        const key = tok.slice(2);
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          flags[key] = true;
        } else {
          flags[key] = next;
          i++;
        }
      }
    } else {
      positional.push(tok);
    }
  }
  return { cmd: positional[0] || 'help', args: positional.slice(1), flags };
}

function toBool(val, fallback) {
  if (val === undefined) return fallback;
  if (typeof val === 'boolean') return val;
  const s = String(val).toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

function parsePortList(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535);
}

function getByPath(obj, dotPath) {
  const parts = String(dotPath)
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);
  let cur = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[p];
  }
  return cur;
}

function applyPick(data, pickSpec) {
  if (!pickSpec || typeof pickSpec !== 'string') return data;
  const paths = pickSpec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!paths.length) return data;
  if (paths.length === 1) {
    return { ok: data?.ok ?? true, [paths[0]]: getByPath(data, paths[0]) };
  }
  const out = { ok: data?.ok ?? true };
  for (const p of paths) {
    out[p] = getByPath(data, p);
  }
  return out;
}

function emitJson(data, flags = {}) {
  const projected = applyPick(data, flags.pick);
  const serialized = JSON.stringify(projected, null, 2);
  if (typeof flags.out === 'string' && flags.out.trim()) {
    const abs = path.resolve(flags.out.trim());
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, serialized, 'utf8');
    const summary = {
      ok: data?.ok !== false,
      savedTo: abs,
      bytes: Buffer.byteLength(serialized, 'utf8'),
      topKeys: projected && typeof projected === 'object' ? Object.keys(projected) : [],
    };
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
    return;
  }
  process.stdout.write(serialized + '\n');
}

async function main() {
  const { cmd, args, flags } = parseArgs(process.argv.slice(2));
  const ns =
    typeof flags.ns === 'string'
      ? flags.ns
      : process.env.WEB_HARNESS_NS || process.env.PMS_HARNESS_NS || 'default';
  const client = new WebHarnessClient({
    ns,
    configPath: typeof flags.config === 'string' ? flags.config : undefined,
    binaryPath: typeof flags.bin === 'string' ? flags.bin : undefined,
  });
  const tabId = typeof flags.tab === 'string' ? flags.tab : 'main';
  const fallbackUrl = typeof flags.url === 'string' ? flags.url : undefined;
  const commonTabOpts = {
    ns,
    tabId,
    url: fallbackUrl,
    viewport: typeof flags.viewport === 'string' ? flags.viewport : undefined,
  };

  switch (cmd) {
    case 'ping': {
      emitJson(await client.ping(), flags);
      break;
    }
    case 'tabs': {
      emitJson(await client.tabs({ ns: typeof flags.ns === 'string' ? flags.ns : undefined }), flags);
      break;
    }
    case 'discover': {
      const domain = args[0] || (typeof flags.domain === 'string' ? flags.domain : '');
      emitJson(await client.discoverUrls(domain), flags);
      break;
    }
    case 'knowledge':
    case 'traps': {
      const domain = args[0] || (typeof flags.domain === 'string' ? flags.domain : '');
      emitJson(loadSiteKnowledge(domain), flags);
      break;
    }
    case 'window': {
      const visible = toBool(flags.visible, true);
      const width = flags.width ? Number(flags.width) : undefined;
      const height = flags.height ? Number(flags.height) : undefined;
      const navBar = flags.navbar !== undefined ? toBool(flags.navbar, true) : undefined;
      emitJson(await client.setWindow({ visible, width, height, navBar, tabId, ns }), flags);
      break;
    }
    case 'nav': {
      const action = args[0] || (typeof flags.action === 'string' ? flags.action : 'status');
      const targetUrl = args[1] || (typeof flags.go === 'string' ? flags.go : undefined);
      const navBar = flags.navbar !== undefined ? toBool(flags.navbar, true) : undefined;
      emitJson(await client.nav(String(action), { ns, tabId, url: targetUrl, navBar }), flags);
      break;
    }
    case 'viewport':
    case 'resize': {
      const spec =
        args[0] ||
        flags.viewport ||
        (flags.width && flags.height ? `${flags.width}x${flags.height}` : '');
      if (!spec) {
        throw new Error('Usage: viewport <WxH> [--tab <id>] [--ns <agent>] (e.g. viewport 1920x1080)');
      }
      emitJson(await client.setViewport(spec, { ns, tabId }), flags);
      break;
    }
    case 'open': {
      const url = args[0] || flags.url;
      if (!url) {
        throw new Error(
          'Usage: open <url> [--tab <id>] [--ns <agent>] [--ensure] [--auto-wait] [--viewport WxH] [--navbar true|false] [--profile auto|isolated|burner:<name>] [--stealth-passive]',
        );
      }
      const res = await client.open(String(url), {
        ns,
        tabId,
        ensure: Boolean(flags.ensure),
        viewport: typeof flags.viewport === 'string' ? flags.viewport : undefined,
        width: flags.width ? Number(flags.width) : undefined,
        height: flags.height ? Number(flags.height) : undefined,
        visible: flags.visible !== undefined ? toBool(flags.visible, false) : undefined,
        navBar: flags.navbar !== undefined ? toBool(flags.navbar, true) : undefined,
        profile: typeof flags.profile === 'string' ? flags.profile : 'auto',
        ackAntiBot: Boolean(flags['ack-antibot']),
        stealthPassive: Boolean(flags['stealth-passive']),
        waitReadyMs: flags['wait-ms'] ? Number(flags['wait-ms']) : 18000,
        settleMs: flags.settle ? Number(flags.settle) : 1600,
        autoWait: Boolean(flags['auto-wait']),
        waitSelector: typeof flags['wait-selector'] === 'string' ? flags['wait-selector'] : undefined,
      });
      emitJson(res, flags);
      break;
    }
    case 'a11y':
    case 'refs': {
      const res = await client.a11ySnapshot({
        ...commonTabOpts,
        rootSelector: typeof flags.root === 'string' ? flags.root : undefined,
        viewportOnly: Boolean(flags['viewport-only']),
        limit: flags.limit ? Number(flags.limit) : 140,
        filter: typeof flags.filter === 'string' ? flags.filter : args[0] || undefined,
      });
      if (flags.text && res.snapshot?.treeText !== undefined) {
        process.stdout.write(res.snapshot.treeText + '\n');
      } else {
        emitJson(res, flags);
      }
      break;
    }
    case 'act': {
      const action = args[0] || (typeof flags.action === 'string' ? flags.action : 'click');
      const target = args[1] || (typeof flags.target === 'string' ? flags.target : undefined);
      const res = await client.act(String(action), {
        ...commonTabOpts,
        target,
        matchText: typeof flags.match === 'string' ? flags.match : undefined,
        text: typeof flags.text === 'string' ? flags.text : args[2] || undefined,
        key: typeof flags.key === 'string' ? flags.key : target,
        clear: Boolean(flags.clear),
        submit: Boolean(flags.submit),
        deltaX: flags.dx ? Number(flags.dx) : 0,
        deltaY: flags.dy ? Number(flags.dy) : 0,
        x: flags.x !== undefined ? Number(flags.x) : undefined,
        y: flags.y !== undefined ? Number(flags.y) : undefined,
        settleMs: flags.settle ? Number(flags.settle) : 120,
      });
      emitJson(res, flags);
      break;
    }
    case 'screenshot': {
      const outFile = args[0] || (typeof flags.out === 'string' ? flags.out : undefined);
      const res = await client.screenshot({
        ...commonTabOpts,
        format: flags.format === 'jpeg' ? 'jpeg' : 'png',
        quality: flags.quality ? Number(flags.quality) : 85,
        outFile,
      });
      emitJson(res, outFile ? {} : flags);
      break;
    }
    case 'cdp': {
      const method = args[0] || (typeof flags.method === 'string' ? flags.method : '');
      if (!method) {
        throw new Error('Usage: cdp <Method.name> [--params \'{"pierce":true}\'] [--tab <id>] [--ns <agent>]');
      }
      const params =
        typeof flags.params === 'string' && flags.params.trim()
          ? JSON.parse(flags.params)
          : {};
      emitJson(await client.cdp(String(method), params, commonTabOpts), flags);
      break;
    }
    case 'spa-nav': {
      const targetPath = args[0] || (typeof flags.path === 'string' ? flags.path : '');
      if (!targetPath) {
        throw new Error('Usage: spa-nav <pathOrUrl> [--stale "<sel>"] [--wait "<sel>"] [--tab <id>]');
      }
      emitJson(
        await client.spaNavigate(String(targetPath), {
          ...commonTabOpts,
          staleSelector: typeof flags.stale === 'string' ? flags.stale : undefined,
          waitSelector: typeof flags.wait === 'string' ? flags.wait : undefined,
          timeoutMs: flags.timeout ? Number(flags.timeout) : 8000,
        }),
        flags,
      );
      break;
    }
    case 'media': {
      emitJson(await client.mediaState(commonTabOpts), flags);
      break;
    }
    case 'session':
    case 'cookies': {
      const sub = (args[0] || (typeof flags.action === 'string' ? flags.action : 'status')).toLowerCase();
      const targetFile = args[1] || (typeof flags.file === 'string' ? flags.file : undefined);
      if (sub === 'save' || sub === 'export') {
        const outPath = targetFile || (typeof flags.out === 'string' ? flags.out : '');
        if (!outPath) {
          throw new Error('Usage: session save <file.json> [--tab <id>] [--ns <agent>]');
        }
        emitJson(await client.saveSessionBundle(outPath, commonTabOpts), {});
      } else if (sub === 'load' || sub === 'import') {
        if (!targetFile) {
          throw new Error('Usage: session load <file.json> [--reload] [--tab <id>] [--ns <agent>]');
        }
        emitJson(
          await client.loadSessionBundle(targetFile, {
            ...commonTabOpts,
            reload: Boolean(flags.reload),
          }),
          flags,
        );
      } else {
        emitJson(await client.sessionStatus(commonTabOpts), flags);
      }
      break;
    }
    case 'blueprint': {
      const res = await client.blueprint({
        ...commonTabOpts,
        rootSelector: typeof flags.root === 'string' ? flags.root : undefined,
      });
      emitJson(res, flags);
      break;
    }
    case 'query': {
      const selector = args[0] || flags.selector;
      if (!selector) {
        throw new Error('Usage: query "<css-selector>" [--tab <id>] [--ns <agent>] [--react] [--html] [--limit 10]');
      }
      const res = await client.query(String(selector), {
        ...commonTabOpts,
        limit: flags.limit ? Number(flags.limit) : 12,
        includeHtml: Boolean(flags.html),
        includeStyles: flags.styles !== 'false',
        includeReact: Boolean(flags.react),
        reactDepth: flags['react-depth'] ? Number(flags['react-depth']) : 10,
        pierceShadow: Boolean(flags.shadow),
      });
      emitJson(res, flags);
      break;
    }
    case 'sweep': {
      let collectorJs = typeof flags.collect === 'string' ? flags.collect : undefined;
      if (!collectorJs && typeof flags['collect-file'] === 'string') {
        collectorJs = fs.readFileSync(path.resolve(flags['collect-file']), 'utf8');
      }
      const res = await client.sweep({
        ...commonTabOpts,
        scrollerSelector: typeof flags.scroller === 'string' ? flags.scroller : 'auto',
        itemSelector:
          args[0] ||
          (typeof flags.item === 'string' ? flags.item : 'article, [data-virtualized-turn], table'),
        stepRatio: flags['step-ratio'] ? Number(flags['step-ratio']) : 0.72,
        settleMs: flags.settle ? Number(flags.settle) : 180,
        maxSteps: flags['max-steps'] ? Number(flags['max-steps']) : 80,
        keyAttr: typeof flags.key === 'string' ? flags.key : undefined,
        restoreScroll: flags['restore-scroll'] !== 'false',
        collectorJs,
        timeoutMs: flags.timeout ? Number(flags.timeout) : 45000,
      });
      emitJson(res, flags);
      break;
    }
    case 'eval': {
      const fileFlag = typeof flags.file === 'string' ? flags.file : undefined;
      const code = fileFlag ? fs.readFileSync(path.resolve(fileFlag), 'utf8') : args[0];
      if (!code) {
        throw new Error('Usage: eval "<js-expr-or-iife>" [--file <probe.js>] [--body] [--tab <id>] [--ns <agent>]');
      }
      const res = await client.eval(String(code), {
        ...commonTabOpts,
        bodyMode: Boolean(flags.body),
        timeoutMs: flags.timeout ? Number(flags.timeout) : 20000,
      });
      emitJson(res, flags);
      break;
    }
    case 'eval-file': {
      const file = args[0] || (typeof flags.file === 'string' ? flags.file : '');
      if (!file) throw new Error('Usage: eval-file <path-to-js> [--body] [--tab <id>] [--ns <agent>]');
      const code = fs.readFileSync(path.resolve(file), 'utf8');
      const res = await client.eval(code, {
        ...commonTabOpts,
        bodyMode: Boolean(flags.body),
        timeoutMs: flags.timeout ? Number(flags.timeout) : 25000,
      });
      emitJson(res, flags);
      break;
    }
    case 'clipboard': {
      const res = await client.clipboard({
        ...commonTabOpts,
        clear: Boolean(flags.clear),
      });
      emitJson(res, flags);
      break;
    }
    case 'mutations': {
      const res = await client.mutations({
        ...commonTabOpts,
        durationMs: flags.ms ? Number(flags.ms) : 2500,
        rootSelector: typeof flags.root === 'string' ? flags.root : undefined,
        actionJs: typeof flags.action === 'string' ? flags.action : undefined,
      });
      emitJson(res, flags);
      break;
    }
    case 'export-fixture': {
      const outFile = args[0] || (typeof flags.out === 'string' ? flags.out : '');
      const res = await client.exportFixture({
        ...commonTabOpts,
        rootSelector: typeof flags.root === 'string' ? flags.root : undefined,
        inlineCss: flags['inline-css'] !== 'false',
        maxHtmlChars: flags['max-html'] ? Number(flags['max-html']) : 750000,
      });
      if (outFile) {
        const abs = path.resolve(String(outFile));
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        if (abs.toLowerCase().endsWith('.html')) {
          fs.writeFileSync(abs, res.fixture?.htmlSnapshot || '', 'utf8');
        } else {
          fs.writeFileSync(abs, JSON.stringify(res.fixture, null, 2), 'utf8');
        }
        emitJson(
          {
            ok: true,
            savedTo: abs,
            inlinedSheets: res.fixture?.inlinedSheets || 0,
            htmlChars: res.fixture?.htmlSnapshot?.length || 0,
            jsonPayloadsCount: res.fixture?.jsonPayloads?.length || 0,
          },
          {},
        );
      } else {
        emitJson(res, flags);
      }
      break;
    }
    case 'net': {
      const res = await client.netLog({
        ...commonTabOpts,
        filter: typeof flags.filter === 'string' ? flags.filter : args[0] || '',
        includeJson: Boolean(flags.json),
        clear: Boolean(flags.clear),
      });
      emitJson(res, flags);
      break;
    }
    case 'console': {
      const res = await client.consoleLog({
        ...commonTabOpts,
        clear: Boolean(flags.clear),
      });
      emitJson(res, flags);
      break;
    }
    case 'diagnose':
    case 'inject': {
      const file = args[0] || (typeof flags.script === 'string' ? flags.script : '');
      if (!file) {
        throw new Error(
          'Usage: diagnose <script.user.js> (or --script <path>) [--tab <id>] [--ns <agent>] [--id <scriptId>] [--settle 2500] [--pre-scroll <px|selector>]',
        );
      }
      const absPath = path.resolve(file);
      const code = fs.readFileSync(absPath, 'utf8');
      const scriptId = typeof flags.id === 'string' ? flags.id : 'default';
      const preScroll =
        typeof flags['pre-scroll'] === 'string' && flags['pre-scroll'].trim() !== ''
          ? flags['pre-scroll'].trim()
          : undefined;
      const res = await client.diagnoseUserscript(code, {
        ...commonTabOpts,
        scriptId,
        settleMs: flags.settle ? Number(flags.settle) : 2600,
        preScroll,
        persist: Boolean(flags.persist),
        autoTeardown: Boolean(flags['auto-teardown']),
        confirmResult: toBool(flags.confirm, false),
        allowLocalPorts: parsePortList(flags['allow-local-ports']),
      });
      emitJson(res, flags);
      break;
    }
    case 'audit-selectors': {
      const scriptId = typeof flags.id === 'string' ? flags.id : args[0] || 'auto';
      emitJson(await client.auditSelectors({ ...commonTabOpts, scriptId }), flags);
      break;
    }
    case 'layout-diff': {
      const file = args[0] || (typeof flags.script === 'string' ? flags.script : '');
      if (!file) {
        throw new Error(
          'Usage: layout-diff <script.user.js> [--target "table"] [--tab <id>] [--ns <agent>] [--settle 2200] [--pre-scroll <px|selector>]',
        );
      }
      const code = fs.readFileSync(path.resolve(file), 'utf8');
      const scriptId = typeof flags.id === 'string' ? flags.id : 'default';
      const preScroll =
        typeof flags['pre-scroll'] === 'string' && flags['pre-scroll'].trim() !== ''
          ? flags['pre-scroll'].trim()
          : undefined;
      const res = await client.layoutDiff(code, {
        ...commonTabOpts,
        scriptId,
        targetSelector: typeof flags.target === 'string' ? flags.target : 'table',
        limit: flags.limit ? Number(flags.limit) : 20,
        settleMs: flags.settle ? Number(flags.settle) : 2200,
        preScroll,
        confirmResult: toBool(flags.confirm, false),
        allowLocalPorts: parsePortList(flags['allow-local-ports']),
      });
      emitJson(res, flags);
      break;
    }
    case 'menu': {
      const target =
        args[0] !== undefined ? (Number.isNaN(Number(args[0])) ? args[0] : Number(args[0])) : 0;
      const scriptId = typeof flags.id === 'string' ? flags.id : 'auto';
      emitJson(await client.triggerMenuCommand(target, { ...commonTabOpts, scriptId }), flags);
      break;
    }
    case 'teardown':
    case 'cleanup': {
      const scriptId = typeof flags.id === 'string' ? flags.id : 'auto';
      emitJson(await client.teardownUserscript({ ns, tabId, scriptId }), flags);
      break;
    }
    case 'close': {
      const target = args[0] || (flags.all ? 'all' : tabId);
      emitJson(
        await client.close(String(target), {
          ns,
          forceAllNamespaces: Boolean(flags['force-all-ns']),
        }),
        flags,
      );
      break;
    }
    default: {
      process.stdout.write(`Pitroytech WebHarness CLI v${SDK_VERSION} — Quick Reference (see web-harness/INDEX.md):
  Global flags on ALL commands:
    --ns <agent>          Isolate tabs per worker (or set WEB_HARNESS_NS)
    --out <file.json>     Save clean UTF-8 JSON directly to disk & print compact summary
    --pick "a,b.c"        Project specific JSON fields (prevents context overflow)
    --url <fallbackUrl>   Auto-reopen tab seamlessly if daemon restarted

  Commands:
    ping                                               Check daemon status, viewport & open tabs
    knowledge [<domain>]                               Instant offline lookup of verified 2026 selectors & traps
    tabs [--ns <agent>]                                List open Harness tabs & AIO tabs
    discover <domain>                                  Find signed-in thread URLs from AIO history
    open <url> [--tab id] [--ensure] [--auto-wait]     Open or reuse tab (<5ms when --ensure; autoplay unlocked!)
               [--viewport WxH] [--navbar true|false] [--profile auto|isolated|burner:X] [--stealth-passive]
    viewport <WxH> [--tab id]                          Resize WebView dynamically (e.g. 1920x1080, 768x900)
    window --visible true|false [--navbar true|false]  Show Studio window (with top Navigator) or hide off-screen
    nav <back|forward|reload|home|go|hide-nav|show-nav|hide-window> [<url>]
                                                       Navigate history or toggle the top Studio Navigator bar
    a11y [<filter>] [--viewport-only] [--text]         Agent-friendly @e1..@eN interactive semantic snapshot (~90% less tokens)
    act <click|dblclick|hover|type|key|wheel> [<@eN|sel>] [--text "..."] [--key Enter] [--clear] [--submit]
                                                       Hardware-trusted CDP input (isTrusted=true; blocks CAPTCHA/Plan-Lock!)
    screenshot [<out.png>] [--format png|jpeg]         Capture off-screen Canvas / WebGL / page via native CDP
    cdp <Method.name> [--params '{"pierce":true}']     Safe WebView2 CDP call (DOM.getDocument pierce, AXTree, etc.)
    spa-nav <pathOrUrl> [--stale "<sel>"]              Anti-stale SPA pushState navigation (waits for fresh DOM rows)
    media                                              Inspect <audio>/<video>, Widevine EME & MediaSession state
    session <status|save|load> [<file.json>] [--reload] Check persistent profile cookies/storage or save/load session JSON
    blueprint [--tab id]                               Full DOM X-Ray: scroll containers, data-* census, APIs
    sweep [--item "<sel>"] [--scroller auto]           Auto-scroll virtualized lists (TALVT / OverlayScrollbars) & dedupe
    query "<sel>" [--react] [--html] [--shadow]        Inspect elements, styles, shadowedStyleProp & React Fiber
    eval "<expr-or-iife>" [--file f.js] [--body]       CSP-immune async JS (syntax-checked, zero IIFE null trap!)
    eval-file <file.js> [--body]                       Run async JS probe file
    diagnose <script.user.js> [--id sid] [--settle ms] [--pre-scroll <px|sel>]
                                                       Inject in GM_* sandbox + smart selectorAudit & pageErrors
    audit-selectors [--id <scriptId>]                  Re-read latest selectorAudit after dynamic scroll/panel open
    layout-diff <script.user.js> [--target "table"] [--pre-scroll <px|sel>]
                                                       Before/after geometry, typography/box CSS & column-width diff!
    clipboard [--clear]                                Read captured HTML & TSV clipboard writes in headless mode
    menu [indexOrCaption]                              Trigger GM_registerMenuCommand (remembers last scriptId!)
    teardown [--id auto]                               Remove ALL sandbox DOM (even deep inside React), styles & hooks
    export-fixture <out.json|out.html>                 SingleFile-grade snapshot with inlined CSS rules!
    mutations [--ms 2500] [--action "<js>"]            Record live DOM MutationObserver diff
    net [--filter str] [--json] [--clear]              Inspect fetch/XHR/SSE calls & cached JSON payloads
    console [--clear]                                  Read console logs, pageErrors & CSP violations
    close [<tabId> | --all] [--force-all-ns]           Close tab(s) safely within current worker --ns
`);
    }
  }
}

main().catch((err) => {
  // Unified UTF-8 stdout JSON so Windows PowerShell 5.1 never mangles errors into NativeCommandError!
  process.stdout.write(
    JSON.stringify({ ok: false, error: err.message || String(err) }, null, 2) + '\n',
  );
  process.exit(1);
});
