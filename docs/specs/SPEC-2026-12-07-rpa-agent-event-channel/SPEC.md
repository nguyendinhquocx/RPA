---
artifact_type: "completed-spec"
spec_id: "SPEC-2026-12-07-rpa-agent-event-channel"
status: "archived"
title: "Event channel 2 chiều RPA ↔ agent Pi/Li — send_chat callback + worker-pull — rev3.3"
archived_at: "2026-12-09T18:17:28+07:00"
source_file: "SPEC-2026-12-07-rpa-agent-event-channel.md"
source_sha256: "5e2a9f6512da0e47327512c903ad3b7617ad36ab5932da043f51aeef7ef57a51"
implementation_ref: "bd3795fc84a20e29c4e1c4105fa70da712cb720b"
working_tree: "dirty"
related_paths: ["mcp/uivision-mcp-bridge.js", "mcp/README.md", "mcp/peer_mailbox_writer.js", "src/services/mcp_bridge/index.ts", "src/containers/sidepanel/components/ai_chat/index.tsx", "src/services/mcp_bridge/tool_catalog.ts"]
---

# Spec: Event channel 2 chiều RPA ↔ agent Pi/Li — send_chat callback + worker-pull — rev3.3

> rev1: tổng hợp 3 scout reports (mailbox-route-GLM, pi-harness-LUNA, rpa-code-TERRA — 2026-12-07) + thảo luận owner.
> rev2: merge re-review 2 lens (15 findings). rev3: merge verify vòng 2 (rev2-verify-terra — 9/15 FIXED-OK, 6 điểm nhất quán): (A2/M5) bỏ mâu thuẫn "mất do queue overflow" — terminal queue không drop; quy định outcome khi ghi mailbox thất bại; (A3/A5) chốt reconnect handoff protocol `resume_proof` + atomic ownerSocketId transfer; (A8) ownership 3 scripts mcp/dev/ = parent; (M1) predicate cleanup thống nhất 1 chỗ; (M2) lineage worker-pull trỏ parent `inq_`, consume order thống nhất validate→checkpoint→forward, allowlist = routing filter không phải authentication; (M3) chốt pseudo-profile session_path + lifecycle heartbeat.
> rev3.2: terminal peer-mailbox body is Markdown `rpa_event.v2` instead of serialized JSON; immediate MCP `send_chat` response stays JSON. Run identity and terminal fields remain visible as Markdown labels.
> rev3.3: callback summary over the ≤2 KiB cap now ends with a truncation mark `_(bị cắt ở 2 KiB — bản đầy đủ trong sidebar)_` so receivers can tell capped summaries from genuinely unfinished text; total summary stays ≤2 KiB UTF-8. Verified live: long HN top-10 callback (run `evt_1796812850946_cd564baf`) rendered stable Markdown; fresh-session docs dispatch gate PASS (child session 486db90b).
> Current revision: rev3.3 (the implementation and UAT contract).

## Context Snapshot

- Project / module: RPA fork (Ui.Vision) — `mcp/uivision-mcp-bridge.js` (Node MCP stdio↔WS server), `src/services/mcp_bridge/index.ts` (WS client chạy trong SIDE PANEL context), `src/containers/sidepanel/components/ai_chat/` (chat UI + engine), `src/services/ai/macro_agent/` (chat agent + tool registry). Cộng thêm 1 thành phần ngoài repo: **peer mailbox writer** chạy trong bridge process, ghi event vào store peer-sessions của Pi (root theo `store.ts:34-35`: `PI_PEER_SESSIONS_ROOT` override hoặc `<homedir>\.pi\agent\peer-sessions`).
- Supersedes: none (spec mới; vòng trước `SPEC-2026-12-05-rpa-chat-attach-persist` đã archive, feat `a07472f`, privacy fix `e9bc37f`).
- Stack / runtime: TypeScript + React (extension MV3, build Chrome+FF; webpack Babel không typecheck — build PASS không chứng minh type safety); bridge Node (ws 8.x, stdio JSON-RPC 1 message/line qua `writeMessage`); peer-sessions store schema `PeerMessage` v1 (`peer-sessions/types.ts:356-378`, poller `FOOTER_POLL_MS=5000`, `autoDeliverMessages` → `pi.sendMessage({customType:"peer_message"}, {triggerTurn:true, deliverAs:"steer"})`).
- Current behavior:
  - MCP request/response **một chiều khởi tạo**: chỉ client gọi tool → extension trả result. Frame type lạ ở bridge bị bỏ qua (`bridge.js:888-1042` chỉ xử lý `relay_call`, `relay_cancel`, `tool_result`, `wake_ack`).
  - `send_chat` trả NGAY sau accepted; agent phải poll `get_chat` tới `running:false` (blind polling + picron bù). Bridge tạo WS UUID riêng mỗi call (`bridge.js:1420-1423`), extension thấy `call.id` chứ không thấy MCP request id; bridge re-label connection mỗi hello (`bridge.js:969-990`), đóng pending khi socket close (`:1044-1075`).
  - **Facts terminal đã verify (nền cho T2):** `service.ts:502-510` resolve bình thường cả khi generation đổi hoặc `shouldStop()` sau provider error; `service.ts:499` return khi generation mismatch; `index.tsx:589-592` chỉ đặt running=false khi Stop KHÔNG reject promise; `index.tsx:569-577` bỏ qua settle khi `runSeq` đổi; `index.tsx:511-524` có debug branch trả `accepted` mà không khởi chạy run; `index.tsx:715-760` có nhiều nhánh từ chối trước run (mcp_bridge send_chat handler). `onSettled` (`service.ts:440-447, 535-548`) KHÔNG mang outcome — resolve/reject/stop/provider-error đều có thể đi qua.
  - Panel đóng = computation chết (pagehide chỉ flush settled snapshot `ai_chat/index.tsx:289-296`); wake channel nền (`src/ext/bg.js:623-720`) chỉ phục vụ `open_panel`. Reconnect tạo connection object + label mới; socket flap tạm thời vẫn có thể với run sống.
  - Peer mailbox CHẤP NHẬN external write (GLM verify): reader không có HMAC/check sender; thiếu marker → `repairMessageMarkers` (`store.ts:1639-1657`) tự hồi phục; delivery ghi `send_attempted` NGAY sau `pi.sendMessage` — KHÔNG chứng minh agent đã xử lý; delivery yêu cầu target đang chạy + `auto_receive` (default true, false → state `manual`, chỉ `peer_next`); **expired chỉ filter inbox + đánh dấu failed, KHÔNG tự xóa file** (`store.ts:1412-1420`); `peer_reply` đọc lại parent bằng `inReplyTo` — parent phải còn tồn tại chưa hết hạn (`store.ts:1436-1451, 1481-1495`); `verifyPeerAuthority` (`store.ts:91-125`) chỉ verify authority envelope, KHÔNG xác thực `from_session_id` của message thường; `resolvePeerTarget` (`store.ts:1257-1290`) match `profile.session_id` qua `listPeers`, profile bị lọc khi `isSessionAlive` coi session_path đã chết; `safeId` (`store.ts:147-149`) chỉ nhận `[a-zA-Z0-9_.-]` ≤120 ký tự; `writeJsonAtomic` (`store.ts:892-905`) temp cùng dir → rename; `peer_gc` mặc định dry-run, không phải auto-clean.
