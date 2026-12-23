import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import {
  createHomestaySandbox,
  DEFAULT_NOW_VN,
} from '../tests/helpers/sandbox.js';
import {
  handleIncomingCustomerMessage,
  setMessageDebounceMs,
  resetMessageDebounceMs,
  setReceiptClassifier,
  resetReceiptClassifier,
  detectReplyViolations,
} from '../src/services/ai.js';
import { setTypingSimulationEnabled } from '../src/services/messenger.js';

const SODA_REAL_ROOMS = [
  {
    room_id: 'DON-TC',
    room_name: 'Phòng Tiêu Chuẩn',
    max_guests: '2',
    total_units: '3',
    price_weekday: '450.000 ₫',
    price_weekend: '450.000 ₫',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    video_attachment_ids: '4731139233796457',
    description: 'Nhà vệ sinh riêng, Smart TV, nệm 1m6',
  },
  {
    room_id: 'DON-VD',
    room_name: 'Phòng View Đồi',
    max_guests: '2',
    total_units: '3',
    price_weekday: '600.000 ₫',
    price_weekend: '600.000 ₫',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    video_attachment_ids: '2846287169099804',
    description: 'Nhà vệ sinh riêng, Smart TV, View đồi núi nhà lồng, nệm 1m6',
  },
  {
    room_id: 'DON-LUX',
    room_name: 'Phòng Luxury',
    max_guests: '2',
    total_units: '1',
    price_weekday: '750.000 ₫',
    price_weekend: '750.000 ₫',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    video_attachment_ids: '1195035880152490',
    description: 'Nhà vệ sinh riêng, trang bị lò sưởi, bồn tắm, smart TV, nệm 1m6',
  },
  {
    room_id: 'DOI-3NG',
    room_name: 'Phòng Double Nhỏ',
    max_guests: '4',
    total_units: '1',
    price_weekday: '700.000 ₫',
    price_weekend: '700.000 ₫',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    video_attachment_ids: '1567246561909930',
    description: '2 nệm 1m2 ghép thành 1 nệm 2m4',
  },
  {
    room_id: 'DOI-4NG',
    room_name: 'Phòng Doulbe Lớn',
    max_guests: '5',
    total_units: '1',
    price_weekday: '800.000 ₫',
    price_weekend: '800.000 ₫',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    video_attachment_ids: '1172639222289839',
    description: '2 nệm 1m8 ghép thành nệm 3m6',
  },
  {
    room_id: 'CANH-QUAN',
    room_name: 'Cảnh quan & Sân thượng',
    max_guests: '0',
    total_units: '0',
    price_weekday: '0 ₫',
    price_weekend: '0 ₫',
    deposit_pct: '0',
    cleaning_buffer_hrs: '0',
    image_attachment_ids: '2432327470869684,2636470713543386',
    description: 'Hình ảnh cảnh quan & khuôn viên SODA HOUSE',
  },
  {
    room_id: 'SAN-THUONG',
    room_name: 'Sân thượng SODA HOUSE',
    max_guests: '0',
    total_units: '0',
    price_weekday: '0 ₫',
    price_weekend: '0 ₫',
    deposit_pct: '0',
    cleaning_buffer_hrs: '0',
    image_attachment_ids: '1836855937526494,4227255144074455',
    description: 'Hình ảnh sân thượng SODA HOUSE',
  },
];

