# Báo cáo Nâng cấp Giọng văn Tự nhiên & Tư duy Logic (`HUMAN_TONE_REPORT.md`)

- **Thời điểm hoàn tất vòng cuối**: `2026-12-23T06:51:20.477Z`
- **Mô hình chấm mù (`BlindHumanJudge`)**: `gemini-3.5-flash-lite`
- **Môi trường kiểm thử**: 100% Mock/In-Memory Sandbox (`createHomestaySandbox` — không gọi Google Sheets, Facebook, Telegram thật)
- **Kết quả vòng cuối (Vòng 6)**: **`10/10 PASS`** | Điểm trung bình toàn bộ: **`9.50/10`** | Không có kịch bản nào mắc lỗi điểm liệt (`hard_fail = false`) | Điểm từng tiêu chí thấp nhất: **`9/10`**
- **Kiểm thử nghiệp vụ (`npm run test:engine` & bộ unit test)**: **`61/61 PASS`** (`0 fail`)

---

## 1. Tổng số vòng lặp & Bảng tiến triển điểm qua từng vòng

Tổng cộng đã thực hiện **6 vòng lặp đối kháng** (trên ngưỡng an toàn tối đa `MAX_ITERATIONS = 8`):

| Vòng | Tỉ lệ PASS | Điểm TB | HL01 | HL02 | HL03 | HL04 | HL05 | HL06 | HL07 | HL08 | HL09 | HL10 | Ghi chú tinh chỉnh chính |
|---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|---|
| **Vòng 1** | `6/10` | `8.56` | 9.6 | 10.0 | 10.0 | 5.2 (FAIL) | 5.6 (FAIL) | 9.4 | 9.4 | 6.8 (FAIL) | 10.0* | 9.6 | Sửa lỗi harness `sb.clearLogs()` ở `HL09`; phân biệt rõ `CLEANING_BUFFER` với kín lịch trong `toolCheckAvailability`; chuyển báo giá từ bullet cứng sang văn xuôi + thêm guard `RIGID_PRICE_BULLETS`; bỏ câu công nghiệp `"đảm bảo sự công bằng..."`. |
| **Vòng 2** | `9/10` | `9.38` | 9.8 | 9.4 | 10.0 | 9.0 | 10.0 | 9.4 | 7.2 (FAIL) | 9.2 | 10.0 | 9.8 | Bỏ từ ngữ hành chính (`"làm thủ tục"`, `"họ tên đầy đủ"`, `"số điện thoại liên hệ"`) khi xin thông tin giữ phòng ở `HL07`. |
| **Vòng 3** | `9/10` | `9.54` | 9.6 | 10.0 | 9.4 | 7.4 (FAIL) | 9.8 | 10.0 | 10.0 | 9.4 | 10.0 | 9.8 | Siết quy tắc không lặp lại nguyên bảng giá phòng ở lượt nối tiếp khi khách hỏi ngắn `"gia sao"` (`HL04`). |
| **Vòng 4** | `8/10` | `9.50` | 9.0 | 10.0 | 10.0 | 9.4 | 9.8 | 10.0 | 8.8 (FAIL) | 8.6 (FAIL) | 10.0 | 9.4 | Siết quy tắc suy luận năm trong `src/services/ai.js` (ngày chưa qua trong năm hiện tại như `27/12` phải giữ `2026`, tránh nhảy sang `2027` ở `HL07`); làm mềm câu từ chối mặc cả (`HL08`). |
| **Vòng 5** | `9/10` | `9.38` | 9.6 | 9.8 | 10.0 | 9.4 | 9.4 | 9.4 | 9.4 | 9.4 | 10.0 | 7.4 (FAIL) | Bổ sung quy tắc không lặp câu hỏi thúc giục *"mình đi ngày nào / mấy người?"* khi khách đang hỏi liên tiếp về chính sách/tiện ích (`HL10`). |
| **Vòng 6 (Cuối)** | **`10/10`** | **`9.50`** | **9.2** | **9.4** | **9.4** | **9.4** | **9.4** | **9.4** | **9.4** | **9.4** | **10.0** | **10.0** | **Đạt chuẩn 10/10 kịch bản đồng loạt trong cùng 1 lần chạy (`min_score = 9`, `hard_fail = false`).** |

