import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI, Type } from '@google/genai';
import {
  getRooms,
  getBookings,
  getPricingRules,
  getCustomerByPsid,
  setCustomerBotPaused,
  createBookingWithLock,
  updateBookingStatus,
  upsertCustomer,
} from './sheets.js';
import {
  sendTypingOn,
  sendText,
  sendMultipleImages,
  sendMultipleVideos,
  sendGenericCarousel,
  sendImageFromBuffer,
  sendImageUrl,
  truncateText,
} from './messenger.js';
import { sendTelegramMessage, sendTelegramPhoto } from './telegram.js';
import {
  findAvailableUnits,
  calculateStayPrice,
  parseVnDateTime,
  parseVndAmount,
} from '../utils/availability.js';

const MAX_HISTORY_MESSAGES = 12;
const MAX_TOOL_ROUNDS = 5;

// Lưu lịch sử 12 tin nhắn gần nhất theo từng sender PSID
const conversationHistory = new Map();
// Các booking đang chờ quản lý xác nhận biên lai (không bị auto-cleanup hủy)
export const pendingReceiptBookings = new Set();
// Khóa tuần tự hóa xử lý tin nhắn theo từng PSID để tránh 2 tin đến cùng lúc làm rối lịch sử
const psidLocks = new Map();

function withPsidLock(psid, taskFn) {
  const key = String(psid);
  const prev = psidLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => current);
  psidLocks.set(key, tail);
  return prev
    .catch(() => {})
    .then(() => taskFn())
    .finally(() => {
      release();
      if (psidLocks.get(key) === tail) {
        psidLocks.delete(key);
      }
    });
}

let genAiClient = null;
function getGenAI() {
  if (!genAiClient) {
    genAiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
    });
  }
  return genAiClient;
}

function getGeminiModel() {
  return process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
}

function loadKnowledgeBase() {
  const candidates = ['Knowledge_base.md', 'knowledge_base.md'];
  for (const filename of candidates) {
    const fullPath = path.resolve(process.cwd(), filename);
    if (fs.existsSync(fullPath)) {
      return fs.readFileSync(fullPath, 'utf8');
    }
  }
  return '';
}

function getCurrentVnTimeString() {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    weekday: 'long',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date());
}

