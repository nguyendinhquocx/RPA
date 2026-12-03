---
artifact_type: "completed-spec"
spec_id: "SPEC-2026-12-04-rpa-viet-hoa-calm-ui-cho-settings-va-tab-tien-ich-dashboard"
status: "archived"
title: "RPA — Việt hoá + calm UI cho Settings và tab Tiện ích (dashboard)"
archived_at: "2026-12-04T01:28:39+07:00"
source_file: "SPEC-2026-12-03-rpa-settings-dashboard-vi-calm.md"
source_sha256: "834ee15a4dde28068ba0c4ce0c972e00a88a75ebf42a7a725133e7b23c7d0fea"
implementation_ref: "d80b8862a8dd35f747f96b7c2a3f3ad9d9a26e68"
working_tree: "dirty"
related_paths: []
---

# Spec: RPA — Việt hoá + calm UI cho Settings và tab Tiện ích (dashboard)

## Context Snapshot
- Project / module: fork Ui.Vision RPA tại `D:\pcloud\workspace\code\extension\RPA` (MV3 React 18 + antd5 + webpack5). Vòng trước đã Việt hoá + calm side panel (archived SPEC-2026-12-03-rpa-fork-viet-hoa-mac-dinh-calm-ui-doi-ten-icon-extension-v3, master HEAD `af0b8f9`).
- Rev: 2 — hợp nhất finding của 3 reviewer (UI/calm lens, i18n/scope lens, architect lens), tất cả NEEDS REVISION đều đã xử lý trong bản này; approach không đổi.
- Supersedes: không thay spec cũ — đây là vòng mới trên hai surface còn lại (đúng phần owner defer: "Settings dashboard re-theme/translation to a later round").
- Stack / runtime: React 18 + antd5, i18n tự viết `src/i18n` — **key dot-path semantic** (`files.searchPlaceholder`) trên dict `vi.js` lồng nhau; `en.js` là skeleton rỗng CỐ Ý không nạp runtime và không thuộc audit parity; `t(key, vars)` resolve + interpolate + fallback raw key kèm console.warn. Audit `scripts/i18n-audit.js` hiện inventory chỉ `src/containers/sidepanel` + 2 file (`da_setup_dialog.js`, `simple_actions.ts`), có hex-gate trên mọi StringLiteral hex và tự khai false-negative (chuỗi qua lời gọi hàm, `throw new Error`).
- Current behavior:
  - Settings (`options.html`, `src/settings/**`): hardcode tiếng Anh toàn bộ; antd `ConfigProvider locale={en_US}` + `document.title = 'Ui.Vision Settings'` (`src/settings/index.tsx`); dark mode beta riêng qua settings.scss; tab General dùng `displayConfig` labelCol 8/16 → label căn phải + khoảng chết; `xmodules2.tsx` có inline status hex (`#d46b08/#389e0d/#cf1322`, `#52c41a/#f5222d`); deep-link hash có legacy alias (`#xmodules`) + hash kèm query cho `run_selftest`.
  - Dashboard tab "Tiện ích": component dùng chung đã Việt; shell tiếng Anh nằm rải `src/components/header.js` (Record/Play/Step/Pause/Stop, tooltips), `src/app.js` (No Display status, render Header), `src/containers/dashboard/index.js` (JS View/Table View/Source View (JSON), Browser mode, hint popover "Got it", Tabs Permission Required), `src/containers/dashboard/editor.js` (context menu Insert new line/Jump to source/breakpoint/Execute/Play from here, tooltip), `src/containers/dashboard/bottom/index.js` (Logs/Variables/Screenshots/CSV/TXT/Visual, All/Clear, More Info, Search image — `'Logs'`/`'Screenshots'` vừa là menu key vừa là state compare), `src/index.js` (IDE window antd `en_US` cố ý). Window antd IDE giữ `en_US` → chữ do antd sinh vẫn Anh.
  - Brand: `document.title` settings, `settings_app.tsx` brand-title/nav, `app.js:185`, `header.js:207`, `sidepanel.html:5`, `sidepanel_app.js:89` còn "Ui.Vision"; manifest đã "RPA" từ vòng trước.