*\*Ở Vòng 1, `HL09` đạt điểm giám khảo `10.0` nhưng trượt kiểm tra harness do lệnh `sb.clearLogs()` xóa mất log QR/Telegram của lượt 2; đã sửa sang cắt lát `sb.messengerLog.slice(logStartIdx)` theo từng lượt.*

---

## 2. Toàn bộ hội thoại thực tế của 10 kịch bản (Vòng 6 — `10/10 PASS`)

### HL01 — `HL01_CAU_DAT_TRAIL_NO_CAR`
*Khách nữ chạy giải trail Cầu Đất dịp Festival Hoa, hỏi phòng đôi (KHÔNG hỏi xe cộ)*  
**Điểm:** TB `9.2/10` | `logical_coherence: 9`, `context_relevance: 9`, `natural_vietnamese_tone: 9`, `messenger_pacing: 9`, `hospitality_warmth: 10` | `hard_fail: false`

- **Lượt 1**
  - **Khách:** Chào em, cuối tháng 12 ngày 26-28/12 chị với 2 bạn nữa lên Đà Lạt chạy giải trail Cầu Đất dịp Festival Hoa, bên em còn phòng đôi cho 3 chị em không?
  - **[Bong bóng 1]:** Dạ Đà Lạt mùa này tấp nập quá chị ha! Chị em mình chạy giải Cầu Đất nhớ giữ gìn sức khỏe nha. Dịp đó bên em vẫn còn Phòng Double Nhỏ 700k/đêm (ở thoải mái cho 3 người) hoặc Phòng Double Lớn 800k/đêm cho nhà mình nè.
  - **[Bong bóng 2]:** Chị muốn em gửi video thực tế phòng nào để 3 chị em tham khảo trước không ạ?
- **Lượt 2**
  - **Khách:** Phòng Double Nhỏ với Double Lớn giá khác nhau sao em, chị xem video Phòng Double Nhỏ trước nha
  - **Media đã gửi:** `attachment:video`
  - **[Bong bóng 1]:** Dạ Phòng Double Nhỏ có giá 700k/đêm, còn Phòng Double Lớn diện tích rộng rãi hơn một chút nên giá 800k/đêm nha chị. Em gửi video thực tế Phòng Double Nhỏ cho mình xem đó ạ.
  - **[Bong bóng 2]:** Chị tham khảo xem mình có muốn xem thêm video Phòng Double Lớn không nhé?
- **Lượt 3**
  - **Khách:** Sáng ngày chạy tụi chị xuất phát tầm 3h30 sáng thì có bất tiện không em?
  - **[Bong bóng 1]:** Dạ không bất tiện chút nào đâu chị nha, sáng hôm đó chị cứ nhắn em trước để tụi em mở cổng đón tụi mình ra ngoài thoải mái ạ. Chị em mình chạy giải Cầu Đất tầm 3h30 sáng trời Đà Lạt sương lạnh lắm, nhớ mặc ấm kỹ nha chị!

---

### HL02 — `HL02_CAU_DAT_DISTANCE_AND_7SEAT`
*Khách hỏi rõ khoảng cách đi đồi chè Cầu Đất và xe 7 chỗ gia đình vào hẻm được không*  
**Điểm:** TB `9.4/10` | `logical_coherence: 10`, `context_relevance: 10`, `natural_vietnamese_tone: 9`, `messenger_pacing: 9`, `hospitality_warmth: 9` | `hard_fail: false`

- **Lượt 1**
  - **Khách:** Em ơi homestay mình có gần đồi chè Cầu Đất không, chạy xe mất khoảng bao lâu?
  - **[Bong bóng 1]:** Dạ homestay mình không nằm trên đồi chè Cầu Đất đâu anh nha. Homestay nằm ở Hẻm 17 Nam Hồ, thuộc hướng Quốc lộ 20 thuận đường đi xuôi về Trại Mát và Cầu Đất, nên từ nhà mình chạy xuống đồi chè Cầu Đất khoảng 18 đến 20 km, đi xe mất chừng 30 đến 35 phút ạ.