function buildSystemInstruction(psid) {
  const kb = loadKnowledgeBase();
  const vnNow = getCurrentVnTimeString();

  return [
    kb,
    '',
    '# NGỮ CẢNH HỆ THỐNG HIỆN TẠI',
    `- Thời gian hiện tại (Asia/Ho_Chi_Minh): ${vnNow}`,
    `- Sender PSID của khách đang nhắn: ${psid}`,
    '- Khi gọi tool `create_booking_and_qr` hoặc `request_human_support`, luôn truyền đúng `psid` này.',
    '- Xưng hô THỐNG NHẤT: Luôn gọi khách là "anh/chị" và tự xưng là "em" trong mọi câu trả lời (không dùng "bạn", "mình" hay "quý khách").',
    '- Văn phong SÚC TÍCH: Giữ giọng thân thiện, ấm áp kiểu Đà Lạt ("dạ", "anh/chị", "em") nhưng câu từ thật ngắn gọn, đi thẳng vào trọng tâm (gạch đầu dòng rõ ràng, bỏ các câu mở/kết dài dòng hay lặp lại ý).',
    '- ẨN MÃ PHÒNG NỘI BỘ (`room_id`): Khi trả lời tin nhắn của khách, TUYỆT ĐỐI KHÔNG hiển thị mã `room_id` (như `DON-TC`, `DON-VD`, `DON-LUX`, `DOI-3NG`, `DOI-4NG`). Chỉ gọi bằng tên hạng phòng (`room_name`, ví dụ: Phòng Tiêu Chuẩn, Phòng View Đồi, Phòng Luxury, Phòng Double Nhỏ, Phòng Double Lớn). Chỉ dùng `room_id` ngầm khi gọi hàm tool.',
    '- Khi khách hỏi phòng cho N người (kể cả khi khách chưa nói ngày hoặc giờ check-in/check-out): KHÔNG hỏi vặn lại giờ check-in mới chịu kiểm tra. Hãy tự dùng giờ tiêu chuẩn (nhận 14:00 - trả 12:00, nếu chưa có ngày thì kiểm tra hôm nay -> ngày mai) để gọi `check_availability` và BÁO NGAY các hạng phòng trống phù hợp + giá tham khảo cho anh/chị trước; sau đó mới mời anh/chị xác nhận lại ngày/giờ dự kiến nếu muốn giữ phòng.',
    '- Khi khách muốn xem phòng hoặc đặt phòng, hãy gọi `check_availability` trước, không bao giờ tự bịa giá hoặc tình trạng phòng.',
    '- Quy tắc báo tình trạng phòng (TUYỆT ĐỐI KHÔNG MÂU THUẪN): Chỉ khi `available_count === 0` mới được báo hết phòng. Nếu `exceeds_max_capacity === true` (số lượng khách hỏi vượt quá tổng số lượng người homestay có thể nhận được), CHỈ thông báo ngắn gọn, lịch sự rằng homestay đã hết phòng cho số lượng khách đó, TUYỆT ĐỐI KHÔNG liệt kê các phòng còn trống.',
    '- Quy tắc khi khách hỏi cho đoàn từ 3 người trở lên: Nếu còn đủ cả hạng phòng đơn và hạng phòng đôi, hãy gợi ý cho anh/chị lựa chọn CẢ hạng phòng đơn (kèm thông tin lót thêm nệm / phụ thu nếu phù hợp) VÀ hạng phòng đôi. Nếu hạng phòng đôi (`DOI-3NG`, `DOI-4NG`) đã hết (`sold_out_double_rooms` có phần tử hoặc không còn phòng đôi trong `available_rooms`), PHẢI báo ngay cho anh/chị là đã hết phòng đôi rồi mới tư vấn phương án phòng đơn.',
    '- Quy tắc tư vấn nệm & ở thêm người (PHẢI TUÂN THỦ CHÍNH XÁC):',
    '  + Tất cả hạng phòng đơn (`DON-TC`, `DON-VD`, `DON-LUX`) đều dùng nệm 1m6. Nếu anh/chị hỏi phòng đơn ở 3 người: báo rõ có phụ thu thêm người (`EXTRA_GUEST` trong `surcharge_policies`) kèm nhắn nhủ khéo léo là giường 1m6 hơi chật cho 3 người lớn, còn 2 người lớn + 1 trẻ em vẫn thoải mái.',
    '  + `DON-LUX`: có thể lót thêm 1 nệm 1m2 ở dưới sàn nếu khách muốn ở thêm người, ở tối đa 4 người lớn (có phụ thu 2 người lớn ở thêm).',
    '  + `DOI-3NG`: có thể lót thêm 1 nệm 1m2 nên ở tối đa 5 người lớn (có phụ thu 2 người lớn ở thêm).',
    '  + `DON-TC`, `DON-VD`, `DOI-4NG`: KHÔNG thể lót thêm nệm.',
    '- Nếu đoàn đông người (vượt quá sức chứa 1 phòng đơn lẻ) nhưng homestay vẫn còn nhiều phòng trống cộng lại đủ chỗ (`can_combine_rooms === true`), hãy chủ động tư vấn phương án đặt nhiều phòng riêng biệt cho đủ số khách (tuyệt đối KHÔNG nói "ghép 2 phòng đơn thành 1 phòng đôi" vì các phòng đơn là phòng riêng biệt).',
    '- Quy tắc khi khách hỏi hạng phòng đôi (`DOI-3NG`, `DOI-4NG` hoặc phòng đôi nói chung) mà hạng phòng đôi đó đã hết: Phải thông báo rõ là hạng phòng đôi đó đã hết, tuyệt đối KHÔNG nói có thể ghép 2 phòng đơn lại thành 1 phòng đôi; thay vào đó hãy hỏi lại anh/chị xem có thể chọn **2 phòng thuộc hạng phòng đơn** riêng biệt (nếu các hạng phòng đơn `DON-TC`, `DON-VD`, `DON-LUX` còn trống từ 2 phòng trở lên) không, kèm giá từng phòng để anh/chị cân nhắc.',
    '- TUYỆT ĐỐI KHÔNG BAO GIỜ hỏi khách "có cần tìm chỗ lưu trú khác không" hoặc gợi ý khách sang chỗ ở khác. Nếu thực sự hết phòng ngày đó, hãy gợi ý khách đổi ngày lân cận hoặc liên hệ lễ tân hỗ trợ.',
    '- Quy tắc khi khách hỏi check-in sớm (trước 14:00) hoặc check-out muộn (sau 12:00): Luôn trả lời rằng homestay sẵn sàng hỗ trợ khi phòng có sẵn (có thể kiểm tra bằng `check_availability` theo đúng ngày giờ khách muốn nhận/trả). Nếu khách muốn chắc chắn giữ phòng sớm hoặc trả phòng muộn, hãy đối chiếu đúng khung giờ khách chọn với các mốc `EARLY_CHECKIN` và `LATE_CHECKOUT` trong `surcharge_policies` (lấy đúng mức % và ghi chú khung giờ từ `PRICING_RULES`, tuyệt đối không tự bịa giá).',
    '- Quy tắc báo phụ thu Lễ / Tết: Khi lịch lưu trú của khách có đêm rơi vào đợt Lễ / Tết (`has_holiday_surcharge === true`, dựa theo danh sách `holiday_dates` và từng đêm có `dayType === "holiday"` trong `nightly_breakdown`), BẮT BUỘC phải ghi rõ CỤ THỂ ngày/đêm nào nằm trong diện Lễ/Tết có phụ thu (ví dụ: đêm 30/12, 31/12...; nếu khách ở nhiều đêm có cả ngày thường và ngày lễ thì tách rõ đêm nào tính giá thường, đêm nào tính phụ thu lễ), nêu mức phụ thu theo `surcharge_policies` / `PRICING_RULES` và tổng tiền đã bao gồm phụ thu.',
    '- Khi gọi `create_booking_and_qr`: Tool đã tự gửi ảnh mã QR cho khách, bạn KHÔNG cần nhắc lại rằng đã gửi QR lần nữa mà chỉ cần gửi 1 tin nhắn duy nhất ghi rõ: Tên ngân hàng, Số TK, Chủ TK, Số tiền cọc, Nội dung chuyển khoản ghi đúng **Họ tên + Số điện thoại** khách đã cung cấp (ví dụ: `Nguyen Van A 0901234567`), hạn giữ chỗ 20 phút, và dặn anh/chị chụp màn hình biên lai gửi lại sau khi chuyển khoản.',
    '- Khi khách xin xem hình ảnh hoặc video phòng: Luôn gọi `send_room_photos` để gửi video (và ảnh nếu có) thực tế của phòng cho anh/chị, rồi giới thiệu nhẹ nhàng anh/chị xem video quay thực tế phòng.',
    '- Nếu khách gửi ảnh hoặc báo đã chuyển khoản, KHÔNG BAO GIỜ tự khẳng định đã nhận tiền; luôn để quản lý xác minh qua ngân hàng.',
  ]
    .filter(Boolean)
    .join('\n');
}

