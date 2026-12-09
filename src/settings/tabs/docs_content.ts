// Docs tab content — pure data, no JSX, no chrome strings: the i18n audit
// scanner only flags ObjectProperty keys in UI_OBJ_KEYS (title, content,
// placeholder, okText, cancelText, label, message, emptyText) inside the
// src/settings inventory, so this schema deliberately avoids all of them
// (sectionId/heading/text/bullets/steps/codeText/noteText/url). No hex
// colors here either — color lives in settings.scss.
//
// Section order IS render order: the quick-start section sits FIRST in the
// array (spec rev3 B-N4). Each section carries `syncWith` — the source files
// its facts come from; change behaviour there, update this section in the
// same PR (see Maintenance Context in the spec).

export type DocBlock =
  | { t: 'h'; heading: string }
  | { t: 'p'; text: string }
  | { t: 'ul'; bullets: string[] }
  | { t: 'ol'; steps: string[] }
  | { t: 'code'; codeText: string }
  | { t: 'note'; noteText: string }
  | { t: 'link'; text: string; url: string }
  // renders the MCP tool table from TOOL_CATALOG (src/services/mcp_bridge/tool_catalog.ts)
  | { t: 'tools' }

export type DocSection = {
  sectionId: string
  heading: string
  syncWith: string[]
  blocks: DocBlock[]
}

