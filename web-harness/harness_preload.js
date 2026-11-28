/* Pitroytech WebHarness In-Page X-Ray, Virtualized Sweep & Userscript Sandbox Runtime (v3.1.0)
 * Lives in standalone `web-harness/harness_preload.js` and embedded into Rust via `include_str!`.
 *
 * v3.1 Upgrades:
 *  - Off-screen rAF resilience: `nextPaintOrTimeout()` prevents `scrollToStable()` from stalling if
 *    an embedding host ever throttles `requestAnimationFrame` on parked/background tabs.
 *  - Below-the-Fold lazy-load support: `preScroll` in `executeCompiledUserscript()` +
 *    `auditSelectors(scriptId)` to re-read `selectorAudit` after scrolling/opening panels.
 *  - Expanded typography & box computed styles + Custom Element `.style` shadowing detector (`shadowedStyleProp`).
 */
(function () {
  'use strict';
  if (window.__PMS_HARNESS__ && window.__PMS_HARNESS__.version === '3.2.1') return;

  const MAX_NET_LOG = 180;
  const MAX_JSON_CACHE = 30;
  const MAX_CONSOLE_LOG = 300;
  const MAX_CSP_LOG = 80;
  const MAX_PAGE_ERRORS = 160;
  const MAX_CLIPBOARD_LOG = 50;

  const netLog = [];
  const jsonCache = [];
  const consoleLog = [];
  const pageErrorLog = [];
  const cspViolations = [];
  const clipboardLog = [];
  const shadowRoots = [];
  const asyncResults = Object.create(null);
  const sandboxes = Object.create(null);
  const gmXhrQueue = [];
  const gmXhrPending = Object.create(null);
  const gmValueListeners = Object.create(null);
  let gmListenerSeq = 0;
  let gmXhrSeq = 0;
  let netSeq = 0;
  let currentSandbox = null;
  let lastSandboxId = null;

  const nowMs = () => Date.now();

  // ─── 0. Native `Function.prototype.toString` Cloaking ───
  const nativeStrings = new WeakMap();
  try {
    const origFnToString = Function.prototype.toString;
    const cloakedToString = function toString() {
      if (typeof this === 'function' && nativeStrings.has(this)) {
        return nativeStrings.get(this);
      }
      return origFnToString.call(this);
    };
    nativeStrings.set(cloakedToString, origFnToString.call(origFnToString));
    Function.prototype.toString = cloakedToString;
  } catch (_) {}

  function maskAsNative(wrapped, orig, fallbackName) {
    try {
      const label =
        orig && typeof orig === 'function'
          ? Function.prototype.toString.call(orig)
          : `function ${fallbackName || ''}() { [native code] }`;
      nativeStrings.set(wrapped, label);
    } catch (_) {}
    return wrapped;
  }

  function safeStr(val, maxLen = 400) {
    try {
      if (val === null || val === undefined) return '';
      const s = typeof val === 'string' ? val : JSON.stringify(val);
      return s.length > maxLen ? s.slice(0, maxLen) + '…' : s;
    } catch (_) {
      try {
        const s = String(val);
        return s.length > maxLen ? s.slice(0, maxLen) + '…' : s;
      } catch (__) {
        return '[unserializable]';
      }
    }
  }

  function fnv1aHash(str) {
    let h = 0x811c9dc5;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
  }

  function isBenignBrowserNotice(text) {
    return /ResizeObserver loop (completed with undelivered notifications|limit exceeded)/i.test(
      String(text || ''),
    );
  }

  function findSandboxFromStack(textOrStack) {
    if (currentSandbox && !currentSandbox.disposed) return currentSandbox;
    const s = String(textOrStack || '');
    const m = s.match(/pms-userscript-([A-Za-z0-9_-]+)\.user\.js/);
    if (m && m[1] && sandboxes[m[1]] && !sandboxes[m[1]].disposed) {
      return sandboxes[m[1]];
    }
    return null;
  }

  function resolveSandboxId(requestedId) {
    const req = String(requestedId || '').trim();
    if (req && req !== 'auto' && sandboxes[req]) return req;
    if ((!req || req === 'default' || req === 'auto') && lastSandboxId && sandboxes[lastSandboxId]) {
      return lastSandboxId;
    }
    const keys = Object.keys(sandboxes);
    if ((!req || req === 'default' || req === 'auto') && keys.length === 1) {
      return keys[0];
    }
    return req || 'default';
  }

  function pushPageError(kind, text, stack = '', sb = null) {
    const entry = {
      at: nowMs(),
      kind,
      text: String(text || '').slice(0, 1000),
      stack: String(stack || '').slice(0, 1200),
      sandboxId: sb ? sb.id : null,
      benignBrowserNotice: isBenignBrowserNotice(text),
    };
    pageErrorLog.push(entry);
    if (pageErrorLog.length > MAX_PAGE_ERRORS) pageErrorLog.shift();
    return entry;
  }

  // ─── 0b. Detached media tracker ───
  // Spotify (and other EME players) play through an <audio>/<video> created in JS and never
  // appended to the document, so `querySelectorAll('audio, video')` cannot see it. Remember every
  // element that calls play() (WeakRef, max 16) so readMediaState() can report it.
  const playedMediaRefs = [];
  try {
    const mediaProto = window.HTMLMediaElement && HTMLMediaElement.prototype;
    const origPlay = mediaProto && mediaProto.play;
    if (typeof origPlay === 'function') {
      mediaProto.play = maskAsNative(
        function play() {
          try {
            const known = playedMediaRefs.some((r) => r.deref() === this);
            if (!known && typeof WeakRef === 'function') {
              playedMediaRefs.push(new WeakRef(this));
              if (playedMediaRefs.length > 16) playedMediaRefs.shift();
            }
          } catch (_) {}
          return origPlay.apply(this, arguments);
        },
        origPlay,
        'play',
      );
    }
  } catch (_) {}

  // ─── 1. Shadow DOM Hook (captures both `open` and `closed` ShadowRoots) ───
  try {
    const origAttachShadow = Element.prototype.attachShadow;
    if (typeof origAttachShadow === 'function') {
      Element.prototype.attachShadow = maskAsNative(
        function attachShadow(init) {
          const root = origAttachShadow.call(this, init);
          try {
            shadowRoots.push({
              host: this,
              root,
              mode: (init && init.mode) || 'open',
              sandboxId: currentSandbox ? currentSandbox.id : null,
              at: nowMs(),
            });
            if (shadowRoots.length > 250) shadowRoots.shift();
          } catch (_) {}
          return root;
        },
        origAttachShadow,
        'attachShadow',
      );
    }
  } catch (_) {}

  // ─── 2. Console, Page Error Baseline & CSP Violation Tap ───
  function pushConsole(level, args, sandboxOverride) {
    const text = Array.from(args)
      .map((a) => {
        if (typeof a === 'string') return a;
        if (a instanceof Error) return `${a.name}: ${a.message}\n${a.stack || ''}`;
        return safeStr(a, 500);
      })
      .join(' ')
      .replace(/%c/g, '');
    const sb = sandboxOverride || findSandboxFromStack(text);
    const entry = {
      at: nowMs(),
      level,
      text: text.slice(0, 1200),
      sandboxId: sb ? sb.id : null,
    };
    consoleLog.push(entry);
    if (consoleLog.length > MAX_CONSOLE_LOG) consoleLog.shift();
    if (sb) sb.logs.push(entry);
    if (level === 'error' && !sb) {
      pushPageError('console.error', text, '', null);
    }
  }

  ['log', 'warn', 'error'].forEach((lvl) => {
    try {
      const orig = console[lvl];
      if (typeof orig !== 'function') return;
      const bound = orig.bind(console);
      console[lvl] = maskAsNative(
        function (...args) {
          try {
            pushConsole(lvl, args, currentSandbox);
          } catch (_) {}
          return bound(...args);
        },
        orig,
        lvl,
      );
    } catch (_) {}
  });

  window.addEventListener('error', (ev) => {
    const stack = ev.error && ev.error.stack ? String(ev.error.stack).slice(0, 1500) : '';
    const loc = `${ev.filename || ''}:${ev.lineno || 0}:${ev.colno || 0}`;
    const fullMsg = `${ev.message || 'Error'} @ ${loc}`;
    const sb = findSandboxFromStack(`${loc}\n${stack}`);
    const entry = {
      at: nowMs(),
      level: 'uncaught-error',
      text: fullMsg,
      stack,
      sandboxId: sb ? sb.id : null,
      benignBrowserNotice: isBenignBrowserNotice(ev.message),
    };
    consoleLog.push(entry);
    if (consoleLog.length > MAX_CONSOLE_LOG) consoleLog.shift();
    if (sb) {
      sb.errors.push(entry);
    } else {
      pushPageError('window.error', fullMsg, stack, null);
    }
  });

  window.addEventListener('unhandledrejection', (ev) => {
    const r = ev.reason;
    const stack = r instanceof Error && r.stack ? String(r.stack).slice(0, 1500) : '';
    const msg = r instanceof Error ? `${r.name}: ${r.message}` : safeStr(r, 800);
    const sb = findSandboxFromStack(`${msg}\n${stack}`);
    const entry = {
      at: nowMs(),
      level: 'unhandled-rejection',
      text: msg,
      stack,
      sandboxId: sb ? sb.id : null,
      benignBrowserNotice: isBenignBrowserNotice(msg),
    };
    consoleLog.push(entry);
    if (consoleLog.length > MAX_CONSOLE_LOG) consoleLog.shift();
    if (sb) {
      sb.errors.push(entry);
    } else {
      pushPageError('unhandledrejection', msg, stack, null);
    }
  });

  document.addEventListener('securitypolicyviolation', (ev) => {
    const sb = findSandboxFromStack(ev.sourceFile || '');
    const entry = {
      at: nowMs(),
      directive: ev.violatedDirective || ev.effectiveDirective || '',
      blockedURI: ev.blockedURI || '',
      sourceFile: ev.sourceFile || '',
      lineNumber: ev.lineNumber || 0,
      sandboxId: sb ? sb.id : null,
    };
    cspViolations.push(entry);
    if (cspViolations.length > MAX_CSP_LOG) cspViolations.shift();
    if (sb) sb.cspViolations.push(entry);
  });

  // ─── 3. 4-Path Headless Clipboard Interceptor (`write`, `writeText`, `execCommand`, `GM_setClipboard`) ───
  function pushClipboardRecord(rec) {
    const sb = rec.sandboxId ? sandboxes[rec.sandboxId] : findSandboxFromStack(new Error().stack || '');
    const full = {
      at: nowMs(),
      method: rec.method,
      types: rec.types || [],
      textPlain: String(rec.textPlain || ''),
      textHtml: String(rec.textHtml || ''),
      textPlainChars: String(rec.textPlain || '').length,
      textHtmlChars: String(rec.textHtml || '').length,
      sandboxId: sb ? sb.id : rec.sandboxId || null,
    };
    clipboardLog.push(full);
    if (clipboardLog.length > MAX_CLIPBOARD_LOG) clipboardLog.shift();
    if (sb && !sb.disposed) {
      sb.clipboardWrites.push(full);
      sb.clipboardLast = full.textPlain || full.textHtml;
    }
    return full;
  }

  try {
    const clipProto =
      (typeof Clipboard !== 'undefined' && Clipboard.prototype) ||
      (navigator.clipboard && Object.getPrototypeOf(navigator.clipboard));
    if (clipProto) {
      const origWrite = clipProto.write;
      const origWriteText = clipProto.writeText;

      if (typeof origWrite === 'function') {
        clipProto.write = maskAsNative(
          async function write(items) {
            const sb = currentSandbox || findSandboxFromStack(new Error().stack || '');
            const typesSet = new Set();
            let textPlain = '';
            let textHtml = '';
            try {
              const arr = Array.from(items || []);
              for (const item of arr) {
                const itemTypes = Array.isArray(item.types) ? item.types : [];
                for (const mime of itemTypes) {
                  typesSet.add(mime);
                  const blob = await item.getType(mime);
                  const str = blob && typeof blob.text === 'function' ? await blob.text() : '';
                  if (mime === 'text/plain') textPlain = str;
                  else if (mime === 'text/html') textHtml = str;
                }
              }
            } catch (_) {}
            pushClipboardRecord({
              method: 'clipboard.write',
              types: Array.from(typesSet),
              textPlain,
              textHtml,
              sandboxId: sb ? sb.id : null,
            });
            // Resolve cleanly in headless off-screen WebView2 without throwing NotAllowedError
            // and without clobbering the user's real OS clipboard!
            return undefined;
          },
          origWrite,
          'write',
        );
      }

      if (typeof origWriteText === 'function') {
        clipProto.writeText = maskAsNative(
          async function writeText(text) {
            const sb = currentSandbox || findSandboxFromStack(new Error().stack || '');
            pushClipboardRecord({
              method: 'clipboard.writeText',
              types: ['text/plain'],
              textPlain: String(text ?? ''),
              textHtml: '',
              sandboxId: sb ? sb.id : null,
            });
            return undefined;
          },
          origWriteText,
          'writeText',
        );
      }
    }
  } catch (_) {}

  try {
    const origExecCommand = Document.prototype.execCommand;
    if (typeof origExecCommand === 'function') {
      Document.prototype.execCommand = maskAsNative(
        function execCommand(commandId, showUI, value) {
          if (String(commandId || '').toLowerCase() === 'copy') {
            const sb = currentSandbox || findSandboxFromStack(new Error().stack || '');
            const bag = Object.create(null);
            try {
              const fakeData = {
                setData(mime, val) {
                  bag[String(mime).toLowerCase()] = String(val ?? '');
                },
                getData(mime) {
                  return bag[String(mime).toLowerCase()] || '';
                },
              };
              const ev = new Event('copy', { bubbles: true, cancelable: true });
              Object.defineProperty(ev, 'clipboardData', { value: fakeData });
              (document.activeElement || document).dispatchEvent(ev);
            } catch (_) {}
            const selText = window.getSelection ? String(window.getSelection() || '') : '';
            const textPlain = bag['text/plain'] || selText;
            const textHtml = bag['text/html'] || '';
            const types = Object.keys(bag);
            if (!types.length && textPlain) types.push('text/plain');
            pushClipboardRecord({
              method: 'execCommand:copy',
              types,
              textPlain,
              textHtml,
              sandboxId: sb ? sb.id : null,
            });
            return true;
          }
          return origExecCommand.call(this, commandId, showUI, value);
        },
        origExecCommand,
        'execCommand',
      );
    }
  } catch (_) {}

  // ─── 4. Frontend <-> Backend Network Tap (`fetch` & `XMLHttpRequest`, including SSE) ───
  function recordNetEntry(entry) {
    netLog.push(entry);
    if (netLog.length > MAX_NET_LOG) netLog.shift();
  }

  function recordJsonPayload(url, method, status, parsed) {
    const existingIdx = jsonCache.findIndex((x) => x.url === url && x.method === method);
    if (existingIdx >= 0) jsonCache.splice(existingIdx, 1);
    jsonCache.push({
      at: nowMs(),
      url,
      method,
      status,
      topKeys: parsed && typeof parsed === 'object' ? Object.keys(parsed).slice(0, 40) : [],
      data: parsed,
    });
    if (jsonCache.length > MAX_JSON_CACHE) jsonCache.shift();
  }

  try {
    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      const boundFetch = origFetch.bind(window);
      window.fetch = maskAsNative(
        async function fetch(input, init) {
          const id = ++netSeq;
          const started = nowMs();
          const url =
            typeof input === 'string'
              ? input
              : input && typeof input.url === 'string'
                ? input.url
                : String(input);
          const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
          let reqPreview = '';
          try {
            if (init && typeof init.body === 'string') {
              reqPreview = init.body.slice(0, 600);
            }
          } catch (_) {}

          try {
            const resp = await boundFetch(input, init);
            const ct = (resp.headers && resp.headers.get('content-type')) || '';
            const isSse = /event-stream/i.test(ct);
            const entry = {
              id,
              kind: isSse ? 'fetch-sse' : 'fetch',
              method,
              url: url.slice(0, 600),
              status: resp.status,
              ok: resp.ok,
              contentType: ct,
              durationMs: nowMs() - started,
              reqPreview,
              resPreview: isSse ? '[SSE Stream]' : '',
              at: started,
            };
            recordNetEntry(entry);

            if (isSse && resp.body) {
              try {
                const clone = resp.clone();
                const reader = clone.body.getReader();
                const dec = new TextDecoder();
                let acc = '';
                (async () => {
                  try {
                    for (let i = 0; i < 6 && acc.length < 1600; i++) {
                      const { value, done } = await reader.read();
                      if (done) break;
                      if (value) acc += dec.decode(value, { stream: true });
                    }
                    entry.resPreview = acc.slice(0, 1200);
                    await reader.cancel().catch(() => {});
                  } catch (_) {}
                })();
              } catch (_) {}
            } else if (/json|text|javascript|xml/i.test(ct)) {
              try {
                const clone = resp.clone();
                clone
                  .text()
                  .then((txt) => {
                    entry.resPreview = txt.slice(0, 900);
                    if (/json/i.test(ct) && txt.length <= 1_500_000) {
                      try {
                        recordJsonPayload(url, method, resp.status, JSON.parse(txt));
                      } catch (_) {}
                    }
                  })
                  .catch(() => {});
              } catch (_) {}
            }
            return resp;
          } catch (err) {
            recordNetEntry({
              id,
              kind: 'fetch',
              method,
              url: url.slice(0, 600),
              status: 0,
              ok: false,
              contentType: '',
              durationMs: nowMs() - started,
              reqPreview,
              resPreview: `ERROR: ${safeStr(err, 300)}`,
              at: started,
            });
            throw err;
          }
        },
        origFetch,
        'fetch',
      );
    }
  } catch (_) {}

  try {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = maskAsNative(
      function open(method, url, ...rest) {
        this.__pmsMeta = {
          method: String(method || 'GET').toUpperCase(),
          url: String(url || ''),
          started: 0,
          reqPreview: '',
        };
        return origOpen.call(this, method, url, ...rest);
      },
      origOpen,
      'open',
    );
    XMLHttpRequest.prototype.send = maskAsNative(
      function send(body) {
        if (this.__pmsMeta) {
          this.__pmsMeta.started = nowMs();
          if (typeof body === 'string') this.__pmsMeta.reqPreview = body.slice(0, 500);
          this.addEventListener('loadend', () => {
            try {
              const m = this.__pmsMeta;
              const ct = this.getResponseHeader('content-type') || '';
              let resPreview = '';
              if (!this.responseType || this.responseType === 'text') {
                resPreview = String(this.responseText || '').slice(0, 900);
                if (/json/i.test(ct) && this.responseText && this.responseText.length <= 1_500_000) {
                  try {
                    recordJsonPayload(m.url, m.method, this.status, JSON.parse(this.responseText));
                  } catch (_) {}
                }
              } else if (this.responseType === 'json' && this.response) {
                resPreview = safeStr(this.response, 900);
                recordJsonPayload(m.url, m.method, this.status, this.response);
              }
              recordNetEntry({
                id: ++netSeq,
                kind: 'xhr',
                method: m.method,
                url: m.url.slice(0, 600),
                status: this.status,
                ok: this.status >= 200 && this.status < 400,
                contentType: ct,
                durationMs: nowMs() - m.started,
                reqPreview: m.reqPreview,
                resPreview,
                at: m.started,
              });
            } catch (_) {}
          });
        }
        return origSend.call(this, body);
      },
      origSend,
      'send',
    );
  } catch (_) {}

  // ─── 5. Permanent Zero-Overhead Sandbox Instrumentation & Deep DOM Ownership Hooks ───
  const origDocQS = Document.prototype.querySelector;
  const origDocQSA = Document.prototype.querySelectorAll;
  const origDocGEBI = Document.prototype.getElementById;
  const origCreateElement = Document.prototype.createElement;
  const origCreateElementNS = Document.prototype.createElementNS;
  const origElQS = Element.prototype.querySelector;
  const origElQSA = Element.prototype.querySelectorAll;
  const origSetAttr = Element.prototype.setAttribute;
  const origAppendChild = Node.prototype.appendChild;
  const origInsertBefore = Node.prototype.insertBefore;
  const origAddEL = EventTarget.prototype.addEventListener;
  const origRemoveEL = EventTarget.prototype.removeEventListener;
  const origInsertAdjHTML = Element.prototype.insertAdjacentHTML;
  const innerHtmlDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');

  const nodeOwnerMap = new WeakMap();

  function registerOwnedElement(sb, el) {
    if (!sb || sb.disposed || !el || el.nodeType !== 1) return;
    if (nodeOwnerMap.get(el) === sb) return;
    nodeOwnerMap.set(el, sb);
    if (sb.createdRefs.length < 2500) {
      sb.createdRefs.push(typeof WeakRef === 'function' ? new WeakRef(el) : { deref: () => el });
    }
  }

  function recordSelectorHit(sb, method, sel, count, sampleEl) {
    if (!sb || sb.disposed || typeof sel !== 'string') return;
    const key = `${method}::${sel}`;
    let rec = sb.selectorMap.get(key);
    if (!rec) {
      rec = {
        method,
        selector: sel,
        calls: 0,
        maxMatches: 0,
        lastMatches: 0,
        sampleTag: '',
      };
      sb.selectorMap.set(key, rec);
    }
    rec.calls += 1;
    rec.lastMatches = count;
    if (count > rec.maxMatches) rec.maxMatches = count;
    if (sampleEl && !rec.sampleTag && sampleEl.tagName) {
      const id = sampleEl.id ? `#${sampleEl.id}` : '';
      const dt = sampleEl.getAttribute && sampleEl.getAttribute('data-testid');
      rec.sampleTag = `${sampleEl.tagName.toLowerCase()}${id}${dt ? `[data-testid="${dt}"]` : ''}`;
    }
  }

  function trackInsertedNode(sb, parent, node) {
    if (!sb || sb.disposed || !node || node.nodeType !== 1) return;
    registerOwnedElement(sb, node);
    if (parent === document.head || parent === document.body || parent === document.documentElement) {
      if (!sb.injectedNodes.includes(node)) {
        sb.injectedNodes.push(node);
      }
    } else if (!sb.mutatedNodes.includes(node)) {
      sb.mutatedNodes.push(node);
      if (sb.mutatedNodes.length > 300) sb.mutatedNodes.shift();
    }
  }

  function noteCompatHazard(sb, code, detail) {
    if (!sb || sb.disposed) return;
    const key = `${code}::${detail}`;
    if (sb.compatSet.has(key)) return;
    sb.compatSet.add(key);
    sb.compatWarnings.push({ code, detail });
  }

  Document.prototype.createElement = maskAsNative(
    function createElement(tagName, options) {
      const el = origCreateElement.call(this, tagName, options);
      if (currentSandbox) registerOwnedElement(currentSandbox, el);
      return el;
    },
    origCreateElement,
    'createElement',
  );

  Document.prototype.createElementNS = maskAsNative(
    function createElementNS(ns, qualifiedName, options) {
      const el = origCreateElementNS.call(this, ns, qualifiedName, options);
      if (currentSandbox) registerOwnedElement(currentSandbox, el);
      return el;
    },
    origCreateElementNS,
    'createElementNS',
  );

  Element.prototype.setAttribute = maskAsNative(
    function setAttribute(name, value) {
      if (currentSandbox && !currentSandbox.disposed) {
        const n = String(name || '').toLowerCase();
        if (n === 'id' && value) currentSandbox.ownedIds.add(String(value));
        else if (n.startsWith('data-')) currentSandbox.ownedDataAttrs.add(n);
      }
      return origSetAttr.call(this, name, value);
    },
    origSetAttr,
    'setAttribute',
  );

  Document.prototype.querySelector = maskAsNative(
    function querySelector(sel) {
      const res = origDocQS.call(this, sel);
      if (currentSandbox) recordSelectorHit(currentSandbox, 'document.querySelector', String(sel), res ? 1 : 0, res);
      return res;
    },
    origDocQS,
    'querySelector',
  );

  Document.prototype.querySelectorAll = maskAsNative(
    function querySelectorAll(sel) {
      const res = origDocQSA.call(this, sel);
      if (currentSandbox) {
        recordSelectorHit(
          currentSandbox,
          'document.querySelectorAll',
          String(sel),
          res ? res.length : 0,
          res && res[0],
        );
      }
      return res;
    },
    origDocQSA,
    'querySelectorAll',
  );

  Document.prototype.getElementById = maskAsNative(
    function getElementById(id) {
      const res = origDocGEBI.call(this, id);
      if (currentSandbox) recordSelectorHit(currentSandbox, 'document.getElementById', `#${id}`, res ? 1 : 0, res);
      return res;
    },
    origDocGEBI,
    'getElementById',
  );

  Element.prototype.querySelector = maskAsNative(
    function querySelector(sel) {
      const res = origElQS.call(this, sel);
      if (currentSandbox) recordSelectorHit(currentSandbox, 'el.querySelector', String(sel), res ? 1 : 0, res);
      return res;
    },
    origElQS,
    'querySelector',
  );

  Element.prototype.querySelectorAll = maskAsNative(
    function querySelectorAll(sel) {
      const res = origElQSA.call(this, sel);
      if (currentSandbox) {
        recordSelectorHit(currentSandbox, 'el.querySelectorAll', String(sel), res ? res.length : 0, res && res[0]);
      }
      return res;
    },
    origElQSA,
    'querySelectorAll',
  );

  Node.prototype.appendChild = maskAsNative(
    function appendChild(child) {
      const res = origAppendChild.call(this, child);
      if (currentSandbox) trackInsertedNode(currentSandbox, this, child);
      return res;
    },
    origAppendChild,
    'appendChild',
  );

  Node.prototype.insertBefore = maskAsNative(
    function insertBefore(child, ref) {
      const res = origInsertBefore.call(this, child, ref);
      if (currentSandbox) trackInsertedNode(currentSandbox, this, child);
      return res;
    },
    origInsertBefore,
    'insertBefore',
  );

  EventTarget.prototype.addEventListener = maskAsNative(
    function addEventListener(type, listener, options) {
      const sb = currentSandbox;
      if (sb && !sb.disposed && typeof listener === 'function') {
        const existing = sb.listeners.find(
          (l) => l.target === this && l.type === type && l.orig === listener,
        );
        if (existing) {
          return origAddEL.call(this, type, existing.wrapped, options);
        }
        const wrapped = function (...args) {
          return runInSandboxContext(sb, listener, this, args);
        };
        sb.listeners.push({ target: this, type, orig: listener, wrapped, options });
        return origAddEL.call(this, type, wrapped, options);
      }
      return origAddEL.call(this, type, listener, options);
    },
    origAddEL,
    'addEventListener',
  );

  EventTarget.prototype.removeEventListener = maskAsNative(
    function removeEventListener(type, listener, options) {
      const sb = currentSandbox;
      if (sb && typeof listener === 'function') {
        const idx = sb.listeners.findIndex(
          (l) => l.target === this && l.type === type && l.orig === listener,
        );
        if (idx >= 0) {
          const rec = sb.listeners.splice(idx, 1)[0];
          return origRemoveEL.call(this, type, rec.wrapped, options);
        }
      }
      return origRemoveEL.call(this, type, listener, options);
    },
    origRemoveEL,
    'removeEventListener',
  );

  if (innerHtmlDesc && typeof innerHtmlDesc.set === 'function') {
    try {
      Object.defineProperty(Element.prototype, 'innerHTML', {
        configurable: true,
        enumerable: innerHtmlDesc.enumerable,
        get: innerHtmlDesc.get,
        set: maskAsNative(
          function setInnerHTML(val) {
            if (currentSandbox && typeof val === 'string' && val.trim().length > 0) {
              noteCompatHazard(
                currentSandbox,
                'RAW_INNER_HTML',
                `Direct string assignment to <${this.tagName.toLowerCase()}>.innerHTML breaks on TrustedTypes sites (e.g. YouTube/Google Workspace). Prefer DOM createElement or a TrustedTypes policy helper.`,
              );
            }
            return innerHtmlDesc.set.call(this, val);
          },
          innerHtmlDesc.set,
          'set innerHTML',
        ),
      });
    } catch (_) {}
  }

  if (typeof origInsertAdjHTML === 'function') {
    Element.prototype.insertAdjacentHTML = maskAsNative(
      function insertAdjacentHTML(position, text) {
        if (currentSandbox && typeof text === 'string' && text.trim().length > 0) {
          noteCompatHazard(
            currentSandbox,
            'RAW_INSERT_ADJACENT_HTML',
            'insertAdjacentHTML with raw string breaks on TrustedTypes-enforced pages.',
          );
        }
        return origInsertAdjHTML.call(this, position, text);
      },
      origInsertAdjHTML,
      'insertAdjacentHTML',
    );
  }

  function runInSandboxContext(sb, fn, thisArg, args) {
    if (!sb || sb.disposed) return undefined;
    const prev = currentSandbox;
    currentSandbox = sb;
    try {
      return fn.apply(thisArg, args);
    } catch (err) {
      sb.errors.push({
        at: nowMs(),
        level: 'callback-exception',
        text: err instanceof Error ? `${err.name}: ${err.message}` : safeStr(err, 600),
        stack: err instanceof Error && err.stack ? String(err.stack).slice(0, 1500) : '',
      });
      throw err;
    } finally {
      currentSandbox = prev;
    }
  }

  // ─── 6. Selector, Visibility & React Fiber X-Ray Helpers ───
  function canonicalSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    const tag = el.tagName.toLowerCase();
    if (el.id && !/\d{6,}/.test(el.id)) {
      return `${tag}#${CSS.escape(el.id)}`;
    }
    const testId = el.getAttribute('data-testid');
    if (testId) return `${tag}[data-testid="${testId.replace(/"/g, '\\"')}"]`;
    const dComp = el.getAttribute('data-d-component');
    if (dComp) return `${tag}[data-d-component="${dComp.replace(/"/g, '\\"')}"]`;
    if (el.hasAttribute('data-markdown-table')) return `${tag}[data-markdown-table]`;
    const unitKey = el.getAttribute('data-chatgpt-search-unit-key');
    if (unitKey) return `${tag}[data-chatgpt-search-unit-key]`;
    const authorRole = el.getAttribute('data-message-author-role');
    if (authorRole) return `${tag}[data-message-author-role="${authorRole}"]`;
    if (el.hasAttribute('data-message-id')) return `${tag}[data-message-id]`;
    if (el.hasAttribute('data-turn')) return `${tag}[data-turn="${el.getAttribute('data-turn')}"]`;
    const role = el.getAttribute('role');
    if (role) return `${tag}[role="${role}"]`;
    const aria = el.getAttribute('aria-label');
    if (aria && aria.length <= 42) return `${tag}[aria-label="${aria.replace(/"/g, '\\"')}"]`;
    const classes = Array.from(el.classList || [])
      .filter((c) => c && c.length <= 32 && !/[:[\]/]/.test(c))
      .slice(0, 2);
    return classes.length ? `${tag}.${classes.map((c) => CSS.escape(c)).join('.')}` : tag;
  }

  function checkVisibility(el) {
    if (!el || !document.contains(el)) {
      return { visible: false, reason: 'detached', occluded: false, occludedBy: null };
    }
    const cs = window.getComputedStyle(el);
    if (cs.display === 'none') return { visible: false, reason: 'display-none', occluded: false, occludedBy: null };
    if (cs.visibility === 'hidden' || cs.visibility === 'collapse') {
      return { visible: false, reason: 'visibility-hidden', occluded: false, occludedBy: null };
    }
    if (parseFloat(cs.opacity || '1') <= 0.01) {
      return { visible: false, reason: 'opacity-0', occluded: false, occludedBy: null };
    }
    const r = el.getBoundingClientRect();
    if (r.width <= 0.5 || r.height <= 0.5) {
      return { visible: false, reason: 'zero-rect', occluded: false, occludedBy: null };
    }

    let occluded = false;
    let occludedBy = null;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    if (cx >= 0 && cy >= 0 && cx <= window.innerWidth && cy <= window.innerHeight) {
      try {
        const topEl = document.elementFromPoint(cx, cy);
        if (topEl && topEl !== el && !el.contains(topEl) && !topEl.contains(el)) {
          occluded = true;
          occludedBy = canonicalSelector(topEl);
        }
      } catch (_) {}
    }
    return { visible: true, reason: 'visible', occluded, occludedBy };
  }

  function findScrollParentElement(el) {
    let cur = el ? el.parentElement : null;
    let depth = 0;
    while (cur && cur !== document.body && depth < 25) {
      if (cur.hasAttribute && cur.hasAttribute('data-overlayscrollbars-viewport') && cur.scrollHeight > cur.clientHeight + 4) {
        return cur;
      }
      const cs = window.getComputedStyle(cur);
      if (/(auto|scroll|overlay)/.test(cs.overflowY) && cur.scrollHeight > cur.clientHeight + 8) {
        return cur;
      }
      cur = cur.parentElement;
      depth++;
    }
    return document.scrollingElement || document.documentElement;
  }

  function findScrollParent(el) {
    const sp = findScrollParentElement(el);
    return sp ? canonicalSelector(sp) || 'html' : 'html';
  }

  function detectPrimaryScrollContainer(scrollerSelector) {
    if (scrollerSelector && scrollerSelector !== 'auto') {
      const explicit = origDocQS.call(document, scrollerSelector);
      if (explicit) return explicit;
    }
    const osViewports = origDocQSA.call(document, '[data-overlayscrollbars-viewport]');
    let bestOs = null;
    let bestOsScore = 0;
    for (let i = 0; i < osViewports.length; i++) {
      const vp = osViewports[i];
      if (vp.scrollHeight > vp.clientHeight + 16 && vp.clientWidth >= 200) {
        const sc = vp.scrollHeight * vp.clientWidth;
        if (sc > bestOsScore) {
          bestOs = vp;
          bestOsScore = sc;
        }
      }
    }
    if (bestOs) return bestOs;

    let best = document.scrollingElement || document.documentElement;
    let bestScore =
      best && best.scrollHeight > best.clientHeight + 16 ? best.scrollHeight * best.clientWidth : 0;
    const all = origDocQSA.call(document, '*');
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (el.scrollHeight <= el.clientHeight + 16 || el.clientHeight < 80 || el.clientWidth < 160) continue;
      const cs = window.getComputedStyle(el);
      if (!/(auto|scroll|overlay)/.test(cs.overflowY)) continue;
      const score = el.scrollHeight * el.clientWidth;
      if (score > bestScore) {
        best = el;
        bestScore = score;
      }
    }
    return best || document.documentElement;
  }

  function serializeSafeValue(val, depth = 0, seen = new WeakSet()) {
    if (val === null || val === undefined) return val;
    const t = typeof val;
    if (t === 'boolean' || t === 'number') return val;
    if (t === 'string') return val.length > 260 ? val.slice(0, 260) + '…' : val;
    if (t === 'function') return `[Function ${val.name || 'anon'}]`;
    if (t !== 'object') return String(val);
    if (val instanceof Date) return val.toISOString();
    if (val instanceof Node) return `[DOMNode ${canonicalSelector(val) || val.nodeName}]`;
    if (val.$$typeof) return '[ReactElement]';
    if (seen.has(val)) return '[Circular]';
    if (depth >= 3) {
      if (Array.isArray(val)) return `[Array(${val.length})]`;
      return `{${Object.keys(val).slice(0, 8).join(', ')}}`;
    }
    seen.add(val);
    if (Array.isArray(val)) {
      return val.slice(0, 6).map((item) => serializeSafeValue(item, depth + 1, seen));
    }
    const out = {};
    const keys = Object.keys(val).slice(0, 18);
    for (const k of keys) {
      if (k === 'children' && val[k] && typeof val[k] === 'object') {
        out[k] = Array.isArray(val[k]) ? `[ReactChildren(${val[k].length})]` : '[ReactChild]';
        continue;
      }
      try {
        out[k] = serializeSafeValue(val[k], depth + 1, seen);
      } catch (_) {
        out[k] = '[GetterError]';
      }
    }
    return out;
  }

  function inspectReactOnElement(el, maxAncestors = 10) {
    if (!el) return null;
    const keys = Object.keys(el);
    const fiberKey = keys.find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    const propsKey = keys.find((k) => k.startsWith('__reactProps$'));
    if (!fiberKey && !propsKey) return null;

    const chain = [];
    let fiber = fiberKey ? el[fiberKey] : null;
    let depth = 0;
    while (fiber && depth < maxAncestors) {
      const type = fiber.elementType || fiber.type;
      let name = '';
      if (typeof type === 'string') name = type;
      else if (typeof type === 'function') name = type.displayName || type.name || 'AnonymousFn';
      else if (type && typeof type === 'object') {
        name =
          type.displayName ||
          (type.render && (type.render.displayName || type.render.name)) ||
          'MemoOrForwardRef';
      }
      const mp = fiber.memoizedProps;
      const propKeys = mp && typeof mp === 'object' ? Object.keys(mp).slice(0, 25) : [];
      if (typeof type !== 'string' || propKeys.some((k) => !['className', 'children', 'style'].includes(k))) {
        chain.push({
          depth,
          component: name || 'Unknown',
          key: fiber.key || null,
          propKeys,
          propsPreview: mp && typeof mp === 'object' ? serializeSafeValue(mp, 0) : null,
        });
      }
      fiber = fiber.return;
      depth++;
    }
    return {
      fiberKey: fiberKey || null,
      directPropKeys: propsKey && el[propsKey] ? Object.keys(el[propsKey]).slice(0, 25) : [],
      chain,
    };
  }

  // ─── 7. Full Page Architecture Blueprint (`captureBlueprint`) ───
  function captureBlueprint(opts = {}) {
    const root =
      (opts.rootSelector && origDocQS.call(document, opts.rootSelector)) || document.body || document.documentElement;
    if (!root) return { error: 'No root element yet' };

    const frameworks = [];
    const sampleAll = origDocQSA.call(document, '*');
    let hasReact = false;
    for (let i = 0; i < Math.min(sampleAll.length, 160); i++) {
      const ks = Object.keys(sampleAll[i]);
      if (ks.some((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactContainer$'))) {
        hasReact = true;
        break;
      }
    }
    if (hasReact) frameworks.push('React');
    if (window.__NEXT_DATA__ || window.__next_f) frameworks.push('Next.js');
    if (window.__NUXT__ || origDocQS.call(document, '[data-v-app]')) frameworks.push('Vue/Nuxt');
    if (window.trustedTypes && window.trustedTypes.defaultPolicy !== undefined) {
      frameworks.push('TrustedTypes-Capable');
    }

    const scrollContainers = [];
    const docEl = document.scrollingElement || document.documentElement;
    if (docEl && docEl.scrollHeight > docEl.clientHeight + 16) {
      scrollContainers.push({
        selector: canonicalSelector(docEl) || 'html',
        tag: docEl.tagName.toLowerCase(),
        id: docEl.id || '',
        clientWidth: docEl.clientWidth,
        clientHeight: docEl.clientHeight,
        scrollHeight: docEl.scrollHeight,
        scrollTop: Math.round(docEl.scrollTop),
        overflowY: window.getComputedStyle(docEl).overflowY,
      });
    }
    for (let i = 0; i < sampleAll.length; i++) {
      const el = sampleAll[i];
      if (el.scrollHeight <= el.clientHeight + 16 || el.clientHeight < 60) continue;
      const cs = window.getComputedStyle(el);
      if (!/(auto|scroll|overlay)/.test(cs.overflowY)) continue;
      scrollContainers.push({
        selector: canonicalSelector(el),
        tag: el.tagName.toLowerCase(),
        id: el.id || '',
        className: String(el.className || '').slice(0, 120),
        clientWidth: el.clientWidth,
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
        scrollTop: Math.round(el.scrollTop),
        overflowY: cs.overflowY,
      });
    }
    scrollContainers.sort((a, b) => b.scrollHeight * b.clientWidth - a.scrollHeight * a.clientWidth);

    const dataAttrMap = new Map();
    const roleCounts = Object.create(null);
    const patternGroups = new Map();

    for (let i = 0; i < sampleAll.length; i++) {
      const el = sampleAll[i];
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute('role');
      if (role) roleCounts[role] = (roleCounts[role] || 0) + 1;

      const dataKeys = [];
      for (let a = 0; a < el.attributes.length; a++) {
        const attr = el.attributes[a];
        if (attr.name.startsWith('data-')) {
          dataKeys.push(attr.name);
          let entry = dataAttrMap.get(attr.name);
          if (!entry) {
            entry = { count: 0, sampleValues: new Map(), sampleTag: tag };
            dataAttrMap.set(attr.name, entry);
          }
          entry.count += 1;
          const v = (attr.value || '').slice(0, 60);
          if (v && entry.sampleValues.size < 12) {
            entry.sampleValues.set(v, (entry.sampleValues.get(v) || 0) + 1);
          }
        }
      }

      if (dataKeys.length > 0 || tag === 'article' || tag === 'section') {
        const sig = `${tag}|${dataKeys.sort().join(',')}|${role || ''}`;
        let pg = patternGroups.get(sig);
        if (!pg) {
          pg = {
            signature: sig,
            selector: canonicalSelector(el),
            tag,
            dataKeys,
            count: 0,
            samples: [],
          };
          patternGroups.set(sig, pg);
        }
        pg.count += 1;
        if (pg.samples.length < 3) {
          const txt = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 110);
          pg.samples.push({ selector: canonicalSelector(el), text: txt });
        }
      }
    }

    const dataAttributes = Array.from(dataAttrMap.entries())
      .map(([name, info]) => ({
        attribute: name,
        count: info.count,
        sampleTag: info.sampleTag,
        topValues: Array.from(info.sampleValues.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([val, cnt]) => ({ value: val, count: cnt })),
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 45);

    const repeatingStructures = Array.from(patternGroups.values())
      .filter((g) => g.count >= 2)
      .sort((a, b) => b.count - a.count)
      .slice(0, 25);

    const landmarks = [];
    origDocQSA
      .call(
        document,
        'main, nav, aside, header, [role="main"], [role="navigation"], textarea, [contenteditable="true"], #prompt-textarea',
      )
      .forEach((el) => {
        if (landmarks.length >= 30) return;
        const vis = checkVisibility(el);
        const r = el.getBoundingClientRect();
        landmarks.push({
          selector: canonicalSelector(el),
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          ariaLabel: el.getAttribute('aria-label') || '',
          placeholder: el.getAttribute('placeholder') || '',
          visible: vis.visible,
          rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        });
      });

    return {
      meta: {
        url: location.href,
        title: document.title,
        readyState: document.readyState,
        lang: document.documentElement.lang || '',
        htmlClass: document.documentElement.className || '',
        viewport: { width: window.innerWidth, height: window.innerHeight },
        totalElements: sampleAll.length,
        shadowRootCount: shadowRoots.length,
        cspViolationsCount: cspViolations.length,
        frameworks,
      },
      scrollContainers: scrollContainers.slice(0, 12),
      dataAttributes,
      roles: roleCounts,
      repeatingStructures,
      landmarks,
      recentJsonApis: jsonCache.slice(-10).map((j) => ({
        method: j.method,
        url: j.url.slice(0, 220),
        status: j.status,
        topKeys: j.topKeys,
      })),
    };
  }

  // ─── 8. Deep Query Inspector & Layout Target Snapshotter (`inspectSelector`, `snapshotLayoutTargets`) ───
  function inspectSelector(opts = {}) {
    const sel = String(opts.selector || '').trim();
    if (!sel) return { error: 'Missing selector' };
    const limit = Math.max(1, Math.min(50, Number(opts.limit) || 10));
    const includeHtml = Boolean(opts.includeHtml);
    const includeStyles = opts.includeStyles !== false;
    const includeReact = Boolean(opts.includeReact);

    let matched = [];
    try {
      matched = Array.from(origDocQSA.call(document, sel));
    } catch (err) {
      return { error: `Invalid selector "${sel}": ${err.message || err}` };
    }

    if (opts.pierceShadow && shadowRoots.length > 0) {
      for (const sr of shadowRoots) {
        try {
          if (sr.root && sr.root.querySelectorAll) {
            matched.push(...Array.from(sr.root.querySelectorAll(sel)));
          }
        } catch (_) {}
      }
    }

    const items = matched.slice(0, limit).map((el, idx) => {
      const r = el.getBoundingClientRect();
      const vis = checkVisibility(el);
      const attrs = {};
      for (let i = 0; i < el.attributes.length; i++) {
        const a = el.attributes[i];
        attrs[a.name] = a.value.length > 180 ? a.value.slice(0, 180) + '…' : a.value;
      }
      const ancestors = [];
      let p = el.parentElement;
      let d = 0;
      while (p && p !== document.documentElement && d < 8) {
        ancestors.push(canonicalSelector(p));
        p = p.parentElement;
        d++;
      }

      const item = {
        index: idx,
        canonicalSelector: canonicalSelector(el),
        tag: el.tagName.toLowerCase(),
        attributes: attrs,
        textPreview: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 220),
        childElementCount: el.childElementCount,
        shadowedStyleProp: Boolean(el && !(el.style instanceof CSSStyleDeclaration)),
        visible: vis.visible,
        visibilityReason: vis.reason,
        occluded: vis.occluded,
        occludedBy: vis.occludedBy,
        rect: {
          x: Math.round(r.x),
          y: Math.round(r.y),
          width: Math.round(r.width),
          height: Math.round(r.height),
          top: Math.round(r.top),
          right: Math.round(r.right),
          bottom: Math.round(r.bottom),
          left: Math.round(r.left),
        },
        scrollParent: findScrollParent(el),
        ancestors,
      };

      if (includeStyles) {
        const cs = window.getComputedStyle(el);
        item.styles = {
          display: cs.display,
          position: cs.position,
          visibility: cs.visibility,
          opacity: cs.opacity,
          zIndex: cs.zIndex,
          width: cs.width,
          maxWidth: cs.maxWidth,
          minWidth: cs.minWidth,
          marginLeft: cs.marginLeft,
          marginRight: cs.marginRight,
          marginInlineStart: cs.marginInlineStart,
          marginInlineEnd: cs.marginInlineEnd,
          paddingLeft: cs.paddingLeft,
          paddingRight: cs.paddingRight,
          paddingInlineStart: cs.paddingInlineStart,
          paddingInlineEnd: cs.paddingInlineEnd,
          textWrap: cs.textWrap,
          whiteSpace: cs.whiteSpace,
          lineHeight: cs.lineHeight,
          boxDecorationBreak: cs.boxDecorationBreak || cs.webkitBoxDecorationBreak || '',
          webkitBoxDecorationBreak: cs.webkitBoxDecorationBreak || '',
          transform: cs.transform,
          tableLayout: cs.tableLayout,
          overflowX: cs.overflowX,
          overflowY: cs.overflowY,
          pointerEvents: cs.pointerEvents,
          color: cs.color,
          backgroundColor: cs.backgroundColor,
        };
      }
      if (includeHtml) item.outerHtmlPreview = (el.outerHTML || '').slice(0, 1200);
      if (includeReact) item.react = inspectReactOnElement(el, Number(opts.reactDepth) || 10);
      return item;
    });

    return {
      selector: sel,
      totalMatches: matched.length,
      returned: items.length,
      items,
    };
  }

  function snapshotLayoutTargets(opts = {}) {
    const sel = String(opts.targetSelector || 'table').trim();
    const limit = Math.max(1, Math.min(40, Number(opts.limit) || 20));
    let els = [];
    try {
      els = Array.from(origDocQSA.call(document, sel)).slice(0, limit);
    } catch (err) {
      return { error: `Invalid target selector "${sel}": ${err.message || err}` };
    }

    const items = els.map((el, idx) => {
      const r = el.getBoundingClientRect();
      const cs = window.getComputedStyle(el);
      const scroller = el.parentElement || el;
      const rawText = (el.textContent || '').replace(/\s+/g, ' ').trim();
      const key = `${el.tagName.toLowerCase()}_${fnv1aHash(rawText.slice(0, 320))}`;
      const firstRowCells = Array.from(
        origElQSA.call(el, 'thead tr:first-child > th, tr:first-child > th, tr:first-child > td'),
      );
      const columnWidths = firstRowCells.map((c) => Math.round(c.getBoundingClientRect().width));
      return {
        index: idx,
        key,
        selector: canonicalSelector(el),
        textPreview: rawText.slice(0, 140),
        rect: {
          left: Math.round(r.left),
          top: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height),
          right: Math.round(r.right),
          bottom: Math.round(r.bottom),
        },
        scrollerScrollWidth: scroller.scrollWidth,
        scrollerClientWidth: scroller.clientWidth,
        hasHorizontalOverflow: scroller.scrollWidth > scroller.clientWidth + 2,
        columnWidths,
        styles: {
          width: cs.width,
          maxWidth: cs.maxWidth,
          marginLeft: cs.marginLeft,
          marginRight: cs.marginRight,
          marginInlineStart: cs.marginInlineStart,
          marginInlineEnd: cs.marginInlineEnd,
          paddingLeft: cs.paddingLeft,
          paddingRight: cs.paddingRight,
          textWrap: cs.textWrap,
          whiteSpace: cs.whiteSpace,
          lineHeight: cs.lineHeight,
          boxDecorationBreak: cs.boxDecorationBreak || cs.webkitBoxDecorationBreak || '',
          webkitBoxDecorationBreak: cs.webkitBoxDecorationBreak || '',
          transform: cs.transform,
          tableLayout: cs.tableLayout,
          overflowX: cs.overflowX,
          opacity: cs.opacity,
        },
      };
    });

    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      targetSelector: sel,
      count: items.length,
      items,
    };
  }

  // ─── 9. Virtualized Scroll & Coordinate Convergence (`scrollToStable` + `sweepVirtualized`) ───
  async function scrollToStable(selectorOrEl, opts = {}) {
    const maxPasses = Math.max(1, Math.min(10, Number(opts.maxPasses) || 6));
    const settleMs = Math.max(40, Math.min(1000, Number(opts.settleMs) || 120));
    const block = opts.block || 'center';

    let prevTop = Infinity;
    let lastRect = null;
    for (let pass = 1; pass <= maxPasses; pass++) {
      const el =
        typeof selectorOrEl === 'string' ? origDocQS.call(document, selectorOrEl) : selectorOrEl;
      if (!el || !document.contains(el)) {
        return { converged: false, passes: pass, reason: 'element-not-found' };
      }
      el.scrollIntoView({ behavior: 'instant', block, inline: 'nearest' });
      await new Promise((r) => {
        let settled = false;
        const done = () => {
          if (!settled) {
            settled = true;
            r();
          }
        };
        window.setTimeout(done, 45);
        if (typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(() => window.requestAnimationFrame(done));
        }
      });
      await new Promise((r) => window.setTimeout(r, settleMs));
      const r = el.getBoundingClientRect();
      lastRect = {
        left: Math.round(r.left),
        top: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
        right: Math.round(r.right),
        bottom: Math.round(r.bottom),
      };
      const inView = r.bottom > 0 && r.top < window.innerHeight;
      if (inView && Math.abs(r.top - prevTop) <= 6) {
        return { converged: true, passes: pass, rect: lastRect, selector: canonicalSelector(el) };
      }
      prevTop = r.top;
    }
    return { converged: false, passes: maxPasses, rect: lastRect };
  }

  async function sweepVirtualized(opts = {}, collectorFn = null) {
    const scroller = detectPrimaryScrollContainer(opts.scrollerSelector);
    const itemSelector = String(opts.itemSelector || 'article, [data-virtualized-turn], table');
    const stepRatio = Math.max(0.25, Math.min(0.95, Number(opts.stepRatio) || 0.72));
    const settleMs = Math.max(50, Math.min(2000, Number(opts.settleMs) || 180));
    const maxSteps = Math.max(1, Math.min(200, Number(opts.maxSteps) || 80));
    const keyAttr = opts.keyAttr ? String(opts.keyAttr) : '';
    const restoreScroll = opts.restoreScroll !== false;

    const initialScrollTop = scroller.scrollTop;
    const initialScrollHeight = scroller.scrollHeight;
    scroller.scrollTop = 0;
    await new Promise((r) => window.setTimeout(r, settleMs));

    const seenByKey = new Map();
    let totalMountSightings = 0;
    let stepsRun = 0;

    for (let step = 0; step < maxSteps; step++) {
      stepsRun++;
      // Wait for dynamic virtualized turn height expansion to settle
      let sh1 = scroller.scrollHeight;
      await new Promise((r) => window.setTimeout(r, 65));
      if (Math.abs(scroller.scrollHeight - sh1) > 8) {
        await new Promise((r) => window.setTimeout(r, settleMs));
      }

      const nodes = Array.from(origDocQSA.call(document, itemSelector));
      for (let idx = 0; idx < nodes.length; idx++) {
        const el = nodes[idx];
        totalMountSightings++;
        const normText = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const key =
          (keyAttr && el.getAttribute(keyAttr)) ||
          el.getAttribute('data-message-id') ||
          el.getAttribute('data-csbt-key') ||
          el.id ||
          `${el.tagName.toLowerCase()}_${el.childElementCount}_${fnv1aHash(normText.slice(0, 400))}`;

        if (!seenByKey.has(key)) {
          const r = el.getBoundingClientRect();
          let collected = undefined;
          if (typeof collectorFn === 'function') {
            try {
              collected = await collectorFn(el, step, key);
            } catch (err) {
              collected = { _collectorError: safeStr(err, 250) };
            }
          }
          seenByKey.set(key, {
            order: seenByKey.size,
            key,
            firstSeenStep: step,
            scrollTopAtSighting: Math.round(scroller.scrollTop),
            tag: el.tagName.toLowerCase(),
            selector: canonicalSelector(el),
            rect: {
              left: Math.round(r.left),
              top: Math.round(r.top),
              width: Math.round(r.width),
              height: Math.round(r.height),
              right: Math.round(r.right),
            },
            textPreview: normText.slice(0, 180),
            sightings: 1,
            ...(collected !== undefined ? { collected } : {}),
          });
        } else {
          seenByKey.get(key).sightings += 1;
        }
      }

      const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 6;
      if (atBottom) break;

      const delta = Math.max(140, Math.round(scroller.clientHeight * stepRatio));
      const prevTop = scroller.scrollTop;
      scroller.scrollTop = Math.min(scroller.scrollHeight, prevTop + delta);
      await new Promise((r) => window.setTimeout(r, settleMs));
      if (Math.abs(scroller.scrollTop - prevTop) < 2 && scroller.scrollHeight <= sh1 + 2) {
        break;
      }
    }

    const finalScrollHeight = scroller.scrollHeight;
    if (restoreScroll) {
      scroller.scrollTop = initialScrollTop;
    }

    const items = Array.from(seenByKey.values());
    return {
      scrollerSelector: canonicalSelector(scroller) || 'html',
      itemSelector,
      stepsRun,
      initialScrollHeight,
      finalScrollHeight,
      uniqueItemsCount: items.length,
      totalMountSightings,
      items,
    };
  }

  // ─── 10. Live Mutation Recorder (CSP-safe) ───
  function recordMutations(opts = {}, actionFn = null) {
    const durationMs = Math.max(100, Math.min(15000, Number(opts.durationMs) || 2000));
    const target =
      (opts.rootSelector && origDocQS.call(document, opts.rootSelector)) || document.body || document.documentElement;
    return new Promise((resolve) => {
      const events = [];
      const obs = new MutationObserver((list) => {
        for (const m of list) {
          if (events.length >= 120) break;
          if (m.type === 'childList') {
            m.addedNodes.forEach((n) => {
              if (n.nodeType === 1 && events.length < 120) {
                events.push({
                  kind: 'added',
                  selector: canonicalSelector(n),
                  parent: canonicalSelector(m.target),
                  text: (n.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120),
                });
              }
            });
            m.removedNodes.forEach((n) => {
              if (n.nodeType === 1 && events.length < 120) {
                events.push({
                  kind: 'removed',
                  selector: canonicalSelector(n),
                  parent: canonicalSelector(m.target),
                });
              }
            });
          } else if (m.type === 'attributes') {
            events.push({
              kind: 'attribute',
              selector: canonicalSelector(m.target),
              attribute: m.attributeName,
              value:
                m.target.getAttribute && m.attributeName
                  ? String(m.target.getAttribute(m.attributeName) || '').slice(0, 100)
                  : '',
            });
          }
        }
      });
      obs.observe(target, { childList: true, subtree: true, attributes: true });
      if (typeof actionFn === 'function') {
        try {
          actionFn();
        } catch (err) {
          events.push({ kind: 'actionError', error: safeStr(err, 300) });
        }
      }
      window.setTimeout(() => {
        obs.disconnect();
        resolve({ durationMs, totalEvents: events.length, events });
      }, durationMs);
    });
  }

  // ─── 11. SingleFile-Grade CSS-Inlined Offline Fixture Exporter (`exportFixture`) ───
  function collectAccessibleCssText(maxCssChars = 350_000) {
    const blocks = [];
    let total = 0;
    let inlinedSheets = 0;
    let crossOriginSkipped = 0;
    try {
      const sheets = Array.from(document.styleSheets || []);
      for (let i = 0; i < sheets.length; i++) {
        const s = sheets[i];
        try {
          const rules = s.cssRules;
          if (!rules) continue;
          const lines = [];
          for (let r = 0; r < rules.length; r++) {
            lines.push(rules[r].cssText);
          }
          const css = lines.join('\n');
          if (css && total + css.length <= maxCssChars) {
            blocks.push(`/* sheet #${i}: ${s.href || 'inline'} */\n${css}`);
            total += css.length;
            inlinedSheets++;
          }
        } catch (_) {
          crossOriginSkipped++;
        }
      }
    } catch (_) {}
    return { cssText: blocks.join('\n\n'), inlinedSheets, crossOriginSkipped };
  }

  function exportFixture(opts = {}) {
    const root =
      (opts.rootSelector && origDocQS.call(document, opts.rootSelector)) || document.documentElement;
    const maxHtmlChars = Math.max(20_000, Math.min(3_000_000, Number(opts.maxHtmlChars) || 750_000));
    const inlineCss = opts.inlineCss !== false;

    const cssBundle = inlineCss ? collectAccessibleCssText(Math.floor(maxHtmlChars * 0.45)) : {
      cssText: '',
      inlinedSheets: 0,
      crossOriginSkipped: 0,
    };

    let sanitizedHtml = '';
    if (root) {
      const clone = root.cloneNode(true);
      if (clone.querySelectorAll) {
        clone.querySelectorAll('script').forEach((s) => s.remove());
        if (inlineCss && cssBundle.inlinedSheets > 0) {
          const styleEl = origCreateElement.call(document, 'style');
          styleEl.setAttribute('data-pms-inlined-sheets', String(cssBundle.inlinedSheets));
          styleEl.textContent = cssBundle.cssText;
          const headTarget =
            (clone.tagName && clone.tagName.toLowerCase() === 'html' && clone.querySelector('head')) || clone;
          headTarget.insertBefore(styleEl, headTarget.firstChild);
        }
      }
      sanitizedHtml = (clone.outerHTML || '').slice(0, maxHtmlChars);
    }

    return {
      exportedAt: new Date().toISOString(),
      sdkVersion: '3.2.1',
      url: location.href,
      title: document.title,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      inlinedSheets: cssBundle.inlinedSheets,
      crossOriginSheetsKeptAsLinks: cssBundle.crossOriginSkipped,
      blueprint: captureBlueprint(opts),
      layoutTables: snapshotLayoutTargets({ targetSelector: 'table', limit: 20 }),
      htmlSnapshot: sanitizedHtml,
      jsonPayloads: jsonCache.slice(-10).map((j) => ({
        url: j.url,
        method: j.method,
        status: j.status,
        topKeys: j.topKeys,
        data: optsOrSliceJson(j.data),
      })),
    };
  }

  // ─── 12. Userscript Header Parser, Smart Selector Audit & Sandbox (`v2.1.0`) ───
  function parseUserscriptHeader(code) {
    const meta = {
      name: 'Unnamed Userscript',
      version: '',
      namespace: '',
      matches: [],
      includes: [],
      excludes: [],
      grants: [],
      runAt: 'document-end',
    };
    const m = String(code || '').match(/\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/);
    if (!m) return meta;
    const lines = m[1].split(/\r?\n/);
    for (const ln of lines) {
      const kv = ln.match(/^\s*\/\/\s*@([\w-]+)\s+(.*?)\s*$/);
      if (!kv) continue;
      const [, key, val] = kv;
      if (key === 'name' && meta.name === 'Unnamed Userscript') meta.name = val;
      else if (key === 'version') meta.version = val;
      else if (key === 'namespace') meta.namespace = val;
      else if (key === 'match') meta.matches.push(val);
      else if (key === 'include') meta.includes.push(val);
      else if (key === 'exclude') meta.excludes.push(val);
      else if (key === 'grant') meta.grants.push(val);
      else if (key === 'run-at') meta.runAt = val;
    }
    return meta;
  }

  function matchPatternToRegExp(pat) {
    if (pat === '<all_urls>' || pat === '*') return /^https?:\/\//i;
    const escaped = pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${escaped}$`, 'i');
  }

  function checkHeaderUrlMatch(meta, href) {
    const patterns = [...meta.matches, ...meta.includes];
    if (!patterns.length) {
      return { matches: false, warnings: ['Missing @match / @include directives in UserScript header'] };
    }
    const matched = patterns.some((p) => {
      try {
        return matchPatternToRegExp(p).test(href);
      } catch (_) {
        return false;
      }
    });
    const excluded = meta.excludes.some((p) => {
      try {
        return matchPatternToRegExp(p).test(href);
      } catch (_) {
        return false;
      }
    });
    const warnings = [];
    if (!matched) {
      warnings.push(`Current URL "${href}" does NOT match any @match/@include pattern: ${patterns.join(', ')}`);
    }
    if (excluded) warnings.push(`Current URL "${href}" is blocked by @exclude pattern`);
    return { matches: matched && !excluded, warnings };
  }

  function staticScanUserscriptCompat(code, header, sb) {
    const src = String(code || '');
    if (/\bunsafeWindow\s*\.\s*[A-Za-z_$][\w$]*\s*=/.test(src) && !/\b(exportFunction|cloneInto)\b/.test(src)) {
      noteCompatHazard(
        sb,
        'FIREFOX_XRAY_UNSAFEWINDOW',
        'Assigning objects/functions directly to `unsafeWindow.<prop>` fails in Firefox Tampermonkey/Violentmonkey due to Xray Vision unless wrapped with `exportFunction` / `cloneInto`.',
      );
    }
  }

  function collectConnectedSandboxNodes(sb) {
    const seen = new Set();
    const out = [];
    const pushNode = (n) => {
      if (!n || n.nodeType !== 1 || seen.has(n) || !document.contains(n)) return;
      seen.add(n);
      out.push(n);
    };
    for (const n of sb.injectedNodes) pushNode(n);
    for (const ref of sb.createdRefs) {
      const el = ref && typeof ref.deref === 'function' ? ref.deref() : null;
      if (!el) continue;
      // Only include top-most sandbox roots (skip children whose parent was also created by this sandbox)
      if (el.parentElement && nodeOwnerMap.get(el.parentElement) === sb) continue;
      pushNode(el);
    }
    return out;
  }

  function classifySelectorAudit(sb) {
    // Harvest all IDs, classes, and data-* attributes owned by this sandbox
    for (const ref of sb.createdRefs) {
      const el = ref && typeof ref.deref === 'function' ? ref.deref() : null;
      if (!el || el.nodeType !== 1) continue;
      if (el.id) sb.ownedIds.add(el.id);
      if (el.classList) {
        for (const c of el.classList) sb.ownedClasses.add(c);
      }
      if (el.attributes) {
        for (let i = 0; i < el.attributes.length; i++) {
          const an = el.attributes[i].name;
          if (an.startsWith('data-')) sb.ownedDataAttrs.add(an);
        }
      }
    }

    const allSelectors = Array.from(sb.selectorMap.values());
    const matchedSelectors = allSelectors
      .filter((s) => s.maxMatches > 0)
      .sort((a, b) => b.maxMatches - a.maxMatches);

    const deadSelectors = [];
    const selfProbes = [];
    const stateProbes = [];

    for (const s of allSelectors) {
      if (s.maxMatches > 0) continue;
      const sel = s.selector;
      const idMatch = sel.match(/#([A-Za-z0-9_-]+)/);
      const classMatches = Array.from(sel.matchAll(/\.([A-Za-z0-9_-]+)/g)).map((m) => m[1]);
      const dataMatches = Array.from(sel.matchAll(/\[(data-[A-Za-z0-9_-]+)/g)).map((m) => m[1].toLowerCase());

      const isSelfProbe =
        (idMatch && sb.ownedIds.has(idMatch[1])) ||
        classMatches.some((c) => sb.ownedClasses.has(c)) ||
        dataMatches.some((d) => sb.ownedDataAttrs.has(d));

      if (isSelfProbe) {
        selfProbes.push(s);
        continue;
      }

      const isStateProbe =
        /:not\(/.test(sel) ||
        /stop-button|streaming|modal|dialog|toast|popover|\[aria-expanded=["']?true|\[data-state=["']?open/i.test(sel);

      if (isStateProbe) {
        stateProbes.push(s);
      } else {
        deadSelectors.push(s);
      }
    }

    deadSelectors.sort((a, b) => b.calls - a.calls);
    return {
      totalDistinctSelectors: allSelectors.length,
      deadCount: deadSelectors.length,
      selfProbeCount: selfProbes.length,
      stateProbeCount: stateProbes.length,
      matchedCount: matchedSelectors.length,
      deadSelectors,
      selfProbes,
      stateProbes,
      matchedSelectors,
    };
  }

  function teardownUserscript(requestedScriptId = 'default') {
    const scriptId = resolveSandboxId(requestedScriptId);
    const sb = sandboxes[scriptId];
    if (!sb) return { ok: true, scriptId, existed: false };
    sb.disposed = true;

    for (const id of sb.timeouts) window.clearTimeout(id);
    for (const id of sb.intervals) window.clearInterval(id);
    for (const id of sb.rafs) window.cancelAnimationFrame(id);
    for (const obs of sb.observers) {
      try {
        obs.disconnect();
      } catch (_) {}
    }
    for (const l of sb.listeners) {
      try {
        origRemoveEL.call(l.target, l.type, l.wrapped, l.options);
      } catch (_) {}
    }
    for (const lid of sb.valueListenerIds) {
      delete gmValueListeners[lid];
    }

    const liveRoots = collectConnectedSandboxNodes(sb);
    let removedCount = 0;
    for (const node of liveRoots) {
      try {
        if (node && node.remove) {
          node.remove();
          removedCount++;
        }
      } catch (_) {}
    }
    origDocQSA.call(document, `[data-pms-us="${CSS.escape(scriptId)}"]`).forEach((el) => {
      el.remove();
      removedCount++;
    });

    delete sandboxes[scriptId];
    if (lastSandboxId === scriptId) {
      const rem = Object.keys(sandboxes);
      lastSandboxId = rem.length ? rem[rem.length - 1] : null;
    }

    return {
      ok: true,
      scriptId,
      existed: true,
      removedNodes: removedCount,
      clearedTimers: sb.timeouts.size + sb.intervals.size,
      disconnectedObservers: sb.observers.length,
      removedListeners: sb.listeners.length,
    };
  }

  function auditSelectors(requestedScriptId = 'auto') {
    const scriptId = resolveSandboxId(requestedScriptId);
    const sb = sandboxes[scriptId];
    if (!sb) {
      return {
        error: `No active userscript sandbox "${requestedScriptId}" (active sandboxes: ${Object.keys(sandboxes).join(', ') || 'none'})`,
      };
    }
    const connectedRoots = collectConnectedSandboxNodes(sb);
    return {
      ok: true,
      scriptId,
      pageUrl: location.href,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      selectorAudit: classifySelectorAudit(sb),
      injectedDomTotalCount: connectedRoots.length,
      activeHooks: {
        pendingTimeouts: sb.timeouts.size,
        activeIntervals: sb.intervals.size,
        mutationObservers: sb.observers.length,
        eventListeners: sb.listeners.length,
      },
    };
  }

  async function executeCompiledUserscript(opts, compiledRunner) {
    const scriptId = String(opts.scriptId || 'default');
    const code = String(opts.code || '');
    const settleMs = Math.max(100, Math.min(12000, Number(opts.settleMs) || 2400));
    const confirmDefault = opts.confirmResult === true;

    teardownUserscript(scriptId);

    let preScrollResult = null;
    if (opts.preScroll !== undefined && opts.preScroll !== null && String(opts.preScroll).trim() !== '') {
      const rawPre = String(opts.preScroll).trim();
      const waitAfterPre = Math.max(100, Math.min(3000, Number(opts.preScrollWaitMs) || 400));
      if (/^-?\d+(\.\d+)?$/.test(rawPre)) {
        const px = Number(rawPre);
        const scroller = detectPrimaryScrollContainer('auto');
        if (
          scroller === document.scrollingElement ||
          scroller === document.documentElement ||
          scroller === document.body
        ) {
          window.scrollTo({ top: px, behavior: 'instant' });
        } else {
          scroller.scrollTop = px;
        }
        preScrollResult = { mode: 'px', target: px, scroller: canonicalSelector(scroller) || 'html' };
        await new Promise((r) => window.setTimeout(r, waitAfterPre));
      } else {
        let targetEl = null;
        try {
          targetEl = origDocQS.call(document, rawPre);
        } catch (_) {}
        if (targetEl && typeof targetEl.scrollIntoView === 'function') {
          targetEl.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
          preScrollResult = { mode: 'selector', target: rawPre, found: true };
          await new Promise((r) => window.setTimeout(r, waitAfterPre));
        } else {
          preScrollResult = { mode: 'selector', target: rawPre, found: false };
        }
      }
    }

    const header = parseUserscriptHeader(code);
    const urlCheck = checkHeaderUrlMatch(header, location.href);
    const declaredGrants = new Set(header.grants);

    const storagePrefix = `__pms_gm_${scriptId}:`;
    const memStore = Object.assign(Object.create(null), opts.storage || {});
    const baselinePageErrorIdx = pageErrorLog.length;

    const sb = {
      id: scriptId,
      disposed: false,
      header,
      startedAt: nowMs(),
      timeouts: new Set(),
      intervals: new Set(),
      rafs: new Set(),
      observers: [],
      listeners: [],
      valueListenerIds: new Set(),
      injectedNodes: [],
      mutatedNodes: [],
      createdRefs: [],
      ownedIds: new Set(),
      ownedClasses: new Set(),
      ownedDataAttrs: new Set(),
      menuCommands: [],
      openedTabs: [],
      notifications: [],
      clipboardWrites: [],
      selectorMap: new Map(),
      logs: [],
      errors: [],
      cspViolations: [],
      compatWarnings: [],
      compatSet: new Set(),
      clipboardLast: '',
    };
    sandboxes[scriptId] = sb;
    lastSandboxId = scriptId;

    staticScanUserscriptCompat(code, header, sb);

    function checkGrantDeclared(apiName) {
      if (!declaredGrants.has(apiName) && !(apiName.startsWith('GM.') && declaredGrants.has(apiName))) {
        noteCompatHazard(
          sb,
          'MISSING_GRANT',
          `Script invoked ${apiName}() without declaring \`// @grant ${apiName}\` in ==UserScript== header (will be undefined in real Tampermonkey).`,
        );
      }
    }

    const sbSetTimeout = (fn, ms, ...rest) => {
      if (sb.disposed || typeof fn !== 'function') return 0;
      const id = window.setTimeout(() => {
        sb.timeouts.delete(id);
        runInSandboxContext(sb, fn, window, rest);
      }, ms);
      sb.timeouts.add(id);
      return id;
    };
    const sbClearTimeout = (id) => {
      sb.timeouts.delete(id);
      window.clearTimeout(id);
    };
    const sbSetInterval = (fn, ms, ...rest) => {
      if (sb.disposed || typeof fn !== 'function') return 0;
      const id = window.setInterval(() => {
        runInSandboxContext(sb, fn, window, rest);
      }, ms);
      sb.intervals.add(id);
      return id;
    };
    const sbClearInterval = (id) => {
      sb.intervals.delete(id);
      window.clearInterval(id);
    };
    const sbRAF = (fn) => {
      if (sb.disposed || typeof fn !== 'function') return 0;
      const id = window.requestAnimationFrame((ts) => {
        sb.rafs.delete(id);
        runInSandboxContext(sb, fn, window, [ts]);
      });
      sb.rafs.add(id);
      return id;
    };

    class SbMutationObserver {
      constructor(callback) {
        this._real = new MutationObserver((mutations, observer) => {
          runInSandboxContext(sb, callback, this, [mutations, observer]);
        });
        sb.observers.push(this._real);
      }
      observe(target, options) {
        return this._real.observe(target, options);
      }
      disconnect() {
        return this._real.disconnect();
      }
      takeRecords() {
        return this._real.takeRecords();
      }
    }

    const GM_getValue = (key, defaultValue) => {
      checkGrantDeclared('GM_getValue');
      if (Object.prototype.hasOwnProperty.call(memStore, key)) return memStore[key];
      try {
        const raw = localStorage.getItem(storagePrefix + key);
        if (raw !== null) return JSON.parse(raw);
      } catch (_) {}
      return defaultValue;
    };

    const GM_setValue = (key, value) => {
      checkGrantDeclared('GM_setValue');
      const oldVal = Object.prototype.hasOwnProperty.call(memStore, key) ? memStore[key] : undefined;
      memStore[key] = value;
      try {
        localStorage.setItem(storagePrefix + key, JSON.stringify(value));
      } catch (_) {}
      Object.values(gmValueListeners).forEach((l) => {
        if (l.scriptId === scriptId && l.key === key && typeof l.cb === 'function') {
          try {
            runInSandboxContext(sb, l.cb, window, [key, oldVal, value, false]);
          } catch (_) {}
        }
      });
    };

    const GM_deleteValue = (key) => {
      checkGrantDeclared('GM_deleteValue');
      delete memStore[key];
      try {
        localStorage.removeItem(storagePrefix + key);
      } catch (_) {}
    };

    const GM_listValues = () => {
      checkGrantDeclared('GM_listValues');
      const keys = new Set(Object.keys(memStore));
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith(storagePrefix)) keys.add(k.slice(storagePrefix.length));
        }
      } catch (_) {}
      return Array.from(keys);
    };

    const GM_addValueChangeListener = (key, cb) => {
      checkGrantDeclared('GM_addValueChangeListener');
      const id = `gmvl_${++gmListenerSeq}`;
      gmValueListeners[id] = { scriptId, key: String(key), cb };
      sb.valueListenerIds.add(id);
      return id;
    };

    const GM_removeValueChangeListener = (id) => {
      checkGrantDeclared('GM_removeValueChangeListener');
      sb.valueListenerIds.delete(id);
      delete gmValueListeners[id];
    };

    const GM_addStyle = (css) => {
      checkGrantDeclared('GM_addStyle');
      const style = origCreateElement.call(document, 'style');
      registerOwnedElement(sb, style);
      origSetAttr.call(style, 'data-pms-us', scriptId);
      style.textContent = String(css || '');
      origAppendChild.call(document.head || document.documentElement, style);
      if (!sb.injectedNodes.includes(style)) sb.injectedNodes.push(style);
      return style;
    };

    const GM_addElement = (a, b, c) => {
      checkGrantDeclared('GM_addElement');
      let parent = null;
      let tag = '';
      let attrs = {};
      if (typeof a === 'string') {
        tag = a;
        attrs = b || {};
        parent = tag.toLowerCase() === 'style' || tag.toLowerCase() === 'link' ? document.head : document.body;
      } else {
        parent = a || document.body;
        tag = String(b || 'div');
        attrs = c || {};
      }
      const el = origCreateElement.call(document, tag);
      registerOwnedElement(sb, el);
      origSetAttr.call(el, 'data-pms-us', scriptId);
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'textContent') el.textContent = String(v);
        else {
          if (k.toLowerCase() === 'id' && v) sb.ownedIds.add(String(v));
          else if (k.toLowerCase().startsWith('data-')) sb.ownedDataAttrs.add(k.toLowerCase());
          origSetAttr.call(el, k, String(v));
        }
      }
      if (parent) {
        origAppendChild.call(parent, el);
        trackInsertedNode(sb, parent, el);
      }
      return el;
    };

    const GM_registerMenuCommand = (caption, fn) => {
      checkGrantDeclared('GM_registerMenuCommand');
      const cmdId = `cmd_${sb.menuCommands.length + 1}`;
      sb.menuCommands.push({ id: cmdId, caption: String(caption || ''), fn });
      return cmdId;
    };

    const GM_openInTab = (url, openOpts) => {
      checkGrantDeclared('GM_openInTab');
      const entry = { url: String(url || ''), options: openOpts || null, at: nowMs() };
      sb.openedTabs.push(entry);
      pushConsole('log', [`[GM_openInTab] ${entry.url}`], sb);
      return { close() {}, closed: false };
    };

    const GM_notification = (textOrDetails, title) => {
      checkGrantDeclared('GM_notification');
      const note =
        typeof textOrDetails === 'string'
          ? { text: textOrDetails, title: title || '' }
          : { text: textOrDetails?.text || '', title: textOrDetails?.title || '' };
      sb.notifications.push(note);
      pushConsole('log', [`[GM_notification] ${note.title} ${note.text}`.trim()], sb);
    };

    const GM_setClipboard = (text, info) => {
      checkGrantDeclared('GM_setClipboard');
      const isHtml =
        info === 'html' ||
        info === 'text/html' ||
        (info && typeof info === 'object' && /html/i.test(String(info.type || info.mimetype || '')));
      pushClipboardRecord({
        method: 'GM_setClipboard',
        types: [isHtml ? 'text/html' : 'text/plain'],
        textPlain: isHtml ? '' : String(text ?? ''),
        textHtml: isHtml ? String(text ?? '') : '',
        sandboxId: scriptId,
      });
    };

    const GM_xmlhttpRequest = (details = {}) => {
      if (!declaredGrants.has('GM_xmlhttpRequest') && !declaredGrants.has('GM.xmlHttpRequest')) {
        noteCompatHazard(
          sb,
          'MISSING_GRANT',
          'Script invoked GM_xmlhttpRequest without declaring `// @grant GM_xmlhttpRequest` or `// @grant GM.xmlHttpRequest`.',
        );
      }
      const xhrId = `gmxhr_${++gmXhrSeq}`;
      const method = String(details.method || 'GET').toUpperCase();
      const url = String(details.url || '');
      const headers = details.headers || {};
      const data = details.data ?? null;
      const wantStream = typeof details.onprogress === 'function' || details.responseType === 'stream';

      gmXhrPending[xhrId] = { sb, details, url, accText: '' };
      gmXhrQueue.push({
        xhrId,
        method,
        url,
        headers,
        body: typeof data === 'string' ? data : data ? JSON.stringify(data) : null,
        timeoutMs: details.timeout || 20000,
        stream: wantStream,
        allowLocalPorts: Array.isArray(opts.allowLocalPorts) ? opts.allowLocalPorts : [],
      });
      return {
        abort() {
          delete gmXhrPending[xhrId];
        },
      };
    };

    const GM = {
      info: { script: header, version: '3.2-pms-harness' },
      getValue: async (k, d) => GM_getValue(k, d),
      setValue: async (k, v) => GM_setValue(k, v),
      deleteValue: async (k) => GM_deleteValue(k),
      listValues: async () => GM_listValues(),
      addValueChangeListener: GM_addValueChangeListener,
      removeValueChangeListener: GM_removeValueChangeListener,
      addStyle: GM_addStyle,
      addElement: GM_addElement,
      registerMenuCommand: GM_registerMenuCommand,
      openInTab: GM_openInTab,
      notification: GM_notification,
      setClipboard: GM_setClipboard,
      xmlHttpRequest: GM_xmlhttpRequest,
    };

    const exportFunction = (fn, targetScope, defineOpts) => {
      if (targetScope && defineOpts && defineOpts.defineAs) {
        targetScope[defineOpts.defineAs] = fn;
      }
      return fn;
    };
    const cloneInto = (obj) => obj;

    const safeConfirm = (msg) => {
      pushConsole('log', [`[confirm -> ${confirmDefault}] ${msg}`], sb);
      return confirmDefault;
    };
    const safeAlert = (msg) => {
      pushConsole('log', [`[alert] ${msg}`], sb);
    };

    let syncError = null;
    try {
      runInSandboxContext(sb, compiledRunner, window, [
        window,
        window,
        sbSetTimeout,
        sbClearTimeout,
        sbSetInterval,
        sbClearInterval,
        sbRAF,
        SbMutationObserver,
        GM_getValue,
        GM_setValue,
        GM_deleteValue,
        GM_listValues,
        GM_addValueChangeListener,
        GM_removeValueChangeListener,
        GM_addStyle,
        GM_addElement,
        GM_registerMenuCommand,
        GM_openInTab,
        GM_notification,
        GM_setClipboard,
        GM_xmlhttpRequest,
        GM,
        GM.info,
        exportFunction,
        cloneInto,
        safeConfirm,
        safeAlert,
      ]);
    } catch (err) {
      syncError = {
        message: err instanceof Error ? `${err.name}: ${err.message}` : safeStr(err, 600),
        stack: err instanceof Error && err.stack ? String(err.stack).slice(0, 1500) : '',
      };
    }

    await new Promise((r) => window.setTimeout(r, settleMs));

    const selectorAudit = classifySelectorAudit(sb);
    const connectedRoots = collectConnectedSandboxNodes(sb);

    const injectedDom = connectedRoots.slice(0, 80).map((n) => {
      const r = n.getBoundingClientRect();
      const vis = checkVisibility(n);
      const cs = window.getComputedStyle(n);
      return {
        selector: canonicalSelector(n),
        parentSelector: n.parentElement ? canonicalSelector(n.parentElement) : '',
        tag: n.tagName.toLowerCase(),
        id: n.id || '',
        className: String(n.className || '').slice(0, 100),
        connected: true,
        visible: vis.visible,
        visibilityReason: vis.reason,
        occluded: vis.occluded,
        occludedBy: vis.occludedBy,
        zIndex: cs.zIndex,
        rect: {
          x: Math.round(r.x),
          y: Math.round(r.y),
          width: Math.round(r.width),
          height: Math.round(r.height),
        },
        childElementCount: n.childElementCount,
        textPreview:
          n.tagName.toLowerCase() === 'style'
            ? `[CSS ${(n.textContent || '').length} chars]`
            : (n.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 220),
      };
    });

    const newPageErrors = pageErrorLog.slice(baselinePageErrorIdx);
    const preExistingSample = pageErrorLog.slice(Math.max(0, baselinePageErrorIdx - 6), baselinePageErrorIdx);
    const realNewPageErrorsCount = newPageErrors.filter((e) => !e.benignBrowserNotice).length;

    if (opts.autoTeardown) {
      teardownUserscript(scriptId);
    }

    return {
      scriptId,
      pageUrl: location.href,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      ...(preScrollResult ? { preScroll: preScrollResult } : {}),
      header,
      urlCompatibility: urlCheck,
      syncError,
      asyncErrors: sb.errors,
      pageErrors: {
        preExistingCount: baselinePageErrorIdx,
        newDuringRunCount: newPageErrors.length,
        realNewErrorsCount: realNewPageErrorsCount,
        preExistingSample,
        newDuringRun: newPageErrors,
      },
      cspViolations: sb.cspViolations,
      compatWarnings: sb.compatWarnings,
      consoleLogs: sb.logs.slice(-60),
      selectorAudit,
      injectedDomTotalCount: connectedRoots.length,
      injectedDom,
      clipboardWrites: sb.clipboardWrites,
      registeredMenuCommands: sb.menuCommands.map((c, idx) => ({ index: idx, id: c.id, caption: c.caption })),
      openedTabs: sb.openedTabs,
      notifications: sb.notifications,
      activeHooks: {
        pendingTimeouts: sb.timeouts.size,
        activeIntervals: sb.intervals.size,
        mutationObservers: sb.observers.length,
        eventListeners: sb.listeners.length,
      },
    };
  }

  function triggerMenuCommand(requestedScriptId = 'default', indexOrCaption = 0) {
    const scriptId = resolveSandboxId(requestedScriptId);
    const sb = sandboxes[scriptId];
    if (!sb) {
      return {
        error: `No active userscript sandbox "${requestedScriptId}" (active sandboxes: ${Object.keys(sandboxes).join(', ') || 'none'})`,
      };
    }
    const cmd =
      typeof indexOrCaption === 'number'
        ? sb.menuCommands[indexOrCaption]
        : sb.menuCommands.find((c) => c.caption.includes(String(indexOrCaption)));
    if (!cmd) return { error: `Menu command not found: ${indexOrCaption}` };
    return {
      ok: true,
      scriptId,
      triggered: cmd.caption,
      result: runInSandboxContext(sb, cmd.fn, window, []),
    };
  }

  // ─── 13. CSP-Immune Async Job Runner ───
  function registerAsyncTask(reqId, compiledAsyncFn) {
    asyncResults[reqId] = { done: false };
    (async () => {
      try {
        const val = await compiledAsyncFn();
        let serialized;
        if (val instanceof Element) {
          serialized = inspectSelector({ selector: canonicalSelector(val), limit: 1 });
        } else {
          serialized = val === undefined ? null : val;
        }
        JSON.stringify(serialized);
        asyncResults[reqId] = { done: true, ok: true, value: serialized };
      } catch (err) {
        asyncResults[reqId] = {
          done: true,
          ok: false,
          error: err instanceof Error ? `${err.name}: ${err.message}` : safeStr(err, 600),
          stack: err instanceof Error && err.stack ? String(err.stack).slice(0, 1500) : '',
        };
      }
    })();
    return { started: true, reqId };
  }

  function takeAsyncEval(reqId) {
    const res = asyncResults[reqId];
    if (!res) return { done: true, ok: false, error: 'Unknown async reqId' };
    if (!res.done) return { done: false };
    delete asyncResults[reqId];
    return res;
  }

  // ─── 14. Streaming + Batch `GM_xmlhttpRequest` Resolution ───
  function drainGmXhrQueue() {
    if (!gmXhrQueue.length) return [];
    return gmXhrQueue.splice(0, gmXhrQueue.length);
  }

  function progressGmXhr(xhrId, chunkMeta) {
    const item = gmXhrPending[xhrId];
    if (!item || item.sb.disposed) return false;
    item.accText += (chunkMeta && chunkMeta.chunk) || '';
    const { sb, details, url } = item;
    if (typeof details.onprogress === 'function') {
      try {
        runInSandboxContext(sb, details.onprogress, window, [
          {
            finalUrl: (chunkMeta && chunkMeta.finalUrl) || url,
            readyState: 3,
            status: (chunkMeta && chunkMeta.status) || 200,
            responseText: item.accText,
            response: item.accText,
            loaded: item.accText.length,
          },
        ]);
      } catch (_) {}
    }
    return true;
  }

  function resolveGmXhr(xhrId, payload) {
    const item = gmXhrPending[xhrId];
    if (!item) return false;
    delete gmXhrPending[xhrId];
    const { sb, details, url } = item;
    if (sb.disposed) return false;

    if (payload && payload.error) {
      if (typeof details.onerror === 'function') {
        runInSandboxContext(sb, details.onerror, window, [
          { error: payload.error, status: 0, responseText: '' },
        ]);
      }
      return true;
    }
    const responseText = payload && payload.body !== undefined ? payload.body : item.accText;
    let parsedJson = undefined;
    if (details.responseType === 'json') {
      try {
        parsedJson = JSON.parse(responseText);
      } catch (_) {}
    }
    const resObj = {
      finalUrl: (payload && payload.finalUrl) || url,
      readyState: 4,
      status: (payload && payload.status) || 200,
      statusText: (payload && payload.statusText) || 'OK',
      responseHeaders: (payload && payload.headersText) || '',
      responseText,
      response: details.responseType === 'json' ? parsedJson : responseText,
    };
    if (typeof details.onload === 'function') {
      runInSandboxContext(sb, details.onload, window, [resObj]);
    }
    return true;
  }

  function optsOrSliceJson(data) {
    try {
      const s = JSON.stringify(data);
      if (s.length <= 120_000) return data;
      return { _truncated: true, byteLength: s.length, preview: s.slice(0, 4000) };
    } catch (_) {
      return null;
    }
  }

  // ─── 15. Agent-Browser Semantic `@ref` Snapshot, SPA Anti-Stale Nav & Media Telemetry (v3.2) ───
  const refRegistry = new Map();

  function collectInteractiveNodesDeep(root, acc = [], depth = 0) {
    if (!root || depth > 8 || acc.length > 600) return acc;
    const INTERACTIVE_SEL = [
      'a[href]',
      'button',
      'input:not([type="hidden"])',
      'textarea',
      'select',
      'summary',
      '[role="button"]',
      '[role="link"]',
      '[role="tab"]',
      '[role="menuitem"]',
      '[role="option"]',
      '[role="checkbox"]',
      '[role="radio"]',
      '[role="switch"]',
      '[role="slider"]',
      '[role="textbox"]',
      '[role="searchbox"]',
      '[role="combobox"]',
      '[contenteditable="true"]',
    ].join(', ');
    try {
      const qsFn = root === document ? origDocQSA : origElQSA;
      const list = qsFn.call(root, INTERACTIVE_SEL);
      for (let i = 0; i < list.length && acc.length < 600; i++) {
        acc.push(list[i]);
      }
      const all = qsFn.call(root, '*');
      for (let i = 0; i < all.length && acc.length < 600; i++) {
        if (all[i].shadowRoot) {
          collectInteractiveNodesDeep(all[i].shadowRoot, acc, depth + 1);
        }
      }
    } catch (_) {}
    return acc;
  }

  function inferAccessibleRole(el) {
    const explicit = (el.getAttribute('role') || '').trim().toLowerCase();
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return 'combobox';
    if (tag === 'input') {
      const tp = (el.getAttribute('type') || 'text').toLowerCase();
      if (tp === 'checkbox') return 'checkbox';
      if (tp === 'radio') return 'radio';
      if (tp === 'range') return 'slider';
      if (tp === 'search') return 'searchbox';
      if (tp === 'button' || tp === 'submit' || tp === 'reset') return 'button';
      return 'textbox';
    }
    if (el.getAttribute('contenteditable') === 'true') return 'textbox';
    return tag;
  }

  function inferAccessibleLabel(el) {
    const aria = (el.getAttribute('aria-label') || '').trim();
    if (aria) return aria.slice(0, 110);
    const labelledBy = (el.getAttribute('aria-labelledby') || '').trim();
    if (labelledBy) {
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => {
          const refEl = document.getElementById(id);
          return refEl ? (refEl.textContent || '').trim() : '';
        })
        .filter(Boolean);
      if (parts.length) return parts.join(' ').replace(/\s+/g, ' ').slice(0, 110);
    }
    const ph = (el.getAttribute('placeholder') || '').trim();
    const title = (el.getAttribute('title') || '').trim();
    const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt) return txt.slice(0, 110);
    if (ph) return ph.slice(0, 110);
    if (title) return title.slice(0, 110);
    const alt = (el.getAttribute('alt') || el.getAttribute('name') || '').trim();
    return alt.slice(0, 110);
  }

  function isCaptchaOrBotChallengeNode(el) {
    if (!el) return false;
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 8) {
      const blob = [
        cur.id || '',
        typeof cur.className === 'string' ? cur.className : '',
        cur.getAttribute('src') || '',
        cur.getAttribute('title') || '',
        cur.getAttribute('data-sitekey') || '',
      ]
        .join(' ')
        .toLowerCase();
      if (/(recaptcha|hcaptcha|cf-turnstile|challenges\.cloudflare|arkoselabs|funcaptcha|altcha)/.test(blob)) {
        return true;
      }
      cur = cur.parentElement;
      depth++;
    }
    return false;
  }

  function isPlanLockedNode(el) {
    if (!el) return false;
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 4) {
      if (
        cur.hasAttribute('data-cds-needs-page') ||
        cur.getAttribute('aria-disabled') === 'true' ||
        cur.hasAttribute('disabled') ||
        cur.hasAttribute('data-disabled')
      ) {
        return true;
      }
      cur = cur.parentElement;
      depth++;
    }
    return false;
  }

  function snapshotInteractive(opts = {}) {
    const root =
      (opts.rootSelector && origDocQS.call(document, opts.rootSelector)) || document.body || document.documentElement;
    if (!root) return { error: 'No document root available' };

    const viewportOnly = Boolean(opts.viewportOnly);
    const limit = Math.max(10, Math.min(400, Number(opts.limit) || 140));
    const filterText = opts.filter ? String(opts.filter).toLowerCase().trim() : '';

    refRegistry.clear();
    const rawCandidates = collectInteractiveNodesDeep(root, []);
    const seen = new Set();
    const collected = [];

    for (let i = 0; i < rawCandidates.length; i++) {
      const el = rawCandidates[i];
      if (!el || seen.has(el)) continue;
      seen.add(el);
      const vis = checkVisibility(el);
      if (!vis.visible) continue;
      const r = el.getBoundingClientRect();
      const inViewport =
        r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
      if (viewportOnly && !inViewport) continue;

      const role = inferAccessibleRole(el);
      const label = inferAccessibleLabel(el);
      const sel = canonicalSelector(el);
      if (filterText) {
        const hay = `${role} ${label} ${sel}`.toLowerCase();
        if (!hay.includes(filterText)) continue;
      }
      collected.push({ el, r, role, label, sel, inViewport, occluded: vis.occluded });
    }

    collected.sort((a, b) => {
      const dy = Math.round(a.r.top) - Math.round(b.r.top);
      if (Math.abs(dy) > 8) return dy;
      return Math.round(a.r.left) - Math.round(b.r.left);
    });

    const items = [];
    const lines = [];
    const capped = collected.slice(0, limit);
    for (let i = 0; i < capped.length; i++) {
      const c = capped[i];
      const refKey = `e${i + 1}`;
      const refTag = `@${refKey}`;
      try {
        origSetAttr.call(c.el, 'data-wh-ref', refKey);
      } catch (_) {}
      refRegistry.set(refKey, { ref: new WeakRef(c.el), selector: c.sel });

      const disabled = isPlanLockedNode(c.el);
      const captchaGate = isCaptchaOrBotChallengeNode(c.el);
      const val =
        typeof c.el.value === 'string' && c.el.value.length > 0 ? c.el.value.slice(0, 60) : undefined;
      const checked =
        c.el.getAttribute('aria-checked') ||
        c.el.getAttribute('aria-pressed') ||
        c.el.getAttribute('aria-selected') ||
        (typeof c.el.checked === 'boolean' && c.el.tagName.toLowerCase() === 'input'
          ? String(c.el.checked)
          : undefined);
      const rect = {
        x: Math.round(c.r.left),
        y: Math.round(c.r.top),
        w: Math.round(c.r.width),
        h: Math.round(c.r.height),
      };
      const item = {
        ref: refTag,
        role: c.role,
        label: c.label,
        selector: c.sel,
        inViewport: c.inViewport,
        rect,
        ...(val !== undefined ? { value: val } : {}),
        ...(checked !== undefined ? { state: checked } : {}),
        ...(disabled ? { disabledOrLocked: true } : {}),
        ...(captchaGate ? { captchaGate: true } : {}),
      };
      items.push(item);

      const flags = [];
      if (disabled) flags.push('LOCKED');
      if (captchaGate) flags.push('CAPTCHA');
      if (!c.inViewport) flags.push('offscreen');
      if (checked === 'true') flags.push('active');
      const flagSuffix = flags.length ? ` [${flags.join(',')}]` : '';
      lines.push(
        `${refTag} [${c.role}] "${c.label.replace(/"/g, "'")}" (${rect.x},${rect.y} ${rect.w}x${rect.h})${flagSuffix}`,
      );
    }

    return {
      pageUrl: location.href,
      title: document.title,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      totalInteractive: collected.length,
      returnedCount: items.length,
      treeText: lines.join('\n'),
      items,
    };
  }

  function repairUnquotedAttrSelector(sel) {
    return String(sel || '').replace(
      /\[\s*([a-zA-Z0-9_:-]+)\s*([~|^$*]?=)\s*([^\]"'][^\]]*?)\s*\]/g,
      (m, attr, op, val) => {
        const clean = val.trim();
        if (!clean) return m;
        return `[${attr}${op}"${clean.replace(/"/g, '\\"')}"]`;
      },
    );
  }

  async function resolveActionTarget(spec = {}) {
    const rawTarget = String(spec.target || spec.ref || spec.selector || '').trim();
    if (!rawTarget) {
      return { ok: false, error: 'Missing action target (`@eN` ref or CSS selector)' };
    }

    let el = null;
    let resolvedRef = null;
    const refMatch = rawTarget.match(/^@?(e\d+)$/i);
    if (refMatch) {
      const key = refMatch[1].toLowerCase();
      resolvedRef = `@${key}`;
      const rec = refRegistry.get(key);
      if (rec && rec.ref) {
        el = rec.ref.deref() || null;
      }
      if (!el || !document.contains(el)) {
        el = origDocQS.call(document, `[data-wh-ref="${CSS.escape(key)}"]`);
      }
    } else {
      const textFilter = spec.matchText ? String(spec.matchText).toLowerCase().trim() : '';
      let all = [];
      try {
        all = origDocQSA.call(document, rawTarget);
      } catch (_) {
        all = origDocQSA.call(document, repairUnquotedAttrSelector(rawTarget));
      }
      for (let i = 0; i < all.length; i++) {
        const cand = all[i];
        if (!checkVisibility(cand).visible) continue;
        if (textFilter) {
          const lbl = `${inferAccessibleLabel(cand)} ${cand.textContent || ''}`.toLowerCase();
          if (!lbl.includes(textFilter)) continue;
        }
        el = cand;
        break;
      }
      if (!el && all.length > 0) el = all[0];
    }

    if (!el || !document.contains(el)) {
      return {
        ok: false,
        error: `Target "${rawTarget}" not found in live DOM. Run \`a11y\` first to refresh @eN refs.`,
      };
    }

    if (isCaptchaOrBotChallengeNode(el)) {
      return {
        ok: false,
        code: 'CAPTCHA_GATE_BLOCKED',
        error:
          'CAPTCHA_GATE_BLOCKED: Target belongs to a CAPTCHA / anti-bot challenge widget. Automated solving or clicking is strictly prohibited; open `--visible true` for the human user to verify.',
      };
    }

    if (spec.guardPlanLock !== false && isPlanLockedNode(el)) {
      return {
        ok: false,
        code: 'PLAN_LOCK_GUARD',
        error: `PLAN_LOCK_GUARD: Refused to interact with disabled/plan-locked element "${canonicalSelector(el)}" to prevent billing/upgrade redirects.`,
      };
    }

    let r = el.getBoundingClientRect();
    const outOfView =
      r.top < 4 || r.left < 4 || r.bottom > window.innerHeight - 4 || r.right > window.innerWidth - 4;
    if (outOfView && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
      await new Promise((res) => window.setTimeout(res, 45));
      r = el.getBoundingClientRect();
    }

    if (spec.focus) {
      try {
        el.focus({ preventScroll: true });
      } catch (_) {}
    }
    if (spec.clearValue && ('value' in el || el.getAttribute('contenteditable') === 'true')) {
      try {
        if ('value' in el) {
          const proto =
            el.tagName.toLowerCase() === 'textarea'
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
          const desc = Object.getOwnPropertyDescriptor(proto, 'value');
          if (desc && desc.set) desc.set.call(el, '');
          else el.value = '';
          el.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          el.textContent = '';
          el.dispatchEvent(new InputEvent('input', { bubbles: true }));
        }
      } catch (_) {}
    }

    const cx = Math.max(1, Math.min(window.innerWidth - 1, Math.round(r.left + r.width / 2)));
    const cy = Math.max(1, Math.min(window.innerHeight - 1, Math.round(r.top + r.height / 2)));
    return {
      ok: true,
      ref: resolvedRef,
      selector: canonicalSelector(el),
      tag: el.tagName.toLowerCase(),
      role: inferAccessibleRole(el),
      label: inferAccessibleLabel(el),
      x: cx,
      y: cy,
      rect: {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      },
    };
  }

  async function spaNavigate(opts = {}) {
    const rawTarget = String(opts.url || opts.path || '').trim();
    if (!rawTarget) return { ok: false, error: 'Missing `url` or `path` for spaNavigate' };

    let targetPath = rawTarget;
    if (/^https?:\/\//i.test(rawTarget)) {
      const parsed = new URL(rawTarget, location.origin);
      if (parsed.origin !== location.origin) {
        location.href = parsed.href;
        return { ok: true, crossOriginRedirect: true, url: parsed.href };
      }
      targetPath = parsed.pathname + parsed.search + parsed.hash;
    } else if (!targetPath.startsWith('/')) {
      targetPath = '/' + targetPath;
    }

    const staleSelector =
      opts.staleSelector ||
      '[data-testid="tracklist-row"], [data-virtualized-turn], [role="row"], article';
    const waitSelector = opts.waitSelector || '';
    const timeoutMs = Math.max(400, Math.min(25000, Number(opts.timeoutMs) || 8000));
    const started = nowMs();

    const curFull = location.pathname + location.search + location.hash;
    let markedStale = 0;
    if (curFull !== targetPath) {
      try {
        const oldNodes = origDocQSA.call(document, staleSelector);
        for (let i = 0; i < oldNodes.length; i++) {
          origSetAttr.call(oldNodes[i], 'data-wh-stale', '1');
          markedStale++;
        }
      } catch (_) {}
      window.history.pushState({}, '', targetPath);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }

    const freshQuery = waitSelector
      ? `${waitSelector}:not([data-wh-stale="1"])`
      : staleSelector
          .split(',')
          .map((s) => `${s.trim()}:not([data-wh-stale="1"])`)
          .join(', ');

    let ready = false;
    let freshCount = 0;
    while (nowMs() - started < timeoutMs) {
      try {
        const fresh = origDocQSA.call(document, freshQuery);
        if (fresh && fresh.length > 0) {
          freshCount = fresh.length;
          ready = true;
          break;
        }
      } catch (_) {}
      await new Promise((r) => window.setTimeout(r, 90));
    }

    return {
      ok: true,
      url: location.href,
      targetPath,
      markedStale,
      ready,
      freshCount,
      elapsedMs: Math.round(nowMs() - started),
    };
  }

  function readMediaState() {
    const mediaEls = [];
    const rawMedia = Array.from(origDocQSA.call(document, 'audio, video'));
    const attachedCount = rawMedia.length;
    for (const ref of playedMediaRefs) {
      const el = ref.deref();
      if (el && !rawMedia.includes(el)) rawMedia.push(el);
    }
    for (let i = 0; i < rawMedia.length; i++) {
      const m = rawMedia[i];
      mediaEls.push({
        tag: m.tagName.toLowerCase(),
        attached: i < attachedCount,
        paused: Boolean(m.paused),
        ended: Boolean(m.ended),
        muted: Boolean(m.muted),
        volume: Number.isFinite(m.volume) ? Math.round(m.volume * 1000) / 1000 : 1,
        currentTime: Number.isFinite(m.currentTime) ? Math.round(m.currentTime * 100) / 100 : 0,
        duration: Number.isFinite(m.duration) ? Math.round(m.duration * 100) / 100 : 0,
        playbackRate: m.playbackRate || 1,
        readyState: m.readyState,
        hasEmeMediaKeys: Boolean(m.mediaKeys),
        srcPreview: String(m.currentSrc || m.src || '').slice(0, 140),
      });
    }

    let mediaSession = null;
    try {
      if (navigator.mediaSession) {
        const md = navigator.mediaSession.metadata;
        mediaSession = {
          playbackState: navigator.mediaSession.playbackState || 'none',
          title: md ? md.title || '' : '',
          artist: md ? md.artist || '' : '',
          album: md ? md.album || '' : '',
          artwork: md && Array.isArray(md.artwork) && md.artwork[0] ? md.artwork[0].src || '' : '',
        };
      }
    } catch (_) {}

    const readTxt = (sel) => {
      const n = origDocQS.call(document, sel);
      return n ? (n.textContent || '').trim() : '';
    };
    const domPlayer = {
      title: readTxt(
        '[data-testid="context-item-info-title"], [data-testid="now-playing-widget"] [dir="auto"], yt-formatted-string.title.ytmusic-player-bar',
      ),
      artist: readTxt(
        '[data-testid="context-item-info-subtitles"], [data-testid="context-item-info-artist"], yt-formatted-string.byline.ytmusic-player-bar',
      ),
      positionText: readTxt('[data-testid="playback-position"], #left-controls .time-info'),
      durationText: readTxt('[data-testid="playback-duration"]'),
      playPauseLabel: '',
      isPlayingHint: false,
    };
    // A play/pause toggle labelled "Pause" means the player is playing (localized labels included).
    const toggle = origDocQS.call(
      document,
      '[data-testid="control-button-playpause"], #play-pause-button, .ytp-play-button',
    );
    if (toggle) {
      domPlayer.playPauseLabel = (
        toggle.getAttribute('aria-label') ||
        toggle.getAttribute('title') ||
        ''
      ).trim();
      domPlayer.isPlayingHint = /pause|tạm dừng|暂停|暫停|一時停止|일시정지|pausa|anhalten/i.test(
        domPlayer.playPauseLabel,
      );
    }

    const anyElementPlaying = mediaEls.some((m) => !m.paused && !m.ended);
    const sessionPlaying = Boolean(mediaSession && mediaSession.playbackState === 'playing');
    return {
      pageUrl: location.href,
      title: document.title,
      mediaElementCount: mediaEls.length,
      anyElementPlaying,
      playing: anyElementPlaying || sessionPlaying || domPlayer.isPlayingHint,
      mediaElements: mediaEls,
      mediaSession,
      domPlayer,
      note:
        !anyElementPlaying && domPlayer.isPlayingHint
          ? 'Player UI says playing but no visible media element is: audio lives in a detached element created before the harness attached. Trust `playing` / domPlayer.'
          : undefined,
    };
  }

  Object.defineProperty(window, '__PMS_HARNESS__', {
    configurable: true,
    enumerable: false,
    writable: false,
    value: {
      version: '3.2.1',
      drainGmXhrQueue,
      progressGmXhr,
      resolveGmXhr,
      captureBlueprint,
      inspectSelector,
      snapshotLayoutTargets,
      snapshotInteractive,
      resolveActionTarget,
      spaNavigate,
      readMediaState,
      scrollToStable,
      sweepVirtualized,
      recordMutations,
      exportFixture,
      executeCompiledUserscript,
      auditSelectors,
      teardownUserscript,
      triggerMenuCommand,
      registerAsyncTask,
      takeAsyncEval,
      getClipboardLog(clear = false) {
        const out = clipboardLog.slice();
        if (clear) clipboardLog.length = 0;
        return out;
      },
      getPageErrorLog(clear = false) {
        const out = pageErrorLog.slice();
        if (clear) pageErrorLog.length = 0;
        return out;
      },
      getNetLog(opts = {}) {
        const filter = opts.filter ? String(opts.filter).toLowerCase() : '';
        const items = filter
          ? netLog.filter((n) => n.url.toLowerCase().includes(filter) || n.method.toLowerCase().includes(filter))
          : netLog.slice();
        if (opts.clear) netLog.length = 0;
        return items;
      },
      getJsonCache(filter = '') {
        const q = String(filter || '').toLowerCase();
        const items = q ? jsonCache.filter((j) => j.url.toLowerCase().includes(q)) : jsonCache;
        return items.map((j) => ({
          at: j.at,
          method: j.method,
          url: j.url,
          status: j.status,
          topKeys: j.topKeys,
          data: optsOrSliceJson(j.data),
        }));
      },
      getConsoleLog(clear = false) {
        const out = consoleLog.slice();
        if (clear) consoleLog.length = 0;
        return out;
      },
      getCspViolations() {
        return cspViolations.slice();
      },
    },
  });
})();