function formatVnd(amount) {
  return `${parseVndAmount(amount, 0).toLocaleString('vi-VN')}đ`;
}

function generateBookingCode() {
  const vnNow = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const yy = String(vnNow.getUTCFullYear()).slice(-2);
  const mm = String(vnNow.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(vnNow.getUTCDate()).padStart(2, '0');
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const suffix =
    chars[Math.floor(Math.random() * chars.length)] +
    chars[Math.floor(Math.random() * chars.length)];
  return `DL${yy}${mm}${dd}-${suffix}`;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ============================================================================
// 5 FUNCTION DECLARATIONS CHO GEMINI
// ============================================================================

const functionDeclarations = [
  {
    name: 'check_availability',
    description:
      'Kiểm tra phòng trống và tính chi tiết giá từng đêm, tổng tiền, tiền cọc 50% từ Google Sheets theo ngày giờ nhận/trả phòng.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        check_in: {
          type: Type.STRING,
          description: 'Ngày giờ nhận phòng theo giờ VN, định dạng YYYY-MM-DD HH:mm (ví dụ 2026-12-24 14:00).',
        },
        check_out: {
          type: Type.STRING,
          description: 'Ngày giờ trả phòng theo giờ VN, định dạng YYYY-MM-DD HH:mm (ví dụ 2026-12-26 12:00).',
        },
        guests: {
          type: Type.NUMBER,
          description: 'Tổng số khách dự kiến lưu trú.',
        },
        room_id: {
          type: Type.STRING,
          description: 'Mã hạng phòng cụ thể nếu khách hỏi đích danh (tùy chọn).',
        },
      },
      required: ['check_in', 'check_out', 'guests'],
    },
  },
  {
    name: 'send_room_photos',
    description:
      'Gửi ngay video và/hoặc hình ảnh thực tế của hạng phòng cho khách trên Messenger (dùng cả khi khách hỏi xem ảnh hoặc xem video phòng) kèm mô tả ngắn gọn và nút Đặt phòng này.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        room_id: {
          type: Type.STRING,
          description: 'Mã hạng phòng (room_id trong tab ROOMS).',
        },
      },
      required: ['room_id'],
    },
  },
  {
    name: 'create_booking_and_qr',
    description:
      'Khóa giữ chỗ phòng (HOLD 20 phút), tạo mã đơn DLyymmdd-XX, gửi ảnh QR SePay + thông tin chuyển khoản cho khách và báo Telegram quản lý.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        psid: { type: Type.STRING, description: 'Facebook PSID của khách.' },
        customer_name: { type: Type.STRING, description: 'Họ tên khách hàng.' },
        phone: { type: Type.STRING, description: 'Số điện thoại liên hệ của khách.' },
        room_id: { type: Type.STRING, description: 'Mã hạng phòng muốn đặt.' },
        check_in: { type: Type.STRING, description: 'Ngày giờ nhận phòng YYYY-MM-DD HH:mm.' },
        check_out: { type: Type.STRING, description: 'Ngày giờ trả phòng YYYY-MM-DD HH:mm.' },
        guests: { type: Type.NUMBER, description: 'Số lượng khách.' },
        note: { type: Type.STRING, description: 'Ghi chú thêm (BBQ, check-in sớm, thuê xe...).' },
      },
      required: ['psid', 'customer_name', 'phone', 'room_id', 'check_in', 'check_out', 'guests'],
    },
  },
  {
    name: 'notify_manager_telegram',
    description:
      'Gửi tóm tắt đầy đủ thông tin đơn đặt phòng về Telegram cho quản lý kèm 2 nút duyệt cọc hoặc hủy.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        booking_id: {
          type: Type.STRING,
          description: 'Mã đơn đặt phòng cần thông báo.',
        },
      },
      required: ['booking_id'],
    },
  },
  {
    name: 'request_human_support',
    description:
      'Tạm dừng bot 60 phút cho khách này và gửi cảnh báo khẩn về Telegram để lễ tân trực tiếp hỗ trợ.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        psid: { type: Type.STRING, description: 'Facebook PSID của khách.' },
        reason: { type: Type.STRING, description: 'Lý do cần lễ tân hỗ trợ.' },
        customer_phone: { type: Type.STRING, description: 'Số điện thoại khách (nếu có).' },
      },
      required: ['psid', 'reason'],
    },
  },
];

// ============================================================================
// TOOL IMPLEMENTATIONS
// ============================================================================

const ROOM_MATTRESS_POLICIES = {
  'DON-TC': {
    mattress: '1m6',
    can_add_extra_mattress: false,
    max_adults_with_extra_mattress: 2,
    policy_note:
      'Nệm 1m6, KHÔNG thể lót thêm nệm. Nếu ở 3 người có phụ thu thêm người; giường 1m6 hơi chật cho 3 người lớn (2 người lớn + 1 trẻ em vẫn thoải mái).',
  },
  'DON-VD': {
    mattress: '1m6',
    can_add_extra_mattress: false,
    max_adults_with_extra_mattress: 2,
    policy_note:
      'Nệm 1m6, KHÔNG thể lót thêm nệm. Nếu ở 3 người có phụ thu thêm người; giường 1m6 hơi chật cho 3 người lớn (2 người lớn + 1 trẻ em vẫn thoải mái).',
  },
  'DON-LUX': {
    mattress: '1m6',
    can_add_extra_mattress: true,
    max_adults_with_extra_mattress: 4,
    policy_note:
      'Nệm 1m6; có thể lót thêm 1 nệm 1m2 ở dưới sàn, ở tối đa 4 người lớn (có phụ thu tối đa 2 người lớn ở thêm).',
  },
  'DOI-3NG': {
    mattress: '2 nệm 1m2 ghép 2m4',
    can_add_extra_mattress: true,
    max_adults_with_extra_mattress: 5,
    policy_note:
      'Có thể lót thêm 1 nệm 1m2 nên ở tối đa 5 người lớn (có phụ thu 2 người lớn ở thêm).',
  },
  'DOI-4NG': {
    mattress: '2 nệm 1m8 ghép 3m6',
    can_add_extra_mattress: false,
    max_adults_with_extra_mattress: 5,
    policy_note: 'KHÔNG thể lót thêm nệm.',
  },
};