- Desired behavior: Settings + dashboard shell tiếng Việt (kể cả chữ do antd sinh), calm đồng nhất side panel (neutral palette, spacing gọn, focus cue trung tính), brand RPA ở chrome hai surface + 2 leftover side panel; light + dark cùng đạt; tree file + tên macro/folder giữ nguyên 100%.
- Relevant files to read:
  - `src/i18n/index.js`, `src/i18n/vi.js` — contract i18n thật (dot-path, dict duy nhất là vi)
  - `src/settings/settings_app.tsx`, `src/settings/index.tsx`, `src/settings/settings.scss`, `src/settings/tabs/*.tsx`
  - `src/index.js` (line ~151–160 theme tokens; ~171 ConfigProvider; ~310/1252 comment), `src/app.js`, `src/components/header.js`
  - `src/containers/dashboard/index.js`, `editor.js`, `bottom/index.js`, `command_item.tsx`
  - `src/sidepanel-theme.scss` — token calm chuẩn (Visual Ref)
  - `scripts/i18n-audit.js`, `scripts/i18n-whitelist.json`
  - Archived SPEC v3 — ràng buộc + pattern vòng trước
- Existing constraints:
  - KHÔNG đụng: `src/styles/**` dark-theme sources; AI prompt strings (`src/services/ai/**`, kể cả `prompt: 'Tell a Ui.Vision joke'` ai.tsx:126); outbound protocol header `headers['X-Title'] = 'Ui.Vision RPA'` (ai.tsx:283); `src/services/mcp_bridge/**`; `src/ext/bg.js` logic; `src/config/preinstall_*`; tên macro/folder (stored keys); `value: 'uivision'` config keys.
  - Tên dịch vụ/product gốc GIỮ NGUYÊN trong label: "Ui.Vision AI (Free Beta)", "Ui.Vision AI PRO", link "Ui.Vision for Desktop", footer link + `go.ui.vision` URLs.
  - Không force push; không public release/deploy; commit trong scope; `.md` UTF-8.

## Objective
- Hai surface còn lại đạt chuẩn vòng side panel: người Việt dùng không gặp chữ Anh rác ngoài whitelist (kể cả text do antd sinh), calm đồng nhất, brand RPA nhất quán (gồm 2 leftover side panel).
- Success: mở Settings hay tab Tiện ích (light/dark), 0 chuỗi Anh ngoài whitelist; không khoảng chết; không accent antd default; header/nav "RPA"; build + audit PASS; regression stored-key sạch.

## Scope
- In:
  - Settings: Việt hoá nav + mọi tab qua dict `vi.js` namespace `settings.*`; switch antd locale `vi_VN`; calm pass layout/màu (gồm inline status colors + displayConfig alignment); dark beta nhất quán.
  - Dashboard: Việt hoá shell (topbar buttons, editor tabs/menu/tooltip, bottom tabs, hints, placeholders, footer label) + antd `vi_VN` cho IDE window; calm density nhẹ.
  - Brand swap "Ui.Vision" → "RPA" theo phân loại occurrence (chrome fork → RPA; tên dịch vụ gốc giữ); carry-over 2 leftover side panel (`extension/sidepanel.html:5`, `src/sidepanel_app.js:89`).
  - Audit scope mở rộng + whitelist có lý do — LÀM TRƯỚC khi dịch.
- Out:
  - Đổi tên macro/folder, nội dung macro demo, AI prompts, `X-Title`, MCP bridge, bg.js, `src/styles/**` dark sources, `value: 'uivision'`.
  - Error/debug strings (vd `throw new Error('No select possible...')` editor.js hiện qua log panel) — whitelist, lý do: text error có thể bị so sánh/logic, giữ vòng này.
  - Footer link ngoài + tên dịch vụ gốc (nêu trên). Public release.

