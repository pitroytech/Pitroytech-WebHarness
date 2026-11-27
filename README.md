# Pitroytech WebHarness SDK `v3.2.0`

> **Bộ công cụ giải phẫu DOM thực tế, cầu nối CDP phần cứng (`isTrusted=true`), cây tham chiếu `@e1..@eN` siêu tiết kiệm token, quét cuộn ảo hóa (`TALVT` / `OverlayScrollbars`), thanh Navigator Studio thu gọn và kiểm thử Tampermonkey Userscript miễn nhiễm CSP trên Microsoft Edge WebView2 (Tauri v2).**
>
> *Zero-dependency Node.js Client SDK & PowerShell-proof CLI + Drop-in Tauri v2 Rust Host (`pitroytech-web-harness-host`).*

---

## 1. WebHarness Giải Quyết Đúng Những Bài Toán Gì? (100% Đã Kiểm Chứng Thực Chiến)

Khác với JSDOM (không có layout thật) hoặc trình duyệt điều khiển lộ liễu qua WebDriver/CDP truyền thống (tốn hàng chục nghìn token HTML thô, dễ vướng CSP `unsafe-eval`, `TrustedTypes`, bị chặn Autoplay âm thanh hoặc xung đột tab khi chạy nhiều AI Agent song song), **Pitroytech WebHarness `v3.2.0`** vận hành theo kiến trúc 3 lớp:

1. **Stealth Off-Screen Real Chromium Layout + Mở Khóa Autoplay & Thanh Navigator Studio Thu Gọn:**
   - Cửa sổ host đặt ngoài màn hình `(-16000, -16000)` kèm `WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE` và `.show()` (`IsVisible = TRUE`) + `--autoplay-policy=no-user-gesture-required` để WebView2 tính toán 100% bố cục thật và phát âm thanh/EME mượt mà không cần thao tác tay.
   - Khi mở ở chế độ hiển thị thử nghiệm (`--visible true`), tự gắn **Thanh Điều Hướng Studio (`40px`)** trên đỉnh (`← Lùi`, `→ Tiến`, `↻ Tải lại`, `⌂ Home`, chuyển Tab, ô URL, `Ẩn thanh` về `0px` như khi ra App, `Ẩn nền`).
2. **Cầu Nối Native WebView2 CDP (`POST /cdp`) & Tương Tác Phần Cứng `isTrusted=true` (`a11y` + `act`):**
   - Lấy cảm hứng từ thế hệ trình duyệt cho Agent 2026 (`agent-browser` `@ref`), lệnh `a11y` xuất danh sách phần tử tương tác `@e1..@eN` giảm **~90% token** so với HTML thô.
   - Lệnh `act click|type|key|wheel @eN` gọi trực tiếp `ICoreWebView2::CallDevToolsProtocolMethod` (`Input.dispatchMouseEvent`, `Input.insertText`, `Input.dispatchKeyEvent`) mang cờ **`isTrusted = true`** của phần cứng, chụp được ảnh Canvas/WebGL qua `screenshot` (`Page.captureScreenshot`), xuyên qua closed Shadow DOM (`DOM.getDocument({ pierce: true })`), đồng thời tích hợp sẵn tường chặn an toàn **`CAPTCHA_GATE_BLOCKED`** & **`PLAN_LOCK_GUARD`**.
2. **Thực Thi Bất Đồng Bộ Miễn Nhiễm CSP & `TrustedTypes`:**
   - Biên dịch hàm thực thi trực tiếp ở tầng C++ `ICoreWebView2::ExecuteScript` thay vì `new Function` / `eval` trong trang — chạy mượt 100% trên cả các trang khóa chặt `unsafe-eval` và `require-trusted-types-for 'script'` (như YouTube, GitHub, Google Workspace).
   - Toàn bộ hàm hook DOM/Network/Clipboard đều ngụy trang chữ ký `[native code]` qua `WeakMap` (`maskAsNative`).
