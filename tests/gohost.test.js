import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createHomestaySandbox, DEFAULT_NOW_VN } from './helpers/sandbox.js';
import {
  setGohostDisabledForTests,
  setGohostTransport,
  resetGohostTransport,
  verifyGohostWebhookSignature,
  syncGohostBookingToSheet,
  syncGohostBookingsWindow,
  syncGohostRoomBlocksWindow,
  extractGohostIdFromNote,
  clearGohostState,
} from '../src/services/gohost.js';
import { createBookingWithLock } from '../src/services/sheets.js';
import { addVnDays } from '../src/utils/availability.js';
import { toolCheckAvailability, toolCreateBookingAndQr } from '../src/services/ai.js';
import { runHoldCleanupOnce } from '../src/jobs/cleanup.js';
import {
  processGohostWebhook,
  processSepayWebhook,
  processTelegramUpdate,
  clearGohostEventCache,
} from '../src/server.js';
import { nowMs } from '../src/utils/clock.js';

const SODA_ROOMS = [
  {
    room_id: 'DON-TC',
    room_name: 'Phòng Tiêu Chuẩn',
    max_guests: '2',
    total_units: '3',
    price_weekday: '450.000',
    price_weekend: '450.000',
    deposit_pct: '50',
    cleaning_buffer_hrs: '2',
    description: 'Nệm 1m6',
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
    description: 'Nệm 1m6, view đồi',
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
    description: '2 nệm 1m2',
  },
];

const MOCK_PROPERTIES_RESPONSE = {
  data: [
    {
      id: 'tenant-soda-1',
      prefix: 'GOY',
      title: 'Soda House Đà Lạt',
      room_types: [
        {
          id: 'rt-tc',
          title: 'Phòng tiêu chuẩn',
          quantity: 3,
          rate_plans: [{ id: 'rp-tc', is_default: true, default_rate: 450000 }],
        },
        {
          id: 'rt-vd',
          title: 'Phòng view đồi',
          quantity: 3,
          rate_plans: [{ id: 'rp-vd', is_default: true, default_rate: 600000 }],
        },
        {
          id: 'rt-doi3',
          title: 'Phòng double nhỏ',
          quantity: 1,
          rate_plans: [{ id: 'rp-doi3', is_default: true, default_rate: 700000 }],
        },
      ],
    },
  ],
};

let activeSandbox = null;
const prevWebhookSecret = process.env.GOHOST_WEBHOOK_SECRET;

function setupSandboxWithGohost({ bookings = [], handler } = {}) {
  clearGohostEventCache();
  activeSandbox = createHomestaySandbox({
    now: DEFAULT_NOW_VN,
    rooms: SODA_ROOMS,
    bookings,
    pricingRules: [],
  });
  setGohostDisabledForTests(false);
  const calls = [];
  setGohostTransport(async (req) => {
    calls.push(req);
    if (req.method === 'GET' && req.path === '/properties') {
      return { status: 200, body: MOCK_PROPERTIES_RESPONSE };
    }
    if (handler) {
      return handler(req, calls);
    }
    return { status: 200, body: { success: true, data: {} } };
  });
  return { sb: activeSandbox, calls };
}

afterEach(() => {
  if (prevWebhookSecret === undefined) delete process.env.GOHOST_WEBHOOK_SECRET;
  else process.env.GOHOST_WEBHOOK_SECRET = prevWebhookSecret;
  resetGohostTransport();
  if (activeSandbox) {
    activeSandbox.teardown();
    activeSandbox = null;
  }
});

