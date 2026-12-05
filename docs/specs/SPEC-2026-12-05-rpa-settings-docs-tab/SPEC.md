---
artifact_type: "completed-spec"
spec_id: "SPEC-2026-12-05-rpa-settings-docs-tab"
status: "archived"
title: "Settings tab \"Docs\" — hướng dẫn sử dụng đầy đủ trong extension"
archived_at: "2026-12-05T19:37:10+07:00"
source_file: "SPEC-2026-12-05-rpa-settings-docs-tab.md"
source_sha256: "a224293042f761f8cd42da79f04972f3efa7eb198bb121ed3e16a9910766382f"
implementation_ref: "5333114bac56d08e5a88c2202106e3ea2d6ecfb3"
working_tree: "dirty"
related_paths: ["src/settings/tabs/docs.tsx", "src/settings/tabs/docs_content.ts", "src/services/mcp_bridge/tool_catalog.ts", "src/settings/settings_app.tsx", "src/settings/settings.scss", "src/i18n/vi.js", "scripts/verify-tool-catalog.js"]
---

# Spec: Settings tab "Docs" — hướng dẫn sử dụng đầy đủ trong extension

> EP fact correction (2026-12-05, implement T1a): bridge hiện hành có **24 top-level defs** (không phải 23 như Rev3 ghi) + alias runtime `get_page` = **25 entries** trong TOOL_CATALOG. Chuẩn đo vẫn là set-equality hai chiều catalog ↔ bridge file (script trích từ code thật, không hard-code con số) — acceptance "đúng sự thật codebase" giữ nguyên.

## Context Snapshot
- Project/module: fork Ui.Vision RPA, repo `D:\pcloud\workspace\code\extension\RPA` (MV3, React 18, TS/JS, webpack; build `npm run build`).
- Hiện trạng: Settings (`options.html`) có 12 tab cấu hình (Chung → Riêng tư), **không có tab tài liệu**. Tài liệu duy nhất: `README.md` (EN, install/marketing) và `mcp/README.md` (EN, kỹ thuật bridge). Không có user guide tổng hợp tiếng Việt.
- Owner yêu cầu (2026-12-05, có mock tay): thêm item **"Docs"** cuối sidebar Settings (dưới "Riêng tư"), chứa hướng dẫn sử dụng đầy đủ: tất cả tính năng, cách dùng, Agent Sidebar AI, agent Pi qua MCP, phối hợp hai agent.
- Owner yêu cầu bổ sung: docs phải **sửa được khi tính năng thay đổi** — phần động derive từ code, không hard-cứng số liệu trong prose.
- Spec đã qua 2 Terra review (batch `74eab015`): 15 findings đã merge vào bản rev2 này.

## Objective
Thêm tab **Docs** vào Settings UI: hướng dẫn sử dụng tiếng Việt đầy đủ, viết cho người mới ("viết cho thằng ngu dùng — dễ hiểu, rõ ràng"), self-contained, đọc ngay trong extension, và **sync-able với code** khi tính năng thay đổi.

## Scope (diff chỉ chạm các file này)
- `src/settings/settings_app.tsx` — thêm group mới `{ title: null }` với 1 section `docs` (route `#docs`), label `Docs`, sau group NÂNG CAO.
- `src/settings/tabs/docs.tsx` (mới) — component render guide.
- `src/settings/tabs/docs_content.ts` (mới) — nội dung guide dạng data thuần.
- `src/services/mcp_bridge/tool_catalog.ts` (mới) — nguồn truth danh sách MCP tools trong extension.
- `src/settings/settings.scss` — style cho docs (`.docs-*`) + override `[data-theme='dark']`.
- `src/i18n/vi.js` — keys `settings.nav.docs`, `settings.nav.docsHint`.
- KHÔNG đụng: logic storage, bridge runtime, sidepanel, các tab khác, manifest, `mcp/uivision-mcp-bridge.js`.

