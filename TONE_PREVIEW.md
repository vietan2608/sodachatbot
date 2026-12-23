# XEM TRƯỚC GIỌNG VĂN CHATBOT SODA HOUSE (`TONE_PREVIEW.md`)

- **Thời gian chạy**: 2026-12-23T06:01:40.204Z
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
Dạ chào mình nha, cuối tuần bên em giá từ 450k tới 900k/đêm tùy hạng phòng ạ. Mình dự kiến lên Đà Lạt ngày cụ thể nào và đi mấy người để em ngó lịch phòng trống chính xác cho mình nhé 🌲
```

---

## ✅ T2_WEEKEND_QUOTE — Báo còn phòng + báo giá 2 đêm cuối tuần (25-27/12, xưng "mình")

**Khách nhắn:**
> Cuối tuần này 25-27/12 mình đi 2 người thì còn phòng nào ạ?

**Bot trả lời (2 bong bóng):**

*Bong bóng 1:*
```text
Dạ hai ngày cuối tuần 25-27/12 bên em vẫn còn phòng cho 2 người nè, giờ chuẩn nhận phòng là 14h và trả phòng 12h trưa hôm sau nha.
```

*Bong bóng 2:*
```text
Giá theo đêm để mình dễ tham khảo ạ:
- Phòng Đồi Thông: 650.000đ/đêm
- Phòng Săn Mây: 750.000đ/đêm
- Phòng Luxury: 900.000đ/đêm
- Phòng Double Nhỏ: 850.000đ/đêm
Mình thích ngắm góc phòng nào để em gửi video thực tế cho mình xem trước nhé 🌿
```

---

## ✅ T3_EARLY_CHECKIN_NIGHTBUS — Khách đi xe giường nằm tới Đà Lạt 5h sáng xin nhận sớm (xưng "chị")

**Khách nhắn:**
> Chị đi xe giường nằm tới Đà Lạt 5h sáng ngày 24/12, 2 người, có nhận phòng sớm được không em?

**Bot trả lời (2 bong bóng):**

*Bong bóng 1:*
```text
Dạ sáng sớm 5h Đà Lạt trời lạnh lắm chị ha, đi xe đêm lên tới nơi chắc chị mỏi người rồi. Tụi em có hỗ trợ nhận phòng sớm lúc 5h luôn nha chị, phụ thu nhận sớm là 50% giá đêm đầu ạ.
```

*Bong bóng 2:*
```text
Dạ em gửi giá các hạng phòng để chị tham khảo cho 2 người nè:
- Phòng Đồi Thông: 500.000đ/đêm
- Phòng Săn Mây: 600.000đ/đêm
- Phòng Luxury: 750.000đ/đêm
- Phòng Double Nhỏ: 700.000đ/đêm
Chị thích ưng góc phòng nào để em gửi video thực tế mình xem trước nhé ☕
```

---

## ✅ T4_CLEANING_BUFFER — Khách xin check-in 12h45 vướng giờ dọn phòng 2h sau ca trả 12h00 (xưng "anh")

**Khách nhắn:**
> Anh muốn check-in Phòng Đồi Thông lúc 12h45 ngày 24/12, 2 người tới 25/12 được không em?

**Bot trả lời (2 bong bóng):**

*Bong bóng 1:*
```text
Dạ tiếc quá anh ơi, tầm 12h45 phòng chưa kịp dọn xong cho mình rồi ạ. Khách trước 12h trưa mới trả nên tụi em cần dọn lại, thay chăn ga mới tinh tươm đón mình cho sạch sẽ.
```

*Bong bóng 2:*
```text
Anh cứ ghé home gửi hành lý trước, tầm 14h nhận phòng lên nghỉ ngơi là đẹp nhất nha. Mình có muốn tham khảo các hạng phòng trống khác để em gửi thông tin không ạ 😊
```

---

## ✅ T5_DEPOSIT_QR — Chốt phòng gửi QR + thông tin chuyển khoản cọc ấm áp (ảnh QR phải gửi trước chữ)

**Khách nhắn:**
> Cho anh chốt Phòng Săn Mây từ 26/12 đến 28/12 (2 đêm) cho 2 người nhé.
> Anh là Trần Minh, số 0901234567. Em giữ phòng gửi QR giúp anh nha.

**Bot trả lời (2 bong bóng):**

*Bong bóng 1:*
```text
Dạ em giữ Phòng Săn Mây cho anh Trần Minh (0901234567) từ ngày 26 đến 28/12 (2 đêm) rồi nha. Tổng tiền 2 đêm là 1.350.000đ, anh cọc trước 50% là 675.000đ giúp em nhé.
```

*Bong bóng 2:*
```text
Em gửi mã QR bên trên, hoặc anh chuyển qua:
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
