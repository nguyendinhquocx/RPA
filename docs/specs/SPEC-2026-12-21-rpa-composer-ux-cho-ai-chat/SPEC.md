---
artifact_type: "completed-spec"
spec_id: "SPEC-2026-12-21-rpa-composer-ux-cho-ai-chat"
status: "archived"
title: "RPA — Composer UX cho AI Chat"
archived_at: "2026-12-21T15:57:24+07:00"
source_file: "SPEC-2026-12-20-rpa-composer-ux.md"
source_sha256: "558f389bc1f531207c0c869e6c2732a10ea8c056b0926538fbe6272d3abed798"
implementation_ref: "a3f8fbde558da9290d6c0660a150e0ededb3a132"
working_tree: "dirty"
related_paths: ["src/containers/sidepanel/components/ai_chat/index.tsx", "src/containers/sidepanel/components/ai_chat/bridge_hook.ts", "src/containers/sidepanel/index.js", "src/reducers/state.ts", "src/reducers/index.js"]
---

# Spec: RPA — Composer UX cho AI Chat

## Context Snapshot

- **Project / module**: RPA fork Ui.Vision (`D:\pcloud\workspace\code\extension\RPA`, branch `master`, HEAD `c7d9a43`). Đợt này là Phase 3 sau Phase 1 (file tools + session) và chạy song song được với Phase 2 (AGENTS.md + skills). Chỉ đụng composer AI Chat side panel.
- **Stack / runtime**: React 18 + antd v5, Redux, CSS trong `src/containers/sidepanel/components/ai_chat/ai-chat.scss` + `src/containers/sidepanel/sidepanel.scss`; build `npm run build`; runtime test bằng Chromium fixture qua CDP.
- **Current behavior (đã kiểm chứng)**:
  - Composer là `Input.TextArea` controlled (`src/containers/sidepanel/components/ai_chat/index.tsx:1419-1432`), `Enter` gửi (`isComposing` guard), `Shift+Enter` xuống dòng. Ctrl+A/Delete/Backspace hoạt động native khi textarea focus — không có handler riêng, không cần sửa.
  - `onComposerPaste` gắn trên textarea (`index.tsx:1007-1036`): clipboard có file → `preventDefault`, chèn text (nếu mixed) theo selection + `addAttachmentFiles(files)`; không có file → để native paste. Chỉ chạy khi textarea focus.
  - Drag/drop file gắn trên `.chat-footer` (`index.tsx:1039-1058, 1368-1371`): chỉ xử lý khi `dataTransfer.types` có `Files`; text selection bị bỏ qua; overlay `ai-attach-drop-overlay` nằm trong footer.
  - Không có listener panel-wide cho keydown/paste/drop trong AI Chat; pane AI Chat chỉ là `.ai-chat` (scroll) + `.chat-footer` (composer). Files tab có keydown capture toàn document cho điều hướng macro, Macros table có shortcut document-level (`components/files/index.js:273-305`; `components/macro/macro_table.js:106-140, 440-468`) → **không được** bắt keydown toàn panel.
  - Focus: textarea không có `autoFocus`; restore focus chỉ sau paste mixed-text (`:1022-1030`), sau đóng modal file (`:409-423`) và fallback `restoreFileChipFocus` (`:1223-1230`). Gửi bằng nút hoặc Enter không focus lại composer. Sidepanel đổi tab qua `onChangeTab` (`src/containers/sidepanel/index.js:253-255`) chỉ `updateUI({sidebarTab: activeKey})`; tab khôi phục lúc mở panel qua `componentDidMount` (`:264-273`).
- **Desired behavior**:
  - Paste ảnh/file và kéo-thả file hoạt động ở **toàn bộ pane AI Chat** (transcript + composer), không cần click vào ô nhập trước — nhưng không giành paste của textarea/editor/input khác và không bắt phím gõ toàn panel.
  - Khi user chủ động chuyển sang tab AI Chat → focus composer; sau khi gửi tin → focus lại composer. Không tự focus khi panel mở lần đầu/khôi phục tab.
- **Relevant files to read**:
  - `src/containers/sidepanel/components/ai_chat/index.tsx` (render `:1222-1490`, `onComposerPaste:1007-1036`, drag handlers `:1039-1058`, `send():534-609`, `componentDidUpdate:409-435`, constructor/state `:245-290`)
  - `src/containers/sidepanel/components/ai_chat/attachments.ts` (pipeline ingest hiện hữu — không đổi)
  - `src/containers/sidepanel/components/ai_chat/ai-chat.scss` (style `.ai-chat`, `.chat-footer`, `.ai-attach-drop-overlay`)
  - `src/containers/sidepanel/index.js` (`onChangeTab:253-255`, tab items `:982-1014`, restore tab `:258-275`)
  - `src/reducers/state.ts`, `src/reducers/index.js` (`updateUI` merge)
- **Existing constraints**:
  - Owner chốt 2026-12-19: chỉ mở rộng paste/drop trong AI Chat + autofocus khi chuyển tab AI Chat và sau khi gửi; **không** bắt keydown toàn panel (rủi ro IME tiếng Việt, cướp phím Files/Macro/search/rename).
  - Phase 1 đã sửa `ai_chat/index.tsx` (session bar/banner/pendingTurn) → Phase 3 làm trên nền Phase 1 đã merge; không revert các thay đổi đó.
  - Không đụng `uat/`; không thêm dependency mới; không đổi pipeline `addAttachmentFiles`/limits (10 file, ảnh 8 MiB, text 200 KiB, tổng 500 KiB — `attachments.ts:10-28`).

## Objective

