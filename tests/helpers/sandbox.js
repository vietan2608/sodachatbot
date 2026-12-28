import zlib from 'node:zlib';
import { setSheetsAdapter, resetSheetsAdapter } from '../../src/services/sheets.js';
import { setMessengerTransport, resetMessengerTransport } from '../../src/services/messenger.js';
import { setTelegramTransport, resetTelegramTransport } from '../../src/services/telegram.js';
import {
  setMediaFetcher,
  resetMediaFetcher,
  clearConversationState,
} from '../../src/services/ai.js';
import {
  clearPendingDepositConfirmations,
  resetDepositConfirmDelayMs,
} from '../../src/services/deposit-confirm.js';
import {
  setGohostDisabledForTests,
  resetGohostTransport,
  clearGohostState,
} from '../../src/services/gohost.js';
import { setMockNow, resetMockNow, advanceMockTime } from '../../src/utils/clock.js';

export const TAB_HEADERS = Object.freeze({
  ROOMS: [
    'room_id',
    'room_name',
    'max_guests',
    'total_units',
    'price_weekday',
    'price_weekend',
    'deposit_pct',
    'cleaning_buffer_hrs',
    'image_attachment_ids',
    'video_attachment_ids',
    'description',
    'units',
  ],
  BOOKINGS: [
    'booking_id',
    'created_at',
    'psid',
    'customer_name',
    'phone',
    'room_id',
    'unit_no',
    'check_in',
    'check_out',
    'guests',
    'total_amount',
    'deposit_amount',
    'status',
    'hold_expires_at',
    'note',
  ],
  CUSTOMERS: [
    'psid',
    'full_name',
    'phone',
    'bot_paused_until',
    'last_message_at',
    'summary',
  ],
  PRICING_RULES: [
    'rule_type',
    'start_date',
    'end_date',
    'room_id',
    'surcharge_type',
    'value',
    'note',
  ],
  TRANSACTIONS: [
    'transaction_id',
    'booking_id',
    'transfer_type',
    'transfer_amount',
    'transfer_content',
    'gateway',
    'transaction_date',
    'matched_status',
    'created_at',
    'note',
  ],
});

export const DEFAULT_NOW_VN = '2026-12-22 09:00:00';

export const DEFAULT_ROOMS = [
  {
    room_id: 'DL-THONG',
    room_name: 'Phòng Đồi Thông',
    max_guests: '2',
    total_units: '1',
    price_weekday: '500.000 ₫',
    price_weekend: '650.000 ₫',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    image_attachment_ids: '111000111',
    description: 'Nệm 1m6, view đồi thông, Smart TV, nhà vệ sinh riêng',
  },
  {
    room_id: 'DL-MAY',
    room_name: 'Phòng Săn Mây',
    max_guests: '2',
    total_units: '2',
    price_weekday: '600.000 ₫',
    price_weekend: '750.000 ₫',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    image_attachment_ids: '222000222',
    description: 'Nệm 1m6, kính lớn săn mây, Smart TV, máy sấy',
  },
  {
    room_id: 'DON-LUX',
    room_name: 'Phòng Luxury',
    max_guests: '2',
    total_units: '1',
    price_weekday: '750.000 ₫',
    price_weekend: '900.000 ₫',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    image_attachment_ids: '333000333',
    description: 'Nệm 1m6, lò sưởi, bồn tắm, có thể lót thêm 1 nệm 1m2 (tối đa 4 người lớn)',
  },
  {
    room_id: 'DOI-3NG',
    room_name: 'Phòng Double Nhỏ',
    max_guests: '3',
    total_units: '1',
    price_weekday: '700.000 ₫',
    price_weekend: '850.000 ₫',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    image_attachment_ids: '444000444',
    description: '2 nệm 1m2 ghép 2m4, có thể lót thêm 1 nệm 1m2 (tối đa 5 người lớn)',
  },
  {
    room_id: 'DL-VILLA',
    room_name: 'Căn Villa Gia Đình',
    max_guests: '6',
    total_units: '1',
    price_weekday: '1.500.000 ₫',
    price_weekend: '1.800.000 ₫',
    deposit_pct: '50',
    cleaning_buffer_hrs: '3',
    image_attachment_ids: '555000555',
    description: 'Nguyên căn 3 phòng ngủ cho nhóm gia đình tối đa 6 khách, sân BBQ riêng',
  },
];