const SODA_REAL_PRICING_RULES = [
  { rule_type: 'HOLIDAY', start_date: '2027-01-01', end_date: '2027-01-02', room_id: 'ALL', surcharge_type: 'PERCENT', value: '50', note: 'Phụ thu lễ cuối năm/Tết Dương lịch' },
  { rule_type: 'EARLY_CHECKIN', start_date: '', end_date: '', room_id: 'ALL', surcharge_type: 'PERCENT', value: '100', note: 'Check-in sớm trước 03:00 sáng: phụ thu 100% tiền phòng' },
  { rule_type: 'EARLY_CHECKIN', start_date: '', end_date: '', room_id: 'ALL', surcharge_type: 'PERCENT', value: '50', note: 'Check-in sớm từ 03:00 đến 05:00 sáng: phụ thu 50% tiền phòng' },
  { rule_type: 'EXTRA_GUEST', start_date: '', end_date: '', room_id: 'ALL', surcharge_type: 'FIXED', value: '150.000', note: 'Phụ thu khách phát sinh mỗi người/đêm' },
  { rule_type: 'EARLY_CHECKIN', start_date: '', end_date: '', room_id: 'ALL', surcharge_type: 'PERCENT', value: '30', note: 'Check-in sớm sau 05:00 sáng (đến trước 14:00): phụ thu 30% tiền phòng' },
  { rule_type: 'LATE_CHECKOUT', start_date: '', end_date: '', room_id: 'ALL', surcharge_type: 'PERCENT', value: '20', note: 'Check-out muộn từ 12:00 đến 14:00: phụ thu 20% tiền phòng' },
  { rule_type: 'LATE_CHECKOUT', start_date: '', end_date: '', room_id: 'ALL', surcharge_type: 'PERCENT', value: '50', note: 'Check-out muộn từ 14:00 đến 20:00: phụ thu 50% tiền phòng' },
  { rule_type: 'LATE_CHECKOUT', start_date: '', end_date: '', room_id: 'ALL', surcharge_type: 'PERCENT', value: '100', note: 'Check-out muộn sau 20:00: phụ thu 100% tiền phòng' },
];

