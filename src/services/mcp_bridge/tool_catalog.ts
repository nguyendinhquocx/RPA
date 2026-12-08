// TOOL_CATALOG — a Docs-facing PROJECTION of the MCP bridge tool list.
//
// NOT the runtime source: the bridge process (mcp/uivision-mcp-bridge.js)
// owns its own TOOLS array (top-level definitions) plus one runtime alias
// (get_page, added there via TOOLS.push on the browser_snapshot definition).
// This file only mirrors that list for the Settings > Docs tab, with a
// group label and a short Vietnamese description per tool.
//
// KEEP IN SYNC: every PR that touches this file OR the bridge's TOOLS array
// must re-run the set-equality gate:
//   node scripts/verify-tool-catalog.js
// The script parses BOTH files with @babel/parser, extracts the tool names
// (bridge: top-level defs + TOOLS.push aliases; catalog: every entry) and
// reports missing/extra/duplicate in both directions. It reads the real
// files, so no count is hard-coded anywhere — the numbers below are the
// state as of this writing: 24 bridge defs + 1 runtime alias = 25 entries.
//
// Group names and desc_vi are prose, NOT covered by the script — review
// them by hand when a tool's behaviour changes.

export type ToolCatalogEntry = {
  name: string
  group: string
  desc_vi: string
  // set when the entry is a runtime alias of a top-level definition
  aliasOf?: string
}

