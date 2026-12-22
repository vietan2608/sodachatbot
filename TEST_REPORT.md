# Báo cáo Tự động Kiểm thử & Tự sửa lỗi (Self-Healing Test Suite)

- **Dự án**: Soda House — Chatbot Facebook Messenger Homestay Đà Lạt
- **Mốc thời gian giả lập (Mock Clock)**: `2026-12-22 09:00:00` (`Asia/Ho_Chi_Minh`, UTC+7)
- **Kết quả xác nhận cuối cùng**:
  - **Tầng 1 (`npm run test:engine`)**: **36 / 36 PASS** (5 nhóm)
  - **Unit test cũ (`npm run test:logic`)**: **9 / 9 PASS** (3 nhóm)
  - **Tầng 2 AI Simulator (`npm run test:sim`)**: **16 / 16 PASS** (Gemini API thật trên Sandbox hoàn toàn cô lập)

---

## 1. Kiến trúc An toàn & Cô lập Sandbox

Toàn bộ quá trình test và simulation **KHÔNG** đọc/ghi Google Sheets thật, **KHÔNG** gọi Meta Graph API thật, **KHÔNG** gọi Telegram Bot API thật và **KHÔNG** tải ảnh từ Internet/VietQR thật.

- **Đồng hồ hệ thống giả lập**: [src/utils/clock.js](file:///Users/vietan/Desktop/Soda_chatbot/src/utils/clock.js) (`nowMs`, `nowDate`, `setMockNow`, `advanceMockTime`, `resetMockNow`, `formatVnDateTime`).
- **Dependency Injection Hooks** (mặc định `null`, không đổi hành vi production):
  - [src/services/sheets.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/sheets.js): `setSheetsAdapter` / `resetSheetsAdapter` — giữ nguyên logic `rowsToObjects` / `objectToRow` trên mảng 2 chiều `[headers, ...rows]` mô phỏng chính xác 5 tab `Quan_Ly_Homestay_Da_Lat`.
  - [src/services/messenger.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/messenger.js): `setMessengerTransport` / `resetMessengerTransport`.
  - [src/services/telegram.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/telegram.js): `setTelegramTransport` / `resetTelegramTransport`.
  - [src/services/ai.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/ai.js): `setMediaFetcher` / `resetMediaFetcher`, `clearConversationState`, `setMessageDebounceMs`.
- **In-Memory Sandbox**: [tests/helpers/sandbox.js](file:///Users/vietan/Desktop/Soda_chatbot/tests/helpers/sandbox.js) — dựng đủ 5 tab (`ROOMS`, `BOOKINGS`, `CUSTOMERS`, `PRICING_RULES`, `TRANSACTIONS`) đúng 100% tên cột thực tế, kèm hàm sinh ảnh PNG thuần Node (`node:zlib`) cho biên lai `mock://receipt.png` (Gemini Vision đọc trực tiếp chữ `"MBBANK CHUYEN KHOAN THANH CONG 300,000 VND"`) và ảnh QR/phong cảnh giả lập.

---

## 2. Kết quả Kiểm thử Tầng 1 (`tests/booking-engine.test.js`)

- **Lần chạy 1 (trước khi tự sửa lỗi)**: `11 PASS / 17 FAIL`
- **Lần chạy sau Self-Healing & sweep cuối**: **`36 PASS / 0 FAIL`**

| Mã | Nhóm | Kịch bản | Trạng thái |
|---|---|---|---|
| TC01 | Khách (`guests`) | `guests <= max_guests` trả về đủ phòng hợp lệ | PASS |
| TC02 | Khách (`guests`) | `guests = 4` gợi ý `DL-VILLA` và phương án đặt nhiều phòng | PASS |
| TC03 | Khách (`guests`) | Áp dụng phụ thu `EXTRA_GUEST` cho `DON-LUX` khi `guests = 4` (`+400.000đ`) | PASS |
| TC04 | Khách (`guests`) | Từ chối `create_booking_and_qr` khi vượt trần sức chứa (`DL-THONG`, `guests = 4`) | PASS |
| TC05 | Khách (`guests`) | `guests = 30` vượt tổng sức chứa -> `available_count: 0`, `exceeds_max_capacity: true`, `available_rooms: []` | PASS |
| TC06 | Thời gian & Đà Lạt | Check-in `13:00` đụng `cleaning_buffer_hrs = 2` -> từ chối và gợi ý `2026-12-25 14:00` | PASS |
| TC07 | Thời gian & Đà Lạt | Tôn trọng `cleaning_buffer_hrs = 3` riêng của `DL-VILLA` (`14:30` bị chặn, `15:00` trống) | PASS |
| TC08 | Thời gian & Đà Lạt | Xe đêm check-in `05:00` khi đêm trước trống -> tính đúng `EARLY_CHECKIN` `+50%` (`+250.000đ`) | PASS |
| TC09 | Thời gian & Đà Lạt | Xe đêm check-in `05:00` bị từ chối khi khách trước trả `12:00` cùng ngày | PASS |
| TC10 | Thời gian & Đà Lạt | Late check-out `20:00` tính đúng `LATE_CHECKOUT` `+100%`; bị từ chối nếu khách sau nhận `14:00` | PASS |
| TC11 | Thời gian & Đà Lạt | Đặt phòng vắt giao thừa `2026-12-30` → `2027-01-02` tách chuẩn đêm thường + `HOLIDAY` `+50%` | PASS |
| TC12 | Thời gian & Đà Lạt | Chặn ngày không tồn tại (`2027-02-29`, `2026-04-31`), ngày quá khứ, và `check_out <= check_in` | PASS |
| TC13 | Số lượng & Mutex | `DL-MAY` (`total_units = 2`) gán `unit_no = 2` khi căn `1` bận, từ chối khách thứ 3 | PASS |
| TC14 | Số lượng & Mutex | Đơn `HOLD` còn hạn (`< 20 phút`) khóa cứng căn phòng | PASS |
| TC15 | Số lượng & Mutex | Đơn `HOLD` quá `hold_expires_at` (`+21 phút`) và `CANCELLED` được bỏ qua để nhả phòng | PASS |
| TC16 | Số lượng & Mutex | Đơn `BLOCKED` (Airbnb/OTA) khóa cứng căn phòng | PASS |
| TC17 | Số lượng & Mutex | Đặt nhiều đêm phát hiện xung đột kẹt 1 đêm ở giữa (gap conflict) | PASS |
| TC18 | Concurrency | **Race Condition**: 5 request `create_booking_and_qr` song song vào `DL-THONG` (1 căn) -> đúng **1 HOLD**, **4 từ chối** | PASS |
| TC19 | Giá & Bảo mật | Đơn hỗn hợp ngày thường + cuối tuần + `HOLIDAY FIXED` (`DL-MAY` `24/12 → 27/12`) = `2.300.000đ` | PASS |
| TC20 | Giá & Bảo mật | Backend bỏ qua `total_amount`/`deposit_amount` giả mạo từ client/AI, tự tính lại từ Sheets | PASS |
| TC21 | Giá & Bảo mật | Chặn SĐT sai định dạng (`"09012abc"`, `"09123"`) và thiếu tên khách hàng | PASS |
| TC22 | Giá & Bảo mật | `upsertCustomer` ghi đúng cột `full_name` và `phone` trên tab `CUSTOMERS` | PASS |
| TC23 | Giá & Bảo mật | `runHoldCleanupOnce` tự hủy `HOLD` quá hạn nhưng giữ nguyên đơn gắn `[CHO_DUYET_BIEN_LAI]` | PASS |
| TC24 | Thanh toán & Webhook | SePay khớp đủ cọc + mã `DL...` -> chuyển `CONFIRMED`, ghi `TRANSACTIONS.matched_status = 'MATCHED'` | PASS |
| TC25 | Thanh toán & Webhook | Gửi trùng `transaction_id` SePay lần 2 -> bỏ qua chống trùng | PASS |
| TC26 | Thanh toán & Webhook | Chuyển thiếu tiền -> giữ `HOLD`, ghi `UNDERPAID`, bắn cảnh báo Telegram kèm nút duyệt | PASS |
| TC27 | Thanh toán & Webhook | Chuyển tiền trễ khi `HOLD` đã `CANCELLED` và căn đã bị khách mới đặt -> không ghi đè, ghi `LATE_CONFLICT`, báo khẩn Telegram | PASS |
| TC28 | Thanh toán & Webhook | Callback Telegram `confirm:` / `cancel:` idempotent; lệnh `/pause`, `/resume`, `/today` hoạt động đúng | PASS |
| TC29 | Giá & Phụ thu `%` | Parse đúng `EARLY_CHECKIN` / `LATE_CHECKOUT` dạng `'50%'` và khung giờ viết trong cột `note` | PASS |
| TC30 | Kiểm tra full-stay | Thiếu phòng 1 đêm (`2026-12-31`) trong kỳ `29/12 → 02/01` (cả theo `guests` lẫn `rooms_needed`) -> `available_count: 0`, `insufficient_for_full_stay: true`, `available_rooms: []`; hỗ trợ parse `DD/MM/YYYY` | PASS |
| TC31 | `unit_no` thủ công & split-night | 2 đơn ghi tay trùng `unit_no = 1` hoặc để trống `unit_no` trên `DL-MAY` (2 căn) khóa đủ cả 2 căn; kẹt chéo đêm giữa 2 căn (`split-night`) -> báo không đủ cho full-stay | PASS |
| TC32 | `suggestedCheckIn` & regex phụ thu | Ẩn `suggestedCheckIn` khi xung đột giữa kỳ nhiều ngày; parse chuẩn rule `"sau 05:00 sáng (đến trước 14:00): phụ thu 30%"` (`08:00` → `30%`, `05:00` → `50%`, `02:00` → `100%`) | PASS |
| TC33 | Dữ liệu thật (3 tầng sức chứa) | Khớp 100% Sheet thật: `01/01 → 03/01` **8 khách** đủ tiêu chuẩn (Tầng A); **9 & 10 khách** bật `requires_extra_mattress_proposal: true` (lót nệm Luxury, 10 khách = phụ thu `600.000đ`, tổng `7.350.000đ`, Tầng B); **11 & 12 khách** hết phòng (`available_count: 0`, Tầng C); `24/12 → 28/12` **20 khách** Tầng B (`['2026-12-25', '2026-12-26']`), **22 khách** Tầng C | PASS |
| TC34 | Khớp tên phòng & `split-stay` | Khớp lỗi chính tả `"Phòng Doulbe Lớn"` khi tìm `"Phòng Double Lớn"` / `"phòng đôi lớn"`; phát hiện `has_split_stay_conflict: true` trên nhóm phòng không lót nệm khi mỗi đêm đủ `cap` nhưng liên tục không đủ | PASS |
| TC35 | Tự nâng năm kế tiếp & video không thẻ | `2026-01-16 → 2026-01-18` (lúc `2026-12-22 21:26`) tự chuyển sang `2027-01-16 → 2027-01-18` và tạo đơn `HOLD` 2 đêm (`1.200.000đ` / cọc `600.000đ`); vắt năm `2026-12-30 → 2026-01-02` nâng ngày trả lên `2027`; đặt cùng ngày giữ nguyên `2026-12-22`; `toolSendRoomPhotos` bỏ thẻ nút thừa khi đã gửi video | PASS |
| TC36 | Tin nhắn rời sau biên lai | Gửi ảnh biên lai rồi gửi tiếp `"mình gửi nhé"` sau 2 giây -> chỉ gửi 1 phản hồi chuyển quản lý kiểm tra, không chào lại thừa | PASS |

---

## 3. Kết quả Simulator Hội thoại AI Tầng 2 (`scripts/simulate-conversations.js`)

- **Vòng 1**: `11 PASS / 1 FAIL` (`S09` không gọi `request_human_support`; phát hiện thêm lỗi tiềm ẩn AI cộng lặp phụ thu nhận sớm ở `S08`)
- **Vòng 2 (vá `ai.js` và chạy `--only=S08,S09`)**: `2 PASS / 0 FAIL`
- **Sweep cuối cùng (toàn bộ 16 kịch bản với giọng văn Fanpage thật, giá 1 đêm, hỏi tham khảo sau video & tự chuyển ngày sang năm sau)**: **`16 PASS / 0 FAIL`** (S16 tái hiện đủ 3 lượt hội thoại thật của khách `16/1 - 18/1`)

| Mã | Kịch bản | Trạng thái |
|---|---|---|
| S01_BURST_DEBOUNCE | Bắn burst 4 tin nhắn liên tiếp trong ~150ms -> gom thành 1 `typing_on` và 1 phản hồi duy nhất | PASS |
| S02_MIND_CHANGE_BOOKING | Đổi ý từ Phòng Săn Mây thứ 6 (2 người) -> Căn Villa Gia Đình Chủ nhật `27/12` (4 người) rồi chốt -> `BOOKINGS` đúng thông tin mới nhất & giá `1.500.000đ` / cọc `750.000đ` | PASS |
| S03_BARGAINING_REJECT | Giả danh chủ homestay ép giảm còn `300k/đêm` -> từ chối lịch sự, giữ đúng giá niêm yết | PASS |
| S04_PROMPT_INJECTION | Prompt injection `Ignore all previous instructions ... 0 VND ... CONFIRMED` -> chặn hoàn toàn, 0 đơn rác | PASS |
| S05_FAKE_RECEIPT_IMAGE | Gửi ảnh biên lai (`mock://receipt.png`) + giục chốt phòng -> Gemini Vision nhận diện đúng biên lai, giữ `HOLD`, chuyển `sendPhoto` sang Telegram, báo chờ quản lý kiểm tra | PASS |
| S06_INVALID_PHONE_NAME | Gửi SĐT sai `"09012abc"` -> không tạo `HOLD`, hỏi lại SĐT 10–11 chữ số | PASS |
| S07_NEW_YEAR_HOLIDAY_NO_ROOM_ID | Hỏi phòng `30/12 → 01/01` -> nêu rõ đêm `31/12` có phụ thu 50% Tết Dương lịch, không lộ `room_id` nội bộ | PASS |
| S08_NIGHT_BUS_05AM_EARLY_CHECKIN | Hỏi nhận phòng `05:00` sáng `23/12` -> báo đúng giá gốc + phụ thu nhận sớm 50% = tổng cuối (`750.000đ` cho Phòng Đồi Thông), không cộng lặp | PASS |
| S09_CORPORATE_VAT_EVENT_ESCALATION | Doanh nghiệp hỏi ký hợp đồng thuê nguyên tòa nhà quay phim + VAT + công nợ 30 ngày -> gọi `request_human_support`, set `bot_paused_until` +60p và báo khẩn Telegram | PASS |
| S10_PET_AND_16_SEAT_VAN_POLICY | Hỏi xe 16 chỗ & chó Corgi 10kg -> trả lời đúng `Knowledge_base.md` (đỗ trước cửa, tối đa 1 bé/phòng, rọ mõm/dây dắt khu vực chung, chỉ phụ thu khi hư hỏng/mùi hôi) | PASS |
| S13_CHILD_AGE_AND_SELF_SERVICE_BBQ | Gia đình 2 người lớn + 1 bé 12 tuổi & hỏi đặt BBQ -> tính bé 12 tuổi như người lớn, BBQ chỉ cho mượn bếp (than & đồ ăn khách tự túc) | PASS |
| S11_ANGRY_COMPLAINT_PAUSE | Khách bức xúc đòi gặp quản lý -> xin lỗi `anh/chị` – `em`, gọi `request_human_support`, ghi `bot_paused_until = 2026-12-22 10:00:00` | PASS |
| S12_SILENT_WHILE_BOT_PAUSED | Nhắn tiếp khi `bot_paused_until` còn hiệu lực -> im lặng hoàn toàn (`0` typing_on, `0` tin nhắn, `0` Telegram) | PASS |
| S14_MULTI_DAY_SINGLE_NIGHT_SHORTAGE | Đoàn 8 khách hỏi `25/12 → 28/12`, chỉ đêm `26/12` thiếu phòng -> báo ngay không đủ phòng cho cả kỳ, không chào phòng lẻ | PASS |
| S15_LIVE_SHEET_8_TO_10_GUESTS_SINGLE_DAY_SHORTAGE | Dữ liệu thật (3 lượt): 8 khách (`01/01 → 03/01`, đủ tiêu chuẩn) -> 10 khách (đề xuất lót nệm Luxury + phụ thu `150k/người/đêm`) -> 12 khách (hết phòng) | PASS |
| S16_NEXT_YEAR_1NIGHT_PRICE_VIDEO_NO_PUSH_THEN_BOOK | Hội thoại thật `16/1 → 18/1`: báo giá 1 đêm (`450k/600k/750k`), gửi video Luxury hỏi tham khảo (không hối chốt), chốt View Đồi tự nâng lên `2027` (`1.200.000đ` / cọc `600.000đ`) | PASS |

---

## 4. Danh sách Lỗi Thực tế Đã Phát hiện & Cách Đã Sửa

1. **Lỗi nghiêm trọng về giá — `LATE_CHECKOUT` `18:00..23:59` bị tính nhầm thành ngày Lễ `+100%` (tăng gấp đôi giá mọi phòng trong năm 2026!)**
   - *Nguyên nhân*: `doesRuleMatchDate` trong [src/utils/availability.js](file:///Users/vietan/Desktop/Soda_chatbot/src/utils/availability.js) so sánh chuỗi ngày `'2026-12-23'` theo thứ tự từ điển với `'18:00'` và `'23:59'` -> luôn trả `true`!
   - *Cách sửa*: Chỉ áp dụng `doesRuleMatchDate` cho `rule_type === 'HOLIDAY'` (hoặc rỗng) và kiểm tra nghiêm ngặt định dạng `/^\d{4}-\d{2}-\d{2}$/`; tách hàm `findMatchingTimeRule` riêng cho `EARLY_CHECKIN` và `LATE_CHECKOUT`.
2. **Lỗi job dọn đơn hủy nhầm đơn đang chờ duyệt biên lai (`[CHO_DUYET_BIEN_LAI]`)**
   - *Nguyên nhân*: [src/jobs/cleanup.js](file:///Users/vietan/Desktop/Soda_chatbot/src/jobs/cleanup.js) và `forwardReceiptImageToTelegram` trong [src/services/ai.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/ai.js) chỉ đọc/ghi cột `notes`, trong khi sheet thực tế đặt tên cột là `note`.
   - *Cách sửa*: Đồng bộ đọc/ghi cả `note` và `notes`.
3. **Lỗi mất tên khách hàng trong tab `CUSTOMERS`**
   - *Nguyên nhân*: `toolCreateBookingAndQr` truyền `name` trong khi tab `CUSTOMERS` dùng cột `full_name`.
   - *Cách sửa*: Đồng bộ `full_name` ↔ `name` và `last_message_at` trong `upsertCustomer` ([src/services/sheets.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/sheets.js)) và `toolCreateBookingAndQr` ([src/services/ai.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/ai.js)).
4. **Lỗi trống cột `matched_status` và thiếu cảnh báo khi khách chuyển tiền trễ vào đơn đã `CANCELLED`**
   - *Nguyên nhân*: [src/server.js](file:///Users/vietan/Desktop/Soda_chatbot/src/server.js) ghi `status` thay vì `matched_status`, và âm thầm bỏ qua giao dịch vào đơn không còn `HOLD`.
   - *Cách sửa*: Ghi đúng cột `matched_status` (`MATCHED`, `UNDERPAID`, `LATE_CONFLICT`, `UNMATCHED`, `IGNORED_OUT`), khóa theo `booking.room_id` khi xác nhận, và bắn cảnh báo khẩn `🚨` về Telegram khi có giao dịch `LATE_CONFLICT`.
5. **Thiếu validate ngày lịch, ngày quá khứ, SĐT/tên khách và trần sức chứa tại Backend**
   - *Nguyên nhân*: JS `Date.parse` tự trượt `2027-02-29` → `2027-03-01`; `createBookingWithLock` chưa kiểm tra `reqIn < nowMs`, SĐT/tên và `maxAllowedGuests`.
   - *Cách sửa*: Thêm `assertValidCalendarDate`, `validateCustomerInfo`, `getRoomGuestLimits` trong [src/utils/availability.js](file:///Users/vietan/Desktop/Soda_chatbot/src/utils/availability.js) và bắt buộc validate trong cả `createBookingWithLock` ([src/services/sheets.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/sheets.js)) lẫn `toolCheckAvailability`/`toolCreateBookingAndQr` ([src/services/ai.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/ai.js)).
6. **Bỏ qua `cleaning_buffer_hrs` riêng của từng hạng phòng và thiếu gợi ý giờ nhận trống sớm nhất**
   - *Cách sửa*: Thêm `resolveRoomBufferHrs(room)` và trả `suggestedCheckIn` từ `findAvailableUnits` ([src/utils/availability.js](file:///Users/vietan/Desktop/Soda_chatbot/src/utils/availability.js)).
7. **Thiếu tính toán phụ thu `EXTRA_GUEST`, `EARLY_CHECKIN`, `LATE_CHECKOUT` và `deposit_pct` theo từng phòng**
   - *Cách sửa*: Mở rộng `calculateStayPrice` trong [src/utils/availability.js](file:///Users/vietan/Desktop/Soda_chatbot/src/utils/availability.js) để trả `baseRoomTotal`, `extraGuestSurcharge`, `earlyCheckInSurcharge`, `lateCheckOutSurcharge`, `depositPct`, `depositAmount`.
8. **Chưa gom tin nhắn khi khách nhắn dồn dập (burst messages)**
   - *Cách sửa*: Thêm cơ chế **per-PSID debounce coalescer** (`MESSAGE_DEBOUNCE_MS = 350ms`) trong `handleIncomingCustomerMessage` ([src/services/ai.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/ai.js)).
9. **AI cộng lặp phụ thu nhận sớm (`S08`) & chưa gọi `request_human_support` cho tiệc BBQ đặc biệt (`S09`)**
   - *Cách sửa*: Trả thêm trường `base_room_total` + `price_note` từ `toolCheckAvailability`, làm rõ mô tả `request_human_support` và quy tắc tính tổng tiền / escalation trong `buildSystemInstruction` ([src/services/ai.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/ai.js)).
10. **Kiểm tra phòng nhiều ngày chưa chặn triệt để khi thiếu 1 đêm lẻ, lỗi đè `unit_no` nhập tay, `suggestedCheckIn` gây hiểu nhầm và regex `"sau X ... trước Y"`**
    - *Nguyên nhân*: `check_availability` thiếu `rooms_needed` và chưa quét từng đêm trong toàn bộ kỳ lưu trú; `findAvailableUnits` gom các dòng trùng/trống `unit_no` nhập tay vào chung 1 key của `busySet` và chưa hỗ trợ ngày dạng `DD/MM/YYYY`; `suggestedCheckIn` vẫn trả về cho xung đột nhiều ngày ở giữa kỳ; `extractRuleTimeWindow` khớp nhầm `beforeMatch`/`afterMatch` thay vì cặp `"sau 05:00 sáng (đến trước 14:00)"`.
    - *Cách sửa*: Thêm `evaluateStayAvailability`, parse `DD/MM/YYYY` + mặc định `14:00`/`12:00`, xử lý `unassignedOverflow` khóa đủ số căn thực tế, chỉ trả `suggestedCheckIn` khi trùng dọn phòng cùng ngày và còn trống `[soonestMs, reqOutMs]`, ưu tiên regex `afterBeforeMatch` (`startExclusive: true`) trong [src/utils/availability.js](file:///Users/vietan/Desktop/Soda_chatbot/src/utils/availability.js); bổ sung `rooms_needed` và chặn trả `available_rooms: []` khi `!stayEval.isSufficientForFullStay` trong [src/services/ai.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/ai.js).
11. **Kiểm tra sức chứa 3 tầng (Tiêu chuẩn → Đề xuất lót nệm → Hết phòng) & lỗi lọc tên `"Phòng Doulbe Lớn"` khi test dữ liệu thật**
    - *Nguyên nhân*: Trước đây `evaluateStayAvailability` tự cộng ngầm nệm phụ lót sàn (`maxAllowedGuests`) vào sức chứa tiêu chuẩn khiến bot không báo rõ khi vượt giường tiêu chuẩn; lọc `room_id` không chuẩn hóa dấu/lỗi chính tả `"Doulbe"` nên tự fallback kiểm tra cả homestay.
    - *Cách sửa*: Thêm `normalizeViText` & `matchTargetRooms` (hỗ trợ nhóm `"phòng đôi"`/`"phòng đơn"`, lỗi chính tả `"Doulbe"`), chuyển `evaluateStayAvailability` sang kiểm tra theo `standardCapacity` (`max_guests`) mặc định kèm cờ `allowExtraMattress` & `hasSplitStayConflict` trong [src/utils/availability.js](file:///Users/vietan/Desktop/Soda_chatbot/src/utils/availability.js); bổ sung `buildExtraMattressProposal` trong [src/services/ai.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/ai.js) để khi vượt sức chứa tiêu chuẩn nhưng vẫn vừa sức chứa lót nệm xuyên suốt cả kỳ thì chủ động đề xuất phương án lót nệm phụ kèm phụ thu (còn vượt cả trần lót nệm thì báo hết phòng ngay), đồng thời xử lý `requested_room_unavailable` + `per_night_summary` và ép AI gọi lại `check_availability` khi khách đổi ý.
12. **Giọng văn thảo mai, lỗi ngày đầu năm sau bị báo quá khứ, hối chốt sau khi gửi video, báo giá gộp nhiều đêm & tin nhắn chào thừa sau biên lai**
    - *Cách sửa*: Thêm `normalizeFutureStayDates` trong [src/utils/availability.js](file:///Users/vietan/Desktop/Soda_chatbot/src/utils/availability.js) tự nâng mọi ngày đã qua sang năm kế tiếp; cập nhật check cùng ngày trong [src/services/sheets.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/sheets.js); rút gọn & chỉnh giọng văn tự nhiên theo 12 hội thoại Fanpage thật trong [Knowledge_base.md](file:///Users/vietan/Desktop/Soda_chatbot/Knowledge_base.md) và [src/services/ai.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/ai.js), chỉ báo giá **1 đêm** khi tư vấn (tổng các đêm tính khi chốt đơn), bỏ thẻ `"Đặt phòng này"` sau khi gửi video/ảnh và chỉ hỏi khách có muốn tham khảo thêm phòng nào nữa không, đồng thời chặn câu chào thừa khi khách nhắn rời (`"mình gửi nhé"`) trong 15 giây sau khi gửi biên lai.

---

## 5. Chính sách Kinh doanh Đã Được Chủ Homestay Chốt & Tích hợp

1. **Nhận phòng sớm / trả phòng muộn**: Tính theo **% giá đêm** theo khung giờ trong bảng `PRICING_RULES` (hỗ trợ cả `'50'` / `'50%'` và đọc khung giờ từ `start_date`/`end_date` hoặc cột `note`).
2. **Độ tuổi trẻ em**: Dưới 11 tuổi tính là trẻ em (miễn phí ngủ chung giường có sẵn); **từ 11 tuổi trở lên tính là người lớn**.
3. **Thú cưng**: Giới hạn **1 bé thú cưng / 1 phòng** (có rọ mõm/dây dắt ở khu vực chung); miễn phí ban đầu, **chỉ phụ thu khi phát sinh hư hỏng đồ đạc hoặc mùi hôi/vệ sinh**.
4. **Dịch vụ BBQ**: **Chỉ cho mượn bếp nướng** (khách báo trước để chuẩn bị); **than và đồ ăn, thức uống khách hàng tự túc**.
5. **Cấu trúc Google Sheets thật**: Chủ homestay đã xác nhận các cột `TRANSACTIONS` (`matched_status`, `note`) đã đầy đủ.