3. **Cô Lập Đa Agent Tuyệt Đối (`--ns <worker>` & `open --ensure` `< 5ms`):**
   - Nhiều AI Worker chạy song song mỗi bên một `--ns` riêng; lệnh `close --ns <worker> --all` chỉ đóng tab của đúng Worker đó, không bao giờ phá phiên của Agent khác.
   - `open <url> --ensure` tái sử dụng tức thì tab đang mở trong `< 5ms` mà không tải lại trang.
4. **Hộp Cát Tampermonkey `GM_*` Đầy Đủ + Dọn Sạch 100% DOM Trong Cây React (`WeakRef`):**
   - Giả lập trọn vẹn `GM_xmlhttpRequest` (hỗ trợ streaming SSE qua Rust kèm tường lửa chống SSRF), `GM_setClipboard`, `GM_getValue/setValue`, `GM_addStyle`, `GM_addElement`, `GM_registerMenuCommand`, `exportFunction`, `cloneInto`.
   - Theo dõi mọi node do Userscript tạo ra bằng `WeakRef` ở bất kỳ độ sâu nào trong cây React/Polymer và gỡ sạch 100% khi `teardown` hoặc nạp lại bản sửa mới; phân loại thông minh `selectorAudit` (`deadSelectors` vs `selfProbes` vs `stateProbes`) và hỗ trợ `--pre-scroll <px|selector>` cho thành phần lazy-load Below-the-Fold.
5. **Quét Danh Sách Ảo Hóa (`sweep`), So Sánh Hình Học (`layout-diff`), Bắt Clipboard 4 Kênh & Xuất Fixture SingleFile:**
   - `sweep`: Tự dò khung cuộn thật (`.thread-scroll-container`...), cuộn từng bước chờ chiều cao `TALVT` ổn định và khử trùng lặp phần tử.
   - `layout-diff`: Đo chênh lệch `left / width / right / scrollWidth`, độ rộng từng cột bảng và CSS typography/box (`textWrap`, `whiteSpace`, `lineHeight`, `padding`, `margin`) trước và sau khi tiêm Userscript chỉ bằng 1 lệnh.
   - `query`: Tự động phát hiện cờ `shadowedStyleProp: true` khi Custom Element của Polymer/Lit (như `<yt-attributed-string>` trên YouTube) che khuất `HTMLElement.prototype.style`.
   - `clipboard`: Chặn và giải mã ở chế độ ẩn cả 4 kênh (`navigator.clipboard.write(ClipboardItem)`, `writeText`, `execCommand('copy')`, `GM_setClipboard`) mà không làm bẩn clipboard thật của máy người dùng.
   - `export-fixture`: Nhúng phẳng toàn bộ `CSSStyleSheet.cssRules` vào thẻ `<style>` nội tuyến để test offline 100%.
6. **Cổng Bảo Vệ Anti-Bot 3 Tầng (`ANTI_BOT_GUARD`) & Ranh Giới Tin Cậy (`_trust`):**
   - Tự động chặn `--profile auto/shared` trên nhóm trang Đỏ chống bot gắt (`taobao`, `tmall`, `1688`, `jd`, `shopee`, `lazada`, `amazon`, `facebook`, `tiktok`, ngân hàng/crypto...) để bảo vệ tài khoản chính của người dùng.
   - Gắn nhãn `_trust: "untrusted_web_dom"` lên mọi dữ liệu DOM trả về từ `blueprint`, `query`, `sweep` để phòng chống Prompt Injection đối với LLM.
7. **Kho Tri Thức DOM & API 2026 Đã Kiểm Chứng (`site-knowledge.json`):**
   - Tra cứu offline tức thì (`< 2ms`) qua `node web-harness/pms-harness.mjs knowledge [domain]`: cung cấp bộ selector chuẩn 2026, `modeGuard` (`Chat` vs `Work`/`Cowork`/`Tasks`), endpoint hạn mức phiên (`quotaApi`), và danh sách bẫy thực chiến trên `chatgpt.com`, `claude.ai`, `gemini.google.com`, `grok.com`, `google.com?udm=50`, `youtube.com`.