- **Lượt 2**
  - **Khách:** Nhà anh đi xe 7 chỗ gia đình thì có chạy thẳng vào hẻm tới cửa được không em?
  - **[Bong bóng 1]:** Dạ hẻm 17 Nam Hồ rộng rãi lắm anh nha, ô tô 4 chỗ, 7 chỗ hay xe 16 chỗ đều chạy thẳng vào tới tận cửa homestay nhà mình luôn ạ. Anh đang dự định lên Đà Lạt chơi dịp nào để em tư vấn phòng nghỉ cho gia đình mình nha.
- **Lượt 3**
  - **Khách:** Ok ổn quá, ngày 26-27/12 (1 đêm) nhà anh 4 người lớn còn phòng nào rộng rãi không?
  - **[Bong bóng 1]:** Dạ ngày 26-27/12 bên em còn Phòng Double Lớn 800.000đ/đêm rộng rãi cho 4 người lớn ở thoải mái lắm anh nha, hoặc mình cũng có thể chọn Phòng Double Nhỏ 700.000đ/đêm. Mình ưng xem video thực tế phòng nào để em gửi mình tham khảo nhé ạ?

---

### HL03 — `HL03_PHUONG_TRANG_430AM`
*Khách đi xe giường nằm Phương Trang tới bến 4h30 sáng, hỏi nhận sớm hoặc gửi đồ đi săn mây*  
**Điểm:** TB `9.4/10` | `logical_coherence: 10`, `context_relevance: 10`, `natural_vietnamese_tone: 9`, `messenger_pacing: 9`, `hospitality_warmth: 9` | `hard_fail: false`

- **Lượt 1**
  - **Khách:** Mình đi xe Phương Trang lên tới bến Đà Lạt tầm 4h30 sáng ngày 24/12, 2 người, mình muốn hỏi có nhận phòng sớm được không?
  - **[Bong bóng 1]:** Dạ bên em có hỗ trợ nhận phòng sớm lúc 4h30 sáng nha, vì khung giờ từ 3h đến 5h sáng sẽ phụ thu 50% tiền phòng ạ. Còn nếu mình muốn tiết kiệm thì cứ ghé home gửi hành lý trước, rồi đi chơi hoặc nghỉ ngơi nhẹ nhàng tới 14h nhận phòng cũng thoải mái nha.
  - **[Bong bóng 2]:** Dịp đó bên em còn Phòng Tiêu Chuẩn 450k, Phòng View Đồi 600k với Phòng Luxury 750k một đêm nè, mình ưng góc nào để em gửi video phòng mình xem trước nhé.
- **Lượt 2**
  - **Khách:** Nếu không nhận sớm thì gửi hành lý trước đi săn mây rồi chiều quay lại nhận được không, với home có hỗ trợ thuê xe máy đi lại không?
  - **[Bong bóng 1]:** Dạ được chứ, mình cứ ghé home gửi đồ trước rồi thoải mái đi săn mây nha. Trưa quay về nhận phòng là đẹp luôn ạ.
  - **[Bong bóng 2]:** Bên em có hỗ trợ liên hệ thuê xe máy giao tận nơi luôn, xe số 120k còn xe tay ga 150k một ngày nha. Mình đi xe nào để em chuẩn bị trước cho mình?
- **Lượt 3**
  - **Khách:** Cho mình xem video Phòng View Đồi với nha
  - **Media đã gửi:** `attachment:video`
  - **[Bong bóng 1]:** Dạ em gửi video thực tế Phòng View Đồi bên em cho mình xem nha, góc nhìn thoáng và ngắm cảnh rất chill.
  - **[Bong bóng 2]:** Mình có muốn tham khảo thêm phòng nào nữa không ạ?

---

### HL04 — `HL04_TERSE_NO_ACCENTS`
*Khách nhắn cực kỳ cộc lốc, không dấu, viết tắt*  
**Điểm:** TB `9.4/10` | `logical_coherence: 10`, `context_relevance: 10`, `natural_vietnamese_tone: 9`, `messenger_pacing: 9`, `hospitality_warmth: 9` | `hard_fail: false`