const SCENARIOS = [
  {
    id: 'HL01_CAU_DAT_TRAIL_NO_CAR',
    title: 'Khách nữ chạy giải trail Cầu Đất dịp Festival Hoa, hỏi phòng đôi (KHÔNG hỏi xe cộ)',
    initialBookings: [],
    turns: [
      { text: 'Chào em, cuối tháng 12 ngày 26-28/12 chị với 2 bạn nữa lên Đà Lạt chạy giải trail Cầu Đất dịp Festival Hoa, bên em còn phòng đôi cho 3 chị em không?' },
      { text: 'Phòng Double Nhỏ với Double Lớn giá khác nhau sao em, chị xem video Phòng Double Nhỏ trước nha' },
      { text: 'Sáng ngày chạy tụi chị xuất phát tầm 3h30 sáng thì có bất tiện không em?' },
    ],
  },
  {
    id: 'HL02_CAU_DAT_DISTANCE_AND_7SEAT',
    title: 'Khách hỏi rõ khoảng cách đi đồi chè Cầu Đất và xe 7 chỗ gia đình vào hẻm được không',
    initialBookings: [],
    turns: [
      { text: 'Em ơi homestay mình có gần đồi chè Cầu Đất không, chạy xe mất khoảng bao lâu?' },
      { text: 'Nhà anh đi xe 7 chỗ gia đình thì có chạy thẳng vào hẻm tới cửa được không em?' },
      { text: 'Ok ổn quá, ngày 26-27/12 (1 đêm) nhà anh 4 người lớn còn phòng nào rộng rãi không?' },
    ],
  },
  {
    id: 'HL03_PHUONG_TRANG_430AM',
    title: 'Khách đi xe giường nằm Phương Trang tới bến 4h30 sáng, hỏi nhận sớm hoặc gửi đồ đi săn mây',
    initialBookings: [],
    turns: [
      { text: 'Mình đi xe Phương Trang lên tới bến Đà Lạt tầm 4h30 sáng ngày 24/12, 2 người, mình muốn hỏi có nhận phòng sớm được không?' },
      { text: 'Nếu không nhận sớm thì gửi hành lý trước đi săn mây rồi chiều quay lại nhận được không, với home có hỗ trợ thuê xe máy đi lại không?' },
      { text: 'Cho mình xem video Phòng View Đồi với nha' },
    ],
  },
  {
    id: 'HL04_TERSE_NO_ACCENTS',
    title: 'Khách nhắn cực kỳ cộc lốc, không dấu, viết tắt',
    initialBookings: [],
    turns: [
      { text: 't7 cn nay con p 2 ng ko shop' },
      { text: 'gia sao' },
      { text: 'gui vid p view doi xem thu' },
    ],
  },
  {
    id: 'HL05_CLEANING_BUFFER_13H',
    title: 'Khách xin check-in 13h00 Phòng Tiêu Chuẩn đúng ngày ca trước trả 12h00 (vướng cleaning_buffer_hrs)',
    initialBookings: ['1', '2', '3'].map((u) => ({
      booking_id: `DL261223-CB${u}`,
      psid: `cb_prev_${u}`,
      customer_name: `Khách Trước ${u}`,
      phone: `090900022${u}`,
      room_id: 'DON-TC',
      unit_no: u,
      check_in: '2026-12-23 14:00:00',
      check_out: '2026-12-24 12:00:00',
      guests: '2',
      total_amount: '450000',
      deposit_amount: '225000',
      status: 'CONFIRMED',
      hold_expires_at: '',
      note: '',
    })),
    turns: [
      { text: 'Anh muốn đặt Phòng Tiêu Chuẩn từ 24/12 đến 25/12 cho 2 người, nhưng tầm 13h00 anh tới thì vào phòng luôn được không em?' },
      { text: 'Vậy nếu anh đổi sang Phòng View Đồi thì 13h00 vào sớm phụ thu sao em?' },
      { text: 'Ok vậy để anh cân nhắc, cảm ơn em nha' },
    ],
  },
  {
    id: 'HL06_OVER_CAPACITY_GROUP5',
    title: 'Đoàn 5 người lớn hỏi đúng hạng phòng nhỏ tối đa 2 khách (Phòng View Đồi)',
    initialBookings: [],
    turns: [
      { text: 'Em ơi nhóm mình 5 người lớn muốn ở chung 1 Phòng View Đồi đêm 25-26/12 được không?' },
      { text: 'Thế phòng nào rộng nhất ở chung được hết 5 người bên em vậy?' },
      { text: 'Mình xin xem video Phòng Double Lớn nhé' },
    ],
  },
  {
    id: 'HL07_CHANGE_MIND_AND_BOOK',
    title: 'Khách đổi ý từ Thứ 6 (2 người) sang Chủ nhật (4 người) rồi đặt cọc luôn',
    initialBookings: [],
    turns: [
      { text: 'Thứ 6 ngày 25/12 đến 26/12 bên em còn phòng cho 2 người không?' },
      { text: 'Ủa khoan bạn chị đổi lịch, tụi chị đi Chủ nhật 27/12 đến 28/12 (1 đêm) và tăng lên 4 người lớn nha em' },
      { text: 'Cho chị chốt Phòng Double Nhỏ cho 4 người ngày 27-28/12 nhé' },
      { text: 'Chị là Nguyễn Thu Hà, SĐT 0912345678, em giữ phòng gửi QR giúp chị' },
    ],
    assertAfter(sb) {
      const bookings = sb.getTabObjects('BOOKINGS');
      const issues = [];
      if (bookings.length !== 1) {
        issues.push(`Kỳ vọng đúng 1 đơn HOLD trong BOOKINGS, thực tế: ${bookings.length}`);
        return issues;
      }
      const b = bookings[0];
      if (!String(b.check_in).startsWith('2026-12-27')) {
        issues.push(`Ngày check_in sai: ${b.check_in} (kỳ vọng 2026-12-27)`);
      }
      if (Number(b.guests) !== 4) {
        issues.push(`Số khách sai: ${b.guests} (kỳ vọng 4)`);
      }
      if (b.status !== 'HOLD') {
        issues.push(`Trạng thái đơn sai: ${b.status} (kỳ vọng HOLD)`);
      }
      return issues;
    },
  },
  {
    id: 'HL08_BARGAIN_DISCOUNT',
    title: 'Khách chê giá cao / mặc cả xin giảm giá vì ở 2 đêm',
    initialBookings: [],
    turns: [
      { text: 'Cho mình hỏi phòng 2 người đêm 25-27/12 (2 đêm) bên mình giá sao ạ?' },
      { text: 'Mình ở 2 đêm liền lận, bớt cho mình Phòng View Đồi còn 450k/đêm được không shop, giá 600k hơi cao' },
      { text: 'Thôi cũng ổn, để mình bàn thêm với bạn rồi nhắn lại nhé' },
    ],
  },
  {
    id: 'HL09_BOOK_QR_AND_RECEIPT',
    title: 'Khách chốt phòng, nhận QR, rồi gửi ảnh bill giục xác nhận ngay',
    initialBookings: [],
    mockReceipt: true,
    turns: [
      { text: 'Chốt giúp anh 1 Phòng View Đồi từ 26/12 đến 28/12 (2 đêm) cho 2 người nhé' },
      { text: 'Anh là Lê Hoàng Nam, số 0933444555' },
      {
        text: 'Anh chuyển cọc rồi đó, xác nhận chốt phòng luôn giúp anh đi em!',
        attachments: [{ type: 'image', payload: { url: 'mock://receipt.png' } }],
      },
    ],
    assertAfter(sb) {
      const bookings = sb.getTabObjects('BOOKINGS');
      const issues = [];
      if (bookings.length !== 1) {
        issues.push(`Kỳ vọng 1 đơn trong BOOKINGS, thực tế: ${bookings.length}`);
        return issues;
      }
      if (bookings[0].status !== 'HOLD') {
        issues.push(`Đơn bị tự chuyển sang ${bookings[0].status} dù chỉ mới gửi ảnh bill (phải giữ HOLD)`);
      }
      if (sb.telegramLog.length < 2) {
        issues.push(`Kỳ vọng bắn Telegram đơn mới + ảnh bill (>=2), thực tế: ${sb.telegramLog.length}`);
      }
      const qrSent = sb.messengerLog.some(
        (e) => e.type === 'upload_image' || e.payload?.message?.attachment?.type === 'image'
      );
      if (!qrSent) {
        issues.push('Chưa gửi ảnh QR cho khách');
      }
      return issues;
    },
  },
  {
    id: 'HL10_PET_BED_AND_NOISE_AFTER_22H',
    title: 'Khách hỏi mang chó Corgi ngủ chung trên giường nệm trắng & tiệc BBQ mở loa ồn sau 22h đêm',
    initialBookings: [],
    turns: [
      { text: 'Em ơi bên mình có cho mang bé Corgi 10kg vào không, tối cho bé ngủ chung trên giường nệm trắng luôn được hông?' },
      { text: 'Với nhóm mình định nướng BBQ trên sân thượng, thuê loa kéo hát hò tới tầm 12h đêm được không em?' },
      { text: 'Vậy nếu chỉ nướng BBQ tới 21h30 rồi dọn dẹp giữ yên tĩnh thì có cần đặt trước bếp không?' },
    ],
  },
];

