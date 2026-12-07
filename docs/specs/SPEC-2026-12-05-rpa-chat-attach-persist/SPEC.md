---
artifact_type: "completed-spec"
spec_id: "SPEC-2026-12-05-rpa-chat-attach-persist"
status: "archived"
title: "Chat attach (ảnh + tệp) + persist hội thoại + playbook docs — rev7"
archived_at: "2026-12-07T00:59:09+07:00"
source_file: "SPEC-2026-12-05-rpa-chat-attach-persist.md"
source_sha256: "77f16b9e64a9e88cb92a41db5a30c51cdb1ad3b6e23e2b35b2050958f8aa4964"
implementation_ref: "12c04aa20090cd33c9ade87de2ca965046f50e31"
working_tree: "dirty"
related_paths: ["src/containers/sidepanel/components/ai_chat", "src/services/ai/macro_agent/service.ts", "src/services/mcp_bridge", "mcp", "uat", "src/i18n/vi.js", "src/settings/tabs/docs_content.ts", "scripts/i18n-whitelist.json"]
---

# Spec: Chat attach (ảnh + tệp) + persist hội thoại + playbook docs — rev7

> rev3: merge re-review-rev2. rev4: vá 9 blocker final-gate 1. rev5: vá 5 blocker final-gate 2. rev6: vá final-gate 3 + owner addenda.
> **rev7: parent repair pass sau post-worker code review — không đổi product scope/kiến trúc:**
> (R1) UI thao tác trước hydrate bị khóa; error preflight cũng phát settled sau React commit; clearChat với transcript rỗng là canonical hợp lệ.
> (R2) Canonical lưu `historyTurnId` cho UI + internal `uivTurnId` cho service message/ảnh; hydrate giữ turn boundary để trim nguyên lượt, đồng bộ transcript/service và không prune ảnh lượt hiện tại (kể cả Anthropic tool-result tail).
> (R3) ingest preflight bằng file size + sniff nhỏ trước cấp phát; tổng text đếm bytes; extension text không nằm allowlist bị từ chối; pending ingest thật sự abort; mixed clipboard giữ cả text lẫn file; modal focus restore sau `afterClose`; ảnh transcript có keyboard activation.
> (R4) MCP `image_path` fail-closed dựa trên capability do extension đang kết nối advertise, không dựa version tĩnh của Node bridge; chỉ path tuyệt đối + regular file; O_NONBLOCK + fstat chống FIFO; loop dừng đúng cap+1; docs dùng MiB.
> T7 cập nhật deterministic tests cho các findings; review IDs: `9fbd9f11` (UI), `5960a51b` (service/persist), `d9816018` (MCP). Parent xác minh từng finding trước repair; trạng thái repair đang thực hiện, chưa Final Gate.

Các thay đổi lớn của rev3 so rev2 (giữ nguyên): canonical v3 images map 1 nguồn; savedProviderKey = samplingKey history; fallback bảng; clearChat giữ serviceMessages; MCP readiness; validate 2 đầu; attachments seq; i18n `${name}`; DAG T1→T2/T3→T4→T5→T6→T7.

## Context Snapshot

- Project / module: RPA fork (Ui.Vision) — extension MV3, side panel AI Chat (`src/containers/sidepanel/components/ai_chat/`), engine `src/services/ai/macro_agent/service.ts`, MCP bridge `mcp/uivision-mcp-bridge.js` + client `src/services/mcp_bridge/index.ts`.
- Supersedes: none (spec mới; vòng trước `SPEC-2026-12-05-rpa-settings-docs-tab` đã archive).
- Stack / runtime: TypeScript + React + antd, webpack (Chrome/Brave MV3 ≥112 **và** Firefox ≥115 — repo có `build-ff`; webpack dùng Babel TS preset, **không typecheck** — build PASS không chứng minh type safety); MCP bridge node (ws 8.21.1, maxPayload default 100MiB) stdio↔WebSocket port 50888; i18n `t()` (`src/i18n/index.js` interpolation `${name}`) + `src/i18n/vi.js`, audit gate + whitelist consume-once (chỉ miễn literal chủ ý file+line+kind+string).
- Current behavior (các mốc code đã verify bởi reviewer):
  - `send()` no-op khi `processRunning || prompt===''` (`index.tsx:328-330`); nút gửi disabled khi text rỗng (~692, dùng `trim()`); processRunning thay nút gửi bằng nút **Stop** (~633-692) — KHÔNG có hàng đợi tin.
  - History: `MacroAgentService.messages` mutate độc lập React; `run()` ~248; provider/model/baseURL đổi → wipe qua `samplingKey` (~268-272, init `''` ~172); KHÔNG có converter history hiện hữu; image parts Anthropic ~453 (media_type PNG hard-code cho crop) / OpenAI ~941; budget ~4000 tokens/ảnh ~527-549; `pruneOldImages` giữ 3 ảnh cuối khi >8, áp **cả ảnh user mới** (~598-619, stub "screenshot cũ"); budget trim chỉ cắt service history, UI không báo.
  - UI: `openImageFullSize` mở **tab mới** (~116); `ConversationItem` 1 trường `image?` (`ai_conversation.ts:10-18`); `clearChat()` chỉ wipe UI giữ service history có chủ ý (~401-406); `newChat()` reset cả hai.
  - Storage: `chrome.storage.session` 10MB (Chrome/Brave ≥112; ≤111: 1MB), mất khi browser đóng **lẫn extension reload/update/disable**; wrapper chỉ expose get/set (`web_extension.js:103`), `cs_channel_key.ts` có pattern feature-detect; `getBytesInUse` phải gọi native.
  - MCP hiện trạng trước feature: `send_chat` chỉ message/new_chat, client dùng fixed delays, no ready gate; relay trước owner. Repair rev7 giữ serial protocol nhưng readiness là deadline tổng + image capability được quảng cáo bởi extension đã chọn; owner fail-closed trước forward.
  - `docs_content.ts` ~214 + `tool_catalog.ts` desc `get_chat` + bridge description ghi "transcript chỉ chữ, ảnh bị bỏ qua".
- Desired behavior: đính kèm ảnh+tệp text 3 lối; hội thoại sống xuyên đóng/mở sidebar trong cùng browser session (mất khi đóng browser/extension reload — đặc tính platform, docs ghi); Pi `send_chat(message, image_path)`; docs/knowledge đồng bộ.
- Relevant files to read: như Context liệt kê + `src/common/web_extension.js`, `package.json`, `webpack.prod.config.js` (~55-67 Babel preset), `src/i18n/index.js` (interpolation).
- Existing constraints: không force-push; commit/push sau gates+review+UAT owner; i18n label qua `t()`+vi.js; EP worker không commit/push; UAT profile Brave 19998/19999; gates: build + build-ff + i18n-audit + verify-tool-catalog + diff-check; UI calm — reuse palette `.chat-footer` hiện có, không hex mới; copy giọng **"Bạn"**; Pre-lock rút gọn (additive, UX Baseline vẫn đầy đủ).

## Objective

