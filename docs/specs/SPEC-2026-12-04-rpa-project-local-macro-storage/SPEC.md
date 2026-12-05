---
artifact_type: "completed-spec"
spec_id: "SPEC-2026-12-04-rpa-project-local-macro-storage"
status: "archived"
title: "RPA — macro source trong thư mục dự án"
archived_at: "2026-12-05T12:47:59+07:00"
source_file: "SPEC-2026-12-04-rpa-project-local-macro-storage.md"
source_sha256: "f629271cca67b0faad801ec119e2725e1ae394611bc75f13e411c08a61a2d9e3"
implementation_ref: "3b614d8b64ef4e7099146afccb7efbbd54e0dd16"
working_tree: "dirty"
related_paths: ["src/services/storage", "src/index.js", "src/actions/index.js", "src/ext/bg.js", "src/ext/common/tab.ts", "src/ext/common/global_state.ts", "src/modules/script_runner.js", "src/common/tab_utils.ts", "src/containers/sidepanel/components/controlbar/index.js", "src/components/header.js", "src/containers/sidebar/test_cases.js", "src/settings", "src/services/desktop_app/panel_link.ts"]
---

# Spec: RPA — macro source trong thư mục dự án

## Context Snapshot
- Project/module: fork Ui.Vision RPA, repo `D:\pcloud\workspace\code\extension\RPA` (MV3, React 18, TypeScript/JavaScript, webpack; build `npm run build`).
- Current behavior: Storage mode mặc định Browser. Macro ở browser-origin filesystem, không phải file project. XFile/Hard Drive ghi file thật dưới `<rootDir>\macros`; JS macro là `.js` thuần, classic macro là JSON. Sidebar AI và MCP dùng chung `MacroAgentTools`/`getStorageManager` khi trỏ cùng backend.
- Owner chốt: runtime macro source nằm chính xác `D:\pcloud\workspace\code\extension\RPA\macro\`; pCloud sync là chủ đích, không thêm privacy/backup gate; GitHub phải ignore runtime data; không migrate macro người dùng hiện tại; giữ bundled extension macros.
- Existing UI: Home directory input ở Settings > Desktop Automation > Setup; Storage mode selector ở Settings > General. Không thêm màn/setting mới; Save Home sẽ trỏ macro source vào `<home>\macro` và UI hiện path thật.
- Relevant source: `D:\pcloud\workspace\code\extension\RPA\src\services\storage\index.ts`, `src\services\storage\std\native_filesystem_storage.ts`, `src\services\shared_settings\index.ts`, `src\services\xmodules\xfile.ts`, `src\services\xmodules\common.ts`, `src\services\desktop_app\panel_link.ts`, `src\index.js`, `src\actions\index.js`, `src\settings\tabs\xmodules2.tsx`, `src\settings\tabs\desktop_app.tsx`, `.gitignore`, `README.md`.
- Existing contract: XFile home chứa `settings.json`/`keys.json`; `macroDir` và `storageMode` đã là shared-setting keys. Fresh bundled set là Welcome + JS demos; Classic demo set hiện chỉ restore qua action opt-in.

## Objective
Sau khi owner đặt XFile Home directory thành repo root và chọn Hard Drive, macro nguồn nằm trực tiếp trong `D:\pcloud\workspace\code\extension\RPA\macro\`. Sidebar AI và Pi MCP cùng tạo/đọc/sửa/chạy file đó. pCloud tiếp tục sync; GitHub không nhận macro hoặc runtime data.

## Scope
### In
- Tạo một resolver dùng chung để `macroDir` là absolute path đã normalize. Home Save đặt `macroDir = <rootDir>\macro`. XFile storage, Desktop helper path comparison và Settings display phải dùng resolver đó để cùng ra một directory.
- `macroDir` cấu hình ngoài `rootDir` bị từ chối với lỗi rõ; đường dẫn tương đối được resolve dưới `rootDir`. `macroDir` rỗng trên legacy XFile config giữ `rootDir\macros` để không làm mất kho cũ cho tới khi owner Save Home.
- Browser mode giữ nguyên virtual `macros` storage. Không migrate/copy macro user từ Browser storage hoặc legacy XFile `<oldRoot>\macros`; các file cũ giữ nguyên ở kho/path cũ, không bị xóa, nhưng không hiện trong project `macro/`. Bundled originals được seed lại từ source vào target mới.
- Save Home ghi XFile `rootDir`, cập nhật `macroDir`, mirror shared settings, tạo/kiểm tra directory đích, rồi phát cross-page reload. Page nhận nonce phải await `getXFile().getConfig()` để refresh cache trước seeding/reload; mỗi page có cache XFile riêng, nếu không nó vẫn ghi asset/macro vào root cũ.
- Automatic install/upgrade/storage-root seeding dùng only-if-missing cho Welcome + bundled JS demos và assets; không được xóa/ghi đè bất kỳ macro/asset nào đã có. Classic demo vẫn chỉ restore qua action hiện hữu.
- Seed marker phân biệt storage path (không chỉ `Browser`/`XFile`) để Home folder mới nhận bundled originals. Initial `StrategyTypeChanged` cũng chạy seeder idempotent, không bỏ qua lần đổi mode đầu tiên. Legacy `seededModes` được migrate đúng một lần cho path hiện tại mà không seeding lại, để tôn trọng demo đã xóa; sau khi path được ghi nhận, Home path mới vẫn nhận safe seed. Extension reinstall mất marker vẫn safe vì seed không ghi đè file có sẵn.
- `.gitignore` bỏ runtime `macro/**`, legacy `macros/**`, root `settings.json`, `keys.json`, `datasources/`, `images/`, `screenshots/`; chỉ cho `macro/.gitkeep` được track. Git ignore không cản pCloud sync.
- README ghi setup: Home root = repo root, Storage mode = Hard Drive; sau reinstall/new máy nếu config per-install mất thì trỏ Home root lại một lần.

### Out
- Không migrate/copy macro user từ Browser storage hoặc legacy XFile `<oldRoot>\macros`. Các file cũ giữ nguyên ở kho/path cũ, không bị xóa; owner chấp nhận chúng không hiện trong project `macro/`.
- Không upload/backup tự động, không thêm gate hỏi trước khi pCloud sync.
- Không đổi API/format macro, không sửa MCP protocol hay native host binary/upstream; không public release.
- Không commit runtime macro/assets/keys/settings lên GitHub.

## Thuật ngữ
- `XFile Home/rootDir`: thư mục gốc XModule, owner đặt thành repo root; có `settings.json`, `keys.json`, `datasources`, `images`, `screenshots`.
- `macroDir`: absolute path được chia sẻ trong `settings.json`; owner path là `<rootDir>\macro`.
- `Browser storage`: browser-origin virtual filesystem; không phải `chrome.storage.local`, cũng không phải folder thường trong project.
- `Bundled originals`: Welcome + JS demo set được cài mặc định. Classic set vẫn opt-in theo hành vi hiện tại.

## Flow / Pre-lock
Current flow được giữ: Settings > Desktop Automation > Setup (nhập Home root, Save) → Settings > General (chọn Hard Drive) → macro tree reload. Pre-lock rút gọn vì dùng lại control/visual system hiện có, không thêm view, state hay style direction; chỉ path hiển thị đổi theo resolver.

## Assumptions / Open Questions
1. `macroDir` lưu dạng absolute path; Home Save luôn cập nhật nó thành `<rootDir>\macro`.
2. `rootDir` là cấu hình theo extension/XModule. Extension reinstall hoặc máy mới có thể cần owner chọn lại Home directory; spec không hứa auto-discovery. File macro trong pCloud vẫn còn nguyên.
3. Giữ bundled Welcome + JS demos mặc định; Classic set vẫn có thể restore bằng UI hiện tại.
4. Owner chấp nhận `settings.json`/`keys.json` được pCloud sync trong project; Git ignore chúng.
5. Không có câu hỏi chặn approach.

## Approach
XFile phù hợp vì macro JS là file `.js` thật, sửa/review được và sidebar + MCP cùng nhìn một store. Chỉ đổi baseDir hard-coded là chưa đủ: Desktop helper và Settings cũng đang ghép `rootDir\macros`. Tạo resolver dùng chung, đưa `macroDir` tuyệt đối vào `NativeFileSystemStandardStorage` qua `dirname` + `basename`; Home Save đặt path chuẩn `rootDir\macro`, update shared `macroDir` và reload tree. Page nhận reload phải đọc lại XFile config trước khi resolve storage, seed hoặc load resources vì mỗi page giữ cache riêng. Browser mode không đổi.

Startup seeding không được gọi factory-reset `restoreDemoMacros()`: thêm an toàn theo từng file cho fresh install, extension reinstall không còn `preinstall_info`, storage root mới, và demo-set version update. Chỉ file bundled bị thiếu mới được thêm. Manual Restore Demo action giữ hành vi reset có chủ đích. Existing user macro data không migrate; legacy `macros/` vẫn nguyên và bị Git ignore.

Path cấu hình là per-install. Sau reinstall/new machine, nếu config Home root mất thì owner chọn lại repo root và Hard Drive; không hardcode path D: vào bundle.

## Risks
- Macro path resolver sai có thể khiến XFile, helper app và UI lệch directory hoặc tạo `macro\macro`; verify tất cả consumers bằng cùng một function và assert path exact.
- `tryPreinstall()` fresh path và demo-version upgrade hiện có nhánh destructive; mọi automatic path phải đi qua safe seeder, manual restore giữ riêng.
- Seed marker cũ chỉ theo strategy có thể skip root mới; migrate marker theo path, và tests phải cover `preinstall_info` mất.
- Save Home chỉ làm mới cache ở page đó; page side panel/IDE phải đọc lại XFile config từ shared extension storage trước seed/reload, nếu không macro/assets có thể ghi nhầm root cũ.
- Đổi Home từ legacy `macros/` sang project `macro/` không migrate/xóa old XFile data; Git phải ignore cả hai.
- `.gitignore` không tự bỏ files đã tracked; kiểm cả `git ls-files` và `git check-ignore`, gồm legacy `macros/`.

## Task List

### T1 — Resolver path dùng chung
- Files: `D:\pcloud\workspace\code\extension\RPA\src\services\storage\macro_path.ts` (mới); `D:\pcloud\workspace\code\extension\RPA\src\services\storage\index.ts`; `D:\pcloud\workspace\code\extension\RPA\src\services\desktop_app\panel_link.ts`; `D:\pcloud\workspace\code\extension\RPA\src\settings\tabs\desktop_app.tsx`; `D:\pcloud\workspace\code\extension\RPA\src\services\shared_settings\index.ts`.
- Acceptance: Home root repo + macroDir `root\macro` → XFile `getMacroStorage().dirPath('/')`, helper app directory check và Settings display đều bằng `D:\pcloud\workspace\code\extension\RPA\macro`. Legacy config macroDir rỗng vẫn giữ `root\macros`. Macro JS tiếp tục là `.js` thuần.
- UX Contract: giữ layout và hai thao tác hiện tại; path hiển thị chính xác, không thêm confirm; invalid path báo lỗi ngắn, không chuyển ngầm sang Browser.
- Skills: `ui-design` Quick + `flow` delta; không đổi visual direction.
- Visual Ref: Settings > Desktop Automation > Setup hiện tại (owner screenshot); không cần artifact mới.
- Reproduce: `cd D:\pcloud\workspace\code\extension\RPA && npm run build`.
- Verify: Windows separators, trailing slash, legacy empty macroDir, configured absolute in-root/out-of-root, relative/empty Home, exact resolver result; Browser path unaffected.

### T2 — Home Save, safe seed, reload
- Files: `D:\pcloud\workspace\code\extension\RPA\src\settings\tabs\xmodules2.tsx`; `D:\pcloud\workspace\code\extension\RPA\src\index.js`; `D:\pcloud\workspace\code\extension\RPA\src\actions\index.js`; `D:\pcloud\workspace\code\extension\RPA\src\services\xmodules\xfile.ts` only if needed for configuration/cache access.
- Acceptance: Home Save từ chối Home path rỗng/relative; lưu `rootDir`, kiểm tra XFile `sanityCheck()` (directory tồn tại + writable), tạo/kiểm tra `<rootDir>\macro` trước rồi mới cập nhật native home pointer. Nếu check/pointer lỗi thì rollback XFile root, không update `macroDir`, không báo success. Chỉ sau đó mới lưu shared `macroDir` + reload nonce. Page nhận nonce await `getXFile().getConfig()` trước khi resolve storage/seed/reload. Initial storage mode event và lần đổi mode đầu tiên đều được xử lý; seeder idempotent; concurrent `tryPreinstall`/mode-event metadata writes re-read and merge `preinstall_info` under one lock. Fresh install, `preinstall_info` mất, new storage root và automatic demo-set upgrade chỉ thêm bundled/assets còn thiếu; legacy `seededModes` không làm seeder hồi sinh macro đã xóa trong path cũ, nhưng path mới sau migration vẫn nhận seed. Toàn bộ strict stat và load/read của macro/CSV/vision phải hoàn tất trước khi tạo thư mục hoặc ghi file; parent directory chưa tồn tại được xem là file thiếu, còn transport/metadata I/O error phải reject và abort cả seed plan, không tạo file/thư mục. Native host stat và file writes được serialize để tránh request-flood/reconnect. Seed requests cùng path được serialize bằng Web Locks; mọi existing files byte-identical, không xóa folder. Browser user files và legacy XFile `macros/` không bị copy/xóa. Manual Restore Demo action vẫn là factory reset có confirm.
- Verify: Home Save trên empty temp root tạo `macro/` và nhận toàn bộ bundled defaults; nonempty root có sentinel và macro cùng tên demo đã sửa thì giữ nguyên; missing demos/assets được thêm; rerun idempotent; empty root với chính macro baseDir chưa tồn tại vẫn seed đủ; inject stat/read permission/I/O error ở bất kỳ macro/CSV/vision entry nào thì toàn seed plan không tạo file/thư mục; missing parent được phân biệt với transport error; strict-stat + asset-load preflight toàn bộ, recheck toàn bộ write candidates, rồi mkdir/write tuần tự; concurrent seed requests cùng folder được Web Lock serialize; startup `tryPreinstall` + initial mode event retains both `askedVersions` and path/migration markers; lần chuyển Browser→XFile đầu tiên seed đúng; legacy `seededModes` + missing demo file không tái tạo file trên path hiện tại, nhưng sau migration đổi Home sang path mới thì seeder thêm defaults còn thiếu; đổi root khi side panel cache vẫn là oldRoot thì nó refresh sang newRoot trước seed/reload; oldRoot không bị sửa/xóa; Home invalid/unwritable hoặc host pointer error không báo success và rollback root.
- Reproduce: `cd D:\pcloud\workspace\code\extension\RPA && npm run build`.

### T3 — GitHub exclusion + setup docs
- Files: `D:\pcloud\workspace\code\extension\RPA\.gitignore`; `D:\pcloud\workspace\code\extension\RPA\README.md`.
- Acceptance: ignore `/macro/**` except `.gitkeep`, legacy `/macros/**`, `/settings.json`, `/keys.json`, `/datasources/`, `/images/`, `/screenshots/`, and runtime `/logs/**`. README chỉ đúng root/path/2-step setup, Browser vs XFile, không migrate user macros/legacy XFile files, reinstall cần re-point nếu path config mất.
- Verify: fixtures ở mọi runtime path gồm `macro/`, legacy `macros/` và `logs/` bị `git check-ignore`; `.gitkeep` không bị ignore; `git ls-files` không có runtime files; pCloud sync unaffected (Git-only rule).
- Reproduce: `cd D:\pcloud\workspace\code\extension\RPA && git check-ignore macro/demo.js macros/legacy.js settings.json keys.json datasources/demo.csv images/demo.png screenshots/demo.png`.

### T4 — Integration / user verification
- Files: `D:\pcloud\workspace\code\extension\RPA\uat\` (đã untracked; không xóa/stage existing content).
- Acceptance: audit PASS; build exit 0; XFile file path exact; original bundled macros available; both agents see same file; Git excludes runtime data; Browser behavior unchanged; Browser và legacy XFile data remain untouched.
- Reproduce: `cd D:\pcloud\workspace\code\extension\RPA && node scripts/i18n-audit.js && npm run build`.
- User Test: Home directory = repo root → Save; General storage mode = Hard Drive; confirm UI says `...\RPA\macro`; create via Sidebar AI and inspect `.js` in folder; Pi MCP `list/open/get/set` sees same content; reload extension and verify; if config was cleared, re-point Home root and confirm files remain. No Browser user macro migration expected.

## Checkpoints
- T1: all path consumers resolve exact same folder; Browser backend unchanged.
- T2: safe seed tests cover empty, nonempty, reinstall marker loss, automatic version update, root change, and stale per-page cache refresh.
- T3: ignore fixtures + README correct; no runtime data tracked.
- T4: audit/build + Browser/XFile + MCP/sidebar smoke PASS.

## External Review Brief
Review only: `macroDir` absolute resolver and exact `root\macro` path across XFile, Desktop helper and Settings; strict missing-vs-I/O checks + serialized only-if-missing seeding on `tryPreinstall`, `ensureStorageModeSeeded`, and automatic version update; per-page XFile cache refresh before seed/reload; Home validation/rollback + macroDir directory creation before pointer update; old Browser/legacy XFile data remains untouched; legacy `seededModes` migration when `seededStores` is absent (preserve the existing path's deletion choice once, then seed a genuinely new path); separately verify lost `preinstall_info` remains safe through only-if-missing writes; global serial stat/read preflight treats absent parent dirs as missing, propagates host transport errors, and immediate serial candidate recheck completes before any seed directory/file write; apply serializes host directory/file operations to avoid native messaging disconnects; concurrent startup marker updates merge `askedVersions`, `seededStores` and legacy migration flags instead of clobbering each other; Git ignore includes plural legacy path and runtime logs. Read this spec, `storage/index.ts`, new resolver, `native_filesystem_storage.ts`, `shared_settings/index.ts`, `index.js`, `actions/index.js`, `panel_link.ts`, Settings tabs, `.gitignore`. Read-only; no scope expansion.

## User Test
1. Settings > Desktop Automation > Setup: Home directory nhập `D:\pcloud\workspace\code\extension\RPA`, Save. Settings > General: chọn Hard Drive. UI hiển thị macro folder chính xác `...\RPA\macro`.
2. Bundled Welcome + JS demos vẫn hiện; macro user từ Browser storage không được copy hoặc xóa.
3. Sidebar AI tạo macro; xác nhận file `.js` trong `macro/`. Pi MCP list/open/get/set đọc và sửa đúng file; sidebar thấy nội dung mới sau reload.
4. Có file/sentinel trước startup seed: seeder không sửa/xóa; chỉ bổ sung bundled file thiếu. Sau reinstall mất `preinstall_info`, project files giữ nguyên; legacy Browser/`macros/` data không bị di chuyển/xóa; nếu Home config mất thì trỏ lại repo root.
5. Git ignore chặn `macro/`, legacy `macros/`, root config/assets/logs; pCloud sync vẫn hoạt động bình thường.

## Revision 17 (2026-12-05) — 2 Terra reviews (final gate) + play-tab behavior
- **Review A (runtime/logic) NEEDS REVISION → 4/4 fixed:**
  - A1: JS macro chết lần đầu trên play tab `about:blank` (`isWebTab` loại `about:`) — thêm `isPlayableStartTab` (blank = start tab hợp lệ) cho pin-check + final-check trong `getTargetTab`.
  - A2: Recorder dùng `getPlayTab()` → sau rework lấy nhầm play tab hoặc E180 — `PANEL_TRY_TO_RECORD_OPEN_COMMAND` giờ chọn tab user thật (lastActivated web tab, fallback focused active tab), độc lập với play tab.
  - A3: `getReusablePlayTab()` từng tin mọi `toPlay` còn sống (persistent legacy) — thêm provenance `tabIds.ownedPlayTabId` (chỉ player tự mở mới được reuse); profile nâng cấp mở tab mới thay vì điều hướng tab user.
  - A4: race đổi mode giữa chừng — `ensureStorageModeSeeded` capture macro/csv/vision stores cho đúng `type` sau refresh config, truyền xuống `seedDefaultMacrosIfMissing(stores)`; `macroStoreIdentity` derive từ captured storage — file ghi và marker không bao giờ lệch backend.
- **Review B (UI/i18n) NEEDS REVISION → 2/2 fixed:** robot icon chuyển inline SVG `currentColor` (dark mode trắng trên `#23272f` thay vì đen tàng hình); `macroDirErrorText(e)` được gọi thật tại `saveRootDir` catch (trước đó helper có nhưng call site vẫn `e.message`).
- **Behavior mới cùng gate (owner yêu cầu):** macro chạy trong dedicated play tab, không đè tab user (bỏ 3 chỗ retarget `toPlay`; thêm `getReusablePlayTab`); lệnh `open` classic + JS macro bring-to-front play tab trước navigate để tránh background-throttle timeout 55s.
- **UI sau UAT:** row macro lỗi → chữ đỏ `#d93025` (dark `#f28b82`), không nền; `.error-tc` nhất quán; `.error-in-sub` (cam) giữ nguyên.
- Verify: i18n audit PASS, `git diff --check` PASS, production build PASS; CDP UAT play flow: macro welcome tour chạy “Hoàn tất” trong play tab riêng (`forum.ui.vision`), tab user `example.com` không bị đụng; smoke icon/robot PASS.

## Revision 16 (2026-12-05) — fresh review fixes + owner decisions
- Fresh read-only review (NEEDS REVISION) đã xử xong 4 finding:
  - F1 (major): modern seed marker không còn ghi vào legacy `seededModes` — chỉ `seededStores` per-path identity; tránh Home change sau này đọc nhầm marker mới thành "legacy unmigrated" rồi bỏ seed root mới.
  - F2 (major): seed apply re-stat từng file ngay trước chính write đó (skip file xuất hiện muộn từ pCloud/editor); window race còn lại là ms giữa stat và write.
  - F3 (major): macroDir invalid vẫn fallback legacy `<rootDir>/macros` (owner decision) nhưng không còn âm thầm: emit `MacroDirFallback` → panel log warning i18n (`files.macroDirFallbackWarning`), Settings Desktop App hiển thị đường legacy thực dùng thay vì rỗng; resolver errors có `code` (`E_MACRO_HOME_MISSING` / `E_MACRO_HOME_RELATIVE` / `E_MACRO_NOT_CHILD` / `E_MACRO_INVALID_PATH`) map qua `t()` tại UI Settings.
  - F4 (minor): seed-failure panel warning đã i18n (`files.seedFailed`).
- Owner decisions (asked + answered 2026-12-05): (1) chấp nhận TOCTOU residual vài ms sau stat-before-write — atomic create-if-absent không khả thi vì helper XModule closed-source; (2) macroDir sai dùng fallback + cảnh báo visible, không fail-closed.
- Same-day incident fix: UAT Home Save trước đó nhiễm shared settings toàn cục (macroDir trỏ `_UAT_HomeSaveRoot` + storageMode xfile) làm IDE popup trắng (`SidebarTestCases` render gọi `getMacroStorage()` sync, resolver throw). Đã reset `macroDir=''` về nguyên trạng trong `C:\Users\quocn\Desktop\uivision\settings.json`; factory fallback thay throw; `test_cases.js` render fail-soft; `reloadResources` startup chain có catch. UI icon cleanup (sidepanel Data sub-tabs, dashboard bottom bar, header AI Chat, nút AI robot.svg) thuộc yêu cầu UI riêng, đã verify riêng.
- Verify: i18n audit PASS (0 remaining, whitelist line-sync), `git diff --check` PASS, production build PASS, CDP smoke popup render + icon checks VERIFY_PASS.
