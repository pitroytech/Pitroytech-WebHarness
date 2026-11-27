# Báo Cáo Audit DOM, Selector & Điều Khiển Model/Effort Thực Chiến (2026-11-25)

- **Worker:** `w1-chatgpt-grok` (`--ns w1_chatgpt_grok`)
- **Phạm vi:** `chatgpt.com` (trang chủ + hội thoại DIL `<dil-thread-id>` + hội thoại hỗn hợp `<mixed-thread-id>`), `grok.com`, `google.com?udm=50`
- **Công cụ:** Pitroytech WebHarness SDK v2.1 (`sdk.mjs` / Chromium WebView2 `9.96.0`, viewport `1440x900`)
- **Trạng thái:** `[DONE-v9.97]` — Chưa sửa mã nguồn `app/`; toàn bộ selector và hàm JS dưới đây đã kiểm chứng trực tiếp trên tab sống (không gửi tin nhắn rác lên tài khoản người dùng).

---

## 1. Tóm Tắt Các Điểm Gãy Nghiêm Trọng Cần Sửa Ngay

1. **ChatGPT (`chatgpt.com`) — Mất hoàn toàn `#prompt-textarea` và `[data-message-author-role]`:**
   - `#prompt-textarea` trả về `0` node (`hasPromptTextareaId: false`). Ô nhập thật là `div.ProseMirror[contenteditable="true"][role="textbox"][data-composer-markdown]`.
   - `[data-message-author-role="user"]` trả về `0` node trên cả hội thoại DIL (`<dil-thread-id>`) lẫn hội thoại thường (`<mixed-thread-id>`).
   - `[data-message-author-role="assistant"]:not(:has(div[data-dil-response]))` cũng trả về `0` node! Hệ quả: trong hội thoại có lẫn cả turn thường lẫn turn DIL, `profiles.default.json` bỏ sót toàn bộ turn thường.
   - `[class*="group/user-message"]` **khớp đúp 2 node cho mỗi lượt User** (1 node ngoài + 1 node con bên trong). Selector khớp chuẩn `1:1` cho User là `[data-chatgpt-search-unit-key$=":user"]` (fallback `.block-BQZwFn > [class*="group/user-message"]`).
   - `detectAccountEmail()` trong `bridge.js` (dòng 2201) đặt ngưỡng `raw.length > 350000`, nhưng `<script id="client-bootstrap" type="application/json">` chứa `"email":"user@example.com"` có kích thước **`400,138` ký tự** nên bị bỏ qua.
2. **Grok (`grok.com`) — `detectModel()` trả về rỗng (`""`) và `.message-bubble` khớp lẫn User + `"Thought for ..."`:**
   - Nút chọn model thật là `button#model-select-trigger` (`innerText: "Fast"`, `aria-label: "Model: Fast"`). `MODEL_PICKERS` trong `bridge.js` chưa có `#model-select-trigger`, đồng thời `MODEL_WORDS` chưa có từ khóa `fast` → `detectModel()` trả về `""` (hoặc có nguy cơ bắt nhầm nút sidebar `button[aria-haspopup]` nếu tiêu đề chat có chữ `"Grok Bot"`/`"Gemini"` dài `<= 60` ký tự).
   - Trên hội thoại 2 lượt User + 1 lượt Assistant (`chatBtns[3]`), `.message-bubble` khớp **3** node (2 User + 1 Assistant có kèm khối `"Grok Thought for 25s ..."`). Tách chuẩn `1:1` bằng `[data-testid="user-message"]` và `[data-testid="assistant-message"] .response-content-markdown`.
3. **Google AI Mode (`google.com?udm=50`) — Bẫy 3 nút cùng có `type="submit"`:**
   - Khi chưa nhập chữ, ô hỏi tiếp `textarea.ITIRGe` có 2 nút `type="submit"` đứng sẵn là **Thêm tệp/chọn mô hình** (`aria-label="Thêm tệp, công cụ và chọn mô hình"`, `class="uMMzHc"`) và **Micrô** (`aria-label="Micrô"`, `class="uMMzHc vpw7Fc"`).
   - Chỉ khi gõ chữ (`"x"`) mới xuất hiện nút gửi `button[type="submit"][aria-label="Gửi"]` (`class="uMMzHc OEueve u7hiGb"`). Nếu `GENERIC_SEND` rơi xuống fallback `button[type="submit"]` khi nút Gửi chưa kịp render hoặc khác ngôn ngữ, `submit()` sẽ bấm nhầm nút `+` mở menu đính kèm!

