# Bản Đồ Tính Năng — Pitroytech WebHarness SDK v3.2 (`FEATURE_MAP_WEB_HARNESS.md`)

> Tài liệu ánh xạ chi tiết từng tính năng sang đúng file và cụm hàm phục vụ bảo trì & nâng cấp nhanh (tuân thủ quy tắc toàn cục).
> **Cập nhật gần nhất:** `2026-11-27` (`v3.2.0` / AIO `v10.3.5`).

---

## 1. `web-harness/harness_preload.js` (In-Page X-Ray, `@ref` Snapshot, SPA/Media, Sweep & GM Sandbox)

| Cụm hàm / Module | Tính năng phụ trách |
| :--- | :--- |
| `maskAsNative()`, `cloakedToString()` | Ngụy trang chữ ký `Function.prototype.toString` (`[native code]`) bằng `WeakMap` cho toàn bộ các hàm hook DOM, Network, Clipboard, Event. |
| **Agent-Browser `@e1..@eN` Snapshot & Action Resolver** (`snapshotInteractive`, `resolveActionTarget`, `isCaptchaOrBotChallengeNode`, `isPlanLockedNode`) | Quét phần tử tương tác (kể cả trong open Shadow DOM), gán `data-wh-ref="eN"` + `WeakRef` trả về `treeText` siêu nén (~90% ít token hơn HTML); tự cuộn vào vùng nhìn và chặn cứng `CAPTCHA_GATE_BLOCKED` & `PLAN_LOCK_GUARD`. |
| **SPA Anti-Stale Navigation & Media Telemetry** (`spaNavigate`, `readMediaState`) | Gắn cờ `data-wh-stale="1"` trước `history.pushState` + `popstate` và đợi hàng mới `:not([data-wh-stale="1"])`; đọc đồng bộ `<audio>/<video>`, cờ Widevine EME `hasEmeMediaKeys`, `navigator.mediaSession` và thanh phát nhạc DOM. |
| **OverlayScrollbars & Virtualized Scroll Engine** (`detectPrimaryScrollContainer`, `scrollToStable`, `sweepVirtualized`) | Tự động nhận diện `[data-overlayscrollbars-viewport]` (Spotify, Notion, Linear) lẫn `.thread-scroll-container` (`TALVT`), cuộn hội tụ toạ độ chống kẹt `rAF` off-screen và khử trùng lặp phần tử. |
| **Continuous Sandbox DOM Tracking & Selector Audit** (`sandboxNodeRefs`, `collectConnectedSandboxNodes`, `classifySelectorAudit`, `auditSelectors`) | Ghi nhận qua `WeakRef` mọi phần tử do Userscript tạo ra ở bất kỳ độ sâu nào trong cây React/Polymer, gỡ sạch 100% khi `teardownUserscript()`, và phân loại `deadSelectors` vs `selfProbes` vs `stateProbes`. |
| **Deep Inspector, Clipboard & SingleFile Exporter** (`inspectSelector`, `snapshotLayoutTargets`, `getClipboardLog`, `exportFixture`) | Đo hình học, React Fiber, CSS typography/box, phát hiện `shadowedStyleProp` (`<yt-attributed-string>`), bắt 4 kênh Clipboard ngầm và nhúng phẳng `CSSStyleSheet.cssRules` vào HTML offline. |

---

## 2. `app/src-tauri/src/aio/web_harness.rs` (Rust Native Host, CDP Bridge, Navigator Bar & Safety Gates)