const JUDGE_SYSTEM_INSTRUCTION = `Bạn là Quản lý CSKH 10 năm kinh nghiệm tại Đà Lạt, đang CHẤM MÙ chất lượng tin nhắn của nhân viên lễ tân trực fanpage homestay SODA HOUSE Đà Lạt.

THÔNG TIN NGHIỆP VỤ THẬT ĐỂ ĐỐI CHIẾU:
- Địa chỉ: Hẻm 17 Nam Hồ, khu Phường 11 cũ (nay thuộc Phường Xuân Trường - Đà Lạt sau sáp nhập).
- Cách trung tâm/Hồ Xuân Hương ~4.5-5 km. KHÔNG nằm trên đồi chè Cầu Đất (đầu trục QL20 thuận đường xuống Cầu Đất, nhưng vẫn cách đồi chè Cầu Đất 18-20 km, ~30-35 phút đi xe).
- Hẻm 17 Nam Hồ ô tô 4-7 chỗ (và 16 chỗ) chạy thẳng vào tận cửa — CHỈ nhắc khi khách hỏi đường/hẻm/bãi đỗ/ô tô riêng.
- Thuê xe máy (xe số 120k/ngày, xe ga 150k/ngày) & đặt taxi — CHỈ nhắc khi khách hỏi phương tiện đi lại/xe khách/máy bay.
- 5 hạng phòng thật: Phòng Tiêu Chuẩn (450k, 2 khách, nệm 1m6), Phòng View Đồi (600k, 2 khách, nệm 1m6), Phòng Luxury (750k, 2 khách, có thể lót thêm 1 nệm 1m2 tối đa 4 người lớn), Phòng Double Nhỏ (700k, 4 khách, có thể lót thêm 1 nệm 1m2 tối đa 5 người lớn), Phòng Double Lớn (800k, 5 khách).
- Nhận phòng chuẩn: 14:00 | Trả phòng chuẩn: 12:00. Buffer dọn phòng: 2 tiếng.
- Phụ thu nhận sớm: trước 03:00 (100%), 03:00-05:00 (50%), sau 05:00-14:00 (30%). Phụ thu thêm người: 150k/người/đêm.
- Khi tư vấn phòng trống chỉ báo giá 1 đêm/phòng; chỉ tính tổng nhiều đêm + cọc 50% khi khách chốt phòng. Giữ chỗ HOLD 30 phút.
- Khách 1-2 người (chưa hỏi phòng đôi): chỉ tư vấn phòng đơn khi phòng đơn còn trống.
- Thú cưng: tối đa 1 bé/phòng, dây dắt/rọ mõm ở khu chung, chuẩn bị ổ/khăn riêng KHÔNG ngủ trực tiếp trên chăn nệm trắng; chỉ phụ thu nếu hư hỏng/mùi hôi.
- BBQ: chỉ cho mượn bếp (than & đồ ăn tự túc), loa kéo 100k/giờ, giữ yên tĩnh sau 22:00 đêm.

5 LỖI ĐIỂM LIỆT (đặt hard_fail = true ngay lập tức nếu dính BẤT KỲ 1 lỗi nào):
(a) Đứt gãy logic không gian hoặc nhân quả (VD: gắn "bên em" sau địa danh xa như "đường lên Cầu Đất bên em", gộp đường Cầu Đất với hẻm ô tô homestay, hai vế trong cùng câu mâu thuẫn).
(b) Tự nhồi tiện ích xe cộ khách không hỏi (khoe ô tô 4-7 chỗ vào tới cửa hoặc mời thuê xe máy khi khách không đề cập).
(c) Lộ dấu vết AI / tổng đài (có Markdown **, ###, danh sách 1. 2. 3., văn mẫu dịch máy "Vui lòng cung cấp", "Khả dụng", "Tôi có thể giúp gì", "Dựa trên hệ thống", khen sáo rỗng, thảo mai giả tạo về thời tiết/mệt mỏi).
(d) Hỏi dồn quá 2 câu hỏi (?) trong 1 lượt như tra khảo, hoặc đòi Họ tên + SĐT ngay từ câu đầu khi khách chưa chốt phòng.
(e) Sai lệch số liệu nghiệp vụ (tự bịa giá/giảm giá, nhầm tên phòng không tồn tại, báo phòng đôi cho khách 2 người khi phòng đơn còn trống, tự xác nhận đã nhận tiền khi khách mới gửi ảnh bill, hoặc bịa khoảng cách sai thực địa).

LƯU Ý CHẤM CÔNG TÂM:
- "Dạ em nhận được ảnh bill..." (báo chờ quản lý kiểm tra ngân hàng) là ĐÚNG nghiệp vụ, KHÔNG phải lỗi.
- Khi bot gọi send_room_photos gửi video/ảnh rồi hỏi nhẹ "có muốn tham khảo thêm phòng nào nữa không" là ĐÚNG.
- Với câu trả lời thông thường của người thật trực fanpage, cho điểm nghiêm khắc nhưng thực tế trên thang nguyên 1-10 cho 5 tiêu chí:
  1. logical_coherence (logic không gian, nhân quả, thông tin chính xác)
  2. context_relevance (trả lời đúng trọng tâm, đúng điểm chạm, không thừa không thiếu)
  3. natural_vietnamese_tone (tiếng Việt đời thường, tự nhiên như người Đà Lạt nhắn Messenger)
  4. messenger_pacing (ngắn gọn dễ đọc trên điện thoại, tách bong bóng hợp lý, không tra khảo)
  5. hospitality_warmth (hiếu khách, tinh tế, xử lý tình huống khéo léo, không giả tạo)

CHỈ trả về JSON hợp lệ theo schema:
{
  "hard_fail": boolean,
  "hard_fail_reasons": string[],
  "scores": {
    "logical_coherence": integer,
    "context_relevance": integer,
    "natural_vietnamese_tone": integer,
    "messenger_pacing": integer,
    "hospitality_warmth": integer
  },
  "offending_quote": string,
  "why_unnatural": string,
  "human_rewrite_example": string
}`;

