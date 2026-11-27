# Báo Cáo Audit DOM, Bộ Chọn Mô Hình & Trạng Thái Thực Tế: `claude.ai` & `gemini.google.com` (`2026-11-25`)

> **Worker:** `w2-claude-gemini` (Worker 2)
> **Namespace cô lập:** `w2_claude_gemini` (đã dọn sạch `tabs: []` sau kiểm thử)
> **Công cụ:** Pitroytech WebHarness SDK v2.1 (`web-harness/sdk.mjs`) — chạy thật trên session đã đăng nhập của AIO
> **Trạng thái:** `[DONE-v9.97]` (chờ Coordinator tích hợp vào `app/src-tauri/src/aio/bridge.js` và `profiles.default.json`)

---

## 1. Ngữ Cảnh & Phạm Vi Kiểm Chứng Thực Tế

Đã mở và kiểm tra trực tiếp trên 4 URL thật (viewport `1440×900`):
1. `https://claude.ai/new` (trang tạo hội thoại mới)
2. `https://claude.ai/chat/<thread-id>` (hội thoại có sẵn 8 lượt)
3. `https://gemini.google.com/app` (trang tạo hội thoại mới)
4. `https://gemini.google.com/app/<thread-id>` (hội thoại có sẵn 2 lượt)

> **Quy tắc an toàn:** Không gửi tin nhắn rác; test nút Send chỉ điền `"x"` → đọc DOM → xóa sạch `"x"`; không click vào mục `Upgrade` / `data-cds-needs-page` gây mở trang thanh toán.

---

## 2. Kết Quả Audit `claude.ai` (2026)

### 2.1. Chế độ `Chat` vs `Cowork`
- Trên `/new`: Tồn tại nhóm `div[data-cds="SegmentedControl"][role="radiogroup"][aria-label="Surface"]` chứa 2 phần tử `span[role="radio"]`:
  - `Chat` (`Đoạn chat` nếu giao diện tiếng Việt): `role="radio"`, `aria-checked="true"`, `data-checked=""`
  - `Cowork`: `role="radio"`, `aria-checked="false"`, `data-unchecked=""`
- Lưu ý thực chiến: Khi click thử `Cowork` trên tài khoản Free, Claude **mở modal `[role="dialog"]`** (*"Don’t just chat. Cowork..."*) trong khi radio `Chat` vẫn giữ `aria-checked="true"`. Vì vậy hàm `ensureChatModeClaude()` chỉ click `Chat` nếu `aria-checked !== "true"` và tự đóng modal Cowork nếu có.
- Trên `/chat/<id>` (hội thoại đã tạo): `[data-cds="SegmentedControl"]` **không còn render** (`count: 0`) vì luồng đã gắn cứng chế độ Chat.

### 2.2. Bộ Chọn Mô Hình & Mức Nỗ Lực (`Effort`)
- **Nút mở menu:** `button[data-testid="model-selector-dropdown"]` (cùng thuộc tính `button[data-cds="ModelSelector"]`), text hiển thị dạng `"Sonnet 5.5 Medium"`, `aria-label="Model: Sonnet 5.5 Medium"`.
- **Khác biệt quan trọng giữa `/new` và `/chat/<id>`:**
  - Trên `/new`, menu chính hiển thị `Fable 5.2`, `Opus 5.5`, `Sonnet 5.5`, `Haiku 5.5`, `Effort`, `More models`.
  - Trên `/chat/<id>`, menu chính **chỉ hiển thị model đang chọn (`Sonnet 5.5`), `Effort`, `More models`** — còn `Haiku 5.5` được đẩy vào trong submenu `More models`! Do đó **bắt buộc luôn mở `More models` / `Mô hình khác`** khi cần liệt kê hoặc chuyển model không có ở menu chính.
- **Phân biệt 100% mô hình MỞ vs BỊ KHÓA:**
  - **MỞ (chọn được):** `role="menuitemradio"` AND `!hasAttribute('data-cds-needs-page')` AND `!hasAttribute('data-disabled')` AND `aria-disabled !== 'true'`.
  - **BỊ KHÓA (cần nâng cấp):** có `data-cds-needs-page=""` AND `role="menuitem"` (không phải `menuitemradio`) AND chứa chữ `Upgrade` / `Nâng cấp` (ví dụ `Pro, Max, or Ultra ... Upgrade`).
- **Danh sách đầy đủ `[data-model-id]` đo được trên tài khoản hiện tại:**
  - **MỞ (4):** `claude-sonnet-5-5` (`Sonnet 5.5`), `claude-haiku-5-5` (`Haiku 5.5`), `claude-sonnet-5` (`Sonnet 5`), `claude-sonnet-4-6` (`Sonnet 4.6` · `"Available until December 8"`).
  - **BỊ KHÓA (9):** `claude-fable-5-2` (`Fable 5.2`), `claude-opus-5-5` (`Opus 5.5`), `claude-fable-5-1` (`Fable 5.1`), `claude-fable-5` (`Fable 5`), `claude-opus-5` (`Opus 5`), `claude-opus-4-8` (`Opus 4.8`), `claude-opus-4-7` (`Opus 4.7`), `claude-opus-4-6` (`Opus 4.6`), `claude-3-opus-20240229` (`Opus 3`).