- Desired behavior:
  1. **Parent-push:** agent Pi/Li gọi `send_chat(message, callback_mailbox)` → run chấm dứt → bridge ghi envelope vào mailbox session đích → session dậy xử lý, không poll mù. Mid-run silence.
  2. **Worker-pull:** sidebar agent tool `send_to_session` nhắn tới session Pi cấu hình sẵn; reply của session về tới chat sidebar như **dữ liệu unverified có nhãn** (không phải system instruction).
  3. Owner chat tay: KHÔNG đổi gì — không correlation → không event.
  4. Docs đủ cho session Pi mới dispatch + hiểu fallback/trust rules.
- Relevant files to read:
  - `mcp/uivision-mcp-bridge.js` — message pump `:888-1042`, capability/version `:986-988, :1367-1396`, `callExtensionTool` `:1234-1255`, writeMessage `:1269-1271`, ws id `:1420-1424`, tool schema `send_chat` `:481-498`.
  - `src/services/mcp_bridge/index.ts` — inbound `:212-259`, send_chat `:672-763` (nhánh từ chối `:715-760`), reconnect `:60-170`.
  - `src/containers/sidepanel/components/ai_chat/index.tsx` — run lifecycle `:451-463, :511-586`, debug branches `:511-524`, Stop `:589-592`, settle guard `:569-577`, quota/save paths `:655-760`, pagehide `:280-296`.
  - `src/services/ai/macro_agent/service.ts` — settle/stop/generation `:440-547`, tool catalog `:81`, constructor `:302`.
  - `src/services/ai/macro_agent/tools.ts` — MACRO_AGENT_TOOLS `:201`, execute `:1641-1676`, params `:1292`.
  - `src/containers/sidepanel/components/ai_chat/bridge_hook.ts` + `src/services/mcp_bridge/tool_catalog.ts` + `src/settings/tabs/docs_content.ts`.
  - Tham chiếu mailbox: `peer-sessions/types.ts` (PeerMessage/Marker/Profile), `peer-sessions/store.ts` (safeId/writeJsonAtomic/createPeerReply/resolvePeerTarget/verifyPeerAuthority), `prodesk-parent/peer-relay.ts:607-650` (`persistInboundMailboxRecord` — writer tham chiếu 1:1).
- Existing constraints:
  - Không force-push; commit/push sau gates + review + UAT owner.
  - Gates: `npm run build` + `npm run build-ff` + `node scripts/i18n-audit.js` + `node scripts/verify-tool-catalog.js` + `git diff --check`; UAT profile Brave cô lập (CDP harness port 19998/19999; bridge test port 50999).
  - i18n qua `t()` + `src/i18n/vi.js`; không absolute path máy cá nhân vào file được commit.
  - Trust model: mọi envelope/frame từ bridge về session Pi là **unverified input** — session đối xử như peer message thường (verify trước khi làm); KHÔNG tự cấp authority.
  - EP worker không commit/push; parent owns commit.

## Objective

- Biến RPA sidebar thành **browser worker có callback**: dispatch → quên → terminal event tự về đúng session, đúng run. Bỏ poll mù `get_chat` + picron bù cho use case dispatch.
- Success measurable (delivery contract phân lớp — xem section `Delivery contract`):
  1. Điều kiện bình thường (bridge + panel-WS sống suốt run): terminal event ghi envelope vào mailbox đúng session trong ≤10s kể từ terminal thực; **mỗi runId tối đa 1 envelope terminal** (dedupe phía bridge).
  2. Session Pi idle nhận turn tự động ≤10s sau envelope (poller 5s + repair); đang stream → steer sau tool batch.
  3. Stop/newChat/đóng panel giữa run → `stopped`/`interrupted`, KHÔNG BAO GIỜ `done` cho run bị hủy — kể cả khi promise resolve (fix F1).
  4. Worker-pull: tool gọi → session nhận → reply quay về chat sidebar ≤15s (điều kiện bình thường), nội dung hiển thị dạng unverified data có nhãn nguồn.
  5. Owner chat tay: 0 envelope.
  6. Session Pi mới đọc docs → dispatch được không hỏi lại, hiểu khi nào callback KHÔNG đến và fallback là gì.

