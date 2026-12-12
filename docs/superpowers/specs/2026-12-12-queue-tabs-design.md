# Thiết kế: Nhiều tab, mỗi tab một hàng đợi riêng

Trạng thái: **bản nháp, chờ duyệt** (chưa có plan, chưa có code).

## 1. Mục đích

Hiện chỉ có một hàng đợi và một bộ phát. Khi hàng đợi đang chứa nội dung rất dài, muốn nghe nhanh
một đoạn khác thì chỉ còn cách xoá hết hoặc mở trình duyệt khác (hai tab cùng trình duyệt dùng chung
`localStorage` nên đạp lên nhau).

Giải pháp: thanh tab ở đầu trang. Mỗi tab là một hàng đợi độc lập. Chuyển tab thì bộ phát chuyển
sang hàng đợi của tab đó, hàng đợi của tab cũ được giữ nguyên.

## 2. Mục tiêu / Ngoài phạm vi

Mục tiêu:

- Tạo, chuyển, đổi tên, đóng tab. Mỗi tab có hàng đợi riêng, tồn tại qua lần tải lại trang.
- Chuyển tab không mất nội dung nào, kể cả câu đang phát dở và câu đang tải.
- Dữ liệu cũ của người dùng hiện tại được giữ: lần tải đầu tiên sau nâng cấp, hàng đợi cũ thành tab 1.
- Không đổi backend, không đổi API.

Ngoài phạm vi (cố ý):

- Phát nhiều tab cùng lúc. Chỉ tab đang chọn được phát.
- Đồng bộ giữa hai cửa sổ trình duyệt (sự kiện `storage`). Hiện cũng chưa có.
- Nhớ vị trí phát trong câu. Quay lại tab thì câu đang dở đọc lại từ đầu câu.
- Kéo thả sắp xếp tab, chuyển dòng giữa các tab.

Điều không được xảy ra: mất nội dung đã nhập; hai tab phát chồng lên nhau; sự kiện âm thanh
của tab cũ làm hỏng trạng thái tab mới.

## 3. Mô hình dữ liệu

`localStorage`, mọi lần đọc/ghi bọc `try/catch` như hiện tại:

| Khoá | Nội dung |
|---|---|
| `__tabs__` | `{ order: [id...], active: id, seq: số }` — `seq` tăng dần để đặt id và tên mặc định, không tái dùng |
| `__tab_<id>__` | `{ name, queue: [text...] }` |
| `__tab_items_<id>__` | `[{ text, base64, name }...]` — **chỉ tab đang chọn mới có**, xem 4.2 |

Khoá cũ `__queue_texts__` và `__base64_items__` chỉ còn dùng để di chuyển dữ liệu (mục 6).

## 4. Hành vi

### 4.1 Giao diện

- Thanh tab nằm trên khối nhập liệu: mỗi tab là một nút có tên, số dòng còn chờ (ẩn khi bằng 0),
  tab đang chọn được tô đậm; cuối thanh là nút `+`.
- Mỗi tab có nút `×` để đóng. Tab cuối cùng không đóng được. Đóng tab còn nội dung thì hỏi xác nhận.
- Đổi tên: nhấp đúp (điện thoại: giữ lâu) rồi nhập qua `prompt()`. Tên tối đa 20 ký tự.
- Tối đa 8 tab; `+` bị khoá khi đủ.
- Ô nhập, nút "Xuống dòng", "Dịch", upload file dùng chung cho mọi tab. Nội dung ô nhập **không**
  theo tab. "Thêm" luôn thêm vào tab đang chọn.
- Các khối "Ready to read" và "Queues" chỉ hiển thị dữ liệu của tab đang chọn.
- Nút xoá tất cả chỉ xoá tab đang chọn.
- Tên tab mặc định: `Tab 1`, `Tab 2`, ... theo `seq`.
- Hỗ trợ bàn phím và `role="tablist"`/`role="tab"`/`aria-selected`.

### 4.2 Chuyển tab

Thứ tự bắt buộc, vì bộ phát hiện tại giữ trạng thái trong bộ nhớ và trong các closure:

1. Gỡ `onplay`, `onpause`, `onended`, `onerror` của audio đang phát rồi mới `pause()`. Nếu không,
   một sự kiện `ended` đến trễ sẽ `shift()` nhầm vào hàng đợi của tab mới.
2. Trả nội dung chưa đọc về đầu hàng đợi của tab cũ, theo đúng thứ tự:
   `[text của các item đã tải] + [loading_text nếu có] + [phần queue còn lại]`.
   Câu đang phát cũng nằm trong danh sách đó nên sẽ đọc lại từ đầu câu.