---

## 2. Cấu Trúc Kho Mã Nguồn

```text
Pitroytech-WebHarness/
├── web-harness/
│   ├── INDEX.md                   # Chỉ mục tra cứu nhanh cho AI Agent & Developer (<= 110 dòng)
│   ├── SPEC_AND_GUIDE.md          # Đặc tả kỹ thuật chi tiết & Playbook Đa Agent Tiết Kiệm Token
│   ├── FEATURE_MAP_WEB_HARNESS.md # Bản đồ ánh xạ tính năng -> cụm hàm
│   ├── pms-harness.mjs            # CLI chuẩn UTF-8 JSON (an toàn tuyệt đối trên Windows PowerShell 5.1)
│   ├── sdk.mjs                    # Node.js ESM Client SDK (0 dependency, Poka-Yoke eval)
│   ├── harness_preload.js         # In-Page X-Ray, Virtualized Sweep, Clipboard & GM_* Runtime
│   ├── site-knowledge.json        # Kho tri thức selector, API & bẫy DOM 2026 đã kiểm chứng
│   └── reports/                   # Các báo cáo giải phẫu DOM & kinh nghiệm thực chiến đã ẩn danh hóa
├── rust-host/                     # Crate Rust độc lập nhúng vào mọi ứng dụng Tauri v2 (Windows WebView2)
│   ├── Cargo.toml
│   ├── README.md
│   └── src/lib.rs
├── sensors/
│   └── check-eval-callers.mjs     # Bộ quét tĩnh bắt lỗi truyền ngược tham số .eval(tabId, js)
└── test/
    └── run-tests.mjs              # Bộ kiểm thử tự động SDK, CLI, Preload, Sensor & Quét bảo mật
```

---

## 3. Bắt Đầu Nhanh (Quickstart)

### Yêu cầu
- **Node.js `>= 18`** (không cần `npm install` bất kỳ thư viện ngoài nào — `0` runtime dependencies).
- **Host thực thi WebView2**: Mọi ứng dụng Tauri v2 trên Windows tích hợp crate [`rust-host/`](rust-host/README.md) (hoặc **Pitroytech Multi AI Search / AIO** có sẵn cờ `--headless-harness`).

### Chạy kiểm thử tự động & Tra cứu tri thức Offline (Không cần mở trình duyệt)

```powershell
# Chạy toàn bộ bộ test đơn vị, Poka-Yoke SDK, kiểm tra cú pháp & quét bảo mật
npm test

# Tra cứu tức thì (<2ms) selector, modeGuard, API hạn mức & bẫy DOM 2026 đã kiểm chứng
node web-harness/pms-harness.mjs knowledge
node web-harness/pms-harness.mjs knowledge chatgpt.com
node web-harness/pms-harness.mjs knowledge claude.ai
```

### Sử dụng CLI với Host WebView2 đang chạy

Bạn có thể kết nối tới Host tự động qua tệp `web-harness.json` (`%LOCALAPPDATA%\Pitroytech WebHarness\web-harness.json` hoặc `%LOCALAPPDATA%\Pitroytech AIO\web-harness.json`) hoặc cấu hình tường minh bằng biến môi trường:
- `WEB_HARNESS_CONFIG`: Đường dẫn tới tệp `web-harness.json`
- `WEB_HARNESS_BIN`: Đường dẫn tới file `.exe` của ứng dụng Tauri v2 hỗ trợ `--headless-harness`
- `WEB_HARNESS_PORT` & `WEB_HARNESS_TOKEN`: Kết nối trực tiếp qua cổng/token
- `WEB_HARNESS_NS` (hoặc `--ns <worker>`): Cô lập namespace cho từng Agent

