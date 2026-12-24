import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import 'dotenv/config';
import { createHomestaySandbox, DEFAULT_NOW_VN } from '../tests/helpers/sandbox.js';
import {
  setGohostDisabledForTests,
  setGohostTransport,
  resetGohostTransport,
  extractGohostIdFromNote,
} from '../src/services/gohost.js';
import {
  toolCheckAvailability,
  toolCreateBookingAndQr,
  handleIncomingCustomerMessage,
  setMessageDebounceMs,
  resetMessageDebounceMs,
  setReceiptClassifier,
  resetReceiptClassifier,
  detectReplyViolations,
} from '../src/services/ai.js';
import { setTypingSimulationEnabled } from '../src/services/messenger.js';
import { flushDueDepositConfirmations } from '../src/services/deposit-confirm.js';
import { runHoldCleanupOnce } from '../src/jobs/cleanup.js';
import {
  app,
  processGohostWebhook,
  processSepayWebhook,
  processTelegramUpdate,
  clearGohostEventCache,
} from '../src/server.js';
import { nowMs } from '../src/utils/clock.js';

const SODA_LIVE_SCHEMA_ROOMS = [
  {
    room_id: 'DON-TC',
    room_name: 'Phòng Tiêu Chuẩn',
    max_guests: '2',
    total_units: '3',
    price_weekday: '450.000',
    price_weekend: '450.000',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    description: 'Nệm 1m6, kính lớn, không lót thêm nệm',
  },
  {
    room_id: 'DON-VD',
    room_name: 'Phòng View Đồi',
    max_guests: '2',
    total_units: '3',
    price_weekday: '600.000',
    price_weekend: '600.000',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    description: 'Nệm 1m6, kính lớn view đồi, không lót thêm nệm',
  },
  {
    room_id: 'DON-LUX',
    room_name: 'Phòng Luxury',
    max_guests: '2',
    total_units: '1',
    price_weekday: '750.000',
    price_weekend: '750.000',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    description: 'Nệm 1m6, bồn tắm, có thể lót thêm 1 nệm 1m2 (tối đa 4 người lớn)',
  },
  {
    room_id: 'DOI-3NG',
    room_name: 'Phòng Double Nhỏ',
    max_guests: '3',
    total_units: '1',
    price_weekday: '700.000',
    price_weekend: '700.000',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    description: '2 nệm 1m2 ghép, có thể lót thêm 1 nệm 1m2 (tối đa 5 người lớn)',
  },
  {
    room_id: 'DOI-4NG',
    room_name: 'Phòng Doulbe Lớn',
    max_guests: '4',
    total_units: '1',
    price_weekday: '800.000',
    price_weekend: '800.000',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    description: '2 nệm 1m8 ghép, không lót thêm nệm',
  },
];

const SODA_LIVE_RULES = [
  {
    rule_type: 'EARLY_CHECKIN',
    start_date: '05:00',
    end_date: '09:00',
    room_id: 'ALL',
    surcharge_type: 'PERCENT',
    value: '50',
    note: 'Nhận phòng sớm 05:00-09:00 phụ thu 50% giá đêm đầu',
  },
  {
    rule_type: 'EXTRA_GUEST',
    start_date: '',
    end_date: '',
    room_id: 'DON-LUX',
    surcharge_type: 'FIXED',
    value: '200.000',
    note: 'Phụ thu 200k/người/đêm khi lót thêm nệm 1m2',
  },
];

const MOCK_GOHOST_PROPS = {
  data: [
    {
      id: 'tenant-soda-golive',
      prefix: 'GOY',
      title: 'Soda House Đà Lạt',
      room_types: [
        { id: 'rt-tc', title: 'Phòng tiêu chuẩn', quantity: 3, rate_plans: [{ id: 'rp-tc', is_default: true }] },
        { id: 'rt-vd', title: 'Phòng view đồi', quantity: 3, rate_plans: [{ id: 'rp-vd', is_default: true }] },
        { id: 'rt-lux', title: 'Phòng Luxury', quantity: 1, rate_plans: [{ id: 'rp-lux', is_default: true }] },
        { id: 'rt-d3', title: 'Phòng double nhỏ', quantity: 1, rate_plans: [{ id: 'rp-d3', is_default: true }] },
        { id: 'rt-d4', title: 'Phòng double lớn', quantity: 1, rate_plans: [{ id: 'rp-d4', is_default: true }] },
      ],
    },
  ],
};

