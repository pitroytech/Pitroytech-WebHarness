# Bản Đồ Tính Năng — Pitroytech WebHarness SDK v3.1 (`FEATURE_MAP_WEB_HARNESS.md`)

> Tài liệu ánh xạ chi tiết từng tính năng sang đúng file và cụm hàm phục vụ bảo trì & nâng cấp nhanh (tuân thủ quy tắc toàn cục).
> **Cập nhật gần nhất:** `2026-11-27` (`v3.1.0` / AIO `v10.3.2`).

---

## 1. `web-harness/harness_preload.js` (In-Page X-Ray, Sweep, Clipboard & GM Sandbox)

| Cụm hàm / Module | Tính năng phụ trách |
| :--- | :--- |
| `maskAsNative()`, `cloakedToString()` | Ngụy trang chữ ký `Function.prototype.toString` (`[native code]`) bằng `WeakMap` cho toàn bộ các hàm hook DOM, Network, Clipboard, Event. |
| `findSandboxFromStack()`, `runInSandboxContext()` | Theo dõi ngữ cảnh `currentSandbox` và đối chiếu `pms-userscript-<id>.user.js` trong stack trace để quy thuộc chính xác lỗi async, DOM tạo mới và listener. |
| **Page vs Sandbox Error Baseline** (`pageErrorLog`, `pushPageError`, `isBenignBrowserNotice`) | Tách bạch lỗi cấp trang xảy ra trước khi tiêm (`preExistingPageErrors`), lỗi phát sinh mới (`newPageErrorsDuringRun`, gắn nhãn `benignBrowserNotice` cho `ResizeObserver loop`), và lỗi thuộc về script (`sandboxErrors`). |
| **Continuous Sandbox DOM Tracking** (`origCreateElement`, `origCreateElementNS`, `sandboxNodeRefs`, `collectConnectedSandboxNodes`) | Ghi nhận qua `WeakRef` mọi phần tử DOM do script tạo ra ở **bất kỳ độ sâu nào** trong cây trang (kể cả sau `settleMs`) và tự động gỡ sạch 100% khi gọi `teardownUserscript()`. |
| **Smart Selector Audit & Post-Scroll Re-Audit** (`recordSelectorHit`, `classifySelectorAudit`, `auditSelectors`) | Phân loại các selector có `maxMatches === 0` thành `selfProbes`, `stateProbes`, và `deadSelectors`; `auditSelectors(scriptId)` cho phép đọc lại audit sau khi Worker cuộn/mở panel động. |
| **Deep Inspector & Shadowed `.style` Detector** (`inspectSelector`, `snapshotLayoutTargets`) | Đo hình học, khả năng che khuất, React Fiber, CSS typography & box đã phân giải (`textWrap`, `whiteSpace`, `lineHeight`, `boxDecorationBreak`, `paddingLeft/Right`, `marginLeft/Right`), và gắn cờ `shadowedStyleProp` khi Custom Element che khuất `.style` (`!(el.style instanceof CSSStyleDeclaration)`). |
| **Clipboard Interceptor** (`pushClipboardRecord`, `getClipboardLog`) | Chặn và giải mã ở chế độ ẩn cả 4 kênh sao chép: `navigator.clipboard.write(ClipboardItem)` (đọc Blob `text/html`, `text/plain`), `navigator.clipboard.writeText`, sự kiện `document.execCommand('copy')`, và `GM_setClipboard`. |
| **Virtualized Scroll & Geometry Engine** (`scrollToStable`, `sweepVirtualized`, `snapshotLayoutTargets`) | `scrollToStable()` hội tụ toạ độ phần tử chống trôi do `TALVT` (kèm timeout fallback `45ms` chống kẹt `requestAnimationFrame` trên tab nền); `sweepVirtualized()` tự dò scroll container, cuộn hết trang chờ chiều cao ổn định và gom phần tử khử trùng lặp. |
| **SingleFile-Grade Fixture Exporter** (`collectAccessibleCssText`, `exportFixture`) | Nhúng phẳng toàn bộ `CSSStyleSheet.cssRules` truy cập được vào `<style data-pms-inlined-sheets>` trước khi lọc bỏ `<script>`, giúp bản chụp HTML offline bảo toàn 100% bố cục. |
| **Tampermonkey Sandbox & Pre-Scroll** (`executeCompiledUserscript`, `teardownUserscript`, `triggerMenuCommand`) | Hỗ trợ `opts.preScroll` (px hoặc CSS selector, đợi ~400ms kích hoạt lazy-load trước khi tiêm/chờ `settleMs`); cung cấp đầy đủ `GM_*` (`GM_xmlhttpRequest` SSE, `GM_setClipboard`, `exportFunction`, `cloneInto`) và kiểm toán `compatWarnings`. |

---

## 2. `app/src-tauri/src/aio/web_harness.rs` (Rust Native Host, Anti-Bot Gate & Multi-Agent Router)