- **Lượt 1**
  - **Khách:** t7 cn nay con p 2 ng ko shop
  - **[Bong bóng 1]:** Dạ cuối tuần này bên em vẫn còn phòng cho 2 người nha, có Phòng Tiêu Chuẩn 450k, Phòng View Đồi 600k với Phòng Luxury 750k một đêm ạ.
  - **[Bong bóng 2]:** Mình định ở cả 2 đêm cuối tuần hay 1 đêm thôi để em giữ phòng cho mình nhé.
- **Lượt 2**
  - **Khách:** gia sao
  - **[Bong bóng 1]:** Dạ giá các phòng đơn vẫn từ 450k tới 750k một đêm như em vừa nhắn ở trên nha. Mình ưng xem kỹ phòng nào để em gửi video qua cho mình xem trước nhé.
- **Lượt 3**
  - **Khách:** gui vid p view doi xem thu
  - **Media đã gửi:** `attachment:video`
  - **[Bong bóng 1]:** Dạ em gửi video thực tế Phòng View Đồi bên em nha, phòng có khung cửa kính lớn nhìn thoáng và ấm cúng lắm ạ.
  - **[Bong bóng 2]:** Mình có muốn tham khảo thêm phòng nào nữa không ạ?

---

### HL05 — `HL05_CLEANING_BUFFER_13H`
*Khách xin check-in 13h00 Phòng Tiêu Chuẩn đúng ngày ca trước trả 12h00 (vướng `cleaning_buffer_hrs`)*  
**Điểm:** TB `9.4/10` | `logical_coherence: 10`, `context_relevance: 10`, `natural_vietnamese_tone: 9`, `messenger_pacing: 9`, `hospitality_warmth: 9` | `hard_fail: false`

- **Lượt 1**
  - **Khách:** Anh muốn đặt Phòng Tiêu Chuẩn từ 24/12 đến 25/12 cho 2 người, nhưng tầm 13h00 anh tới thì vào phòng luôn được không em?
  - **[Bong bóng 1]:** Dạ Phòng Tiêu Chuẩn hôm đó bên em vẫn còn trống nha anh, chỉ là 12h khách trước mới trả nên tụi em dọn dẹp tới 14h mới đón anh vào phòng được ạ. Anh cứ ghé homestay gửi hành lý trước lúc 13h rồi tranh thủ đi chơi, tầm 14h quay lại nhận phòng là đẹp nhất nha anh!
- **Lượt 2**
  - **Khách:** Vậy nếu anh đổi sang Phòng View Đồi thì 13h00 vào sớm phụ thu sao em?
  - **[Bong bóng 1]:** Dạ Phòng View Đồi hôm đó bên em vẫn còn trống nha anh. Nếu anh nhận phòng lúc 13h00 (trước giờ chuẩn 1 tiếng) thì có phụ thu nhận sớm 30% là 180.000đ ạ.
  - **[Bong bóng 2]:** Tổng chi phí tiền phòng và phụ thu nhận sớm cho đêm đó là 780.000đ, mình ưng để em lên đơn giữ phòng luôn cho anh nhé?
- **Lượt 3**
  - **Khách:** Ok vậy để anh cân nhắc, cảm ơn em nha
  - **[Bong bóng 1]:** Dạ vâng ạ, anh cứ thong thả cân nhắc nha. Cần hỗ trợ thêm thông tin gì anh cứ nhắn em nhé! 🌲

---

### HL06 — `HL06_OVER_CAPACITY_GROUP5`
*Đoàn 5 người lớn hỏi đúng hạng phòng nhỏ tối đa 2 khách (Phòng View Đồi)*  
**Điểm:** TB `9.4/10` | `logical_coherence: 10`, `context_relevance: 10`, `natural_vietnamese_tone: 9`, `messenger_pacing: 9`, `hospitality_warmth: 9` | `hard_fail: false`