export const DEFAULT_PRICING_RULES = [
  {
    rule_type: 'HOLIDAY',
    start_date: '2026-12-31',
    end_date: '2027-01-02',
    room_id: 'ALL',
    surcharge_type: 'PERCENT',
    value: '50',
    note: 'Phụ thu 50% dịp Tết Dương lịch (31/12/2026 - 02/01/2027)',
  },
  {
    rule_type: 'HOLIDAY',
    start_date: '2026-12-24',
    end_date: '2026-12-24',
    room_id: 'DL-MAY',
    surcharge_type: 'FIXED',
    value: '200.000',
    note: 'Phụ thu cố định đêm Noel 24/12 riêng Phòng Săn Mây',
  },
  {
    rule_type: 'EARLY_CHECKIN',
    start_date: '05:00',
    end_date: '09:00',
    room_id: 'ALL',
    surcharge_type: 'PERCENT',
    value: '50',
    note: 'Nhận phòng sớm 05:00-09:00 phụ thu 50% giá đêm đầu (nếu trống phòng đêm trước)',
  },
  {
    rule_type: 'EARLY_CHECKIN',
    start_date: '09:00',
    end_date: '14:00',
    room_id: 'ALL',
    surcharge_type: 'PERCENT',
    value: '30',
    note: 'Nhận phòng sớm 09:00-14:00 phụ thu 30% giá đêm đầu (nếu trống phòng)',
  },
  {
    rule_type: 'LATE_CHECKOUT',
    start_date: '12:00',
    end_date: '18:00',
    room_id: 'ALL',
    surcharge_type: 'PERCENT',
    value: '50',
    note: 'Trả phòng muộn 12:00-18:00 phụ thu 50% giá đêm cuối (nếu trống phòng)',
  },
  {
    rule_type: 'LATE_CHECKOUT',
    start_date: '18:00',
    end_date: '23:59',
    room_id: 'ALL',
    surcharge_type: 'PERCENT',
    value: '100',
    note: 'Trả phòng muộn 18:00-23:59 tính 100% giá đêm cuối (nếu trống phòng đêm sau)',
  },
  {
    rule_type: 'EXTRA_GUEST',
    start_date: '',
    end_date: '',
    room_id: 'DON-LUX',
    surcharge_type: 'FIXED',
    value: '200.000',
    note: 'Phụ thu 200.000đ/người/đêm khi lót thêm nệm 1m2 (tối đa 2 người lớn ở thêm)',
  },
  {
    rule_type: 'EXTRA_GUEST',
    start_date: '',
    end_date: '',
    room_id: 'DOI-3NG',
    surcharge_type: 'FIXED',
    value: '200.000',
    note: 'Phụ thu 200.000đ/người/đêm khi lót thêm nệm 1m2 (tối đa 2 người lớn ở thêm)',
  },
];