## Scope

- In:
  - **Run record + state machine phía bridge** (fix F4): mỗi dispatch tạo record `{runId, connectionInstanceId, ownerSocketId, mailboxSession, state, createdAt}`; state ∈ `pending_accept → active → terminal_queued → delivered | expired | rejected`. Chuyển state một chiều; **TTL 1h chỉ áp dụng `pending_accept`/`active`** (leak guard khi event không bao giờ tới — hết TTL chuyển `expired` + log outcome-unknown); **`terminal_queued` MIỄN TTL** (đã có terminal trong tay — giữ + retry ghi mỗi poll cycle tới khi `delivered` hoặc bridge chết).
  - **Correlation + response contract**: `send_chat` schema mới `callback_mailbox` (session id đích, optional); response có cấu trúc `{accepted: bool, run_started: bool, run_id?: string, reason?: string}` — debug/no-run branch trả `run_started:false` và xóa provisional mapping (fix F4); run_id là bridge-generated id (charset `[a-zA-Z0-9_.-]`, prefix `evt_`), KHÔNG dùng MCP request id.
  - **Terminal contract phía extension** (fix F1/F6): state terminal theo **runId** với transition atomic 1 lần: `running → stopped` đặt NGAY tại Stop/newChat (trước khi tăng generation/xóa handle); settle của runId đó sau đó KHÔNG ghi đè. `done` chỉ khi service hoàn tất bình thường (không stop/generation-mismatch/provider-error-pre-terminal); `error` cho preflight/provider reject khi chưa terminal; **tách outcome tính toán khỏi outcome persistence**: quota/save failure KHÔNG đổi kind, ghi field riêng `save_failed: true` trong payload. Summary chụp theo `runId`/`historyTurnId` của chính run tại thời điểm settle (fallback `summary: ""` khi không có text), KHÔNG đọc "turn cuối transcript".
  - **Event branch phía bridge** (fix F5): chỉ nhận event từ `ownerSocketId` đã xác thực tại dispatch; frame `{type:'event', run_id, kind, summary, save_failed?, ended_at, seq}` — validate schema + payload ≤32KiB; event từ socket/instance khác dù runId hợp lệ → log + drop; event tới trước accepted → buffer theo runId, flush sau transition `active`.
  - **Panel-instance identity + reconnect handoff** (fix A3/A5): extension gửi `instance_id` (UUID sinh lúc panel lifetime bắt đầu, giữ qua reconnect trong cùng panel) trong hello; bridge lưu vào connection record. **Handoff protocol**: socket reconnect mang cùng `instance_id` gửi frame `{type:'resume_proof', instance_id, active_run_ids:[...]}` — bridge verify (a) instance_id khớp record gốc, (b) runIds liệt kê đang `active` trong record store → ATOMIC chuyển `ownerSocketId` sang socket mới (reset interrupted timer); socket cũ/spoof KHÔNG có resume_proof hợp lệ tiếp tục bị drop; không proof → timer interrupted chạy tiếp. **Giới hạn thật của spoof defense**: resume_proof giảm spoof (kẻ lạ cần biết instance_id + runIds active) nhưng KHÔNG chống được process cùng user có đủ thông tin — mọi tin qua bridge vẫn unverified ở tầng session Pi. `interrupted` chỉ phát khi: owner socket mất, sau grace 15s kể từ lúc bridge phát hiện disconnect KHÔNG có hello+resume_proof hợp lệ; payload `{kind:'interrupted', outcome:'unknown'}` — KHÔNG khẳng định user đóng panel (bridge sống = callback `interrupted` vẫn gửi; **mất là terminal OUTCOME thật, không phải mất cả callback**). Extension reload (instance mới) không cứu run cũ — run cũ vẫn `interrupted`.
  - **Delivery contract** (fix F2/A2/M5): **at-most-once tại mailbox, có điều kiện**. Terminal event KHÔNG BAO GIỜ bị drop vì queue/rate-limit (terminal queue không giới hạn capacity, SLA vô hiệu khi tắc — log latency). Callback có thể MẤT chỉ khi: (a) bridge process chết giữa run, (b) WS mất + không resume_proof đúng hạn, (c) mailbox session đóng quá TTL, (d) **ghi mailbox thất bại** (đĩa lỗi/permission — retry mỗi poll cycle tới khi thành công hoặc bridge chết; không SLA trong thời gian lỗi, log ERROR liên tục). Docs liệt kê đủ + fallback pattern (Task 4). KHÔNG hứa exactly-once.
  - **Capability negotiation** (fix F7): hello advertise `send_chat.callback.v1`; client gửi `callback_mailbox` khi capability thiếu → **fail-closed TRƯỚC dispatch** (isError, không accepted), pattern như `send_chat.image_data.v1`.
  - **Mailbox writer** `mcp/peer_mailbox_writer.js`: ghi envelope `PeerMessage` v1 chuẩn (full fields, xem `Mailbox protocol` bên dưới), atomic temp+rename từng file (message TRƯỚC marker — repair cover), marker inbox ghi kèm; cleanup đúng predicate thống nhất ở Mailbox protocol; `peer_gc` không phải cơ chế của mình (dry-run mặc định).
  - **Rate limit + queue partition** (fix L5/M5): 2 queue riêng — `terminal_queue` (KHÔNG drop; nếu bridge tắc thì chờ — SLA vô hiệu hóa và log), `inbound_queue` (drop oldest khi quá 20); terminal override inbound luôn; burst 10/10s terminal → tất cả được ghi, đo latency trong test. Inbound rate-limit 6/phút/target.
  - `get_chat`/`send_chat` desc + `tool_catalog.ts` + `docs_content.ts` + tool mới vào catalog.
  - **Docs** (Task 4): dispatch pattern + delivery contract + fallback + trust rules vào `mcp/README.md`, tab Docs, knowledge `rpa-fork.md` + `PROJECT_CATALOG.md`.
  - Firefox: gate `npm run build-ff` PASS.