| Cụm hàm / Endpoint | Tính năng phụ trách |
| :--- | :--- |
| `classify_domain_risk()`, `resolve_profile_dir_checked()` | Cổng an toàn Anti-Bot 3 tầng (`TrustedAio`, `RedAntiBot`, `NeutralUnknown`); hỗ trợ `--profile auto`, `isolated`, `burner:<name>`, `shared`. |
| `qualify_tab_id(ns, tab_id)`, `TabInfo { owner_ns, ... }` | Cô lập tab theo namespace của từng Worker (`--ns`); `POST /close` hỗ trợ cả `all: true` lẫn `tabId: "all" \| "*"` và chỉ đóng tab thuộc cùng `owner_ns` trừ khi có `forceAllNamespaces`. |
| `POST /open` (`ensure: true`, Adaptive SPA Ready, `.show()` Unthrottling) | Mở mới hoặc tái sử dụng tức thời (`<5ms`) tab đang sống; gọi tường minh `wv.show()` trên child WebView2 để giữ `IsVisible = TRUE` bên trong cửa sổ cha off-screen `(-16000, -16000)`; mặc định `waitReadyMs: 18000` (clamp `60000`), trả kèm `"partialReady": true` nếu SPA chậm. |
| `POST /viewport` | Đổi kích thước cửa sổ ngầm và toàn bộ bounds của WebView động (`LogicalSize` / `PhysicalSize`) ngay giữa phiên làm việc để test responsive & sidebar. |
| `POST /eval`, `eval_async_in_tab()` | Biên dịch hàm thực thi ở tầng C++ `ICoreWebView2::ExecuteScript` theo `wrapMode` (`"expr"` vs `"body"`) do SDK xác thực. |
| `POST /blueprint`, `POST /query`, `POST /sweep` | Gắn nhãn `_trust: "untrusted_web_dom"` trên dữ liệu DOM thô từ trang web để chống Prompt Injection vào ngữ cảnh LLM. |
| `POST /inject`, `POST /audit-selectors`, `POST /clipboard`, `POST /layout-snapshot` | Điều phối tiêm Userscript (`preScroll` + `settleMs`), đọc lại `selectorAudit` mới nhất sau cuộn/mở panel, đọc/xóa Clipboard và chụp hình học phục vụ `layout-diff`. |
| `start_gm_xhr_pump()`, `execute_gm_xhr_into_webview()`, `validate_gm_xhr_url()` | Cầu nối mạng miễn nhiễm CORS/CSP có bảo vệ chống SSRF, hỗ trợ streaming SSE theo chunk và whitelist `--allow-local-ports`. |

---

## 3. `web-harness/sdk.mjs` & `web-harness/pms-harness.mjs` (Client SDK & PowerShell-Proof CLI)

| Cụm hàm / Lệnh | Tính năng phụ trách |
| :--- | :--- |
| `findLatestBuiltExe()`, `defaultConfigFile()`, `loadSiteKnowledge()`, `ensureDaemon()`, `closeAll()` (`sdk.mjs`) | Hỗ trợ biến môi trường độc lập (`WEB_HARNESS_CONFIG`, `WEB_HARNESS_PORT`, `WEB_HARNESS_TOKEN`, `WEB_HARNESS_BIN`, `WEB_HARNESS_NS`); `loadSiteKnowledge()` / CLI `knowledge [<domain>]` tra cứu offline tức thì `site-knowledge.json`; quét tự động `dist/` của repo gốc & worktree. |
| `resolveAutoWaitSelector()`, `open()` (`sdk.mjs` / `--auto-wait`) | Mặc định `waitReadyMs = 18000`; tự điền `waitSelector` chuẩn 2026 cho `chatgpt.com`, `claude.ai`, `gemini.google.com`, `grok.com` khi bật `autoWait: true` / `--auto-wait`. |
| **Poka-Yoke `eval(arg1, arg2)` & `classifyJsWrapMode()`** (`sdk.mjs`) | Tự unwrap `{ js, ...opts }`, hỗ trợ `opts.waitMs` → `opts.timeoutMs`, ném `TypeError` chuẩn `[WHAT] / [WHY] / [FIX]` nếu truyền nhầm `eval(tabId, js)`, và dùng `AsyncFunction` phân biệt biểu thức/IIFE vs `--body`. |
| `diagnoseUserscript()`, `auditSelectors()` (`sdk.mjs` / CLI) | Truyền `preScroll` (`--pre-scroll <px|sel>`) vào `diagnose` / `layout-diff`; thêm lệnh `audit-selectors [--id <scriptId>]` đọc lại `selectorAudit`. |
| `withTabAutoReopen()` (`sdk.mjs`) | Tự động mở lại `--url <fallback>` nếu tab bị đóng hoặc host vừa khởi động lại. |
| `layoutDiff()` (`sdk.mjs` / CLI `layout-diff`) | Chụp hình học & CSS typography/box của phần tử mục tiêu trước/sau khi tiêm script và tính bảng chênh lệch `deltas`. |
| `applyPick()`, `emitJson()` (`pms-harness.mjs`) | Lọc kết quả JSON theo đường dẫn chấm (`--pick`), lưu trực tiếp file UTF-8 không BOM (`--out`) kèm bản tóm tắt gọn, và xuất thống nhất mọi JSON (`ok: true/false`) ra `stdout`. |