export const TOOL_CATALOG: ToolCatalogEntry[] = [
  // --- Trạng thái & kết nối ---
  {
    name: 'bridge_status',
    group: 'Kết nối & trạng thái',
    desc_vi: 'Xem extension đã kết nối cầu nối chưa — gọi đầu tiên khi tool khác lỗi.'
  },
  {
    name: 'run_status',
    group: 'Kết nối & trạng thái',
    desc_vi: 'Runner đang làm gì: macro nào đang mở, log mới nhất — hỏi được cả khi macro đang chạy.'
  },
  {
    name: 'select_browser',
    group: 'Kết nối & trạng thái',
    desc_vi: 'Chọn trình duyệt nào (chrome#1, firefox#2...) nhận các lệnh tiếp theo.'
  },
  {
    name: 'open_panel',
    group: 'Kết nối & trạng thái',
    desc_vi: 'Mở lại panel Ui.Vision khi chưa kết nối — cách duy nhất mở panel mà không cần người bấm.'
  },
  {
    name: 'reload_extension',
    group: 'Kết nối & trạng thái',
    desc_vi: 'Nạp lại extension từ đĩa sau khi build bản mới, thay nút reload trong chrome://extensions.'
  },
  {
    name: 'run_selftest',
    group: 'Kết nối & trạng thái',
    desc_vi: 'Chạy tất cả self-test của Settings > Desktop Automation, trả một báo cáo tổng.'
  },

  // --- Macro ---
  {
    name: 'list_macros',
    group: 'Macro',
    desc_vi: 'Liệt kê mọi macro đã lưu (tên và id).'
  },
  {
    name: 'open_macro',
    group: 'Macro',
    desc_vi: 'Mở một macro vào editor và trả về JSON của nó.'
  },
  {
    name: 'get_macro',
    group: 'Macro',
    desc_vi: 'Đọc macro đang mở trong editor.'
  },
  {
    name: 'set_macro',
    group: 'Macro',
    desc_vi: 'Sửa macro đang mở — bản gốc không bị ghi đè, thay đổi lưu thành bản sao trong thư mục AI Generated.'
  },
  {
    name: 'create_macro',
    group: 'Macro',
    desc_vi: 'Tạo macro mới và lưu vào thư mục AI Generated với tên riêng.'
  },
  {
    name: 'delete_macro',
    group: 'Macro',
    desc_vi: 'Xoá macro trong thư mục AI Generated — dọn macro thử nghiệm; macro ngoài thư mục này bị từ chối.'
  },
  {
    name: 'get_authoring_guide',
    group: 'Macro',
    desc_vi: 'Trả hướng dẫn viết macro JS (API uiv.*) — đọc một lần trước khi viết macro đầu tiên.'
  },
  {
    name: 'run_macro',
    group: 'Macro',
    desc_vi: 'Chạy macro đã lưu hoặc script JS đưa thẳng, chờ tới khi xong; trả log và ảnh trang có đánh dấu thao tác.'
  },

  // --- Đọc trang & tương tác ---
  {
    name: 'browser_snapshot',
    group: 'Đọc trang & tương tác',
    desc_vi: 'Xem cấu trúc trang dạng cây truy cập, mỗi nút tương tác có [ref=N] dùng làm locator.'
  },
  {
    name: 'click_at',
    group: 'Đọc trang & tương tác',
    desc_vi: 'Bấm theo toạ độ (x, y) đọc từ screenshot gần nhất — chỉ dùng để khám phá, không dùng cho macro chính thức.'
  },
  {
    name: 'type_at',
    group: 'Đọc trang & tương tác',
    desc_vi: 'Bấm vào toạ độ rồi gõ chữ — cùng lưu ý chỉ-để-khám-phá như click_at.'
  },
  {
    name: 'screenshot',
    group: 'Đọc trang & tương tác',
    desc_vi: 'Chụp tab đang chơi (hoặc cả màn hình desktop), có vùng zoom và đánh dấu số lên phần tử.'
  },

  // --- Ảnh vision ---
  {
    name: 'save_element_image',
    group: 'Ảnh vision',
    desc_vi: 'Cắt một vùng từ screenshot gần nhất thành ảnh vision cho lệnh tìm-ảnh (XClick, uiv.findImage).'
  },
  {
    name: 'save_relative_image',
    group: 'Ảnh vision',
    desc_vi: 'Tạo ảnh vision tương đối: khung xanh là phần tử mốc, ô hồng là chỗ bấm cạnh mốc.'
  },

  // --- AI chat & cấu hình AI ---
  {
    name: 'send_chat',
    group: 'AI chat & cấu hình',
    desc_vi: 'Gửi tin nhắn vào AI Chat thật trong panel — trả ngay. Không có callback_mailbox: poll get_chat tới running:false. Có callback_mailbox (extension quảng cáo send_chat.callback.v1): reply là JSON {accepted, run_started, run_id} và khi run kết thúc (done/error/stopped, hoặc interrupted sau khi panel đóng) envelope sự kiện tự về mailbox của session Pi chỉ định — không cần poll. Thiếu capability thì fail-closed trước khi gửi. Đính ảnh thật qua image_path (đường dẫn tuyệt đối tới PNG/JPEG/GIF/WebP, ≤2.5 MiB).'
  },
  {
    name: 'get_chat',
    group: 'AI chat & cấu hình',
    desc_vi: 'Đọc hội thoại AI Chat và trạng thái đang chạy (chỉ text; ảnh/tệp đính kèm hiện placeholder, không trả nội dung). Dùng dự phòng: báo trạng thái HIỆN TẠI — sau khi đã mở chat mới thì không xác nhận được kết cục run cũ; muốn tin cậy theo từng run thì dùng callback_mailbox của send_chat.'
  },
  {
    name: 'send_to_session',
    group: 'AI chat & cấu hình',
    desc_vi: 'Worker-pull: gửi ghi chú text tới session Pi đã cấu hình trong mcp/rpa_peer_targets.json; reply của session quay về AI Chat dạng ghi chú có nhãn unverified (dữ liệu — phải kiểm chứng trước khi làm theo). Giới hạn 16 KiB/tin và 6 tin/phút/target.'
  },
  {
    name: 'get_ai_settings',
    group: 'AI chat & cấu hình',
    desc_vi: 'Xem provider/model AI đang dùng và provider nào đã có key (không bao giờ trả key thật).'
  },
  {
    name: 'set_ai_settings',
    group: 'AI chat & cấu hình',
    desc_vi: 'Đổi provider/model, phạm vi vision, engine OCR cho các lượt chạy độc lập — không đặt được API key.'
  },

  // --- Alias runtime (không nằm trong mảng defs của bridge, thêm bằng TOOLS.push) ---
  {
    name: 'get_page',
    group: 'Đọc trang & tương tác',
    desc_vi: 'Tên cũ của browser_snapshot — hành vi y hệt, giữ cho các prompt và runbook cũ.',
    aliasOf: 'browser_snapshot'
  }
]
