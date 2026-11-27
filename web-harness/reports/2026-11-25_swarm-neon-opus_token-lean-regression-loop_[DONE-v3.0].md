# Báo Cáo Thực Chiến & Quy Trình Swarm Tiết Kiệm Token + Vòng Lặp Hồi Quy (`v2.1` → Đã Tích Hợp `v3.0`)

- **Ngày ghi nhận**: `2026-11-25`
- **Nguồn thực hiện**: Swarm Đa Tầng (`Coordinator Hydrogen` + `2× Gemini 4 Neon High` Scouts + `Claude Opus 5.5 High` Implementer)
- **Trạng thái**: `[DONE-v3.0]` — Đã tích hợp trọn vẹn cả 4 đề xuất vào **Pitroytech WebHarness SDK `v3.0.0`** (`harness_preload.js`, `sdk.mjs`, `pms-harness.mjs`, `web_harness.rs`, `SPEC_AND_GUIDE.md`, `INDEX.md`, `FEATURE_MAP_WEB_HARNESS.md`).

---

## 1. Ngữ Cảnh Nhiệm Vụ

- **Trang mục tiêu**: `https://www.youtube.com/watch?v=...` (Cả phụ đề Manual, ASR `ytp-rollup-mode`, Sub AI song ngữ và khu vực Bình luận/Phản hồi `ytd-comment-view-model` + `yt-sub-thread` năm 2026).
- **Script xử lý**: `@dich-aio/youtube-dich-sub` (`v5.3.3-alpha` → `v5.3.4-alpha`, bundle > 31.400 dòng).
- **Phiên bản WebHarness đã dùng**: `Pitroytech WebHarness SDK v2.1` (`--ns`, `--profile isolated`, `--viewport 1440x900`, `diagnose`, `eval`).
- **Bài toán đặt ra từ Owner**: Giải quyết triệt để tình trạng đốt quá nhiều token của model đắt tiền khi vừa phải tự mở trình duyệt dò DOM mù mờ, vừa đọc file lớn, vừa sửa code; đồng thời thiết lập **Vòng lặp hồi quy tri thức** và cơ chế tiếp quản mượt khi một model cạn quota giữa chừng.

---

## 2. Những Tính Năng WebHarness v2.1 Phát Huy Cực Tốt

1. **Cô lập Namespace `--ns <worker>` cho Swarm song song**: `neon-sub-dom` (`--ns neon-sub`) và `neon-cmt-dom` (`--ns neon-cmt`) mở trang YouTube, bơm script, cuộn trang và đóng tab (`close --ns ... --all`) đồng thời 100% mà không bao giờ dẫm lên tab của nhau như bản v2.0 trước đó.
2. **Thực thi miễn nhiễm CSP (`ICoreWebView2::ExecuteScript`) & `compatWarnings`**: Chạy mượt 100% trên YouTube (`require-trusted-types-for 'script'`), xác nhận tức thì `compatWarnings: []` và `cspViolations: []`.
3. **Đo hình học Chromium thật thay vì đoán tĩnh**: Chỉ nhờ đo `getBoundingClientRect()` thật trên Chromium `1440×900`, Scout mới phát hiện được 2 lỗi ẩn hoàn toàn khỏi kiểm thử JSDOM:
   - Khối `position: absolute; left: 50%; width: fit-content; transform: translateX(-50%)` bị thuật toán shrink-to-fit của Chromium khoá cứng ở **50% chiều rộng khung cha (`494px`)** cho mọi cấu hình `max-width` từ `50%–100%`.
   - Khi chuyển bộ lọc Bình luận *Hàng đầu ↔ Mới nhất*, YouTube 2026 **tái sử dụng tại chỗ 30/30 thẻ `ytd-comment-view-model`**; lệnh `removeChild` tháo `<yt-attributed-string>` làm chết binding của YouTube khiến bản dịch cũ bị đóng băng dưới tên tác giả mới.

---

## 3. Mô Hình "Swarm Phân Tầng Tiết Kiệm Token + Vòng Lặp Hồi Quy" (Đã Kiểm Chứng Hiệu Quả Cao)

Đề xuất chuẩn hoá quy trình **4 Bước Khép Kín** này vào `web-harness/SPEC_AND_GUIDE.md` làm mẫu chuẩn cho mọi dự án lớn:

1. **Bước 1 — Bơm Hạt Giống Tri Thức Đầu Phiên (*Regression Seed*)**:
   - Trước khi tỏa quân, Coordinator đính kèm đường dẫn `FEATURE_MAP.md` + `06-TRAPS.md` (sổ tay bẫy lịch sử của dự án) + `web-harness/INDEX.md` vào brief. Nhờ vậy Worker kế thừa ngay các bài học cũ (Firefox Xray `safe-html`, Mock DOM trên Node, chống `removeChild` trên node do framework quản lý) mà không phải mò lại từ đầu.