- Đường đưa ảnh + tệp text vào hội thoại (user 3 lối, Pi qua MCP) + hội thoại bền qua đóng/mở sidebar — với hợp đồng snapshot/hydrate đủ chặt để "mở lại panel rồi tiếp tục đúng ngữ cảnh" là điều kiện test được, không phải lời hứa.
- Success measurable: attach đúng routing; attachment-only gửi được; **hydrate xong gửi lượt mới → model dùng đúng ngữ cảnh** (check bắt buộc); Pi image_path tới model qua owner mới, fail-closed qua owner cũ; lỗi mọi loại báo rõ có hướng xử lý; docs + playbook đủ cho session Pi mới.

## Scope

- In:
  - Composer attach: "Đính kèm" trong popover "+" (picker multi, extension allowlist), drag-drop overlay (chỉ khi `dataTransfer.types` có `Files`), paste mọi clipboard item `kind='file'` (ảnh lẫn file; text thuần vào ô gõ); clipboard ảnh không tên → `paste-<YYYYMMDD-HHMMSS><3hex>.<ext theo sniff>` (jpg/gif/webp đúng loại, không phải luôn png).
  - **Một danh sách attachments có `id` + `seq`** theo thứ tự nhận (không tách images[]/textFiles[]); async xử lý giữ vị trí (chip pending); remove pending → cleanup async (abort decode/resize, bỏ chip).
  - Chips: thumbnail/tên+size "12.3 KB", removable ≥44px; gửi khi text HOẶC ≥1 attachment ready; processRunning: attach được, nút **Stop** như hiện trạng — tin soạn giữ trong ô, KHÔNG queue, KHÔNG tự gửi (ghi UI rõ bằng status text hiện có).
  - Render transcript: attachments theo thứ tự; ảnh inline mở tab full-size bằng click + keyboard Enter; file chip → Modal nội dung (text selectable, Esc/×, `afterClose` focus trả đúng chip); multi-attachment tuần tự; hydrate chỉ render image refs đã decode-validate, width/height từ canonical.
  - Persist `chrome.storage.session` key `aiChatConversation` — **canonical v3**: `{version:3, savedProviderKey, uiItems, serviceMessages, images}` (chi tiết Thuật ngữ); save tại commit point qua serialized queue + epoch (rev4); trim ảnh theo attachId / turnId range; hết ảnh vẫn quá → báo lưu thất bại.
  - MCP: bridge `image_path` optional — **handshake version probe trước forward**; owner mới xử lý path→dataURL; owner cũ → fail-closed isError; extension chỉ nhận `image_data`; `get_chat` placeholder literal `[ảnh: <tên>]` / `[tệp: <tên>]` (escape); desc get_chat/send_chat cập nhật bridge + catalog + docs_content (~214).
  - Docs: `rpa-fork.md` + `PROJECT_CATALOG.md` + pointer `AGENTS.md`.
  - Firefox: gate `npm run build-ff` PASS (runtime FF out).
- Out:
  - File nhị phân parser; capability map đầy đủ (chỉ map lỗi unsupported-image đã nhận diện theo provider); `storage.local`; multi-window sync (last-writer-wins, docs ghi); cứu run giữa chừng; Firefox runtime UAT; lightbox mới; nút Copy riêng; **persist vision crops** (crop là ngữ cảnh tạm — khi save thay placeholder text; docs ghi rõ model không còn thấy crop cũ sau reopen); durable owner ngoài panel cho flush tuyệt đối (pagehide là best-effort, ghi rõ).

## Thuật ngữ

- **attachment** = file user/Pi đính vào tin; biểu diễn UI: `{id, seq, kind:'image'|'file', name, size?, status:'pending'|'ready'|'error', dataUrl?, width?, height?, content?}`.
- **canonical v3** = `{version:3, savedProviderKey, uiItems, serviceMessages, images}`:
  - `savedProviderKey` = **samplingKey sở hữu history** tại thời điểm export (atomic `{samplingKey, messages}` từ service) — KHÔNG phải config hiện tại.
  - `uiItems` = transcript UI (text, attach refs theo `attachId`, textFiles kèm `content`, placeholder trim/trim-quota).
  - `serviceMessages` = raw provider messages lúc save; **vision crop base64 thay bằng placeholder text** trước save; ảnh user giữ part `uivAttachId` + `uivTurnId` (internal rep). Bản canonical thêm top-level `uivTurnId` vào từng message để trim nguyên lượt sau hydrate; import tách nó vào `msgMeta` và xoá trước runtime/wire.
  - `uiItems` mỗi row có `historyTurnId` khớp service `uivTurnId`; quota trim xóa đúng lượt ở cả service lẫn transcript. Legacy snapshot thiếu IDs → gom thành một trim group an toàn (không cắt lẻ tool exchange).
  - `images` = map `{attachId → {dataUrl, width, height, name}}` — nguồn dataURL DUY NHẤT trong canonical (không lưu lặp base64).
  - Gửi wire: build parts từ images qua attachId, **strip `attachId` metadata** trước khi serialize API body.
- **commit point (rev6/R1)** = **save owner là UI component; service snapshot-at-emit**: service gán `historyRev` + `turnId` (mọi message kể cả synthetic/error/nudge) và khi turn kết thúc (gồm stop/error — commit nguyên trạng dở) **tự chụp history snapshot đồng bộ** rồi emit `settled{turnId, historyRev, snapshot}`; preflight error (thiếu key/model/consent/config) cũng phải đi qua cùng finally/settled path để UI `You` + `Error` được lưu sau React commit. Component xử lý xong success/error/stop của **đúng turnId đó** + React commit các update đó (gồm error item từ send().catch()) → merge uiItems đã commit của turn vào snapshot → save qua queue; turn mới bắt đầu trước merge không làm lệch — snapshot đã chụp tại emit. **Turn đang chạy: debounce KHÔNG save transcript** (mọi item của turn chạy bị loại; chỉ settled mới lưu) — đóng panel trước settle → snapshot committed trước, không bao giờ reopen thấy tin model không nhớ. `pagehide` flush best-effort cùng contract.
- **UI history turn identity (R2)** = canonical `uiItems[].historyTurnId` khớp service `uivTurnId` internal metadata; import giữ metadata, raw provider wire luôn strip metadata. Rebuild fallback gán turn identity nhất quán theo nhóm You + Action/AI/Error. `trimOldestTurnRange()` trả turnId đã bỏ; quota retry xóa CHỈ uiItems cùng ID, hydrated items không có identity không được xóa hàng loạt.
- **storage queue (rev6)** = singleton module-scoped serial; reset luôn enqueue sau ops trước (thứ tự tuyệt đối trong context); **`saveGeneration` áp cho snapshot object chụp trước reset** — snapshot cũ (debounce timer lơ lửng, settled emit trước reset) bị bỏ dù callback chạy; **settled event MỚI sau clearChat (run vẫn chạy) tạo snapshot generation mới** — uiItems sau clear + serviceMessages hiện hành (contract giữ context); `epoch` chỉ discard hydrate stale. Không claim cross-window — 2 window = last-writer-wins.
- **hydrate barrier**: handle register sớm kèm `ready` promise; send/newChat qua MCP await readiness (timeout 5s → isError); user UI gửi bị khóa tới khi hydrate settle.
- **fallback pipeline (rev5 — tuần tự, mỗi bước quyết đi/tiếp; mọi nhánh import thành công set samplingKey)**:
  | Bước | Kiểm | Hành vi |
  |---|---|---|
  | 1 | JSON parse fail / version ≠ 3 | **TERMINAL**: trống + toast |
  | 2 | `images` ref hỏng (attachId thiếu map / dataURL sai scheme / decode fail) | **BƯỚC TIẾP TỤC** (không terminal): placeholder hóa ref hỏng, giữ phần valid + toast — rồi sang bước 3 |
  | 3 | uiItems + serviceMessages structure validation | ghi trạng thái: cả hai valid / chỉ một / không cái nào |
  | 4 | provider compatibility: `savedProviderKey` vs samplingKey hiện tại | mismatch → **KHÔNG bao giờ import raw khác provider** — đi rebuild text-only từ uiItems (nếu uiItems valid; không valid → trống + toast) |
  | 5 | match key + cả hai valid | import serviceMessages + set samplingKey |
  | 6 | serviceMessages corrupt, uiItems valid | rebuild text-only từ uiItems (context block textFiles escape `"`/`</file>`, thứ tự seq) + set samplingKey + toast |
  | 7 | uiItems invalid, serviceMessages valid, match key | import serviceMessages phần hợp lệ + toast |
  | 8 | không cái nào valid | trống + toast |
  - Key set theo nhánh: import raw → samplingKey từ snapshot; rebuild → samplingKey hiện tại. Test từng hàng + lỗi chồng (hàng 2×hàng 6, hàng 3×hàng 4).