---

## 2. Bảng Đối Chiếu Selector Cũ vs Mới (Đã Đo Thực Tế)

### 2.1. `chatgpt.com`

| Hạng mục | Selector cũ (`bridge.js` / `profiles.default.json` / `catalog.rs`) | Kết quả đo thực tế (2026-11-25) | Selector mới khuyến nghị |
| :--- | :--- | :--- | :--- |
| **Mode Chat vs Work** | *(chưa có)* | `div[role="group"][aria-label="Chế độ trình soạn thảo"]` chứa `Trò chuyện` & `Công việc` (`aria-pressed="true\|false"`) | `div[role="group"]:has(> button[aria-pressed])` (lọc `Trò chuyện\|Chat` vs `Công việc\|Work\|Tasks`) |
| **Input** | `#prompt-textarea` | **GÃY (`0` node)** | `div.ProseMirror[contenteditable="true"][role="textbox"][data-composer-markdown]`, fallback `div.ProseMirror[contenteditable="true"][role="textbox"]` |
| **Send** | `button[data-testid="send-button"]` / `GENERIC_SEND` | Khi trống chỉ có `button[data-composer-voice-start="true"]`. Khi gõ `"x"`, xuất hiện `<button type="submit" aria-label="Gửi">` (không có `data-testid`) | `form button[type="submit"]:not([data-composer-voice-start])` hoặc `button[type="submit"][aria-label*="Gửi" i], button[type="submit"][aria-label*="Send" i]` |
| **Stop** | `button[data-testid="stop-button"]`, `button[aria-label*="Stop" i]`, `button[aria-label*="Dừng" i]` | *(Chưa kích hoạt generate thật nên không quan sát ở DOM tĩnh)* | Giữ `GENERIC_STOP` + theo dõi thêm khi gửi thật ở pha integration |
| **User turn** | `[data-message-author-role="user"]` | **GÃY (`0` node)** trên cả luồng DIL và luồng thường+DIL. `[class*="group/user-message"]` bị đúp `2x` (`2` và `6` node) | `[data-chatgpt-search-unit-key$=":user"]` \|\| `.block-BQZwFn > div[class*="group/user-message"]` |
| **Assistant turn** | `div[data-dil-response], [data-message-author-role="assistant"]:not(:has(div[data-dil-response]))` | Trên luồng hỗn hợp (3 lượt), chỉ bắt được `1` lượt DIL, bỏ sót `2` lượt thường (`[data-message-author-role="assistant"]` = `0`) | `[data-chatgpt-search-unit-key$=":assistant"]` \|\| `[data-content-search-unit-key$=":assistant"]` \|\| `div[data-dil-response]` *(khớp 100% cả DIL lẫn non-DIL, loại trừ khối `"Đã xử lý trong 50s"`)* |
| **Model / Effort picker** | `button[aria-label="Select ChatGPT model"]` | Nút thật: `button[data-composer-navigation-target="reasoning"]` (`aria-label="Chọn mô hình ChatGPT"`, `data-selected-reasoning-effort="medium\|none\|high"`, text `"Medium"` / `"Tức thì"` / `"5.6 High"`) | `button[data-composer-navigation-target="reasoning"]` + mở `[role="menu"][data-radix-menu-content]` đọc `[role="menuitemradio"][aria-checked="true"]` |
| **Account Email** | `script[type="application/json"]` (`len <= 350000`) | `<script id="client-bootstrap">` dài **`400,138`** ký tự nên bị skip | Nâng ngưỡng `bridge.js:2201` lên `600000` (hoặc đọc `script#client-bootstrap`) |

### 2.2. `grok.com`