- Dùng AI Chat tiện như Telegram: đang xem transcript vẫn dán ảnh/kéo file vào chat được ngay; chuyển tab AI Chat là gõ được ngay; gửi xong gõ tiếp được ngay — không phải click chuột vào ô nhập mỗi lần.
- Success: build PASS; CDP runtime chứng minh paste/drop từ vùng transcript tạo attachment chip đúng, không nhân đôi khi paste trong composer, focus đúng lúc và không cướp focus khi không nên; owner UAT Brave OK.

## Scope

- **In**:
  - Wrapper pane AI Chat nhận `onPaste`, `onDragOver`, `onDragLeave`, `onDrop` (một nguồn duy nhất, bỏ handlers trùng ở footer) cho file/image; overlay kéo-thả phủ toàn pane.
  - `ui.aiChatFocusRequest` (counter đơn điệu, one-shot consume ở cả mount lẫn update, fence theo generation) chỉ tăng khi user click đổi tab sang AiChat → AI Chat component focus textarea; sau `send()` origin user focus lại textarea (bridge không focus).
  - i18n: dùng lại key `aiChat.attachDropOverlay` hiện hữu; nếu bắt buộc thêm key mới → chỉ `src/i18n/vi.js` (app hard-code `LANG='vi'`, en.js skeleton chưa wire) + audit.
- **Out**:
  - Không bắt keydown toàn panel/"gõ ở đâu cũng vào ô chính" (owner đã loại); muốn gõ vẫn cần composer focus (autofocus triggers ở trên lo phần chuyển tab/gửi).
  - Không đổi shortcut Ctrl+A/Delete/Enter/Shift+Enter; không đổi IME handling hiện hữu.
  - Không hỗ trợ drop ở tab Files/Macro/Data hay khi AI Chat không active.
  - Không thêm drag từ trong chat (kéo tin nhắn/ảnh ra ngoài), không preview nội dung file text ngoài modal hiện hữu.
  - Không đụng session persistence (Phase 1), AGENTS.md/skills (Phase 2).

## Thuật ngữ

- **AI Chat pane** = toàn bộ vùng nội dung tab AI Chat: `.ai-chat` (transcript scroll) + `.chat-footer` (composer/chips) wrap trong một container pane mới (giữ layout full-height).
- **composer textarea** = `Input.TextArea` của AI Chat (`index.tsx:1419-1432`) — vùng paste native/mixed text hiện hữu.
- **editable target** = phần tử nhận event là `input`, `textarea`, `select`, `[contenteditable="true"]`, hoặc nằm trong `.CodeMirror` — pane paste phải bỏ qua các target này để native/composer xử lý.
- **focus request** = cặp `ui.aiChatFocusRequest` (**đếm tăng đơn điệu** 0,1,2…) + `ui.aiChatFocusRequestEpoch` (giá trị `ui.sidebarTabEpoch` tại lúc user bấm chọn tab AI Chat), chỉ tạo trong `sidepanel.onChangeTab` khi user chủ động chọn AI Chat (không tạo lúc mount/restore/auto-open). AiChat tiêu thụ đúng một lần (one-shot) so với `lastConsumedFocusRequest`, xử lý cả **mount lần đầu** lẫn update, và **chỉ focus nếu epoch hiện tại vẫn bằng epoch snapshot của request**.
- **tab epoch** = `ui.sidebarTabEpoch` counter (default 0) **tăng trong reducer `updateUI` mỗi khi `sidebarTab` đổi** (cả onChangeTab lẫn mọi updateUI({sidebarTab}) programmatic/restore/batched) — nguồn sự thật ở Redux nên quan sát được cả chuỗi transition bị React batch hoặc khi pane AiChat chưa mount. Tab restore lúc mount cũng có thể tăng epoch (vô hại vì không có request).
- **send focus intent** = token `{id, runSeq, tabEpoch}` tạo lúc user-origin send; chỉ refocus nếu intent còn hiệu lực: chưa bị invalidate bởi rời/đổi tab (tabEpoch đổi), focusin control khác sau send, modal/popover mở, newChat/switch/send khác chen vào.
- **file-only drag** = `dataTransfer.types` có `'Files'`; drag text selection không phải file-only.
- **surface** = wrapper `.ai-chat-surface` chỉ bao `.ai-chat` + `.chat-footer` (KHÔNG bao Modal/Popover/Dropdown của session/file modal — các portal đó render là sibling ngoài surface, và guard `surfaceRef.current.contains(event.target)` lọc mọi event phát từ portal/DOM ngoài pane).

## Assumptions

1. Transcript AI Chat gần như chỉ có text/ảnh/button read-only; modal file, session rename modal, Popconfirm, Popover/Dropdown session (Phase 1) là **portal render ngoài DOM của surface** (React portal vẫn bubble synthetic event theo React tree → phải lọc bằng `surfaceRef.current.contains(e.target)` + guard editable/modal/popover state).
2. `addAttachmentFiles(files)` chịu trách nhiệm phân loại/validate/limit (attachments.ts); handler mới chỉ gọi lại hàm này.
3. Synthetic CDP/JS event đủ để test logic handler trong Chromium fixture; phần clipboard OS/drag Explorer thật, IME tiếng Việt owner UAT trên Brave.
4. Một AiChat instance tại một thời điểm (side panel); `ui.aiChatFocusRequest` là state runtime redux, không persist qua restart (reopen panel = 0 → không autofocus).
5. Pane AI Chat có thể được antd Tabs lazy-mount lần đầu user mở tab (rc-motion không render pane chưa kích hoạt) — focus request phải hoạt động cả ở mount lần đầu.

## Open Questions

- Không có câu chặn implement; defer: hỗ trợ dán ảnh khi AI Chat tab đang ẩn (owner chốt phạm vi chỉ AI Chat active), gõ-toàn-panel, paste từ context menu chuột phải trên transcript (browser tự xử lý như paste event nếu có).

## Approach

