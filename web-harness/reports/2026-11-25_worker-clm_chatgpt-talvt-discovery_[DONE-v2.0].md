# [DONE-v2.0] Kinh Nghiệm Thực Chiến Đầu Tiên: Giải Phẫu DOM Ảo Hóa `TALVT` Trên ChatGPT (`CLM v1.4`)

> **Trạng thái:** ✅ **ĐÃ TÍCH HỢP XONG (`v2.0` & mở rộng lệnh `sweep` ở `v2.1`)**
> **Ngày ghi nhận:** `2026-11-25`
> **Worker thực hiện:** Fresh Zero-Cache Subagent (`a360ceff-d919-4a5b-9626-b0a3b59c9328`)
> **Nhiệm vụ:** Khôi phục script `ChatGPT Conversation List Manager` (`v1.3` → `v1.4`) bị hỏng hoàn toàn trên kiến trúc ChatGPT cuối năm 2026.

---

## 1. Phát Hiện Cốt Lõi Nhờ Đi Chiều Xuôi Qua WebHarness
- ChatGPT đã chuyển sang cơ chế **Virtualized Turn Container (`TALVT`)**:
  - Khung cuộn thật là `.thread-scroll-container` (không phải `window`).
  - Các lượt hội thoại nằm ngoài vùng nhìn bị tháo khỏi DOM hoặc thay bằng khung giữ chỗ `[data-virtualized-turn]` / `[data-talvt-turn-state]`.
  - Dữ liệu thời gian tạo câu hỏi (`create_time`) không còn in sẵn trên DOM mà nằm trong luồng JSON `/backend-api/conversation/<id>` (bắt trực tiếp qua `net --json`) kết hợp React Fiber props.

## 2. Đề Xuất Rút Ra & Cách Đã Xử Lý Trong SDK
1. **Giữ kết nối API JSON cùng phiên đăng nhập (`net --json`)**: Đã duy trì và mở rộng hỗ trợ cả luồng SSE trong `v2.0`.
2. **Hỗ trợ quét trang dùng danh sách ảo hóa (`TALVT`)**: Đã nâng cấp thành lệnh chuyên dụng **`sweep`** và hàm `scrollToStable()` trong **`WebHarness v2.1`** để Worker không phải tự viết vòng lặp cuộn thủ công nữa.