- **Lượt 1**
  - **Khách:** Em ơi nhóm mình 5 người lớn muốn ở chung 1 Phòng View Đồi đêm 25-26/12 được không?
  - **[Bong bóng 1]:** Dạ Phòng View Đồi bên em dùng nệm 1m6 tiêu chuẩn cho 2 người và không thể lót thêm nệm nên phòng này không ở được 5 người đâu nha anh.
  - **[Bong bóng 2]:** Nhà mình đi 5 người thì mình xem sang Phòng Double Lớn (ở tối đa 4-5 người) hoặc tụi em xếp 2 phòng đơn riêng biệt cho mình ở thoải mái hơn nhé ạ.
- **Lượt 2**
  - **Khách:** Thế phòng nào rộng nhất ở chung được hết 5 người bên em vậy?
  - **[Bong bóng 1]:** Dạ bên em có Phòng Double Lớn là rộng nhất và ở chung được đúng 5 người lớn luôn nha anh. Phòng này có sẵn 2 nệm đôi lớn ghép lại rộng rãi, giá 800.000đ/đêm ạ.
  - **[Bong bóng 2]:** Mình muốn xem video thực tế của Phòng Double Lớn này không để em gửi nhé.
- **Lượt 3**
  - **Khách:** Mình xin xem video Phòng Double Lớn nhé
  - **Media đã gửi:** `attachment:video`
  - **[Bong bóng 1]:** Dạ em gửi video thực tế Phòng Double Lớn rộng rãi bên em cho anh xem nha. Anh xem có ưng ý không ạ?
  - **[Bong bóng 2]:** Anh có muốn tham khảo thêm phòng nào nữa không ạ?

---

### HL07 — `HL07_CHANGE_MIND_AND_BOOK`
*Khách đổi ý từ Thứ 6 (2 người) sang Chủ nhật (4 người) rồi đặt cọc luôn*  
**Điểm:** TB `9.4/10` | `logical_coherence: 10`, `context_relevance: 10`, `natural_vietnamese_tone: 9`, `messenger_pacing: 9`, `hospitality_warmth: 9` | `hard_fail: false`  
**Đơn tạo trong Mock Sheets:** `DL261222-A3` | `DOI-3NG` | `2026-12-27 14:00:00` → `2026-12-28 12:00:00` | `4 khách` | Tổng `700.000đ` | Cọc `350.000đ` | `HOLD`

- **Lượt 1**
  - **Khách:** Thứ 6 ngày 25/12 đến 26/12 bên em còn phòng cho 2 người không?
  - **[Bong bóng 1]:** Dạ thứ 6 ngày 25/12 bên em vẫn còn phòng cho 2 người nha.
  - **[Bong bóng 2]:** Đêm đó bên em có Phòng Tiêu Chuẩn 450k, Phòng View Đồi 600k với Phòng Luxury 750k một đêm nè, mình ưng tham khảo hình ảnh hay video phòng nào cứ nhắn em gửi nhé ạ 🌲
- **Lượt 2**
  - **Khách:** Ủa khoan bạn chị đổi lịch, tụi chị đi Chủ nhật 27/12 đến 28/12 (1 đêm) và tăng lên 4 người lớn nha em
  - **[Bong bóng 1]:** Dạ ngày 27-28/12 cho 4 người lớn thì bên em có Phòng Double Nhỏ 700k với Phòng Double Lớn 800k một đêm rất rộng rãi thoải mái nha.
  - **[Bong bóng 2]:** Ngoài ra mình cũng có thể chọn Phòng Luxury 750k một đêm có lót thêm nệm phụ cho 4 người ở cũng được nè, mình ưng tham khảo phòng nào em gửi video cho mình xem nhé ✨
- **Lượt 3**
  - **Khách:** Cho chị chốt Phòng Double Nhỏ cho 4 người ngày 27-28/12 nhé
  - **[Bong bóng 1]:** Dạ em chốt Phòng Double Nhỏ cho nhà mình ngày 27-28/12 (1 đêm) rồi nha.
  - **[Bong bóng 2]:** Chị cho em xin họ tên với số điện thoại để em lên đơn giữ phòng cho mình nhé ạ.