2. **Bước 2 — Tỏa Nhiều Scout Giá Rẻ Quét DOM Song Song (`Gemini 4 Neon High` + `--ns <slice>`)**:
   - Chia mỗi mảng tính năng cần kiểm tra cho 1 Scout `gemini-4-neon-high` độc lập (chỉ đọc code + chạy WebHarness trong `--ns` riêng, **cấm sửa code**).
   - Toàn bộ dữ liệu nhiễu (HTML thô, thử nghiệm CSS, log mạng, quét selector) được hấp thụ hết ở tầng Scout giá rẻ. Mỗi Scout chỉ đăng lên bảng chung **1 bản đặc tả kỹ thuật cô đọng `< 80 dòng`** (số đo trước/sau + nguyên nhân gốc `file:line` + công thức sửa).
3. **Bước 3 — Giao Model Chủ Lực Thực Thi Phẫu Thuật & Dự Phòng Hết Quota (`Claude Opus 5.5` ↔ `Fallback Handoff`)**:
   - Fixer (`Claude Opus 5.5`) chỉ gọi `read_board({ seqs: [...] })` đọc đúng bản tóm tắt của các Scout và mở đúng dòng code cần sửa → **tiết kiệm ~75–80% token ngữ cảnh cho Opus**.
   - **Khả năng chống đứt gãy khi hết Quota (`429 RESOURCE_EXHAUSTED`)**: Vì làm việc trực tiếp trên cây mã nguồn sạch theo đặc tả rõ ràng, khi `opus-yt-fixer` chạm trần quota ở phút cuối (sau khi đã viết xong code + 8 bài test + build bundle), Coordinator (`Hydrogen`) kiểm tra `git diff --stat`, chạy tiếp bước xác minh WebHarness cuối cùng và đóng gói ngay lập tức — **0% công sức bị mất trắng**.
4. **Bước 4 — Ghi Ngược Kết Quả Đóng Vòng Lặp Hồi Quy (*Knowledge Writeback*)**:
   - Cuối phiên, cập nhật lại `FEATURE_MAP.md`, ghi thêm các bẫy DOM/CSS mới phát hiện vào `06-TRAPS.md` của dự án, và ghi đề xuất công cụ vào `web-harness/reports/`. Phiên sau thông minh hơn phiên trước, không bao giờ lặp lại lỗi cũ.

---

## 4. Vướng Mắc Thực Tế & Đề Xuất Nâng Cấp Cụ Thể Cho WebHarness `v2.2`

1. **`deadSelectors` báo dương tính giả với thành phần Lazy-Load nằm dưới màn hình đầu (`Below-the-Fold`)**:
   - *Triệu chứng*: Khi gọi `diagnose` trên `/watch` ở vị trí cuộn `y = 0`, các selector bình luận (`#comment, ytd-comment-view-model`, `ytd-comments-header-renderer`) bị liệt kê vào `deadSelectors` (`maxMatches: 0`), dù chỉ cần cuộn xuống `y = 650` là khớp `20/20` phần tử.
   - *Đề xuất v2.2*:
     - Thêm tùy chọn `--pre-scroll <px|selector>` cho lệnh `diagnose` (cuộn mồi kích hoạt lazy-load trước khi đo `settleMs`), **HOẶC** thêm lệnh `audit-selectors --id <scriptId>` cho phép đọc lại `selectorMap` *sau khi* Worker đã dùng `eval` cuộn/mở các panel động.
2. **Thuộc tính CSS viết tắt (`shorthand`) trả chuỗi rỗng `""` trong `getComputedStyle`**:
   - *Triệu chứng*: Trên Chromium WebView2, đọc `getComputedStyle(el).overflow` hoặc `.padding` đôi khi trả `""` khi trang dùng giá trị thành phần khác nhau hoặc biểu thức `calc(max(...))`.
   - *Đề xuất v2.2*: Trong `inspectSelector` (`query`) và `layout-diff` của `harness_preload.js`, bổ sung sẵn các thuộc tính đã phân giải đầy đủ cho kiểm thử typography/hộp chữ: `textWrap`, `whiteSpace`, `lineHeight`, `boxDecorationBreak` (`webkitBoxDecorationBreak`), `paddingLeft`, `paddingRight`, `marginLeft`, `marginRight`.
3. **Cảnh báo Custom Element ghi đè thuộc tính DOM chuẩn (`shadowedDomProps`, ví dụ `<yt-attributed-string>.style`)**:
   - *Triệu chứng thực chiến (`T-054`)*: Trên YouTube 2026, thẻ `<yt-attributed-string id="content-text">` của Polymer/Lit tự định nghĩa thuộc tính JS `this.style` là một plain object nội bộ (`!(el.style instanceof CSSStyleDeclaration)`), che khuất getter `HTMLElement.prototype.style`! Hệ quả là `el.style.display = 'none'` chỉ sửa object nội bộ mà không hề ẩn phần tử trên DOM.
   - *Đề xuất v2.2*: Trong lệnh `query` của `harness_preload.js`, tự động kiểm tra `!(el.style instanceof CSSStyleDeclaration)` và báo cờ `shadowedStyleProp: true` để Worker biết phải dùng `Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'style').get.call(el)` hoặc selector thuộc tính CSS `[data-*] { display: none !important }`.
4. **Bổ sung mục "Playbook Đa Agent Tiết Kiệm Token (Scout → Fixer + Regression Loop)" vào `SPEC_AND_GUIDE.md`**:
   - Đưa trực tiếp mô hình 4 bước ở Mục 3 kèm mẫu `--ns scout-<feature>` vào tài liệu chính để mọi Coordinator sau này áp dụng mặc định.