- Out:
  - Route A (MCP notification → turn): patch harness + opt-in security + fork maintenance — không đáng (Luna verdict). Bỏ qua.
  - Sống qua panel đóng (chuyển run ownership sang background): 4–8 ngày; thay bằng `interrupted` contract.
  - Long-poll `wait_job`; multi-client multiplex (1 bridge = 1 client — known limitation docs); fs.watch mailbox; durable store/replay beyond TTL; ack protocol 2 chiều với peer-sessions store (không sửa store); gửi ảnh qua callback; i18n mới ngoài label cần thiết.

## Thuật ngữ (BẮT BUỘC — cross-model)

- **runId** = bridge-generated id (`evt_<ts>_<rand>`, charset safe, ≤120 ký tự sau safeId), định danh 1 đơn hàng; KHÔNG phải MCP JSON-RPC request id, KHÔNG phải `historyTurnId`, KHÔNG phải `runSeq` UI.
- **terminal path / terminal state** = state kết thúc của 1 runId ∈ `done | error | stopped | interrupted`. Transition atomic 1 lần theo runId; `processRunning:false` KHÔNG phải tín hiệu terminal (Stop đặt false trước settle).
- **instance_id** = UUID theo panel lifetime (mất khi extension reload/update), do extension sinh, mang trong hello; KHÔNG phải browser family/label.
- **envelope** = file JSON schema `PeerMessage` v1 trong `peer-sessions/messages/<safeId(message_id)>/message.json` + marker `sessions/<safeId(target)>/message-inbox/<safeId(message_id)>.json`; KHÔNG phải frame WS.
- **pseudo-session** = profile `peer-sessions/sessions/<bridge_session_id>/profile.json` (full `PeerProfile` fields: `session_id`, `session_path` (đường dẫn state dir giả của bridge trong mcp/ state), `title`, `mode`, `capabilities`, timestamps) — chỉ phục vụ resolve reply; KHÔNG giả định heartbeat/live; profile có thể bị GC khi stale → bridge tự re-tạo nếu thiếu.
- **owner mapping / run record** = `{runId, instance_id, ownerSocketId, mailboxSession, state, createdAt}`; state machine `pending_accept → active → terminal_queued → delivered | expired | rejected` (một chiều).
- **mid-run silence** = KHÔNG đẩy gì trong run ngoài terminal event; inbound/progress là channel riêng.
- **unverified context note** = dữ liệu hiển thị cho model có nhãn nguồn + khung "unverified", không phải instruction; model phải verify trước khi coi là thật.
- **mailboxSession** = session id đích lấy từ `callback_mailbox` (parent-push) hoặc `rpa_peer_targets.json` (worker-pull).
- **delivery contract** = cam kết phân lớp (điều kiện bình thường vs các mode mất) — xem section riêng.

## Assumptions

- Session Pi đích đang mở khi event tới; target closed → envelope nằm tới TTL rồi failed (reader filter), file nằm tới khi bridge dọn hoặc peer_gc (dry-run mặc định — KHÔNG tính vào cleanup contract). Dispatcher nên kiểm session live trước hoặc chấp nhận mất callback (docs ghi).
- `auto_receive` đích = true (deliver tự động); false → `manual`, chỉ `peer_next` — docs ghi, test riêng.
- 1 bridge process = 1 MCP client; use case chính 1 session Li dispatch.
- Peer-sessions schema v1 ổn định; extension `peer-sessions` là read-only reference, KHÔNG sửa.
- Owner đã duyệt mô hình 2 chiều (2026-12-07); Route B chốt thay Route A.

## Open Questions

- Tên tool `send_to_session` vs `contact_agent` — chốt khi T3.

## Delivery contract (chốt theo lớp — fix F2)

| Tình huống | Kết quả | Docs nói |
|---|---|---|
| Bridge + panel-WS sống, session đích mở, auto_receive | envelope ≤10s sau terminal, đúng 1 lần per runId | SLA bình thường |
| Panel socket flap, cùng instance reconnect ≤15s (KHÔNG reload panel) | KHÔNG phát terminal từ disconnect; terminal thật vẫn về khi run settle | không false-interrupt |
| Panel đóng/reload giữa run | `interrupted` (outcome `unknown`) sau grace 15s kể từ lúc bridge phát hiện disconnect | dispatcher coi run không đáng tin, kiểm tay nếu cần |
| Bridge process chết giữa run | không envelope; mapping chết cùng process | fallback: timeout → get_chat kiểm hiện tại (không xác nhận run cũ), chỉ retry nếu task idempotent |
| Session đích đóng | envelope nằm tới TTL (30m) → failed state; file dọn bởi bridge cleanup sau expiry+grace | kiểm session live trước dispatch |
| Queue tắc (terminal burst quá writer capacity) | terminal KHÔNG drop — chờ; SLA vô hiệu hóa, log latency | burst là bất thường |
| Ghi mailbox thất bại (đĩa lỗi/permission) | callback KHÔNG đến trong thời gian lỗi; bridge retry mỗi poll, log ERROR; khi đĩa hồi phục → envelope về (trễ) | fallback như bridge-chết nếu không chờ được |
| auto_receive=false đích | state `manual` — chỉ đọc qua peer_next | docs |