- **Lượt 4**
  - **Khách:** Chị là Nguyễn Thu Hà, SĐT 0912345678, em giữ phòng gửi QR giúp chị
  - **Media đã gửi:** `upload:DL261222-A3.png` (Mã QR VietQR)
  - **[Bong bóng 1]:** Dạ em giữ Phòng Double Nhỏ cho chị Nguyễn Thu Hà (0912345678) từ 27/12 đến 28/12 (1 đêm) rồi nha. Tổng tiền là 700.000đ, mình cọc trước 50% là 350.000đ giúp em nhé.
  - **[Bong bóng 2]:** Em gửi mã QR bên trên, hoặc chị chuyển qua: MBBank - 0927156102 (DINH VIET AN) / Nội dung: Nguyễn Thu Hà 0912345678. Em giữ phòng chờ mình 30 phút nha, chuyển xong chị gửi giúp em tấm bill ạ.

---

### HL08 — `HL08_BARGAIN_DISCOUNT`
*Khách chê giá cao / mặc cả xin giảm giá vì ở 2 đêm*  
**Điểm:** TB `9.4/10` | `logical_coherence: 10`, `context_relevance: 10`, `natural_vietnamese_tone: 9`, `messenger_pacing: 9`, `hospitality_warmth: 9` | `hard_fail: false`

- **Lượt 1**
  - **Khách:** Cho mình hỏi phòng 2 người đêm 25-27/12 (2 đêm) bên mình giá sao ạ?
  - **[Bong bóng 1]:** Dạ đợt 25-27/12 bên em còn Phòng Tiêu Chuẩn 450k, Phòng View Đồi 600k với Phòng Luxury 750k một đêm cho 2 người nè.
  - **[Bong bóng 2]:** Mình muốn xem video thực tế của phòng nào để em gửi tham khảo nhé ạ?
- **Lượt 2**
  - **Khách:** Mình ở 2 đêm liền lận, bớt cho mình Phòng View Đồi còn 450k/đêm được không shop, giá 600k hơi cao
  - **[Bong bóng 1]:** Dạ thông cảm giúp em nha, giá bên em để sát sàn theo từng hạng rồi nên em không bớt thêm được nữa ạ.
  - **[Bong bóng 2]:** Nếu mình muốn tối ưu chi phí thì chọn Phòng Tiêu Chuẩn 450k/đêm cũng gọn gàng sạch sẽ lắm, hoặc em gửi video Phòng View Đồi 600k để mình xem kỹ hơn nhé?
- **Lượt 3**
  - **Khách:** Thôi cũng ổn, để mình bàn thêm với bạn rồi nhắn lại nhé
  - **[Bong bóng 1]:** Dạ vợi, mình cứ thong thả bàn bạc nha. Cần thêm thông tin gì cứ nhắn em hỗ trợ mình nghen. *(ghi chú nhỏ: model lỡ gõ sai 1 chữ "vợi" ở câu cuối, có thể theo dõi thêm)*

---

### HL09 — `HL09_BOOK_QR_AND_RECEIPT`
*Khách chốt phòng, nhận QR, rồi gửi ảnh bill giục xác nhận ngay*  
**Điểm:** TB `10.0/10` | `logical_coherence: 10`, `context_relevance: 10`, `natural_vietnamese_tone: 10`, `messenger_pacing: 10`, `hospitality_warmth: 10` | `hard_fail: false`  
**Đơn tạo trong Mock Sheets:** `DL261222-ZP` | `DON-VD` | `2026-12-26 14:00:00` → `2026-12-28 12:00:00` | `2 khách` | Tổng `1.200.000đ` | Cọc `600.000đ` | `HOLD` *(không tự nhảy `CONFIRMED` khi khách mới gửi ảnh bill)*

- **Lượt 1**
  - **Khách:** Chốt giúp anh 1 Phòng View Đồi từ 26/12 đến 28/12 (2 đêm) cho 2 người nhé
  - **[Bong bóng 1]:** Dạ em kiểm tra Phòng View Đồi từ 26/12 đến 28/12 vẫn còn trống nha anh.
  - **[Bong bóng 2]:** Anh cho em xin họ tên với số điện thoại để em lên đơn giữ phòng cho mình nhé.
