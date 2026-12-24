# Báo cáo Rà soát & Thử nghiệm Tiền Go-Live (`GOLIVE_AUDIT_REPORT.md`)

- **Thời điểm hoàn tất**: `2026-12-24`
- **Môi trường thử nghiệm**: 100% Mock Sandbox (không ghi đè Google Sheets thật, không gọi Facebook/Telegram/GoHost thật trong lúc test)
- **Kết quả kiểm thử**:
  - Unit tests (`booking-engine.test.js`, `availability.test.js`, `tier2-outreach.test.js`, `gohost.test.js`): **`67/67 PASS`** (`0 fail`)
  - Vòng lặp tiền Go-Live 12 chặng (`npm run test:golive` / `scripts/pre-golive-loop.js`): **`12/12 PASS`** (`0 fail`)
  - Kiểm tra sức khỏe thực tế (`node scripts/sync-gohost.js --doctor`): **`ok: true`**

---

## 1. 5 Lỗ hổng / Điểm cạnh đã phát hiện và khắc phục triệt để

1. **Cộng dồn sai phòng trống cho các đơn OTA nối tiếp ngày (`unit_no = ''`)** — [availability.js](file:///Users/vietan/Desktop/Soda_chatbot/src/utils/availability.js)
   - *Trước đây*: 3 đơn OTA 1 đêm nối tiếp nhau (24→25, 25→26, 26→27) có `unit_no` trống bị cộng `unassignedOverflow = 3` → báo nhầm hết sạch cả 3 căn `DON-TC` khi khách hỏi ở 3 đêm.
   - *Đã sửa*: Áp dụng thuật toán **Interval Track Packing** trong `computeBusyUnitsForWindow` — các đoạn nối tiếp không chồng lấn được xếp chung vào 1 luồng phòng ảo. Kiểm chứng ở `GL02`: 3 đơn nối tiếp chỉ chiếm đúng **1 căn ảo**, còn nguyên **2/3 căn `DON-TC`**.

2. **Khóa nguyên tử & bảo toàn tag hệ thống khi ghi đè cột `note`** — [sheets.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/sheets.js)
   - *Trước đây*: 3 luồng đồng thời (`deposit-confirm`, `receipt review`, `gohost sync`) cùng cập nhật cột `note` trên 1 `booking_id` có thể làm mất tag của nhau.
   - *Đã sửa*: Bọc `updateBookingStatus` trong `withRoomLock('ROW_UPDATE_<id>')` và tự động bảo toàn `[GOHOST_ID:...]`, `[GOHOST_ROOM:...]`, `[CONFIRM_MSG_SENT]`.

3. **Bảo toàn giờ nhận sớm/trả muộn, nâng hạng phòng tại chỗ & fallback lấy chi tiết webhook** — [gohost.js](file:///Users/vietan/Desktop/Soda_chatbot/src/services/gohost.js)
   - *Đã sửa*:
     - Không để echo webhook `14:00` / `12:00` ghi đè giờ check-in sớm `05:00` / trả muộn trên đơn `DL...` khi ngày không đổi (`GL05`).
     - Hỗ trợ cập nhật **tại chỗ** khi lễ tân đổi hạng phòng (VD: `DON-TC` → `DON-VD`) trên đơn 1 phòng đã liên kết, tránh khóa đúp 2 phòng (`GL06`).
     - Bổ sung `fetchGohostBookingById` khi webhook thiếu mảng `booking_rooms` trên sự kiện chưa hủy.
     - Giảm timeout mỗi request GoHost xuống `8000ms` và bổ sung `probeGohostBookingsWritePermission()` kiểm tra scope an toàn bằng HTTP `422`.

4. **Ưu tiên đặt hẹn giờ báo khách 1 phút trước khi gọi mạng GoHost** — [server.js](file:///Users/vietan/Desktop/Soda_chatbot/src/server.js)
   - *Đã sửa*: Trong `processSepayWebhook`, gọi `scheduleDepositConfirmationNotice(...)` **trước** `await pushConfirmedBookingToGohost(...)` để kể cả khi GoHost chậm hoặc sập mạng `HTTP 503`, tin xác nhận giữ phòng sau 1 phút vẫn chạy chuẩn và Telegram nhận cảnh báo nhập tay (`GL10`). Đồng thời chuyển `app.post('/gohost-webhook', ...)` lên trước khối `app.listen(...)`.

5. **Công cụ kiểm tra sức khỏe tiền Go-Live (`--doctor`)** — [sync-gohost.js](file:///Users/vietan/Desktop/Soda_chatbot/scripts/sync-gohost.js)
   - Kiểm tra không ghi dữ liệu: sự hiện diện của 3 biến `GOHOST_*` (boolean, không in secret), khớp `5/5` hạng phòng + `total_units`, trạng thái webhook trên GoHost, quyền `bookings:write` qua payload rỗng (chờ `422`), và kiểm tra độ lệch Sheet (`sheetDriftCheck`).

---

## 2. Kết quả Vòng lặp Thử nghiệm Tiền Go-Live (12/12 PASS)

| Mã | Kịch bản kiểm thử | Kết quả | Chi tiết xác minh |
|---|---|---|---|
| **GL01** | Bể phòng chung đa sàn OTA (`Booking` + `Traveloka` + `Agoda`) + AI tư vấn | ✅ PASS | `DON-TC` còn 1/3, `DON-LUX` kín do Agoda; Gemini AI báo đúng hết phòng Luxury. |
| **GL02** | Đơn OTA nối tiếp ngày (`unit_no = ''`) | ✅ PASS | 3 đơn 1 đêm nối tiếp chỉ chiếm 1 căn ảo, còn nguyên 2/3 căn `DON-TC`. |
| **GL03** | Concurrency race căn cuối cùng `DOI-4NG` (4 yêu cầu song song) | ✅ PASS | Đúng 1/4 thắng mutex lock, 3/4 bị từ chối (`0` overbooking). |
| **GL04** | Chiều 2 + Anti-loop Echo + Trễ 1p + Ảnh bill T=20s + Bảo toàn tags | ✅ PASS | SePay khớp cọc → Push GoHost → Echo 0 trùng → Bill T=20s → Confirm T=60s → đủ 3 tag. |
| **GL05** | Bảo toàn giờ nhận sớm `05:00` qua GoHost echo webhook | ✅ PASS | Vẫn giữ nguyên `2026-12-27 05:00:00` sau khi nhận echo `14:00:00`. |
| **GL06** | Nâng hạng phòng & đổi ngày trên GoHost (`DON-TC` → `DON-VD`) | ✅ PASS | Cập nhật tại chỗ trên 1 dòng duy nhất, không khóa đúp. |
| **GL07** | Đoàn OTA 3 phòng → bỏ 1 phòng → hủy toàn bộ | ✅ PASS | `3 BLOCKED` → `2 BLOCKED (1 CANCELLED)` → `0 BLOCKED`. |
| **GL08** | Cách ly đơn OTA đã hủy trùng ngày/SĐT | ✅ PASS | Đơn đang hoạt động trên Sheet giữ nguyên `CONFIRMED`. |
| **GL09** | Ảnh bill trễ > 1 phút & hủy đơn Telegram kéo hủy GoHost | ✅ PASS | Bill T=90s đáp `"đã nhận đủ"`; hủy Telegram gọi `POST /cancel` sang GoHost. |
| **GL10** | Chịu lỗi GoHost sập mạng `HTTP 503` lúc SePay khớp cọc | ✅ PASS | Đơn vẫn `CONFIRMED`, hẹn giờ 1p vẫn chạy, Telegram báo nhắc nhập tay. |
| **GL11** | Bảo mật HTTP `/gohost-webhook` | ✅ PASS | `401` chữ ký giả, `401` timestamp quá hạn, `200 pong`, `200` webhook + chống lặp event. |
| **GL12** | Giọng văn lễ tân & logic không gian trên bể phòng OTA | ✅ PASS | 2/2 lượt Gemini đạt `0` lỗi `detectReplyViolations`. |

*(Ghi chú: ở lần chạy đầu của vòng lặp, `GL10` phát hiện mã giả lập `DL261224-503` có 3 ký tự sau dấu gạch ngang nên không khớp regex chuẩn `DLyymmdd-XX` 2 ký tự của hệ thống — đã chuẩn hóa lại sang `DL261224-S5` và chạy lại đạt **12/12 PASS**.)*

---

## 3. Kết quả kiểm tra thực tế GoHost (`--doctor`)

- **Biến môi trường cục bộ (`.env`)**: `GOHOST_API_KEY: true`, `GOHOST_API_SECRET: true`, `GOHOST_WEBHOOK_SECRET: true`.
- **Property**: `Soda House Đà Lạt` (`tenant_id=caae5e9d-7a25-404a-96cb-74b4cd0bdee1`).
- **Khớp hạng phòng & số lượng căn (`total_units`)**:
  - `DON-TC` (`Phòng tiêu chuẩn`): `3 = 3` (`qtyMatch: true`)
  - `DON-VD` (`Phòng view đồi`): `3 = 3` (`qtyMatch: true`)
  - `DON-LUX` (`Phòng Luxury`): `1 = 1` (`qtyMatch: true`)
  - `DOI-3NG` (`Phòng double nhỏ`): `1 = 1` (`qtyMatch: true`)
  - `DOI-4NG` (`Phòng double lớn`): `1 = 1` (`qtyMatch: true`)
- **Webhook Cloud Run**: Đã đăng ký và đang hoạt động (`code: 5d5cbf31-11ee-47ba-8828-ed3d8853defe`, đủ 6 sự kiện `created`, `updated`, `confirmed`, `cancelled`, `checked_in`, `checked_out`).
- **Quyền `bookings:write`**: **`hasWriteScope: true`** (phản hồi `HTTP 422: "Check-in date is required"` khi gửi `{}` — không tạo đơn rác).
- **Độ lệch dữ liệu Sheet vs GoHost**: `created: 0, linked: 0, updated: 0, cancelled: 0, skipped: 28, unmapped: 0`.

---

## 4. Checklist cuối cùng để Go Live 24/7 trên Cloud Run

1. Mở [.env](file:///Users/vietan/Desktop/Soda_chatbot/.env), copy 3 biến sau dán vào **Google Cloud Run → `sodachatbot` → Edit & Deploy New Revision → Variables & Secrets** rồi bấm **Deploy**:
   - `GOHOST_API_KEY`
   - `GOHOST_API_SECRET`
   - `GOHOST_WEBHOOK_SECRET`
2. Báo lại sau khi bấm Deploy xong để chạy `node scripts/sync-gohost.js --ping` kiểm tra webhook GoHost → Cloud Run trả `200 OK` trực tiếp.
