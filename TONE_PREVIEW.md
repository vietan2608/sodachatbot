# XEM TRƯỚC GIỌNG VĂN CHATBOT SODA HOUSE (`TONE_PREVIEW.md`)

- **Thời gian chạy**: 2026-12-23T06:20:48.882Z
- **Kết quả**: **6/6 PASS**
- **Prompt nguồn**: `src/prompts/persona_prompt.md`

---

## ✅ T1_SHORT_QUERY — Khách nhắn rời rạc cộc lốc ("Shop ơi" -> "Cuối tuần còn phòng ko, giá sao shop")

**Khách nhắn:**
> Shop ơi
> Cuối tuần còn phòng ko, giá sao shop

**Bot trả lời (1 bong bóng):**

*Bong bóng 1:*
```text
Dạ chào mình nha, cuối tuần này bên em giá dao động từ 450k tới 800k/đêm tùy hạng phòng ạ. Mình dự kiến lên Đà Lạt vào hai ngày nào và đi mấy người để em ngó lịch phòng trống chính xác cho mình nhé ☕
```

---

## ✅ T2_WEEKEND_QUOTE — Báo còn phòng + báo giá 2 đêm cuối tuần (25-27/12, 2 khách — CHỈ báo phòng đơn)

**Khách nhắn:**
> Cuối tuần này 25-27/12 mình đi 2 người thì còn phòng nào ạ?

**Bot trả lời (2 bong bóng):**

*Bong bóng 1:*
```text
Dạ hai ngày cuối tuần 25-27/12 bên em vẫn còn phòng cho 2 người nè, giờ nhận phòng chuẩn là 14h và trả phòng 12h trưa nha.
```

*Bong bóng 2:*
```text
Em gửi giá từng đêm để mình dễ tham khảo ạ:
- Phòng Tiêu Chuẩn: 450.000đ/đêm
- Phòng View Đồi: 600.000đ/đêm
- Phòng Luxury: 750.000đ/đêm

Mình thích ngắm góc phòng nào để em gửi video thực tế cho mình xem trước nhé 🌿
```

---

## ✅ T3_EARLY_CHECKIN_NIGHTBUS — Khách đi xe giường nằm tới Đà Lạt 5h sáng xin nhận sớm (không cảm thán giả tạo, CHỈ báo phòng đơn)

**Khách nhắn:**
> Chị đi xe giường nằm tới Đà Lạt 5h sáng ngày 24/12, 2 người, có nhận phòng sớm được không em?

**Bot trả lời (2 bong bóng):**

*Bong bóng 1:*
```text
Dạ tụi em có hỗ trợ nhận phòng sớm lúc 5h sáng ngày 24/12 luôn nha chị, phụ thu nhận sớm khung giờ này là 50% giá đêm ạ. Còn nếu chưa cần nhận sớm thì chị cứ ghé home gửi đồ trước rồi nghỉ ngơi ở sảnh, đợi tới 14h nhận phòng cũng thoải mái nha.
```

*Bong bóng 2:*
```text
Em gửi giá các hạng phòng đơn cho 2 người tham khảo ạ:
- Phòng Tiêu Chuẩn: 450.000đ/đêm
- Phòng View Đồi: 600.000đ/đêm
- Phòng Luxury: 750.000đ/đêm
Chị thích ngắm góc phòng nào để em gửi video thực tế xem trước nhé 🌿
```

---

## ✅ T4_CLEANING_BUFFER — Khách xin check-in 12h45 Phòng Tiêu Chuẩn vướng giờ dọn phòng 2h sau ca trả 12h00 (xưng "anh")

**Khách nhắn:**
> Anh muốn check-in Phòng Tiêu Chuẩn lúc 12h45 ngày 24/12, 2 người tới 25/12 được không em?

**Bot trả lời (2 bong bóng):**

*Bong bóng 1:*
```text
Dạ tiếc quá, Phòng Tiêu Chuẩn hôm đó đã kín lịch mất rồi ạ. Tầm 12h45 khách trước vừa trả phòng nên tụi em cần thời gian dọn dẹp sạch sẽ để đón mình lúc 14h nha.
```

*Bong bóng 2:*
```text
Mình tham khảo qua Phòng View Đồi hoặc Phòng Luxury cho 2 người nha:
- Phòng View Đồi: 600.000đ/đêm
- Phòng Luxury: 750.000đ/đêm
Mình muốn xem video thực tế phòng nào để em gửi mình xem trước nhé 🌿
```

---

## ✅ T5_DEPOSIT_QR — Chốt Phòng View Đồi gửi QR + thông tin chuyển khoản cọc ấm áp (ảnh QR phải gửi trước chữ)

**Khách nhắn:**
> Cho anh chốt Phòng View Đồi từ 26/12 đến 28/12 (2 đêm) cho 2 người nhé.
> Anh là Trần Minh, số 0901234567. Em giữ phòng gửi QR giúp anh nha.

**Bot trả lời (2 bong bóng):**

*Bong bóng 1:*
```text
Dạ em giữ Phòng View Đồi cho anh Trần Minh (0901234567) từ 26/12 đến 28/12 (2 đêm) rồi nha. Tổng tiền 2 đêm là 1.200.000đ, anh cọc trước 50% là 600.000đ giúp em nhé.
```

*Bong bóng 2:*
```text
Em gửi QR bên trên, hoặc anh chuyển qua:
MBBank - 0927156102 (DINH VIET AN)
Nội dung: Trần Minh 0901234567
Em giữ phòng chờ mình 30 phút nha, chuyển xong anh gửi giúp em tấm bill ạ 🌿
```

---

## ✅ T6_RECEIPT_ACK — Khách gửi ảnh bill chuyển khoản (ấm áp, giữ HOLD, không tự xác nhận đã nhận tiền)

**Khách nhắn:**
> [Ảnh bill chuyển khoản] Chị chuyển khoản cọc rồi nha em

**Bot trả lời (1 bong bóng):**

*Bong bóng 1:*
```text
Dạ em nhận được ảnh bill mình gửi rồi nha, em chuyển quản lý kiểm tra ngân hàng ít phút rồi nhắn xác nhận giữ phòng ngay cho mình nhé ☕
```

---