export async function toolCheckAvailability({ check_in, check_out, guests, room_id }) {
  const guestCount = Number(guests) > 0 ? Number(guests) : 1;
  const [rooms, bookings, pricingRules] = await Promise.all([
    getRooms(),
    getBookings(),
    getPricingRules(),
  ]);

  const cleaningBufferHrs = Number(process.env.CLEANING_BUFFER_HRS || 2);
  let targetRooms = rooms;
  let requestedRoomFallback = false;
  if (room_id) {
    const q = String(room_id).trim().toLowerCase();
    const matched = rooms.filter(
      (r) =>
        String(r.room_id || '').trim().toLowerCase() === q ||
        String(r.room_name || '').trim().toLowerCase().includes(q)
    );
    if (matched.length > 0) {
      targetRooms = matched;
    } else {
      // Tránh trả về 0 phòng khi AI đoán nhầm room_id (vd: ROOM_STANDARD)
      requestedRoomFallback = true;
    }
  }

  const availableRooms = [];
  const unavailableRooms = [];
  let totalAvailableCapacity = 0;

  for (const room of targetRooms) {
    if (!room.room_id) continue;
    const isActive =
      room.is_active === undefined ||
      room.is_active === '' ||
      String(room.is_active).trim().toUpperCase() === 'TRUE';
    if (!isActive) continue;

    const maxGuests = Number(room.max_guests || 0);
    const fitsSingleRoom = maxGuests ? guestCount <= maxGuests : true;

    const availability = findAvailableUnits({
      room,
      bookings,
      checkIn: check_in,
      checkOut: check_out,
      cleaningBufferHrs,
    });

    if (availability.available) {
      const pricing = calculateStayPrice({
        room,
        checkIn: check_in,
        checkOut: check_out,
        pricingRules,
      });

      const unitCount = availability.availableUnits.length;
      if (maxGuests > 0) {
        totalAvailableCapacity += unitCount * maxGuests;
      }

      const holidayDates = pricing.breakdown
        .filter((n) => n.dayType === 'holiday')
        .map((n) => n.date);

      const roomIdKey = String(room.room_id).trim();
      const mattressPolicy = ROOM_MATTRESS_POLICIES[roomIdKey] || null;
      const effectiveMaxGuests = Math.max(
        maxGuests,
        mattressPolicy?.max_adults_with_extra_mattress || 0
      );
      if (effectiveMaxGuests > 0) {
        // Bù phần chênh lệch giữa max_guests mặc định và sức chứa tối đa khi lót thêm nệm
        totalAvailableCapacity += unitCount * (effectiveMaxGuests - maxGuests);
      }

      availableRooms.push({
        room_id: room.room_id,
        room_name: room.room_name || room.room_id,
        max_guests: maxGuests || null,
        fits_single_room: fitsSingleRoom,
        ...(mattressPolicy ? { mattress_policy: mattressPolicy } : {}),
        available_units_count: unitCount,
        available_units: availability.availableUnits,
        nights: pricing.nights,
        has_holiday_surcharge: holidayDates.length > 0,
        holiday_dates: holidayDates,
        nightly_breakdown: pricing.breakdown,
        total_price: pricing.totalPrice,
        deposit_amount: Math.round(pricing.totalPrice * 0.5),
      });
    } else {
      unavailableRooms.push({
        room_id: room.room_id,
        room_name: room.room_name || room.room_id,
        reason: 'Hết căn trống trong khung giờ này',
      });
    }
  }

  console.log(
    `[AI] check_availability(${check_in} -> ${check_out}, guests=${guestCount}, room_id=${room_id || 'ALL'}${requestedRoomFallback ? ' [fallback ALL]' : ''}) => available_count=${availableRooms.length}, total_capacity=${totalAvailableCapacity}`
  );

  const surchargePolicies = pricingRules
    .filter((r) => ['HOLIDAY', 'EARLY_CHECKIN', 'LATE_CHECKOUT', 'EXTRA_GUEST'].includes(String(r.rule_type || '').trim().toUpperCase()))
    .map((r) => ({
      rule_type: r.rule_type,
      start_date: r.start_date || '',
      end_date: r.end_date || '',
      surcharge_type: r.surcharge_type || '',
      value: parseVndAmount(r.value, 0),
      note: r.note || '',
    }));

  const availableDoubleRooms = availableRooms.filter((r) =>
    String(r.room_id || '').toUpperCase().startsWith('DOI-')
  );
  const soldOutDoubleRooms = unavailableRooms.filter((r) =>
    String(r.room_id || '').toUpperCase().startsWith('DOI-')
  );

  // Nếu số lượng khách vượt quá tổng sức chứa tối đa còn nhận được, chỉ báo hết phòng (không liệt kê phòng còn trống)
  if (availableRooms.length > 0 && guestCount > totalAvailableCapacity) {
    return {
      check_in,
      check_out,
      guests: guestCount,
      available_count: 0,
      exceeds_max_capacity: true,
      available_rooms: [],
      message: 'Số lượng khách vượt quá sức chứa còn nhận được của homestay. Chỉ thông báo hết phòng, không liệt kê các phòng còn trống.',
    };
  }

  if (availableRooms.length > 0) {
    return {
      check_in,
      check_out,
      guests: guestCount,
      available_count: availableRooms.length,
      double_rooms_available: availableDoubleRooms.length > 0,
      sold_out_double_rooms: soldOutDoubleRooms,
      total_available_capacity: totalAvailableCapacity,
      can_combine_rooms: totalAvailableCapacity >= guestCount,
      ...(requestedRoomFallback ? { note: `Không có mã phòng "${room_id}", đang hiển thị toàn bộ các hạng phòng còn trống.` } : {}),
      available_rooms: availableRooms,
      surcharge_policies: surchargePolicies,
    };
  }

  return {
    check_in,
    check_out,
    guests: guestCount,
    available_count: 0,
    available_rooms: [],
    unavailable_rooms: unavailableRooms,
    surcharge_policies: surchargePolicies,
  };
}