- **Wrap surface**: render `<div className="ai-chat-surface" ref={this.surfaceRef} onPaste={this.onPanePaste} onDragOver={this.onPaneDragOver} onDragLeave={this.onPaneDragLeave} onDrop={this.onPaneDrop}>` **chỉ bao `.ai-chat` + `.chat-footer`**; `<Modal>` file preview, Modal/Popconfirm/Popover/Dropdown của session (Phase 1) render như sibling **ngoài** surface (dù portal ra body, React event vẫn bubble tới wrapper theo React tree → handler lọc `surfaceRef.current && surfaceRef.current.contains(e.target as Node)`). CSS: `.ai-chat-surface { position:relative; display:flex; flex-direction:column; height:100%; min-height:0; }` giữ hành vi full-height hiện hữu của `.ai-chat` + `.chat-footer`; kiểm 380/320 không tràn/không cắt nút.
- **Guard dùng chung** `isPaneEventAllowed(e, kind: 'paste' | 'drop')`:
  - `surfaceRef.current.contains(e.target as Node)` phải true (loại mọi portal/DOM ngoài pane: modal file, session modal/popover, tab bar, Files/Macro).
  - Không khi `this.state.fileModal` hoặc state modal/popover session đang mở.
  - **Paste**: skip mọi editable — `closest('input,textarea,select,[contenteditable=""],[contenteditable="true"],.CodeMirror')` hoặc `isContentEditable === true` (composer textarea tự xử lý qua `onComposerPaste`).
  - **Drop**: cho phép `textarea` composer (drop file lên ô nhập vẫn phải attach như hành vi cũ); chỉ chặn `.CodeMirror`/input khác + modal/popover ngoài surface.
- **`onPanePaste`**:
  - `if (!this.isPaneEventAllowed(e, 'paste')) return` (không preventDefault).
  - Lấy file items từ `e.clipboardData.items` (kind==='file' → getAsFile); không có file → return (text-only paste ngoài composer bị bỏ qua, không preventDefault).
  - Có file → `e.preventDefault()`; `addAttachmentFiles(files)`; nếu clipboard có kèm `text/plain` → append/insert text vào composer tại caret hiện tại hoặc cuối text hiện có (cùng semantics mixed-clipboard của composer, nhưng ngoài composer không có selection nên chèn ở cuối; nếu composer rỗng thì thành nội dung đầu); focus composer textarea. Không tự gửi.
  - `onComposerPaste` trên textarea giữ nguyên; guard editable + containment chặn xử lý lần hai → không nhân đôi chip, text/selection trong composer giữ đúng hành vi cũ.
- **Drop handlers chuyển lên surface**:
  - Bỏ `onDragOver/onDragLeave/onDrop` khỏi `.chat-footer` (tránh xử lý 2 lần).
  - `onPaneDragOver`: `isPaneEventAllowed(e, 'drop')` + `types` có `'Files'` → `preventDefault()` + setState `dragOver:true`; text selection → không preventDefault, không đổi state.
  - `onPaneDragLeave`: chỉ reset `dragOver:false` khi con trỏ rời hẳn surface (`relatedTarget` không nằm trong surface, hoặc counter enter/leave >0); không nhấp nháy khi qua child.
  - `onPaneDrop`: `isPaneEventAllowed(e, 'drop')` + file-only → `preventDefault()`, `dragOver:false`, `addAttachmentFiles(Array.from(e.dataTransfer.files||[]))`; focus composer sau khi thả (origin user). Drop lên textarea composer phải tạo đúng 1 chip (không bị footer/textarea nào khác xử lý lần hai).
  - Overlay `.ai-attach-drop-overlay` đặt absolute trong `.ai-chat-surface` phủ cả transcript + footer; **di chuyển/đổi scope CSS**: selector hiện tại `.chat-footer .ai-attach-drop-overlay` (style thường `ai-chat.scss:324` + responsive `:614`) phải chuyển sang `.ai-chat-surface > .ai-attach-drop-overlay` (cả 2 chỗ), giữ `pointer-events:none`, vị trí absolute, token hiện hữu; verify overlay không chặn control khi ẩn, footer vẫn pin đáy, transcript scroll độc lập ở 320/380px.