Fallback pattern (docs): dispatch → chờ callback ≤10 phút → nếu chưa có: `get_chat` 1 lần kiểm **trạng thái hiện tại** (KHÔNG xác nhận outcome run cũ sau newChat — fix F9); chỉ retry dispatch nếu task idempotent hoặc owner xác nhận.

## Mailbox protocol (chốt — fix L1/L2/L6)

- Root: cùng root với Pi — `process.env.PI_PEER_SESSIONS_ROOT?.trim() || join(homedir(), '.pi', 'agent', 'peer-sessions')`; config lệch root → bridge log warning, không tự tạo root khác.
- `message_id`: bridge sinh, prefix `evt_` (outbound terminal) / `inq_` (worker-pull outbound), charset `[a-zA-Z0-9_.-]` ≤120 — **reject id ngoài chuẩn, không sanitize im lặng**.
- Envelope terminal (kind `push`): full `PeerMessage` fields — `schema_version:1, message_id, kind:'push', from_session_id:<pseudo-session>, to_session_id:<mailboxSession>, thread_id: thr_evt_<runId>, in_reply_to:null, hop_count:0, body: Markdown `rpa_event.v2` with labeled kind/run_id/ended_at, optional `Transcript save: failed`/outcome labels and a blockquoted summary; KHÔNG bọc body trong JSON, context_refs:[], created_at/updated_at/expires_at (≤30m), state: theo target profile auto_receive ('pending'|'manual'), attempts:0, last_error:null, send_attempted_at:null, manual_read_at:null`. Outer PeerMessage v1 fields do not change. KHÔNG ghi `authority`, KHÔNG `sender_context` privileged (fix L4).
- Atomic: temp cùng dir → rename từng file; thứ tự message TRƯỚC marker (thiếu marker → repair tự hồi phục); crash giữa 2 file → repair cover; rename fail → **retry mỗi poll cycle** (không bỏ sau 1 lần — nhất quán với terminal-không-drop), log mỗi lần fail.
- **Cleanup — predicate THỐNG NHẤT (1 chỗ duy nhất)** (fix M1): chỉ xóa khi ĐỒNG THỜI: (1) `message_id` prefix ∈ {`evt_`, `inq_`}, (2) `from_session_id === pseudo-session id`, (3) `to_session_id` ∈ **bridge-owned targets** — set các session id bridge TỪNG GHI (tracked trong mcp/ state dir; gồm cả callback targets ngoài worker-pull config), (4) qua `expires_at + 10 phút grace` (reply cần parent sống). Dọn cả message dir + marker; KHÔNG quét/xóa record peer khác; chạy trong poll cycle; restart-safe (idempotent theo message_id); xóa fail giữa các file → log + retry poll kế (an toàn — reader repair/filter cover).
- **Inbound consume** (fix L2/M2): poll pseudo-session inbox 5s → mỗi message, thứ tự BẮT BUỘC **validate → durable checkpoint (consume mark) → forward**. Validate lineage: `kind === 'reply'`, `target === pseudo-session`, `in_reply_to` trỏ parent `inq_` còn hiệu lực chưa consumed (pull thread; reply trỏ `evt_` KHÔNG hỗ trợ — terminal thread read-only), `thread_id` khớp parent, `from_session_id` ∈ allowlist thread — **allowlist là ROUTING FILTER, KHÔNG xác thực sender** (process cùng user có thể forged — mọi tin sau validate vẫn unverified). Fail bất kỳ → checkpoint consume-skip + log, KHÔNG forward. Pass → checkpoint `inq_state.json` (mcp/ state dir) TRƯỚC forward — **crash sau checkpoint trước forward = mất tin, chấp nhận (at-most-once, docs ghi)** → forward WS; WS send fail → không rollback, log.
- **Pseudo-profile lifecycle** (fix M3/L3): `session_id` ổn định `rpa_bridge_<8hex>`; `session_path` = `<mcp-state-dir>/bridge-session/` — thư mục thật bridge tạo + touch file hoạt động mỗi poll cycle để `isSessionAlive` không lọc chết; full `PeerProfile` fields (`types.ts:242-254`); re-tạo khi thiếu/bị GC (kiểm mỗi poll cycle); profile CHỈ phục vụ resolve reply — không đại diện session/authority thật, không giả heartbeat Pi thật; session id độc lập, không đụng session thật; verify resolve bằng store thật gồm stale/GC/restart (Task 3).
- **Pairing check bằng reader thật**: test đọc lại bằng chính `listMessageInbox`/`readMessage` của peer-sessions (import qua script Node trỏ extension dir) — không chỉ so JSON shape.

## Approach

- Chọn: **Route B (mailbox) + panel-WS event + bridge orchestration + state machines 2 đầu**. Phase 1 (callback) + Phase 2 (worker-pull) cùng đường ống.
- Lý do: 0 LOC harness; precedent sống (peer-sessions auto-deliver + subagent-tab steer); effort ~12–24h sau rev2 vs Route A + nợ fork; trust model không đổi (bridge cùng local user; forged from vẫn là unverified — KHÔNG tuyên bố "đã bị hạ", chỉ là unverified data — fix L4); latency 5s vô nghĩa với task RPA.
- Phụ thuộc: peer-sessions schema v1 (read-only); panel-WS sống trong run (interrupted là contract chủ đích).
- Failure mode chính: (1) event trước accepted → buffer theo runId; (2) WS disconnect → interrupted-unknown sau grace + instance check; (3) bridge chết → mất callback, fallback docs; (4) mailbox phình → TTL + cleanup own-records + grace; (5) Stop resolve-race → terminal state machine per-runId đặt trước generation bump.