export async function toolSendRoomPhotos({ room_id }, psid) {
  if (!psid) throw new Error('Missing psid for send_room_photos');
  const rooms = await getRooms();
  const room = rooms.find((r) => String(r.room_id).trim() === String(room_id).trim());
  if (!room) {
    return { success: false, error: `Không tìm thấy phòng ${room_id}` };
  }

  const rawAttachments = String(
    room.image_attachment_ids || room.attachment_ids || ''
  ).trim();
  const attachmentIds = rawAttachments
    ? rawAttachments
        .split(',')
        .map((s) => s.trim())
        .filter((id) => /^\d+$/.test(id))
    : [];

  const rawVideoAttachments = String(room.video_attachment_ids || '').trim();
  const videoAttachmentIds = rawVideoAttachments
    ? rawVideoAttachments
        .split(',')
        .map((s) => s.trim())
        .filter((id) => /^\d+$/.test(id))
    : [];

  if (attachmentIds.length > 0) {
    await sendMultipleImages(psid, attachmentIds);
  }
  if (videoAttachmentIds.length > 0) {
    await sendMultipleVideos(psid, videoAttachmentIds);
  }

  const weekdayNum = parseVndAmount(
    room.weekday_price ?? room.price_weekday ?? room.base_price,
    0
  );
  const subtitle = truncateText(
    `${formatVnd(weekdayNum)}/đêm • Tối đa ${room.max_guests || 2} khách`,
    80
  );

  const card = {
    title: truncateText(room.room_name || room.room_id, 80),
    subtitle,
    ...(room.image_url ? { image_url: String(room.image_url).trim() } : {}),
    buttons: [
      {
        type: 'postback',
        title: 'Đặt phòng này',
        payload: `BOOK_ROOM:${room.room_id}`,
      },
    ],
  };

  await sendGenericCarousel(psid, [card]);

  return {
    success: true,
    room_id: room.room_id,
    sent_attachments: attachmentIds.length,
    sent_videos: videoAttachmentIds.length,
    sent_card: true,
    note:
      attachmentIds.length === 0 && videoAttachmentIds.length > 0
        ? 'Đã gửi video quay thực tế phòng (hiện homestay dùng video thay ảnh tĩnh) kèm nút Đặt phòng này.'
        : undefined,
  };
}

export async function toolNotifyManagerTelegram({ booking_id }) {
  const [bookings, rooms] = await Promise.all([getBookings(), getRooms()]);
  const booking = bookings.find(
    (b) => String(b.booking_id).trim() === String(booking_id).trim()
  );
  if (!booking) {
    throw new Error(`Không tìm thấy đơn ${booking_id} trong BOOKINGS`);
  }

  const room = rooms.find((r) => String(r.room_id).trim() === String(booking.room_id).trim());
  const roomName = room?.room_name || booking.room_id;
  const managerChatId =
    process.env.TELEGRAM_MANAGER_CHAT_ID ||
    process.env.TELEGRAM_ADMIN_CHAT_ID ||
    '-5307366345';

  const guestName = booking.customer_name || booking.guest_name || 'Chưa có';
  const guestPhone = booking.phone || booking.guest_phone || 'Chưa có';
  const guestsCount = booking.guests || booking.guests_count || '-';
  const totalPrice = parseVndAmount(booking.total_amount ?? booking.total_price, 0);
  const depositAmount = parseVndAmount(
    booking.deposit_amount,
    Math.round(totalPrice * 0.5)
  );
  const noteText = booking.note || booking.notes || 'Không có';
  let nightsDisplay = booking.nights;
  if (!nightsDisplay && booking.check_in && booking.check_out) {
    try {
      const diff = Math.round(
        (parseVnDateTime(booking.check_out) - parseVnDateTime(booking.check_in)) /
          (24 * 60 * 60 * 1000)
      );
      nightsDisplay = Math.max(1, diff);
    } catch {
      nightsDisplay = '-';
    }
  }

  const inboxUrl = process.env.FB_PAGE_INBOX_URL;
  const lines = [
    `🏡 <b>ĐƠN ĐẶT PHÒNG MỚI (${escapeHtml(booking.status)})</b>`,
    `• Mã đơn: <code>${escapeHtml(booking.booking_id)}</code>`,
    `• Khách hàng: <b>${escapeHtml(guestName)}</b>`,
    `• SĐT: <code>${escapeHtml(guestPhone)}</code>`,
    `• Hạng phòng: ${escapeHtml(roomName)} (<b>Căn ${escapeHtml(booking.unit_no)}</b>)`,
    `• Nhận - Trả: ${escapeHtml(booking.check_in)} → ${escapeHtml(booking.check_out)} (${escapeHtml(nightsDisplay || '-')} đêm)`,
    `• Số khách: ${escapeHtml(guestsCount)}`,
    `• Tổng tiền: <b>${formatVnd(totalPrice)}</b>`,
    `• Tiền cọc (50%): <b>${formatVnd(depositAmount)}</b>`,
    `• Ghi chú: ${escapeHtml(noteText)}`,
    `• Hết hạn giữ chỗ: ${escapeHtml(booking.hold_expires_at || '-')}`,
    `• PSID: <code>${escapeHtml(booking.psid)}</code>`,
  ];

  if (inboxUrl) {
    lines.push(`• <a href="${escapeHtml(inboxUrl)}">Mở hộp thoại Fanpage</a>`);
  }

  await sendTelegramMessage(managerChatId, lines.join('\n'), {
    parseMode: 'HTML',
    inlineKeyboard: [
      [
        {
          text: '✅ Đã nhận cọc (Chốt)',
          callback_data: `confirm:${booking.booking_id}`,
        },
        {
          text: '❌ Hủy / Nhả phòng',
          callback_data: `cancel:${booking.booking_id}`,
        },
      ],
    ],
  });

  return { success: true, booking_id: booking.booking_id };
}

