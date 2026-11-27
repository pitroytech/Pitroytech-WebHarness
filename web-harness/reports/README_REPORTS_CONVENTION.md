# Quy Ước Quản Lý Báo Cáo, Audit & Kinh Nghiệm Thực Chiến (`web-harness/reports/`)

Thư mục này là **bộ nhớ tiến hóa tập thể** của `Pitroytech WebHarness SDK`. Nhiều AI Worker (Claude Opus, Sonnet, Gemini, Subagents...) cùng sử dụng bộ Harness này trên các trang web thực tế và vận hành theo **Vòng Lặp Tiến Hóa 4 Bước Có Tự Lọc (*Write-Only-On-Delta*)**:

---

## 0. Bộ Quy Tắc Tự Quyết Định: Khi Nào CẦN Viết vs Khi Nào KHÔNG Viết

Để kho tri thức luôn cô đọng, giàu tín hiệu kỹ thuật và **không bao giờ bị loãng bởi báo cáo rác**, mọi Agent/Worker tự áp dụng cổng lọc sau ở cuối nhiệm vụ:

### ✅ BẮT BUỘC GHI FILE MỚI (`_[PENDING].md`) KHI:
1. **Phát hiện điểm vướng / lỗi mới của chính bộ `web-harness`** (ví dụ: kẹt cú pháp `eval`, thiếu API giả lập `GM_*`, rò rỉ listener, lỗi timeout khi mở submenu lồng nhau, sai khác chữ ký hàm SDK...).
2. **Phát hiện thay đổi cấu trúc DOM lớn hoặc bẫy sự kiện/Anti-Bot mới** trên một nền tảng web mà chưa có trong `SPEC_AND_GUIDE.md` hoặc các file trong `reports/` (ví dụ: ChatGPT đổi sang ảo hóa `TALVT` + xóa `#prompt-textarea`, Google AI đặt 3 nút trùng `type="submit"`, Gemini dùng `gem-menu` không có backdrop...).
3. **Có đề xuất tính năng / cờ CLI cụ thể** giúp các Worker đời sau tiết kiệm rõ rệt thời gian hoặc ≥ 30% lượng token tiêu thụ.

### 🚫 TUYỆT ĐỐI KHÔNG GHI FILE MỚI (Bỏ qua bước báo cáo) KHI:
1. Nhiệm vụ chạy trơn tru từ đầu đến cuối bằng các lệnh sẵn có, **không có phát hiện kỹ thuật mới** nào ngoài nội dung đã có trong `INDEX.md` / `SPEC_AND_GUIDE.md`.
2. Vấn đề hoặc kinh nghiệm đó **đã nằm sẵn** trong một file `_[PENDING].md` hoặc `_[DONE-vX.Y].md` hiện có trong thư mục này (luôn kiểm tra danh sách file trước khi tạo mới).
3. Chỉ là nhật ký hoàn thành công việc thông thường của dự án (nhật ký tính năng dự án thuộc về `AGENT_CONTEXT/FEATURE_MAP_*.md`, không bỏ vào `web-harness/reports/` unless nó chứa bảng giải phẫu DOM thực chiến tái sử dụng được cho các script khác).

---

## 1. Quy Tắc Đặt Tên File (Bắt Buộc Có Ngày Tháng & Nhãn Trạng Thái)

### Khi Worker nộp báo cáo / đề xuất mới (chưa tích hợp vào code):
```text
YYYY-MM-DD_<nguồn-hoặc-model>_<chủ-đề-ngắn-gọn>_[PENDING].md
```
- `YYYY-MM-DD`: Ngày ghi nhận (chuẩn ISO để tự sắp xếp theo thứ tự thời gian từ cũ đến mới).
- `<nguồn-hoặc-model>`: Tên worker/model hoặc loại báo cáo (`opus-5.5`, `gemini-4`, `audit`, `subagent-yt`...).
- `<chủ-đề-ngắn-gọn>`: Viết thường nối bằng gạch ngang (`kebab-case`).
- `_[PENDING]`: Đánh dấu đề xuất đang chờ được tích hợp vào bản cập nhật WebHarness tiếp theo.

### Khi Coordinator đã nâng cấp xong vào SDK:
Đổi hậu tố file từ `_[PENDING].md` sang `_[DONE-vX.Y].md` (ghi rõ phiên bản đã giải quyết) và chèn 1 khối ghi chú ngắn ở đầu file xác nhận commit/phiên bản đã hoàn tất:
```text
YYYY-MM-DD_<nguồn-hoặc-model>_<chủ-đề-ngọn>_[DONE-v2.1].md
```

---

## 2. Cấu Trúc Nội Dung Chuẩn Cho Mỗi File Báo Cáo Của Worker

1. **Ngữ cảnh nhiệm vụ**: Trang web mục tiêu, loại script xử lý, phiên bản WebHarness đã dùng.
2. **Những tính năng Harness phát huy tốt**: Ghi ngắn gọn những lệnh/cơ chế giúp giải quyết nhanh bài toán.
3. **Các vướng mắc / giới hạn thực tế gặp phải**: Mô tả triệu chứng cụ thể, lệnh đã gõ, nguyên nhân kỹ thuật.
4. **Đề xuất nâng cấp cụ thể**: Tên cờ/lệnh đề xuất, đầu vào/đầu ra mong muốn và ước tính thời gian tiết kiệm được.

---

## 3. Danh Mục Lịch Sử Các Bản Audit & Báo Cáo Thực Chiến

| Ngày | File | Nguồn | Trạng thái |
| :--- | :--- | :--- | :--- |
| `2026-11-25` | `2026-11-25_worker-clm_chatgpt-talvt-discovery_[DONE-v2.0].md` | Zero-Cache Subagent (`CLM v1.4`) | **ĐÃ XONG (`v2.0` / `v2.1`)** |
| `2026-11-25` | `2026-11-25_audit_security-csp-antibot_[DONE-v2.0].md` | Security & Architecture Audit | **ĐÃ XONG (`v2.0`)** |
| `2026-11-25` | `2026-11-25_opus-5.5_chatgpt-table-field-feedback_[DONE-v2.1].md` | Claude Opus 5.5 (`@opus-table-fixer`) | **ĐÃ XONG (`v2.1`)** |
| `2026-11-25` | `2026-11-25_swarm-neon-opus_token-lean-regression-loop_[DONE-v3.0].md` | Swarm (`2× Gemini 4 Neon` + `Opus 5.5` + `Hydrogen`) | **ĐÃ XONG (`v3.0`)** |
| `2026-11-25` | `2026-11-25_w1-chatgpt-grok_dom-and-model-audit_DONE-v9.97.md` | Gemini Neon (`w1-chatgpt-grok`) | **ĐÃ XONG (`v9.97`)** |
| `2026-11-25` | `2026-11-25_w2-claude-gemini_dom-and-model-audit_DONE-v9.97.md` | Gemini Neon (`w2-claude-gemini`) | **ĐÃ XONG (`v9.97`)** |