- **image_data** = key args owner tạo sau khi đọc `image_path` (dataURL ≤4MB); extension nhận `image_path` nguyên văn = owner cũ → isError.
- **trim unit (rev4)**: ảnh user trim theo `attachId` (xóa images[id] + placeholder uiItems + part text placeholder serviceMessages — part nhận diện qua metadata attachId); cần cắt sâu hơn → trim theo **turnId range**: service gán `turnId` cho mỗi round request (user message + TẤT CẢ assistant/tool_use/tool_result tới assistant cuối) — trim xóa trọn range, không cắt lẻ call/result (bảo vệ tool pairing cả 2 provider shape).

## Assumptions

- storage.session 10MB tổng extension; đo occupancy = estimate JSON length (primary) + `getBytesInUse` native nếu có; authoritative = catch `set()` fail; **phân biệt quota** (error name/message QuotaBytesExceeded... Chrome/Firefox shape) vs storage error khác — storage error khác: giữ ảnh, báo `attachSaveFailed`, không trim vô ích.
- Resize lúc ingest mọi lối (kể cả MCP path qua bridge dataURL): decode-check trước (Image/createImageBitmap), pixel cap decoded ≤ 40MP (quá → reject `attachErrImageTooLarge`), max side 1024 luôn áp theo **pixels** (PNG nhỏ-bytes vẫn resize nếu pixel lớn); JPEG 0.85 nền trắng nếu alpha; giữ PNG nguyên bản CHỈ khi bytes ≤300KB **và** max side ≤1024; animated GIF → frame đầu tĩnh (docs ghi).
- Ảnh validate 2 đầu: bridge — `image_path` tuyệt đối + regular file (stat precheck + `O_NONBLOCK` + fstat handle), extension allowlist + magic bytes đầy đủ (PNG `89504E47`, JPEG `FFD8FF`, GIF `47494638`, WEBP `RIFF`+`WEBP`@8), **bounded read LOOP** cùng handle đến EOF hoặc đúng cap+1 (short read, file growth sau stat; close `finally`); cap **2.5MiB = 2,621,440 bytes inclusive**. Extension — capability hello `send_chat.image_data.v1` + validate `image_data` scheme/decoded ≤2.5MiB/decode dims. Decode-40MP-preflight không bảo đảm tránh cấp phát lớn — giới hạn primary là byte cap; decode failure xử lý try/catch riêng (ghi rõ giới hạn).
- Model không-vision: chỉ map lỗi đã nhận diện theo provider; message `t('aiChat.visionUnsupported')` + message gốc; dịch chủ động (service ngoài inventory audit).
- Provider switch giữa phiên đang mở vẫn wipe history im lặng (hiện trạng); canonical chỉ chữa sau reopen — User Test ghi kỳ vọng.
- MCP image capability handshake: extension advertises `features: ['send_chat.image_data.v1']` in its WebSocket hello; owner bridge binds features to the actual browser connection. Direct `image_path` checks the exact selected connection before reading; relay probes owner `bridge_status` on that same relay session and requires the selected-extension line `extension-capability: send_chat.image_data=1` (multiline exact parse, timeout 3s fail-closed). Node bridge version alone NEVER proves extension support; owner also rechecks the exact target connection before forwarding `image_data`.
- Copy sản phẩm giọng "Bạn"; label placeholder `[ảnh: ...]` trong transcript get_chat là literal (chủ ý — ngoài inventory).

## Open Questions

- Không còn.

## Approach

- 3 lớp giữ nguyên (attach pipeline / persist+hydrate / MCP); rev3–rev7 vá contract mutation/save/readiness/validation và post-worker edge cases — không đổi product architecture.
- lý do chọn canonical v3 images-map: 1 nguồn dataURL duy nhất giải quyết đồng thời identity trim + duplicate bytes + crop policy (không persist crop); metadata attachId trong serviceMessages là internal rep — strip lúc wire, không gửi lên API.
- Phụ thuộc DAG: T1 → T2 → T4 → T5 → T6 → T7 và T1 → T3 → T4 (T3 song song T2); T5 depends [T1, T4] (message MCP đi qua renderer T4); T7 depends [T2, T5] (cả T3, T4 đã trong chuỗi); gate cuối sau T6 + T7.

## Diagram

```mermaid
flowchart TD
  subgraph Ingress[3 lối vào - 1 attachments list có seq]
    P1[nút + → Đính kèm picker]
    P2[Drop - chỉ khi Files types]
    P3[Paste - mọi kind=file - không tên → paste-<ts>.<ext theo sniff>]
  end
  P1 --> R{Router: extension + sniff - decode-check ≤40MP}
  P2 --> R
  P3 --> R
  R -->|ảnh| RESIZE[Ingest resize ≤1024px - JPEG .85 nền trắng - PNG giữ nếu ≤300KB và ≤1024px] --> CHIP
  R -->|text ≤200KB - tổng ≤500KB| CHIP
  CHIP[Chips pending→ready - seq giữ vị trí] --> SEND[Gửi khi text HOẶC ≥1 ready - processRunning: Stop nút - draft giữ không queue]
  SEND --> ATTS[attachments list vào run]
  ATTS --> PARTS[image parts: images map theo attachId - strip metadata trước wire - media_type từ dataURL]
  ATTS --> CTX[Context block escape tên + nội dung]
  PARTS --> SVC[run - history + samplingKey]
  CTX --> SVC
  SVC --> HC[settled: service snapshot-at-emit turnId + historyRev]
  HC --> SS[UI merge đúng turn sau React commit - producer generation check]
  SS --> SAVE
  PI[P Pi] -->|send_chat + image_path| BRIDGE{bridge: relay hay owner?}
  BRIDGE -->|relay| PROBE[probe bridge_status extension-capability on same session] -->|missing/timeout| FAIL[isError fail-closed - no forward]
  PROBE -->|feature yes| FWD[forward image_data]
  BRIDGE -->|owner trực tiếp| OWNR[owner: capability on exact conn - absolute regular file - O_NONBLOCK + bounded cap+1]
  FWD --> OWNR
  OWNR --> CL[client: total deadline 5s registration+hydrate - sync reserve] --> MSG[Message transcript: ảnh inline keyboard tab + file chip modal]
  MSG --> UC[uiItems changed - debounce commit]
  UC --> SAVE[storage queue + producer generation: canonical v3 - turn IDs - images map 1 nguồn - crop → placeholder khi save]
  SAVE --> TRIM[set() quota → trim attachId / turn - hết → attachSaveFailed không khẳng định persist]
  SAVE --> HY[hydrate barrier: ready promise - bảng fallback - samplingKey set mọi nhánh import]
  NEW[Chat mới: reset all + generation bump] --> SAVE
  CLEAR[Xóa chat: wipe UI + save uiItems rỗng - GIỮ serviceMessages] --> SAVE
```