| Hạng mục | Selector cũ | Kết quả đo thực tế (2026-11-25) | Selector mới khuyến nghị |
| :--- | :--- | :--- | :--- |
| **Input** | `div.ProseMirror[contenteditable="true"]` (generic) | `<div contenteditable="true" role="textbox" aria-label="Message Grok" class="tiptap ProseMirror ...">` (kèm `<textarea aria-hidden="true">` ẩn) | `div.tiptap.ProseMirror[contenteditable="true"][role="textbox"]` |
| **Send** | `GENERIC_SEND` | Khi trống là `button[data-composer-action="voice"]`. Khi gõ `"x"` xuất hiện `<button type="submit" data-testid="chat-submit" data-composer-action="send" aria-label="Send">` | `button[data-testid="chat-submit"], button[data-composer-action="send"]` |
| **Stop** | `GENERIC_STOP` | *(Chưa gửi thật nên chưa quan sát ở DOM tĩnh)* | Giữ `GENERIC_STOP` (`button[aria-label*="Stop" i]`, `[data-composer-action="stop"]` nếu có) |
| **User turn** | `div[data-testid="user-message"], [data-message-author="user"]` | `[data-testid="user-message"]` khớp chính xác `1:1` (`1` ở `d0a47940`, `2` ở `a124b050`). Không nên dùng `.message-bubble` vì khớp chung cả Assistant | `[data-testid="user-message"]` |
| **Assistant turn** | `div[data-markdown-row] \|\| .message-bubble .response-content-markdown, div[class*="response-content"]` | `.message-bubble` bọc cả khối `"Grok Thought for 25s/47s"`. `.response-content-markdown` chỉ bọc đúng phần câu trả lời sạch, loại bỏ Thought! `div[data-markdown-row]` nằm bên trong `.streamdown-chat-md` (có nguy cơ tách nhiều row nếu câu trả lời dài hoặc lọt vào block khác) | `[data-testid="assistant-message"] .response-content-markdown \|\| [data-testid="assistant-message"] div[data-markdown-row] \|\| [data-testid="assistant-message"]` |
| **Detect Model** | `MODEL_PICKERS` + `MODEL_WORDS` | `button#model-select-trigger` (`text: "Fast"`, `aria-label: "Model: Fast"`). `detectModel()` hiện trả về `""`! | Thêm `'button#model-select-trigger'` vào đầu `MODEL_PICKERS` và thêm `fast` vào `MODEL_WORDS` |
| **Account Email** | `detectAccountEmail()` | `button[data-account-trigger]` có `aria-label="Account menu for User, user@example.com"` → `detectAccountEmail()` bắt được | Đã hoạt động tốt với `button[aria-label*="@"]` |

### 2.3. `google.com?udm=50` (AI Mode)

| Hạng mục | Selector cũ | Kết quả đo thực tế (2026-11-25) | Selector mới khuyến nghị |
| :--- | :--- | :--- | :--- |
| **Input** | `textarea` (`catalog.rs`) | `<textarea class="ITIRGe" placeholder="Hỏi bất cứ điều gì" aria-label="Hỏi bất cứ điều gì">` | `textarea.ITIRGe` (fallback `textarea[aria-label*="Hỏi" i], textarea[aria-label*="Ask" i]`) |
| **Send** | `GENERIC_SEND` (`button[type="submit"]` làm fallback cuối) | **NGUY HIỂM:** 2 nút `+` (`uMMzHc`) và Mic (`uMMzHc vpw7Fc`) đều có `type="submit"`! Khi gõ `"x"` mới mọc thêm `button.uMMzHc.OEueve.u7hiGb[type="submit"][aria-label="Gửi"]` | `button[type="submit"][aria-label*="Gửi" i], button[type="submit"][aria-label*="Send" i], button.OEueve[type="submit"]` *(KHÔNG dùng trần `button[type="submit"]` trên Google AI)* |
| **Answer** | `[data-subtree="aimc"] \|\| ...` | `<div data-subtree="aimc" data-complete="true" ...>` hoạt động chuẩn (`textLen: 225`) | Giữ `[data-subtree="aimc"]` |
| **User turn** | `""` | Trang kết quả khởi tạo từ URL `q=xin+chao` không có user bubble tách riêng (chỉ có heading `H1.UE1JZb` ẩn) | Giữ nguyên theo thiết kế |
| **Account Email** | `detectAccountEmail()` | `<a role="button" class="gb_C gb_nb gb_1" aria-label="Tài khoản Google: User  \n(user@example.com), Gói thành viên của Google">` | Đã hoạt động tốt với `a[aria-label*="@"]` |

---

## 3. Code JS Đã Kiểm Chứng Chạy Thật Trên `chatgpt.com`

### 3.1. `ensureChatModeChatGPT()`