- **Autofocus**:
  - Ref composer: dùng DOM query scoped `this.surfaceRef.current?.querySelector('textarea.chat-input')` (hoặc ref callback của antd `Input.TextArea` kiểu `TextAreaRef`/any — **không** khai báo `createRef<HTMLTextAreaElement>()` vì component antd không forward HTMLTextAreaElement); helper `focusComposerIfAllowed()` kiểm tra: mounted, `this.props.ui.sidebarTab === 'AiChat'`, không `fileModal`/session modal/popover đang mở, element tồn tại & visible. Không select-all; caret giữ nguyên/đặt cuối khi vừa restore.
  - `ui.aiChatFocusRequest` + `ui.aiChatFocusRequestEpoch` + `ui.sidebarTabEpoch`: default 0 trong ui state (`reducers/state.ts` + `UIConfig`) — **3 field này do parent pre-add trước wave P2/P3; P3 không sửa `state.ts`**; `reducers/index.js` phần updateUI epoch do P3 sở hữu; reducer `updateUI` tự tăng `sidebarTabEpoch` mỗi khi `data.sidebarTab` được set và khác giá trị cũ (không tăng ở update khác); reducer `updateUI` tự tăng `sidebarTabEpoch` mỗi khi `data.sidebarTab` được set và khác giá trị cũ (không tăng ở update khác); `sidepanel/index.js onChangeTab(activeKey)`: nếu activeKey==='AiChat' → `updateUI({ sidebarTab: activeKey, aiChatFocusRequest: (this.props.ui.aiChatFocusRequest||0)+1, aiChatFocusRequestEpoch: nextEpoch })` (nextEpoch tính từ epoch sau khi tăng; có thể gộp một action `{sidebarTab, aiChatFocusRequest, aiChatFocusRequestEpoch}` để reducer tăng epoch trước rồi set requestEpoch = epoch mới — chốt: reducer xử lý thứ tự: tăng epoch nếu sidebarTab đổi → nếu data.aiChatFocusRequest thì set requestEpoch = epoch hiện tại). Tab restore/auto-open/`#debugbluebutton` không set `aiChatFocusRequest` → không autofocus (epoch có tăng kệ).
  - Tiêu thụ one-shot trong AiChat (fence theo Redux store **đọc trực tiếp lúc callback chạy**, không chỉ props): instance giữ `lastConsumedFocusRequest = 0`, `pendingFocus: {req, epoch} | null = null`; `consumeFocusRequest()` gọi ở **cả `componentDidMount` lẫn `componentDidUpdate`**: đọc `const ui = store.getState().ui` (import `store` từ `@/redux`) → nếu `ui.aiChatFocusRequest > lastConsumedFocusRequest` → `lastConsumedFocusRequest = req`; nếu `ui.sidebarTab === 'AiChat' && ui.aiChatFocusRequestEpoch === ui.sidebarTabEpoch` → set `pendingFocus={req, epoch}` + schedule `setTimeout(() => { if (!this.pendingFocus || this.pendingFocus.req !== req) return; this.pendingFocus = null; const live = store.getState().ui; if (live.sidebarTab !== 'AiChat' || live.sidebarTabEpoch !== epoch) return; this.focusComposerIfAllowed() }, 0)`; epoch lệch lúc consume → bỏ request ngay. `componentDidUpdate`: nếu `sidebarTabEpoch` đổi hoặc rời `'AiChat'` → `pendingFocus = null` (invalidate sớm; callback vẫn đọc store nên an toàn kể cả khi React chưa commit); request mới ghi đè pending cũ → callback cũ stale. `componentWillUnmount` clear. **Vì epoch tăng ở reducer cho mọi transition (kể cả programmatic + bị React batch + khi pane chưa mount) và callback so store hiện tại, chuỗi AI Chat → Files → programmatic AI Chat làm epoch lệch → không focus kể cả khi React commit bị giữ lại; pane mount lần đầu chỉ consume khi requestEpoch === epoch hiện tại.** Panel reopen/remount: redux ui reset 0 → không focus. Session switch/newChat/hydrate không tăng request/epoch → không kích hoạt lại request cũ.
  - **Phân biệt nguồn send + send focus intent**: đổi signature nội bộ `send(prompt, attachments?, callbackRunId?, opts?: {origin?: 'user'|'bridge'})`. **Call site**: `:310` bridge registration → `{origin:'bridge'}`; `:1198` nút prompt mẫu (nhánh `runAgain` dispatch event `uiv-play-current-macro`, không gọi send; nhánh thường) → `{origin:'user'}`; `:1431` Enter keydown → `{origin:'user'}`; `:1475` nút gửi → `{origin:'user'}`; call site mới khai báo tường minh. **Chỉ origin `'user'`** tạo intent: ngay đầu send (synchronous, trước mọi await tạo session/checkpoint Phase 1) set `this.sendFocusIntent = { id: ++seq, runSeq: requestRunSeq, tabEpoch: store.getState().ui.sidebarTabEpoch }`; gắn `document.addEventListener('focusin', this.onDocFocusIn, true)` khi có intent: `onDocFocusIn(e)` nếu target không phải composer textarea → `this.sendFocusIntent = null` (user chủ động focus control khác sau send); `componentDidUpdate`: nếu `sidebarTabEpoch` đổi hoặc rời AI Chat hoặc mở modal/popover → clear intent; new send/newChat/switch/delete cũng clear/ghi đè intent cũ. Tại **thời điểm callback refocus thực thi** (sau setState clear input, kể cả sau checkpoint await của Phase 1) đọc **store hiện tại**: `const ui = store.getState().ui`; kiểm đủ `this.mounted && this.sendFocusIntent?.id === intent.id && ui.sidebarTab === 'AiChat' && ui.sidebarTabEpoch === intent.tabEpoch && this.runSeq === intent.runSeq && !modal/popover && this.pendingFocus == null` → `focusComposerIfAllowed()`; xong clear intent + remove focusin listener. Bridge/MCP send không bao giờ tạo intent/đổi focus.
  - Sau send rồi user đổi tab/mở modal trước khi callback chạy → điều kiện tại thời điểm thực thi chặn focus.
  - Không autofocus: mount (trừ khi có focus request vừa tăng), panel reopen restore tab, tab switch khác, đóng modal file (giữ `restoreFileChipFocus` hiện hữu).
  - Amendment UAT 2026-12-21 (owner Brave): click vào tab AI Chat đang active cũng mint focus request (qua `onTabClick`, vì antd `onChange` không bắn cho tab đang active); click vào vùng trống không chứa control trong pane AI Chat thì focus composer (user gesture tường minh, không bắt keydown toàn panel). Restore-open vẫn không tự focus theo chốt trên.
- **Giới hạn paste**: handler pane chỉ nhận paste khi **event target đang focus nằm trong surface** (theo DOM). Focus đang ở tab bar/ngoài pane thì Ctrl+V không bubble qua surface → không bắt; UAT phải focus một control/vùng focusable trong pane (ví dụ nút trong transcript hoặc composer) trước khi Ctrl+V.
- **Không đụng**: `addAttachmentFiles`, `attachments.ts`, `onComposerPaste`, keydown Enter/Shift+Enter/isComposing, Ctrl+A/Delete (native), File tab/Macro shortcuts.
- **i18n**: không cần key mới (overlay dùng `aiChat.attachDropOverlay` sẵn có — `src/i18n/vi.js`; en.js skeleton chưa wire). Nếu phát sinh key → chỉ vi.js + audit.