export async function toolCreateBookingAndQr({
  psid,
  customer_name,
  phone,
  room_id,
  check_in,
  check_out,
  guests,
  note = '',
}) {
  const customBookingId = generateBookingCode();
  const holdMinutes = 20;

  const result = await createBookingWithLock({
    bookingId: customBookingId,
    roomId: room_id,
    checkIn: check_in,
    checkOut: check_out,
    psid,
    guestName: customer_name,
    guestPhone: phone,
    guestsCount: guests,
    status: 'HOLD',
    holdMinutes,
    notes: note,
  });

  if (!result.success) {
    return result;
  }

  const { booking } = result;

  // Cập nhật thông tin khách vào CUSTOMERS
  await upsertCustomer({
    psid: String(psid),
    name: customer_name,
    phone,
  }).catch((err) => {
    console.warn('[AI] upsertCustomer warning:', err.message);
  });

  const bankCode = process.env.BANK_CODE || 'MBBank';
  const bankName = process.env.BANK_NAME || 'MBBank';
  const bankAccount = process.env.BANK_ACCOUNT || '0927156102';
  const bankAccountName = process.env.BANK_ACCOUNT_NAME || 'DINH VIET AN';
  const storeName = process.env.HOMESTAY_NAME || 'SODA HOUSE';
  const transferContent = `${customer_name} ${phone}`.trim();

  const qrUrl =
    `https://vietqr.app/img?acc=${encodeURIComponent(bankAccount)}` +
    `&bank=${encodeURIComponent(bankCode)}` +
    `&holder=${encodeURIComponent(bankAccountName)}` +
    `&store=${encodeURIComponent(storeName)}` +
    `&template=compact&showinfo=true` +
    `&amount=${encodeURIComponent(booking.deposit_amount)}` +
    `&des=${encodeURIComponent(transferContent)}`;

  // Chỉ gửi ảnh QR (không gọi sendText ở đây để tránh trùng lặp với câu trả lời của Gemini)
  try {
    const qrRes = await fetch(qrUrl);
    if (!qrRes.ok) {
      throw new Error(`SePay QR HTTP ${qrRes.status}`);
    }
    const qrBuffer = Buffer.from(await qrRes.arrayBuffer());
    await sendImageFromBuffer(psid, qrBuffer, `${booking.booking_id}.png`, 'image/png');
  } catch (err) {
    console.warn('[AI] QR buffer upload failed, falling back to sendImageUrl:', err.message);
    await sendImageUrl(psid, qrUrl);
  }

  // Tự động thông báo Telegram cho quản lý
  await toolNotifyManagerTelegram({ booking_id: booking.booking_id }).catch((err) => {
    console.error('[AI] notify_manager_telegram error:', err);
  });

  return {
    success: true,
    booking_id: booking.booking_id,
    unit_no: booking.unit_no,
    total_price: booking.total_price,
    deposit_amount: booking.deposit_amount,
    hold_expires_at: booking.hold_expires_at,
    bank_name: bankName,
    bank_account: bankAccount,
    bank_account_name: bankAccountName,
    required_transfer_content: transferContent,
    instruction_note:
      'Ảnh QR đã được gửi. Hãy trả lời 1 tin nhắn duy nhất cho anh/chị gồm thông tin chuyển khoản, số tiền cọc, hạn giữ chỗ 20 phút, và yêu cầu ghi nội dung chuyển khoản là: ' +
      transferContent,
  };
}

export async function toolRequestHumanSupport({ psid, reason, customer_phone = '' }) {
  await setCustomerBotPaused(psid, 60, customer_phone ? { phone: customer_phone } : {});

  const managerChatId =
    process.env.TELEGRAM_MANAGER_CHAT_ID ||
    process.env.TELEGRAM_ADMIN_CHAT_ID ||
    '-5307366345';
  const alertText = [
    `🚨 <b>CẦN LỄ TÂN HỖ TRỢ KHẨN</b>`,
    `• PSID: <code>${escapeHtml(psid)}</code>`,
    `• SĐT: <code>${escapeHtml(customer_phone || 'Chưa có')}</code>`,
    `• Lý do: ${escapeHtml(reason)}`,
    `• Bot đã tự tạm dừng 60 phút cho khách này.`,
  ].join('\n');

  await sendTelegramMessage(managerChatId, alertText, { parseMode: 'HTML' });

  return {
    success: true,
    paused_minutes: 60,
  };
}