## Bỏ qua

- IndexedDB + onStartup cleanup; capability map đầy đủ; multi-window sync; lightbox mới; nhị phân parser; Firefox runtime UAT; nút Copy riêng; persist vision crops; durable owner ngoài panel (pagehide best-effort).

## Risks

- **Snapshot lệch UI/history**: service snapshot-at-emit + save đúng historyTurnId sau React commit (rev7); debounce/pagehide chỉ dùng committed snapshot; T7 test giữa log↔push/tool calls/error/stop và follow-up thật.
- **pagehide async không bảo đảm**: best-effort ghi rõ; commit point chính là settle + queue, pagehide chỉ lưu committed snapshot gia tăng.
- **Epoch/queue**: queue serial + producer generation (snapshot cũ bỏ; settled mới sau clearChat tạo generation mới); `epoch` chỉ discard stale hydrate; T7 test 14e/15b.
- **Quota**: phân biệt quota vs storage error; trim attachId → turn; hết → `attachSaveFailed`, giữ RAM, không khẳng định persist.
- **Multi-window**: last-writer-wins thuần (không epoch cross-window — đúng thực tế), chấp nhận lệch, docs ghi.
- **Extension reload/update mất storage.session** — docs + User Test kỳ vọng.
- **MCP version skew**: probe fail-closed; ma trận test new/new + new/old (owner cũ); old/new không xảy ra vì extension cũ không gửi image_path (client cũ không biết key) — ghi giả định deploy cùng PR.
- **MCP capability skew**: extension connection phải advertise `send_chat.image_data.v1`; direct owner rechecks exact socket, relay probes capability trên owner connection rồi owner rechecks trước send. Missing/timeout → isError, không forward. T7 có direct new-bridge/old-extension và relay new/old no-forward.
- **i18n**: keys section riêng, `${name}` interpolation; whitelist chỉ khi literal chủ ý.
- **JPEG alpha/chữ nhỏ screenshot**: composite nền trắng; fixture chữ nhỏ quyết giữ/thay.

## UX Baseline

1. **Keyboard**: Tab: "+" → menu items → textarea → chips → gửi; Enter gửi khi hợp lệ; Esc đóng dropdown/modal; chip × Enter bỏ.
2. **Focus**: `:focus-visible` rõ; đóng dropdown/modal trả focus về trigger/chip (test `document.activeElement`); mouse không black ring.
3. **A11y**: chip × aria-label "Xóa đính kèm: <tên đầy đủ>"; filename ellipsis nhưng accessible name đầy đủ; overlay `role="status"`; modal title accessible; contrast ≥4.5:1; × target ≥44px.
4. **Viewport**: panel 260px — chips scroll ngang, không tràn/đè.
5. **States**: composer: empty / chips pending (khóa gửi tới ready) / ready / lỗi từng file (toast, hợp lệ giữ) / processRunning (Stop nút hiện có — draft giữ, không queue, không tự gửi). Transcript: empty (mẹo hiện có) / trim placeholder / hydrate fallback toast / save-failed toast (`attachSaveFailed`).
6. **Nhất quán**: reuse palette `.chat-footer` + dark override; không hex mới.
7. **Platform surfaces**: theo theme hiện có; không input surface mới.
8. **Copy**: giọng "Bạn"; lỗi nêu vấn đề + recovery ("đổi model ở Cài đặt > AI", "bỏ bớt tệp", "khởi động lại MCP server"); placeholder i18n dùng `${name}`.

## i18n keys (enumerate — dùng `${name}` interpolation đúng `src/i18n/index.js`)

`aiChat.attachMenuItem`, `aiChat.attachDropOverlay`, `aiChat.attachTooltip`, `aiChat.attachChipRemoveAria` (`Xóa đính kèm: ${name}`), `aiChat.attachFileChipAria` (`Tệp đính kèm: ${name}`), `aiChat.attachImageChipAria` (`Ảnh đính kèm: ${name}`), `aiChat.attachImageOpenAria` (`Mở ảnh đính kèm: ${name}`), `aiChat.attachPending` (`Đang xử lý ${name}…`), `aiChat.attachErrTooMany`, `aiChat.attachErrTextTooLarge` (`${name}`), `aiChat.attachErrTotalTooLarge`, `aiChat.attachErrImageTooLarge` (`${name}`), `aiChat.attachErrImageRead` (`${name}`), `aiChat.attachErrUnsupported` (`${name}`), `aiChat.attachErrTextRead` (`${name}`), `aiChat.attachQuotaTrimmed`, `aiChat.attachSaveFailed`, `aiChat.attachHydrateFallback`, `aiChat.visionUnsupported`. Placeholder `[ảnh: <tên>]`/`[tệp: <tên>]` literal chủ ý (whitelist entry nếu audit bắt). Nếu implement cần key ngoài danh sách → khai `OUT_OF_SPEC_ADDITIONS`, không silent hard-code.

## Task List

### Task 1: Service — attach parts + canonical v3 + history API + snapshot contract
- id: T1
- depends_on: []
- wave: 1
- risk: T2
- Acceptance:
  - Attachments một danh sách `{id, seq, kind, name, status, ...}` vào `run()`; **duy nhất hàm `attachmentsToParts()`** build image parts từ images-map theo attachId (media_type từ dataURL thật — không hard-code PNG), strip attachId trước wire — mọi path gửi (lượt mới, retry, rebuild) đều qua hàm này; text → context block escape `"`/`</file>` giữ seq xen kẽ ảnh; attachment-only hợp lệ; điều kiện gửi mở rộng ở UI (T3).
  - Async giữ thứ tự: resize/đọc hoàn thành đảo thứ tự vẫn render đúng seq (placeholder pending giữ slot).
  - **Snapshot contract rev7**: service gán `historyRev` + `turnId` (mọi message kể cả synthetic/error/nudge); khi turn kết thúc (gồm stop/error — commit nguyên trạng dở) **service tự chụp history snapshot SYNC tại thời điểm emit** rồi phát `settled{turnId, historyRev, snapshot}` — snapshot không thể lệch bởi turn mới; **save owner là UI component**: xử lý xong success/error/stop của đúng turnId + React commit các update đó (gồm error item từ send().catch()) → merge uiItems committed của turn vào snapshot → save; `exportHistorySnapshot()` vẫn atomic `{samplingKey, messages, historyRev, turnIndex}` — **savedProviderKey = samplingKey history**; **materialize mọi image ref trong messages** (duyệt toàn bộ history — mọi path gọi provider: lượt mới, retry, follow-up sau hydrate) qua duy nhất `attachmentsToParts()`, không mutate canonical, strip attachId cả 2 shape.
  - `importHistory(canonical)` theo **bảng fallback** (Thuật ngữ): mọi nhánh import thành công **set samplingKey**; no-op khi processRunning; corrupt → theo hàng bảng, không đoán schema.
  - Prune policy sửa: không prune ảnh thuộc lượt hiện tại; ảnh user cũ prune như hiện trạng nhưng stub `[ảnh cũ đã lược khỏi ngữ cảnh model]` (không nói "trang đã đổi" cho ảnh user attach); budget trim không đụng UI items.
  - Model không-vision: map lỗi đã nhận diện theo provider → `t('aiChat.visionUnsupported')` + message gốc; còn lại path E353.