## UX Baseline (8 item — requirement cho verify)
1. Keyboard: Tab đúng thứ tự nav + form settings; Enter N/A (settings auto-save, không form submit thật — N/A có lý do); Esc N/A.
2. Focus: `:focus-visible` rõ, trung tính, không đen dày; cấm outline:none không replacement.
3. A11y: label gắn input; error có aria; contrast ≥4.5:1 cả light lẫn dark beta.
4. Viewport: settings không tràn ngang 1024→1440; dashboard chạy check-overflow (copy VI dài hơn EN có thể tràn) — KHÔNG skip như bản rev 1.
5. States: giữ mọi state hiện có (nav selected/hover, checkbox/select, selftest Running/capture/daStatus 'checking'); không tạo state mới.
6. Nhất quán: token theo `src/sidepanel-theme.scss` + settings.scss; inline hex chỉ được tồn tại ở lại dạng status color token hoá; cấm accent antd blue; cấm framework CSS thứ hai.
7. Platform surfaces: selection/scrollbar theo theme hiện có; native N/A.
8. Copy: nút gọi tên hành động tiếng Việt; dùng lại thuật ngữ đã có trong `vi.js` (tra trước khi đặt từ mới: "Lưu", "Ghi", "Chạy", "Bảng", "Nhật ký"…).

## Thuật ngữ (cross-model)
- Settings app = trang `options.html` do `src/settings/**` render.
- Dashboard = app IDE dạng tab "Tiện ích" (`src/containers/dashboard/**` + `src/components/header.js` + `src/app.js` shell), khác side panel.
- Shell = chrome quanh nội dung (nav, topbar, tab bars, footer), không gồm tree file.
- Stored key = chuỗi làm khoá lưu macro/folder trong storage (cấm đổi).
- Dot-path key = khoá `t()` phân tách dấu chấm resolve trên dict lồng (`settings.nav.general`), convention hiện hành của `src/i18n/index.js`.
- Chrome fork = tên/hiển thị của fork này (→ "RPA"). Tên dịch vụ gốc = "Ui.Vision AI Free/PRO", link "Ui.Vision for Desktop" (giữ nguyên).

## Assumptions
1. Thêm entry dot-path namespace `settings.*` / `dashboard.*` vào `vi.js` — đây là convention hiện hành; `en.js` giữ rỗng theo design, không thuộc acceptance.
2. Settings/dashboard import `{ t } from '@/i18n'` như sidepanel (`import { t } from '@/i18n'` tại sidepanel/index.js:25) — KHÔNG có provider/hook React, đừng đi tìm.
3. Logo RPA từ vòng trước tái dùng được cho settings nav + dashboard.

## Open Questions
- Không có câu chặn approach. Runtime values (từ storage/user) không dịch — về whitelist có lý do.

## Approach
- Chọn: mở rộng dict `vi.js` (namespace mới) + switch antd locale `vi_VN` cho cả hai surface + calm pass theo token sidepanel, làm Settings trước rồi dashboard; audit mở scope TRƯỚC để mọi task dịch có gate cơ học.
- Lý do: một dict duy nhất, không provider mới, không design system mới; audit trước tránh "dịch xong mới có thước đo".
- Phụ thuộc: T1 audit → T2 settings dict → T3 settings calm → T4 brand swap (chạm settings_app.tsx đã ổn định) → T5 dashboard → T6 verify.
- Risk chính: brand swap nhầm chuỗi protocol/prompt → chữa bằng phân loại occurrence bắt buộc; `bottom/index.js` key trùng label → tách key khỏi label; hex-gate nổ token theme → whitelist pre-authorize.

## Bỏ qua
- Dịch error/debug strings; nội dung code demo; Promotion/tour overlay (nếu gặp, whitelist + note owner); design system mới.

## Risks
- Brand swap mù đụng protocol/prompt → bắt buộc bảng phân loại từng occurrence (diff review, không đếm match).
- `bottom/index.js` đổi nhầm key `'Logs'`/`'Screenshots'` → gãy tab switching; acceptance tách key khỏi label.
- Dark beta lệch token → mọi capture chụp cặp light+dark.
- Copy VI dài hơn EN → overflow dashboard; check-overflow bắt buộc.

## Task List