- **Submenu `Effort` (`[data-effort-id]`):**
  - Cả `Sonnet 5.5` và `Haiku 5.5` đều có submenu `Effort` gồm 5 mức `role="menuitemradio"`:
    - `low` (`"Low"`)
    - `medium` (`"Medium Recommended"`)
    - `high` (`"High"`)
    - `xhigh` (`"Extra"`)
    - `max` (`"Max 5× or more usage"` trên Sonnet 5.5; `"Max 8× or more usage"` trên Haiku 5.5)
  - Click chọn `[data-model-id]` hoặc `[data-effort-id]` tự động đóng menu (`menusOpenAfter: 0`), tuy nhiên luôn gọi `closeClaudeMenus()` (`Escape` + click ngoài nếu còn) để chống kẹt.

### 2.3. Bảng Đối Chiếu Selector Cũ vs Mới — `claude.ai`

| Thành phần | Selector hiện tại (`bridge.js` / `profiles.default.json`) | Kết quả đo thực tế (2026-11-25) | Selector đề xuất / Cập nhật |
| :--- | :--- | :--- | :--- |
| **Chat / Cowork** | Chưa có | `[data-cds="SegmentedControl"] [role="radio"]` (`Chat` vs `Cowork` trên `/new`; `0` trên `/chat/<id>`) | `[data-cds="SegmentedControl"] [role="radio"], [role="radiogroup"][aria-label="Surface"] [role="radio"]` |
| **Model Picker** | `button[data-testid="model-selector-dropdown"]` | Sống (`1/1` trên `/new` & `/chat/<id>`) | `button[data-testid="model-selector-dropdown"], button[data-cds="ModelSelector"]` |
| **Input** | `div.ProseMirror[contenteditable="true"]` (generic) | `div[data-testid="chat-input"][data-cds="Editor"].tiptap.ProseMirror` (`1/1`) | `[data-testid="chat-input"], div.ProseMirror[contenteditable="true"]` |
| **Send** | `GENERIC_SEND`: `button[data-testid="send-button"]`, `button[aria-label*="Send" i]` | `send-button` = **0 (CHẾT)**; nút thật là `button[data-testid="chat-input-send"]` (`disabled` khi rỗng, bỏ `disabled` khi gõ `"x"`). Lưu ý `button[data-testid="voice-mode-button"]` trùng tọa độ `(1156, 433)`! | `button[data-testid="chat-input-send"]` (đặt ưu tiên trước generic `aria-label`) |
| **Stop** | `button[data-testid="stop-button"]`, `button[aria-label*="Stop" i]` | `0` khi idle (cần giữ fallback `button[aria-label*="Stop" i], button[aria-label*="Dừng" i]`) | Giữ `button[data-testid="stop-button"], button[aria-label*="Stop" i], button[aria-label*="Dừng" i]` |
| **User message** | `[data-testid="user-message"], div[data-cds="UserMessage"]` | Cả 2 sống (`1/1`); `div[data-cds="UserMessage"]` bọc ngoài `[data-testid="user-message"]` (`cdsContainsTestid: true`) | Giữ nguyên |
| **Assistant answer** | `div[data-cds="AssistantMessage"] \|\| [data-testid="assistant-message"], div.font-claude-response, div.font-claude-message` | `div[data-cds="AssistantMessage"]` & `[data-testid="assistant-message"]` sống (`2/2`); `div.font-claude-response` & `div.font-claude-message` = **0 (CHẾT)** | `div[data-cds="AssistantMessage"] \|\| [data-testid="assistant-message"]` |
| **Exclude** | `[data-cds="TurnStatus"]`, `[data-cds="RelativeTime"]`, `[data-cds="SegmentedControl"]`, `[data-find-omitted]:not(...)`, `details`, `summary` | `TurnStatus` (`2/2`), `RelativeTime` (`1/1`), `find-omitted` (`12/12`: lọc sạch `h3.sr-only "Claude responded: ..."` và nhãn code block) | Giữ nguyên (hoạt động chính xác) |

---

## 3. Kết Quả Audit `gemini.google.com` (2026)

### 3.1. Chế độ `Cuộc trò chuyện` (`Chat`) vs `Nhiệm vụ`
- Trên `/app`: `gem-segmented-button button` có 2 nút:
  - `"Cuộc trò chuyện"` (`aria-pressed="true"`)
  - `"Nhiệm vụ"` (`aria-pressed="false"`)
- Trên `/app/<id>`: `gem-segmented-button button` không render (`0` nút) vì đang ở trong luồng trò chuyện sẵn.