Đảm bảo ChatGPT đang ở chế độ **Trò chuyện (`Chat`)** chứ không phải **Công việc (`Work`)**. Nếu đang ở trang hội thoại có sẵn (`/c/...`) không có thanh gạt chế độ trên cùng thì coi như hợp lệ (`mode: 'thread'`).

```js
async function ensureChatModeChatGPT(timeoutMs = 2500) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const vis = (el) => !!el && el.isConnected && el.getClientRects().length > 0;

  const group = [...document.querySelectorAll(
    'div[role="group"][aria-label*="Chế độ" i], div[role="group"][aria-label*="mode" i], div[role="group"]'
  )].find((g) => {
    if (!vis(g) || g.hasAttribute('data-sidebar-cycle-item')) return false;
    const btns = [...g.querySelectorAll('button[aria-pressed]')].filter(vis);
    return btns.length >= 2 && btns.some((b) => /^(Trò chuyện|Chat)$/i.test((b.innerText || '').trim()));
  });

  if (!group) {
    return { ok: true, mode: 'thread', changed: false };
  }

  const btns = [...group.querySelectorAll('button[aria-pressed]')].filter(vis);
  const chatBtn = btns.find((b) => /^(Trò chuyện|Chat)$/i.test((b.innerText || '').trim()));
  const workBtn = btns.find((b) => /^(Công việc|Work|Tasks)$/i.test((b.innerText || '').trim()));
  if (!chatBtn) return { ok: false, reason: 'chat_button_not_found' };

  if (chatBtn.getAttribute('aria-pressed') === 'true') {
    return {
      ok: true,
      mode: 'chat',
      changed: false,
      workPressed: workBtn?.getAttribute('aria-pressed') ?? null,
    };
  }

  chatBtn.click();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(80);
    if (chatBtn.getAttribute('aria-pressed') === 'true') {
      const box = document.querySelector('div.ProseMirror[contenteditable="true"][role="textbox"], #prompt-textarea');
      return {
        ok: Boolean(box && vis(box)),
        mode: 'chat',
        changed: true,
        chatPressed: chatBtn.getAttribute('aria-pressed'),
        workPressed: workBtn?.getAttribute('aria-pressed') ?? null,
        boxAriaLabel: box?.getAttribute('aria-label') || '',
      };
    }
  }
  return { ok: false, reason: 'switch_timeout', chatPressed: chatBtn.getAttribute('aria-pressed') };
}
```

### 3.2. `probeAndSwitchChatGPT({ targetModel, targetEffort, dryRun })`

Cơ chế DOM thực tế của ChatGPT 2026:
- Nút kích hoạt ngoài composer: `button[data-composer-navigation-target="reasoning"]` mang `data-selected-reasoning-effort` (`"none"` = Instant/Tức thì, `"medium"`, `"high"`).
- Popover Radix `[role="menu"][data-radix-menu-content]` chứa `.Menu-FcZccz[data-model-picker-view="simple|advanced"]` với 2 `ViewTrack`:
  - `simple`: thanh trượt `[data-reasoning-slider="true"]` + `[data-model-picker-power-slider] [role="slider"]` (`aria-valuemin="0"`, `aria-valuemax="2"`, `aria-valuenow="0|1|2"`). Điều chỉnh chuẩn xác bằng `ArrowLeft` / `ArrowRight` trên `[data-reasoning-slider="true"]`.
  - `advanced` (bấm `[data-model-picker-view-toggle="true"]`): danh sách `[role="menuitemradio"]` gồm `GPT-6.2`, `GPT-6`, `GPT-5.6 Sol` (kèm `aria-checked="true"` + `data-model-selected="true"`).