### Task 1: Audit mở scope + whitelist pre-authorize
- Acceptance:
  - `scripts/i18n-audit.js` inventory thêm `src/settings`, `src/containers/dashboard`, `src/components/header.js`, `src/app.js`, `src/index.js`, `src/sidepanel_app.js`; self-test của audit vẫn PASS.
  - Whitelist pre-authorize có reason: 10 hex token theme antd `src/index.js:151–160`; protocol strings (`X-Title`, engine prompt — dù ngoài audit reach, ghi để brand swap khỏi nhầm); error/log strings editor.js.
  - Baseline: audit chạy được trên repo hiện tại (chưa dịch) exit 0 — mọi finding sinh ra do file mới vào inventory đều đã whitelist/lý do.
- Reproduce: `cd D:\pcloud\workspace\code\extension\RPA && node scripts/i18n-audit.js`
- Verify: exit 0; diff whitelist chỉ thêm có reason.
- Files:
  - `scripts/i18n-audit.js` — INVENTORY_DIRS/FILES (pattern: mảng hiện có)
  - `scripts/i18n-whitelist.json`

### Task 2: Settings — Việt hoá + antd vi_VN
- Acceptance:
  - 100% chuỗi user-visible `src/settings/**` qua `t()` dot-path `settings.*` trong `vi.js`; nav label/hint (`NAV_GROUPS`), 14 tabs, placeholder, error/success message.
  - `src/settings/index.tsx`: `ConfigProvider locale={vi_VN}`; `document.title = 'RPA Settings'`.
  - Hash deep-link giữ nguyên hành vi: `#general`, `#ai`, alias `#xmodules` → `#xmodules2`, hash kèm query (`run_selftest`), đổi hash sau mount — tất cả vẫn mở đúng section (test trong T6).
- UX Contract: chỉ copy + locale, không state mới; thuật ngữ tra `vi.js` trước khi đặt.
- Skills: không cần ngoài pattern repo.
- Visual Ref: không đổi UI ở task này.
- Reproduce: `cd D:\pcloud\workspace\code\extension\RPA && npm run build`
- Verify: audit exit 0; mở `options.html` isolate Brave — 0 chữ Anh ngoài whitelist, gồm text do antd sinh (select dropdown empty state, modal button).
- Files:
  - `src/settings/settings_app.tsx`, `src/settings/tabs/*.tsx` — bọc `t()` (pattern: cách sidepanel bọc cùng loại control)
  - `src/settings/index.tsx` — locale + title
  - `src/i18n/vi.js` — namespace `settings.*`

### Task 3: Settings — calm pass
- Acceptance:
  - Label canh trái gọn (sửa `displayConfig` labelCol 8/16 → layout trái); không khoảng chết; accent antd blue → neutral sidepanel; nav selected/hover/focus trung tính.
  - Inline status colors trong tabs (`xmodules2.tsx` selftest/perm dots, `general.tsx` Modal `#555/#888`) token hoá — GIỮ hue trạng thái (đỏ/cam/xanh cho error/success/warning là hợp lệ theo nguyên tắc màu=trạng thái), chỉ bỏ accent trang trí.
  - Light + dark beta cùng đạt.
- UX Contract:
  - States chụp evidence: nav selected/hover/focus-visible; checkbox/select focus; selftest Running → success/error (xmodules2); Modal error storage mode (general).
  - Deviation: dark beta là nền riêng — contrast ≥4.5:1 đo cả hai theme.
- Skills: frontend-taste-chatgpt (calm)
- Visual Ref: `src/sidepanel-theme.scss`; captures `uat/m20-dark-theme-fixed-380x600.png`
- Reproduce: `npm run build` + mở `options.html` isolate Brave port 19995
- Verify: B1 serve build; B2 screenshot light+dark 1280 width — đủ state trong UX Contract; B3 `check-overflow.js` 1024/1280/1440; B4 detector contrast/label — finding contrast/label = FAIL; state không tái lập được ghi PARTIAL kèm lý do.
- Files:
  - `src/settings/settings.scss` (pattern `src/sidepanel-theme.scss`)
  - `src/settings/settings_app.tsx` — markup/class layout
  - `src/settings/tabs/*.tsx` — CHỈ inline status colors + displayConfig alignment; không đổi logic