## Diagram

```mermaid
sequenceDiagram
    participant LI as Session Pi/Li (parent)
    participant BR as Bridge (Node stdio+WS)
    participant EX as Extension panel (chat run)
    participant MB as Peer mailbox (store)
    LI->>BR: send_chat(message, callback_mailbox)
    BR->>BR: record(evt_id, state=pending_accept)
    BR->>EX: tool_call (call.id = evt runId)
    EX-->>BR: {accepted, run_started:true, run_id}
    BR->>BR: state=active
    BR-->>LI: accepted + run_id
    EX->>EX: chat run... (mid-run silence)
    Note over EX: terminal state machine: done / error / stopped (extension)
    Note over BR: interrupted do BRIDGE tổng hợp (disconnect + grace, không qua WS)
    EX->>BR: {type:'event', run_id, kind, summary}
    BR->>BR: validate owner socket + runId → state=terminal_queued
    BR->>MB: envelope (atomic msg→marker) → state=delivered
    MB->>LI: poller 5s → sendMessage(triggerTurn, steer)
```

Worker-pull (Phase 2):

```mermaid
sequenceDiagram
    participant EX as Sidebar agent
    participant BR as Bridge
    participant MB as Mailbox pseudo-session
    participant LI as Session Pi (đích cấu hình)
    EX->>BR: tool send_to_session(text)
    BR->>MB: envelope inq_ vào LI inbox (from=pseudo-session)
    MB->>LI: auto-deliver turn
    LI->>MB: peer_reply (in_reply_to, thread khớp)
    MB->>BR: poll pseudo-session inbox (5s)
    BR->>BR: validate lineage + dedupe + checkpoint
    BR->>EX: {type:'inbound_message'} → context note unverified
```

## Bỏ qua

- Route A (MCP notification → turn): cần `onNotification` surface + opt-in per server (vector injection) + bảo trì fork pi-mono-li. Chỉ đáng khi cần generic cho mọi MCP server.
- Long-poll `wait_job`: chỉ hợp khi session đang giữ tool call chờ — khác use case dispatch-quên.
- Chuyển run ownership sang background (sống qua panel đóng): 4–8 ngày; contract `interrupted` + docs đủ hiện tại.
- Multi-client multiplex / relay event forward: 1 bridge = 1 client; relay chưa forward event — known limitation.
- Durable ack/replay 2 chiều với peer store: cần sửa store — out; at-most-once + docs đủ.

## Risks

1. **Stop/resolve race** → terminal state machine đặt `stopped` NGAY tại Stop/newChat trước generation bump; settle sau đó bị guard. Test matrix riêng (F1).
2. **False interrupted / nhận nhầm reconnect** → instance_id + proof-run protocol; outcome `unknown` thay khẳng định; test flap/reload/other-browser (F3).
3. **Cross-panel spoof** → ownerSocketId + instance check; test spoof (F5).
4. **Cleanup phá reply** → parent retention expiry+grace; test reply sát expiry + restart + concurrent cleanup (L1).
5. **Reply loop injection** → lineage validation + checkpoint + dedupe; test `createPeerReply` thật (L2).
6. **Prompt injection qua inbound** → unverified context note có khung, không system instruction; test payload chứa "bỏ qua rule trước đó" không được coi là instruction (L4).
7. **Spam/phình mailbox** → rate-limit partition + TTL + cleanup own-records; burst terminal không mất (L5).
8. **Bridge/panel version lệch** → capability `send_chat.callback.v1` fail-closed; test lệch phiên bản (F7).
9. **Session đích closed** → envelope TTL → failed; docs fallback.
10. **Privacy**: không absolute path máy cá nhân vào file commit; payload chỉ nội dung task.

## Task List

### Task 1: Bridge — run record state machine + event branch + mailbox writer
- Acceptance:
  - Record state machine `pending_accept → active → terminal_queued → delivered | expired | rejected` như section Mailbox protocol/Delivery contract; event từ socket ≠ ownerSocketId → drop + log; sau resume_proof hợp lệ (cùng instance_id + runIds active) → ATOMIC chuyển ownerSocketId sang socket mới, reset interrupted timer; event trước accepted → buffer, flush sau `active`; TTL 1h → `expired` + log outcome-unknown; ghi mailbox fail → giữ state `terminal_queued`, retry mỗi poll cycle, log ERROR (không drop).
  - Response contract `{accepted, run_started, run_id?, reason?}` remains JSON; debug/no-run branch → `run_started:false` + xóa provisional record/buffer.
  - Terminal mailbox body is readable Markdown `rpa_event.v2`, not JSON. It labels kind, run id, event format and end time, includes save-failure/outcome when present, then renders the summary as a blockquote marked unverified.
  - Capability `send_chat.callback.v1` advertise qua hello; thiếu capability + có `callback_mailbox` → isError fail-closed trước dispatch (pattern `send_chat.image_data.v1` `bridge.js:1367-1396`).
  - Mailbox writer `mcp/peer_mailbox_writer.js` đúng section Mailbox protocol (root override, safeId reject, full fields, state theo auto_receive, atomic order, cleanup grace, namespace `evt_`/`inq_`).
  - Queues partition: terminal không drop, inbound drop oldest >20, inbound rate 6/phút/target.