## Assumptions
1. Nội dung **tiếng Việt duy nhất**; không làm song ngữ.
2. **Không** tạo `docs/GUIDE.md` trùng — UI tab là nguồn duy nhất.
3. Content tĩnh trong bundle (không fetch mạng, không lazy-load trừ khi build/đo cho thấy vấn đề); link ngoài mở tab mới, biểu diễn qua block `link` trong data, không nhét vào plain string.
4. **i18n audit**: scanner (`scripts/i18n-audit.js`) flag mọi StringLiteral/JSXText có ≥2 chữ cái trong inventory (`src/settings` thuộc inventory), và **quét cả ObjectProperty có key thuộc `UI_OBJ_KEYS`** = `title, content, placeholder, okText, cancelText, label, message, emptyText` — bất kể file `.ts` hay context. Do đó data shape phải **tránh toàn bộ các key đó**: dùng `heading`, `paragraphs`, `bullets`, `steps`, `codeText`, `noteText`, `url`… Không đặt giá trị hex màu trong data. Assumption này phải verify bằng audit run thật sau khi viết — không dựa whitelist hàng loạt.

## Approach

### Maintainability — docs sync với code (owner: "không cố định ngu")
1. **TOOL_CATALOG — catalog projection cho Docs** (không phải single source tuyệt đối): `tool_catalog.ts` export `{ name, group, desc_vi, aliasOf? }[]` với **đủ 23 tool definitions từ `mcp/uivision-mcp-bridge.js:406–718` + alias runtime `get_page`** (được thêm bằng `TOOLS.push` tại `:1311`, không nằm trong mảng definitions). Bridge giữ mảng `TOOLS` riêng và nằm ngoài Scope sửa — nên quy định đúng là: catalog là **projection phục vụ Docs**, sync thủ công qua quy tắc giữ-comment "keep in sync", và **gate bắt buộc**: mỗi PR đổi bridge/catalog phải tái chạy script set-equality (Verify) — script báo missing/extra/duplicate hai chiều. Tên tool chính xác: `save_element_image`, `save_relative_image`. Docs render từ catalog (`TOOL_CATALOG.length` khi cần số lượng — không hard-code trong prose); mô tả/grouping ngoài tên tool vẫn cần review tay (so tên không kiểm chứng semantics).
2. **SYNC-WITH anchors** — mỗi section trong `docs_content.ts` có field `syncWith: string[]` trỏ file nguồn thật. Ví dụ: section Macro → `src/services/storage/macro_path.ts`, `src/modules/script_runner.js`; section MCP → `tool_catalog.ts`, `src/services/mcp_bridge/index.ts`; section Settings → `src/settings/settings_app.tsx`.
3. **Static/dynamic tách bạch** — static blocks (khái niệm, luồng dùng) vs dynamic builders (`renderToolCatalog(ctx)`); không nhét số liệu vào prose tĩnh.
4. **Quy trình** — task đổi behavior (tool, settings tab, storage, play-tab) bắt buộc đụng section docs có SYNC-WITH tương ứng; ghi vào Maintenance Context khi archive.

### Kiến trúc nội dung
```
tool_catalog.ts   → TOOL_CATALOG: { name, group, desc_vi, aliasOf? }[]
                    (projection của bridge TOOLS: 23 defs + alias runtime get_page)
docs_content.ts   → DocBlock = { t: 'h'|'p'|'ul'|'ol'|'code'|'note'|'link', ... }
                    keys an toàn (KHÔNG nằm trong UI_OBJ_KEYS): heading, text,
                    bullets, steps, codeText, noteText, url
                    DOC_SECTIONS: { sectionId, heading, syncWith, blocks }[]
                    — KHÔNG dùng key 'id'/'title' trong schema (B-N1);
                    section quick-start đặt ĐẦU mảng (render đầu tiên)
docs.tsx          → nav-mini trong trang: BUTTON gọi scrollIntoView() — KHÔNG
                    dùng href="#..." (hashchange sẽ đá về tab Chung, xem F1/B3);
                    class component dùng getElementById theo sectionId ổn định
settings_app.tsx  → group cuối: { title: null, sections: [docs] } — group mới
                    tách bằng margin có sẵn (10px), không cần divider
```