### 3.2. Bộ Chọn Mô Hình & Cấp Độ Tư Duy (`Thinking level`)
- **Nút mở menu:** `button[data-test-id="bard-mode-menu-button"]` (`aria-label="Mở công cụ chọn chế độ, hiện tại là Carbon"`, text `"Carbon"`, `"Hydrogen Trung bình"`, `"Neon Cao"`, `"Tự động"`).
- **Cấu trúc các item `gem-menu-item[data-mode-id]` (đo được 4 model):**
  1. `data-mode-id="1d44b34bcaa1c04d"`: `Tự động` (`Thích ứng với nhu cầu của bạn`) — **KHÔNG có** submenu `thinking_level`
  2. `data-mode-id="56fdd199312815e2"`: `4 Hydrogen` (`Trợ giúp hằng ngày`) — **CÓ** submenu `thinking_level`
  3. `data-mode-id="797f3d0293f288ad"`: `4 Neon` (`Phân tích sâu hơn`) — **CÓ** submenu `thinking_level`
  4. `data-mode-id="95a4c0abcba24364"`: `4 Carbon` (`Lập trình và xử lý công việc phức tạp`) — **CÓ** submenu `thinking_level` (tài khoản AIO hiện tại mở khóa `aria-disabled="false"`)
- **Phân biệt MỞ vs BỊ KHÓA trên Gemini:**
  - Bị khóa nếu `aria-disabled === "true"` OR `hasAttribute('disabled')` OR có `mat-icon[fonticon="lock"]` / `data-mat-icon-name="lock"` OR text chứa `Upgrade` / `Nâng cấp`.
- **Submenu `Cấp độ tư duy` (`gem-menu-item[value="thinking_level"]`):**
  - Mở bằng click vào `gem-menu-item[value="thinking_level"]` → đọc các `gem-menu-item[role="menuitemradio"]:not([data-mode-id])` bên trong `#<aria-controls>`:
    - `Thấp` (`Thấp Nhanh và hiệu quả`) → `low`
    - `Trung bình` (`Trung bình Độ sâu cân bằng`) → `medium`
    - `Cao` (`Cao Cực kỳ kỹ lưỡng`) → `high`
  - Lưu ý: Khi chọn `Tự động`, mục `gem-menu-item[value="thinking_level"]` **biến mất hoàn toàn** khỏi menu.
- **Vấn đề đóng/mở menu Angular `gem-menu` đã xử lý triệt để:**
  - Gemini dùng `gem-menu` (`ng-menu-...`), **không** dùng `.cdk-overlay-backdrop` (`backdrops: []`).
  - Sau khi click item hoặc submenu, Angular có độ trễ teardown ~150ms và thuộc tính `aria-controls` có thể tạm `null` khi menu đóng.
  - Cách đóng chuẩn đạt `0` menu mở: dispatch `pointerdown + mousedown + click` lên `document.body` tại `(8, 8)` + fallback `picker.click()` nếu `hasOpenGeminiMenus()` vẫn true + chờ `150ms` trước lần mở tiếp theo.

### 3.3. Bảng Đối Chiếu Selector Cũ vs Mới — `gemini.google.com`

| Thành phần | Selector hiện tại (`bridge.js` / `profiles.default.json`) | Kết quả đo thực tế (2026-11-25) | Selector đề xuất / Cập nhật |
| :--- | :--- | :--- | :--- |
| **Chat mode** | Chưa có | `gem-segmented-button button` (`Cuộc trò chuyện` `aria-pressed="true"` trên `/app`; `0` trên `/app/<id>`) | `gem-segmented-button button` |
| **Model Picker** | `button[aria-label^="Mở công cụ chọn chế độ"]`, `button[aria-label^="Open mode picker"]` | Sống (`1/1`), nhưng phụ thuộc ngôn ngữ UI | `button[data-test-id="bard-mode-menu-button"], button[aria-label^="Mở công cụ chọn chế độ"], button[aria-label^="Open mode picker"]` |
| **Input** | Generic `div[contenteditable="true"][role="textbox"]` | `div.ql-editor[contenteditable="true"][role="textbox"]` (`1/1`) | `div.ql-editor[contenteditable="true"], rich-textarea div.ql-editor` |
| **Send** | `button.send-button`, `button[aria-label*="Send" i]`, `button[aria-label*="Gửi" i]` | `button.send-button` = **0 (CHẾT)**! Khi rỗng là nút Mic (`Nhập bằng giọng nói (^⇧D)`); khi gõ `"x"` mới đổi thành `button[aria-label="Gửi tin nhắn"]` (`aria-disabled="false"`) | `button[aria-label*="Gửi" i], button[aria-label*="Send" i]` (bỏ phụ thuộc `.send-button`) |
| **Stop** | `button.stop-button`, `button[aria-label*="Stop" i]`, `button[aria-label*="Dừng" i]` | `0` khi idle | Giữ `button[aria-label*="Dừng" i], button[aria-label*="Stop" i], button:has(mat-icon[fonticon="stop"])` |
| **User query** | `user-query` | Sống (`2/2`) | Giữ nguyên `user-query` |
| **Answer** | `message-content \|\| model-response message-content, .model-response-text` | Sống (`2/2` cả 3 selector; `.model-response-text` là `structured-content-container`) | Giữ nguyên |
| **Thinking / Sources** | `button...` (generic exclude) | Trong `model-response` có `thinking-overlay`, `h6.screen-reader-model-response-label`, `sources-carousel-inline` (`button`) | Nên bổ sung exclude `thinking-overlay`, `h6.screen-reader-model-response-label`, `sources-carousel-inline` nếu không muốn lẫn chip nguồn |