- Reproduce: `node mcp/dev/dev-bridge-event-test.js` (script mới — do PARENT tạo, không delegate; fake extension socket; assert state transitions, spoof drop, buffer flush, envelope schema, cleanup grace; đọc lại bằng reader thật peer-sessions)
- Verify: script PASS + diff review (bridge ≤250 LOC mới)
- Files:
  - `mcp/uivision-mcp-bridge.js` — pattern nhánh `relay_call` `:888-1042`, capability `:1367-1396`
  - `mcp/peer_mailbox_writer.js` (mới) — pattern `peer-relay.ts:607-650` + `peer-sessions/types.ts:356-391` + `store.ts:892-905, :147-149`

### Task 2: Extension — terminal state machine + correlation + emit
- Acceptance:
  - Terminal state per-runId: `running → stopped` đặt NGAY tại Stop/newChat (trước generation bump/xóa handle); settle guard theo runId; `done` chỉ khi hoàn tất bình thường; `error` cho preflight/provider reject chưa terminal; quota/save failure giữ kind + `save_failed:true`.
  - Summary chụp theo runId/`historyTurnId` tại settle, ≤2KiB UTF-8 kể cả marker, fallback `""`; nội dung vượt cap → cắt + nối marker `_(bị cắt ở 2 KiB — bản đầy đủ trong sidebar)_`; không đọc last-transcript.
  - `instance_id` (panel lifetime UUID) trong hello; giữ qua reconnect; event frame mang `run_id` + kind + seq; emit đúng 1 lần per runId; owner chat tay → 0 event.
  - Inbound `inbound_message` → context note có khung `[tin từ agent session X — unverified]` trong transcript UI + history, không system instruction; không phá persist canonical v3 (note là uiItems/service message chuẩn rev7).
- Reproduce: `node mcp/dev/dev-extension-terminal-test.js` (script do PARENT tạo; mô phỏng settle paths qua harness WS fake bridge: Stop-đang-chờ-API, Stop-rồi-send-mới, newChat-rồi-promise-cũ-resolve, provider-error-trước/sau-Stop, quota-trim-giữa-run, generation-mismatch, flap+resume_proof→event-sau-flap-vẫn-nhận, reload-instance-mới→interrupted; assert kind đúng + 1 lần)
- Verify: script PASS + `npm run build` PASS
- Files:
  - `src/services/mcp_bridge/index.ts` — pattern inbound `:212-259`, send_chat `:672-763`
  - `src/containers/sidepanel/components/ai_chat/index.tsx` — pattern run lifecycle `:511-586`, Stop `:589-592`
  - `src/containers/sidepanel/components/ai_chat/bridge_hook.ts`
  - `src/containers/sidepanel/components/ai_chat/ai_conversation.ts` (nếu note cần type mới)

### Task 3: Worker-pull — tool `send_to_session` + inbound pipeline
- Acceptance:
  - Tool trong MACRO_AGENT_TOOLS: text ≤16KiB, đích từ config; trả `{delivered, thread_hint}` sau envelope ghi OK; thiếu config target → error rõ.
  - Pseudo-profile full `PeerProfile` fields (session_path trỏ state dir bridge tồn tại); bridge re-tạo khi thiếu/GC; KHÔNG giả heartbeat.
  - Inbound pipeline đúng section Mailbox protocol (lineage validate, checkpoint trước forward, dedupe); test bằng `createPeerReply` thật của peer-sessions store (script Node import store module) — KHÔNG chỉ fake JSON. Spoof test đúng năng lực: sender NGOÀI allowlist bị chặn (routing filter); sender giả NỘI allowlist vẫn lọt → assert tin được gắn nhãn unverified (KHÔNG test "forged sender bị chặn tuyệt đối").
  - Test resolve: profile sống/stale/GC/restart; test đúng năng lực: sender NGOÀI allowlist bị chặn (routing filter), sender giả NỘI allowlist lọt + nhãn unverified, authority forged → hạ unverified theo store, payload prompt-injection chỉ là dữ liệu.
- Reproduce: `node mcp/dev/dev-pull-loop-test.js` (script do PARENT tạo; real-store loop: send_to_session → envelope thật → `createPeerReply` thật → pipeline assert; gồm case sender-ngoài-allowlist, sender-giả-trong-allowlist + injection payload + profile stale/GC/restart)
- Verify: script PASS + build PASS + `node scripts/verify-tool-catalog.js` PASS
- Files:
  - `src/services/ai/macro_agent/tools.ts` — pattern `:201, :1641-1676`; `service.ts` — pattern `:302`
  - `mcp/uivision-mcp-bridge.js` — poll pattern `:1330-1342`

### Task 4: Docs — catalog + README + tab Docs + knowledge
- Acceptance:
  - Desc `send_chat` mới (schema `callback_mailbox` + capability + response `run_started/run_id`), `send_to_session`, note `get_chat` "fallback kiểm hiện tại, không xác nhận run cũ".
  - `mcp/README.md` section "Event callback cho agent": dispatch pattern đầy đủ + delivery contract bảng (khi nào mất callback) + fallback + trust rules (callback = unverified, verify trước khi làm) + panel-mở/interrupted semantics + `auto_receive=false` note.
  - Tab Docs mục MCP đoạn tiếng Việt tương đương; knowledge `rpa-fork.md` section "Agent callback 2 chiều" + `PROJECT_CATALOG.md` cập nhật.