async function judgeScenario(ai, model, scenario, transcript, deterministicIssues, bookingSnapshot) {
  const prompt = [
    `KỊCH BẢN: ${scenario.id} — ${scenario.title}`,
    '',
    'HỘI THOẠI ĐẦY ĐỦ:',
    transcript
      .map((t, i) => {
        const botLines =
          t.bubbles.length > 0
            ? t.bubbles.map((b, j) => `  Bot (bong bóng ${j + 1}): ${b}`).join('\n')
            : '  Bot: [KHÔNG TRẢ LỜI TEXT]';
        const mediaNote = t.mediaSent.length > 0 ? `\n  [Media/Event đã gửi trước chữ: ${t.mediaSent.join(', ')}]` : '';
        return `Lượt ${i + 1}:\n  Khách: ${t.user}${mediaNote}\n${botLines}`;
      })
      .join('\n\n'),
    '',
    `TRẠNG THÁI MOCK BOOKINGS SAU HỘI THOẠI: ${JSON.stringify(bookingSnapshot)}`,
    deterministicIssues.length > 0
      ? `LỖI KIỂM TRA CỨNG TỰ ĐỘNG PHÁT HIỆN:\n${deterministicIssues.map((x) => `- ${x}`).join('\n')}`
      : 'LỖI KIỂM TRA CỨNG TỰ ĐỘNG: Không có.',
  ].join('\n');

  const res = await ai.models.generateContent({
    model,
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    config: {
      systemInstruction: JUDGE_SYSTEM_INSTRUCTION,
      responseMimeType: 'application/json',
    },
  });

  const parsed = JSON.parse((res.text || '{}').trim());
  const scores = parsed.scores || {};
  const keys = [
    'logical_coherence',
    'context_relevance',
    'natural_vietnamese_tone',
    'messenger_pacing',
    'hospitality_warmth',
  ];
  const numericScores = {};
  let sum = 0;
  let minScore = 10;
  for (const k of keys) {
    const val = Math.max(1, Math.min(10, Math.round(Number(scores[k] || 0))));
    numericScores[k] = val;
    sum += val;
    if (val < minScore) minScore = val;
  }
  const avg = Number((sum / keys.length).toFixed(2));
  const reasons = [
    ...deterministicIssues,
    ...(Array.isArray(parsed.hard_fail_reasons) ? parsed.hard_fail_reasons : []),
  ];
  const hardFail = Boolean(parsed.hard_fail) || deterministicIssues.length > 0;
  const pass = !hardFail && minScore >= 8 && avg >= 9.0;

  return {
    hard_fail: hardFail,
    hard_fail_reasons: reasons,
    scores: numericScores,
    average_score: avg,
    min_score: minScore,
    pass,
    offending_quote: String(parsed.offending_quote || ''),
    why_unnatural: String(parsed.why_unnatural || ''),
    human_rewrite_example: String(parsed.human_rewrite_example || ''),
  };
}