function signGohostPayload(rawUtf8, secret, timestampSec) {
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${timestampSec}.${rawUtf8}`)
    .digest('hex');
  return `t=${timestampSec},v1=${sig}`;
}

function withMockEnv({ bookings = [], gohostHandler } = {}) {
  clearGohostEventCache();
  setMessageDebounceMs(0);
  setTypingSimulationEnabled(false);
  const sb = createHomestaySandbox({
    now: DEFAULT_NOW_VN,
    rooms: SODA_LIVE_SCHEMA_ROOMS,
    bookings,
    pricingRules: SODA_LIVE_RULES,
  });
  setGohostDisabledForTests(false);
  const calls = [];
  setGohostTransport(async (req) => {
    calls.push(req);
    if (req.method === 'GET' && req.path === '/properties') {
      return { status: 200, body: MOCK_GOHOST_PROPS };
    }
    if (gohostHandler) return gohostHandler(req, calls);
    return { status: 200, body: { success: true, data: {} } };
  });
  return {
    sb,
    calls,
    cleanup() {
      resetGohostTransport();
      resetReceiptClassifier();
      resetMessageDebounceMs();
      setTypingSimulationEnabled(true);
      sb.teardown();
    },
  };
}

const stages = [
  {
    id: 'GL01',
    name: 'Bể phòng chung đa sàn OTA (Booking + Traveloka + Agoda) -> AI báo đúng tồn phòng',
    async run() {
      const ctx = withMockEnv();
      try {
        await processGohostWebhook(
          {
            id: 'ev_b1',
            type: 'booking.created',
            data: {
              id: 'GOYBK1',
              status: 'confirmed',
              source_name: 'booking',
              booking_rooms: [{ id: 'br_b1', room_type: 'Phòng tiêu chuẩn', checkin_date: '2026-12-26', checkout_date: '2026-12-28' }],
            },
          },
          { 'x-gohost-event': 'booking.created', 'x-gohost-event-id': 'ev_b1' }
        );
        await processGohostWebhook(
          {
            id: 'ev_t1',
            type: 'booking.created',
            data: {
              id: 'GOYTV1',
              status: 'confirmed',
              source_name: 'traveloka',
              booking_rooms: [{ id: 'br_t1', room_type: 'Phòng tiêu chuẩn', checkin_date: '2026-12-26', checkout_date: '2026-12-28' }],
            },
          },
          { 'x-gohost-event': 'booking.created', 'x-gohost-event-id': 'ev_t1' }
        );
        await processGohostWebhook(
          {
            id: 'ev_a1',
            type: 'booking.created',
            data: {
              id: 'GOYAG1',
              status: 'confirmed',
              source_name: 'agoda',
              booking_rooms: [{ id: 'br_a1', room_type: 'Phòng Luxury', checkin_date: '2026-12-26', checkout_date: '2026-12-28' }],
            },
          },
          { 'x-gohost-event': 'booking.created', 'x-gohost-event-id': 'ev_a1' }
        );

        const avail = await toolCheckAvailability({
          check_in: '2026-12-26 14:00',
          check_out: '2026-12-28 12:00',
          guests: 2,
        });
        const tc = avail.available_rooms.find((r) => r.room_id === 'DON-TC');
        const lux = avail.available_rooms.find((r) => r.room_id === 'DON-LUX');
        assert.equal(tc.available_units.length, 1, 'DON-TC should have 1 of 3 left');
        assert.equal(lux, undefined, 'DON-LUX should be sold out by Agoda');

        await handleIncomingCustomerMessage({
          psid: 'psid_gl01',
          text: 'Chào em, 26-28/12 cho 2 người bên em còn Phòng Luxury không?',
        });
        const reply = ctx.sb.getMessengerTexts('psid_gl01').join(' ');
        assert.ok(reply.length > 0);
        const low = reply.toLowerCase();
        assert.ok(
          low.includes('hết') || low.includes('kín') || low.includes('đã có khách') || low.includes('không còn'),
          `Expected reply to report Luxury sold out, got: ${reply}`
        );
        return `DON-TC còn 1/3, DON-LUX đã kín do Agoda; AI báo đúng`;
      } finally {
        ctx.cleanup();
      }
    },
  },
  {
    id: 'GL02',
    name: 'Đơn OTA nối tiếp ngày (unit_no trống) không cộng dồn sai thành hết phòng',
    async run() {
      const ctx = withMockEnv();
      try {
        // 3 sequential 1-night OTA stays across 24->25, 25->26, 26->27
        for (const [idx, d1, d2] of [
          [1, '2026-12-24', '2026-12-25'],
          [2, '2026-12-25', '2026-12-26'],
          [3, '2026-12-26', '2026-12-27'],
        ]) {
          await processGohostWebhook(
            {
              id: `ev_seq_${idx}`,
              type: 'booking.created',
              data: {
                id: `GOYSEQ${idx}`,
                status: 'confirmed',
                source_name: 'booking',
                booking_rooms: [{ id: `br_seq_${idx}`, room_type: 'Phòng tiêu chuẩn', checkin_date: d1, checkout_date: d2 }],
              },
            },
            { 'x-gohost-event': 'booking.created', 'x-gohost-event-id': `ev_seq_${idx}` }
          );
        }

        const avail = await toolCheckAvailability({
          check_in: '2026-12-24 14:00',
          check_out: '2026-12-27 12:00',
          guests: 4,
          rooms_needed: 2,
          room_id: 'DON-TC',
        });
        assert.equal(avail.available_rooms.length, 1);
        assert.equal(avail.available_rooms[0].available_units.length, 2, '3 sequential 1-night OTA stays must occupy only 1 virtual track');
        return '3 đơn OTA nối tiếp ngày chỉ chiếm 1 căn ảo, còn nguyên 2/3 căn DON-TC';
      } finally {
        ctx.cleanup();
      }
    },
  },
  {
    id: 'GL03',
    name: 'Concurrency race căn cuối cùng DOI-4NG (4 yêu cầu đồng thời)',
    async run() {
      let seq = 0;
      const ctx = withMockEnv({
        gohostHandler: (req) => {
          if (req.method === 'POST' && req.path.endsWith('/bookings')) {
            seq += 1;
            return { status: 201, body: { data: { id: `GOYRACE${seq}`, booking_rooms: [{ id: `br_r${seq}` }] } } };
          }
          return { status: 200, body: { success: true } };
        },
      });
      try {
        const results = await Promise.all([
          toolCreateBookingAndQr({
            psid: 'r1',
            customer_name: 'Khach 1',
            phone: '0901000001',
            room_id: 'DOI-4NG',
            check_in: '2026-12-28 14:00',
            check_out: '2026-12-29 12:00',
            guests: 4,
          }),
          toolCreateBookingAndQr({
            psid: 'r2',
            customer_name: 'Khach 2',
            phone: '0901000002',
            room_id: 'DOI-4NG',
            check_in: '2026-12-28 14:00',
            check_out: '2026-12-29 12:00',
            guests: 4,
          }),
          toolCreateBookingAndQr({
            psid: 'r3',
            customer_name: 'Khach 3',
            phone: '0901000003',
            room_id: 'DOI-4NG',
            check_in: '2026-12-28 14:00',
            check_out: '2026-12-29 12:00',
            guests: 4,
          }),
          toolCreateBookingAndQr({
            psid: 'r4',
            customer_name: 'Khach 4',
            phone: '0901000004',
            room_id: 'DOI-4NG',
            check_in: '2026-12-28 14:00',
            check_out: '2026-12-29 12:00',
            guests: 4,
          }),
        ]);
        const winners = results.filter((r) => r.success);
        assert.equal(winners.length, 1, `Expected exactly 1 winner, got ${winners.length}`);
        assert.equal(ctx.sb.getTabObjects('BOOKINGS').filter((b) => b.status === 'HOLD').length, 1);
        return '1/4 thắng mutex lock, 3/4 bị từ chối chính xác (0 overbooking)';
      } finally {
        ctx.cleanup();
      }
    },
  },
  {
    id: 'GL04',
    name: 'Vòng đời Chiều 2 + Anti-loop Echo + Trễ 1 phút + Ảnh bill ở T=20s + Bảo toàn tags',
    async run() {
      const ctx = withMockEnv({
        bookings: [
          {
            booking_id: 'DL261224-AA',
            created_at: '2026-12-22 08:55:00',
            psid: 'psid_gl04',
            customer_name: 'Tram Lacii',
            phone: '0778928926',
            room_id: 'DON-VD',
            unit_no: '1',
            check_in: '2026-12-26 14:00:00',
            check_out: '2026-12-28 12:00:00',
            guests: '2',
            total_amount: '1200000',
            deposit_amount: '600000',
            status: 'HOLD',
            hold_expires_at: '2026-12-22 09:25:00',
            note: '',
          },
        ],
        gohostHandler: (req) => {
          if (req.method === 'POST' && req.path.endsWith('/bookings')) {
            return { status: 201, body: { data: { id: 'GOYLOOP1', booking_rooms: [{ id: 'br_loop_1' }] } } };
          }
          return { status: 200, body: { success: true } };
        },
      });
      setReceiptClassifier(async () => ({ isReceipt: true, reason: 'mock_receipt' }));
      try {
        // T=0s: SePay matches deposit
        await processSepayWebhook({
          id: 77001,
          gateway: 'MBBank',
          transferType: 'in',
          transferAmount: 600000,
          transferContent: 'Tram 0778928926',
        });
        assert.equal(ctx.sb.getMessengerTexts('psid_gl04').length, 0);
        assert.ok(ctx.calls.some((c) => c.method === 'POST' && c.path.endsWith('/GOYLOOP1/confirm')));
        assert.ok(ctx.calls.some((c) => c.method === 'POST' && c.path.endsWith('/GOYLOOP1/payments')));

        // T=3s: GoHost echoes booking.created & booking.confirmed back
        ctx.sb.advanceTime(3000);
        for (const ev of ['booking.created', 'booking.confirmed']) {
          await processGohostWebhook(
            {
              id: `ev_echo_${ev}`,
              type: ev,
              data: {
                id: 'GOYLOOP1',
                status: 'confirmed',
                source_name: 'facebook',
                notes: '[SODA_BOOKING:DL261224-AA] Đặt qua Chatbot SODA HOUSE',
                booking_rooms: [{ id: 'br_loop_1', room_type: 'Phòng view đồi', checkin_date: '2026-12-26', checkout_date: '2026-12-28' }],
              },
            },
            { 'x-gohost-event': ev, 'x-gohost-event-id': `ev_echo_${ev}` }
          );
        }
        assert.equal(ctx.sb.getTabObjects('BOOKINGS').length, 1, 'Webhook echo must not create duplicate row');

        // T=20s: Customer sends receipt + follow-up text
        ctx.sb.advanceTime(17000);
        await handleIncomingCustomerMessage({
          psid: 'psid_gl04',
          attachments: [{ type: 'image', payload: { url: 'https://scontent.fbcdn.net/receipt-gl04.jpg' } }],
        });
        await handleIncomingCustomerMessage({
          psid: 'psid_gl04',
          text: 'Chị gửi nha em',
        });
        assert.equal(ctx.sb.getMessengerTexts('psid_gl04').length, 1);

        // T=60s: Delayed confirmation fires and preserves BOTH tags
        ctx.sb.advanceTime(40000);
        await flushDueDepositConfirmations();
        const texts = ctx.sb.getMessengerTexts('psid_gl04');
        assert.equal(texts.length, 2);
        assert.ok(texts[1].includes('DL261224-AA'));
        const finalNote = ctx.sb.getTabObjects('BOOKINGS')[0].note;
        assert.ok(finalNote.includes('[GOHOST_ID:GOYLOOP1]'), `Lost GOHOST_ID tag: ${finalNote}`);
        assert.ok(finalNote.includes('[GOHOST_ROOM:br_loop_1]'), `Lost GOHOST_ROOM tag: ${finalNote}`);
        assert.ok(finalNote.includes('[CONFIRM_MSG_SENT]'), `Lost CONFIRM_MSG_SENT tag: ${finalNote}`);
        return 'Khớp cọc -> Echo 0 trùng -> Bill T=20s -> Confirm T=60s -> Bảo toàn đủ 3 tags';
      } finally {
        ctx.cleanup();
      }
    },
  },
  {
    id: 'GL05',
    name: 'Bảo toàn giờ nhận phòng sớm 05:00 qua GoHost echo webhook',
    async run() {
      const ctx = withMockEnv({
        bookings: [
          {
            booking_id: 'DL261224-ER',
            psid: 'psid_early',
            customer_name: 'Khach Xe Dem',
            phone: '0911000222',
            room_id: 'DON-VD',
            unit_no: '1',
            check_in: '2026-12-27 05:00:00',
            check_out: '2026-12-28 12:00:00',
            guests: '2',
            total_amount: '900000',
            deposit_amount: '450000',
            status: 'CONFIRMED',
            note: '[GOHOST_ID:GOYEARLY1] [GOHOST_ROOM:br_early_1]',
          },
        ],
      });
      try {
        await processGohostWebhook(
          {
            id: 'ev_early_echo',
            type: 'booking.updated',
            data: {
              id: 'GOYEARLY1',
              status: 'confirmed',
              source_name: 'facebook',
              booking_rooms: [
                {
                  id: 'br_early_1',
                  room_type: 'Phòng view đồi',
                  checkin_date: '2026-12-27',
                  checkout_date: '2026-12-28',
                  arrival_hour: '14:00:00',
                  departure_hour: '12:00:00',
                },
              ],
            },
          },
          { 'x-gohost-event': 'booking.updated', 'x-gohost-event-id': 'ev_early_echo' }
        );
        const row = ctx.sb.getTabObjects('BOOKINGS')[0];
        assert.equal(row.check_in, '2026-12-27 05:00:00', `Early check-in hour was overwritten: ${row.check_in}`);
        return 'Giờ check-in sớm 05:00:00 được bảo toàn khi nhận echo 14:00';
      } finally {
        ctx.cleanup();
      }
    },
  },
  {
    id: 'GL06',
    name: 'Nâng hạng phòng & đổi ngày trên GoHost cập nhật tại chỗ (không khóa đúp 2 phòng)',
    async run() {
      const ctx = withMockEnv({
        bookings: [
          {
            booking_id: 'DL261224-UP',
            psid: 'psid_up',
            customer_name: 'Khach Upgrade',
            phone: '0911000333',
            room_id: 'DON-TC',
            unit_no: '1',
            check_in: '2026-12-27 14:00:00',
            check_out: '2026-12-28 12:00:00',
            guests: '2',
            status: 'CONFIRMED',
            note: '[GOHOST_ID:GOYUPG1]',
          },
        ],
      });
      try {
        await processGohostWebhook(
          {
            id: 'ev_upg_1',
            type: 'booking.updated',
            data: {
              id: 'GOYUPG1',
              status: 'confirmed',
              source_name: 'facebook',
              notes: '[SODA_BOOKING:DL261224-UP]',
              booking_rooms: [
                {
                  id: 'br_upg_new',
                  room_type: 'Phòng view đồi',
                  checkin_date: '2026-12-29',
                  checkout_date: '2026-12-30',
                },
              ],
            },
          },
          { 'x-gohost-event': 'booking.updated', 'x-gohost-event-id': 'ev_upg_1' }
        );
        const rows = ctx.sb.getTabObjects('BOOKINGS');
        assert.equal(rows.length, 1, 'Upgrade must update row in place instead of creating 2nd row');
        assert.equal(rows[0].room_id, 'DON-VD');
        assert.ok(rows[0].check_in.startsWith('2026-12-29'));
        return 'DON-TC -> DON-VD & đổi ngày cập nhật tại chỗ trên 1 dòng duy nhất';
      } finally {
        ctx.cleanup();
      }
    },
  },
  {
    id: 'GL07',
    name: 'Đoàn OTA 3 phòng -> bỏ bớt 1 phòng -> hủy toàn bộ',
    async run() {
      const ctx = withMockEnv();
      try {
        await processGohostWebhook(
          {
            id: 'ev_grp_1',
            type: 'booking.created',
            data: {
              id: 'GOYGRP',
              status: 'new',
              source_name: 'booking',
              booking_rooms: [
                { id: 'bg1', room_type: 'Phòng tiêu chuẩn', checkin_date: '2026-12-29', checkout_date: '2026-12-30' },
                { id: 'bg2', room_type: 'Phòng view đồi', checkin_date: '2026-12-29', checkout_date: '2026-12-30' },
                { id: 'bg3', room_type: 'Phòng double nhỏ', checkin_date: '2026-12-29', checkout_date: '2026-12-30' },
              ],
            },
          },
          { 'x-gohost-event': 'booking.created', 'x-gohost-event-id': 'ev_grp_1' }
        );
        assert.equal(ctx.sb.getTabObjects('BOOKINGS').filter((r) => r.status === 'BLOCKED').length, 3);

        await processGohostWebhook(
          {
            id: 'ev_grp_2',
            type: 'booking.updated',
            data: {
              id: 'GOYGRP',
              status: 'confirmed',
              source_name: 'booking',
              booking_rooms: [
                { id: 'bg1', room_type: 'Phòng tiêu chuẩn', checkin_date: '2026-12-29', checkout_date: '2026-12-30' },
                { id: 'bg2', room_type: 'Phòng view đồi', checkin_date: '2026-12-29', checkout_date: '2026-12-30' },
              ],
            },
          },
          { 'x-gohost-event': 'booking.updated', 'x-gohost-event-id': 'ev_grp_2' }
        );
        assert.equal(ctx.sb.getTabObjects('BOOKINGS').filter((r) => r.status === 'BLOCKED').length, 2);
        assert.equal(ctx.sb.getTabObjects('BOOKINGS').find((r) => r.room_id === 'DOI-3NG').status, 'CANCELLED');

        await processGohostWebhook(
          {
            id: 'ev_grp_3',
            type: 'booking.cancelled',
            data: { id: 'GOYGRP', status: 'cancelled', source_name: 'booking', booking_rooms: [] },
          },
          { 'x-gohost-event': 'booking.cancelled', 'x-gohost-event-id': 'ev_grp_3' }
        );
        assert.equal(ctx.sb.getTabObjects('BOOKINGS').filter((r) => r.status === 'BLOCKED').length, 0);
        return '3 BLOCKED -> 2 BLOCKED (1 CANCELLED) -> 0 BLOCKED (nhả đủ 3 phòng)';
      } finally {
        ctx.cleanup();
      }
    },
  },
  {
    id: 'GL08',
    name: 'Cách ly đơn OTA đã hủy trùng ngày/SĐT không hủy nhầm đơn đang hoạt động',
    async run() {
      const ctx = withMockEnv({
        bookings: [
          {
            booking_id: 'DL261224-SAFE',
            psid: '',
            customer_name: 'Active Guest',
            phone: '0909888777',
            room_id: 'DON-LUX',
            unit_no: '1',
            check_in: '2026-12-24 14:00:00',
            check_out: '2026-12-26 12:00:00',
            guests: '2',
            status: 'CONFIRMED',
            note: '',
          },
        ],
      });
      try {
        await processGohostWebhook(
          {
            id: 'ev_iso_cancel',
            type: 'booking.cancelled',
            data: {
              id: 'GOYOLD_CANCEL',
              status: 'cancelled',
              source_name: 'booking',
              customer: { name: 'Old Cancelled', phone: '0909888777' },
              booking_rooms: [{ id: 'br_old_c', room_type: 'Phòng Luxury', checkin_date: '2026-12-24', checkout_date: '2026-12-26' }],
            },
          },
          { 'x-gohost-event': 'booking.cancelled', 'x-gohost-event-id': 'ev_iso_cancel' }
        );
        assert.equal(ctx.sb.getTabObjects('BOOKINGS')[0].status, 'CONFIRMED');
        return 'Đơn đang hoạt động trên Sheet giữ nguyên CONFIRMED';
      } finally {
        ctx.cleanup();
      }
    },
  },
  {
    id: 'GL09',
    name: 'Ảnh bill trễ > 1 phút & hủy đơn Telegram trong phút chờ kéo hủy sang GoHost',
    async run() {
      const ctx = withMockEnv({
        bookings: [
          {
            booking_id: 'DL261224-LT',
            created_at: '2026-12-22 08:55:00',
            psid: 'psid_lt9',
            customer_name: 'Late Bill',
            phone: '0911222444',
            room_id: 'DON-TC',
            unit_no: '1',
            check_in: '2026-12-26 14:00:00',
            check_out: '2026-12-27 12:00:00',
            guests: '2',
            total_amount: '450000',
            deposit_amount: '225000',
            status: 'HOLD',
            hold_expires_at: '2026-12-22 09:25:00',
            note: '',
          },
        ],
        gohostHandler: (req) => {
          if (req.method === 'POST' && req.path.endsWith('/bookings')) {
            return { status: 201, body: { data: { id: 'GOYCN9', booking_rooms: [{ id: 'br_cn9' }] } } };
          }
          return { status: 200, body: { success: true } };
        },
      });
      setReceiptClassifier(async () => ({ isReceipt: true, reason: 'mock_receipt' }));
      try {
        await processTelegramUpdate({
          callback_query: {
            id: 'cq_gl9_1',
            data: 'confirm:DL261224-LT',
            from: { id: 1, first_name: 'An' },
            message: { chat: { id: -5307366345 }, message_id: 91, text: 'Don' },
          },
        });
        assert.equal(ctx.sb.getMessengerTexts('psid_lt9').length, 0);
        assert.equal(extractGohostIdFromNote(ctx.sb.getTabObjects('BOOKINGS')[0].note), 'GOYCN9');

        // Confirm at T=60s -> Late bill at T=90s
        ctx.sb.advanceTime(60000);
        await flushDueDepositConfirmations();
        ctx.sb.advanceTime(30000);
        await handleIncomingCustomerMessage({
          psid: 'psid_lt9',
          attachments: [{ type: 'image', payload: { url: 'https://scontent.fbcdn.net/receipt-lt9.jpg' } }],
        });
        const lateAck = ctx.sb.getMessengerTexts('psid_lt9')[1];
        assert.ok(lateAck.includes('đã nhận đủ') && !lateAck.includes('chuyển quản lý kiểm tra'));

        // Telegram cancel propagates to GoHost
        await processTelegramUpdate({
          callback_query: {
            id: 'cq_gl9_2',
            data: 'cancel:DL261224-LT',
            from: { id: 1, first_name: 'An' },
            message: { chat: { id: -5307366345 }, message_id: 91, text: 'Don' },
          },
        });
        assert.ok(ctx.calls.some((c) => c.method === 'POST' && c.path.endsWith('/GOYCN9/cancel')));
        return 'Bill T=90s đáp chuẩn "đã nhận đủ" + hủy Telegram gọi GoHost /cancel';
      } finally {
        ctx.cleanup();
      }
    },
  },
  {
    id: 'GL10',
    name: 'Chịu lỗi khi GoHost sập mạng HTTP 503 lúc SePay khớp cọc',
    async run() {
      const ctx = withMockEnv({
        bookings: [
          {
            booking_id: 'DL261224-S5',
            created_at: '2026-12-22 08:55:00',
            psid: 'psid_503',
            customer_name: 'Fault Test',
            phone: '0911555666',
            room_id: 'DON-VD',
            unit_no: '1',
            check_in: '2026-12-26 14:00:00',
            check_out: '2026-12-27 12:00:00',
            guests: '2',
            total_amount: '600000',
            deposit_amount: '300000',
            status: 'HOLD',
            hold_expires_at: '2026-12-22 09:25:00',
            note: '',
          },
        ],
        gohostHandler: () => ({ status: 503, body: { message: 'Service Unavailable' } }),
      });
      try {
        await processSepayWebhook({
          id: 77503,
          gateway: 'MBBank',
          transferType: 'in',
          transferAmount: 300000,
          transferContent: 'DL261224-S5',
        });
        assert.equal(ctx.sb.getTabObjects('BOOKINGS')[0].status, 'CONFIRMED');
        assert.ok(
          ctx.sb.telegramLog.some((m) => String(m.payload?.text || '').includes('nhập tay lên GoHost')),
          'Expected Telegram alert when GoHost returns 503'
        );
        ctx.sb.advanceTime(60000);
        await flushDueDepositConfirmations();
        assert.equal(ctx.sb.getMessengerTexts('psid_503').length, 1);
        return 'Đơn vẫn CONFIRMED, hẹn giờ 1p vẫn chạy, Telegram báo nhập tay';
      } finally {
        ctx.cleanup();
      }
    },
  },
  {
    id: 'GL11',
    name: 'Bảo mật HTTP /gohost-webhook (chữ ký giả, quá hạn, ping, event lặp)',
    async run() {
      const ctx = withMockEnv();
      const prevSecret = process.env.GOHOST_WEBHOOK_SECRET;
      const secret = 'whsec_golive_test_secret';
      process.env.GOHOST_WEBHOOK_SECRET = secret;
      const server = http.createServer(app);
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      const url = `http://127.0.0.1:${port}/gohost-webhook`;

      try {
        const post = async (payload, headers) =>
          fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: payload });

        const pingBody = JSON.stringify({ id: 'evt_ping', type: 'webhook.ping' });
        const ts = Math.floor(nowMs() / 1000);

        const rBad = await post(pingBody, { 'X-Gohost-Signature': `t=${ts},v1=${'a'.repeat(64)}`, 'X-Gohost-Event': 'webhook.ping' });
        assert.equal(rBad.status, 401);

        const rOld = await post(pingBody, { 'X-Gohost-Signature': signGohostPayload(pingBody, secret, ts - 400), 'X-Gohost-Event': 'webhook.ping' });
        assert.equal(rOld.status, 401);

        const rPing = await post(pingBody, { 'X-Gohost-Signature': signGohostPayload(pingBody, secret, ts), 'X-Gohost-Event': 'webhook.ping' });
        assert.equal(rPing.status, 200);
        const pingJson = await rPing.json();
        assert.equal(pingJson.pong, true);

        const createBody = JSON.stringify({
          id: 'evt_http_1',
          type: 'booking.created',
          data: {
            id: 'GOYHTTP1',
            status: 'confirmed',
            source_name: 'agoda',
            booking_rooms: [{ id: 'br_http_1', room_type: 'Phòng double lớn', checkin_date: '2026-12-30', checkout_date: '2026-12-31' }],
          },
        });
        const sig = signGohostPayload(createBody, secret, ts);
        const r1 = await post(createBody, { 'X-Gohost-Signature': sig, 'X-Gohost-Event': 'booking.created', 'X-Gohost-Event-Id': 'evt_http_1' });
        const r2 = await post(createBody, { 'X-Gohost-Signature': sig, 'X-Gohost-Event': 'booking.created', 'X-Gohost-Event-Id': 'evt_http_1' });
        assert.equal(r1.status, 200);
        assert.equal(r2.status, 200);
        assert.equal(ctx.sb.getTabObjects('BOOKINGS').length, 1);
        return '401 chữ ký giả, 401 hết hạn, 200 ping, 200 webhook + chống lặp';
      } finally {
        if (prevSecret === undefined) delete process.env.GOHOST_WEBHOOK_SECRET;
        else process.env.GOHOST_WEBHOOK_SECRET = prevSecret;
        await new Promise((resolve) => server.close(resolve));
        ctx.cleanup();
      }
    },
  },
  {
    id: 'GL12',
    name: 'Giọng văn lễ tân & logic không gian trên bể phòng có đơn OTA thật',
    async run() {
      const ctx = withMockEnv();
      try {
        await processGohostWebhook(
          {
            id: 'ev_t12',
            type: 'booking.created',
            data: {
              id: 'GOYT12',
              status: 'confirmed',
              source_name: 'booking',
              booking_rooms: [{ id: 'br_t12', room_type: 'Phòng tiêu chuẩn', checkin_date: '2026-12-26', checkout_date: '2026-12-27' }],
            },
          },
          { 'x-gohost-event': 'booking.created', 'x-gohost-event-id': 'ev_t12' }
        );

        const turns = [
          'Chào em, cuối tuần 26-27/12 chị lên chạy giải trail Cầu Đất, bên em còn phòng 2 người không?',
          'Homestay mình cách đồi chè Cầu Đất xa không, xe 7 chỗ vào hẻm tới cửa được hông?',
        ];
        for (const msg of turns) {
          await handleIncomingCustomerMessage({ psid: 'psid_gl12', text: msg });
          const lastReply = ctx.sb.getMessengerTexts('psid_gl12').slice(-1)[0] || '';
          const violations = detectReplyViolations(msg, lastReply, { recentUserContext: turns.slice(0, turns.indexOf(msg) + 1).join(' ') });
          assert.equal(violations.length, 0, `Violations on "${msg}": ${JSON.stringify(violations)} | reply=${lastReply}`);
        }
        return '2/2 lượt Gemini đạt 0 lỗi giọng văn / không gian / Markdown';
      } finally {
        ctx.cleanup();
      }
    },
  },
  {
    id: 'GL13',
    name: 'Cách A: Khóa HOLD 30p lên GoHost ngay khi gửi QR, thanh toán gọi /payments, quá 30p tự hủy GoHost',
    async run() {
      let seq = 0;
      const ctx = withMockEnv({
        gohostHandler: (req) => {
          if (req.method === 'POST' && req.path.endsWith('/bookings')) {
            seq += 1;
            return { status: 201, body: { data: { id: `GOYOPTA${seq}`, booking_rooms: [{ id: `br_oa_${seq}` }] } } };
          }
          return { status: 200, body: { success: true } };
        },
      });
      try {
        const h1 = await toolCreateBookingAndQr({
          psid: 'psid_gl13_a',
          customer_name: 'Khach Coc',
          phone: '0912000111',
          room_id: 'DON-VD',
          check_in: '2026-12-26 14:00',
          check_out: '2026-12-27 12:00',
          guests: 2,
        });
        assert.equal(h1.success, true);
        assert.ok(ctx.calls.some((c) => c.method === 'POST' && c.path.endsWith('/GOYOPTA1/confirm')));
        assert.ok(!ctx.calls.some((c) => c.method === 'POST' && c.path.endsWith('/GOYOPTA1/payments')));

        // Echo keeps HOLD
        await processGohostWebhook(
          {
            id: 'evt_gl13_echo',
            type: 'booking.confirmed',
            data: {
              id: 'GOYOPTA1',
              status: 'confirmed',
              notes: `[SODA_BOOKING:${h1.booking_id}]`,
              booking_rooms: [{ id: 'br_oa_1', room_type: 'Phòng view đồi', checkin_date: '2026-12-26', checkout_date: '2026-12-27' }],
            },
          },
          { 'x-gohost-event': 'booking.confirmed', 'x-gohost-event-id': 'evt_gl13_echo' }
        );
        assert.equal(ctx.sb.getTabObjects('BOOKINGS')[0].status, 'HOLD');

        // Deposit -> only /payments (still 1 POST /bookings for h1)
        await processSepayWebhook({
          id: 77913,
          gateway: 'MBBank',
          transferType: 'in',
          transferAmount: h1.deposit_amount,
          transferContent: 'Khach Coc 0912000111',
        });
        assert.ok(ctx.calls.some((c) => c.method === 'POST' && c.path.endsWith('/GOYOPTA1/payments')));
        assert.equal(ctx.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/bookings')).length, 1);

        // Unpaid HOLD #2 expires after 31m -> cancels both Sheet & GoHost
        const h2 = await toolCreateBookingAndQr({
          psid: 'psid_gl13_b',
          customer_name: 'Khach Huy',
          phone: '0912000222',
          room_id: 'DON-TC',
          check_in: '2026-12-27 14:00',
          check_out: '2026-12-28 12:00',
          guests: 2,
        });
        assert.equal(h2.success, true);
        ctx.sb.advanceTime(31 * 60 * 1000);
        await runHoldCleanupOnce();
        assert.equal(ctx.sb.getTabObjects('BOOKINGS').find((r) => r.booking_id === h2.booking_id).status, 'CANCELLED');
        assert.ok(ctx.calls.some((c) => c.method === 'POST' && c.path.endsWith('/GOYOPTA2/cancel')));

        return 'HOLD khóa GoHost -> Echo giữ HOLD -> Cọc gọi /payments -> Quá 30p tự hủy GoHost';
      } finally {
        ctx.cleanup();
      }
    },
  },
];

async function main() {
  console.log(`=== PRE-GO-LIVE VERIFICATION LOOP (${stages.length} CHẶNG — 100% MOCK SANDBOX) ===\n`);
  let passed = 0;
  let failed = 0;
  const results = [];

  for (const st of stages) {
    const t0 = Date.now();
    try {
      const detail = await st.run();
      const ms = Date.now() - t0;
      passed += 1;
      results.push({ id: st.id, name: st.name, pass: true, ms, detail });
      console.log(`✅ PASS [${st.id}] (${ms}ms) ${st.name} -> ${detail}`);
    } catch (err) {
      const ms = Date.now() - t0;
      failed += 1;
      results.push({ id: st.id, name: st.name, pass: false, ms, error: err.message });
      console.error(`❌ FAIL [${st.id}] (${ms}ms) ${st.name} -> ${err.message}`);
    }
  }

  console.log(`\n=== TỔNG KẾT PRE-GO-LIVE: ${passed}/${stages.length} PASS | ${failed} FAIL ===`);
  if (failed > 0) process.exit(1);
}

main();