---

## 4. Kết Quả Test Thực Chiến Đã Chạy (`2026-11-25`)

### 4.1. `claude.ai` (`claude.ai/new` & `claude.ai/chat/<thread-id>`)
1. `ensureChatModeClaude()`: xác nhận `Chat` (`aria-checked="true"`) trên `/new` và `alreadyInThread: true` trên `/chat/<id>`.
2. `probeAndSwitchClaude({ dryRun: true })`: phát hiện đủ **13 model** (`4` mở, `9` khóa) và **5 mức Effort** (`low`, `medium`, `high`, `xhigh`, `max`).
3. `probeAndSwitchClaude({ targetModel: 'claude-haiku-5-5', targetEffort: 'low' })`: chuyển thành công từ `Sonnet 5.5 Medium` → `Haiku 5.5 Low` (`menusOpenAfter: 0`) trên cả `/new` và `/chat/<id>`.
4. `probeAndSwitchClaude({ targetModel: 'claude-fable-5-2' })`: phát hiện `data-cds-needs-page` (`locked: true`), **KHÔNG click**, trả về `modelNote: 'Target model "Fable 5.2" (claude-fable-5-2) is locked (requires Upgrade / data-cds-needs-page). Kept current model.'` và giữ nguyên `Haiku 5.5 Low`.
5. `probeAndSwitchClaude({ targetModel: 'claude-sonnet-5-5', targetEffort: 'medium' })`: khôi phục về `Sonnet 5.5 Medium` (`menusOpenAfter: 0`).

### 4.2. `gemini.google.com` (`gemini.google.com/app` & `gemini.google.com/app/<thread-id>`)
1. `ensureChatModeGemini()`: xác nhận `Cuộc trò chuyện` (`aria-pressed="true"`) trên `/app` và `alreadyInThread: true` trên `/app/<id>`.
2. `probeAndSwitchGemini({ targetModel: '4 Hydrogen', targetEffort: 'medium' })`: chuyển thành công → `Hydrogen Trung bình` (`4 Hydrogen`, `medium`, `menusOpenAfter: 0`).
3. `probeAndSwitchGemini({ targetModel: '4 Neon', targetEffort: 'high' })`: chuyển thành công → `Neon Cao` (`4 Neon`, `high`, `menusOpenAfter: 0`).
4. `probeAndSwitchGemini({ targetModel: 'Tự động', targetEffort: 'high' })`: chuyển sang `Tự động`, phát hiện không có submenu `thinking_level` và trả `modelNote: 'Active Gemini model does not expose thinking_level submenu.'` (`menusOpenAfter: 0`).
5. `probeAndSwitchGemini({ targetModel: 'NonExistentModel' })`: giữ nguyên `Tự động`, trả `modelNote: 'Target model "NonExistentModel" not found in Gemini mode menu.'`.
6. `probeAndSwitchGemini({ targetModel: '4 Carbon', targetEffort: 'low' })`: khôi phục sạch về `4 Carbon` (`Thấp`, `pickerText: "Carbon"`, `menusOpenAfter: 0`).

---

## 5. Code JS Sạch Đã Kiểm Chứng Thực Tế

### 5.1. Claude (`ensureChatModeClaude` & `probeAndSwitchClaude`)