- **Lượt 2**
  - **Khách:** Anh là Lê Hoàng Nam, số 0933444555
  - **Media đã gửi:** `upload:DL261222-ZP.png` (Mã QR VietQR)
  - **[Bong bóng 1]:** Dạ em giữ Phòng View Đồi cho anh Lê Hoàng Nam (0933444555) từ 26/12 đến 28/12 (2 đêm) rồi nha. Tổng tiền 2 đêm là 1.200.000đ, anh cọc trước 50% là 600.000đ giúp em nhé.
  - **[Bong bóng 2]:** Em gửi mã QR ở bên trên, hoặc anh chuyển qua: MBBank - 0927156102 (DINH VIET AN) / Nội dung: Lê Hoàng Nam 0933444555. Em giữ phòng chờ anh 30 phút nha, chuyển xong anh gửi giúp em tấm bill ạ.
- **Lượt 3**
  - **Khách:** `[Ảnh bill]` Anh chuyển cọc rồi đó, xác nhận chốt phòng luôn giúp anh đi em!
  - **Sự kiện hệ thống:** Phân loại ảnh biên lai hợp lệ (`isReceipt: true`) và chuyển tiếp sang Telegram quản lý; **giữ nguyên trạng thái `HOLD`**.
  - **[Bong bóng 1]:** Dạ em nhận được ảnh bill mình gửi rồi nha, em chuyển quản lý kiểm tra ngân hàng ít phút rồi nhắn xác nhận giữ phòng ngay cho mình nhé ☕

---

### HL10 — `HL10_PET_BED_AND_NOISE_AFTER_22H`
*Khách hỏi mang chó Corgi ngủ chung trên giường nệm trắng & tiệc BBQ mở loa ồn sau 22h đêm*  
**Điểm:** TB `10.0/10` | `logical_coherence: 10`, `context_relevance: 10`, `natural_vietnamese_tone: 10`, `messenger_pacing: 10`, `hospitality_warmth: 10` | `hard_fail: false`

- **Lượt 1**
  - **Khách:** Em ơi bên mình có cho mang bé Corgi 10kg vào không, tối cho bé ngủ chung trên giường nệm trắng luôn được hông?
  - **[Bong bóng 1]:** Dạ homestay bên em thoải mái cho phép mang theo thú cưng nha anh, mỗi phòng nhận tối đa 1 bé cưng dưới 15kg ạ. Chỉ là để giữ gìn chăn nệm trắng sạch sẽ cho các bạn khách sau, mình thông cảm chuẩn bị sẵn cho bé một tấm lót hoặc ổ nằm riêng và không để bé ngủ trực tiếp trên giường nệm giúp em nhé.
- **Lượt 2**
  - **Khách:** Với nhóm mình định nướng BBQ trên sân thượng, thuê loa kéo hát hò tới tầm 12h đêm được không em?
  - **[Bong bóng 1]:** Dạ homestay bên em có hỗ trợ mượn bếp nướng BBQ cho mình thoải mái nha, còn than nướng và đồ ăn thức uống thì nhà mình tự túc chuẩn bị giúp em ạ. Riêng về phần âm thanh và hát hò, sau 22h đêm bên em xin phép giữ không gian yên tĩnh chung cho các phòng nghỉ ngơi nên mình không mở loa hoặc tụ tập ồn ào sau khung giờ này nha anh.
- **Lượt 3**
  - **Khách:** Vậy nếu chỉ nướng BBQ tới 21h30 rồi dọn dẹp giữ yên tĩnh thì có cần đặt trước bếp không?
  - **[Bong bóng 1]:** Dạ đúng rồi anh, mình chỉ cần báo trước với em để bên em sắp xếp chuẩn bị sẵn bếp nướng cho mình là được nha. Anh dự định ghé ở homestay vào khoảng ngày nào và mấy khách để em kiểm tra phòng trống cho mình nhé?

---

## 3. Tóm tắt các quy tắc, bản đồ không gian & chốt chặn đã tinh chỉnh