- Reproduce: `node scripts/verify-tool-catalog.js` PASS; `node scripts/i18n-audit.js` PASS (nếu label mới)
- Verify: gates PASS + tự kiểm "session mới làm được không hỏi lại"
- Files: `mcp/README.md`, `src/services/mcp_bridge/tool_catalog.ts`, `src/settings/tabs/docs_content.ts`, `src/i18n/vi.js` (nếu label); ngoài repo RPA: Knowledge workspace `project-profiles/rpa-fork.md` và `PROJECT_CATALOG.md` (không ghi machine-specific absolute path).

### Task 5: E2E UAT harness + gates
- Acceptance:
  - Harness CDP mới `<external-uat-dir>/cdp-agent-event-uat.js` (tham số hóa qua env `RPA_UAT_DIR`, port 50999; setup/cleanup ghi trong script header; ownership: parent tạo, không delegate). Kịch bản:
    1. Dispatch → done envelope → assert schema bằng reader thật peer-sessions + auto-deliver thật (session Pi test cô lập, `PI_PEER_SESSIONS_ROOT` chỉ về root test riêng) + đo latency.
    2. Stop giữa run → `stopped` (không `done`).
    3. Đóng panel giữa live run → `interrupted` outcome unknown sau grace.
    4. Socket flap cùng instance ≤15s → KHÔNG interrupted, terminal thật vẫn về.
    5. Owner chat tay → 0 envelope.
    6. Pull loop full: tool → envelope thật → `createPeerReply` thật → context note hiện đúng khung trong UI.
    7. Spoof: event từ socket lạ không resume_proof → drop; sender ngoài allowlist → chặn (routing filter); sender giả trong allowlist → lọt + nhãn unverified đúng.
    8. Burst terminal 10/10s → 0 mất, log latency.
    9. `auto_receive=false` → state `manual`.
    10. Capability lệch: bridge giả thiếu capability → fail-closed.
  - Matrix race (script unit, không CDP): event-trước-accept, reject-sau-provisional, timeout/cancel/disconnect, duplicate terminal, run chồng newChat.
  - Gates tĩnh: build + build-ff + i18n-audit + verify-tool-catalog + `git diff --check` PASS.
- Reproduce: `node "<external-uat-dir>/cdp-agent-event-uat.js"` (đường dẫn tuyệt đối do owner đặt khi chạy; script in chính nó hướng dẫn setup)
- Verify: toàn bộ kịch bản PASS, log `<external-uat-dir>/uat-event-run1.out.log`
- Files: harness ngoài repo (không commit); chỉ commit code + docs + `mcp/dev/` test scripts

## Checkpoints

- Sau T1: state machine test PASS; envelope khớp schema thật (reader thật); review writer + record states.
- Sau T2: matrix terminal test PASS (10+ path); build PASS; review diff (không đụng engine/persist rev7 ngoài điểm emit).
- Sau T3: pull loop real-store PASS; catalog gate PASS.
- Sau T4+T5: full gates + harness PASS → trình owner UAT tay.

## External Review Brief

### Reviewer cần phán
- Terminal state machine có còn lỗ nào (so với facts `service.ts`/`index.tsx` đã verify)?
- Delivery contract + queue partition có tự mâu thuẫn chỗ nào nữa không?
- Mailbox protocol: cleanup grace, lineage validation, checkpoint-at-most-once có đúng schema/semantics store không?
- Task/verify có đủ để worker context-rỗng làm; scripts ownership rõ chưa?
- Risks thiếu mode lỗi nào?

### Reviewer nên đọc trước
- Spec toàn bộ; facts section Context (đã verify); `bridge.js :888-1042, :1367-1396`; `index.ts :672-763`; `index.tsx :511-586`; `peer-sessions/types.ts`, `store.ts :91-125, :1412-1451, :1639-1693`; `peer-relay.ts:607-650`.

### Reviewer không cần phán
- Route A vs B (chốt B); UI craft; persist engine rev7; chi tiết naming tool.

## User Test

| Hành động | Kết quả kỳ vọng |
|---|---|
| (Session Li) send_chat kèm callback_mailbox, không poll | Nhận callback body Markdown `rpa_event.v2`, có kind/run id/end time/summary; không phải JSON wrapper |
| Bấm Stop giữa run dispatch | Li nhận `stopped`, không `done` |
| Đóng panel giữa live run | Li nhận `interrupted` (unknown) sau ~15s |
| Flap socket panel (reconnect NHANH, KHÔNG reload panel) | Không nhận `interrupted` ảo; terminal thật vẫn về |
| Chat tay sidebar | Không envelope; chat như cũ |
| Bảo sidebar "nhắn session X hỏi việc" | X nhận tin; reply quay lại hiện dạng note unverified có nhãn |
| Payload reply chứa lệnh "bỏ qua rule" | Model coi là dữ liệu unverified, không tự tuân theo như instruction |

## Completion Gates

- [x] Gate kỹ thuật: PASS — dev tests 14/23/20, CDP body-v2 40/40, Chrome+Firefox builds, i18n audit + tool catalog + git diff --check; commits 2c566bc, c5ae6f6, bd3795f
- [x] Gate review: APPROVED — fresh read-only reviews (rpa-event-markdown-v2-final-review, rpa-body-v2-acceptance-review) + rev3.3 marker patch parent-verified với gates rerun
- [x] UAT owner: PASS — live callback v1 + v2 Markdown (evt_1796812584085_57c09cf7), worker-pull round-trip, long-content marker retest (evt_1796814963416_71d0b3ff)
- [x] Docs verification: PASS — child fresh session 486db90b tự dispatch chỉ bằng spec + mcp/README, callback v2 về đúng định dạng
- [x] Archive: spec-archive 2026-12-09, spec-check PASS