- Reproduce: `cd 'D:/pcloud/workspace/code/extension/RPA' && npm run build -- --stats=errors-only` (bash-safe) → PASS (build = Babel, không typecheck; nếu `tsconfig.json` tồn tại chạy thêm `npx tsc --noEmit` và ghi kết quả)
- Verify: build PASS; hành vi qua T7 (không inspect internals)
- Files:
  - `src/services/ai/macro_agent/service.ts` — run() ~248, parts ~453/~941, prune ~598-619
  - `src/containers/sidepanel/components/ai_chat/ai_conversation.ts` — `ConversationAttachment`
  - `src/containers/sidepanel/components/ai_chat/index.tsx` — điều kiện gửi (~328-330 + ~692 cả `trim()`)
  - `src/i18n/vi.js` — `visionUnsupported` + keys lỗi attach (dùng trước T3 chỉ định)

### Task 2: Persist — canonical v3 + storage queue + hydrate barrier
- id: T2
- depends_on: [T1]
- wave: 2
- risk: T2
- Acceptance:
  - Save tại commit point rev7: settled{snapshot} → component merge uiItems sau React commit đúng turnId → save; **turn đang chạy: debounce/pagehide KHÔNG save transcript hoặc live service history** — chỉ dùng committed snapshot; Stop vẫn pending tới settled; pagehide best-effort; queue singleton serial + **producer generation áp cho snapshot cũ** — settled MỚI sau clearChat tạo generation mới (uiItems sau clear + serviceMessages hiện hành — giữ context đúng contract).
  - **Producer generation**: `saveGeneration` tăng mỗi newChat/clear/reset; settled callback check generation trước enqueue; snapshot cũ không thể enqueue sau reset. In-flight UI/service items mang run/historyTurnId riêng.
  - Canonical v3: images map 1 nguồn; save thay vision-crop base64 trong serviceMessages bằng placeholder text; uiItems giữ attachId refs.
  - Hydrate barrier: handle register sớm kèm `ready`; UI send/Enter khóa, newChat/clearChat await tới settle; **validate images ref trước import** (theo hàng 2 bảng fallback — orphan → placeholder giữ phần valid) và UI chỉ dựng từ `ImportOutcome.images`; theo **bảng fallback** + toast key tương ứng.
  - `newChat()`: reset all + epoch bump; `clearChat()`: wipe UI + save canonical `{uiItems: [], serviceMessages giữ, images chỉ còn ảnh của serviceMessages}` — reopen agent còn nhớ (docs ghi khác 2 nút).
  - Quota: catch `set()` → phân biệt quota/storage-error; quota → trim attachId (2 nơi đồng bộ + placeholder) → **turnId range trọn vẹn** (không cắt lẻ call/result) → retry ≤2; hết → giữ RAM + toast `attachSaveFailed`, KHÔNG khẳng định persist; storage error khác → giữ ảnh + `attachSaveFailed`.
  - Test bắt buộc T7: hydrate xong gửi lượt mới (context nối); close tại cả 2 thứ tự log/push + giữa tool calls + sau stop/error rồi mở + **gửi follow-up thật cả 2 provider** (snapshot nhất quán); đóng panel trước settle → snapshot committed trước; delayed debounce + late settled sau newChat VÀ clearChat (kể cả reset lúc run đang chạy) — generation chặn; newChat lúc hydrate (promise-controlled) = await rồi reset — không đè; clearChat reopen vẫn context; **payload wire sạch attachId** (kiểm qua cả 2 provider path + follow-up sau hydrate + retry).
- Reproduce: như T1
- Verify: T7 cases persist + race + quota PASS
- Files:
  - `src/containers/sidepanel/components/ai_chat/index.tsx` — pattern storage.session: `cs_channel_key.ts` (feature-detect)
  - `src/services/ai/macro_agent/service.ts` — snapshot + import T1

### Task 3: Composer UI — ingress + chips
- id: T3
- depends_on: [T1]
- wave: 2
- risk: T2
- Acceptance:
  - Popover "+" thêm "Đính kèm" (giữ 2 mục cũ + tooltip `attachTooltip`); picker multi extension allowlist `.png,.jpg,.jpeg,.webp,.gif,.txt,.md,.json,.csv,.log,.js,.yaml,.yml,.xml,.html`.
  - Router: inspect tối đa 12-byte prefix trước full read; extension + MIME hint; MIME rỗng (drop Explorer) vẫn nhận theo extension; paste mọi `kind='file'` — ảnh không tên → `paste-<ts>.<ext theo sniff>`; MIME/extension conflict → sniff thắng cho ảnh, allowlisted extension cho text; named unknown extension (kể cả `.exe` + `text/plain`) bị từ chối; clipboard mixed giữ file chip + plain text vào composer.
  - Drop chỉ khi `dataTransfer.types.includes('Files')`; text selection drop bỏ qua im lặng.
  - Chips theo seq (pending giữ slot, `attachPending`); thumbnail 40px; file icon+tên+size "12.3 KB"; × ≥44px removable (pending removable → AbortController + FileReader/Image load abort, không sống lại); processRunning: attach được, Stop nút hiện có, draft giữ.
  - Caps: >10 file / text >200KB / tổng source UTF-8 bytes >500KB / ảnh >8MB / decoded >40MP → toast từng file `attachErr*`, hợp lệ giữ; preflight size trước full allocation; đọc text lỗi → `attachErrTextRead`.
  - Tooltip "+" discoverability; placeholder giữ nguyên.
- UX Contract (deviation từ UX Baseline): states drop-overlay/pending/partial-failure; focus trả "+" sau đóng dropdown; palette `.chat-footer`.
- Skills: flow
- Visual Ref: `D:\pcloud\workspace\obsidian\archive\images\20261205232339.png`
- Reproduce: như T1 → side panel → AI Chat
- Verify: T7 cases 1-8; manual smoke Explorer drag + paste thật (User Test)
- Files:
  - `index.tsx` (Dropdown ~656, TextArea ~632) + `ai-chat.scss` (palette `.chat-footer`) + `vi.js` keys attach

### Task 4: Render trong transcript
- id: T4
- depends_on: [T1, T3]
- wave: 3
- risk: T2
- Acceptance:
  - Message render attachments theo seq: ảnh inline mở full-size tab mới qua native `<button>` (Enter/Space + accessible label; không lightbox mới); `ConversationItem` thêm `attachments?: ConversationAttachment[]` (giữ `image?` crop tương thích); file chip + số dòng → Modal (text selectable, Esc/×, `afterClose` trả focus đúng chip, title accessible).
  - Hydrate render đúng (dims từ canonical images map — không NaN); placeholder trim hiển thị đúng vị trí.
  - `get_chat`: placeholder literal `[ảnh: <tên>]`/`[tệp: <tên>]`, filename escape newline/control chars, không nội dung file.
