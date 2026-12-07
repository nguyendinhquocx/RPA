# REV2 re-review report (Luna, run 8dd5953b) — bản gốc

## Verdict: NEEDS REVISION — 7 hồi quy

1. **Persistence sau clearChat mâu thuẫn** — Scope nói không xoá khi clearChat; Approach/T2 nói xoá key. Chốt một contract mọi section; nếu xoá key phải ghi rõ mất service history khi đóng ngay sau clear; nếu gửi tiếp rồi save lại, history cũ được persist.
2. **Fallback không thống nhất** — T1 sai version → rebuild; T2 sai version → trống; T7 corrupt → fallback text-only. Phân loại dữ liệu đọc được vs corrupt không tin cậy; samplingKey sau rebuild; test từng nhánh.
3. **Race chưa đóng** — barrier + "chấp nhận mất tin" mâu thuẫn; hủy debounce không chặn set() đang chạy hoàn tất sau remove (chat cũ sống lại); serialize set/remove/flush + generation; test newChat lúc hydrate; pagehide async không bảo đảm — best-effort hoặc cơ chế khác.
4. **Quota failure contract** — trim cùng ảnh 2 cấu trúc cần identity (schema lưu raw + UI dataURL riêng); hết ảnh/2 retry fail → báo lưu thất bại, không tuyên bố persist; phân biệt quota vs storage error khác.
5. **MCP relay/version skew + false success** — executeTool trả relay TRƯỚC owner (bridge:1320); mới-relay→cũ-owner phải fail trước khi owner cũ bỏ qua image_data; client chat.send void trả success ngay — cần handshake/version gate + ack accepted; test direct/relay lệch version + hydrate chậm.
6. **Ingress/biên chưa nhất quán** — paste image không tên/đuôi: sniff + tên tổng hợp; MIME vs extension bất đồng; "max side 1024" vs "giữ PNG ≤300KB" (PNG nhỏ-byte pixel lớn); 3MB boundary mâu thuẫn ≤3MB vs ≥3MB lỗi — test limit-1/limit/limit+1.
7. **Diagram/task graph lệch** — diagram thiếu nhánh MCP → ingest → model; T4 không phụ thuộc T5 nhưng cần renderer; T6 depends T5 ok; checkpoint "sau T1 gửi attachment-only" cần harness khả thi.

## Kiểm chứng code
- samplingKey service.ts:268-272 — đúng; phải set mọi nhánh import thành công.
- Send guard index.tsx:328-330 (processRunning || prompt==='') + nút ~692 trim() — sửa cả hai cho attachment-only.
- docs_content.ts:214 "chỉ chữ bỏ qua ảnh" — đúng chỗ; bridge description cũng còn lời cũ.