### Content quality rules (bắt buộc khi viết T1 — reviewer Terra B đề xuất, owner duyệt hướng "viết cho thằng ngu")
1. **Mỗi section mở bằng mục đích**: tính năng này để làm gì, khi nào cần; lời thường trước cấu trúc bên trong.
2. **Giải thích từ mới ở lần đầu xuất hiện**: macro, selector, MCP, bridge, vision, OCR… mỗi định nghĩa kèm ví dụ đời thực một câu; giữ tên kỹ thuật, không giả định người đọc biết.
3. **Ưu tiên việc cụ thể**: mỗi nhóm tác vụ có ít nhất một ví dụ "Muốn làm X → bước 1, 2, 3 → kết quả mong đợi" (block `ol`). Với tool catalog: phân nhóm + ví dụ cho các luồng chính, không 24 tutorial riêng.
4. **Bước phải làm theo được**: điểm bắt đầu, tên tab/nút đúng UI, điều kiện cần, dấu hiệu thành công. Code có ngữ cảnh dùng, không ném cú pháp trần.
5. **Lỗi giải thích theo hành động**: triệu chứng → nguyên nhân đã kiểm chứng → bước khắc phục → biết đã hết. Không hứa nguyên nhân duy nhất nếu chưa chứng minh.
6. **Phân biệt người dùng vs hệ thống**: việc nào người bấm, việc nào AI/extension tự làm; không khẳng định AI luôn thành công; ghi điều kiện cần (provider, native app).
7. **Câu ngắn, tiếng Việt có dấu, tránh jargon không giải thích**; chính xác trước dễ hiểu; ghi rõ giới hạn/ngoại lệ quan trọng.
8. **Checklist trước PASS**: người mới tìm được cách (a) tạo+chạy macro, (b) bật Sidebar AI, (c) kết nối Pi/MCP, (d) xử lý ≥1 lỗi phổ biến — đối chiếu tên nút với UI thật.

### Nội dung guide — 10 sections (đã sửa theo findings A/B)
1. **Tổng quan & kiến trúc** — extension (sidepanel/dashboard/settings) ↔ native app (XModules2: desktop input, OCR, file access) ↔ MCP bridge (port 50888, relay multi-client). Ai làm gì, dữ liệu sống ở đâu. Mục đích đọc-first theo rules.
2. **Macro** — classic JSON vs JS `uiv.*`; Record + step-through **hướng dẫn thao tác thực tế** (nút nào, giới hạn theo loại macro — Terra A F7/F-coverage); chạy/dừng; **play tab**: tab do player sở hữu, tái dùng giữa các lần chạy, tạo mới khi tab cũ đóng/không usable; mục tiêu thiết kế là không đụng tab user nhưng **không hứa tuyệt đối mọi thao tác** (F7); lệnh `open` tự bring-to-front chống throttle. **Thư mục macro — ba trường hợp, không viết chung chung** (Terra A r2-N1, `macro_path.ts:8-33`, `storage/index.ts:191-201`, `xmodules2.tsx:432-471`):
    - **project-local**: sau khi lưu Home qua Settings → macro root = `<home>\macro` (path do `projectMacroDirectory` sinh);
    - **legacy**: khi chưa có `macroDir` cấu hình → mặc định `<home>\macros` (s nhiều, path gốc UiVision);
    - **fallback**: khi resolver ném lỗi (path cấu hình không resolve hợp lệ) → dùng legacy + warning trong log.
    Home **bắt buộc tuyệt đối**, nhưng **macroDir tương đối vẫn được resolve dưới home** (hợp lệ) — không viết "macroDir phải tuyệt đối". Resolver kiểm tra path **theo chuỗi** (tuyệt đối, nằm trong home) — **không xác nhận thư mục tồn tại**; thiếu root ở XFile ném E332 (khác loại lỗi path). Không hứa phát hiện thư mục bị xóa chỉ từ resolver; không khẳng định mọi lỗi filesystem đều có warning.