## Diagram

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> RequestScheduled: user clicks tab AI Chat\n(onChangeTab: request++, requestEpoch = epoch)\nconsume in didMount/didUpdate\nif requestEpoch === liveEpoch
  RequestScheduled --> Idle: callback timer fires\n(check pending.req + store live tab/epoch + no modal/popover)\n→ focusComposerIfAllowed() then clear pending
  RequestScheduled --> IdleNoFocus: leave tab / epoch changes / new request\n(pending cleared or stale req)
  IdleNoFocus --> Idle

  Idle --> SendIntentPending: user send (origin='user')\nsynchronous intent {id,runSeq,tabEpoch}\nbefore awaits (session create/checkpoint)
  SendIntentPending --> IntentRunning: await session/checkpoint (Phase 1)
  IntentRunning --> Idle: refocus callback\ncheck store live tab/epoch === intent.tabEpoch\n+ runSeq match + mounted + no modal/popover\n+ no pendingFocus + focusin not moved
  IntentRunning --> IntentKilled: tab/epoch changes, focusin other control,\nmodal/popover opens, newChat/switch/new send
  IntentKilled --> Idle

  Idle --> Idle: bridge/MCP send (origin='bridge') → never touches focus
```

## Bỏ qua

- Global keydown capture để gõ từ transcript (owner loại vì IME/editor); ghi limitation trong docs: muốn gõ phải focus composer (autofocus khi vào tab/gửi giúp việc này gần như tự động).
- Drag text vào chat (không phải file) — giữ nguyên bỏ qua.
- Paste ảnh khi đang ở tab khác (không active AI Chat) — không xử lý.
- Refactor attachments.ts/limits.

## Risks

- **Double attach**: handler pane + textarea cùng chạy → chip nhân đôi; guard editable target + bỏ footer handlers + test paste trong composer (kỳ vọng đúng 1 chip) và paste ngoài composer (1 chip).
- **Steal paste/keys/portal**: guard phải lọc containment DOM (`surfaceRef.contains(target)`), editable sâu (`closest`/`isContentEditable`), modal/popover state; không đăng ký document-level listener → không đụng Files/Macro/search/rename, không attach khi paste/drop trong modal file/session modal/popover.
- **DragLeave flicker**: overlay nhấp nháy khi đi qua child; xử lý counter/relatedTarget; test kéo qua transcript/footer rồi ra ngoài.
- **Layout regression**: thêm wrapper + đổi scope selector overlay có thể làm mất full-height/footer pin đáy hoặc overlay không còn style (selector cũ nested `.chat-footer`); CSS kiểm bằng runtime scroll/rect ở 380/320 + screenshot + overlay bounding box phủ surface.
- **Focus stealing/mount-first/batched**: fence theo Redux epoch (reducer tăng mỗi lần sidebarTab đổi) **và callback đọc `store.getState().ui` trực tiếp** (props chỉ để invalidate sớm; an toàn cả khi React commit bị giữ hoặc pane chưa mount); request one-shot ở cả mount lẫn update; không set lúc mount/restore/auto-open; bridge send không focus; user send intent invalidate khi tab đổi/focus control khác/modal; callback kiểm intent lúc chạy (kể cả sau checkpoint await); test activeElement gồm barrier checkpoint, batch transition + held React commit.
- **Bridge/MCP send**: tách `origin` tham số; bridge không bao giờ refocus kể cả AI Chat đang active.
- **Focus request epoch**: `aiChatFocusRequestEpoch` lưu epoch lúc tạo request; reducer updateUI phải tăng epoch trước khi gắn requestEpoch để tab restore/auto-open không lỡ khớp request cũ.
- **Mixed clipboard**: paste từ transcript có cả ảnh + text → attach ảnh + chèn text vào cuối composer (không đè selection vì ngoài composer không có selection); test số chip + nội dung composer + caret.

## Execution Strategy

- **Trước wave: kiểm model/quota** theo policy (`quoc.py --list-models`, `--ai-usage-stats`/model-router) trước khi spawn worker.
- Phase 3 nhỏ, chạy **sau khi Phase 1 (Track B session) merge** vì cùng file `ai_chat/index.tsx`/`ai_chat.scss`; **song song được với Phase 2** với điều kiện parent **pre-add trước 4 ui field vào `src/reducers/state.ts`/UIConfig** (`agentContextView`, `sidebarTabEpoch`, `aiChatFocusRequest`, `aiChatFocusRequestEpoch`) rồi verify build — sau đó P2 không đụng `state.ts`, P3 không đụng `state.ts` (chỉ `ai_chat/*`, `ai-chat.scss`, `sidepanel/index.js`, `reducers/index.js`), P2 không thêm key P3 nên không chung `vi.js`. Không pre-add thì chạy tuần tự P2 → verify → P3.
- Lane đề xuất: 1 EP/sub solo (thay đổi gọn ~2 file + 1 scss + sidepanel/index.js + reducers state). Verify gate CDP + owner UAT.

## Task List

### T1 — Surface paste/drop + focus request one-shot + user-only send refocus
- Acceptance:
  - Wrapper `.ai-chat-surface` (ref) chỉ bao `.ai-chat` + `.chat-footer`; Modal file/session, Popconfirm, Popover/Dropdown session render **ngoài** surface; CSS `.ai-chat-surface` full-height, footer pin đáy; overlay `.ai-attach-drop-overlay` chuyển sang absolute trong surface (đổi cả 2 selector `.chat-footer .ai-attach-drop-overlay` ở `ai-chat.scss:324,614` → `.ai-chat-surface > .ai-attach-drop-overlay`), giữ `pointer-events:none`, phủ toàn pane.
  - Guard `isPaneEventAllowed(e, kind)`: `surfaceRef.current.contains(e.target)` true + không modal/popover session/file đang mở; paste skip editable (composer tự xử lý qua `onComposerPaste`); drop cho phép textarea composer nhưng vẫn chặn `.CodeMirror`/input khác.
  - `onPanePaste`: guard fail → return không preventDefault; không có file → return; có file → preventDefault + addAttachmentFiles + nếu có text/plain chèn vào cuối composer (mixed paste) + focus composer. Paste trong composer chỉ qua `onComposerPaste` (1 chip; text/selection giữ hành vi cũ).
  - Drag/drop: bỏ handlers khỏi `.chat-footer`; trên surface dùng guard; file-only drag → preventDefault + overlay; text drag bỏ qua; dragleave không flicker (relatedTarget/counter); drop tạo chip + focus composer.
  - Focus request: `ui.aiChatFocusRequest` + `ui.aiChatFocusRequestEpoch` + `ui.sidebarTabEpoch` default 0 trong ui state/UIConfig; reducer `updateUI` tăng `sidebarTabEpoch` mỗi lần `sidebarTab` đổi (cả programmatic/batch); `sidepanel.onChangeTab('AiChat')` set request + requestEpoch = epoch mới. AiChat có `lastConsumedFocusRequest=0` + `pendingFocus:{req,epoch}|null`; consume one-shot ở **cả `componentDidMount` (lazy-mount) lẫn `componentDidUpdate`**; chỉ schedule khi requestEpoch === sidebarTabEpoch hiện tại; callback kiểm pending.req + tab AI Chat + epoch hiện tại === epoch snapshot + không modal/popover → `focusComposerIfAllowed()`. Rời tab/epoch đổi/request mới invalidate. Panel reopen redux reset 0 → không focus.
  - Send refocus + intent: `send(prompt, attachments?, callbackRunId?, opts?:{origin:'user'|'bridge'})`; call sites `:310` bridge `origin:'bridge'`; `:1198` prompt mẫu (không runAgain) `origin:'user'`; `:1431` Enter `origin:'user'`; `:1475` nút gửi `origin:'user'`. User send tạo `sendFocusIntent {id,runSeq,tabEpoch}` synchronous trước mọi await; invalidate khi tab đổi/epoch đổi (componentDidUpdate), `focusin` vào control khác trong lúc pending, modal/popover mở, send/newChat/switch khác. Callback refocus (sau setState clear input kể cả sau checkpoint await) kiểm intent còn khớp tab/epoch/runSeq/mounted/no modal/no pendingFocus khác. Bridge send không bao giờ focus.
  - Không thêm keydown listener mới; Ctrl+A/Delete/Enter/Shift+Enter/IME giữ nguyên; không focus khi `canSendNow()` false/không gửi.
- UX Contract:
  - Surface: AI Chat sidebar hiện hữu (RPA calm/White-first: nền `#fff`, surface `#f6f6f6`, hover `#f0f0f0`, text `#111/#666`; overlay/tokens tái dùng class hiện có trong `ai-chat.scss`; không thêm màu/viền mới).
  - States: paste-from-transcript (chips pending → ready), mixed paste (chips + text appended), drop-over-surface (overlay phủ toàn surface, ẩn ngay khi rời/thả), drag text (không overlay), drop-reject file quá giới hạn (toast hiện hữu), composer focus-visible nhẹ theo baseline, tab ẩn không focus, modal/popover mở → paste/drop vô hiệu.
  - Keyboard: không đổi key handling; user chuyển tab AI Chat lần đầu/gửi xong → composer focus nhận gõ ngay; Esc không liên quan (không modal mới).
  - A11y: overlay `role="status"` giữ nguyên; textarea accessible name hiện hữu; focus visible theo baseline (không outline đen mới).
  - Responsive: 320/380px surface full-height, footer pin đáy, transcript scroll độc lập, không tràn ngang; overlay không che nút gửi khi không drag.
- UX Baseline: 8 item chuẩn owner (`DESIGN_PRINCIPLES.md` Owner UI Baseline + `ui-design/references/owner_ui_contract.md`); viewport 320/380; item 7 native scroll/caret theo theme hiện hữu.
- Skills: `ui-design`, `mobile-responsive`, `flow`
- Visual Ref: N/A — dùng lại style `.chat-footer`/`.ai-attach-drop-overlay` hiện hữu (đổi scope selector sang surface).
- Reproduce: `npm run build` → Chromium fixture (profile tạm, seed redux/config như UAT harness); chạy CDP script mới `cdp-composer-ux-uat.js` ở `D:\pcloud\_file tam\pi-rpa\` (pattern `cdp-rpa-safe-snapshot.js`) với matrix:
  - **M1 mount-first**: panel mở tab Files (AI Chat chưa từng mở) → click tab AI Chat lần đầu → activeElement là textarea (pane mount cùng tick).
  - **M2 revisit**: sang Files rồi quay lại AI Chat → focus lại.
  - **M3 restore**: reload panel với lastSidebarTab=AiChat → KHÔNG tự focus.
  - **M4 auto-open/first-run**: `openAiChatTabOnce`/hash debug → KHÔNG focus.
  - **M5 user send**: Enter/nút gửi → sau callback activeElement là textarea; send rồi đổi tab ngay trước callback → KHÔNG focus.
  - **M6 bridge**: gọi `send_chat` từ bridge khi tab Files và khi tab AI Chat đang focus control khác → focus không đổi.
  - **M7 paste transcript**: synthetic ClipboardEvent (DataTransfer File ảnh) trên `.ai-conversation` → đúng +1 chip, defaultPrevented true, composer focus; text-only paste ngoài composer → không preventDefault, 0 chip; mixed file+text → +1 chip + text append cuối composer.
  - **M8 paste composer**: Ctrl+V/ClipboardEvent trên textarea → +1 chip (không double), text chèn đúng selection cũ.
  - **M9 drop**: synthetic DragEvent file trên `.ai-conversation` và `.chat-footer` → overlay bật đúng, drop +1 chip; text drag → không preventDefault/overlay; dragleave ra ngoài → overlay tắt.
  - **M10 modal/popover**: mở file modal, session rename modal, session popover → paste/drop trên vùng đó bị bỏ qua (0 chip, không preventDefault); đóng modal rồi paste lại mới nhận.
  - **M11 session interop (sau Phase 1)**: switch phiên/newChat/hydrate không kích hoạt lại focus request cũ; rename modal không bị paste/drop xuyên qua; overlay bounding box phủ `.ai-chat-surface`.
  - **M12 regression**: Files keyboard nav/rename, Macro table shortcut/arrow không bị pane bắt phím; ô nhập Ctrl+A/Delete native.
  - **M13 focus fence (request)**: fake/controlled timer, mỗi transition commit riêng: chọn AI Chat (request1, epoch1) → chuyển Files (epoch2) → chọn lại AI Chat (request2, epoch3) trước khi callback1 chạy → callback1 stale, chỉ callback2 focus **một lần**.
  - **M13b batch/unmounted/store-read fence**: (a) chọn AI Chat (request1) rồi **programmatic** đổi sang Files rồi quay lại AI Chat trong cùng batch trước React commit (epoch tăng nhưng request không tăng) → KHÔNG focus; (b) pane AI Chat chưa từng mount (mở panel tab Files) → updateUI programmatic chuyển Files→AI Chat kèm request → mount: chỉ focus nếu requestEpoch === epoch hiện tại; nếu có transition chen sau request trước mount → KHÔNG focus; (c) **held React commit**: chặn React re-render (hoặc test hook chạy callback trước commit), dispatch transition Redux đổi epoch rồi chạy callback timer trước khi props cập nhật → callback đọc store thấy epoch lệch → KHÔNG focus.
  - **M13c send intent (checkpoint barrier)**: dùng barrier giữ `writeCheckpoint` pending: (a) send → **programmatic** chuyển sang Files rồi **programmatic** quay lại AI Chat (không tạo aiChatFocusRequest; epoch tăng) → thả barrier → KHÔNG focus (đo focus do send intent, không có request hợp lệ chen vào); (b) send → user quay lại bằng cách click tab AI Chat (tạo request mới hợp lệ) → thả barrier: send intent cũ bị epoch invalidate, focus (nếu có) đến từ request mới đúng một lần — assert tách riêng nguồn/không double focus; (c) send → chủ động click/focus control khác trong AI Chat (vd nút phiên) → thả barrier → KHÔNG focus; (d) send bình thường → thả barrier → focus.
  - **M14 drop lên textarea**: DragEvent file trực tiếp lên `textarea.chat-input` → đúng +1 chip, overlay bật/tắt đúng (paste composer M8 vẫn đúng 1 chip không double).
  - **M15 nút prompt mẫu**: click nút `ai-example-prompt` (không `runAgain`) → gửi xong focus composer (origin user); nút `runAgain` không gọi send.
  - Lưu ý test: M13 dùng chuỗi **AI Chat → Files → AI Chat** (rc-tabs chỉ gọi onChange khi đổi key khác) với mỗi transition commit riêng; không dùng 'chọn lại cùng tab'.
  - Ghi rõ synthetic event chỉ chứng minh logic handler/activeElement; clipboard OS/drag Explorer thật + IME test ở UAT Brave.
- Verify: Verify Gate UI (build PASS; console sạch; screenshots 380x600 & 320x600 cho: idle, drop overlay, chip, mixed paste, session modal mở); đo overflow ngang 320; CDP matrix M1–M15 (gồm M13/M13b/M13c) PASS; M11 overlay rect khớp surface; regression Files/Macro keyboard PASS.
- Files:
  - `src/containers/sidepanel/components/ai_chat/index.tsx` — handlers `:1007-1058`, render `:1222-1490`, `componentDidUpdate:409-435`, `send():534-609`, bridge register `:310`
  - `src/containers/sidepanel/components/ai_chat/ai-chat.scss` — `:324,614` selector overlay
  - `src/containers/sidepanel/index.js` — `onChangeTab:253-255`
  - `src/reducers/state.ts` — 3 field ui + UIConfig: **parent pre-add trước wave, P3 không sửa file này**
  - `src/reducers/index.js` — `updateUI` tăng `sidebarTabEpoch` khi `sidebarTab` đổi; set `aiChatFocusRequestEpoch` khi request set
  - `D:\pcloud\_file tam\pi-rpa\cdp-composer-ux-uat.js` (test harness ngoài repo)

### T2 — Build 2 browser + regression
- Acceptance: `npm run build` + `npm run build-ff` PASS; `node --test tests/agent-upgrade/*.test.cjs tests/fresh-storage/*.test.cjs` PASS (không vỡ test phase trước); `node scripts/i18n-audit.js` PASS; `git diff --check` sạch; `uat/` không đụng.
- Verify: các lệnh trên trong repo root.
- Files: (không thêm ngoài T1; sửa lỗi hồi quy nếu có).

## Checkpoints

- Sau T1: build PASS + CDP matrix M1–M15 PASS + screenshot 380/320 + regression phím Files/Macro.
- Trước DONE: T2 + owner UAT Brave (bao gồm clipboard/Explorer/IME thật).

## External Review Brief

### Reviewer cần phán
- Surface wrapper + guard containment/editable/modal/popover có chặn đúng portal (Modal/Popconfirm/Popover session/file) và không double-attach? Mixed clipboard/paste text-only semantics có hợp lý và test chứng minh?
- Drag leave/flicker, text drag ignore, overlay CSS selector đổi scope đủ 2 chỗ, overlay không chặn control khi ẩn, footer pin đáy + full-height + 320px.
- Focus request counter one-shot ở cả mount lần đầu (antd lazy-mount) lẫn update; restore/auto-open không focus; reopen panel reset; session switch/newChat/hydrate không kích hoạt lại; bridge send không bao giờ focus; user send kiểm điều kiện tại callback (tab/modal/runSeq) có race gì không.
- Verify matrix M1–M12 có thực sự chạy được bằng CDP/synthetic event và đủ chặn regression; có ghi rõ giới hạn synthetic vs UAT Brave thật (clipboard/Explorer/IME).
### Reviewer nên đọc trước
- Spec này; `ai_chat/index.tsx` (các vùng line nêu trên); `attachments.ts:1-60, 200-290`; `ai-chat.scss:300-340,590-630`; `sidepanel/index.js:240-300, 940-1030`; `node_modules/rc-motion/lib/CSSMotion.js:79` (lazy mount); `components/files/index.js:273-305`; `components/macro/macro_table.js:106-140`; Phase 1 spec (`SPEC-2026-12-20-rpa-agent-file-tools-trash-va-phien-chat.md`) phần session UI/modal cho interop.
### Reviewer không cần phán
- Phase 1 session logic (chỉ interop modal/focus), Phase 2 AGENTS/skills; global typing (đã loại); pixel-level styling.

## Giới hạn đã biết

- Pane paste chỉ nhận khi focus/event target nằm trong surface DOM; focus ở tab bar/ngoài pane thì Ctrl+V không bubble vào pane. UAT cần click/focus một control/vùng focusable trong pane trước khi dán.
- Synthetic `ClipboardEvent`/`DragEvent` chỉ chứng minh handler/activeElement logic; clipboard OS, kéo file từ Explorer thật và gõ IME tiếng Việt chỉ chứng minh bằng UAT Brave thật.

## User Test

| Hành động | Kết quả kỳ vọng | Chuẩn nhìn |
|---|---|---|
| Mở panel lần đầu (tab restore AI Chat), không click gì | Ô nhập không tự focus cướp chỗ | Gõ thử phím không vào composer cho tới khi click |
| Click sang tab AI Chat từ tab khác (kể cả lần đầu mở AI Chat sau khi mở panel) | Con trỏ nằm sẵn trong ô nhập, gõ được ngay | Không cần click thêm vào ô nhập |
| Gửi 1 tin bằng nút gửi hoặc Enter | Gửi xong ô nhập trống và focus sẵn để gõ tiếp | Gõ tiếp tin mới ngay không cần click |
| Đang focus một nút trong transcript (hoặc ô nhập), copy ảnh, bấm Ctrl+V | Ảnh hiện thành chip đính kèm trong composer; focus vào ô nhập | Chip ảnh xuất hiện 1 lần (không bị 2 chip); gửi được |
| Copy 1 ảnh + 1 đoạn text, focus vùng transcript, Ctrl+V | Ảnh thành chip, đoạn text vào cuối ô nhập | Cả hai đều xuất hiện đúng một lần; caret cuối ô nhập |
| Kéo 1 file từ Explorer thả vào giữa vùng chat | Overlay hiện phủ vùng chat; thả ra file thành chip | Chip file xuất hiện đúng 1 lần; overlay tắt sau khi thả |
| Kéo 1 file qua lại giữa transcript và composer rồi ra ngoài không thả | Overlay không nhấp nháy/không kẹt; thả ra ngoài không tạo chip | Không còn overlay khi ra ngoài |
| Mở modal xem file/session rename/popover phiên rồi Ctrl+V hoặc kéo file vào đó | Không tạo chip, không nhận paste/drop; modal hoạt động bình thường | Số chip không đổi |
| Đang focus ô nhập, thử gõ tiếng Việt (Telex/VNI), Ctrl+A / Delete, Enter/Shift+Enter | Hoạt động như textarea chuẩn | Không bị cướp phím, không nhân đôi ký tự |
| Sang tab Files/Macro, dùng phím điều hướng/đổi tên/arrow trong editor macro | Hoạt động như trước, không bị composer bắt phím | Không có ô chat nào tự focus khi đang ở Files/Macro |
| Đóng/mở lại panel với tab AI Chat được khôi phục | Không tự focus ô nhập khi vừa mở panel | Gõ thử phím không vào composer cho tới khi click/chuyển tab |

5 câu Y/N (UI):
1. Ở 320px/380px pane chat + footer có vừa, không tràn ngang/cắt nút không?
2. Gõ sau khi chuyển tab/gửi có vào ngay composer bằng keyboard không?
3. Focus state ô nhập có nhìn thấy theo style hiện hữu, không ring đen không?
4. Trạng thái kéo-thả/có chip/lỗi file quá giới hạn có rõ chuyện gì và phục hồi được không?
5. Visual language khớp AI Chat hiện tại (overlay/chip không thêm màu/viền lạ) không?

## Completion Gates

- [ ] Build Chrome + Firefox PASS; regression tests phase trước PASS; i18n audit PASS; `git diff --check` sạch.
- [ ] Gate UI: CDP matrix M1–M15 (gồm M13 request fence AI→Files→AI, M13b batch/unmounted/store-read held-commit fence, M13c send intent barrier checkpoint programmatic return + user return + focus control khác) PASS + screenshots 380/320 + console sạch + overflow check.
- [ ] Regression: Files/Macro keyboard không bị ảnh hưởng; Ctrl+A/Delete/IME preserved (UAT).
- [ ] Fresh read-only review (UI/flows + test lens) PASS hoặc finding đã xử lý.
- [ ] Owner UAT Brave thật (bảng User Test, gồm clipboard/Explorer/IME thật).