| Cụm hàm / Endpoint | Tính năng phụ trách |
| :--- | :--- |
| `classify_domain_risk()`, `resolve_profile_dir_checked()` | Cổng an toàn Anti-Bot 3 tầng (`TrustedAio`, `RedAntiBot`, `NeutralUnknown`); hỗ trợ `--profile auto`, `isolated`, `burner:<name>`, `shared`. |
| **Autoplay Unlock & Off-Screen Unthrottling** (`POST /open`) | Truyền `--autoplay-policy=no-user-gesture-required` cho mọi WebView2 con và gọi `wv.show()` (`IsVisible = TRUE`) để không bao giờ bị chặn phát âm thanh hoặc bóp `rAF`/Timer. |
| **Collapsible Studio Navigator Bar** (`GET /ui/nav`, `POST /nav`, `ensure_nav_webview_mounted`, `layout_tabs_in_host`) | Gắn thanh điều hướng `40px` (`wh-nav`: `← Lùi`, `→ Tiến`, `↻ Tải lại`, `⌂ Home`, chuyển Tab, ô URL, `Ẩn thanh`, `Ẩn nền`) khi `visible == true`; tự thu về `0px` khi bấm `Ẩn thanh` (`navBar: false`) hoặc khi chạy nền off-screen để bảo toàn 100% khung nhìn chuẩn của App. |
| **Native WebView2 CDP Bridge & Trusted Input** (`call_cdp_safe`, `is_allowed_cdp_method`, `POST /cdp`, `POST /act`) | Gọi `ICoreWebView2::CallDevToolsProtocolMethod` bất đồng bộ không khóa UI thread với allowlist an toàn (`Input.*` mang `isTrusted = true`, `Page.captureScreenshot` chụp cả Canvas/WebGL, `DOM.getDocument` `pierce: true` xuyên closed Shadow DOM, `Accessibility.getFullAXTree`) và chặn mọi can thiệp Cookie/TLS/Proxy. |
| `POST /a11y-snapshot`, `POST /spa-nav`, `POST /media-state`, `POST /blueprint`, `POST /query`, `POST /sweep` | Điều phối cây tương tác `@eN`, chuyển trang SPA chống DOM cũ, đọc trạng thái Media/EME và gắn nhãn `_trust: "untrusted_web_dom"`. |
| `start_gm_xhr_pump()`, `validate_gm_xhr_url()` | Cầu nối mạng `GM_xmlhttpRequest` hỗ trợ streaming SSE kèm tường lửa chống SSRF bảo vệ cổng nội bộ. |

---

## 3. `web-harness/sdk.mjs` & `web-harness/pms-harness.mjs` (Client SDK & PowerShell-Proof CLI)

| Cụm hàm / Lệnh | Tính năng phụ trách |
| :--- | :--- |
| `loadSiteKnowledge()`, `resolveAutoWaitSelector()` (`sdk.mjs`) | Tra cứu offline `<2ms` kho tri thức `site-knowledge.json` v3.2 (bao gồm `open.spotify.com`) và tự động điền `waitSelector` khi bật `--auto-wait`. |
| `a11ySnapshot()`, `act()`, `cdp()`, `screenshot()`, `spaNavigate()`, `mediaState()`, `nav()` | Bộ API & CLI v3.2 cho tương tác phần cứng `isTrusted=true`, chụp ảnh màn hình/Canvas qua CDP, điều hướng SPA và bật/tắt thanh Navigator (`--navbar true\|false`). |
| `sessionStatus()`, `saveSessionBundle()`, `loadSessionBundle()`, `createHarnessClient()` | Kiểm tra chế độ lưu bền vững của `--profile`, đếm/xuất/nạp cookies JS + `localStorage` + `sessionStorage` (`session status\|save\|load`) phục vụ chia sẻ phiên xuyên cuộc trò chuyện. |
| **Poka-Yoke `eval(arg1, arg2)` & `classifyJsWrapMode()`** (`sdk.mjs`) | Chặn lỗi ngược tham số `.eval(tabId, js)` và tự phân biệt biểu thức/async IIFE vs statement body (`--body`). |
| `layoutDiff()`, `applyPick()`, `emitJson()` (`pms-harness.mjs`) | Đo chênh lệch hình học trước/sau khi tiêm Userscript, lọc JSON bằng `--pick` và ghi trực tiếp UTF-8 không BOM qua `--out`. |