- UX Contract (deviation): attached state + modal focus restore qua `document.activeElement`.
- Skills: flow
- Visual Ref: pattern image render hiện có (~79-126)
- Reproduce: như T3
- Verify: T7 cases 8-9 + focus restore
- Files:
  - `index.tsx` + `ai_conversation.ts` + `mcp_bridge/index.ts` (get_chat build)

### Task 5: MCP send_chat image_path + readiness contract
- id: T5
- depends_on: [T1, T4]
- wave: 4
- risk: T2
- Acceptance:
  - Bridge TOOLS `send_chat` thêm optional `image_path`; helper `mcp/image_path_reader.js` chỉ nhận path tuyệt đối + regular file, `O_NONBLOCK` + fstat same handle (FIFO/special fail), extension allowlist + magic bytes khớp; **bounded read LOOP đúng cap+1** (short read/file growth; close handle `finally`); tổng > **2.5MiB = 2,621,440 bytes inclusive** → reject; lỗi ENOENT/EACCES/relative/special/không-phảảnh/quá-cỡ/is-dir → isError riêng, không chứa full path; unit probes + T7 boundary `cap-1/cap/cap+1`.
  - **Extension capability handshake**: extension hello advertises `features: ['send_chat.image_data.v1']`; Node owner stores it per browser connection. Direct path checks the exact selected connection before reading and again pins that same socket for `send_chat`; relay probes owner `bridge_status` on the same relay session and requires `extension-capability: send_chat.image_data=1` (exact multiline parse, 3s timeout → fail-closed; no forward). New bridge + old extension must fail both direct and relay — Node bridge `VERSION` alone is not evidence.
  - Extension client: **readiness contract** — handle interface nằm `bridge_hook.ts` (trong allowlist): `ready` promise register từ `componentDidMount`; `send_chat` client: **một deadline tổng 5s cho CẢ registration + hydrate** (một đồng hồ chung — timeout/reject → isError "đang tải hội thoại — thử lại", không gửi muộn); **acceptance reserve running đồng bộ qua mutable ref ngay trước await** (không phụ thuộc setState batch — 2 send cùng tick chỉ 1 thắng; assert T7 case 25); `send()` resolve **ngay sau accepted** (không đợi model reply); guard từ chối (running/consent/pending attach) → isError cụ thể; `new_chat` lúc hydrate = await hydrate rồi reset; nhận `image_path` nguyên văn → isError owner cũ.
  - `tool_catalog.ts` desc send_chat/get_chat cập nhật; `docs_content.ts` ~214 sửa "ảnh bị bỏ qua" → "transcript text, đính kèm hiện placeholder, không trả bytes/nội dung" + ví dụ image_path (≤2.5MiB, ảnh thật) + nhắc async poll `running:false` + "khởi động lại MCP server sau khi cập nhật extension".
- Reproduce: `node scripts/verify-tool-catalog.js` PASS
- Verify: T7 — image_path direct + relay new/old (owner cũ → fail-closed) + error paths + hydrate chậm → isError đúng
- Files:
  - `mcp/uivision-mcp-bridge.js` (~478 schema, ~1005-1010 relay, ~1314-1322 executeTool, bridge_status def)
  - `src/services/mcp_bridge/index.ts` (~668-703 send_chat/get_chat + hello feature) + `tool_catalog.ts` + `docs_content.ts` (~214)
  - `mcp/image_path_reader.js` — bounded regular-file reader + deterministic short-read/growing-file/capability unit probes

### Task 6: Docs + knowledge playbook
- id: T6
- depends_on: [T5]
- wave: 5
- risk: T1
- Acceptance:
  - `rpa-fork.md`: last_updated 2026-12-05; round 12-05 (docs tab, macro root, verify:catalog, chat attach+persist); Operations "Điều khiển sidebar agent từ Pi": mở side panel trước; send_chat async + poll `running:false`; quirk `new_chat`; image_path ≤2.5MiB ảnh thật + lỗi fail-closed khi extension cũ (**reload extension sau deploy!**); **restart MCP server sau deploy** (lesson zombie port); khi nào tool trực tiếp vs chat; persist scope: mất khi extension reload/update/đóng browser; vision crop không persist; clearChat giữ context, newChat reset.
  - `PROJECT_CATALOG.md`: dòng RPA (3 specs + chat attach).
  - `AGENTS.md` §11: ≤2 dòng pointer.
- Reproduce: đọc 3 file + byte-check mojibake
- Verify: byte-check PASS; AGENTS.md ≤600 dòng
- Files: 3 path (ngoài repo — parent tự làm)