```js
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const vis = (el) => !!el && el.isConnected && el.getClientRects().length > 0;
const norm = (s) => String(s || '').replace(/[\uE000-\uF8FF]/g, ' ').replace(/\s+/g, ' ').trim();

function humanClick(el) {
  if (!el) return;
  const r = el.getBoundingClientRect();
  const at = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: r.left + r.width / 2,
    clientY: r.top + r.height / 2,
    button: 0,
  };
  try {
    el.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerId: 1, pointerType: 'mouse', buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
    el.dispatchEvent(new PointerEvent('pointerup', { ...at, pointerId: 1, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', at));
    el.dispatchEvent(new MouseEvent('click', at));
  } catch (_) {
    el.click();
  }
}

function hoverOpen(el) {
  if (!el) return;
  const r = el.getBoundingClientRect();
  const at = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  el.dispatchEvent(new PointerEvent('pointerenter', at));
  el.dispatchEvent(new MouseEvent('mouseenter', at));
  el.dispatchEvent(new MouseEvent('mouseover', at));
  el.click();
}

async function dismissCoworkDialogIfAny() {
  const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter(vis);
  for (const dlg of dialogs) {
    if (/cowork/i.test(dlg.innerText || '')) {
      const closeBtn = [...dlg.querySelectorAll('button')].find((b) =>
        /close|đóng|cancel|hủy|not now|maybe later/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || ''))
      ) || dlg.querySelector('button[aria-label]');
      if (closeBtn) {
        humanClick(closeBtn);
        await sleep(250);
      }
    }
  }
}

async function ensureChatModeClaude() {
  await dismissCoworkDialogIfAny();
  const radios = [...document.querySelectorAll(
    '[data-cds="SegmentedControl"] [role="radio"], [role="radiogroup"][aria-label="Surface"] [role="radio"]'
  )].filter(vis);
  if (!radios.length) {
    return { ok: true, mode: 'chat', alreadyInThread: true };
  }
  const chatRadio = radios.find((r) => /^(chat|đoạn chat)$/i.test(norm(r.innerText)));
  if (!chatRadio) {
    return { ok: false, mode: 'unknown', reason: 'Chat radio not found', labels: radios.map((r) => norm(r.innerText)) };
  }
  if (chatRadio.getAttribute('aria-checked') !== 'true' && !chatRadio.hasAttribute('data-checked')) {
    humanClick(chatRadio);
    await sleep(300);
  }
  const checked = chatRadio.getAttribute('aria-checked') === 'true' || chatRadio.hasAttribute('data-checked');
  return { ok: checked, mode: checked ? 'chat' : 'other', alreadyInThread: false };
}

async function closeClaudeMenus() {
  for (let i = 0; i < 4; i++) {
    if (![...document.querySelectorAll('[role="menu"]')].some(vis)) break;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    await sleep(120);
  }
  if ([...document.querySelectorAll('[role="menu"]')].some(vis)) {
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5 }));
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 5, clientY: 5 }));
    await sleep(150);
  }
}

function parseClaudeModelItem(el) {
  const id = el.getAttribute('data-model-id') || '';
  const rawLines = (el.innerText || '').split(/\r?\n/).map((l) => norm(l)).filter(Boolean);
  const label = rawLines[0] || id;
  const locked = el.hasAttribute('data-cds-needs-page')
    || el.getAttribute('role') !== 'menuitemradio'
    || el.hasAttribute('data-disabled')
    || el.getAttribute('aria-disabled') === 'true'
    || /\b(upgrade|nâng cấp)\b/i.test(el.innerText || '');
  const checked = el.getAttribute('aria-checked') === 'true';
  const badgeParts = rawLines.slice(1).filter((l) => !/^(upgrade|nâng cấp)$/i.test(l));
  return {
    id,
    label,
    locked,
    checked,
    badge: badgeParts.join(' · ') || null,
  };
}

async function openClaudeModelMenu(picker) {
  if (![...document.querySelectorAll('[role="menu"]')].some(vis)) {
    humanClick(picker);
    for (let i = 0; i < 12; i++) {
      await sleep(60);
      if ([...document.querySelectorAll('[role="menu"]')].some(vis)) break;
    }
    await sleep(100);
  }
}

async function probeAndSwitchClaude({ targetModel = null, targetEffort = null, dryRun = false } = {}) {
  const chatRes = await ensureChatModeClaude();
  const picker = document.querySelector('button[data-testid="model-selector-dropdown"], button[data-cds="ModelSelector"]');
  if (!picker || !vis(picker)) {
    return {
      chatModeOk: chatRes.ok,
      currentModel: null,
      currentEffort: null,
      availableModels: [],
      availableEfforts: [],
      modelNote: 'Model selector button not found',
    };
  }

  let modelNote = '';
  const seenModels = new Map();
  let availableEfforts = [];

  try {
    await openClaudeModelMenu(picker);

    for (const el of [...document.querySelectorAll('[role="menu"] [data-model-id]')].filter(vis)) {
      const info = parseClaudeModelItem(el);
      if (info.id && !seenModels.has(info.id)) seenModels.set(info.id, info);
    }

    const effortTrigger = [...document.querySelectorAll('[role="menu"] [role="menuitem"][aria-haspopup="menu"]')].find(
      (el) => vis(el) && /effort|mức nỗ lực|nỗ lực/i.test(norm(el.innerText))
    );
    if (effortTrigger) {
      hoverOpen(effortTrigger);
      await sleep(250);
      availableEfforts = [...document.querySelectorAll('[role="menu"] [data-effort-id]')].filter(vis).map((el) => ({
        id: el.getAttribute('data-effort-id'),
        label: norm(el.innerText),
        checked: el.getAttribute('aria-checked') === 'true',
      }));
    }

    const moreTrigger = [...document.querySelectorAll('[role="menu"] [role="menuitem"][aria-haspopup="menu"]')].find(
      (el) => vis(el) && /more models|mô hình khác/i.test(norm(el.innerText))
    );
    if (moreTrigger) {
      hoverOpen(moreTrigger);
      await sleep(250);
      for (const el of [...document.querySelectorAll('[role="menu"] [data-model-id]')].filter(vis)) {
        const info = parseClaudeModelItem(el);
        if (info.id && !seenModels.has(info.id)) seenModels.set(info.id, info);
      }
    }

    await closeClaudeMenus();

    const availableModels = [...seenModels.values()];
    const findModelMatch = (q) => {
      const nq = norm(q).toLowerCase();
      return availableModels.find((m) => m.id.toLowerCase() === nq)
        || availableModels.find((m) => m.label.toLowerCase() === nq)
        || availableModels.find((m) => m.id.toLowerCase().includes(nq) || m.label.toLowerCase().includes(nq));
    };

    let modelBlocked = false;
    if (!dryRun && targetModel) {
      const match = findModelMatch(targetModel);
      if (!match) {
        modelNote = `Target model "${targetModel}" not found in Claude menu.`;
        modelBlocked = true;
      } else if (match.locked) {
        modelNote = `Target model "${match.label}" (${match.id}) is locked (requires Upgrade / data-cds-needs-page). Kept current model.`;
        modelBlocked = true;
      } else if (!match.checked) {
        await openClaudeModelMenu(picker);
        let itemEl = [...document.querySelectorAll(`[role="menu"] [data-model-id="${match.id}"]`)].find(vis);
        if (!itemEl) {
          const mt = [...document.querySelectorAll('[role="menu"] [role="menuitem"][aria-haspopup="menu"]')].find(
            (el) => vis(el) && /more models|mô hình khác/i.test(norm(el.innerText))
          );
          if (mt) {
            hoverOpen(mt);
            await sleep(250);
            itemEl = [...document.querySelectorAll(`[role="menu"] [data-model-id="${match.id}"]`)].find(vis);
          }
        }
        if (itemEl && !itemEl.hasAttribute('data-cds-needs-page') && itemEl.getAttribute('role') === 'menuitemradio') {
          humanClick(itemEl);
          await sleep(350);
        } else {
          modelNote = `Model "${match.id}" could not be clicked safely.`;
        }
        await closeClaudeMenus();
      }
    }

    if (!dryRun && targetEffort && !modelBlocked) {
      await openClaudeModelMenu(picker);
      const effTrigger = [...document.querySelectorAll('[role="menu"] [role="menuitem"][aria-haspopup="menu"]')].find(
        (el) => vis(el) && /effort|mức nỗ lực|nỗ lực/i.test(norm(el.innerText))
      );
      if (!effTrigger) {
        modelNote = (modelNote ? modelNote + ' ' : '') + 'Effort submenu not available for active model.';
      } else {
        hoverOpen(effTrigger);
        await sleep(250);
        const effNodes = [...document.querySelectorAll('[role="menu"] [data-effort-id]')].filter(vis);
        const nq = norm(targetEffort).toLowerCase();
        const effTarget = effNodes.find((el) => (el.getAttribute('data-effort-id') || '').toLowerCase() === nq)
          || effNodes.find((el) => norm(el.innerText).toLowerCase().includes(nq));
        if (!effTarget) {
          modelNote = (modelNote ? modelNote + ' ' : '') + `Target effort "${targetEffort}" not found.`;
        } else if (effTarget.getAttribute('aria-checked') !== 'true') {
          humanClick(effTarget);
          await sleep(300);
        }
      }
      await closeClaudeMenus();
    }

    const pickerLabel = norm(picker.innerText)
      || norm((picker.getAttribute('aria-label') || '').replace(/^Model:\s*|^Mô hình:\s*/i, ''));

    await openClaudeModelMenu(picker);
    const refreshedModels = new Map();
    for (const el of [...document.querySelectorAll('[role="menu"] [data-model-id]')].filter(vis)) {
      const info = parseClaudeModelItem(el);
      if (info.id) refreshedModels.set(info.id, info);
    }
    const effTrig2 = [...document.querySelectorAll('[role="menu"] [role="menuitem"][aria-haspopup="menu"]')].find(
      (el) => vis(el) && /effort|mức nỗ lực|nỗ lực/i.test(norm(el.innerText))
    );
    let currentEffort = null;
    if (effTrig2) {
      const m = norm(effTrig2.innerText).match(/(?:Effort|Mức nỗ lực)\s+(.+)$/i);
      if (m) currentEffort = m[1].trim();
      hoverOpen(effTrig2);
      await sleep(220);
      availableEfforts = [...document.querySelectorAll('[role="menu"] [data-effort-id]')].filter(vis).map((el) => ({
        id: el.getAttribute('data-effort-id'),
        label: norm(el.innerText),
        checked: el.getAttribute('aria-checked') === 'true',
      }));
      const checkedEff = availableEfforts.find((e) => e.checked);
      if (checkedEff) currentEffort = checkedEff.id;
    }
    const moreTrig2 = [...document.querySelectorAll('[role="menu"] [role="menuitem"][aria-haspopup="menu"]')].find(
      (el) => vis(el) && /more models|mô hình khác/i.test(norm(el.innerText))
    );
    if (moreTrig2) {
      hoverOpen(moreTrig2);
      await sleep(220);
      for (const el of [...document.querySelectorAll('[role="menu"] [data-model-id]')].filter(vis)) {
        const info = parseClaudeModelItem(el);
        if (info.id && !refreshedModels.has(info.id)) refreshedModels.set(info.id, info);
      }
    }
    await closeClaudeMenus();

    const finalModels = [...refreshedModels.values()];
    const activeModel = finalModels.find((m) => m.checked);
    return {
      chatModeOk: chatRes.ok,
      currentModel: activeModel ? activeModel.id : pickerLabel,
      currentEffort,
      availableModels: finalModels,
      availableEfforts,
      modelNote: modelNote || null,
    };
  } finally {
    await closeClaudeMenus();
  }
}
```