```js
async function probeAndSwitchChatGPT({ targetModel = '', targetEffort = '', dryRun = false } = {}) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const vis = (el) => !!el && el.isConnected && el.getClientRects().length > 0;

  const chatMode = await ensureChatModeChatGPT();
  const btn = document.querySelector('button[data-composer-navigation-target="reasoning"]');
  if (!btn || !vis(btn)) {
    return {
      chatModeOk: chatMode.ok,
      error: 'reasoning_picker_not_found',
      currentModel: '',
      currentEffort: '',
      availableModels: [],
      availableEfforts: [],
      modelNote: '',
    };
  }

  const effortFromSliderVal = (val, max) => {
    if (max === 2) return val === 0 ? 'instant' : val === 1 ? 'medium' : 'high';
    if (max === 3) return ['instant', 'low', 'medium', 'high'][val] || String(val);
    return String(val);
  };
  const normalizeEffort = (raw) => {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return '';
    if (/^(none|instant|tức thì|0)$/.test(s)) return 'instant';
    if (/^(low|thấp)$/.test(s)) return 'low';
    if (/^(medium|trung bình|med)$/.test(s)) return 'medium';
    if (/^(high|cao)$/.test(s)) return 'high';
    if (/^(xhigh|max|maximum|rất cao)$/.test(s)) return 'xhigh';
    return s;
  };
  const readTriggerEffort = () => {
    const raw = (btn.getAttribute('data-selected-reasoning-effort') || '').toLowerCase();
    return raw === 'none' ? 'instant' : raw || normalizeEffort(btn.innerText);
  };

  const ensureMenuOpen = async () => {
    if (btn.getAttribute('data-state') !== 'open') {
      btn.click();
      await sleep(320);
    }
    for (let i = 0; i < 10; i++) {
      const m = document.querySelector('[role="menu"][data-radix-menu-content][data-state="open"]');
      if (m && vis(m)) return m;
      await sleep(80);
    }
    return null;
  };

  const closeMenu = async () => {
    if (document.querySelector('[role="menu"][data-radix-menu-content][data-state="open"]')) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
      await sleep(220);
    }
  };

  const setPickerView = async (menu, wantView) => {
    const group = menu.querySelector('[data-model-picker-view]');
    if (!group || group.getAttribute('data-model-picker-view') === wantView) return;
    const toggle = menu.querySelector('[data-model-picker-view-toggle="true"]');
    if (toggle) {
      toggle.click();
      await sleep(320);
    }
  };

  const readModels = (menu) => [...menu.querySelectorAll('[role="menuitemradio"]')].map((el) => {
    const primarySpan = el.querySelector('span.truncate, div.flex-col > span:first-child') || el;
    const label = (primarySpan.innerText || el.innerText || '').replace(/\s+/g, ' ').trim();
    const fullText = (el.innerText || '').replace(/\s+/g, ' ').trim();
    const descBy = el.getAttribute('aria-describedby') || '';
    const locked = el.getAttribute('aria-disabled') === 'true'
      || el.hasAttribute('data-disabled')
      || /locked|upgrade|nâng cấp|đã khóa|giới hạn/i.test(`${descBy} ${fullText}`);
    const active = el.getAttribute('aria-checked') === 'true' || el.getAttribute('data-model-selected') === 'true';
    const note = fullText.length > label.length ? fullText.slice(label.length).trim() : '';
    return { id: label.toLowerCase().replace(/[^a-z0-9.]+/g, '-'), label, locked, active, note, el };
  });

  const readSlider = (menu) => {
    const slider = menu.querySelector('[data-model-picker-power-slider] [role="slider"], [role="slider"]');
    if (!slider) return null;
    const min = Number(slider.getAttribute('aria-valuemin') ?? 0);
    const max = Number(slider.getAttribute('aria-valuemax') ?? 2);
    const now = Number(slider.getAttribute('aria-valuenow') ?? 0);
    const efforts = [];
    for (let v = min; v <= max; v++) efforts.push(effortFromSliderVal(v, max));
    return { min, max, now, efforts, current: effortFromSliderVal(now, max) };
  };

  let menu = await ensureMenuOpen();
  if (!menu) {
    return {
      chatModeOk: chatMode.ok,
      error: 'menu_open_failed',
      currentModel: '',
      currentEffort: readTriggerEffort(),
      availableModels: [],
      availableEfforts: [],
      modelNote: '',
    };
  }

  await setPickerView(menu, 'simple');
  let slider = readSlider(menu);
  await setPickerView(menu, 'advanced');
  let models = readModels(menu);
  let activeModel = models.find((m) => m.active) || null;

  if (!dryRun && targetModel) {
    const want = targetModel.trim().toLowerCase();
    const hit = models.find((m) => m.label.toLowerCase() === want)
      || models.find((m) => m.label.toLowerCase().includes(want));
    if (hit && !hit.locked && !hit.active) {
      hit.el.click();
      await sleep(380);
      menu = (await ensureMenuOpen()) || menu;
      await setPickerView(menu, 'advanced');
      models = readModels(menu);
      activeModel = models.find((m) => m.active) || activeModel;
    }
  }

  if (!dryRun && targetEffort) {
    const wantEff = normalizeEffort(targetEffort);
    await setPickerView(menu, 'simple');
    slider = readSlider(menu);
    const sc = menu.querySelector('[data-reasoning-slider="true"]');
    if (slider && sc) {
      const targetIdx = slider.efforts.indexOf(wantEff);
      if (targetIdx >= 0) {
        const wantVal = slider.min + targetIdx;
        sc.focus();
        for (let step = 0; step < 6; step++) {
          const cur = Number(menu.querySelector('[role="slider"]')?.getAttribute('aria-valuenow') ?? slider.now);
          if (cur === wantVal) break;
          const goLeft = cur > wantVal;
          sc.dispatchEvent(new KeyboardEvent('keydown', {
            key: goLeft ? 'ArrowLeft' : 'ArrowRight',
            code: goLeft ? 'ArrowLeft' : 'ArrowRight',
            keyCode: goLeft ? 37 : 39,
            bubbles: true,
          }));
          await sleep(220);
        }
        slider = readSlider(menu);
      }
    }
  }

  await closeMenu();
  return {
    chatModeOk: chatMode.ok,
    currentModel: activeModel ? activeModel.label : '',
    currentEffort: readTriggerEffort(),
    triggerText: (btn.innerText || '').replace(/\s+/g, ' ').trim(),
    availableModels: models.map(({ id, label, locked, note }) => ({ id, label, locked, ...(note ? { note } : {}) })),
    availableEfforts: slider ? slider.efforts : [],
    modelNote: activeModel?.note || '',
  };
}
```