### Task 7: Gates + CDP UAT + commit
- id: T7
- depends_on: [T2, T5]
- wave: 6
- risk: T2
- Acceptance:
  - Script `D:\pcloud\_file tam\pi-rpa\cdp-chat-attach-uat.js` (profile 19999) — checklist tường minh (mock model reply qua provider stub khi cần; delay storage bằng promise-controlled wrapper):
    1. picker mock → chip; 2. drop Files-types; 3. drop text selection bỏ qua; 4. paste image (không tên → `paste-<ts>.<ext theo sniff>`, JPEG → .jpg); 5. paste text → ô gõ; 6. chips pending→ready seq giữ vị trí (2 file hoàn thành ngược) + **pending chặn gửi**; 7. attachment-only gửi; 8. render transcript + tab full-size (keyboard Enter) + modal + focus restore to exact chip after Esc AND × (`document.activeElement`); 9. get_chat placeholder + escape tên; 10. **đóng/mở panel** giữ conversation; 10b. extension reload → mất, khớp kỳ vọng docs; 11. **hydrate xong gửi lượt mới** — model ngữ cảnh nối; 12. close tại cả 2 thứ tự log/push + giữa tool calls + sau stop/error → mở + **gửi follow-up thật** (snapshot nhất quán); 12b. đóng trước settle → reopen thấy đúng committed trước (không có tin turn đang chạy); 13. delayed set → newChat → resolve — queue thứ tự chặn phục sinh; 14a. UI send/Enter lúc hydrate → rejected loading, không request; 14b. UI newChat lúc hydrate = await rồi reset — không đè; 14c. clearChat lúc hydrate = await rồi clear, giữ service context; 14d. MCP send_chat new_chat lúc hydrate = await rồi reset trước send; 14e. late debounce/settled sau newChat VÀ clearChat khi run chạy — snapshot cũ bị generation bỏ; 15. clearChat → reopen vẫn context; 15b. clearChat giữa run → settle → snapshot generation mới (uiItems sau clear + history hiện hành) → reopen → follow-up + transcript trước clear không sống lại; 16. newChat → trống sạch; 17. quota trim seed gần đầy → trim ảnh giữ text + placeholder + retry; 18. quota do text/tool → `attachSaveFailed` không trim vô ích + **storage unavailable → giữ ảnh không trim**; 19. canonical corrupt theo fallback pipeline từng bước + lỗi chồng (images-hỏng×history-hỏng; UI-invalid×provider-mismatch → không import raw) — expected riêng; 20. caps lỗi từng file + MIME rỗng .json/.yaml drop; 20b. oversize text/image bị từ chối sau chỉ đọc prefix 12 byte; 20c. 3 file UTF-8 nhiều byte vượt tổng 500 KiB chỉ nhận 2; 20d. clipboard có file + text giữ cả chip và composer text; 21. paste file không tên + remove pending → FileReader/image decode abort thật + không chip sống lại; 22. unsupported-vision mock → message t() đúng; 23. 9 ảnh 1 lượt → prune không đụng turn hiện tại, follow-up sau prune stub đúng; 23b. Anthropic stopped tool_result tail + current image attachment → part uivTurnId giữ ảnh lượt hiện tại; 24. image_path bridge thật: direct new/new + **direct new-bridge/old-extension fail-closed** + **relay new/old fail-closed — assert KHÔNG forward sau capability probe fail** (preflight: mcpBridgeEnabled, port 50888, start bridge, pin browser; fixture PNG/JPEG/GIF/WEBP + RIFF-không-WEBP + boundary `2.5MiB-1/2.5MiB/2.5MiB+1` + **unit probes short-read + file tăng sau stat (đọc đúng cap+1) + special-file reject** + screenshot chữ nhỏ) + error paths (không tồn tại/không phải ảnh/is-dir/relative path) + direct old extension handshake (fake connection features=[]) + **payload wire sạch `uivAttachId`/`uivTurnId` cả 2 provider + follow-up sau hydrate**; 25. **2 send_chat cùng tick → 1 thắng 1 isError**; hydrate reject/timeout → isError, assert không gửi muộn; 26. delimiter: tên/nội dung tệp chứa `</file>` + quote → context block không vỡ + render đúng; 27. console error không tăng baseline.
  - Gates: build + build-ff + i18n-audit + verify-tool-catalog + diff-check — PASS. (không tsconfig独立 typecheck — build không chứng minh type safety, ghi trong report)
  - UAT cũ `cdp-docs-tab-uat.js` 17/17 PASS.
  - Manual smoke owner: Explorer drag, paste thật, vision/file thật + MCP; parent verifies remaining gestures against current owner acceptance.
  - Screenshot pack: `D:\pcloud\workspace\code\extension\RPA\uat\chat-attach-composer-light.png`, `D:\pcloud\workspace\code\extension\RPA\uat\chat-attach-composer-dark.png`, `D:\pcloud\workspace\code\extension\RPA\uat\chat-attach-transcript-light.png`, `D:\pcloud\workspace\code\extension\RPA\uat\chat-attach-transcript-dark.png` — captured by T7 script; verify actual content before claiming UI gate PASS.
  - EP worker không commit — parent Final Gate → commit + push fast-forward.
- Reproduce: `node 'D:/pcloud/_file tam/pi-rpa/cdp-chat-attach-uat.js'`
- Verify: 38-case checklist PASS + reader/capability unit probes + 5 gates + UAT cũ
- Files: script mới ngoài repo; không sửa code

## Checkpoints

- Sau T1: build (+tsc nếu có) PASS + report snapshot/import shape — behavioral ở T7.
- Sau T2+T3 (wave 2): reload giữ + chips + screenshot light/dark `uat/`.
- Sau T4: render + focus restore.
- Sau T5: catalog gate + image_path direct/relay-fail-closed.
- Final gate: sau T6 + T7 — full gates + UAT mới + Docs cũ + Final Gate parent + docs byte-check.

## External Review Brief

### Reviewer cần phán (rev7)
- R1: UI send/Enter/newChat/clearChat trước hydrate có bị khóa hoặc chờ đúng barrier không; preflight error có settled/save sau React commit không; clear empty canonical có toast sai không?
- R2: persisted `uivTurnId`/`historyTurnId` giữ UI/service quota trim nguyên lượt sau hydrate không; Anthropic tool_result tail vẫn giữ pairing và ảnh current không prune không?
- R3: byte caps trước full read, UTF-8 total, allowlist, abort khi remove, mixed paste, keyboard image, focus sau modal close có deterministic không?
- R4: capability handshake đến từ extension đang kết nối cho direct + relay; absolute/regular-file/nonblocking; bounded cap+1; short-read/file-growth tests có chứng minh?
- 38-case checklist + reader/capability unit probes có đủ chứng minh acceptance; check nào vẫn flaky?

### Reviewer nên đọc trước
- Spec rev7 toàn bộ (rev6 approved + owner addenda + repair pass); `service.ts` (run/snapshot/import/prune/trim); `chat_persist.ts`; `attachments.ts`; `index.tsx`; `mcp/uivision-mcp-bridge.js` + `mcp/image_path_reader.js`; MCP client hello/case send_chat; UAT script ngoài repo; `docs_content.ts`.

### Reviewer không cần phán
- Direction thẩm mỹ; nhị phân; storage.local; multi-window sync; Firefox runtime; persist vision crops (đã chốt không).

## Post-handoff review — 2026-12-06

- UI reviewer `9fbd9f11`: file preflight/bytes/allowlist/paste/abort/focus/keyboard — toàn bộ đã được kiểm tra từ source; repair trong T3/T4/T7.
- Service reviewer `5960a51b`: hydrate barrier, persisted turn grouping, quota UI alignment, preflight settled, validated-image UI, Anthropic post-stop tool result/prune, clear-empty UI — repair trong T1/T2/T7.
- MCP reviewer `d9816018`: extension capability handshake, absolute regular file, FIFO nonblocking, exact cap+1, MiB docs, deterministic boundary/growth/short-read/hydrate tests — repair trong T5/T7/T6.
- Worker full UAT report không khớp artifact hiện tại: `mini-full-run.log` chỉ có checks 00–16 và fail 08/14; script header trước đó khai 31-case. Rev7 mở rộng thành 38-case + deterministic unit probes; parent xem full acceptance CHƯA PASS tới khi chạy lại script hoàn chỉnh.
- Owner đã xác nhận manual smoke ảnh/file/MCP trong phiên EP; automated residuals chưa có bằng chứng owner waiver trong transcript đọc được. Parent sẽ không coi chúng là waived nếu còn FAIL.

## User Test

| Hành động | Kết quả kỳ vọng | Chuẩn nhìn |
|---|---|---|
| "+" → Đính kèm → 1 ảnh + 1 .md, không gõ chữ, gửi | Tin chỉ-attachment gửi được; agent phản hồi dựa trên cả hai | Ảnh inline mở tab; chip mở modal copy được |
| Kéo file .md từ Explorer thả vào chat | Overlay "Thả để đính kèm"; thả ra chip | Overlay mỏng trung tính |
| Kéo bôi-đen text thả vào chat | Không xảy ra gì | — |
| Copy ảnh screenshot → Ctrl+V | Ảnh thành đính kèm (tên `paste-...png`); copy text → ô gõ; clipboard mixed → file chip + text composer đều giữ | — |
| Gửi tin có attach → đóng sidebar → mở lại → hỏi "vừa gửi gì" | Conversation nguyên vẹn; agent nhớ đúng ngữ cảnh | Ảnh/file render đúng (không vỡ) |
| Đổi model (AI → model khác) rồi GỬI → gửi tiếp | **Hiện trạng giữ nguyên**: đổi provider + gửi = wipe history im lặng (docs ghi rõ); bảo đảm persist chỉ khi không gửi giữa lúc đổi | — |
| Bấm "Chat mới" → gửi | Trống, không nhớ gì cũ | — |
| Bấm "Xóa chat" → gửi | Transcript trống nhưng agent VẪN nhớ (giữ hiện trạng) | Ghi docs khác 2 nút |
| Tắt trình duyệt / reload extension | Hội thoại trống (đặc tính platform — docs ghi) | — |
| Pi send_chat image_path (ảnh ≤2.5MiB) | Ảnh vào hội thoại, agent xử lý | Relative/không phải regular/>2.5MiB → lỗi rõ không chứa path; extension connection cũ → fail-closed cả direct + relay |
| Model không-vision + gửi ảnh | Lỗi hướng dẫn đổi model (Cài đặt > AI) + message gốc | Trong chat, không popup |
| Attach 11 file / .md 300KB / ảnh 10MB / file lạ .exe | Toast lỗi từng file, hợp lệ giữ | Không mất chip hợp lệ |

