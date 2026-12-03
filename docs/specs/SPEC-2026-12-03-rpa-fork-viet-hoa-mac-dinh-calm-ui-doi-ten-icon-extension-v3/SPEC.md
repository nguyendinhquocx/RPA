---
artifact_type: "completed-spec"
spec_id: "SPEC-2026-12-03-rpa-fork-viet-hoa-mac-dinh-calm-ui-doi-ten-icon-extension-v3"
status: "archived"
title: "RPA fork — Việt hoá mặc định + calm UI + đổi tên/icon extension (v3)"
archived_at: "2026-12-03T18:55:45+07:00"
source_file: "SPEC-2026-12-02-rpa-vi-calm-ui.md"
source_sha256: "d7fd61d69fda2201d7e5e659b23852e502d36a6c9389ca39fd50aa44c2b9354d"
implementation_ref: "5b0968e9e5fb3e29f254309cc79b771dac928dbb"
working_tree: "dirty"
related_paths: []
---

# Spec: RPA fork — Việt hoá mặc định + calm UI + đổi tên/icon extension (v3)

## Context Snapshot
- Project / module: fork Ui.Vision RPA tại `D:\pcloud\workspace\code\extension\RPA` (branch `master`, commit `2e1d535`). Build PASS (`yarn install --ignore-engines` + `npm run build` → `dist/`), đang chạy unpacked trong Brave (ID `lchpehpajjchgkecbgkpglldnojbhgce`), desktop host v2.1.43 đã attach.
- Supersedes: none (v1 sau 2 review Terra — spec lens + UI lens; findings đã hợp nhất ở bản này)
- Stack / runtime: Chrome MV3, React 18 + antd 5, webpack 5, redux (`state.config` hydrate sau render đầu), Node 22 + yarn 1.
- Current behavior:
  - Manifest `name: __MSG_name__` (default_locale `en`); `_locales` de/en/zh_CN chỉ chứa 3 key manifest (name/description/short_name) — de/zh vẫn branding Ui.Vision.
  - `src/index.js:146-155` đã có `sidePanelTheme` (antd v5 token, colorPrimary xanh) + `ConfigProvider locale={en_US}` scoped cho side panel window.
  - UI strings hardcoded tiếng Anh trong components; KHÔNG có lớp i18n in-app, KHÔNG có config ngôn ngữ.
  - Side panel: banner MCP (browser label `chrome#N`, client, tool đang chạy, nút STOP đỏ gọi `emergencyStopMcp` — dừng macro + tắt bridge; recovery = Settings > AI), tabs Files/Macro/AI Chat/Data, search, files list, controlbar (Play/Stop/step/copy/settings), logs, status bar có countdown/latest log/Fix with AI, footer "Welcome :)" + chip "MCP: chrome#N" trùng.
  - UAT finding (sau khi owner bấm gear Settings): tab `options.html` lóe rồi tự đóng. Root cause đã xác định: webpack `options` entry đang bundle legacy `src/options.ts` redirect, trong khi SettingsApp thật nằm ở `src/settings/index.tsx`.
  - Shared UI ngoài `sidepanel/`: `DaSetupDialog` (`@/components/da_setup_dialog`, title "Complete the Desktop Automation setup"), toast từ `src/actions/simple_actions.ts` (vd "Created folder…").
- Desired behavior: mặc định tiếng Việt (không toggle đợt này); calm trắng-đen-xám nhạt giữ đầy đủ thông tin vận hành; tên "RPA"; icon robot outline đen (SVG `C:\Users\quocn\AppData\Local\Temp\Ditto-X\Handoff\dtxD715.txt`).
- Relevant files to read:
  - `webpack.prod.config.js` (`options` entry), `extension/options.html`, `src/settings/index.tsx`, `src/options.ts` (legacy redirect, remove)
  - `src/containers/sidepanel/index.js` (banner ~168-210, tabs/search/status ~280-754, footer/controlbar wiring)
  - `src/containers/sidepanel/components/` — `controlbar/`, `files/`, `macro/`, `ai_chat/`, `logs/`, `macro_setup_dialog.js`
  - `src/index.js:140-160` (sidePanelTheme + ConfigProvider — sửa chỗ này, KHÔNG tạo provider thứ hai)
  - `src/reducers/state.ts` (initialState config — hydration ordering cho copy phụ thuộc config, nếu có)
  - `src/components/da_setup_dialog*`, `src/actions/simple_actions.ts` (toast tiếng Anh)
  - `src/containers/sidepanel/sidepanel.scss`, `src/antd-override.scss`, `src/styles/*` (theme hiện tại + dark scss giữ nguyên)
  - `extension/manifest.json`, `extension/_locales/*/messages.json`, `extension/logo*.png`