---

## 4. Kết Quả Test Thực Tế Trên Tab Sống

1. **Test `ensureChatModeChatGPT()` trên `https://chatgpt.com/`:**
   - Bấm chuyển sang `Công việc`: `aria-pressed="true"`, ô nhập đổi `aria-label="Làm việc với ChatGPT"`.
   - Gọi `ensureChatModeChatGPT()`: tự bấm về `Trò chuyện`, trả về `{ ok: true, mode: "chat", changed: true, chatPressed: "true", workPressed: "false", boxAriaLabel: "Hỏi ChatGPT" }`.
2. **Test `probeAndSwitchChatGPT()` trên `https://chatgpt.com/`:**
   - `dryRun: true`: trả về `chatModeOk: true`, `currentModel: "GPT-6.2"`, `currentEffort: "medium"`, `triggerText: "Medium"`, `availableEfforts: ["instant", "medium", "high"]`, `availableModels`: `GPT-6.2` (`locked: false`), `GPT-6` (`locked: false`), `GPT-5.6 Sol` (`locked: false`, `note: "Ngừng cung cấp vào 23 tháng 12"`).
   - Chuyển `{ targetModel: "GPT-6", targetEffort: "high" }`: DOM cập nhật `currentModel: "GPT-6"`, `currentEffort: "high"`, `triggerText: "6 High"`.
   - Khôi phục `{ targetModel: "GPT-6.2", targetEffort: "medium" }`: DOM trở về `currentModel: "GPT-6.2"`, `currentEffort: "medium"`, `triggerText: "Medium"`.
3. **Test gõ `"x"` rồi xoá sạch trên 3 site:**
   - `chatgpt.com`: `button[type="submit"][aria-label="Gửi"]` xuất hiện khi có `"x"`, biến mất về `button[data-composer-voice-start="true"]` khi xoá; ô nhập trống `""`.
   - `grok.com`: `button[data-testid="chat-submit"][data-composer-action="send"][type="submit"]` xuất hiện khi có `"x"`, biến mất về `button[data-composer-action="voice"]` khi xoá; ô nhập trống `""`.
   - `google.com?udm=50`: `button.uMMzHc.OEueve.u7hiGb[type="submit"][aria-label="Gửi"]` xuất hiện khi có `"x"`, biến mất khi xoá; `textarea.ITIRGe.value === ""`.
4. **Dọn dẹp:** Đã đóng toàn bộ tab thuộc namespace `w1_chatgpt_grok` bằng `close --ns w1_chatgpt_grok --all`.