// ============================================================================
// Pure-Node PNG Generator (receipt & scenery) so Gemini Vision runs offline
// ============================================================================

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, drawPixel) {
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0; // filter None
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = drawPixel(x, y);
      const off = y * stride + 1 + x * 3;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const FONT_5X7 = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  0: ['01110', '10011', '10101', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '10000', '11110', '00001', '00001', '11110'],
  6: ['01110', '10000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '00100', '00100', '01000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

let cachedReceiptPng = null;
let cachedSceneryPng = null;
let cachedTinyQrPng = null;

export function getMockReceiptPng() {
  if (cachedReceiptPng) return cachedReceiptPng;
  const lines = [
    'MBBANK',
    'CHUYEN KHOAN',
    'THANH CONG',
    '300,000 VND',
    'TO: DINH VIET AN',
    '0927156102',
    'MA GD: FT261222',
    '22/12/2026 09:05',
  ];
  const scale = 3;
  const charW = 6 * scale;
  const lineH = 10 * scale;
  const padX = 24;
  const padY = 30;
  const width = 340;
  const height = padY * 2 + lines.length * lineH + 40;

  cachedReceiptPng = encodePng(width, height, (x, y) => {
    // Header banner green/teal
    if (y < 52) return [16, 152, 104];
    // Card border
    if (x < 10 || x >= width - 10 || y >= height - 10) return [230, 236, 240];
    // Checkmark box in banner area is already green
    const ty = y - 68;
    if (ty >= 0) {
      const lineIdx = Math.floor(ty / lineH);
      const localY = Math.floor((ty % lineH) / scale);
      if (lineIdx >= 0 && lineIdx < lines.length && localY >= 0 && localY < 7) {
        const line = lines[lineIdx];
        const tx = x - padX;
        if (tx >= 0) {
          const charIdx = Math.floor(tx / charW);
          const localX = Math.floor((tx % charW) / scale);
          if (charIdx >= 0 && charIdx < line.length && localX >= 0 && localX < 5) {
            const glyph = FONT_5X7[line[charIdx]] || FONT_5X7[' '];
            if (glyph[localY][localX] === '1') {
              if (lineIdx === 3) return [0, 120, 80]; // Amount highlighted green
              if (lineIdx === 1 || lineIdx === 2) return [15, 95, 70];
              return [30, 40, 50];
            }
          }
        }
      }
    }
    // White receipt body
    return [255, 255, 255];
  });
  return cachedReceiptPng;
}

export function getMockSceneryPng() {
  if (cachedSceneryPng) return cachedSceneryPng;
  cachedSceneryPng = encodePng(160, 120, (x, y) => {
    const hill = 70 + Math.round(15 * Math.sin(x / 20));
    if (y > hill) return [40, 120, 60];
    return [120, 185, 245];
  });
  return cachedSceneryPng;
}

export function getMockQrPng() {
  if (cachedTinyQrPng) return cachedTinyQrPng;
  cachedTinyQrPng = encodePng(32, 32, (x, y) => ((x ^ y) & 4 ? [0, 0, 0] : [255, 255, 255]));
  return cachedTinyQrPng;
}

// ============================================================================
// In-Memory Sandbox Factory
// ============================================================================

function objectsTo2DArray(headers, objects) {
  const rows = (objects || []).map((obj) =>
    headers.map((h) => (obj[h] === undefined || obj[h] === null ? '' : String(obj[h])))
  );
  return [headers.slice(), ...rows];
}

export function createHomestaySandbox(options = {}) {
  const {
    now = DEFAULT_NOW_VN,
    rooms = DEFAULT_ROOMS,
    bookings = [],
    customers = [],
    pricingRules = DEFAULT_PRICING_RULES,
    transactions = [],
    latencyMs = 0,
  } = options;

  setMockNow(now);
  clearConversationState();
  resetDepositConfirmDelayMs();
  setGohostDisabledForTests(true);
  clearGohostState();

  const tables = {
    ROOMS: objectsTo2DArray(TAB_HEADERS.ROOMS, rooms),
    BOOKINGS: objectsTo2DArray(TAB_HEADERS.BOOKINGS, bookings),
    CUSTOMERS: objectsTo2DArray(TAB_HEADERS.CUSTOMERS, customers),
    PRICING_RULES: objectsTo2DArray(TAB_HEADERS.PRICING_RULES, pricingRules),
    TRANSACTIONS: objectsTo2DArray(TAB_HEADERS.TRANSACTIONS, transactions),
  };

  const messengerLog = [];
  const telegramLog = [];
  const mediaLog = [];
  const sheetOpsLog = [];

  const maybeDelay = () =>
    latencyMs > 0 ? new Promise((r) => setTimeout(r, latencyMs)) : Promise.resolve();

  setSheetsAdapter({
    async getValues(tabName) {
      await maybeDelay();
      sheetOpsLog.push({ op: 'getValues', tabName });
      const tbl = tables[tabName];
      if (!tbl) throw new Error(`Mock tab not found: ${tabName}`);
      return tbl.map((row) => row.slice());
    },
    async appendRow(tabName, rowValues) {
      await maybeDelay();
      sheetOpsLog.push({ op: 'appendRow', tabName, rowValues: rowValues.slice() });
      const tbl = tables[tabName];
      if (!tbl) throw new Error(`Mock tab not found: ${tabName}`);
      tbl.push(rowValues.slice());
    },
    async updateRow(tabName, rowIndex, rowValues) {
      await maybeDelay();
      sheetOpsLog.push({ op: 'updateRow', tabName, rowIndex, rowValues: rowValues.slice() });
      const tbl = tables[tabName];
      if (!tbl) throw new Error(`Mock tab not found: ${tabName}`);
      const arrIdx = rowIndex - 1;
      if (arrIdx < 1 || arrIdx >= tbl.length) {
        throw new Error(`Invalid rowIndex ${rowIndex} for tab ${tabName}`);
      }
      tbl[arrIdx] = rowValues.slice();
    },
  });

  setMessengerTransport(async (event) => {
    messengerLog.push(event);
    return { recipient_id: event?.payload?.recipient?.id || event?.psid || '', message_id: `mock_msg_${messengerLog.length}` };
  });

  setTelegramTransport(async (event) => {
    telegramLog.push(event);
    return { message_id: telegramLog.length };
  });

  setMediaFetcher(async (url) => {
    mediaLog.push(String(url));
    const u = String(url);
    let buf = getMockQrPng();
    let contentType = 'image/png';
    if (u.includes('receipt')) {
      buf = getMockReceiptPng();
    } else if (u.includes('scenery') || u.includes('photo')) {
      buf = getMockSceneryPng();
    }
    return {
      ok: true,
      status: 200,
      headers: {
        get(name) {
          return name.toLowerCase() === 'content-type' ? contentType : null;
        },
      },
      async arrayBuffer() {
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      },
    };
  });

  function getTabObjects(tabName) {
    const tbl = tables[tabName];
    if (!tbl || tbl.length === 0) return [];
    const headers = tbl[0];
    return tbl.slice(1).map((row, idx) => {
      const obj = { _rowIndex: idx + 2 };
      headers.forEach((h, i) => {
        obj[h] = row[i] ?? '';
      });
      return obj;
    });
  }

  function getMessengerTexts(psid) {
    return messengerLog
      .filter((e) => e.type === 'api' && e.payload?.message?.text && (!psid || String(e.payload.recipient?.id) === String(psid)))
      .map((e) => e.payload.message.text);
  }

  function getMessengerTypingActions(psid) {
    return messengerLog.filter(
      (e) =>
        e.type === 'api' &&
        e.payload?.sender_action === 'typing_on' &&
        (!psid || String(e.payload.recipient?.id) === String(psid))
    );
  }

  function clearLogs() {
    messengerLog.length = 0;
    telegramLog.length = 0;
    mediaLog.length = 0;
    sheetOpsLog.length = 0;
  }

  function teardown() {
    resetSheetsAdapter();
    resetMessengerTransport();
    resetTelegramTransport();
    resetMediaFetcher();
    clearConversationState();
    clearPendingDepositConfirmations();
    resetDepositConfirmDelayMs();
    resetGohostTransport();
    setGohostDisabledForTests(false);
    resetMockNow();
  }

  return {
    tables,
    messengerLog,
    telegramLog,
    mediaLog,
    sheetOpsLog,
    getTabObjects,
    getMessengerTexts,
    getMessengerTypingActions,
    advanceTime: advanceMockTime,
    setNow: setMockNow,
    clearLogs,
    teardown,
  };
}