3. **Lệnh `uiv.*` hay dùng** — nhóm lệnh (điều hướng, click/fill, chờ, extract, CSV/TXT **lưu ý API đọc CSV khác đọc text** — `preinstall_js_scripts.js:1030–1062`, store/if/loop, gọi macro khác); trỏ demo sống trong "Demo and QA Test Scripts" — **tên nhóm đúng UI**: `Browser Core`, `Browser Vision (Chrome, Edge)`, `Browser plus Desktop Automation`, `Desktop App (high speed)`, `LLM AI Commands` (không viết tắt) — kèm cách mở demo.
4. **Agent Sidebar AI** — chat tự nhiên → snapshot trang → tự viết macro JS → tự chạy → đọc kết quả; bật provider (Settings → AI); macro AI rơi `AI Generated/`; nêu rõ: AI có thể thất bại, kết quả luôn kiểm tra bằng log/macro editor.
5. **Agent Pi (MCP)** — bật bridge: **Settings → AI → MCP bridge toggle** (`ai.tsx:521`, `mcpBridgeEnabled`). **Quy trình kết nối chuẩn cho người mới** (Terra A r2-N2 + B r2-N3, `mcp/README.md:5–7,65–70,109–133`, `mcp_bridge/index.ts:27–47`):
    - prerequisite: bridge client chạy từ checkout fork (`node <đường-dẫn>/mcp/uivision-mcp-bridge.js`) — **MCP client tự launch bridge qua stdio**, không mở process tay, **KHÔNG dùng `npx`** (kéo bản upstream lệch fork); cài dependency checkout khi cần;
    - sidepanel phải đang mở + toggle bridge bật; port hai phía khớp (50888 mặc định);
    - cấu hình Pi: đăng ký command+args trong `mcp.json`; **restart MCP client** sau cấu hình;
    - token: **fallback**, không phải bước bắt buộc — nói rõ điều kiện nào cần token và lấy ở đâu; không dán token thật vào ví dụ/log;
    - kiểm: `bridge_status` báo browser connection ACTIVE.
    Bảng tools render từ `TOOL_CATALOG` (projection: 23 defs + alias `get_page`); ví dụ luồng chính theo rules.
6. **Phối hợp Sidebar AI ↔ Pi** — **hai phía dùng chung `MacroAgentTools` nhưng bridge có routing/hành vi riêng — KHÔNG hứa parity toàn phần** (F4): inline script là schema phía MCP (`tools.ts:1648–1653`); `send_chat` trả ngay → poll `get_chat` đến `running:false`; **transcript get_chat là text-only (bỏ ảnh)**; không bảo đảm mọi chat luôn đẻ ra macro/kết quả thành công. Record/step-through/Data UI là **UI-only** (không trình bày như "tool độc quyền của agent"); MCP-only: đa browser (`select_browser`), `open_panel` wake, `run_status` từ session khác, `reload_extension`.
7. **Vision/OCR/Desktop** — vision command (tìm ảnh → click), OCR, desktop input qua native app; screenshot scope browser/desktop + zoom + marks; khi nào selector vs vision.
8. **Dữ liệu, lưu trữ & Backup** — CSV/TXT/Vision store, kv; Data/Logs ở đâu, đường tới demo data; chế độ lưu trữ (browser storage vs hệ thống tệp); thư mục home (Settings → Thiết lập XModules2 → Thư mục home); **Backup tab: sao lưu/khôi phục trước khi đổi storage hoặc máy** (coverage gap A); **API tab** (công dụng) và **Proxy tab** (bật/tắt, địa chỉ, auth — `proxy.tsx:69–101`) nêu công dụng + cảnh báo, **không nhầm API với MCP bridge**.
9. **Xử lý sự cố** — theo rule 5 (triệu chứng → nguyên nhân → khắc phục → dấu hiệu hết): bridge mất kết nối (panel đóng → `open_panel`), macro root sai → fallback + warning log (phân biệt E332), **timeout: nhiều loại riêng (page-load từ config, fallback 60s; element; macro; download) — KHÔNG viết "mọi macro timeout 55s"** (F5: `script_runner.js:1826, 3826–3829`); bring-to-front chỉ áp dụng đường `open`; sidebar trắng → reload; reload extension sau build.
10. **Bắt đầu trong 5 phút** — **render ĐẦU TIÊN trong tab Docs** (đặt đầu mảng DOC_SECTIONS; nav-mini mục đầu — Terra B r2-N4). Core path chỉ: mở sidepanel → chạy 1 demo → record macro đầu tiên → xem macro trong thư mục. AI và Pi/MCP là **bước tiếp theo tùy chọn**, nêu điều kiện trước (AI cần provider; Pi cần client + bridge) rồi link tới sections 4/5.