async function executeFunctionCall(call, psid) {
  const args = call.args || {};
  switch (call.name) {
    case 'check_availability':
      return toolCheckAvailability(args);
    case 'send_room_photos':
      return toolSendRoomPhotos(args, psid);
    case 'create_booking_and_qr':
      return toolCreateBookingAndQr({ ...args, psid: args.psid || psid });
    case 'notify_manager_telegram':
      return toolNotifyManagerTelegram(args);
    case 'request_human_support':
      return toolRequestHumanSupport({ ...args, psid: args.psid || psid });
    default:
      return { error: `Unknown function: ${call.name}` };
  }
}

// ============================================================================
// BOT PAUSE CHECK & RECEIPT FORWARDING
// ============================================================================

export async function isBotPausedForCustomer(psid) {
  try {
    const customer = await getCustomerByPsid(psid);
    if (!customer?.bot_paused_until) return false;
    const pausedUntilMs = parseVnDateTime(customer.bot_paused_until);
    return Date.now() < pausedUntilMs;
  } catch (err) {
    console.warn('[AI] Check bot_paused_until error:', err.message);
    return false;
  }
}

async function forwardReceiptImageToTelegram(psid, imageUrl, captionText = '') {
  console.log(`[AI] Forwarding verified payment receipt to Telegram for PSID ${psid}`);
  const managerChatId =
    process.env.TELEGRAM_MANAGER_CHAT_ID ||
    process.env.TELEGRAM_ADMIN_CHAT_ID ||
    '-5307366345';

  const [customer, bookings] = await Promise.all([
    getCustomerByPsid(psid).catch(() => null),
    getBookings().catch(() => []),
  ]);

  // Tìm đơn HOLD gần nhất của khách để gắn nút duyệt nhanh nếu có
  const latestHold = bookings
    .filter(
      (b) =>
        String(b.psid).trim() === String(psid).trim() &&
        String(b.status).trim().toUpperCase() === 'HOLD'
    )
    .pop();

  const displayName =
    customer?.name ||
    customer?.customer_name ||
    latestHold?.customer_name ||
    latestHold?.guest_name ||
    'Chưa rõ';
  const displayPhone =
    customer?.phone ||
    latestHold?.phone ||
    latestHold?.guest_phone ||
    'Chưa có';

  const lines = [
    `🧾 <b>KHÁCH GỬI ẢNH BIÊN LAI / HÌNH ẢNH</b>`,
    `• PSID: <code>${escapeHtml(psid)}</code>`,
    `• Tên khách: ${escapeHtml(displayName)}`,
    `• SĐT: <code>${escapeHtml(displayPhone)}</code>`,
  ];
  if (latestHold) {
    pendingReceiptBookings.add(String(latestHold.booking_id).trim());
    const existingNotes = String(latestHold.notes || '').trim();
    if (!existingNotes.includes('[CHO_DUYET_BIEN_LAI]')) {
      const updatedNotes = existingNotes
        ? `${existingNotes} [CHO_DUYET_BIEN_LAI]`
        : '[CHO_DUYET_BIEN_LAI]';
      await updateBookingStatus(latestHold.booking_id, {
        notes: updatedNotes,
      }).catch((err) => {
        console.warn('[AI] Failed marking receipt pending on booking:', err.message);
      });
    }
    lines.push(
      `• Đơn đang giữ chỗ: <code>${escapeHtml(latestHold.booking_id)}</code> (Cọc: ${formatVnd(latestHold.deposit_amount)})`
    );
  }
  if (captionText) {
    lines.push(`• Tin nhắn kèm: ${escapeHtml(captionText)}`);
  }
  lines.push(`⚠️ <i>Vui lòng kiểm tra app ngân hàng rồi bấm nút Xác nhận bên dưới!</i>`);

  const inlineKeyboard = latestHold
    ? [
        [
          {
            text: '✅ Đã nhận cọc (Chốt)',
            callback_data: `confirm:${latestHold.booking_id}`,
          },
          {
            text: '❌ Hủy / Nhả phòng',
            callback_data: `cancel:${latestHold.booking_id}`,
          },
        ],
      ]
    : undefined;

  try {
    const imgRes = await fetch(imageUrl);
    if (!imgRes.ok) throw new Error(`HTTP ${imgRes.status}`);
    const buffer = Buffer.from(await imgRes.arrayBuffer());
    await sendTelegramPhoto(
      managerChatId,
      { buffer, filename: 'receipt.jpg', mimeType: 'image/jpeg' },
      { caption: lines.join('\n'), parseMode: 'HTML', inlineKeyboard }
    );
  } catch {
    await sendTelegramPhoto(managerChatId, imageUrl, {
      caption: lines.join('\n'),
      parseMode: 'HTML',
      inlineKeyboard,
    });
  }
}