### Task 4: Brand swap Ui.Vision → RPA (theo occurrence)
- Acceptance:
  - Cho phép sửa: `src/settings/**`, `src/containers/dashboard/**`, `src/components/header.js`, `src/app.js`, `src/index.js`, `src/sidepanel_app.js`, `extension/sidepanel.html`.
  - MỖI occurrence "Ui.Vision" còn lại trong các file trên phải rơi vào đúng 1 loại, ghi bảng trong verify: (a) chrome fork → "RPA" (document.title, brand-title settings_app, nav, app.js:185 No Display status, header.js:207 confirm Firefox, sidepanel.html title, sidepanel_app.js:89); (b) tên dịch vụ gốc → GIỮ ("Ui.Vision AI (Free Beta)", "Ui.Vision AI PRO", "Ui.Vision for Desktop", footer link); (c) protocol/prompt → GIỮ (`X-Title`, engine prompt); (d) comment → giữ, không cần đếm.
  - Verify bằng DIFF review từng occurrence (không phải đếm match): `rg -n "Ui\.Vision" <files>` trước/sau + bảng phân loại; số lượng có thể giảm nhưng không bắt buộc.
- UX Contract: copy/asset; không state mới.
- Skills: không cần.
- Visual Ref: side panel header (brand chuẩn).
- Reproduce: `npm run build` + mở cả hai surface
- Verify: bảng phân loại đầy đủ + regression macro demo 1 cái + MCP bridge test connect OK (chứng minh không đụng logic).
- Files:
  - `src/settings/index.tsx`, `src/settings/settings_app.tsx`, `src/app.js`, `src/components/header.js`, `src/sidepanel_app.js`, `extension/sidepanel.html` — chỉ chuỗi brand hiển thị
  - logo asset tái dùng side panel (nếu settings/dashboard chưa dùng)

### Task 5: Dashboard — Việt hoá shell + calm nhẹ
- Acceptance:
  - MỌI shell string user-visible qua `t()` `dashboard.*` TRỪ whitelist có lý do (danh sách dưới là ví dụ, không đóng): Record/Play/Step/Pause/Stop + tooltip (header.js), JS View/Table View/Source View (JSON), Browser mode, hint popover + "Got it", Tabs Permission Required (dashboard/index.js), context menu + tooltip editor (editor.js), Logs/Variables/Screenshots/CSV/TXT/Visual + All/Clear + More Info + Search image (bottom/index.js), Continue in Side Panel, Storage Mode.
  - **Key vs label**: menu key + state compare (`key: 'Logs'`, `activeTabForLogScreenshot`, `key === 'Screenshots'`) giữ nguyên giá trị — chỉ label đi qua `t()`.
  - ConfigProvider IDE window (`src/index.js`) → `vi_VN`; comment cũ ghi rõ "IDE keeps en_US" phải cập nhật theo thực tế mới.
  - Tree file + tên macro/folder: diff không đụng `src/config/preinstall_*`.
  - Calm: nút + tab bar đồng bộ style side panel; không đổi bố cục editor.
- UX Contract:
  - States: tab active/inactive, button hover/focus — chụp topbar + editor tabs + bottom tabs light/dark.
  - Deviation: error/log strings whitelist (đã khai ở Out).
- Skills: frontend-taste-chatgpt
- Visual Ref: sidepanel theme + `uat/tabs-macro-380x960.png`
- Reproduce: `npm run build` + mở tab Tiện ích isolate Brave
- Verify: B2 screenshot light+dark; **B3 check-overflow chạy cho dashboard** ở window size 1280/1440 (không skip); B4 detector trên file đổi; audit exit 0.
- Files:
  - `src/components/header.js`, `src/app.js`, `src/index.js`, `src/containers/dashboard/index.js`, `editor.js`, `bottom/index.js`, `command_item.tsx`, scss dashboard liên quan
  - `src/i18n/vi.js` — namespace `dashboard.*`