### Render
- Nav-mini trong tab Docs: **button + `scrollIntoView()`** — không đụng hash (`settings_app.tsx` giải thích toàn bộ hash trước `?` là key tab; key lạ đá về `general` — F1/B3).
- Blocks render theo `t`; typography tái dùng `settings-section-*`; `.docs-note`/`.docs-code` định nghĩa trong `settings.scss` + **override màu riêng trong `[data-theme='dark']`** (không tự theo theme) — code dài wrap/scroll không cắt (B6).
- Group mới tách bằng margin có sẵn; `#docs` deep-link hoạt động qua `sectionFromHash` sau khi thêm section.

## Tasks
1. T1a: `tool_catalog.ts` — 24 entries (23 defs + alias `get_page`), group hóa, desc_vi ngắn, header ghi rule sync bridge.
2. T1: `docs_content.ts` — 10 sections theo Approach + Content quality rules; `syncWith` từng section; section MCP từ catalog; keys tránh `UI_OBJ_KEYS`.
3. T2: `docs.tsx` + group mới trong `settings_app.tsx` + keys vi.js + scss (light/dark).
4. T3: Gates — `node scripts/i18n-audit.js` PASS (data shape phải né scanner; nếu bị flag → sửa key/shape TRƯỚC khi nghĩ whitelist), `git diff --check`, build PASS.
5. T4: CDP UAT profile cô lập — `options.html#docs`: nav item đúng vị trí; **click TỪNG mục nav-mini → đúng heading trong viewport VÀ vẫn ở Docs**; scroll tới cuối trang (nội dung cuối truy cập được); không overflow ngang; light + dark (gồm note/code); console sạch so baseline; screenshot light/dark.
6. T5: Checklist content quality rules (mục 8 rules) — tự review + đối chiếu tên nút với UI thật.
7. T6: Commit + push (sau owner OK bản spec và T4/T5 PASS).

## Acceptance
- [ ] Sidebar có "Docs" cuối danh sách; `#docs` deep-link + refresh giữ đúng tab.
- [ ] Nav-mini: click từng mục → đúng heading trong viewport, **không rời Docs** (không hashchange).
- [ ] Đủ 10 sections, tiếng Việt có dấu (byte-check UTF-8), scroll hết không overflow ngang, dark mode đọc được gồm note/code.
- [ ] Content quality rules: 4 luồng critical (tạo+chạy macro, bật Sidebar AI, kết nối Pi/MCP, xử lý 1 lỗi) mỗi luồng có điều kiện + bước đánh số + dấu hiệu thành công — checklist T5 PASS.
- [ ] Đúng sự thật codebase: tool list trong Docs là **projection từ `TOOL_CATALOG`**; set-equality **hai chiều catalog ↔ (23 bridge top-level defs + alias runtime `get_page`)** báo missing/extra/duplicate; macro-root 3 trường hợp đúng `macro_path.ts`; timeout đa loại; parity một phần; play-tab phạm vi — đúng như Approach; không số liệu hard-code trong prose.
- [ ] Quick-start là section đầu tiên trong tab; các bước kết nối MCP theo đúng quy trình stdio + restart + bridge_status.
- [ ] `i18n-audit` PASS (không nhờ whitelist hàng loạt), `git diff --check` sạch, build không error.
- [ ] CDP UAT PASS (T4) — console không có error mới so baseline.
- [ ] Diff chỉ chạm file trong Scope.