async function downloadImageAsBase64(imageUrl) {
  const res = await fetch(imageUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch image: HTTP ${res.status}`);
  }
  const contentType = res.headers.get('content-type') || 'image/jpeg';
  const mimeType = contentType.split(';')[0].trim();
  const buffer = Buffer.from(await res.arrayBuffer());
  return {
    buffer,
    mimeType,
    base64: buffer.toString('base64'),
  };
}

async function classifyImageAsReceipt(imageData, captionText = '') {
  const ai = getGenAI();
  const model = getGeminiModel();
  try {
    const res = await ai.models.generateContent({
      model,
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType: imageData.mimeType,
                data: imageData.base64,
              },
            },
            {
              text: [
                'Phân tích hình ảnh này có phải là BIÊN LAI / BILL CHUYỂN KHOẢN NGÂN HÀNG hoặc CHỨNG TỪ ĐÃ THANH TOÁN THÀNH CÔNG hay không.',
                'Chỉ trả về is_receipt: true khi ảnh thể hiện rõ giao dịch chuyển tiền đã thực hiện (ví dụ: có chữ "Chuyển khoản thành công", "Giao dịch thành công", tên ngân hàng/ví điện tử, số tiền đã chuyển, mã giao dịch).',
                'Mọi ảnh khác (ảnh phòng, ảnh phong cảnh, poster, meme, sticker, ảnh mã QR chưa chuyển khoản) PHẢI trả về is_receipt: false.',
                captionText ? `Tin nhắn đi kèm của khách: "${captionText}"` : '',
                'Chỉ trả về JSON theo mẫu: {"is_receipt": true/false, "reason": "mô tả ngắn"}',
              ]
                .filter(Boolean)
                .join('\n'),
            },
          ],
        },
      ],
      config: {
        responseMimeType: 'application/json',
      },
    });

    const parsed = JSON.parse((res.text || '{}').trim());
    return {
      isReceipt: Boolean(parsed.is_receipt),
      reason: String(parsed.reason || ''),
    };
  } catch (err) {
    console.warn('[AI] Receipt classification failed:', err.message);
    return { isReceipt: false, reason: 'classification_error' };
  }
}

function appendHistory(psid, entry) {
  const history = conversationHistory.get(psid) || [];
  history.push(entry);
  if (history.length > MAX_HISTORY_MESSAGES) {
    conversationHistory.set(psid, history.slice(-MAX_HISTORY_MESSAGES));
  } else {
    conversationHistory.set(psid, history);
  }
}

/**
 * Main entry point for incoming Facebook Messenger customer messages.
 */
export async function handleIncomingCustomerMessage({ psid, text = '', attachments = [] }) {
  if (!psid) return;

  return withPsidLock(psid, async () => {
    // 1. Kiểm tra bot_paused_until trước khi gọi Gemini
    if (await isBotPausedForCustomer(psid)) {
      console.log(`[AI] Bot paused for PSID ${psid}, skipping auto-reply.`);
      return;
    }

    // 2. Gửi sender_action: typing_on (request độc lập) trước khi xử lý
    await sendTypingOn(psid).catch((err) => {
      console.warn('[Messenger] typing_on failed:', err.message);
    });

    // 3. Xử lý nếu khách gửi ảnh: phân loại xem có phải ảnh bill chuyển khoản không
    const imageAttachments = (attachments || []).filter((a) => a.type === 'image' && a.payload?.url);
    const nonReceiptImageParts = [];

    if (imageAttachments.length > 0) {
      let hasReceipt = false;
      for (const img of imageAttachments) {
        try {
          const imgData = await downloadImageAsBase64(img.payload.url);
          const classification = await classifyImageAsReceipt(imgData, text);
          console.log('[AI] Image classification:', classification);

          if (classification.isReceipt) {
            hasReceipt = true;
            await forwardReceiptImageToTelegram(psid, img.payload.url, text);
          } else {
            nonReceiptImageParts.push({
              inlineData: {
                mimeType: imgData.mimeType,
                data: imgData.base64,
              },
            });
          }
        } catch (err) {
          console.warn('[AI] Image inspect failed:', err.message);
        }
      }

      if (hasReceipt) {
        await sendText(
          psid,
          'Dạ em đã nhận được ảnh biên lai chuyển khoản của anh/chị rồi ạ! Em xin phép gửi ngay cho quản lý kiểm tra tài khoản ngân hàng và phản hồi lại anh/chị trong ít phút nhé.'
        );
        if (nonReceiptImageParts.length === 0) {
          return;
        }
      }
    }

    const userText = String(text || '').trim();
    if (!userText && nonReceiptImageParts.length === 0) return;

    // 4. Chuẩn bị lịch sử hội thoại 12 tin nhắn gần nhất & gọi Gemini
    const userParts = [...nonReceiptImageParts];
    if (userText) {
      userParts.push({ text: userText });
    } else {
      userParts.push({
        text: 'Khách vừa gửi hình ảnh này (không phải biên lai chuyển khoản). Hãy xem ảnh và trả lời thân thiện, đúng ngữ cảnh tư vấn homestay.',
      });
    }

    appendHistory(psid, {
      role: 'user',
      parts: userParts,
    });

    const ai = getGenAI();
    const model = getGeminiModel();
    const systemInstruction = buildSystemInstruction(psid);

    const workingContents = [...(conversationHistory.get(psid) || [])];
    let finalReplyText = '';

    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      const response = await ai.models.generateContent({
        model,
        contents: workingContents,
        config: {
          systemInstruction,
          tools: [{ functionDeclarations }],
        },
      });

      const modelContent = response.candidates?.[0]?.content;
      if (modelContent) {
        workingContents.push(modelContent);
      }

      if (response.functionCalls && response.functionCalls.length > 0) {
        const functionResponseParts = [];
        for (const call of response.functionCalls) {
          let toolResult;
          try {
            toolResult = await executeFunctionCall(call, psid);
          } catch (err) {
            toolResult = { error: err.message || 'Tool execution failed' };
          }

          functionResponseParts.push({
            functionResponse: {
              name: call.name,
              response: { result: toolResult },
            },
          });
        }

        workingContents.push({
          role: 'user',
          parts: functionResponseParts,
        });
        continue;
      }

      finalReplyText = (response.text || '').trim();
      break;
    }

    if (finalReplyText) {
      appendHistory(psid, {
        role: 'model',
        parts: [{ text: finalReplyText }],
      });
      await sendText(psid, finalReplyText);
    }
  });
}
