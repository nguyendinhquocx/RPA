# REV2 Terra review report (run 19b96f57) — bản gốc

## Verdict: NEEDS REVISION — 8 HIGH + 6 MED

### HIGH
1. **Không có commit point snapshot service** — service mutate messages độc lập React; OpenAI log text TRƯỚC messages.push (service.ts:835-844), Anthropic push TRƯỚC log (:400-405); giữa assistant tool call và tool result có await. Save theo UI/debounce có thể lưu transcript thiếu answer hoặc thiếu tool result. Sửa: service phát history-changed sau mutation quan trọng (turn settle); snapshot nhất quán UI/history theo revision; test chặn giữa log↔push, giữa tool calls, sau stop/error; hydrate rồi gửi thật.
2. **pagehide + async storage.set không bảo đảm** — flush chỉ bắt đầu request; hủy debounce không chặn set in-flight hoàn tất sau remove (phục sinh chat cũ). Sửa: serialize toàn bộ set/remove queue + epoch/revision; save sớm tại commit point; best-effort giới hạn rõ; test delayed set → newChat/clearChat → resolve; đóng thật nhiều thời điểm.
3. **"Một nguồn dataURL tham chiếu chung" không tồn tại sau serialization** — JSON lưu lặp bytes; vision crop ở item.image + tool-result nested có thể không có attachment tương ứng; không có ID trim đúng khi trùng/prune. Sửa: image ID/mapping + thuật toán trim gồm crop/duplicate/missing counterpart/placeholder; hoặc lưu blob 1 lần + materialize khi gửi; test duplicate, crop-only, đã prune, hydrate rồi trim.
4. **Quota retry thiếu kết quả cuối** — 2 trim không bảo đảm đủ; text/tool vượt quota không có ảnh; catch mọi set error nhầm permission/API failure thành quota phá ảnh vô ích; UI tuyên bố lưu dù snapshot cũ. Sửa: phân biệt quota vs lỗi khác; tập ảnh bỏ mỗi retry; hết retry → giữ RAM báo "không lưu được"; test quota do text + storage unavailable.
5. **Provider key gắn nhầm history** — savedProviderKey = config "lúc save" có thể khác samplingKey của history (đổi model chưa gửi → save gắn key mới vào messages cũ). Sửa: export atomic {samplingKey, messages}; key sở hữu history ≠ config hiện tại; khác key lúc hydrate/trước send → fallback; test đổi Anthropic↔OpenAI đóng ngay trước gửi.
6. **Barrier chưa tạo hợp đồng MCP thật** — fixed 300ms; handle lấy 1 lần; chat.send void, guard từ chối vẫn trả "agent is running"; new_chat timer 400ms không đợi reset/save. Sửa: handle đăng ký sớm với ready promise timeout; send/newChat trả accepted/error có await; test hydrate chậm/lỗi, consent pending, pending attachment, 2 sends đồng thời, new_chat khi chạy.
7. **Version skew relay mất ảnh im lặng** — bridge mới relay forward image_path sang owner cũ trước xử lý; owner cũ bỏ qua argument báo thành công tin chỉ chữ. Sửa: handshake capability/version relay-owner; fail closed trước gửi image; phân biệt schema quảng cáo vs khả năng owner; test new/new, new/old, old/new, text-only cũ.
8. **Biên tin cậy ảnh chưa đủ** — RIFF không chứng minh WEBP; extension không validate image_data scheme/MIME/base64/decoded size/dims/decode fail; stat→readFile TOCTOU; file nhỏ decode ảnh cực lớn. Sửa: signature đầy đủ khớp loại; đọc bounded từ handle; kiểm decoded bytes; extension kiểm dataURL + byte cap + pixel cap trước canvas; test RIFF-not-WEBP, MIME giả, file đổi sau stat, dims lạ.

### MED
9. **Fallback text-only mất nội dung file** — uiItems có textFiles.content nhưng converter không nói tái dựng context block; name/content chứa `"`/`</file>` phá block. Sửa: fallback gồm context text file hay chỉ placeholder; escape serialize; test đổi provider attachment-only + delimiter.
10. **Thứ tự attachment + ingress** — API tách images[]/textFiles[] không có thứ tự xuyên loại; async resize đảo thứ tự; clipboard tên rỗng mâu thuẫn extension-first; unsupported MIME conflict/lỗi đọc/remove pending chưa có outcome. Sửa: 1 danh sách ID+seq; fallback tên từ MIME; cleanup async; test paste không tên, 2 file ngược thứ tự, remove pending.
11. **Prune áp cả ảnh user mới** — 9 ảnh hợp lệ 1 lượt: pruneOldImages giữ 3 ảnh cuối trước request, model chỉ nhận 3 + stub "screenshot cũ trang đã đổi" sai ngữ cảnh; budget trim cắt history UI không báo. Sửa: phân loại attachment/crop; không prune turn hiện tại; mô tả chính sách; test 9-10 ảnh + follow-up.
12. **i18n keys thiếu + syntax sai** — spec ghi {name} nhưng t() thay ${name}; thiếu key file type không hỗ trợ, lỗi đọc text, ảnh hỏng, storage unavailable/save failed; cấm tự thêm → silent fail. Sửa: ${name}; liệt kê theo error/state; test interpolation + UI errors.
13. **Fallback canonical mâu thuẫn 3 chỗ** — T1 rebuild / T2 trống / T7 text-only. Sửa: bảng quyết định empty/unsupported version/invalid envelope/invalid service history+UI hợp lệ/provider mismatch; chỉ rebuild sau validate UI; test từng hàng.
14. **Task graph + gate chưa tự nhất quán** — T5 song song T3 nhưng phụ thuộc; T7 không phụ thuộc T6; checkpoint T1 attachment-only "trước UI" vô lý vì T1 sửa UI; build Babel không typecheck. Sửa: DAG T1→T2/T3→T4/T5; T6 sau T5; final gate sau T6+T7; typecheck nếu có config hoặc ghi rõ.

### Đánh giá phạm vi
- Canonical service history hợp lý (uiItems không tái tạo tool calls); nhưng "hai bản raw cùng ảnh" cần identity/ownership chốt, không thêm lớp đồng bộ mơ hồ.
- Barrier nên là readiness/acceptance contract chung thay timer + guard rời rạc.
- storage.session feature-detect pattern có sẵn trong cs_channel_key.ts — cần fallback khi unavailable.
- Lệnh `cd 'D:/…' && npm run…` bash hợp lệ (chưa chạy thực); build-ff không chứng minh runtime Firefox — đúng phạm vi.

### Kết luận
Ưu tiên vá snapshot/serialization + MCP readiness/version skew; sau đó cập nhật test matrix. Không cần đổi direction hay mở scope đã loại.
