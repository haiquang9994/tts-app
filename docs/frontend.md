# Frontend

`static/app.js` — JS thuần, không build step, không `node_modules`. Toàn bộ trạng thái nằm ở
`localStorage`, server không biết gì về hàng đợi.

## Hàng đợi

`RunAudio` chạy một vòng `setInterval` 500ms làm hai việc mỗi nhịp:

- **`prefetch`** — lấy dòng đầu hàng đợi, gọi `/api/tts`, đẩy kết quả vào `base64_items`. Giữ sẵn
  tối đa 3 mục để phát liên tục không bị khựng.
- **`play_next`** — nếu chưa có audio nào đang phát thì lấy mục đầu ra phát.

Câu nối câu không đợi tick: `onended` hẹn phát câu kế tiếp sau đúng `SENTENCE_GAP_MS` (300ms).
Trước đây khoảng nghỉ phụ thuộc nhịp tick nên dao động 0-500ms.

Câu đang xử lý được lưu kèm hàng đợi, nên đóng tab giữa chừng không mất nội dung. Khoá lưu trữ
theo từng tab, xem mục [Tab](#tab).

## Tab

Thanh tab ở đầu trang: mỗi tab là một hàng đợi độc lập, **chỉ tab đang chọn được phát**. `RunAudio`
vẫn là một bộ phát duy nhất, `queue_texts`/`base64_items` là bản trong bộ nhớ của tab đang chọn.
Logic lưu trữ nằm ở `TabStore` (không đụng DOM/Audio, nhận `storage` làm tham số).

Ba loại khoá `localStorage`: `__tabs__` (`{order, active, seq}`), `__tab_<id>__` (`{name, queue}`) và
`__tab_items_<id>__` (audio đã sẵn sàng). Tối đa 8 tab, tên tối đa 20 ký tự. `seq` chỉ tăng nên id không
tái dùng; tên mặc định lấy số `Tab N` nhỏ nhất còn trống nên luôn nằm trong 1…8. Bản cũ chỉ có `__queue_texts__`/`__base64_items__`: lần tải đầu chúng
thành `Tab 1`, và chỉ bị xoá sau khi ghi khoá mới thành công.

**Chỉ tab đang chọn giữ audio.** Audio base64 rất nặng, giữ của mọi tab sẽ nhanh chạm hạn mức
`localStorage` (~5MB). Quay lại tab thì gọi lại `/api/tts`; server có cache đĩa nên rẻ.

Thứ tự chuyển tab (`switch_tab`) là bắt buộc:

1. `detach_media()` gỡ `onplay/onpause/onended/onerror` **trước** khi `pause()`. Sự kiện `ended`
   đến muộn sẽ `shift()` nhầm vào hàng đợi của tab mới.
2. Trả nội dung chưa đọc về đầu hàng đợi tab cũ theo thứ tự `items + loading_text + queue`
   (`TabStore.mergeUnread`). Câu đang phát dở đọc lại từ đầu câu.
3. `invalidate_inflight()`: tăng `generation`, huỷ request bằng `AbortController`, đặt lại `loading`.
4. Nạp tab mới và bật cờ `held`: chuyển tab xong **không tự phát**, bấm phát hoặc thêm nội dung mới
   mới chạy.

`generation` chặn phản hồi TTS về muộn: câu đang tải đã được trả về hàng đợi tab cũ ở bước 2 nên
phản hồi đó phải bị bỏ qua hoàn toàn, nếu không câu bị nhân đôi. Bảo vệ này phải phủ cả `.then`,
`.catch` **và `.finally`**: nếu `.finally` đặt lại `loading` thì lời gọi của tab mới đang chạy bị
mở đường cho một lời gọi song song.

Ô nhập và các nút "Xuống dòng", "Dịch", upload dùng chung cho mọi tab; nút xoá tất cả chỉ xoá tab
đang chọn. Tên tab do người dùng nhập nên thanh tab dựng bằng `createElement` + `textContent`.

Vòng lặp 500ms có nhược điểm là hao pin trên điện thoại. Viết lại theo hướng event-driven là việc
cố ý để lại cho sau.

## Ràng buộc phải giữ

**Hiển thị text gốc, không phải bản đã chuẩn hoá.** `base64_items` lưu `text` là chuỗi người dùng
nhập, không phải `res.text` từ server. Chuẩn hoá chỉ phục vụ việc đọc.

**Không dùng lookbehind trong regex.** Safari dưới 16.4 không hỗ trợ `(?<=...)` và sẽ ném
`SyntaxError` lúc phân tích file, làm chết toàn bộ script. Dùng `match()` với biểu thức bắt cả dấu
câu thay cho `split()` có lookbehind.

**Đặt lại `loading` ở CẢ nhánh lỗi** (đang làm trong `.finally`). Bỏ sót nhánh đó thì một lần hỏng
là hàng đợi kẹt cứng vĩnh viễn.

**Phân biệt lỗi thử lại được với lỗi không.** `isRetryable`: `429`, `5xx` và lỗi mạng thì trả câu
về đầu hàng đợi rồi backoff — mất mạng không được phép nuốt mất nội dung người dùng đã nhập. Còn
`4xx` khác (`413`, `422`) thì bỏ câu đó đi, vì thử lại bao nhiêu lần cũng hỏng y như vậy và sẽ lặp
vô hạn.

**Bọc mọi lần đọc ghi `localStorage` trong `try/catch`.** Chế độ riêng tư hoặc trình duyệt chặn
lưu trữ sẽ làm nó ném lỗi.

**Escape HTML khi render.** Hàng đợi và danh sách đã sẵn sàng được ghi bằng `innerHTML`.

**Giữ luồng âm thanh luôn mở (`AudioKeepAlive`).** Mỗi câu là một phần tử `<audio>` riêng, giữa
hai câu trình duyệt đóng luồng ra thiết bị. Tai nghe USB/Bluetooth có DAC riêng nên cho DAC ngủ,
câu sau phải đợi nó khởi động lại và mất 1-2 chữ đầu; loa onboard không bị. Một `AudioContext`
phát sóng 15 Hz biên độ 0.02 chạy song song để thiết bị không ngủ:

- **Mức tín hiệu đã đo trên tai nghe USB thật.** Nhiễu -80 dBFS không đủ: sau bộ chỉnh âm lượng
  nó gần như về 0, DAC coi là im lặng và vẫn ngủ. Biên độ 0.02 (~-34 dBFS) thì giữ được. Chọn
  15 Hz vì dưới ngưỡng nghe và tai nghe/loa nhỏ gần như không phát ra được.
- **Icon loa trên tab là không tránh được** khi luồng chạy: tín hiệu đủ lớn để DAC thức thì Chrome
  cũng coi là đang phát. Vì vậy luồng chỉ chạy khi đang phát hoặc giữa hai câu đã sẵn sàng nối
  tiếp nhau. Mới tải trang (chưa tạo `AudioContext`), bấm tạm dừng, hay hết câu sẵn sàng vì API
  chậm thì `suspend()` ngay — không có icon.
- **Warm-up trước khi phát.** Mọi lần phát đi qua `start_media`: luồng đang tắt thì `resume()`, đợi
  `KEEP_ALIVE_WARMUP_MS` (600ms) cho DAC thức rồi mới `play()`. Câu nối câu thì luồng vẫn chạy nên
  phát ngay, không thêm độ trễ. Bấm tạm dừng giữa lúc warm-up là huỷ.
- `resume()` có thể treo nếu trang chưa có thao tác nào, nên chỉ chờ tối đa 1 giây rồi cứ phát.
- Safari iOS có thể chặn `play()` sau warm-up vì nó không còn nằm trong thao tác của người dùng.

## Nút "Xuống dòng"

`autoWrap` gộp các câu liền nhau thành từng dòng, chỉ ngắt khi dòng vượt `MAX_WORDS_PER_LINE`
(50 từ) — không phải mỗi câu một dòng. Câu tự nó đã quá dài thì cắt tiếp ở dấu phẩy, cuối cùng mới
cắt cứng theo số từ. Dấu câu chỉ kết câu khi theo sau là khoảng trắng hoặc hết chuỗi, nên
"5.6", "3.12.4", "1,5" không bị cắt đôi. Xuống dòng có sẵn của người dùng được giữ nguyên.

Nút sửa thẳng nội dung trong ô nhập để người dùng xem lại và chỉnh trước khi thêm vào hàng đợi.

`autoWrap` được phơi ra `window.autoWrap` để kiểm thử tự động.

## Nút "Dịch"

Gọi `POST /api/translate` cho **cả đoạn một lần** rồi thay nội dung ô nhập, giống nút "Xuống
dòng". Dịch từng dòng sau khi đã cắt sẽ tốn nhiều lời gọi hơn hẳn và mất ngữ cảnh câu.

Trong lúc chờ, cờ `translating` khoá nút lại — không có cờ này thì bấm nhiều lần sẽ bắn nhiều
request song song và đốt hạn mức. Hỏng thì **giữ nguyên văn bản gốc** và chỉ hiện thông báo ở
`#status`: người dùng vẫn nghe được bản tiếng Anh.

Chi tiết về nhà cung cấp và cách giữ nguyên định danh: [translation.md](translation.md).

## Bộ lọc dòng

Trước khi gửi lên server, `prefetch` bỏ qua:

- Dòng không có chữ hay số nào (`/[a-zA-Z0-9]+/`)
- Dòng mở/đóng khối code (`isCodeFence`) — ` ```python ` *có* chữ nên lọt bộ lọc trên, lên tới
  server thì bị lọc sạch và trả `422`, làm nháy thông báo lỗi vô ích

## Giao diện sáng/tối

Màu nằm ở biến CSS trên `:root` trong `style.css`. Chưa chọn tay thì theo
`prefers-color-scheme`; nút ở góc phải trên (`#theme_btn`) ghi đè bằng
`data-theme="light|dark"` trên `<html>` và lưu vào `localStorage` khoá `__theme__`.
Chỉ có hai trạng thái, không có nút "trả về theo hệ thống".

**`theme.js` phải nạp đồng bộ trong `<head>`**, không phải cuối `<body>` như `app.js`: nó gán
`data-theme` trước khi trang được vẽ, nếu không người dùng chọn "tối" sẽ thấy nháy nền trắng.

Bộ màu tối được khai báo **hai lần** trong `style.css` (chọn tay và theo hệ điều hành) — sửa màu
thì sửa cả hai chỗ. Màu mới phải đi qua biến, không hard-code lại.

## Kiểm thử

Không có test runner cho JS. Hai cách đang dùng:

```bash
node --check static/app.js     # kiểm tra cú pháp
```

Với `autoWrap`, trích phần thuật toán ra file tạm rồi chạy bằng node với bộ ca cụ thể — kiểm cả
"không dòng nào vượt giới hạn" lẫn "không mất chữ nào". Với luồng đầy đủ, lái Playwright vào
trang thật và kiểm tra `runAudio.queue_texts`, `runAudio.base64_items`, `runAudio.loading`.