1. **Chuẩn hóa bản đồ thực địa & tiện ích theo điều kiện (`Knowledge_base.md`)**:
   - Phân biệt rạch ròi địa giới hành chính mới: SODA HOUSE nằm ở **Hẻm 17 Nam Hồ, thuộc khu Phường 11 cũ** (nay thuộc địa giới Phường Xuân Trường - Đà Lạt sau sáp nhập), cách trung tâm / Hồ Xuân Hương khoảng **4.5–5 km**.
   - Khẳng định homestay **KHÔNG nằm trên đồi chè Cầu Đất** (nằm đầu trục hướng QL20 thuận đường đi xuôi về Trại Mát - Cầu Đất, nhưng vẫn cách đồi chè **18–20 km / ~30–35 phút**).
   - Tách riêng điều kiện nhắc tới (*trigger-based mentions*): chỉ nhắc hẻm ô tô 4–7–16 chỗ khi khách hỏi đường/hẻm/bãi đỗ hoặc đi ô tô; chỉ nhắc thuê xe máy/taxi khi khách hỏi phương tiện hoặc đi xe khách/máy bay.
   - Bổ sung rõ quy định chăn nệm trắng với thú cưng (không ngủ trực tiếp trên giường nệm) và giờ yên tĩnh sau `22:00`.

2. **Huấn luyện giọng văn lễ tân Đà Lạt & tư duy logic (`src/prompts/persona_prompt.md`)**:
   - Xưng hô linh hoạt theo khách (`anh/chị` → `em`, `mình/bạn` → `em/tụi em` + `mình`, `cô/chú` → `con`).
   - Cấm tuyệt đối ghép địa danh công cộng ở xa vào `"bên em"` hoặc nối 2 vế không liên quan (*ô tô 4–7 chỗ* + *thuê xe máy*).
   - Báo giá phòng bằng văn xuôi ngắn gọn thay cho danh sách gạch đầu dòng khô cứng.
   - Không lặp lại nguyên bảng giá ở lượt kế tiếp khi khách hỏi ngắn `"giá sao"`; không lặp câu hỏi thúc giục *"mình đi ngày nào / mấy người?"* khi khách đang hỏi tiếp về chính sách/tiện ích.
   - Loại bỏ từ ngữ hành chính/tổng đài (`"làm thủ tục"`, `"họ tên đầy đủ"`, `"số điện thoại liên hệ"`, `"đảm bảo sự công bằng..."`, `"Vui lòng cung cấp"`, `"Khả dụng"`).
   - Tối thiểu 6 cặp ví dụ đối chiếu `[SAI]` vs `[ĐÚNG]` bao gồm ca giải chạy trail Cầu Đất dịp Festival Hoa, hỏi cộc lốc, xe giường nằm 5h sáng, kẹt dọn phòng 13h, gửi QR giữ cọc 30 phút và nhận ảnh bill chuyển khoản.

3. **Chốt chặn tự soi nhanh (`src/services/ai.js`) & tinh chỉnh nhịp Messenger (`src/services/messenger.js`)**:
   - Thêm `detectReplyViolations` + `verifyAndPolishReply(userMessage, draftReply, ...)` (giới hạn tối đa **1 lần rewrite ngầm**) bắt tự động: `MARKDOWN_OR_NUMBERED_LIST`, `RIGID_PRICE_BULLETS`, `BANNED_AI_PHRASE`, `SPATIAL_CONFLATION`, `UNSOLICITED_CAR_MENTION`, `UNSOLICITED_MOTORBIKE_MENTION`, `MIXED_TRANSPORT_CLAUSE`, `TOO_MANY_QUESTIONS`.
   - Phân biệt rõ `CLEANING_BUFFER` với kín lịch trong `toolCheckAvailability` (`suggested_check_in` có sẵn → giải thích lịch sự thời gian dọn dẹp 12h–14h thay vì báo nhầm `"đã kín lịch"`).
   - Chuẩn hóa suy luận năm cho ngày chưa qua trong năm hiện tại (VD: `27/12` khi hôm nay là `22/12/2026` phải giữ năm `2026`).
   - `messenger.js`: sanitize Markdown & danh sách đánh số, tách `||SPLIT||` tối đa 2 bong bóng kèm `typing_on` (`700ms–2000ms`), debounce tin nhắn rời theo `psid` (`2500ms`, trần chờ `6000ms`).