export const DOC_SECTIONS: DocSection[] = [
  // ------------------------------------------------------------------ 1 ---
  {
    sectionId: 'quick-start',
    heading: 'Bắt đầu trong 5 phút',
    syncWith: ['src/config/preinstall_js_scripts.js', 'src/services/storage/macro_path.ts', 'src/settings/tabs/replay.tsx'],
    blocks: [
      { t: 'p', text: 'Mục đích của section này: trong 5 phút bạn mở được công cụ, chạy một demo có sẵn và tạo macro đầu tiên của mình. Macro = kịch bản các bước máy tự làm theo (mở trang nào, bấm đâu, điền gì) — bạn ghi một lần, chạy lại bao lần tùy thích. Không cần cài thêm gì, không cần biết code.' },
      { t: 'ol', steps: [
        'Mở Side Panel: bấm biểu tượng RPA trên thanh công cụ trình duyệt. Panel mở bên phải, có 4 tab: Tệp, Macro, AI Chat, Dữ liệu.',
        'Chạy demo đầu tiên: ở tab Macro, mở rộng nhánh "Demo and QA Test Scripts" → "Browser Core" → chọn "A short welcome tour.js" → bấm nút Chạy. Dấu hiệu thành công: panel chuyển sang trạng thái Hoàn tất và trang web nhận thao tác theo từng bước demo.',
        'Ghi macro đầu tiên: bấm nút Ghi trên panel, làm vài thao tác đơn giản trên trang (mở tab mới, bấm một đường dẫn), rồi bấm Ghi lần nữa để dừng. Macro vừa ghi hiện trong cây Macro.',
        'Xem macro nằm ở đâu: Settings (trang cấu hình) cho thấy thư mục macro. Trước khi bạn cấu hình thư mục home, macro nằm trong trình duyệt (browser storage); sau khi lưu thư mục home ở mục Desktop, macro là tệp .js trong thư mục home của bạn.'
      ] },
      { t: 'note', noteText: 'Thư mục demo trống? Vào Settings > Nâng cao > Replay, mục "Khôi phục macro demo:" bấm JavaScript để nạp lại bộ demo gốc.' },
      { t: 'p', text: 'Bước tiếp theo là tuỳ chọn, không bắt buộc để dùng macro: bật trợ lý AI trong panel (cần cấu hình nhà cung cấp AI ở Settings > AI trước), hoặc kết nối agent ngoài như Pi qua cầu nối MCP (cần MCP client và bật cầu nối). Cách làm chi tiết ở hai section "Agent Sidebar AI" và "Agent Pi qua MCP" bên dưới.' }
    ]
  },
  // ------------------------------------------------------------------ 2 ---
  {
    sectionId: 'tong-quan',
    heading: 'Tổng quan & kiến trúc',
    syncWith: ['mcp/uivision-mcp-bridge.js', 'src/services/mcp_bridge/index.ts', 'src/settings/tabs/xmodules2.tsx'],
    blocks: [
      { t: 'p', text: 'Section này trả lời câu hỏi đầu tiên của người mới: cái công cụ này gồm những phần nào, ai làm việc gì, dữ liệu của tôi nằm ở đâu. Đọc xong bạn biết khi nào cần cài thêm và khi nào không.' },
      { t: 'h', heading: 'Ba bộ phận' },
      { t: 'ul', bullets: [
        'Extension trong trình duyệt (phần bạn đang cài): Side Panel để bấm nút và xem log, Dashboard mở theo tab, Settings để cấu hình. Mọi thao tác trên trang web chạy từ đây.',
        'Native app XModules2 (cần cài riêng để tự động hoá ngoài trang web): Desktop Automation module cho phép bấm/gõ thật bằng chuột bàn phím hệ điều hành, chụp màn hình desktop, OCR (đọc chữ trong ảnh — ví dụ đọc mã đơn hàng trên ảnh chụp biên lai), đọc ghi tệp. Chỉ cài khi bạn cần tự động hoá cái nằm ngoài trang web — thanh công cụ trình duyệt, hộp thoại hệ thống, app khác.',
        'Cầu nối MCP (tuỳ chọn): một tiến trình nhỏ cho agent ngoài (Pi, Claude Code…) điều khiển extension qua chuẩn MCP, mặc định nghe ở cổng 50888 trên máy bạn; nhiều client nối cùng lúc được. Ví dụ đời thực: bạn bảo Pi “mở trang tin tức và lấy tiêu đề bài đầu tiên” — Pi gọi tool, extension thực hiện ngay trong trình duyệt của bạn.'
      ] },
      { t: 'h', heading: 'Ai làm gì' },
      { t: 'ul', bullets: [
        'Bạn: bấm nút trên panel (Ghi, Chạy, Dừng), cấu hình ở Settings, xem log khi có lỗi.',
        'Extension: thực thi từng lệnh macro trong tab trình duyệt — điều hướng, bấm, điền, đọc dữ liệu.',
        'Native app: làm phần ngoài trình duyệt khi macro cần (input thật, OCR desktop, tệp).',
        'AI (khi bật): đọc yêu cầu của bạn bằng ngôn ngữ thường, tự viết macro JS, tự chạy thử, tự sửa đến khi chạy được. AI có thể thất bại — luôn kiểm tra kết quả bằng log và macro editor.'
      ] },
      { t: 'h', heading: 'Dữ liệu nằm ở đâu' },
      { t: 'ul', bullets: [
        'Macro: trong browser storage của extension, hoặc thành tệp trong thư mục home sau khi bạn bật chế độ ổ cứng — xem section Macro.',
        'Ảnh vision (ảnh mẫu để tìm-ảnh), tệp CSV/TXT, ảnh chụp: trong thư mục home của bạn.',
        'Biến store và log: trong extension, xem ở tab Dữ liệu và khung log trên panel.'
      ] },
      { t: 'p', text: 'Về cầu nối MCP: extension là phía client chủ động nối tới tiến trình bridge; side panel phải đang mở thì kết nối mới tồn tại — thiết kế để bạn nhìn thấy AI đang làm gì. Chi tiết cấu hình ở section Agent Pi.' }
    ]
  },
  // ------------------------------------------------------------------ 3 ---
  {
    sectionId: 'macro',
    heading: 'Macro — tạo, chạy, quản',
    syncWith: ['src/services/storage/macro_path.ts', 'src/services/storage/index.ts', 'src/modules/script_runner.js', 'src/settings/tabs/xmodules2.tsx'],
    blocks: [
      { t: 'p', text: 'Macro là kịch bản các bước tự động: mở trang nào, bấm đâu, điền gì, chờ gì. Có hai dạng: Classic (bảng lệnh JSON, kiểu cũ) và JS script (viết bằng JavaScript với API uiv.* — khuyến nghị vì có vòng lặp, điều kiện thật). Khi nào bạn cần section này: muốn tự hoá một thao tác lặp lại hằng ngày.' },
      { t: 'h', heading: 'Tạo macro mới' },
      { t: 'ol', steps: [
        'Mở Side Panel, đứng ở tab Macro.',
        'Bấm nút tạo macro mới (dấu + trên cây macro). Macro trắng mở trong editor.',
        'Viết lệnh: dạng Classic là bảng Command/Target/Value; dạng JS bấm chuyển sang script và viết uiv.* (xem section Lệnh uiv.*).',
        'Lưu (Ctrl+S hoặc nút Lưu trong editor). Macro hiện trong cây.'
      ] },
      { t: 'code', codeText: 'Ví dụ macro Classic (JSON):\n{\n  "Name": "lay-tieu-de",\n  "Commands": [\n    { "Command": "open", "Target": "https://example.com", "Value": "" },\n    { "Command": "storeTitle", "Target": "", "Value": "tieu_de" }\n  ]\n}\n\nCùng việc đó bằng JS script:\nuiv.goto(\'https://example.com\');\nuiv.log(\'Tiêu đề: \' + uiv.$(\'css=h1\').text);' },
      { t: 'h', heading: 'Ghi (Record) thao tác thật' },
      { t: 'ol', steps: [
        'Bấm nút Ghi trên panel.',
        'Làm thao tác trên trang web bình thường — extension ghi lại thành lệnh Classic.',
        'Bấm Ghi lần nữa để dừng. Macro ghi được nằm trong cây Macro, sửa được trong editor.'
      ] },
      { t: 'note', noteText: 'Ghi web chỉ hoạt động trên trang trình duyệt thường. Với trang đặc biệt (trang nội bộ của trình duyệt, app desktop) hãy dùng desktop automation — xem section Vision/OCR/Desktop.' },
      { t: 'h', heading: 'Chạy, dừng, bước-từng-dòng' },
      { t: 'ul', bullets: [
        'Chạy: chọn macro trong cây Macro rồi bấm Chạy. Log chạy hiện dưới panel.',
        'Dừng: nút Dừng dừng macro đang chạy.',
        'Bước: chạy đúng một lệnh mỗi lần bấm — dùng để gỡ lỗi macro mới.'
      ] },
      { t: 'h', heading: 'Tab chạy của macro' },
      { t: 'p', text: 'Macro web chạy trong một tab riêng do player sở hữu: tab này được tái dùng giữa các lần chạy, và được tạo mới khi tab cũ đã đóng hoặc không dùng được nữa. Mục tiêu thiết kế là không phá tab bạn đang mở — nhưng không phải mọi trường hợp đều an toàn tuyệt đối: lệnh open sẽ đưa tab lên trước (bring-to-front) để chống throttle, nên bạn có thể thấy tab đổi khi macro mở trang mới.' },
      { t: 'h', heading: 'Thư mục macro — ba trường hợp' },
      { t: 'ul', bullets: [
        'Project-local: sau khi bạn bấm Lưu thư mục home ở Settings > Desktop > Thiết lập (XModules2), macro root là <home>\\macro — thư mục dùng chung với ứng dụng Ui.Vision for Desktop.',
        'Legacy: cài đặt cũ chưa từng cấu hình macroDir (chưa lưu home) → mặc định là <home>\\macros (có chữ s, vị trí gốc của Ui.Vision).',
        'Fallback: đường dẫn macroDir đã cấu hình mà resolve không hợp lệ (thư mục home bị dời, đường dẫn cấu hình lỗi) → extension tự dùng lại <home>\\macros và ghi cảnh báo trong log, thay vì sập cả cửa sổ.'
      ] },
      { t: 'note', noteText: 'Thư mục home bắt buộc là đường dẫn tuyệt đối; nếu bạn nhập macroDir tương đối thì nó vẫn hợp lệ — được resolve bên dưới home. Bộ kiểm đường dẫn chỉ so sánh theo chuỗi (đường dẫn nằm trong home hay không), nó KHÔNG kiểm tra thư mục có thật trên đĩa; việc thiếu thư mục khi ghi tệp là lỗi loại khác (E332 — xem section Xử lý sự cố).' }
    ]
  },
  // ------------------------------------------------------------------ 4 ---
  {
    sectionId: 'lenh-uiv',
    heading: 'Lệnh uiv.* hay dùng',
    syncWith: ['src/config/preinstall_js_scripts.js', 'src/services/ai/macro_agent/prompt_basic.ts'],
    blocks: [
      { t: 'p', text: 'Macro JS script dùng API có sẵn tên uiv.*. Section này nhóm các lệnh hay gặp để bạn tra nhanh; cách dùng đầy đủ nhất là đọc macro demo — mỗi demo là một ví dụ chạy được.' },
      { t: 'h', heading: 'Nhóm lệnh theo việc' },
      { t: 'ul', bullets: [
        'Điều hướng: uiv.goto(url) mở trang; lệnh open của bảng Classic làm cùng việc.',
        'Bấm và điền: uiv.page.fill/ click/ selectOption/ check — nhanh, đủ cho hầu hết form; uiv.browser.* — input thật qua debugger (canvas, kéo thả, trang nghe event gắt); uiv.desktop.* — input hệ điều hành thật, chạm được cả hộp thoại ngoài trang (cần XModules2).',
        'Tìm phần tử: uiv.$ / uiv.$$ với locator CSS/XPath/id; ref từ snapshot khi AI làm việc.',
        'Chờ: chờ phần tử xuất hiện tự động trong mỗi lệnh tìm; thời gian tối đa cấu hình được — xem section Xử lý sự cố.',
        'Đọc dữ liệu: uiv.$(...).text đọc DOM; uiv.ocr.read() đọc chữ trong ảnh; extractTitle/extractText ở bảng Classic.',
        'Tệp CSV/TXT: uiv.csv.read/write cho bảng chuẩn; uiv.text.read/write cho danh sách dòng — lưu ý khác nhau ở dưới.',
        'Biến và điều khiển: uiv.setVar, ${tên_biến} trong lệnh Classic; JS có if/for bình thường.',
        'Gọi macro khác: uiv.app.run("Folder/macro.js", args) — kể cả macro desktop .d.js.',
        'Tiện ích: uiv.log ghi log, uiv.banner hiện thông báo, uiv.exit kết thúc macro.'
      ] },
      { t: 'note', noteText: 'Đọc CSV khác đọc text: uiv.csv.read là bộ đọc CSV nghiêm ngặt (số cột đều nhau, dấu ngoặc kép chuẩn) và cố ý từ chối file không đúng CSV. Danh sách kiểu một-đối-tượng-một-dòng (list prompt, URL) dù đặt đuôi .csv cũng chỉ là text: đọc bằng uiv.text.read rồi .split(/\\r?\\n/) — gặp lỗi "Invalid Record Length" thì đúng là đang đọc nhầm dạng này.' },
      { t: 'code', codeText: '// Đọc danh sách một dòng một mục — dùng text, không dùng csv\nconst items = uiv.text.read(\'tu_khoa.csv\').split(/\\r?\\n/).map(s => s.trim()).filter(Boolean);\nfor (const kw of items) {\n  uiv.goto(\'https://example.com/search?q=\' + encodeURIComponent(kw));\n  uiv.log(\'Đã tìm: \' + kw);\n}' },
      { t: 'h', heading: 'Học từ demo sống' },
      { t: 'p', text: 'Tab Macro có cả thư mục "Demo and QA Test Scripts" chia theo nhóm: Browser Core (lệnh web cơ bản), Browser Vision (Chrome, Edge) (tìm ảnh, OCR trong trang), Browser plus Desktop Automation (trang + desktop phối hợp), Desktop App (high speed) (macro desktop chạy trong app), LLM AI Commands (lệnh AI). Mở một demo, bấm Chạy, rồi mở editor đọc code — cách học nhanh nhất.' },
      { t: 'p', text: 'Thư mục demo mất hoặc bạn đã xoá? Settings > Nâng cao > Replay, mục "Khôi phục macro demo:" bấm JavaScript (hoặc Classic cho bảng lệnh cũ).' }
    ]
  },
  // ------------------------------------------------------------------ 5 ---
  {
    sectionId: 'sidebar-ai',
    heading: 'Agent Sidebar AI',
    syncWith: ['src/settings/tabs/ai.tsx', 'src/services/ai/macro_agent/tools.ts', 'src/services/storage/index.ts'],
    blocks: [
      { t: 'p', text: 'Sidebar AI là trợ lý trong panel: bạn nói bằng tiếng Việt hay tiếng Anh việc cần tự động hoá, nó tự đọc trang, tự viết macro JS, tự chạy thử và tự sửa đến khi chạy được. Dùng khi: thao tác phức tạp khó ghi bằng Record, hoặc bạn không muốn học cú pháp lệnh.' },
      { t: 'h', heading: 'Bật AI' },
      { t: 'ol', steps: [
        'Mở Settings > AI.',
        'Chọn Nhà cung cấp AI và nhập API key của provider đó (key lưu trong extension, không gửi đi đâu khác).',
        'Lưu. Quay lại panel, mở khung AI Chat ở tab AI Chat và thử yêu cầu đơn giản trước: "mở wikipedia và tìm trang về solar cell".'
      ] },
      { t: 'note', noteText: 'Chưa cấu hình provider thì AI Chat không chạy được — đây là điều kiện cần, không phải lỗi.' },
      { t: 'h', heading: 'AI làm gì khi nhận yêu cầu' },
      { t: 'ol', steps: [
        'Đọc trang hiện tại (snapshot cấu trúc) để hiểu đang ở đâu.',
        'Viết macro JS bằng API uiv.* — đúng API mà macro người dùng dùng, không có quyền gì đặc biệt hơn bạn.',
        'Chạy thử macro trong tab chơi riêng, đọc log và kết quả.',
        'Sai thì sửa và chạy lại; chạy được thì lưu macro vào thư mục AI Generated để bạn xem và tái dùng.'
      ] },
      { t: 'p', text: 'Luôn kiểm tra kết quả: đọc khung log sau khi AI báo xong, mở macro trong thư mục AI Generated xem nó làm gì thật. AI có thể thất bại hoặc làm sai cách bạn muốn — nó là trợ lý, không phải lời hứa.' }
    ]
  },
  // ------------------------------------------------------------------ 6 ---
  {
    sectionId: 'agent-pi-mcp',
    heading: 'Agent Pi qua MCP',
    syncWith: ['src/services/mcp_bridge/index.ts', 'src/services/mcp_bridge/tool_catalog.ts', 'mcp/uivision-mcp-bridge.js', 'mcp/README.md', 'src/settings/tabs/ai.tsx'],
    blocks: [
      { t: 'p', text: 'Ngoài AI trong panel, extension cho agent chạy ngoài trình duyệt (Pi, Claude Code, MCP client khác) điều khiển qua cầu nối MCP: agent gọi các "tool" chuẩn — liệt kê macro, tạo/sửa/chạy macro, chụp màn hình… Bạn dùng đường này khi muốn agent ở máy khác hoặc app khác làm việc với trình duyệt của bạn.' },
      { t: 'h', heading: 'Kết nối lần đầu — làm đúng thứ tự' },
      { t: 'ol', steps: [
        'Mở Side Panel và giữ mở: kết nối chỉ tồn tại khi panel đang mở (để bạn nhìn thấy AI làm gì).',
        'Settings > AI, bật công tắc Cầu nối MCP (Claude Code). Cổng mặc định 50888 — hai phía (extension và bridge) phải cùng cổng.',
        'Đăng ký bridge trong MCP client của bạn (file mcp.json của Pi): command là node trỏ tới file uivision-mcp-bridge.js trong checkout fork của bạn. MCP client tự khởi động bridge qua stdio — không cần mở terminal chạy tay. KHÔNG dùng npx uivision-mcp-bridge: nó kéo bản công khai của dự án gốc, lệch với fork này.',
        'Khởi động lại MCP client hoàn toàn (đóng hẳn rồi mở lại): MCP server chỉ được nạp lúc client khởi động — mở session/tab mới không đủ.',
        'Kiểm tra: bảo agent gọi tool bridge_status — báo browser connection ACTIVE là thông; báo không kết nối thì xem section Xử lý sự cố.'
      ] },
      { t: 'code', codeText: 'Ví dụ đăng ký trong mcp.json (đổi đường dẫn theo máy bạn):\n{\n  "mcpServers": {\n    "uivision": {\n      "command": "node",\n      "args": ["D:\\\\duong-dan\\\\RPA\\\\mcp\\\\uivision-mcp-bridge.js"]\n    }\n  }\n}' },
      { t: 'note', noteText: 'Token xác thực chỉ là phương án dự phòng khi cấu hình yêu cầu: nó được in ra khi chạy lệnh setup, hoặc nằm trong file .uivision_mcp_token ở thư mục home. Đừng dán token thật vào ví dụ, log hay tin nhắn công khai.' },
      { t: 'h', heading: 'Agent làm được gì — danh sách tool' },
      { t: 'p', text: 'Bảng dưới sinh từ TOOL_CATALOG — bản liệt kê lấy từ danh sách tool của bridge (đồng bộ tự động khi bridge thêm/bớt tool, có script kiểm). Thêm/bớt tool ở bridge thì bảng này cập nhật theo cùng PR.' },
      { t: 'tools' },
      { t: 'p', text: 'Luồng chính để hình dung: bridge_status kiểm kết nối → list_macros xem có gì → get_authoring_guide đọc API trước khi viết macro đầu → create_macro/run_macro làm việc → screenshot/browser_snapshot nhìn trang khi cần. Khi agent cần được báo khi công việc trong panel kết thúc (không poll mù): dùng send_chat với callback_mailbox — xem section Phối hợp bên dưới.' }
    ]
  },
  // ------------------------------------------------------------------ 7 ---
  {
    sectionId: 'phoi-hop',
    heading: 'Phối hợp Sidebar AI ↔ Pi',
    syncWith: ['src/services/ai/macro_agent/tools.ts', 'src/services/mcp_bridge/index.ts', 'mcp/uivision-mcp-bridge.js'],
    blocks: [
      { t: 'p', text: 'Hai agent (AI trong panel và Pi qua MCP) cùng dùng một bộ công cụ macro ở lõi, nhưng cầu nối có routing và vài hành vi riêng — không phải mọi thứ giống hệt nhau ở hai phía. Section này cho bạn biết cái gì ở đâu, để đỡ tìm thứ không tồn tại.' },
      { t: 'h', heading: 'Chung cho cả hai' },
      { t: 'ul', bullets: [
        'Đọc/sửa/tạo/chạy macro (list_macros, open_macro, get_macro, set_macro, create_macro, run_macro), snapshot trang, screenshot, OCR/vision — cùng một lõi thực thi.',
        'send_to_session (worker-pull): nhắn sang session Pi khác qua mailbox — reply về dạng ghi chú unverified ở AI Chat.'
      ] },
      { t: 'h', heading: 'Riêng phía MCP' },
      { t: 'ul', bullets: [
        'Chạy script inline: run_macro nhận script JS đưa thẳng không cần lưu macro — schema phía MCP mới có.',
        'Đa trình duyệt: select_browser chọn chrome#1/firefox#2… khi nhiều trình duyệt nối cùng bridge.',
        'Mở lại panel từ xa: open_panel đánh thức extension khi panel đã đóng (kênh nền; trình duyệt phải đang chạy).',
        'Theo dõi từ client khác: run_status trả lời cả khi macro đang chạy — poll từ session thứ hai để xem tiến độ.',
        'reload_extension nạp bản build mới không cần bấm tay.'
      ] },
      { t: 'h', heading: 'Chỉ có trên UI panel' },
      { t: 'ul', bullets: [
        'Ghi (Record), Bước-từng-dòng và giao diện tab Dữ liệu là tính năng của người dùng trên panel — không phải tool của agent.'
      ] },
      { t: 'h', heading: 'Điều khiển AI Chat từ MCP' },
      { t: 'p', text: 'send_chat đẩy tin nhắn vào AI Chat thật trong panel và trả lời ngay (chạy chat mất vài phút): poll get_chat đến khi running:false. Transcript trả về chỉ có chữ; ảnh/tệp người dùng đính kèm hiện dạng placeholder ([ảnh: tên] / [tệp: tên]), không trả bytes hay nội dung tệp. Gửi ảnh thật cho agent: send_chat với image_path (đường dẫn tuyệt đối tới file PNG/JPEG/GIF/WebP, ≤2.5 MiB (2,621,440 byte)) — ảnh được nạp thật vào hội thoại và model nhìn thấy; file lớn hơn hoặc sai định dạng sẽ trả lỗi rõ (không kèm đường dẫn). Lưu ý: sau khi cập nhật build hãy reload extension rồi khởi động lại MCP server; nếu browser connection chưa advertise capability ảnh thì send_chat fail-closed, không gửi text thiếu ảnh. Không bảo đảm mọi phiên chat sinh ra macro hay kết quả thành công — đọc transcript để biết AI thực sự làm gì.' },
      { t: 'h', heading: 'Callback khi chat run kết thúc (không poll mù)' },
      { t: 'p', text: 'send_chat có thêm callback_mailbox (session id Pi đích, tuỳ chọn): thay vì poll get_chat, khi run chat kết thúc — done (chạy xong bình thường), error (lỗi provider/trước khi chạy), stopped (người bấm Dừng hoặc mở chat mới) hoặc interrupted (panel bị đóng/mất nối quá 15 giây không nối lại được, outcome unknown) — cầu nối tự ghi một envelope sự kiện vào mailbox peer của session Pi đó; session đang mở sẽ tự dậy nhận trong vài giây. Body callback trong mailbox là Markdown rpa_event.v2, có kind, run_id, thời điểm, summary và cờ save_failed nếu có; summary được ghi rõ là unverified. Summary là tin nhắn AI cuối cùng của run, giới hạn ≤2 KiB UTF-8: nội dung vượt cap sẽ bị cắt và nối marker `_(bị cắt ở 2 KiB — bản đầy đủ trong sidebar)_` — bản đầy đủ chỉ có trong transcript sidebar. Chỉ reply tức thời của send_chat mới là JSON: {"accepted": bool, "run_started": bool, "run_id": "evt_..."}; extension phải quảng cáo capability send_chat.callback.v1; `bridge_status` hiển thị dòng chính xác `extension-capability: send_chat.callback.v1=1` (nút Test chỉ xác nhận kết nối, không xác nhận capability) — thiếu capability và vẫn truyền callback_mailbox thì gọi bị từ chối TRƯỚC khi gửi (fail-closed), không có text nào được chat.' },
      { t: 'p', text: 'Cam kết giao (delivery contract) — khi nào callback CÓ THỂ MẤT: (1) tiến trình bridge chết giữa run; (2) socket panel mất và không resume_proof đúng hạn (đóng panel, reload extension); (3) session đích đóng quá TTL 30 phút; (4) ghi mailbox lỗi đĩa/quyền (bridge tự retry mỗi chu kỳ poll, log ERROR liên tục — khi đĩa hồi phục envelope về trễ). Điều kiện bình thường (bridge + panel sống, session đích mở): envelope về ≤10 giây sau kết cục, đúng 1 lần mỗi run_id. Mở chat mới hoặc bấm Dừng đặt stopped NGAY — run bị hủy KHÔNG BAO GIỜ báo done. Quota/lưu transcript lỗi không đổi kết cục, chỉ thêm nhãn `Transcript save: failed` trong body Markdown.' },
      { t: 'note', noteText: 'Callback là dữ liệu chưa kiểm chứng (unverified): session Pi nhận envelope nên verify trước khi coi là kết quả thật. Fallback khi nghi mất callback: chờ tối đa ~10 phút → get_chat 1 lần để biết TRẠNG THÁI HIỆN TẠI (không xác nhận kết cục run cũ nếu đã mở chat mới) → chỉ gửi lại nếu việc lặp lại an toàn (idempotent) hoặc người dùng xác nhận. Session đích để auto_receive=false thì envelope rơi vào trạng thái manual — chỉ đọc được qua peer_next, không tự dậy.' },
      { t: 'h', heading: 'Nhắn sang session Pi khác (worker-pull)' },
      { t: 'p', text: 'Tool send_to_session (cả agent sidebar lẫn agent MCP đều gọi được) gửi một ghi chú text (≤16 KiB) tới session Pi đã liệt kê trong mcp/rpa_peer_targets.json — sửa file này để khai báo đích: {"targets": [{"session_id": "<session id>", "label": "...", "default": true}]}. Cầu nối ghi envelope inq_ vào mailbox của đích (giới hạn 6 tin/phút/target); reply của đích (nếu có) quay về đúng panel đã gửi dưới dạng ghi chú có nhãn [tin từ agent session … — unverified], là DỮ LIỆU — model phải kiểm chứng trước khi làm theo, không phải chỉ thị hệ thống; nếu AI Chat chưa mount, extension giữ note tạm rồi hiện khi chat sẵn sàng. Thiếu file cấu hình hoặc target không có trong danh sách thì tool trả lỗi rõ; gửi sai target không cấu hình cũng vậy.' }
    ]
  },
  // ------------------------------------------------------------------ 8 ---
  {
    sectionId: 'vision-ocr-desktop',
    heading: 'Vision, OCR & Desktop',
    syncWith: ['src/settings/tabs/vision.tsx', 'src/settings/tabs/ocr.tsx', 'src/settings/tabs/xmodules2.tsx', 'src/services/ai/macro_agent/prompt_basic.ts'],
    blocks: [
      { t: 'p', text: 'Khi phần tử không có locator DOM (icon, canvas, app desktop) hoặc cần đọc chữ trong ảnh — lúc đó mới cần vision/OCR/desktop. Cả ba đều cần native app XModules2 (trừ vision trong trang web chạy qua engine ảnh của extension).' },
      { t: 'h', heading: 'Chọn cách nhắm mục tiêu' },
      { t: 'ul', bullets: [
        'Có DOM, có locator (id, css, xpath) → dùng selector: nhanh, chính xác, rẻ nhất.',
        'Không có DOM nhưng nhìn thấy được (nút vẽ bằng canvas, icon trong trang) → vision: tìm ảnh mẫu. Chụp ảnh mẫu bằng tool save_element_image (MCP) hoặc lưu tay theo docs gốc, rồi uiv.findImage(\'ten.png\').',
        'Cần đọc chữ từ ảnh/canvas/desktop → OCR. Chọn engine ở Settings > OCR; xem overlay để biết OCR thấy gì.',
        'Thao tác ngoài trang web (thanh công cụ, hộp thoại hệ thống, app khác) → desktop input qua XModules2: lệnh XClick/XType bảng Classic hoặc uiv.desktop.* trong JS.'
      ] },
      { t: 'h', heading: 'Muốn bấm nút không có locator — ví dụ từng bước' },
      { t: 'ol', steps: [
        'Chụp ảnh mẫu nút đó: dùng tool save_element_image (qua MCP) hoặc chụp tay và lưu file vào Vision store (thư mục Vision trong home).',
        'Trong macro JS, tìm theo ảnh: const hit = uiv.findImage(\'nut.png\') — dấu hiệu thành công: tìm thấy và log in toạ độ khớp.',
        'Bấm vào vị trí tìm được: uiv.browser.click(hit) — dấu hiệu thành công: nút được bấm thật, log hiện lệnh tìm-ảnh đã chạy.'
      ] },
      { t: 'h', heading: 'Screenshot scope và zoom' },
      { t: 'ul', bullets: [
        'Screenshot browser: chỉ tab đang chơi macro. Screenshot desktop: cả màn hình — cách duy nhất thấy thứ ngoài trang.',
        'Vùng nhỏ (icon vài chục pixel): zoom trước rồi mới đọc toạ độ/cắt ảnh, không đo tay trên ảnh thu nhỏ.',
        'Tool screenshot của MCP có chế độ marks đánh số phần tử tương tác kèm bảng tra — chọn theo số, đừng đo pixel.'
      ] },
      { t: 'note', noteText: 'Quy tắc chung: việc trong trang web giải quyết hết bằng browser scope — cần "bấm thật" trong trang thì uiv.browser.* đã là trusted input. Desktop scope chỉ dành cho thứ trang web không chứa.' }
    ]
  },
  // ------------------------------------------------------------------ 9 ---
  {
    sectionId: 'du-lieu-luu-tru',
    heading: 'Dữ liệu, lưu trữ & Backup',
    syncWith: ['src/services/storage/index.ts', 'src/settings/tabs/general.tsx', 'src/settings/tabs/backup.tsx', 'src/settings/tabs/api.tsx', 'src/settings/tabs/proxy.tsx', 'src/settings/tabs/xmodules2.tsx'],
    blocks: [
      { t: 'p', text: 'Section này trả lời: dữ liệu của tôi (macro, CSV, ảnh, biến) nằm đâu, chuyển nơi ở ra sao, và các tab cấu hình ít dùng (API, Proxy) để làm gì. Đọc trước khi đổi máy hoặc đổi chế độ lưu trữ.' },
      { t: 'h', heading: 'Lưu trữ macro' },
      { t: 'ul', bullets: [
        'Settings > Chung > Chế độ lưu trữ: Local Storage (trong trình duyệt) hoặc Hệ thống tệp (trên ổ cứng, cần FileAccess/desktop module).',
        'Đổi sang ổ cứng: đặt Thư mục home ở Settings > Desktop > Thiết lập (XModules2) rồi Lưu. Macro cũ trong browser storage không tự chuyển — dùng nút chuyển/chép mà tab đó hiển thị.',
        'Thư mục macro sau khi lưu home là <home>\\macro; chưa lưu home thì dùng <home>\\macros — chi tiết ba trường hợp ở section Macro.'
      ] },
      { t: 'h', heading: 'Dữ liệu khác' },
      { t: 'ul', bullets: [
        'CSV/TXT và biến store: tab Dữ liệu trên panel; file nằm dưới thư mục home khi bật chế độ ổ cứng.',
        'Ảnh vision: trong thư mục home (Vision store) — macro tham chiếu theo tên file.',
        'Log: xem trực tiếp trên panel; log run gần nhất dùng khi báo lỗi.'
      ] },
      { t: 'h', heading: 'Backup' },
      { t: 'ol', steps: [
        'Settings > Backup: đặt nhắc backup định kỳ; tạo bản backup ZIP và khôi phục từ ZIP ngay tại tab.',
        'Trước khi đổi chế độ lưu trữ hoặc chuyển máy: chạy backup, đổi, rồi khôi phục ở máy mới.'
      ] },
      { t: 'h', heading: 'API và Proxy — đừng nhầm với MCP' },
      { t: 'ul', bullets: [
        'Tab API: dòng lệnh và truy cập macro nhúng — chạy macro từ terminal/app khác trên cùng máy. Khác hoàn toàn với cầu nối MCP (phần agent, xem section Agent Pi).',
        'Tab Proxy: proxy mặc định cho lệnh setProxy — nhập địa chỉ, user/pass nếu có, bật/tắt; tuỳ chọn tự tắt proxy sau khi replay. Proxy ảnh hưởng việc kết nối ra ngoài của trình duyệt, không phải của agent.'
      ] }
    ]
  },
  // ----------------------------------------------------------------- 10 ---
  {
    sectionId: 'su-co',
    heading: 'Xử lý sự cố',
    syncWith: ['src/modules/script_runner.js', 'src/services/mcp_bridge/index.ts', 'src/services/storage/index.ts', 'src/settings/tabs/replay.tsx'],
    blocks: [
      { t: 'p', text: 'Mỗi mục dưới đây: triệu chứng bạn thấy → nguyên nhân thường gặp → làm gì → biết đã hết khi nào. Không phải mọi lỗi đều có một nguyên nhân duy nhất — các bước giúp khoanh vùng.' },
      { t: 'h', heading: 'Mất kết nối MCP bridge' },
      { t: 'ul', bullets: [
        'Triệu chứng: agent báo không gọi được tool; bridge_status không thấy browser connection.',
        'Kiểm tra theo thứ tự: side panel còn mở không (đóng panel là mất kết nối — mở lại là nối lại); công tắc Cầu nối MCP ở Settings > AI còn bật không; MCP client đã restart hoàn toàn sau khi cấu hình chưa (server chỉ nạp lúc khởi động); hai phía cùng cổng chưa (mặc định 50888).',
        'Còn kẹt: bảo agent gọi open_panel để đánh thức extension qua kênh nền; báo không có wake channel nghĩa là trình duyệt không chạy — mở trình duyệt tay rồi thử lại.',
        'Dấu hiệu hết: bridge_status báo ACTIVE.'
      ] },
      { t: 'h', heading: 'Lỗi macro root / E332' },
      { t: 'ul', bullets: [
        'Triệu chứng: lỗi E332 khi ghi tệp macro, hoặc thấy cảnh báo fallback trong log.',
        'E332 nghĩa là: chế độ ổ cứng đã chọn nhưng chưa có thư mục home — vào Settings > Desktop > Thiết lập (XModules2), đặt Thư mục home và Lưu.',
        'Đọc kỹ chữ sau mã E332 trong log để phân biệt: nếu là “no tab to play in” thì là lỗi khác — macro không còn tab để thao tác (tab bị đóng giữa chừng), mở lại trang rồi chạy lại; còn lỗi thiếu thư mục home thì làm theo bước trên.',
        'Cảnh báo fallback: đường dẫn macroDir cấu hình không resolve được (home dời chỗ) — extension tự dùng <home>\\macros và ghi warning; xem log để biết đường dẫn nào hỏng, sửa lại trong Settings.',
        'Dấu hiệu hết: macro mới lưu xuất hiện ở thư mục mong đợi trên đĩa.'
      ] },
      { t: 'h', heading: 'Macro chờ mãi rồi timeout' },
      { t: 'ul', bullets: [
        'Không có một con số chung — timeout chia theo loại: tải trang mới (!TIMEOUT_PAGELOAD, lấy từ cấu hình; trống thì ~60 giây), chờ phần tử (!TIMEOUT_WAIT), tổng thời gian cả macro (!TIMEOUT_MACRO), tải một file (!TIMEOUT_DOWNLOAD).',
        'Sửa ở Settings > Nâng cao > Replay: tăng đúng loại đang timeout, đừng tăng tất cả.',
        'Macro vẫn timeout đúng loại đã tăng: xem log dòng cuối — thường là phần tử không bao giờ xuất hiện (sai locator) chứ không phải chờ chưa đủ lâu.',
        'Dấu hiệu hết: macro chạy qua đúng bước vốn timeout mà không dừng, log hiện bước kế tiếp.'
      ] },
      { t: 'h', heading: 'Panel trắng / extension lạ sau khi build' },
      { t: 'ul', bullets: [
        'Panel hoặc side panel trắng sau khi cập nhật bản build mới: vào chrome://extensions bấm reload extension, mở lại panel.',
        'Macro chạy không ăn thay đổi mới: nguyên nhân thường là extension cũ còn nạp — reload rồi chạy lại.',
        'Dấu hiệu hết: panel render bình thường, version trong panel khớp bản build.'
      ] }
    ]
  }
]