describe('GoHost PMS two-way integration', () => {
  it('GH01: verifies HMAC-SHA256 webhook signature and rejects forged/expired signatures', () => {
    setupSandboxWithGohost();
    const secret = 'whsec_test_secret_123';
    process.env.GOHOST_WEBHOOK_SECRET = secret;
    const rawBody = Buffer.from(JSON.stringify({ id: 'evt_1', type: 'webhook.ping' }), 'utf8');
    const ts = Math.floor(nowMs() / 1000);
    const validSig = crypto
      .createHmac('sha256', secret)
      .update(`${ts}.${rawBody.toString('utf8')}`)
      .digest('hex');

    assert.equal(verifyGohostWebhookSignature(rawBody, `t=${ts},v1=${validSig}`).ok, true);
    assert.equal(verifyGohostWebhookSignature(rawBody, `t=${ts},v1=${'0'.repeat(64)}`).ok, false);
    assert.equal(verifyGohostWebhookSignature(rawBody, `t=${ts - 600},v1=${validSig}`).ok, false);
    assert.equal(verifyGohostWebhookSignature(rawBody, '').ok, false);
  });

  it('GH02: Direction 1 webhook syncs multi-room OTA booking into BLOCKED rows, updates, and cancels', async () => {
    const { sb } = setupSandboxWithGohost();

    // Multi-room Booking.com order consumes 2 of 3 DON-VD units
    await processGohostWebhook(
      {
        id: 'evt_created_1',
        type: 'booking.created',
        data: {
          id: 'GOYOTA001',
          status: 'new',
          source_name: 'booking',
          checkin_date: '2026-12-25',
          checkout_date: '2026-12-27',
          customer: { name: 'Khach OTA', phone: '0901112233' },
          booking_rooms: [
            {
              id: 'br-ota-1',
              room_type: 'Phòng view đồi',
              checkin_date: '2026-12-25',
              checkout_date: '2026-12-27',
              amount: 1200000,
              occupancy: { adults: 2, children: 0 },
            },
            {
              id: 'br-ota-2',
              room_type: 'Phòng view đồi',
              checkin_date: '2026-12-25',
              checkout_date: '2026-12-27',
              amount: 1200000,
              occupancy: { adults: 2, children: 0 },
            },
          ],
        },
      },
      { 'x-gohost-event': 'booking.created', 'x-gohost-event-id': 'evt_created_1' }
    );

    const rowsAfterCreate = sb.getTabObjects('BOOKINGS');
    assert.equal(rowsAfterCreate.length, 2);
    assert.ok(rowsAfterCreate.every((r) => r.status === 'BLOCKED' && r.room_id === 'DON-VD' && r.unit_no === ''));

    // Check availability: only 1 of 3 DON-VD units remains free
    const avail = await toolCheckAvailability({
      check_in: '2026-12-25 14:00',
      check_out: '2026-12-27 12:00',
      guests: 2,
      room_id: 'DON-VD',
    });
    assert.equal(avail.available_rooms[0].available_units.length, 1);

    // Update: drop 1 room & move dates to 28-29/12 -> orphan row auto-cancelled
    await processGohostWebhook(
      {
        id: 'evt_upd_1',
        type: 'booking.updated',
        data: {
          id: 'GOYOTA001',
          status: 'confirmed',
          source_name: 'booking',
          checkin_date: '2026-12-28',
          checkout_date: '2026-12-29',
          booking_rooms: [
            {
              id: 'br-ota-1',
              room_type: 'Phòng view đồi',
              checkin_date: '2026-12-28',
              checkout_date: '2026-12-29',
              amount: 600000,
            },
          ],
        },
      },
      { 'x-gohost-event': 'booking.updated', 'x-gohost-event-id': 'evt_upd_1' }
    );

    const rowsAfterUpdate = sb.getTabObjects('BOOKINGS');
    const r1 = rowsAfterUpdate.find((r) => r.booking_id === 'GH-GOYOTA001-1');
    const r2 = rowsAfterUpdate.find((r) => r.booking_id === 'GH-GOYOTA001-2');
    assert.equal(r1.status, 'BLOCKED');
    assert.ok(r1.check_in.startsWith('2026-12-28'));
    assert.equal(r2.status, 'CANCELLED');

    // Cancel entire booking
    await processGohostWebhook(
      {
        id: 'evt_cancel_1',
        type: 'booking.cancelled',
        data: {
          id: 'GOYOTA001',
          status: 'cancelled',
          source_name: 'booking',
          booking_rooms: [],
        },
      },
      { 'x-gohost-event': 'booking.cancelled', 'x-gohost-event-id': 'evt_cancel_1' }
    );
    assert.equal(sb.getTabObjects('BOOKINGS').find((r) => r.booking_id === 'GH-GOYOTA001-1').status, 'CANCELLED');

    // Duplicate event ID ignored cleanly
    const dupRes = await processGohostWebhook(
      { id: 'evt_created_1', type: 'booking.created', data: { id: 'GOYOTA001', booking_rooms: [] } },
      { 'x-gohost-event': 'booking.created', 'x-gohost-event-id': 'evt_created_1' }
    );
    assert.equal(dupRes.duplicate, true);
  });

  it('GH03: Direction 2 pushes confirmed SePay booking to GoHost and prevents webhook echo duplicate', async () => {
    const { sb, calls } = setupSandboxWithGohost({
      bookings: [
        {
          booking_id: 'DL261222-FB',
          psid: 'psid_fb_1',
          customer_name: 'Nguyen Thu',
          phone: '0912345678',
          room_id: 'DON-VD',
          unit_no: '1',
          check_in: '2026-12-26 14:00:00',
          check_out: '2026-12-28 12:00:00',
          guests: '2',
          total_amount: '1200000',
          deposit_amount: '600000',
          status: 'HOLD',
          hold_expires_at: '2026-12-22 09:30:00',
          note: '',
        },
      ],
      handler: (req) => {
        if (req.method === 'POST' && req.path === '/properties/tenant-soda-1/bookings') {
          return {
            status: 201,
            body: {
              data: {
                id: 'GOYNEW123',
                status: 'new',
                booking_rooms: [{ id: 'br-new-1' }],
              },
            },
          };
        }
        return { status: 200, body: { success: true } };
      },
    });

    await processSepayWebhook({
      id: 88001,
      gateway: 'MBBank',
      transferType: 'in',
      transferAmount: 600000,
      transferContent: 'Nguyen Thu 0912345678',
    });

    // Verify POST booking -> /confirm -> /payments
    const postBooking = calls.find((c) => c.method === 'POST' && c.path.endsWith('/bookings'));
    const postConfirm = calls.find((c) => c.method === 'POST' && c.path.endsWith('/GOYNEW123/confirm'));
    const postPayment = calls.find((c) => c.method === 'POST' && c.path.endsWith('/GOYNEW123/payments'));
    assert.ok(postBooking);
    assert.ok(postConfirm);
    assert.ok(postPayment);
    assert.equal(postBooking.body.source_name, 'facebook');
    assert.equal(postBooking.body.booking_rooms[0].room_type_id, 'rt-vd');
    assert.equal(postBooking.body.booking_rooms[0].rate_plan_id, 'rp-vd');
    assert.ok(postBooking.body.notes.includes('[SODA_BOOKING:DL261222-FB]'));
    assert.equal(postPayment.body.amount, 600000);

    const row = sb.getTabObjects('BOOKINGS')[0];
    assert.equal(row.status, 'CONFIRMED');
    assert.equal(extractGohostIdFromNote(row.note), 'GOYNEW123');

    // Simulate GoHost echoing booking.created webhook back -> MUST NOT create a second row
    const echoRes = await processGohostWebhook(
      {
        id: 'evt_echo_1',
        type: 'booking.created',
        data: {
          id: 'GOYNEW123',
          status: 'confirmed',
          source_name: 'facebook',
          notes: '[SODA_BOOKING:DL261222-FB] Đặt qua Chatbot SODA HOUSE',
          checkin_date: '2026-12-26',
          checkout_date: '2026-12-28',
          booking_rooms: [
            {
              id: 'br-new-1',
              room_type: 'Phòng view đồi',
              checkin_date: '2026-12-26',
              checkout_date: '2026-12-28',
            },
          ],
        },
      },
      { 'x-gohost-event': 'booking.created', 'x-gohost-event-id': 'evt_echo_1' }
    );
    assert.equal(echoRes.created, 0);
    assert.equal(sb.getTabObjects('BOOKINGS').length, 1);

    // Telegram cancel propagates cancellation to GoHost
    await processTelegramUpdate({
      callback_query: {
        id: 'cq_gh_cancel',
        data: 'cancel:DL261222-FB',
        from: { id: 1, first_name: 'An' },
        message: { chat: { id: -5307366345 }, message_id: 55, text: 'Don FB' },
      },
    });
    const postCancel = calls.find((c) => c.method === 'POST' && c.path.endsWith('/GOYNEW123/cancel'));
    assert.ok(postCancel);
    assert.equal(sb.getTabObjects('BOOKINGS')[0].status, 'CANCELLED');
  });

  it('GH04: syncGohostBookingsWindow chunks 90-day range <= 29 days and links manual rows without duplicates', async () => {
    const queriedRanges = [];
    const { sb } = setupSandboxWithGohost({
      bookings: [
        {
          booking_id: 'DL261230-01',
          psid: '',
          customer_name: 'Manual Guest',
          phone: '',
          room_id: 'DON-TC',
          unit_no: '1',
          check_in: '2026-12-30 14:00:00',
          check_out: '2027-01-02 12:00:00',
          guests: '2',
          status: 'CONFIRMED',
          note: '',
        },
      ],
      handler: (req) => {
        if (req.method === 'GET' && req.path.includes('/bookings?')) {
          const qs = new URLSearchParams(req.path.split('?')[1]);
          const s = qs.get('start_date');
          const e = qs.get('end_date');
          queriedRanges.push({ s, e });
          const daysDiff = (Date.parse(e) - Date.parse(s)) / 86400000;
          assert.ok(daysDiff <= 29, `Window exceeded 29 days: ${daysDiff}`);

          if (queriedRanges.length === 1) {
            return {
              status: 200,
              body: {
                data: [
                  {
                    id: 'GOYMANUAL1',
                    status: 'new',
                    source_name: 'zalo',
                    booking_rooms: [
                      {
                        id: 'br-m1',
                        room_type: 'Phòng tiêu chuẩn',
                        checkin_date: '2026-12-30',
                        checkout_date: '2027-01-02',
                      },
                      {
                        id: 'br-m2',
                        room_type: 'Phòng double nhỏ',
                        checkin_date: '2026-12-30',
                        checkout_date: '2027-01-02',
                      },
                    ],
                  },
                ],
                pagination: { last_page: 1 },
              },
            };
          }
          return { status: 200, body: { data: [], pagination: { last_page: 1 } } };
        }
        return { status: 200, body: { success: true } };
      },
    });

    const summary = await syncGohostBookingsWindow({
      daysBack: 2,
      daysForward: 90,
      linkExistingManual: true,
    });
    assert.ok(summary.windowsQueried >= 4);
    assert.equal(summary.linked, 1);
    assert.equal(summary.created, 1);
    assert.equal(summary.unmapped, 0);

    const rows = sb.getTabObjects('BOOKINGS');
    assert.equal(rows.length, 2);
    const linkedRow = rows.find((r) => r.booking_id === 'DL261230-01');
    const createdRow = rows.find((r) => r.room_id === 'DOI-3NG');
    assert.equal(extractGohostIdFromNote(linkedRow.note), 'GOYMANUAL1');
    assert.equal(createdRow.status, 'BLOCKED');

    // Second run with same data is idempotent
    const secondRun = await syncGohostBookingToSheet({
      id: 'GOYMANUAL1',
      status: 'new',
      source_name: 'zalo',
      booking_rooms: [
        { id: 'br-m1', room_type: 'Phòng tiêu chuẩn', checkin_date: '2026-12-30', checkout_date: '2027-01-02' },
        { id: 'br-m2', room_type: 'Phòng double nhỏ', checkin_date: '2026-12-30', checkout_date: '2027-01-02' },
      ],
    });
    assert.equal(secondRun.created, 0);
    assert.equal(secondRun.skipped, 2);
  });

  it('GH05: cancelled GoHost booking on the same dates does NOT cancel an unlinked active Sheet booking', async () => {
    const { sb } = setupSandboxWithGohost({
      bookings: [
        {
          booking_id: 'DL261224-17',
          psid: '',
          customer_name: 'Active Manual Guest',
          phone: '0909888777',
          room_id: 'DON-VD',
          unit_no: '1',
          check_in: '2026-12-24 14:00:00',
          check_out: '2026-12-26 12:00:00',
          guests: '2',
          status: 'CONFIRMED',
          note: '',
        },
      ],
    });

    const res = await syncGohostBookingToSheet(
      {
        id: 'GOYCANCEL_OTHER',
        status: 'cancelled',
        source_name: 'booking',
        customer: { name: 'Other Cancelled Guest', phone: '0909888777' },
        booking_rooms: [
          {
            id: 'br-cancelled-other',
            room_type: 'Phòng view đồi',
            checkin_date: '2026-12-24',
            checkout_date: '2026-12-26',
          },
        ],
      },
      { eventType: 'booking.cancelled', linkExistingManual: true }
    );

    assert.equal(res.cancelled, 0);
    assert.equal(res.skipped, 1);
    assert.equal(sb.getTabObjects('BOOKINGS')[0].status, 'CONFIRMED');
  });

  it('GH06: Option A locks HOLD 30m on GoHost, upgrades via /payments on deposit, and auto-cancels expired HOLD (except pending receipt)', async () => {
    let seq = 0;
    const { sb, calls } = setupSandboxWithGohost({
      handler: (req) => {
        if (req.method === 'POST' && req.path === '/properties/tenant-soda-1/bookings') {
          seq += 1;
          return {
            status: 201,
            body: {
              data: {
                id: `GOYHOLD${seq}`,
                status: 'new',
                booking_rooms: [{ id: `br-hold-${seq}` }],
              },
            },
          };
        }
        return { status: 200, body: { success: true } };
      },
    });

    // 1) HOLD #1 -> GoHost POST /bookings + POST /confirm (NO /payments yet)
    const h1 = await toolCreateBookingAndQr({
      psid: 'psid_optA_1',
      customer_name: 'Khach Hold Mot',
      phone: '0901112201',
      room_id: 'DON-VD',
      check_in: '2026-12-26 14:00',
      check_out: '2026-12-27 12:00',
      guests: 2,
    });
    assert.equal(h1.success, true);
    assert.equal(calls.filter((c) => c.method === 'POST' && c.path.endsWith('/bookings')).length, 1);
    assert.equal(calls.filter((c) => c.method === 'POST' && c.path.endsWith('/GOYHOLD1/confirm')).length, 1);
    assert.equal(calls.filter((c) => c.method === 'POST' && c.path.endsWith('/GOYHOLD1/payments')).length, 0);
    assert.equal(extractGohostIdFromNote(sb.getTabObjects('BOOKINGS')[0].note), 'GOYHOLD1');
    assert.ok(
      sb.telegramLog.some((m) => String(m.payload?.text || '').includes('Đã khóa giữ chỗ 30 phút'))
    );

    // GoHost echoes booking.created & booking.confirmed -> MUST stay HOLD on Sheet, 0 duplicates
    for (const ev of ['booking.created', 'booking.confirmed']) {
      await processGohostWebhook(
        {
          id: `evt_hold_echo_${ev}`,
          type: ev,
          data: {
            id: 'GOYHOLD1',
            status: 'confirmed',
            source_name: 'facebook',
            notes: `[SODA_BOOKING:${h1.booking_id}] [HOLD_CHO_COC_30P]`,
            booking_rooms: [{ id: 'br-hold-1', room_type: 'Phòng view đồi', checkin_date: '2026-12-26', checkout_date: '2026-12-27' }],
          },
        },
        { 'x-gohost-event': ev, 'x-gohost-event-id': `evt_hold_echo_${ev}` }
      );
    }
    assert.equal(sb.getTabObjects('BOOKINGS').length, 1);
    assert.equal(sb.getTabObjects('BOOKINGS')[0].status, 'HOLD');

    // SePay matches deposit -> ONLY calls /payments (no 2nd POST /bookings), tags [GOHOST_PAID]
    await processSepayWebhook({
      id: 99101,
      gateway: 'MBBank',
      transferType: 'in',
      transferAmount: h1.deposit_amount,
      transferContent: 'Khach Hold Mot 0901112201',
    });
    assert.equal(calls.filter((c) => c.method === 'POST' && c.path.endsWith('/bookings')).length, 1);
    assert.equal(calls.filter((c) => c.method === 'POST' && c.path.endsWith('/GOYHOLD1/payments')).length, 1);
    const paidRow = sb.getTabObjects('BOOKINGS').find((r) => r.booking_id === h1.booking_id);
    assert.equal(paidRow.status, 'CONFIRMED');
    assert.ok(String(paidRow.note).includes('[GOHOST_PAID]'));

    // 2) HOLD #2 expires after +31m -> auto-cancels both Sheet AND GoHost
    const h2 = await toolCreateBookingAndQr({
      psid: 'psid_optA_2',
      customer_name: 'Khach Hold Hai',
      phone: '0901112202',
      room_id: 'DON-TC',
      check_in: '2026-12-27 14:00',
      check_out: '2026-12-28 12:00',
      guests: 2,
    });
    assert.equal(h2.success, true);

    // 3) HOLD #3 has [CHO_DUYET_BIEN_LAI] -> preserved past 30m (NOT cancelled on Sheet or GoHost)
    const h3 = await toolCreateBookingAndQr({
      psid: 'psid_optA_3',
      customer_name: 'Khach Hold Ba',
      phone: '0901112203',
      room_id: 'DOI-3NG',
      check_in: '2026-12-27 14:00',
      check_out: '2026-12-28 12:00',
      guests: 3,
      note: '[CHO_DUYET_BIEN_LAI]',
    });
    assert.equal(h3.success, true);

    sb.advanceTime(31 * 60 * 1000);
    await runHoldCleanupOnce();

    const row2 = sb.getTabObjects('BOOKINGS').find((r) => r.booking_id === h2.booking_id);
    const row3 = sb.getTabObjects('BOOKINGS').find((r) => r.booking_id === h3.booking_id);
    assert.equal(row2.status, 'CANCELLED');
    assert.ok(calls.some((c) => c.method === 'POST' && c.path.endsWith('/GOYHOLD2/cancel')));
    assert.equal(row3.status, 'HOLD');
    assert.ok(!calls.some((c) => c.method === 'POST' && c.path.endsWith('/GOYHOLD3/cancel')));
  });

  it('GH07: syncGohostRoomBlocksWindow detects manual calendar blocks via chunk-and-bisect, coalesces GH-BLOCK-* rows, handles 429 safely, and releases unblocked rows', async () => {
    // True availability simulation: DON-TC (3 units) blocked 2 units on 2027-02-06..07,
    // blocked all 3 units on 2027-02-08..14. DON-VD has 1 real OTA booking on 2027-02-08..10.
    const blockedCountByRoomDate = (roomId, dateStr) => {
      if (roomId === 'DON-TC') {
        if (dateStr === '2027-02-06' || dateStr === '2027-02-07') return 2;
        if (dateStr >= '2027-02-08' && dateStr <= '2027-02-14') return 3;
      }
      return 0;
    };
    const otaVdBookedDates = new Set(['2027-02-08', '2027-02-09']);
    let simulate429 = false;
    let searchCalls = 0;

    const { sb } = setupSandboxWithGohost({
      bookings: [
        {
          booking_id: 'GH-GOYVD1',
          created_at: '2026-12-22 08:00:00',
          psid: '',
          customer_name: 'OTA Guest',
          phone: '',
          room_id: 'DON-VD',
          unit_no: '',
          check_in: '2027-02-08 14:00:00',
          check_out: '2027-02-10 12:00:00',
          guests: '2',
          total_amount: '1200000',
          deposit_amount: '0',
          status: 'BLOCKED',
          hold_expires_at: '',
          note: '[GOHOST_ID:GOYVD1] [SRC:booking]',
        },
      ],
      handler: (req) => {
        if (req.method === 'GET' && req.path.includes('/room_types/search')) {
          searchCalls += 1;
          if (simulate429) {
            return { status: 429, body: { message: 'Too many requests' } };
          }
          const urlObj = new URL(req.url);
          const inD = urlObj.searchParams.get('checkin_date');
          const outD = urlObj.searchParams.get('checkout_date');
          const roomDefs = [
            { id: 'rt-tc', sheetId: 'DON-TC', qty: 3 },
            { id: 'rt-vd', sheetId: 'DON-VD', qty: 3 },
            { id: 'rt-doi3', sheetId: 'DOI-3NG', qty: 1 },
          ];
          const data = [];
          for (const rd of roomDefs) {
            let minFree = rd.qty;
            let d = inD;
            while (d < outD) {
              const booked = rd.sheetId === 'DON-VD' && otaVdBookedDates.has(d) ? 1 : 0;
              const blocked = blockedCountByRoomDate(rd.sheetId, d);
              minFree = Math.min(minFree, Math.max(0, rd.qty - booked - blocked));
              d = addVnDays(d, 1);
            }
            if (minFree > 0) {
              data.push({ room_types: { id: rd.id, quantity: minFree } });
            }
          }
          return { status: 200, body: { data, success: true } };
        }
        return { status: 200, body: { success: true } };
      },
    });

    // 1. 429 failure fails safely: 0 blocks created, failedNights > 0
    simulate429 = true;
    const failRes = await syncGohostRoomBlocksWindow({
      startDate: '2027-02-01',
      endDate: '2027-02-20',
    });
    assert.equal(failRes.created, 0);
    assert.equal(failRes.released, 0);
    assert.equal(failRes.scannedNights, 0);
    assert.equal(failRes.failedNights, 19);
    assert.equal(sb.getTabObjects('BOOKINGS').length, 1);

    // 2. Normal scan across 40 days coalesces DON-TC into exactly 3 GH-BLOCK-* rows
    //    (slots 1 & 2: 2027-02-06 -> 2027-02-15, slot 3: 2027-02-08 -> 2027-02-15)
    //    and does NOT double-block DON-VD.
    simulate429 = false;
    searchCalls = 0;
    const sync1 = await syncGohostRoomBlocksWindow({
      startDate: '2027-02-01',
      endDate: '2027-03-13',
    });
    assert.equal(sync1.ok, true);
    assert.equal(sync1.failedNights, 0);
    assert.equal(sync1.scannedNights, 40);
    assert.ok(searchCalls < 40, `Expected chunk-and-bisect < 40 calls, got ${searchCalls}`);
    assert.equal(sync1.created, 3);
    assert.equal(sync1.released, 0);

    const blockRows = sb
      .getTabObjects('BOOKINGS')
      .filter((r) => String(r.booking_id).startsWith('GH-BLOCK-'));
    assert.equal(blockRows.length, 3);
    assert.ok(blockRows.every((r) => r.room_id === 'DON-TC' && r.status === 'BLOCKED'));
    const spans = blockRows
      .map((r) => `${r.check_in.slice(0, 10)}->${r.check_out.slice(0, 10)}`)
      .sort();
    assert.deepEqual(spans, [
      '2027-02-06->2027-02-15',
      '2027-02-06->2027-02-15',
      '2027-02-08->2027-02-15',
    ]);

    // 3. Running again is idempotent (0 created, 0 released, 3 skipped)
    const sync2 = await syncGohostRoomBlocksWindow({
      startDate: '2027-02-01',
      endDate: '2027-03-13',
    });
    assert.equal(sync2.created, 0);
    assert.equal(sync2.released, 0);
    assert.equal(sync2.skipped, 3);

    // 4. Unblock all rooms on GoHost -> all 3 GH-BLOCK-* rows automatically released (CANCELLED)
    setGohostTransport((req) => {
      if (req.method === 'GET' && req.path === '/properties') {
        return {
          status: 200,
          body: {
            data: [
              {
                id: 'tenant-soda-1',
                title: 'Soda House Đà Lạt',
                room_types: [
                  { id: 'rt-tc', title: 'Phòng tiêu chuẩn', quantity: 3, rate_plans: [{ id: 'rp-tc', is_default: true }] },
                  { id: 'rt-vd', title: 'Phòng view đồi', quantity: 3, rate_plans: [{ id: 'rp-vd', is_default: true }] },
                  { id: 'rt-doi3', title: 'Phòng double nhỏ', quantity: 1, rate_plans: [{ id: 'rp-doi3', is_default: true }] },
                ],
              },
            ],
          },
        };
      }
      if (req.method === 'GET' && req.path.includes('/room_types/search')) {
        const urlObj = new URL(req.url);
        const inD = urlObj.searchParams.get('checkin_date');
        const outD = urlObj.searchParams.get('checkout_date');
        let vdFree = 3;
        let d = inD;
        while (d < outD) {
          if (otaVdBookedDates.has(d)) vdFree = 2;
          d = addVnDays(d, 1);
        }
        return {
          status: 200,
          body: {
            data: [
              { room_types: { id: 'rt-tc', quantity: 3 } },
              { room_types: { id: 'rt-vd', quantity: vdFree } },
              { room_types: { id: 'rt-doi3', quantity: 1 } },
            ],
            success: true,
          },
        };
      }
      return { status: 200, body: { success: true } };
    });
    const sync3 = await syncGohostRoomBlocksWindow({
      startDate: '2027-02-01',
      endDate: '2027-03-13',
    });
    assert.equal(sync3.created, 0);
    assert.equal(sync3.released, 3);
    const releasedRows = sb
      .getTabObjects('BOOKINGS')
      .filter((r) => String(r.booking_id).startsWith('GH-BLOCK-'));
    assert.ok(
      releasedRows.every(
        (r) => r.status === 'CANCELLED' && String(r.note).includes('[GOHOST_BLOCK_RELEASED]')
      )
    );
  });

  it('GH08: Layer 1 real-time overlay hides GoHost-blocked rooms in toolCheckAvailability and blocks createBookingWithLock immediately', async () => {
    clearGohostState();
    setupSandboxWithGohost({
      bookings: [], // Sheet is completely empty (not yet synced!)
      handler: (req) => {
        if (req.method === 'GET' && req.path.includes('/room_types/search')) {
          // GoHost reports DON-TC = 0 (all 3 units manually blocked), DON-VD = 3
          return {
            status: 200,
            body: {
              data: [
                { room_types: { id: 'rt-vd', quantity: 3 } },
                { room_types: { id: 'rt-doi3', quantity: 1 } },
              ],
              success: true,
            },
          };
        }
        return { status: 200, body: { success: true } };
      },
    });

    // 1. toolCheckAvailability immediately excludes blocked DON-TC while showing DON-VD
    const avail = await toolCheckAvailability({
      check_in: '2027-02-08 14:00',
      check_out: '2027-02-10 12:00',
      guests: 2,
    });
    assert.ok(!avail.available_rooms.some((r) => r.room_id === 'DON-TC'));
    assert.ok(avail.available_rooms.some((r) => r.room_id === 'DON-VD'));

    // 2. createBookingWithLock refuses DON-TC immediately (NO_AVAILABLE_UNIT)
    const bookBlocked = await createBookingWithLock({
      roomId: 'DON-TC',
      checkIn: '2027-02-08 14:00',
      checkOut: '2027-02-10 12:00',
      psid: 'psid_gh08',
      guestName: 'Test Guest',
      guestPhone: '0901234567',
      guestsCount: 2,
      status: 'HOLD',
    });
    assert.equal(bookBlocked.success, false);
    assert.equal(bookBlocked.reason, 'NO_AVAILABLE_UNIT');

    // 3. DON-VD remains bookable normally
    const bookOpen = await createBookingWithLock({
      roomId: 'DON-VD',
      checkIn: '2027-02-08 14:00',
      checkOut: '2027-02-10 12:00',
      psid: 'psid_gh08',
      guestName: 'Test Guest',
      guestPhone: '0901234567',
      guestsCount: 2,
      status: 'HOLD',
    });
    assert.equal(bookOpen.success, true);
  });

  it('GH09: syncGohostBookingToSheet syncs room_unit into BOOKINGS.unit_no on create and move, keeping empty when null', async () => {
    const { sb } = setupSandboxWithGohost({
      bookings: [],
      handler: () => ({ status: 200, body: { success: true } }),
    });

    // 1. Create booking with room_unit = "203"
    const res1 = await syncGohostBookingToSheet({
      id: 'GOYUNIT1',
      status: 'confirmed',
      source_name: 'booking',
      customer: { name: 'Khach Tang Cao', phone: '0901119988' },
      booking_rooms: [
        {
          id: 'gr-unit-1',
          room_type: 'Phòng view đồi',
          room_unit: '203',
          checkin_date: '2027-01-15',
          checkout_date: '2027-01-17',
          amount: 1200000,
          occupancy: { adults: 2 },
        },
      ],
    });
    assert.equal(res1.created, 1);
    assert.equal(sb.getTabObjects('BOOKINGS')[0].unit_no, '203');

    // 2. Move booking on GoHost to "B103" -> unit_no updates on Sheet
    const res2 = await syncGohostBookingToSheet({
      id: 'GOYUNIT1',
      status: 'confirmed',
      source_name: 'booking',
      customer: { name: 'Khach Tang Cao', phone: '0901119988' },
      booking_rooms: [
        {
          id: 'gr-unit-1',
          room_type: 'Phòng view đồi',
          room_unit: 'b103',
          checkin_date: '2027-01-15',
          checkout_date: '2027-01-17',
          amount: 1200000,
          occupancy: { adults: 2 },
        },
      ],
    });
    assert.equal(res2.updated, 1);
    assert.equal(sb.getTabObjects('BOOKINGS')[0].unit_no, 'B103');

    // 3. Booking with room_unit = null keeps unit_no empty
    const res3 = await syncGohostBookingToSheet({
      id: 'GOYUNIT2',
      status: 'new',
      source_name: 'agoda',
      customer: { name: 'Khach Chua Xep', phone: '0902229988' },
      booking_rooms: [
        {
          id: 'gr-unit-2',
          room_type: 'Phòng tiêu chuẩn',
          room_unit: null,
          checkin_date: '2027-01-18',
          checkout_date: '2027-01-19',
          amount: 450000,
          occupancy: { adults: 2 },
        },
      ],
    });
    assert.equal(res3.created, 1);
    assert.equal(
      sb.getTabObjects('BOOKINGS').find((b) => b.booking_id === 'GH-GOYUNIT2').unit_no,
      ''
    );
  });
});