- Existing constraints:
  - Dark mode must remain usable when `useDarkTheme=true`: do not apply light antd tokens/calm overrides on dark surfaces; do not edit `src/styles/**` dark-theme sources.
  - AGPLv3 fork — nội bộ OK; commit giữ license; không redistribute binary a9t9.
  - Không đổi behavior/logic automation (macro runtime, bridge, native host, persisted keys, log regex, AI prompt semantics).
  - Calm direction owner chốt: nền trắng, chữ đen, surface phụ xám nhạt; nhưng **trạng thái vận hành phải phân biệt được mà không chỉ dựa vào màu** (text trạng thái).
  - Technical terms giữ tiếng Anh: Macro, MCP, AI Chat, CSV, XPath, XModule…

## Objective
- Extension danh danh riêng: "RPA" + icon robot calm, resolved đúng ở mọi nơi (toolbar, chrome://extensions).
- Mở panel là tiếng Việt mặc định — chrome (label/nút/dialog/toast trong scope) tiếng Việt, dữ liệu runtime (log nội dung, tên macro, kết quả) giữ nguyên.
- Panel calm mà không mất thông tin vận hành: ai đang điều khiển, đang chạy gì, hai nút dừng khác nhau rõ, trạng thái đọc được bằng text. Success = panel trắng-đen-xám sạch, journey "tìm macro → chạy → xem log → dừng" không chậm hơn trước, mọi label tiếng Việt.

## Scope
- In:
  - Wire webpack `options` entry to the actual `src/settings/index.tsx` SettingsApp; remove unused `src/options.ts` redirect. Settings page keeps its existing layout/language — chỉ sửa route để gear mở đúng trang và tab không tự đóng.
  - Identity: manifest name/short_name/description literal "RPA" (bỏ tham chiếu `__MSG_name__` cho name; các locale file để nguyên, không dùng cho name nữa); icons 38/128 + inverted_logo_38 rasterize từ SVG mới.
  - i18n foundation: `src/i18n/` — `t(key)` + dict `vi.js` (kèm khung `en.js` cho tương lai); default hardcoded `'vi'`, KHÔNG có config/toggle ngôn ngữ đợt này. antd ConfigProvider locale `en_US` → `vi_VN` cho panel.
  - i18n coverage theo inventory nguồn hiển thị: toàn bộ `src/containers/sidepanel/**` + shared do panel flows mở: `DaSetupDialog` (title + body + nút), prompt/confirm/modal tạo file/folder/rename/delete từ `simple_actions.ts` mà `files/index.js` gọi, toast folder/file cùng file; shared copy đổi ở CẢ panel và IDE context (DaSetupDialog mount ở cả hai — chấp nhận IDE cũng tiếng Việt, một nguồn copy).
  - Calm theme: sửa `sidePanelTheme` token hiện có + 1 file scss override mới load sau; banner MCP giữ browser label + client + tool/active, gọn 1 dòng; xoá chip trùng footer; status bằng text.
  - Dọn nhiễu: footer "Welcome :)", icon trang trí, promo remnants.
- Out:
  - Nút reconnect bridge mới (không có API phù hợp trong presentation scope — recovery giữ path hiện hữu: tooltip STOP hướng Settings > AI).
  - Toggle ngôn ngữ UI, dashboard/options re-theme sâu, vision editor, dark theme (giữ nguyên không phá), 59 demo macro (lưu ý: 1 demo tự tìm tab AI Chat bằng sparkle icon — nếu đổi icon làm demo fail, đó là việc riêng, không thuộc spec này). Owner xác nhận 2026-12-03: identity/calm/vi của Settings dashboard defer nguyên cụm sang round sau, chỉ giữ wire entry.
  - Dịch nội dung runtime: log output, tên macro, AI content, error message từ engine.
- Giữ nguyên chức năng (bằng chứng cần có ở Verify):
  - Hai nút dừng phân biệt: banner STOP = "Dừng MCP" (emergency: dừng macro + tắt bridge; tooltip giữ giải thích + path Settings > AI) ≠ controlbar Stop = "Dừng macro". Vị trí cố định, không truncate ở 320/380px, accessible name riêng.
  - Thông tin banner: browser label (vd `chrome#17`), client, tool đang chạy (active call) — bỏ chip footer nhưng giữ banner gốc đủ thông tin.
  - Main status bằng text (7 trạng thái): idle "Sẵn sàng", running "Đang chạy", paused "Tạm dừng", recording "Đang ghi", user-stopped "Đã dừng", success "Hoàn tất", error "Lỗi"; JS pause đọc status event, classic wait đọc `player.timeoutStatus`; wait row phân biệt sleep/pause với deadline timeout bằng countdown.
  - User-stop chỉ lấy từ structured outcome của run hiện tại (classic `player.stopReason`, JS runner `done` outcome) gắn với macro ID; không dò substring `stopped` trong global log text.
  - Indicator browser/desktop trên tab bar: giữ như control có nhãn + đường vào settings (không xoá mất function).
  - Keyboard: search lọc khi gõ (behavior hiện tại); `open-log`/`latest-log`/`fix-with-ai` và nút chọn ảnh Vision → semantic button có accessible name + keyboard operable; focus ring phân biệt trên active banner nền đen (ring trắng/2 lớp); Esc đóng dialog.

## Thuật ngữ
- side panel = UI dọc phải browser (`src/containers/sidepanel/`) — không phải dashboard (`options.html`).
- controlbar = hàng nút dưới cùng panel; Stop ở đây = "Dừng macro".
- banner MCP = thanh trên cùng trạng thái bridge; STOP ở đây = "Dừng MCP" (emergency, khác "Dừng macro").
- i18n layer = `src/i18n/` tự viết (runtime, gắn mặc định `vi`, độc lập browser locale) — khác chrome.i18n (`getMessage` chạy được runtime nhưng resolve theo locale browser; đây là lý do KHÔNG dùng nó cho mặc định vi, không phải vì "chỉ build-time").
- token = antd ConfigProvider token (`sidePanelTheme`) + biến scss trong override file mới; cấm hex lẻ trong components.
- chrome text = label/nút/placeholder/dialog title/toast do UI render; KHÔNG gồm log content/data/AI output.

## Assumptions
- Owner dùng light theme; dark scss không đụng.
- Không toggle ngôn ngữ đợt này → bỏ hẳn config `language` (tránh hydration contract phức tạp); dict cấu trúc sẵn để thêm sau.
- Icon rasterize bằng canvas trong trình duyệt (repo không có sharp/imagemagick); kiểm bằng screenshot kích thước toolbar thật.
- antd `vi_VN` locale có sẵn trong antd 5 (import từ `antd/locale/vi_VN`).

## Open Questions
- STOP "Dừng MCP": nền đen chữ trắng (đề xuất, calm mà nổi) — owner có thể chỉnh sau, không block.

## Approach
- Chọn: (1) identity literal trong manifest thay vì sửa đủ 3 locale — ít chỗ đụng, resolved name đúng ngay; (2) i18n layer tự viết + `vi_VN` antd locale, default `vi` cứng, không config — cắt hydration contract, scope nhỏ; (3) theme sửa `sidePanelTheme` + override scss mới — một nguồn token, không provider thứ hai; (4) trạng thái vận hành chuyển màu → text ngắn, giữ mọi đường đọc thông tin (countdown, latest log, full log, Fix with AI, browser label, hai Stop khác nhau).
- Lý do: mỗi quyết định cắt một risk mà review chỉ ra (reconnect vô funcionality, hydration phức tạp, provider trùng, mất ngữ nghĩa khi bỏ màu).
- Phụ thuộc: T1 độc lập; T2 trước T3/T4 (text đổi trước khi theme); T4 trước T5 (theme trước dọn + audit final).
- Risk chính: sót string Anh ở shared component → audit script theo inventory + whitelist; theme scss cũ đè token → override load sau + audit computed styles; rasterize icon mờ 38px → render đúng kích thước + screenshot toolbar.

## Diagram
```mermaid
flowchart LR
    A[src/i18n t + vi dict] --> S[Sidepanel components]
    B[antd ConfigProvider vi_VN + sidePanelTheme sửa] --> S
    C[scss override calm - load sau] --> S
    D[manifest literal RPA + icons] --> G[dist build]
    S --> G
    E[audit script + whitelist] -.verify.-> G
```

## Bỏ qua
- react-i18next / chrome.i18n cho in-app strings (lý do ở Approach + Thuật ngữ; chrome.i18n runtime OK nhưng bám browser locale — không đạt "mặc định vi bất kể browser").
- Reconnect button, language toggle, dashboard/editor re-theme, dark theme, demo macro service.

## Risks
- Sót string Anh ngoài inventory (modal hiếm, toast từ action khác) → audit + screenshot từng tab + User Test.
- scss cũ specificity cao đè token → override file load sau cùng; nếu sót, đè thủ công trong override (không sửa dark theme).
- Text trạng thái dài làm banner/chật 320px → label ngắn có sẵn, kiểm ở B2.
- Đổi icon làm 1 demo macro tự động (tìm tab bằng sparkle) fail → ghi nhận out-of-scope, sửa demo sau nếu owner dùng.

## Task List

### Task 1: Identity — RPA + icon robot
- Acceptance:
  - `chrome://extensions` + toolbar hiện "RPA"; `dist/manifest.json` có `name: "RPA"` literal (không `__MSG_name__`), `short_name: "RPA"`, description tiếng Việt ngắn.
  - `extension/logo38.png`, `logo128.png`, `inverted_logo_38.png` = robot mới, đúng kích thước bytes (38/128), nét đen rõ ở 38px (screenshot toolbar thật).
- UX Contract:
  - Keyboard/A11y: `action.default_title` = "RPA"
- Skills: (rasterize canvas qua browser lane)
- Visual Ref: SVG `C:\Users\quocn\AppData\Local\Temp\Ditto-X\Handoff\dtxD715.txt`
- Reproduce: `cd D:\pcloud\workspace\code\extension\RPA && npm run build` → đọc `dist/manifest.json` + load unpacked
- Verify: resolved name qua chrome://extensions screenshot + PNG bytes đúng kích thước + toolbar screenshot 38px
- Files:
  - `extension/manifest.json` (name/description/short_name literal), `extension/logo38.png`, `extension/logo128.png`, `extension/inverted_logo_38.png`

### Task 2: i18n foundation — t() + vi dict + antd vi_VN
- Acceptance:
  - `src/i18n/index.js` export `t(key, vars?)` (interpolation `${name}`; fallback: trả key + console.warn khi thiếu), `vi.js` = nguồn dict duy nhất; `en.js` skeleton OPTIONAL KHÔNG tham gia audit/parity (tránh mâu thuẫn rỗng vs parity; thêm khi có nhu cầu toggle sau).
  - `src/index.js` đổi `locale={en_US}` → `vi_VN` cho panel provider (giữ en_US cho IDE window như hiện trạng).
  - Audit `scripts/i18n-audit.js` phần dict: mọi key dùng bởi `t()` tồn tại trong vi.js; interpolation placeholders khớp giữa dict và call sites; missing/wrong interpolation → exit non-zero. (Call-site coverage check thuộc T3, chạy khi call sites đã có.)
- UX Contract:
  - States: missing key → hiển thị key gốc + warn, không white screen
- Skills: (không cần skill platform riêng)
- Visual Ref: N/A (foundation)
- Reproduce: `node scripts/i18n-audit.js --dict-only` exit 0
- Verify: script exit 0 + build PASS
- Files:
  - `src/i18n/index.js`, `src/i18n/vi.js`, `src/i18n/en.js` (mới); `src/index.js` (locale); `scripts/i18n-audit.js` (mới)

### Task 3: i18n coverage — sidepanel + shared in-scope
- Acceptance:
  - 100% chrome text trong `src/containers/sidepanel/**` qua `t()`: tabs, search placeholder, files list + empty state ("Không tìm thấy macro nào." + gợi ý), controlbar, logs chrome, macro tab, AI chat chrome (header/placeholder/nút, không dịch model output), status text, banner text, macro_setup_dialog.
  - Shared do panel flows mở qua `t()` (áp dụng cả IDE context — một nguồn copy): `DaSetupDialog` title + body + nút; TOÀN BỘ prompt/confirm/modal tạo file/folder/rename/delete từ `simple_actions.ts` mà `files/index.js` gọi (title/message/placeholder/okText/cancelText), toast folder/file cùng file.
  - KHÔNG dịch: nội dung log, tên macro/data, persisted keys, regex `(Runtime …)` (giữ nguyên string match), prompt "Fix with AI" semantics (chỉ label nút đổi "Sửa bằng AI", prompt gửi engine giữ nguyên), tool names, engine error messages.
  - Audit script bắt JSX text/visible attributes (kể cả snake_case), dynamic JSX fragments, prompt/modal config, literal + concatenated/template toast; className/style/config-token expressions không coi là chrome. `t()` key động/interpolation object không kiểm được → fail rõ ràng, không skip.
  - Whitelist theo file+line+kind+literal; một entry chỉ miễn một finding, collision same-line phải còn finding nếu không có entry riêng. Mutation tests bắt untranslated text, snake_case, concatenated toast, dynamic t() key, placeholder mismatch, same-line whitelist collision và xác nhận technical/className allowlist pass.
- UX Contract:
  - Copy: động từ tiếng Việt ("Chạy", "Dừng macro", "Sao chép", "Cài đặt", "Sửa bằng AI"); error chrome nêu vấn đề + cách phục hồi
- Skills: (copy + audit)
- Visual Ref: screenshot sau T5
- Reproduce: `node scripts/i18n-audit.js` exit 0 + `npm run build`
- Verify: audit exit 0 + behavior matrix phần language (mở panel sạch → mọi label vi) 
- Files:
  - `src/containers/sidepanel/**` (từng component), `src/components/da_setup_dialog*`, `src/actions/simple_actions.ts` (toast trong scope), `scripts/i18n-audit.js`, `scripts/i18n-whitelist.json`

### Task 4: Calm theme + banner giữ thông tin
- Acceptance:
  - Sửa `sidePanelTheme` (không provider mới): colorPrimary neutral đen (#1a1a1a), trắng nền, xám nhạt surface; placeholder/secondary/tertiary text ≥4.5:1; override scss mới load sau xoá tím/lavender/gradient toàn panel 4 tabs. Chỉ áp light tokens/override khi `data-theme` không phải dark; dark mode giữ nền/chữ tối, không sửa `src/styles/**`.
  - Banner một dòng — contract ưu tiên responsive tại 320/380px: browser label + nút "Dừng MCP" LUÔN nhìn thấy không cắt; client/tool là string runtime → được phép ellipsis/truncate, NHƯNG full text đọc được bằng keyboard (element focusable + tooltip/expand trên focus — không chỉ hover); cho phép banner wrap 2 dòng nếu ellipsis làm mất tên tool. Test cả active lẫn connected với client/tool dài (chuỗi test dài tường minh).
  - STOP banner: nhãn "Dừng MCP", nền đen chữ trắng, tooltip + accessible name nêu đúng tác dụng (dừng macro + tắt bridge + re-enable ở Settings > AI); ≠ controlbar "Dừng macro"; không truncate 320/380px.
  - Banner không có bridge → ẩn như hiện trạng (render null khi cả `mcpControl` và label vắng); KHÔNG có nút reconnect; tooltip giữ semantics + path Settings > AI. Chip "MCP: chrome#N" ở footer xoá (banner gốc giữ).
  - Main status bằng text, 7 states: idle "Sẵn sàng", running "Đang chạy", paused "Tạm dừng", recording "Đang ghi", user-stopped "Đã dừng", success "Hoàn tất", error "Lỗi". Wait row riêng phân biệt sleep "Đang chờ Ns" và deadline timeout "Timeout sau Ns"; giữ badge AI, countdown, latest log, full log entry, "Sửa bằng AI".
  - Active tab phân biệt bằng nền xám nhạt + chữ đậm + underline mảnh; browser/desktop indicator thành control có nhãn/title giữ đường vào settings.
- UX Contract:
  - States: banner 2 trạng thái có thể chụp (connected/active; hidden-state ghi lý do "khi bridge off, banner ẩn như hiện trạng"); empty search state
  - Keyboard: search lọc khi gõ; Tab qua tabs → search → list → controlbar trong từng tab; Esc đóng dialog
  - A11y: contrast theo cặp render thực tế: primary text/trắng, secondary text/trắng, placeholder/trắng, text banner/surface — đều ≥4.5:1; focus ring đen 2px phân biệt với nền (không chỉ màu — có boundary)
  - Viewport: 320/380/800px — 4 tabs nhìn thấy được hoặc có cơ chế overflow rõ (`.ant-tabs-nav-more` hiện bị ẩn — phải un-hide hoặc chọn tab layout khác), control không bị cắt
- Skills: frontend-taste-chatgpt, flow
- Visual Ref: screenshot UI tím (trước) + Objective mô tả (sau)
- Reproduce: `npm run build` → reload → screenshot 4 tabs 380px
- Verify: Verify Gate UI (B1-B4 dưới) + audit hex (components về 0 ngoài token/whitelist)
- Files:
  - `src/index.js` (sidePanelTheme), `src/sidepanel-theme.scss` (mới), `src/containers/sidepanel/index.js` (banner/footer/status), `src/containers/sidepanel/sidepanel.scss`, `src/antd-override.scss`

### Task 5: Dọn nhiễu + hành vi + audit final + Settings route
- Acceptance:
  - Footer "Welcome :)" bỏ; icon trang trí mỗi dòng file bỏ (giữ 1 glyph chức năng mảnh phân biệt file/folder); promo remnants về 0.
  - `open-log`, `latest-log` (`span.status-last-log`, index.js ~407-425 — GIỮ nguyên đích mở theo tab/config), `fix-with-ai` và icon chức năng → semantic `<button>` có accessible name + keyboard operable (Tab + Enter/Space).
  - Settings gear mở `options.html` với SettingsApp thật; tab ở lại, `openSettings('ai')` deep-link chọn đúng section (không redirect/self-close).
  - JS pause/resume có status text đúng; classic pause/OCR deadline có wait row countdown; manual-stop không bị nhầm với tên/error text hoặc run trước.
  - Dark mode vẫn giữ nền/chữ tối; calm light tokens chỉ áp dụng ở light mode. Empty-state secondary text đạt contrast ≥4.5:1; Vision image import là semantic keyboard button.
  - I18n audit bắt dynamic key/unsupported UI expression/concatenated toast và same-line whitelist collision bằng mutation self-test.
  - Behavior matrix PASS (M1–M21); Build PASS; audit i18n (kèm mutation self-test) + hex exit 0; reload giữ data.
- UX Contract:
  - States: empty search có hướng dẫn; 7 main status đúng mapping (idle/running/paused/recording/user-stopped/success/error) + 2 wait modes riêng (sleep/timeout); log dài cuộn được, tên macro dài không che control (ellipsis + title)
- Skills: mobile-responsive
- Visual Ref: screenshot final 320/380px 4 tabs
- Reproduce: `npm run build` → reload → chạy journey UAT dưới
- Verify: Verify Gate UI + behavior matrix + audit exit 0
- Files:
  - `src/containers/sidepanel/components/files/**`, `controlbar/**`, `logs/**`, `index.js`, `bottom_bar.js`, `sidepanel.scss`; `src/index.js`, `src/sidepanel-theme.scss`, `scripts/i18n-audit.js`; `webpack.prod.config.js` (`options` entry), `src/options.ts` (remove), `src/settings/index.tsx` (target entry; no redesign)

## Behavior Matrix (verify bắt buộc)
| # | Precondition | Action | Expected |
|---|---|---|---|
| M1 | Fresh store — profile/test extension storage CÁCH LY (không clear store owner) | Mở panel | 100% chrome text tiếng Việt; không crash |
| M2 | Existing store | Mở panel | Config/data giữ; text vi |
| M3 | Files tab | Search khớp / không khớp | List lọc ngay khi gõ; empty state tiếng Việt có gợi ý |
| M4 | Store có macro an toàn (macro test read-only) | Search → chọn → Play | Status "Đang chạy" + chuyển Macro tab (giữ behavior); log cuộn được |
| M5 | Macro đang chạy | Bấm "Dừng macro" (controlbar) | Macro dừng; status "Đã dừng" — KHÔNG hiện "Hoàn tất"; bridge KHÔNG tắt |
| M6 | Macro đang chạy qua MCP | Bấm "Dừng MCP" (banner) | Macro dừng + bridge off; tooltip/path Settings > AI đúng |
| M7 | MCP client gọi tool (chạy 1 lệnh MCP khi panel mở) | Quan sát banner | Hiện "<client>: <tool>" active text; kết thúc → về connected |
| M8 | MCP client/tool tên DÀI, banner 320px | Active + connected | Browser label + "Dừng MCP" nguyên vẹn; client/tool ellipsis nhưng full text đọc được qua keyboard focus (không chỉ hover) |
| M9 | Tab do user chọn thủ công trước đó | Reload extension → mở lại panel | Khôi phục tab user chọn gần nhất (chuyển tab tự động khi Play KHÔNG đè — đúng behavior hiện tại); macro store giữ |
| M10 | 320/380px × height đầy đủ và height NGẮN (600px) | Đo 4 tabs + banner + controlbar | Tabs thấy hết hoặc overflow cơ chế rõ; không control bị cắt/truncate |
| M11 | Tên macro dài | Files list | Ellipsis + title; không che control |
| M12 | Macro test gây lỗi (target sai chủ đích) | Chạy → quan sát | Status "Lỗi"; mở full log được; "Sửa bằng AI" mở đúng error context; prompt gửi engine giữ semantics |
| M13 | Macro có bước wait | Chạy → quan sát | Countdown "Đang chờ Ns"; phân biệt sleep vs timeout theo semantics hiện tại |
| M14 | Store TEST (không dữ liệu thật) | Tạo/rename/xóa folder; tạo/duplicate macro; mở DaSetupDialog từ panel và IDE | Prompt/confirm/toast/title/body/nút tiếng Việt; hành vi không đổi |
| M15 | Macro đang chạy + keyboard focus | Tab tới latest-log, open-log, fix-with-ai; Enter/Space | Mỗi nút mở đúng log/error context như chuột; focus visible |
| M16 | Panel RPA đang mở | Bấm gear Settings; chờ tab mới load; gọi `openSettings('ai')` từ AI Chat | `options.html` render SettingsApp; tab stays open; deep-link chọn đúng section; không còn tab lóe rồi tự đóng |
| M17 | JS script macro đang chạy | Pause rồi Resume | Main status đổi Đang chạy → Tạm dừng → Đang chạy; runner vẫn sống khi pause |
| M18 | Classic macro có pause/OCR wait | Chạy | Wait row hiển thị seconds còn lại; pause là sleep countdown, OCR deadline phân biệt timeout |
| M19 | Macro tên có "stopped", lỗi chứa từ "stopped", vừa dừng macro A rồi chọn macro B | Xem status sau lỗi/đổi selection | Chỉ manual stop của run hiện tại hiện Đã dừng; success/error của macro B không bị run A che |
| M20 | Dark mode bật; sau đó chọn Vision tab Data và mở ảnh import | Tab qua UI; dùng Tab + Enter/Space lên nút import | Dark surfaces/chữ không bị calm light override; secondary empty text ≥4.5:1; nút chọn ảnh có focus và mở file chooser |
| M21 | Chạy `node scripts/i18n-audit.js` | Script tự chạy mutation fixtures | Dynamic `t()` key, snake_case visible copy, concatenated toast, same-line whitelist collision đều fail; whitelist đủ fence vẫn pass |

Lưu ý banner-hidden state: khi bridge off, banner ẩn như hiện trạng (render null) — state này không chụp được là bình thường, không tính là thiếu evidence.

## Checkpoints
- Sau T1: chrome://extensions + toolbar screenshot — identity đúng.
- Sau T2: i18n audit --dict-only exit 0 + build PASS.
- Sau T3: audit full exit 0 + panel mọi label vi.
- Sau T4: B2 screenshots 4 tabs — hết tím, banner giữ label/client/tool, hai Stop khác nhau.
- Sau Task 5: bấm Settings gear + verify `options.html` stays open và deep-link `#ai`.
- Trước khi xong: behavior matrix M1-M21 + audit + build + owner UAT.

## Verify Gate UI (B1-B4 cụ thể cho extension này)
- B1. Build: `npm run build` (duy nhất).
- B2. Screenshot: panel qua extension page mở dạng tab (`chrome-extension://<ID>/sidepanel.html`) hoặc owner-assisted trong Brave — 4 tabs × {320, 380}px × {height đầy đủ, height 600px}, banner connected + active (kèm M8 chuỗi dài), empty search, error/wait/user-stopped/paused/recording states, image-import focus, SettingsApp tab, light + dark mode (nếu state bắt buộc không tái lập/chụp được → PARTIAL/BLOCKED, không PASS), chrome://extensions. Lưu `uat/`.
- B3. Overflow: kiểm tra thủ công 320px + height 600px — 4 tabs + controlbar + banner; bất kỳ tràn/cắt control nào = FAIL.
- B4. Audit: `node scripts/i18n-audit.js` (strings + dynamic key/concatenation/same-line whitelist mutation self-tests PASS) + hex grep whitelist (màu) — exit non-zero = FAIL; computed contrast của các cặp khai ở UX Contract đọc từ rendered styles (browser lane), thiếu = FAIL.

## External Review Brief
### Reviewer cần phán
- (đã review vòng 1 bởi 2 Terra; findings đã hợp nhất) khi re-review: chỉ soi các điểm đã vá — reconnect bỏ đúng chưa, hai Stop tách bạch, banner giữ info, inventory i18n đủ chưa, behavior matrix có bắt regression, contrast theo cặp có verify được.
### Reviewer nên đọc trước
- Spec này; `src/containers/sidepanel/index.js`; `src/index.js:140-160`; `src/components/da_setup_dialog*`; `src/actions/simple_actions.ts`; screenshot UI cũ.
### Reviewer không cần phán
- Re-theme/direction cho Settings dashboard và dark theme (chỉ cần xác nhận dark theme hiện có không bị light override); macro runtime/bridge/native host; AGPL; demo macro sparkle compatibility (out-of-scope đã ghi).

## User Test
| Hành động | Kết quả kỳ vọng | Chuẩn nhìn |
|---|---|---|
| Mở side panel sau reload | Label tiếng Việt, không tab lạ | Nền trắng, chữ đen, không tím; banner connected giữ `chrome#N` |
| Journey: search macro → chạy → xem log → Dừng macro | Chạy/dừng mượt, user-stop không báo hoàn tất | "Đang chạy"/"Đã dừng"/"Hoàn tất"/"Lỗi" đọc được; log cuộn; control còn ở height 600px |
| MCP gọi tool khi panel mở (gồm tên client/tool dài) | Banner hiện client + tool đang chạy; full text đọc được bằng keyboard | "Dừng MCP" nguyên vẹn; client/tool có ellipsis chấp nhận được nhưng không chỉ hover |
| Bấm "Dừng MCP" khi đang chạy | Macro dừng + bridge tắt (tooltip đã nói trước) | Khác biệt với "Dừng macro" nhận ra ngay (nhãn + vị trí) |
| Macro có lỗi hoặc wait | Lỗi mở được full log + "Sửa bằng AI"; wait phân biệt sleep/timeout | Status text nói đúng trạng thái; không dựa màu |
| Search không khớp | "Không tìm thấy macro nào." | Gợi ý tiếng Việt, text đọc được |
| Files flow trong test store | Tạo/đổi tên/xóa folder, tạo/duplicate macro; DaSetupDialog tiếng Việt | Không chạm store thật; prompt/confirm/body/nút tiếng Việt |
| Dùng keyboard khi macro chạy | Tab tới latest-log, Enter/Space mở đúng log | Focus ring rõ, không cần chuột |
| Toolbar | Icon robot + tên "RPA" | Nhận diện ở kích thước 38px |
| Panel 320px × height 600px | 4 tabs + banner + controlbar dùng được | Không cắt control; tabs có overflow bằng cách rõ |
| Bấm gear Settings | Tab cài đặt mở và ở lại | Thấy SettingsApp; tab không tự đóng; link AI mở đúng section |

5 câu Y/N:
1. Panel vừa 320–800px (cả height thấp 600px), không cắt control (kể cả khi client/tool MCP dài)?
2. Search/Play/hai Stop/latest-log/Vision image import thao tác được chuột + keyboard?
3. Focus ring nhìn rõ cả trên nền trắng lẫn MCP active banner nền đen, không chỉ dựa vào màu?
4. Empty/disconnected/running/paused/recording/waiting/error/user-stopped state nói rõ chuyện gì + cách phục hồi?
5. Calm trắng-đen-xám khớp direction, thông tin MCP đủ, dark theme vẫn tối và tương phản? 

## Completion Gates
- [x] Gate kỹ thuật: build PASS + i18n audit dict/full exit 0 + mutation self-test + `git diff --check`; final `/verify` còn chờ UAT scope đóng.
- [ ] Gate UI: B1-B4 đủ — screenshots 4 tabs (320/380 × full/600px) + banner 2 states + identity + dark-theme regression + behavior matrix M1-M21.
- [x] Gate review: implementation r3 PASS; final UAT-fix review (`7550240..b7dd83a`) PASS, no finding.
- [x] UAT PARTIAL accepted by owner and pushed per explicit instruction; this is NOT a full M1–M21 PASS.

## UAT evidence (2026-12-03, isolated Brave profiles)
- Build final hiện tại: PASS; i18n dict/full audit PASS (456 `t()` calls / 23 files; 10 findings whitelisted, 0 remaining); mutation self-test PASS; `git diff --check` sạch. 3 webpack warnings vẫn như upstream.
- Runtime PASS trên isolated test store: M1 fresh profile không crash; M2 data/tab state còn sau page reload; M3 empty-search copy; M4 run từ Files chuyển Macro; M5 Stop macro giữ MCP; M6 Stop MCP dừng run + ẩn banner; M7 active `pi: run_macro` → connected; M12 error + keyboard Fix with AI mở đúng context; M13 sleep countdown 6s→1s; M15 latest-log/open-log/fix-with-ai bằng Enter; M16 gear mở SettingsApp, tab ở lại, `#ai` chọn đúng section; M17 JS pause/resume; M18 classic deadline row đếm `Timeout sau 4s — phần tử` rồi Lỗi; M19 tên/error text chứa `stopped` không nhầm manual-stop, outcome đúng macro; M20 dark nav `#2a2f38`, Vision button nhận Space và gọi hidden input.
- Still unverified/partial: M8 client/tool name dài; M9 test mới page reload (chưa reload extension sau manual tab selection); M12 không gửi request AI thật để kiểm semantics; M20 file chooser thật được intercept có chủ đích nên mới xác nhận button→input click, chưa thấy native dialog.
- M10/B2: 16 ảnh final `uat/final-{files,macro,ai-chat,data}-{320,380}x{600,900}.png`, build latest. Data tab hiển thị LogsBottomBar/filter controls thay vì Play Controlbar; cần xác nhận interpretation của B3 trước khi PASS.
- M11: `uat/m11-long-name-final-320x600.png` xác nhận macro file ellipsis + full `title`, folder label không truncate, Play visible, more-button không overlap. Final review `review-m11-final` PASS.
- M16: gear/settings evidence `uat/m16-*`; dark + Vision keyboard evidence `uat/m20-*`. B4 empty-search secondary rendered color `rgb(95,99,104)` trên `rgb(255,255,255)` = 6.05:1.
- Additional fixes after UAT: `7550240` raises dark nav selector specificity; `7a40ec9` + `b7dd83a` scope file-only ellipsis/title and reserve the hover-action gutter.
- M14 partial: isolated test store folder create/rename/delete passed; duplicate macro dialog tiếng Việt + duplicate tạo thành công. DaSetupDialog không thể hiện trên Windows (component chủ động skip; chỉ macOS/Linux).
- Remaining gates (PARTIAL): M8 long client/tool chưa tái lập; M9 chỉ page reload, chưa extension reload sau chọn tab; M12 chưa gửi request AI thật; M20 xác nhận Space gọi input file nhưng native chooser bị intercept; DaSetupDialog macOS/Linux-only không trigger được trên host Windows; B3 Data dùng LogsBottomBar thay vì Play Controlbar.
- Owner explicitly chose “Chấp nhận partial + push” on 2026-12-03. Normal `master` push succeeded (`2e1d535..b7dd83a`, no force); residual gates remain documented above. No public release/deploy.

## Owner-requested follow-up (2026-12-03)
- Side-panel text fields: remove the heavy black focus outline from the AI Chat prompt and Tệp search; retain a quiet neutral focus cue (composer boundary / input border) for keyboard use. No chat behavior or dark-mode changes.
- Owner also asked what the green/yellow rows in Tệp represent, how AI Chat creates/fixes macros, how model routing works, and where those macros are stored; answer from source evidence without changing runtime behavior.
- Verify: `npm run build` PASS (3 upstream warnings); in fresh isolated Brave, both text fields matched `:focus-visible` with `outline-style: none`. Tệp search retained a 1px neutral border; AI Chat retained the outer composer focus boundary. Captures: `D:\pcloud\_file tam\pi-rpa\focus-search-verified.png` and `D:\pcloud\_file tam\pi-rpa\focus-ai-verified.png`.
- New request: in Tệp remove the green successful-run and yellow selected-row fills. Keep selected macro identifiable through bold filename text only; retain error fills because they communicate failures. Apply the same green/yellow removal in light + dark sidepanel without editing `src/styles/**` dark-theme sources.
- Verify (isolated Brave, synthetic selected+success row): light and dark computed row background = transparent; selected filename `font-weight: 700`; build PASS (3 existing webpack warnings); `git diff --check` PASS. Screenshots: `D:\pcloud\_file tam\pi-rpa\file-state-verified-light.png` and `D:\pcloud\_file tam\pi-rpa\file-state-verified-dark.png`.