## Verify
- `node scripts/i18n-audit.js` → AUDIT PASS
- `npm run build -- --stats=errors-only` → BUILD_DONE
- `D:\pcloud\_file tam\pi-rpa\cdp-docs-tab-uat.js` (mới): open `#docs` → assert nav + 10 headings (quick-start đầu) → click từng nav-mini → assert still-docs + heading-in-viewport → scroll-bottom → overflow check → dark toggle → screenshots → console diff → PASS
- **Set-equality script** (mới, `scripts/verify-tool-catalog.js`): dùng `@babel/parser` (có sẵn trong node_modules) parse `tool_catalog.ts` + `mcp/uivision-mcp-bridge.js`, trích **top-level tool definition names** (catalog entries; bridge: tên trong mảng definitions `TOOLS` + tên thêm bằng `TOOLS.push`) → so hai chiều, báo missing/extra/duplicate; KHÔNG grep mù `name:` (bắt cả field schema lồng nhau) — PASS 23 defs + `get_page`
- Byte-check UTF-8 file vi.js + docs_content.ts

## Maintenance Context (khi archive)
- Sửa tính năng liên quan macro/storage/play-tab/MCP/settings → mở `docs_content.ts`, tìm section có `syncWith` trỏ file đó, cập nhật cùng PR.
- Thêm/xóa MCP tool → sửa bridge defs + `tool_catalog.ts` (projection) **và tái chạy set-equality script** trong PR; Docs tự theo catalog. Mô tả/grouping review tay.

## Revision 3 (2026-12-05) — merge vòng 2 (8 findings mới: A-N1–N4, B-N1–N4)
- B-N1: schema ví dụ `{ sectionId, heading, syncWith, blocks }` — bỏ `id/title` khỏi ví dụ.
- B-N2 + A-N3: set-equality định nghĩa phép kiểm chạy được — `@babel/parser` trích top-level defs + alias runtime, hai chiều missing/extra/duplicate; chuẩn so là 23 defs + `get_page` alias.
- B-N3 + A-N2: quy trình MCP chuẩn — client launch bridge stdio (không npx upstream), sidepanel mở, port khớp, restart MCP client, token là fallback có điều kiện, kiểm `bridge_status`.
- B-N4: quick-start render đầu tiên, core path chỉ demo+record; AI/Pi là next-step có điều kiện.
- A-N1 (High): macro-root **3 trường hợp** (project-local sau lưu Home / legacy `<home>\macros` mặc định / fallback khi resolve lỗi); home tuyệt đối nhưng macroDir tương đối vẫn resolve dưới home; resolver check chuỗi không check folder tồn tại.
- A-N4: TOOL_CATALOG gọi đúng là **projection** (bridge giữ TOOLS riêng, ngoài scope) — gate bắt buộc tái chạy set-equality khi đổi bridge/catalog; mô tả/grouping review tay.
- Demo group names đúng UI: `Browser Vision (Chrome, Edge)`, `Browser plus Desktop Automation`.

## Revision 2 (2026-12-05) — merge 2 Terra reviews (15 findings) + owner feedback
- Owner: docs phải sửa được khi tính năng đổi → TOOL_CATALOG đơn nguồn + SYNC-WITH + tách static/dynamic + không hard-code số liệu.
- F1/B3: nav-mini dùng scrollIntoView, không anchor hash; UAT click từng mục vẫn ở Docs.
- B2: data keys tránh `UI_OBJ_KEYS` (audit quét ObjectProperty mọi file); hex không trong data.
- B1/B4: Content quality rules 8 điều + acceptance checklist 4 luồng critical + UAT procedure chi tiết.
- F2: fallback macro-root mô tả chính xác (path-resolve vs E332 thiếu root; warning scope có hạn).
- F3/B7: MCP toggle ở Settings → AI (bỏ open question); hướng dẫn kết nối đầy đủ bridge client + token + port.
- F4: parity một phần; send_chat/get_chat text-only; không hứa luôn có macro.
- F5: timeout đa loại, bỏ con số 55s; bring-to-front chỉ đường open.
- F6: 24 = 23 defs + alias get_page; tên tool đầy đủ; set-equality verify.
- F7: play tab phạm vi theo flow đã verify, không hứa tuyệt đối.
- F8/B5/B6: settings.scss vào Scope; block `ol`; link block; dark override riêng; UAT overflow/console baseline.
- Coverage A: thêm Backup, API, Proxy (công dụng + cảnh báo), Data/Logs đường dẫn, demo phân nhóm, CSV vs text API; quick-start section 10.