### Task 6: Verify tổng + stored-key regression + UAT
- Acceptance:
  - `npm run build` PASS; `node scripts/i18n-audit.js` exit 0; `git diff --check` sạch.
  - Regression stored-key: profile cách ly có macro/folder tên cố định — mở tab Tiện ích trước/sau khi theme đổi + reload extension: đọc, chọn, lưu lại cùng key/tên; KHÔNG sinh bản trùng tên dịch.
  - Regression behavior: chạy 1 macro demo + MCP bridge test connect.
  - Evidence xuất vào `uat/`: Settings (General + AI + XModules2 + 1 tab advanced) light/dark; dashboard topbar/editor/bottom light/dark; brand RPA cả hai.
- Reproduce: các lệnh trên
- Verify: tổng hợp evidence + audit + regression log
- Files: không đổi code; xuất vào `uat/`

## Checkpoints
- Sau T1: audit exit 0 trên repo CHƯA dịch — thước đo sẵn sàng trước khi dịch.
- Sau T2: build PASS + settings đã dịch toàn bộ (chưa calm) + text antd sinh ra đã Việt.
- Sau T3: screenshot light/dark từng state UX Contract — calm không phá form.
- Sau T4: bảng phân loại occurrence + regression macro/MCP — brand không đụng logic.
- Sau T5: audit exit 0 toàn repo + check-overflow dashboard PASS.
- Trước DONE: Gate kỹ thuật + Gate UI + stored-key regression + UAT.

## External Review Brief
### Reviewer cần phán
- (Đã review rev 1 bởi 3 lens; các finding đã hợp nhất. Re-review chỉ cần nếu rev 2 đổi approach — nó không đổi.)
### Reviewer nên đọc trước
- Spec rev 2; archived SPEC v3; `src/i18n/index.js`; `scripts/i18n-audit.js`
### Reviewer không cần phán
- Kiến trúc antd/webpack; business từng tab; CWS/release.

## User Test
| Hành động | Kết quả kỳ vọng | Chuẩn nhìn |
|---|---|---|
| Mở Settings, đọc nav + tab General | Tiếng Việt toàn bộ, không chữ Anh rác | Nav selected = nền trung tính + đậm, không fill xanh |
| Gõ address `options.html#xmodules` | Vẫn mở đúng section XModules2 (alias cũ sống) | Đúng section, không rơi về General |
| Bật Dark Mode beta | Nội dung dịch giữ nguyên, dark nhất quán | Không vùng trắng sót, contrast đọc được |
| Đổi Storage Mode gây lỗi + bấm Test XModules2 | Thông báo tiếng Việt, hoạt động như trước | Error/success đúng chỗ, không alert góc màn |
| Mở tab Tiện ích, nhìn topbar + bottom tabs | Lưu/Ghi/Chạy, Logs/Variables... tiếng Việt; tab switching vẫn nhảy đúng | Tab active đậm + nền trung tính; bố cục editor nguyên |
| Dropdown/select trong settings mở ra | Text do antd sinh cũng tiếng Việt | Không còn "Please select" kiểu Anh |
| So header hai trang với side panel | Đều "RPA" + logo giống nhau | Khác chỗ nào ghi ra |

1. Layout có vừa viewport, không cắt nội dung/control cần dùng không?
2. Input chính (select/checkbox/search) thao tác được bằng chuột + keyboard không?
3. Focus/selection/active state có nhìn thấy và trung tính (không outline đen dày) không?
4. Error/success state có chỉ rõ chuyện gì xảy ra và cách phục hồi không?
5. Visual language có khớp side panel đã duyệt (neutral, ít rác, brand RPA) không?

## Completion Gates
- [ ] Gate kỹ thuật: build PASS + audit exit 0 + `git diff --check` sạch + stored-key regression + macro/MCP regression
- [ ] Gate UI: Verify Gate UI cả hai surface (B2–B4, dashboard KHÔNG skip overflow), đủ ảnh light/dark mọi state UX Contract
- [ ] Gate review: rev 1 đã qua 3 lens; rev 2 chỉ sửa text/contract — re-review không bắt buộc, trừ khi implement đổi approach
- [ ] UAT: User Test 3 cột + 5 Y/N do owner chạy — pass mới DONE