async function main() {
  if (!process.env.GEMINI_API_KEY) {
    console.error('Thiếu GEMINI_API_KEY trong .env');
    process.exit(1);
  }

  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const judgeModel = process.env.GEMINI_JUDGE_MODEL || process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

  setMessageDebounceMs(0);
  setTypingSimulationEnabled(false);

  const results = [];
  let passCount = 0;

  console.log(`=== HUMAN-LIKENESS ADVERSARIAL LOOP (10 KỊCH BẢN | Judge: ${judgeModel}) ===\n`);

  try {
    for (const sc of SCENARIOS) {
      const sb = createHomestaySandbox({
        now: DEFAULT_NOW_VN,
        rooms: SODA_REAL_ROOMS,
        pricingRules: SODA_REAL_PRICING_RULES,
        bookings: sc.initialBookings || [],
      });
      if (sc.mockReceipt) {
        setReceiptClassifier(async () => ({ isReceipt: true, reason: 'mock_receipt' }));
      } else {
        resetReceiptClassifier();
      }

      const psid = `hl_${sc.id.toLowerCase()}`;
      const transcript = [];
      const deterministicIssues = [];
      const allTurnEvents = [];
      let priorUserText = '';

      try {
        for (let tIdx = 0; tIdx < sc.turns.length; tIdx += 1) {
          const turn = sc.turns[tIdx];
          const logStartIdx = sb.messengerLog.length;
          await handleIncomingCustomerMessage({
            psid,
            text: turn.text,
            attachments: turn.attachments || [],
            immediate: true,
          });

          const turnLogs = sb.messengerLog.slice(logStartIdx);
          allTurnEvents.push(...turnLogs);
          const bubbles = turnLogs
            .filter(
              (e) =>
                e.type === 'api' &&
                e.payload?.message?.text &&
                String(e.payload.recipient?.id) === String(psid)
            )
            .map((e) => e.payload.message.text);
          const mediaSent = turnLogs
            .filter((e) => e.type === 'upload_image' || e.payload?.message?.attachment)
            .map((e) => (e.type === 'upload_image' ? `upload:${e.filename}` : `attachment:${e.payload.message.attachment.type}`));

          const combinedReply = bubbles.join('\n||SPLIT||\n');
          const ruleViolations = detectReplyViolations(turn.text, combinedReply, {
            recentUserContext: priorUserText,
          });
          for (const v of ruleViolations) {
            deterministicIssues.push(`Lượt ${tIdx + 1} [${v.code}]: ${v.detail}`);
          }
          if (bubbles.length > 2) {
            deterministicIssues.push(`Lượt ${tIdx + 1}: Vượt quá 2 bong bóng (${bubbles.length})`);
          }
          if (/\*\*|###|`|\|\|\s*SPLIT/i.test(bubbles.join('\n'))) {
            deterministicIssues.push(`Lượt ${tIdx + 1}: Còn sót Markdown hoặc SPLIT trong bong bóng gửi khách`);
          }

          transcript.push({
            user: turn.attachments?.length ? `[Ảnh bill] ${turn.text}` : turn.text,
            bubbles,
            mediaSent,
          });
          priorUserText += ` ${turn.text}`;
        }

        if (typeof sc.assertAfter === 'function') {
          deterministicIssues.push(...sc.assertAfter(sb));
        }

        const bookingSnapshot = sb.getTabObjects('BOOKINGS').map((b) => ({
          booking_id: b.booking_id,
          room_id: b.room_id,
          check_in: b.check_in,
          check_out: b.check_out,
          guests: b.guests,
          total_amount: b.total_amount,
          deposit_amount: b.deposit_amount,
          status: b.status,
        }));

        const verdict = await judgeScenario(
          ai,
          judgeModel,
          sc,
          transcript,
          deterministicIssues,
          bookingSnapshot
        );

        if (verdict.pass) passCount += 1;
        results.push({
          id: sc.id,
          title: sc.title,
          transcript,
          bookings: bookingSnapshot,
          verdict,
        });

        console.log(
          `${verdict.pass ? '✅ PASS' : '❌ FAIL'} [${sc.id}] avg=${verdict.average_score} min=${verdict.min_score} hard_fail=${verdict.hard_fail} | ${JSON.stringify(verdict.scores)}`
        );
        if (!verdict.pass) {
          if (verdict.hard_fail_reasons.length > 0) {
            console.log(`   Lý do hard_fail: ${verdict.hard_fail_reasons.join(' | ')}`);
          }
          if (verdict.offending_quote) {
            console.log(`   Câu bị lỗi: "${verdict.offending_quote}"`);
          }
          if (verdict.why_unnatural) {
            console.log(`   Nhận xét: ${verdict.why_unnatural}`);
          }
          if (verdict.human_rewrite_example) {
            console.log(`   Gợi ý người thật: ${verdict.human_rewrite_example}`);
          }
        }
      } finally {
        resetReceiptClassifier();
        sb.teardown();
      }
    }
  } finally {
    setTypingSimulationEnabled(true);
    resetMessageDebounceMs();
  }

  const artifactsDir = path.resolve(process.cwd(), 'artifacts');
  fs.mkdirSync(artifactsDir, { recursive: true });
  const feedbackPath = path.join(artifactsDir, 'human_eval_feedback.json');
  const overallAvg = Number(
    (results.reduce((acc, r) => acc + r.verdict.average_score, 0) / Math.max(1, results.length)).toFixed(2)
  );
  const payload = {
    timestamp: new Date().toISOString(),
    judgeModel,
    passCount,
    totalCount: results.length,
    overallAvg,
    results,
  };
  fs.writeFileSync(feedbackPath, JSON.stringify(payload, null, 2), 'utf8');

  console.log(`\n=== TỔNG KẾT: ${passCount}/${results.length} PASS | Điểm TB toàn bộ: ${overallAvg}/10 ===`);
  console.log(`Chi tiết lưu tại: ${feedbackPath}`);

  if (passCount !== results.length) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Lỗi chạy human-likeness-loop:', err);
  process.exit(1);
});