### 5.2. Gemini (`ensureChatModeGemini` & `probeAndSwitchGemini`)

```js
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const vis = (el) => !!el && el.isConnected && el.getClientRects().length > 0;
const norm = (s) => String(s || '').replace(/[\uE000-\uF8FF]/g, ' ').replace(/\s+/g, ' ').trim();

async function ensureChatModeGemini() {
  const btns = [...document.querySelectorAll('gem-segmented-button button, gem-segmented-button [role="button"]')].filter(vis);
  if (!btns.length) {
    return { ok: true, mode: 'chat', alreadyInThread: true };
  }
  const chatBtn = btns.find((b) => /^(cuộc trò chuyện|chat)$/i.test(norm(b.innerText))) || btns[0];
  if (chatBtn.getAttribute('aria-pressed') !== 'true') {
    chatBtn.click();
    await sleep(300);
  }
  return {
    ok: chatBtn.getAttribute('aria-pressed') === 'true',
    mode: chatBtn.getAttribute('aria-pressed') === 'true' ? 'chat' : 'other',
    alreadyInThread: false,
  };
}

function findGeminiPicker() {
  return document.querySelector('button[data-test-id="bard-mode-menu-button"]')
    || document.querySelector('button[aria-label^="Mở công cụ chọn chế độ"]')
    || document.querySelector('button[aria-label^="Open mode picker"]');
}

function hasOpenGeminiMenus() {
  return [...document.querySelectorAll('[role="menu"]')].some(vis)
    || [...document.querySelectorAll('gem-menu-item[data-mode-id]')].some(vis);
}

async function closeGeminiMenus(picker) {
  for (let i = 0; i < 4; i++) {
    if (!hasOpenGeminiMenus()) break;
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 8, clientY: 8 }));
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 8, clientY: 8 }));
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 8, clientY: 8 }));
    await sleep(220);
    if (hasOpenGeminiMenus() && picker) {
      picker.click();
      await sleep(220);
    }
  }
  await sleep(150);
}

async function openGeminiMainMenu(picker) {
  const hasVisibleItems = () => [...document.querySelectorAll('gem-menu-item[data-mode-id]')].some(vis);
  if (hasVisibleItems()) return true;
  for (let attempt = 0; attempt < 3; attempt++) {
    picker.click();
    for (let i = 0; i < 12; i++) {
      await sleep(55);
      if (hasVisibleItems()) {
        await sleep(80);
        return true;
      }
    }
    await sleep(180);
  }
  return hasVisibleItems();
}

function parseGeminiModelItem(el) {
  const id = el.getAttribute('data-mode-id') || '';
  const lines = (el.innerText || '').split(/\r?\n/).map((l) => norm(l)).filter(Boolean);
  const label = lines[lines.length - 1] && /\b(tự động|auto|hydrogen|neon|carbon|pro|flash|ultra|thinking)\b/i.test(lines[lines.length - 1])
    ? lines[lines.length - 1]
    : lines[0] || id;
  const hasLockIcon = [...el.querySelectorAll('mat-icon')].some(
    (ic) => /lock/i.test((ic.getAttribute('fonticon') || '') + ' ' + (ic.getAttribute('data-mat-icon-name') || '') + ' ' + (ic.innerText || ''))
  );
  const locked = el.getAttribute('aria-disabled') === 'true'
    || el.hasAttribute('disabled')
    || hasLockIcon
    || /\b(upgrade|nâng cấp)\b/i.test(el.innerText || '');
  const checked = el.getAttribute('aria-checked') === 'true';
  return {
    id,
    label,
    locked,
    checked,
    badge: locked ? 'Locked / Upgrade' : null,
  };
}

function parseEffortKey(text) {
  const t = norm(text).toLowerCase();
  if (/^(thấp|low)\b/.test(t)) return 'low';
  if (/^(trung bình|medium)\b/.test(t)) return 'medium';
  if (/^(cao|high)\b/.test(t)) return 'high';
  return t;
}

async function openGeminiThinkingSubmenu() {
  const trigger = [...document.querySelectorAll('gem-menu-item[value="thinking_level"]')].find(vis);
  if (!trigger) return [];
  const subId = trigger.getAttribute('aria-controls');
  (trigger.querySelector('button') || trigger).click();
  for (let i = 0; i < 10; i++) {
    await sleep(55);
    const subMenu = subId ? document.getElementById(subId) : null;
    const scope = subMenu || document;
    const items = [...scope.querySelectorAll('gem-menu-item[role="menuitemradio"]:not([data-mode-id])')].filter(vis);
    if (items.length) return items;
  }
  return [];
}

async function probeAndSwitchGemini({ targetModel = null, targetEffort = null, dryRun = false } = {}) {
  const chatRes = await ensureChatModeGemini();
  const picker = findGeminiPicker();
  if (!picker || !vis(picker)) {
    return {
      chatModeOk: chatRes.ok,
      currentModel: null,
      currentEffort: null,
      availableModels: [],
      availableEfforts: [],
      modelNote: 'Gemini mode picker button not found',
    };
  }

  let modelNote = '';
  try {
    await openGeminiMainMenu(picker);
    let availableModels = [...document.querySelectorAll('gem-menu-item[data-mode-id]')].filter(vis).map(parseGeminiModelItem);

    const findMatch = (q) => {
      const nq = norm(q).toLowerCase();
      return availableModels.find((m) => m.id.toLowerCase() === nq)
        || availableModels.find((m) => m.label.toLowerCase() === nq)
        || availableModels.find((m) => m.label.toLowerCase().includes(nq));
    };

    let modelBlocked = false;
    if (!dryRun && targetModel) {
      const match = findMatch(targetModel);
      if (!match) {
        modelNote = `Target model "${targetModel}" not found in Gemini mode menu.`;
        modelBlocked = true;
      } else if (match.locked) {
        modelNote = `Target model "${match.label}" (${match.id}) is locked (aria-disabled/lock). Kept current model.`;
        modelBlocked = true;
      } else if (!match.checked) {
        const el = [...document.querySelectorAll(`gem-menu-item[data-mode-id="${match.id}"]`)].find(vis);
        if (el) {
          (el.querySelector('button') || el).click();
          await sleep(380);
        }
        await closeGeminiMenus(picker);
      }
    }

    if (!dryRun && targetEffort && !modelBlocked) {
      await openGeminiMainMenu(picker);
      const effNodes = await openGeminiThinkingSubmenu();
      if (!effNodes.length) {
        modelNote = (modelNote ? modelNote + ' ' : '') + 'Active Gemini model does not expose thinking_level submenu.';
      } else {
        const nq = parseEffortKey(targetEffort);
        const effTarget = effNodes.find((el) => parseEffortKey(el.innerText) === nq)
          || effNodes.find((el) => norm(el.innerText).toLowerCase().includes(norm(targetEffort).toLowerCase()));
        if (!effTarget) {
          modelNote = (modelNote ? modelNote + ' ' : '') + `Thinking level "${targetEffort}" not found.`;
        } else if (effTarget.getAttribute('aria-disabled') === 'true') {
          modelNote = (modelNote ? modelNote + ' ' : '') + `Thinking level "${targetEffort}" is disabled.`;
        } else if (effTarget.getAttribute('aria-checked') !== 'true') {
          (effTarget.querySelector('button') || effTarget).click();
          await sleep(380);
        }
      }
      await closeGeminiMenus(picker);
    }

    await openGeminiMainMenu(picker);
    availableModels = [...document.querySelectorAll('gem-menu-item[data-mode-id]')].filter(vis).map(parseGeminiModelItem);
    const effNodesFinal = await openGeminiThinkingSubmenu();
    const availableEfforts = effNodesFinal.map((el) => ({
      id: parseEffortKey(el.innerText),
      label: norm(el.innerText),
      checked: el.getAttribute('aria-checked') === 'true',
      disabled: el.getAttribute('aria-disabled') === 'true',
    }));
    await closeGeminiMenus(picker);

    const activeModel = availableModels.find((m) => m.checked);
    const activeEffort = availableEfforts.find((e) => e.checked);
    return {
      chatModeOk: chatRes.ok,
      currentModel: activeModel ? activeModel.label : norm(picker.innerText),
      currentEffort: activeEffort ? activeEffort.id : null,
      availableModels,
      availableEfforts,
      modelNote: modelNote || null,
    };
  } finally {
    await closeGeminiMenus(picker);
  }
}
```