3. Xoá `base64_items` của tab cũ khỏi bộ nhớ và khỏi `localStorage`. Lý do: audio base64 rất nặng,
   giữ audio của mọi tab sẽ nhanh chạm hạn mức ~5MB. Giữ nguyên quy tắc "chỉ tab đang chọn có audio".
   Dùng lại thì gọi lại `/api/tts`, và server có cache đĩa nên lần gọi lại rẻ.
4. Đặt `media`, `starting`, `next_at`, `backoff_until` về trạng thái ban đầu; `keep_alive.sleep()`.
5. Nạp hàng đợi của tab mới; vòng `tick` tự prefetch như hiện tại.
6. Lưu `active`.

**Yêu cầu riêng cho lời gọi TTS đang bay:** `text` đang tải đã được trả về hàng đợi của tab chủ ở
bước 2, nên phản hồi (thành công hay lỗi) về muộn phải bị **bỏ qua hoàn toàn**, nếu không câu đó
bị nhân đôi. Cách làm: một bộ đếm `generation` tăng mỗi lần chuyển/đóng tab; mỗi lời gọi ghi lại giá
trị lúc bắt đầu, về mà lệch thì không đụng vào `base64_items`, `backoff_until`, và cả `.finally`
cũng không được đặt lại `loading` (lúc đó có thể một lời gọi của tab mới đang chạy). Ngay lúc
chuyển tab, `loading` và `loading_text` được đặt lại để tab mới prefetch được liền.

### 4.3 Tạo / đóng / đổi tên

- Tạo tab: thêm vào cuối `order`, chuyển sang tab mới theo quy trình 4.2.
- Đóng tab đang chọn: chuyển sang tab liền kề (ưu tiên bên trái) theo 4.2, rồi xoá khoá của tab bị đóng.
  Đóng tab không chọn: xoá khoá, không đụng bộ phát.
- Đổi tên: chỉ ghi `__tab_<id>__`.

## 5. Quyết định của tôi (cần bạn kiểm)

1. **Chuyển tab xong không tự phát**; bấm nút phát mới chạy. Lý do: chuyển tab để xem hay sửa thì
   không nên bất ngờ có tiếng. Cần thêm một cờ chặn trong `play_next`. Nếu muốn tự phát giống hành vi
   "thêm vào là phát" hiện tại, bỏ cờ này là xong.
2. Ô nhập dùng chung cho mọi tab (không lưu theo tab).
3. Tối đa 8 tab, tên tối đa 20 ký tự, đổi tên bằng `prompt()` cho đơn giản.
4. Nút xoá tất cả chỉ xoá tab đang chọn, không hỏi xác nhận (giữ như hiện tại).
5. Logic quản lý tab nằm trong `static/app.js` (không tách file, không build). Phơi `window.TabStore`
   ra cho kiểm thử như `window.autoWrap` đang làm.
6. Mọi chỗ đặt tên và chữ hiển thị dùng từ trung tính: `tab`, `queue`, `item`, "Tab 1". Không có
   từ nào gắn với một loại nội dung cụ thể.

## 6. Di chuyển dữ liệu

Khi tải trang mà chưa có `__tabs__`:

1. Tạo tab `Tab 1` với `queue` lấy từ `__queue_texts__`.
2. Chuyển `__base64_items__` thành `__tab_items_<id>__` của tab đó.
3. Ghi `__tabs__`, **sau đó** mới xoá hai khoá cũ. Ghi lỗi giữa chừng thì lần tải sau vẫn còn khoá cũ để thử lại.

## 7. Kiểm thử

Không có test runner JS, nên giữ cách hiện tại:

- `node --check static/app.js`.
- Tách logic thuần của tab (tạo, đóng, thứ tự khôi phục nội dung khi chuyển, di chuyển dữ liệu cũ)
  thành hàm không đụng DOM/Audio, chạy bằng node với các ca: không mất dòng nào sau chuyển tab;
  đúng thứ tự `items + loading + queue`; đóng tab cuối bị từ chối; di chuyển dữ liệu cũ đúng.
- Playwright cho luồng thật: thêm nội dung ở tab 1, sang tab 2 thêm đoạn khác, quay lại tab 1 kiểm tra
  hàng đợi còn nguyên và không có hai audio phát cùng lúc; tải lại trang kiểm tra khôi phục.
- Ca bắt buộc: chuyển tab **trong lúc** một lời gọi `/api/tts` đang bay (làm chậm route) rồi kiểm tra
  câu đó nằm đúng đầu hàng đợi của tab chủ.

## 8. Tài liệu cần cập nhật

`docs/frontend.md` (mục Hàng đợi, thêm mục Tab và các ràng buộc ở 4.2), phần Architecture/Frontend
trong `CLAUDE.md` nếu thấy cần.

## 9. Việc để lại cho người làm

Kiểu dáng thanh tab trong `style.css` (dùng biến màu, nhớ hai bộ màu tối), cách cuộn ngang khi tab
nhiều trên màn hình hẹp, chi tiết hộp xác nhận khi đóng tab.