```powershell
# 1. Kiểm tra kết nối Daemon
node web-harness/pms-harness.mjs ping

# 2. Mở trang ở chế độ ẩn với namespace riêng & chờ SPA tự động
node web-harness/pms-harness.mjs open "https://chatgpt.com/" --ns scout1 --tab gpt --ensure --auto-wait --viewport 1440x900

# 3. Chụp bản đồ kiến trúc DOM & lưu thẳng ra file UTF-8 sạch (tránh lỗi UTF-16 của PowerShell '>')
node web-harness/pms-harness.mjs blueprint --ns scout1 --tab gpt --out scratch/blueprint.json

# 4. Soi phần tử sâu kèm React Fiber, Computed Styles & kiểm tra shadowedStyleProp
node web-harness/pms-harness.mjs query "yt-attributed-string, table" --ns scout1 --tab gpt --react --html

# 5. Bơm kiểm thử Userscript + cuộn mồi kích hoạt lazy-load + đo chênh lệch bố cục bảng
node web-harness/pms-harness.mjs diagnose "my-script.user.js" --ns scout1 --tab gpt --id my-us --settle 2500
node web-harness/pms-harness.mjs layout-diff "my-script.user.js" --ns scout1 --tab gpt --target "table"

# 6. Dọn sạch DOM/Observer của script & đóng toàn bộ tab thuộc namespace scout1
node web-harness/pms-harness.mjs teardown --ns scout1 --tab gpt
node web-harness/pms-harness.mjs close --ns scout1 --all
```

---

## 4. Sử Dụng Qua Node.js ESM SDK (`sdk.mjs`)

```js
import { WebHarnessClient, loadSiteKnowledge } from '@pitroytech/web-harness';

// 1. Đọc tri thức DOM 2026 offline trước khi mở tab
const gptSpec = loadSiteKnowledge('chatgpt.com');
console.log(gptSpec.site.composerSelector, gptSpec.site.traps);

// 2. Điều khiển tab WebView2 cô lập theo namespace
const client = new WebHarnessClient({ ns: 'worker-alpha' });
await client.open('https://example.com', { tabId: 'demo', ensure: true, viewport: '1440x900' });

// Poka-Yoke eval(js, opts): tự động phân biệt biểu thức / async IIFE vs multi-statement body
const { result } = await client.eval(
  `(async () => ({ title: document.title, width: window.innerWidth }))()`,
  { tabId: 'demo' },
);
console.log(result);

await client.closeAll();
```

---

## 5. Nhúng Vào Ứng Dụng Tauri v2 Bất Kỳ (`rust-host/`)

Xem hướng dẫn chi tiết 3 bước tại **[rust-host/README.md](rust-host/README.md)**. Crate `pitroytech-web-harness-host` biên dịch độc lập sạch 100% (`cargo test`), không phụ thuộc mã nội bộ của bất kỳ dự án riêng nào.

---

## 6. Tài Liệu Chuyên Sâu Cho AI Agents & Đội Ngũ Kỹ Thuật

- **[web-harness/INDEX.md](web-harness/INDEX.md)** — Bảng tra cứu nhanh dưới 110 dòng (nạp đầu phiên cho AI Agent).
- **[web-harness/SPEC_AND_GUIDE.md](web-harness/SPEC_AND_GUIDE.md)** — Đặc tả kiến trúc đầy đủ & Playbook Đa Agent *Scout → Fixer → Independent Evaluator* giúp tiết kiệm 75–80% token ngữ cảnh.
- **[web-harness/FEATURE_MAP_WEB_HARNESS.md](web-harness/FEATURE_MAP_WEB_HARNESS.md)** — Bản đồ ánh xạ từng tính năng sang cụm hàm nguồn.
- **[web-harness/reports/](web-harness/reports/)** — Kho lưu trữ các ca giải phẫu DOM thực tế (`TALVT` virtualization, Polymer `.style` shadowing, Anti-Bot & CSP audit).

---

## Giấy Phép (License)

Phát hành theo giấy phép [MIT License](LICENSE) — © 2026 **PitroyTech**.
