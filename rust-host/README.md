# `pitroytech-web-harness-host` (Tauri v2 + WebView2 Drop-In Host)

Crate Rust độc lập cung cấp toàn bộ máy chủ HTTP RPC cục bộ (`127.0.0.1:<port>`), cửa sổ WebView2 ẩn ngoài màn hình `(-16000, -16000)` không bóp timer (`wv.show()`), cổng an toàn `ANTI_BOT_GUARD`, cô lập tab đa Agent (`--ns`), và cầu nối mạng `GM_xmlhttpRequest` chống SSRF cho **Pitroytech WebHarness SDK `v3.1.0`**.

---

## Tích Hợp Trong 3 Bước Vào Ứng Dụng Tauri v2

### Bước 1 — Khai báo dependency trong `src-tauri/Cargo.toml`

Đảm bảo `tauri` bật cờ `"unstable"` (cần thiết cho `Window::add_child` đa WebView):

```toml
[dependencies]
tauri = { version = "2", features = ["unstable"] }
pitroytech-web-harness-host = { path = "../Pitroytech-WebHarness/rust-host" }
```

### Bước 2 — Khởi động Host trong `setup` của Tauri

```rust
use pitroytech_web_harness_host::{start_with_config, HarnessHostConfig};

tauri::Builder::default()
    .setup(|app| {
        let cfg = HarnessHostConfig::default_for_app("Pitroytech WebHarness");
        let port = start_with_config(app.handle().clone(), cfg)?;
        println!("WebHarness v3.1 listening on 127.0.0.1:{port}");
        Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
```

Mặc định, `HarnessHostConfig::default_for_app("Pitroytech WebHarness")` sẽ ghi thông tin kết nối `{ port, token, pid, sdkVersion: "3.1.0" }` vào `%LOCALAPPDATA%\Pitroytech WebHarness\web-harness.json`, nơi `sdk.mjs` và `pms-harness.mjs` tự động đọc được ngay lập tức mà không cần cấu hình tay.

### Bước 3 — (Tùy chọn) Hỗ trợ cờ `--headless-harness`

Nếu ứng dụng của bạn muốn cho phép `sdk.mjs` tự bật ngầm khi chưa chạy sẵn, kiểm tra `std::env::args().any(|a| a == "--headless-harness")` trong `setup` để bỏ qua việc mở cửa sổ giao diện chính và chỉ khởi chạy `start_with_config(...)`.

---

## Kiểm Thử Độc Lập Crate Rust

```powershell
cd rust-host
cargo test
```
