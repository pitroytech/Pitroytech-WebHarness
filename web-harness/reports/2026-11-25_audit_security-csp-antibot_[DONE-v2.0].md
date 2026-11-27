# [DONE-v2.0] Đánh Giá An Toàn & Danh Mục Nâng Cấp Kiến Trúc `pms-web-harness`

> **Trạng thái:** ✅ **ĐÃ CẬP NHẬT HOÀN TẤT TRONG `WebHarness v2.0` (`v9.95`)** — và nâng cấp tiếp phần nhúng CSS cho `export-fixture` ở `v2.1` (`v9.96`).
> **Ngày ghi nhận:** `2026-11-25`
> **Nguồn gốc:** Bản kiểm toán kỹ thuật gốc (`AGENT_CONTEXT/WEB_HARNESS_AUDIT_AND_UPGRADES.md`).

---

## 0. CỔNG BẮT BUỘC TRƯỚC KHI CHẠY: Kiểm Tra Loại Site & Cảnh Báo Anti-Bot

> **QUY TẮC SỐNG CÒN**: `pms-harness.mjs open` mặc định dùng `profile: "auto"` (kế thừa trực tiếp cookie/phiên đăng nhập thật của người dùng) đồng thời tiêm `harness_preload.js` ghi đè `window.fetch`, `XMLHttpRequest`, `Element.prototype.attachShadow`, `console.*` ngay tại `document-start`. Nhiều hệ thống Anti-Bot kiểm tra `Function.prototype.toString()` (`[native code]`) và hành vi tự động hoá — nếu chạy thẳng trên nick chính có thể gây **khoá tài khoản (ban nick), đóng băng phiên mua hàng, hoặc ép xác minh bảo mật**.

Trước bất kỳ lệnh `open` / `diagnose` nào, AI Agent **PHẢI phân loại trang mục tiêu**:

| Phân nhóm | Dấu hiệu / Ví dụ điển hình | Quy tắc bắt buộc cho AI Agent |
| :--- | :--- | :--- |
| **NHÓM ĐỎ (Anti-Bot gắt / Rủi ro bay nick cao)** | - TMĐT Á/Âu chống bot nặng: `taobao.com`, `tmall.com`, `1688.com`, `jd.com`, `pinduoduo`, `shopee`, `amazon`<br>- Mạng xã hội & tuyển dụng: `linkedin.com`, `facebook.com`, `instagram.com`, `tiktok.com`, `x.com` (khi quét lặp)<br>- Tài chính / Ngân hàng / Crypto / Thanh toán<br>- Site có `baxia`/`sufei`, DataDome, PerimeterX, Kasada, Akamai, Cloudflare Turnstile | **1. DỪNG LẠI & CẢNH BÁO NGAY CHO NGƯỜI DÙNG TRƯỚC KHI CHẠY.**<br>**2. Tuyệt đối KHÔNG tự chạy `--profile auto` trên nick chính.**<br>**3. Hỏi người dùng chọn 1 trong 3 cách an toàn:**<br>  • Chạy **không đăng nhập** (`--profile isolated`) nếu dữ liệu xem công khai;<br>  • Dùng **nick ảo / tài khoản phụ (`--profile burner:<name>`)**;<br>  • Người dùng tự lưu 1 file HTML/JSON mẫu từ trình duyệt thường để Agent làm việc **100% Offline**.<br>**4. Không spam reload/loop; gặp Captcha phải dừng báo người dùng ngay.** |
| **NHÓM VÀNG (Có tài khoản + CSP/Rate-limit vừa)** | `youtube.com`, `chatgpt.com`, `claude.ai`, `grok.com`, `gemini.google.com`, `reddit.com`, `github.com` | Chạy được `--profile auto`, nhưng giữ tần suất thao tác như người thật (`settle >= 2000ms`), không bắn `eval` quét API hàng loạt trong vòng lặp chặt. |
| **NHÓM XANH (Tĩnh / Docs / Nội bộ)** | Trang tài liệu, blog, công cụ mã nguồn mở, trang không cần đăng nhập | Dùng toàn bộ tính năng WebHarness bình thường. |

---

## 1. Các Điểm Đã Sửa Triệt Để Ở `v2.0`
1. ✅ **Sửa rò rỉ `EventListener` gắn muộn sau `settleMs`**: Giữ hook `EventTarget.prototype.addEventListener` / `removeEventListener` vĩnh viễn không tốn chi phí theo `currentSandbox` xuyên suốt vòng đời script.
2. ✅ **Sửa cơ chế thực thi bị chặn bởi CSP `unsafe-eval` / `TrustedTypes`**: Xoá sạch `new Function` và `(0, eval)` trong JS trang; biên dịch trực tiếp ở tầng C++ `ICoreWebView2::ExecuteScript` từ Rust.
3. ✅ **Ngụy trang chữ ký `[native code]` & thêm `--stealth-passive`**: Bọc `Function.prototype.toString` bằng `WeakMap` cho mọi hàm hook và hỗ trợ mở tab không tiêm `harness_preload.js` ở `document-start`.
4. ✅ **Quy thuộc lỗi bất đồng bộ chính xác theo `sourceURL`**: Khớp `pms-userscript-<scriptId>.user.js` từ stack trace trong `error` & `unhandledrejection`.
5. ✅ **Mở whitelist có kiểm soát cho cổng nội bộ (`--allow-local-ports 11434,1234`)**: Cho phép gọi local LLM (Ollama / LM Studio) trong khi vẫn khóa chặt cổng nội bộ của WebHarness và AIO.

## 2. Các Tính Năng Đã Bổ Sung Ở `v2.0` & Hoàn Thiện Ở `v2.1`
1. ✅ Chế độ `--profile isolated` và `--profile burner:<name>` + tự ép domain lạ về `isolated:<domain>`.
2. ✅ Streaming SSE `onprogress` theo thời gian thực cho `GM_xmlhttpRequest` + đọc trước chunk SSE trong `fetch` tap.
3. ✅ Bộ kiểm toán tương thích đa trình duyệt `compatWarnings` (`RAW_INNER_HTML`, `RAW_INSERT_ADJACENT_HTML`, `MISSING_GRANT`, `FIREFOX_XRAY_UNSAFEWINDOW`).
4. ✅ Đầy đủ chuẩn Tampermonkey hiện đại (`GM_addElement`, `GM_openInTab`, `GM_notification`, `GM_addValueChangeListener`, `GM_removeValueChangeListener`, `exportFunction`, `cloneInto`) + mặc định `confirm() => false`.
5. ✅ Lệnh `export-fixture` (và ở `v2.1` đã bổ sung nhúng phẳng `document.styleSheets` theo chuẩn SingleFile để giữ nguyên 100% bố cục CSS khi mở offline).