1. Layout vừa viewport 260px, không cắt nội dung/control?
2. Composer + attach keyboard đầy đủ; ảnh transcript mở bằng Enter?
3. Focus-visible nhìn thấy + modal trả focus đúng chip sau Esc/×?
4. Empty/pending/error/quota/save-failed state rõ ràng + có recovery?
5. Visual khớp calm, không hex mới, giọng "Bạn"?

## Completion Gates

- [ ] Gate kỹ thuật: build + build-ff + i18n-audit + verify-tool-catalog + diff-check + CDP UAT 38-case + unit probes + UAT Docs cũ 17/17
- [ ] Gate UI: screenshot light/dark chips + transcript attachments + states khai (đính `uat/`); thiếu → tối đa PARTIAL
- [ ] Gate review: fresh final reviewer kiểm rev7 repair pass (mọi finding `9fbd9f11`/`5960a51b`/`d9816018` đã vá + hồi quy sạch) APPROVED
- [ ] UAT owner: checklist PASS + manual smoke gestures thật
- [ ] Docs 3 file + byte-check sạch
- [ ] Archive spec + commit/push master fast-forward

## Implementation Handoff

##### Delegation Decision
- Mode: Supervised sequential — 1 EP worker T1→T5 + T7-script; parent: T6 docs (ngoài repo), gates cuối, commit/push, review, card sync.
- agent-loop-orchestration: no — sequential 1 luồng EP ephemeral.
- State/run-log: EP artifact registry; checkpoint todos.

##### Worker Suitability Check
- T1-T5: acceptance measurable + verify CDP + files rõ; risk T2; context pack đủ (canonical v3 schema, bảng fallback, pattern refs).
- T6 parent-only; T7 script worker viết + parent chạy final gates.

##### Parallelization Plan
- Sequential; integration owner parent; worktree no (EP writer lock).

##### Worker Slices
| Slice | Role | Mode | Risk | Tasks | Files allowed | Files forbidden | Verify gate |
|---|---|---|---|---|---|---|---|
| W1 | Implement EP | sequential | T2 | T1-T5, T7-script | `src/containers/sidepanel/components/ai_chat/**` (gồm `bridge_hook.ts` — handle interface), `src/services/ai/macro_agent/service.ts`, `src/services/mcp_bridge/index.ts`, `mcp/uivision-mcp-bridge.js`, `mcp/image_path_reader.js` (parent repair test seam), `src/services/mcp_bridge/tool_catalog.ts`, `src/settings/tabs/docs_content.ts`, `src/i18n/vi.js`, `scripts/i18n-whitelist.json` (nếu literal chủ ý), `D:\pcloud\_file tam\pi-rpa\cdp-chat-attach-uat.js` | `src/styles/**`, `src/ext/bg.js`, `src/i18n/en.js`, ngoài danh sách | build + build-ff + audit + catalog + CDP script PASS |

##### Context Pack
- Project path: `D:\pcloud\workspace\code\extension\RPA`
- Pattern/convention: calm palette `.chat-footer`; i18n `t()` `${name}` + whitelist consume-once; EP không commit — DRAFT handoff `peer_send` chờ parent duyệt; canonical v3 + bảng fallback trong Thuật ngữ là chuẩn code comment.
- Files đọc trước: Context Snapshot list.
- Decisions đã chốt: rev3 note đầu file (8 mục).
- Skills worker: `flow`.
- Interface contract: `BridgeChatHandle` thêm `ready` promise + send trả accepted/rejected — giữ module-scoped; verify chỉ qua hành vi CDP/get_chat.

##### Scope Guard
- Files allowed: như Slices; forbidden: `src/styles/**`, `src/ext/bg.js`, `src/i18n/en.js`, ngoài danh sách.
- Không thêm dependency npm; không đổi API get_chat (trừ placeholder); không đụng vision crop path render.

##### Acceptance
- Đúng acceptance T1-T5 + T7 checklist; không scope drift; key ngoài danh sách khai OUT_OF_SPEC_ADDITIONS.

##### Verify
- Worker self-check: 5 gates + CDP script PASS trước handoff.
- Parent: gates độc lập + `git diff --stat` scope-check + spot-check (samplingKey mọi nhánh, epoch queue, probe fail-closed, strip attachId) + evidence + screenshot → Final Gate → commit/push.

##### Worker Report Required
- STATUS/ROLE/SCOPE/FILES_READ/FILES_TOUCHED/COMMANDS_RUN/EVIDENCE/RISKS/GAPS/NEXT_ACTION/DIFF_SCOPE/VERIFY_RESULTS/MANUAL_SMOKE_NEEDED/SCOPE_DEVIATIONS/OUT_OF_SPEC_ADDITIONS/SKILLS_READ — thiếu = invalid.

##### Retry / Escalation
- Verify fail lần 1 → feedback diff + retry 1; lần 2 → parent tự sửa; sửa ngoài allowed → reject.

## Owner addenda (2026-12-06 — user-requested during EP run, implemented)

1. AI Chat transcript sender styling đơn giản hoá (owner: "đen hết, bỏ xanh/cam"): `sender-you` = chữ đen in đậm; `sender-action` = chữ xám nhạt, font thường (không bold/italic); dark theme dùng xám nhạt dễ đọc tương ứng. Files: `ai-chat.scss`. Preference mới nhất của owner thay thế yêu cầu italic trước đó. requested_by=user.
2. Settings > Desktop Automation "Thư mục home" intro (vi.js `settings.xmodules2.homeIntro`) rút gọn còn MỘT đường dẫn duy nhất để dán vào ô Home: `D:\...\RPA\macro`. Khi lưu, extension tự dùng thư mục con `macro` cho macroDir — owner không phải nhập đường dẫn thứ hai. Lưu ý: path máy cá nhân hard-code trong vi.js — chỉ đúng cho build fork nội bộ, KHÔNG đẩy lên build public. requested_by=user.
3. (Vận hành) Thư mục macro trùng ĐÃ DỌN theo chỉ thị owner 2026-12-06: diff từng mục trước khi xoá — 6 mục giống hệt bản trong macro\\macro + datasources (macro\\macro có thêm ai_jobs.csv) + AI Generated rỗng → xoá bản cấp 1; GIỮ settings.json (extension đang đọc), logs/, screenshots/ ở cấp 1.
4. "Hành động:" label và nội dung action đều font-weight normal, không italic; màu xám nhạt ở light/dark theme theo preference mới nhất của owner.
