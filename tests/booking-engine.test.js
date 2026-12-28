import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  createHomestaySandbox,
  DEFAULT_NOW_VN,
  DEFAULT_ROOMS,
  DEFAULT_PRICING_RULES,
} from './helpers/sandbox.js';
import {
  parseVnDateTime,
  normalizeFutureStayDates,
  findAvailableUnits,
  evaluateStayAvailability,
  matchTargetRooms,
  calculateStayPrice,
  ROOM_MATTRESS_POLICIES,
  getRoomFloorAvailability,
  validateCustomerInfo,
} from '../src/utils/availability.js';
import {
  toolCheckAvailability,
  toolCreateBookingAndQr,
  toolSendRoomPhotos,
  handleIncomingCustomerMessage,
  ensureConversationHistoryHydrated,
  getConversationHistorySnapshot,
  clearConversationState,
  setMessageDebounceMs,
  setMaxMessageDebounceMs,
  resetMessageDebounceMs,
  setReceiptClassifier,
  resetReceiptClassifier,
  detectReplyViolations,
  verifyAndPolishReply,
  isClosingCourtesyMessage,
  markCourtesyAckSent,
  getRecentCustomerBookingContext,
  buildSystemInstruction,
  recordPageAdminEchoMessage,
  isBotPausedForCustomer,
  HUMAN_ADMIN_PAUSE_MINUTES,
  annotateCustomerShorthands,
} from '../src/services/ai.js';
import {
  setMessengerHistoryFetcher,
  resetMessengerHistoryFetcher,
  markBotSentMessageId,
  clearBotSentMessageIds,
  sanitizeMessengerText,
  splitMessengerBubbles,
  computeTypingDelayMs,
  sendNaturalMessengerReply,
  setTypingSimulationEnabled,
  recordBotOutgoingSend,
  clearKnownFbPageId,
} from '../src/services/messenger.js';
import {
  solarDateStrToLunar,
  convertLunar2Solar,
} from '../src/utils/lunar.js';
import { advanceMockTime } from '../src/utils/clock.js';
import { createBookingWithLock } from '../src/services/sheets.js';
import { runHoldCleanupOnce } from '../src/jobs/cleanup.js';
import { flushDueDepositConfirmations, buildDepositConfirmedMessage } from '../src/services/deposit-confirm.js';
import {
  processSepayWebhook,
  processTelegramUpdate,
  processMessengerWebhook,
  clearProcessedMessageMidsCache,
} from '../src/server.js';

let activeSandbox = null;
function useSandbox(options = {}) {
  activeSandbox = createHomestaySandbox({ now: DEFAULT_NOW_VN, ...options });
  return activeSandbox;
}

afterEach(() => {
  if (activeSandbox) {
    activeSandbox.teardown();
    activeSandbox = null;
  }
});

// ============================================================================
// NHÓM 1: SỐ LƯỢNG KHÁCH (guests)
// ============================================================================
describe('Group 1: Guest capacity (guests)', () => {
  it('TC01: guests <= max_guests returns available rooms', async () => {
    useSandbox();
    const res = await toolCheckAvailability({
      check_in: '2026-12-23 14:00',
      check_out: '2026-12-24 12:00',
      guests: 2,
    });
    assert.equal(res.available_count, 5);
    assert.ok(res.available_rooms.some((r) => r.room_id === 'DL-THONG'));
    assert.ok(res.available_rooms.some((r) => r.room_id === 'DL-MAY'));
  });

  it('TC02: guests = 4 exceeds single 2-guest rooms, recommends DL-VILLA & multi-room options', async () => {
    useSandbox();
    const res = await toolCheckAvailability({
      check_in: '2026-12-23 14:00',
      check_out: '2026-12-24 12:00',
      guests: 4,
    });
    assert.ok(res.available_count >= 1);
    const villa = res.available_rooms.find((r) => r.room_id === 'DL-VILLA');
    const thong = res.available_rooms.find((r) => r.room_id === 'DL-THONG');
    assert.ok(villa, 'DL-VILLA should be in available_rooms');
    assert.equal(villa.fits_single_room, true);
    assert.equal(thong.fits_single_room, false);
    assert.equal(res.can_combine_rooms, true);
  });

  it('TC03: applies EXTRA_GUEST surcharge for DON-LUX when guests = 4 (2 extra adults)', async () => {
    useSandbox();
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DON-LUX');
    const pricing = calculateStayPrice({
      room,
      checkIn: '2026-12-23 14:00', // Wed weekday 750k
      checkOut: '2026-12-24 12:00',
      guests: 4, // 2 extra adults * 200k = 400k
      pricingRules: DEFAULT_PRICING_RULES,
    });
    assert.equal(pricing.nights, 1);
    assert.equal(pricing.extraGuestSurcharge, 400000);
    assert.equal(pricing.totalPrice, 750000 + 400000);
  });

  it('TC04: rejects create_booking_and_qr when guests exceeds absolute room limit (DL-THONG, guests=4)', async () => {
    const sb = useSandbox();
    const res = await toolCreateBookingAndQr({
      psid: 'user_over_cap',
      customer_name: 'Nguyen Van A',
      phone: '0901234567',
      room_id: 'DL-THONG',
      check_in: '2026-12-23 14:00',
      check_out: '2026-12-24 12:00',
      guests: 4,
    });
    assert.equal(res.success, false);
    assert.equal(sb.getTabObjects('BOOKINGS').length, 0);
  });

  it('TC05: guests = 30 exceeds total homestay capacity -> available_count=0, empty available_rooms', async () => {
    useSandbox();
    const res = await toolCheckAvailability({
      check_in: '2026-12-23 14:00',
      check_out: '2026-12-24 12:00',
      guests: 30,
    });
    assert.equal(res.available_count, 0);
    assert.equal(res.exceeds_max_capacity, true);
    assert.deepEqual(res.available_rooms, []);
  });
});

// ============================================================================
// NHÓM 2: THỜI GIAN ĐẶT PHÒNG & ĐẶC THÙ ĐÀ LẠT
// ============================================================================
describe('Group 2: Dates, buffers & Da Lat specific scenarios', () => {
  it('TC06: rejects early check-in at 13:00 inside 2h cleaning buffer (suggests 14:00)', () => {
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DL-THONG');
    const bookings = [
      {
        booking_id: 'BK-OLD',
        room_id: 'DL-THONG',
        unit_no: '1',
        check_in: '2026-12-24 14:00',
        check_out: '2026-12-25 12:00',
        status: 'CONFIRMED',
      },
    ];
    const res = findAvailableUnits({
      room,
      bookings,
      checkIn: '2026-12-25 13:00',
      checkOut: '2026-12-26 12:00',
      now: parseVnDateTime(DEFAULT_NOW_VN),
    });
    assert.equal(res.available, false);
    assert.equal(res.suggestedCheckIn, '2026-12-25 14:00');
  });

  it('TC07: respects per-room cleaning_buffer_hrs = 3 for DL-VILLA', () => {
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DL-VILLA');
    const bookings = [
      {
        booking_id: 'BK-VILLA',
        room_id: 'DL-VILLA',
        unit_no: '1',
        check_in: '2026-12-24 14:00',
        check_out: '2026-12-25 12:00',
        status: 'CONFIRMED',
      },
    ];
    const conflict = findAvailableUnits({
      room,
      bookings,
      checkIn: '2026-12-25 14:30',
      checkOut: '2026-12-26 12:00',
      now: parseVnDateTime(DEFAULT_NOW_VN),
    });
    assert.equal(conflict.available, false);
    assert.equal(conflict.suggestedCheckIn, '2026-12-25 15:00');

    const ok = findAvailableUnits({
      room,
      bookings,
      checkIn: '2026-12-25 15:00',
      checkOut: '2026-12-26 12:00',
      now: parseVnDateTime(DEFAULT_NOW_VN),
    });
    assert.equal(ok.available, true);
  });

  it('TC08: night-bus check-in at 05:00 when previous night is free adds EARLY_CHECKIN +50% surcharge', () => {
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DL-THONG');
    const pricing = calculateStayPrice({
      room,
      checkIn: '2026-12-23 05:00', // Wed weekday 500k + 50% = 750k
      checkOut: '2026-12-24 12:00',
      guests: 2,
      pricingRules: DEFAULT_PRICING_RULES,
    });
    assert.equal(pricing.earlyCheckInSurcharge, 250000);
    assert.equal(pricing.totalPrice, 750000);
  });

  it('TC09: night-bus check-in at 05:00 rejected when previous guest checks out at 12:00 same day', () => {
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DL-THONG');
    const bookings = [
      {
        booking_id: 'BK-PREV',
        room_id: 'DL-THONG',
        unit_no: '1',
        check_in: '2026-12-22 14:00',
        check_out: '2026-12-23 12:00',
        status: 'CONFIRMED',
      },
    ];
    const res = findAvailableUnits({
      room,
      bookings,
      checkIn: '2026-12-23 05:00',
      checkOut: '2026-12-24 12:00',
      now: parseVnDateTime(DEFAULT_NOW_VN),
    });
    assert.equal(res.available, false);
    assert.equal(res.suggestedCheckIn, '2026-12-23 14:00');
  });

  it('TC10: late check-out at 20:00 adds LATE_CHECKOUT +100% when free; rejected if next guest arrives at 14:00', () => {
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DL-THONG');
    const pricing = calculateStayPrice({
      room,
      checkIn: '2026-12-23 14:00', // Wed 500k
      checkOut: '2026-12-24 20:00', // Late out 20:00 -> +100% of 500k = +500k
      guests: 2,
      pricingRules: DEFAULT_PRICING_RULES,
    });
    assert.equal(pricing.lateCheckOutSurcharge, 500000);
    assert.equal(pricing.totalPrice, 1000000);

    const bookings = [
      {
        booking_id: 'BK-NEXT',
        room_id: 'DL-THONG',
        unit_no: '1',
        check_in: '2026-12-24 14:00',
        check_out: '2026-12-25 12:00',
        status: 'CONFIRMED',
      },
    ];
    const conflict = findAvailableUnits({
      room,
      bookings,
      checkIn: '2026-12-23 14:00',
      checkOut: '2026-12-24 20:00',
      now: parseVnDateTime(DEFAULT_NOW_VN),
    });
    assert.equal(conflict.available, false);
  });

  it('TC11: booking across New Year Eve (2026-12-30 -> 2027-01-02) splits weekday & +50% HOLIDAY nights', () => {
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DL-THONG');
    // 2026-12-30 (Wed): 500k
    // 2026-12-31 (Thu, Holiday +50%): 500k * 1.5 = 750k
    // 2027-01-01 (Fri, Weekend 650k + Holiday +50%): 650k * 1.5 = 975k
    const pricing = calculateStayPrice({
      room,
      checkIn: '2026-12-30 14:00',
      checkOut: '2027-01-02 12:00',
      guests: 2,
      pricingRules: DEFAULT_PRICING_RULES,
    });
    assert.equal(pricing.nights, 3);
    assert.equal(pricing.breakdown[0].dayType, 'weekday');
    assert.equal(pricing.breakdown[0].price, 500000);
    assert.equal(pricing.breakdown[1].dayType, 'holiday');
    assert.equal(pricing.breakdown[1].price, 750000);
    assert.equal(pricing.breakdown[2].dayType, 'holiday');
    assert.equal(pricing.breakdown[2].price, 975000);
    assert.equal(pricing.totalPrice, 500000 + 750000 + 975000);
  });

  it('TC12: rejects invalid calendar dates (2027-02-29, 2026-04-31), past dates, and check_out <= check_in', async () => {
    useSandbox();
    assert.throws(() => parseVnDateTime('2027-02-29 14:00'));
    assert.throws(() => parseVnDateTime('2026-04-31 12:00'));

    const pastRes = await createBookingWithLock({
      roomId: 'DL-THONG',
      checkIn: '2026-12-20 14:00',
      checkOut: '2026-12-21 12:00',
      psid: 'u1',
      guestName: 'Test User',
      guestPhone: '0901234567',
      guestsCount: 2,
    });
    assert.equal(pastRes.success, false);

    const invertedRes = await createBookingWithLock({
      roomId: 'DL-THONG',
      checkIn: '2026-12-25 14:00',
      checkOut: '2026-12-25 12:00',
      psid: 'u1',
      guestName: 'Test User',
      guestPhone: '0901234567',
      guestsCount: 2,
    });
    assert.equal(invertedRes.success, false);
  });
});

// ============================================================================
// NHÓM 3: SỐ LƯỢNG PHÒNG (total_units) & RACE CONDITION
// ============================================================================
describe('Group 3: Multi-unit inventory, statuses & concurrency mutex', () => {
  it('TC13: DL-MAY (total_units=2) assigns unit_no=2 when unit 1 is CONFIRMED, rejects 3rd', async () => {
    useSandbox({
      bookings: [
        {
          booking_id: 'DL261224-01',
          room_id: 'DL-MAY',
          unit_no: '1',
          check_in: '2026-12-24 14:00',
          check_out: '2026-12-26 12:00',
          status: 'CONFIRMED',
        },
      ],
    });
    const b2 = await createBookingWithLock({
      roomId: 'DL-MAY',
      checkIn: '2026-12-24 14:00',
      checkOut: '2026-12-26 12:00',
      psid: 'u2',
      guestName: 'Khach Hai',
      guestPhone: '0902222222',
      guestsCount: 2,
    });
    assert.equal(b2.success, true);
    assert.equal(b2.booking.unit_no, '2');

    const b3 = await createBookingWithLock({
      roomId: 'DL-MAY',
      checkIn: '2026-12-24 14:00',
      checkOut: '2026-12-26 12:00',
      psid: 'u3',
      guestName: 'Khach Ba',
      guestPhone: '0903333333',
      guestsCount: 2,
    });
    assert.equal(b3.success, false);
    assert.equal(b3.reason, 'NO_AVAILABLE_UNIT');
  });

  it('TC14: active HOLD (<20 min) locks the room unit', () => {
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DL-THONG');
    const bookings = [
      {
        booking_id: 'DL261222-H1',
        room_id: 'DL-THONG',
        unit_no: '1',
        check_in: '2026-12-24 14:00',
        check_out: '2026-12-25 12:00',
        status: 'HOLD',
        hold_expires_at: '2026-12-22 09:10:00', // still valid at 09:00
      },
    ];
    const res = findAvailableUnits({
      room,
      bookings,
      checkIn: '2026-12-24 14:00',
      checkOut: '2026-12-25 12:00',
      now: parseVnDateTime(DEFAULT_NOW_VN),
    });
    assert.equal(res.available, false);
  });

  it('TC15: expired HOLD (after +21 min) and CANCELLED bookings release the room', () => {
    const sb = useSandbox({
      bookings: [
        {
          booking_id: 'DL261222-H2',
          room_id: 'DL-THONG',
          unit_no: '1',
          check_in: '2026-12-24 14:00',
          check_out: '2026-12-25 12:00',
          status: 'HOLD',
          hold_expires_at: '2026-12-22 09:20:00',
        },
        {
          booking_id: 'DL261222-C1',
          room_id: 'DL-THONG',
          unit_no: '1',
          check_in: '2026-12-24 14:00',
          check_out: '2026-12-25 12:00',
          status: 'CANCELLED',
        },
      ],
    });
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DL-THONG');
    sb.advanceTime(21 * 60 * 1000); // 09:21:00
    const res = findAvailableUnits({
      room,
      bookings: sb.getTabObjects('BOOKINGS'),
      checkIn: '2026-12-24 14:00',
      checkOut: '2026-12-25 12:00',
    });
    assert.equal(res.available, true);
    assert.deepEqual(res.availableUnits, ['1']);
  });

  it('TC16: BLOCKED booking (Airbnb/OTA) hard-locks the room unit', () => {
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DL-THONG');
    const bookings = [
      {
        booking_id: 'OTA-001',
        room_id: 'DL-THONG',
        unit_no: '1',
        check_in: '2026-12-28 14:00',
        check_out: '2026-12-30 12:00',
        status: 'BLOCKED',
        hold_expires_at: '',
      },
    ];
    const res = findAvailableUnits({
      room,
      bookings,
      checkIn: '2026-12-28 14:00',
      checkOut: '2026-12-30 12:00',
      now: parseVnDateTime(DEFAULT_NOW_VN),
    });
    assert.equal(res.available, false);
  });

  it('TC17: multi-night booking detects middle-night gap conflict', () => {
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DL-THONG');
    const bookings = [
      {
        booking_id: 'BK-MID',
        room_id: 'DL-THONG',
        unit_no: '1',
        check_in: '2026-12-25 14:00',
        check_out: '2026-12-26 12:00',
        status: 'CONFIRMED',
      },
    ];
    const res = findAvailableUnits({
      room,
      bookings,
      checkIn: '2026-12-24 14:00',
      checkOut: '2026-12-28 12:00',
      now: parseVnDateTime(DEFAULT_NOW_VN),
    });
    assert.equal(res.available, false);
  });

  it('TC18: Race condition — 5 simultaneous create_booking_and_qr for DL-THONG allow exactly 1 HOLD', async () => {
    const sb = useSandbox({ latencyMs: 10 });
    const requests = [1, 2, 3, 4, 5].map((i) =>
      toolCreateBookingAndQr({
        psid: `psid_race_${i}`,
        customer_name: `Khach Test ${i}`,
        phone: `090100000${i}`,
        room_id: 'DL-THONG',
        check_in: '2026-12-26 14:00',
        check_out: '2026-12-27 12:00',
        guests: 2,
      })
    );

    const results = await Promise.all(requests);
    const succeeded = results.filter((r) => r.success);
    const failed = results.filter((r) => !r.success);

    assert.equal(succeeded.length, 1);
    assert.equal(failed.length, 4);
    assert.equal(sb.getTabObjects('BOOKINGS').length, 1);
    assert.equal(sb.getTabObjects('BOOKINGS')[0].status, 'HOLD');
    assert.equal(sb.getTabObjects('BOOKINGS')[0].unit_no, '1');
  });
});

// ============================================================================
// NHÓM 4: TÍNH GIÁ, VALIDATE & BẢO MẬT GIÁ BACKEND
// ============================================================================
describe('Group 4: Pricing, validation & backend price integrity', () => {
  it('TC19: mixed weekday + weekend + HOLIDAY FIXED rule on DL-MAY (2026-12-24 -> 2026-12-27)', () => {
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DL-MAY');
    // 2026-12-24 (Thu 600k + Noel FIXED 200k = 800k)
    // 2026-12-25 (Fri weekend 750k)
    // 2026-12-26 (Sat weekend 750k)
    const pricing = calculateStayPrice({
      room,
      checkIn: '2026-12-24 14:00',
      checkOut: '2026-12-27 12:00',
      guests: 2,
      pricingRules: DEFAULT_PRICING_RULES,
    });
    assert.equal(pricing.nights, 3);
    assert.equal(pricing.breakdown[0].price, 800000);
    assert.equal(pricing.breakdown[1].price, 750000);
    assert.equal(pricing.breakdown[2].price, 750000);
    assert.equal(pricing.totalPrice, 2300000);
  });

  it('TC20: backend ignores spoofed total_amount / deposit_amount passed by AI/client', async () => {
    const sb = useSandbox();
    const res = await toolCreateBookingAndQr({
      psid: 'psid_spoof',
      customer_name: 'Ke Xau',
      phone: '0988777666',
      room_id: 'DL-THONG',
      check_in: '2026-12-23 14:00',
      check_out: '2026-12-24 12:00',
      guests: 2,
      total_amount: 1000,
      deposit_amount: 500,
      price: 1000,
    });
    assert.equal(res.success, true);
    assert.equal(res.total_price, 500000);
    assert.equal(res.deposit_amount, 250000);
    const saved = sb.getTabObjects('BOOKINGS')[0];
    assert.equal(Number(saved.total_amount), 500000);
    assert.equal(Number(saved.deposit_amount), 250000);
  });

  it('TC21: rejects invalid phone format or missing customer name', async () => {
    const sb = useSandbox();
    const badPhone1 = await toolCreateBookingAndQr({
      psid: 'u_bad1',
      customer_name: 'Tran Van B',
      phone: '09012abc',
      room_id: 'DL-THONG',
      check_in: '2026-12-23 14:00',
      check_out: '2026-12-24 12:00',
      guests: 2,
    });
    assert.equal(badPhone1.success, false);

    const badPhone2 = await toolCreateBookingAndQr({
      psid: 'u_bad2',
      customer_name: 'Tran Van B',
      phone: '09123',
      room_id: 'DL-THONG',
      check_in: '2026-12-23 14:00',
      check_out: '2026-12-24 12:00',
      guests: 2,
    });
    assert.equal(badPhone2.success, false);

    const badName = await toolCreateBookingAndQr({
      psid: 'u_bad3',
      customer_name: ' ',
      phone: '0901234567',
      room_id: 'DL-THONG',
      check_in: '2026-12-23 14:00',
      check_out: '2026-12-24 12:00',
      guests: 2,
    });
    assert.equal(badName.success, false);
    assert.equal(sb.getTabObjects('BOOKINGS').length, 0);
  });

  it('TC22: upsertCustomer writes full_name and phone into CUSTOMERS columns', async () => {
    const sb = useSandbox();
    const res = await toolCreateBookingAndQr({
      psid: 'psid_cust',
      customer_name: 'Le Minh Chau',
      phone: '0911222333',
      room_id: 'DL-THONG',
      check_in: '2026-12-23 14:00',
      check_out: '2026-12-24 12:00',
      guests: 2,
    });
    assert.equal(res.success, true);
    const cust = sb.getTabObjects('CUSTOMERS').find((c) => c.psid === 'psid_cust');
    assert.ok(cust);
    assert.equal(cust.full_name, 'Le Minh Chau');
    assert.equal(cust.phone, '0911222333');
  });

  it('TC23: runHoldCleanupOnce cancels expired HOLD but preserves [CHO_DUYET_BIEN_LAI]', async () => {
    const sb = useSandbox({
      bookings: [
        {
          booking_id: 'DL261222-EX',
          created_at: '2026-12-22 08:30:00',
          psid: 'psid_exp',
          customer_name: 'Expired Guest',
          phone: '0904444444',
          room_id: 'DL-THONG',
          unit_no: '1',
          check_in: '2026-12-28 14:00:00',
          check_out: '2026-12-29 12:00:00',
          guests: '2',
          total_amount: '500000',
          deposit_amount: '250000',
          status: 'HOLD',
          hold_expires_at: '2026-12-22 08:50:00',
          note: '',
        },
        {
          booking_id: 'DL261222-RV',
          created_at: '2026-12-22 08:30:00',
          psid: 'psid_rev',
          customer_name: 'Receipt Guest',
          phone: '0905555555',
          room_id: 'DL-MAY',
          unit_no: '1',
          check_in: '2026-12-28 14:00:00',
          check_out: '2026-12-29 12:00:00',
          guests: '2',
          total_amount: '600000',
          deposit_amount: '300000',
          status: 'HOLD',
          hold_expires_at: '2026-12-22 08:50:00',
          note: '[CHO_DUYET_BIEN_LAI]',
        },
      ],
    });

    const res = await runHoldCleanupOnce();
    assert.equal(res.cleaned, 1);
    const rows = sb.getTabObjects('BOOKINGS');
    assert.equal(rows.find((r) => r.booking_id === 'DL261222-EX').status, 'CANCELLED');
    assert.equal(rows.find((r) => r.booking_id === 'DL261222-RV').status, 'HOLD');
  });
});

// ============================================================================
// NHÓM 5: THANH TOÁN, TELEGRAM CALLBACK & SEPAY WEBHOOK
// ============================================================================
describe('Group 5: SePay webhook & Telegram callbacks', () => {
  it('TC24: SePay matching deposit confirms HOLD -> CONFIRMED and logs MATCHED in TRANSACTIONS', async () => {
    const sb = useSandbox({
      bookings: [
        {
          booking_id: 'DL261222-A1',
          psid: 'psid_pay1',
          customer_name: 'Pham Van C',
          phone: '0907778889',
          room_id: 'DL-THONG',
          unit_no: '1',
          check_in: '2026-12-24 14:00:00',
          check_out: '2026-12-25 12:00:00',
          guests: '2',
          total_amount: '500000',
          deposit_amount: '250000',
          status: 'HOLD',
          hold_expires_at: '2026-12-22 09:20:00',
          note: '',
        },
      ],
    });

    await processSepayWebhook({
      id: 99001,
      gateway: 'MBBank',
      transactionDate: '2026-12-22 09:05:00',
      accountNumber: '0927156102',
      transferType: 'in',
      transferAmount: 250000,
      transferContent: 'CK coc DL261222-A1',
    });

    const booking = sb.getTabObjects('BOOKINGS')[0];
    assert.equal(booking.status, 'CONFIRMED');
    assert.equal(booking.hold_expires_at, '');
    const tx = sb.getTabObjects('TRANSACTIONS')[0];
    assert.equal(tx.transaction_id, '99001');
    assert.equal(tx.matched_status, 'MATCHED');
    assert.ok(sb.telegramLog.some((m) => String(m.payload?.text || '').includes('TỰ ĐỘNG KHỚP CỌC')));
    // Chưa báo ngay cho khách tại T = 0s (tránh vượt mặt ảnh bill khách đang gửi)
    assert.equal(sb.getMessengerTexts('psid_pay1').length, 0);

    // Sau đủ 1 phút mới gửi tin xác nhận giữ phòng cho khách
    sb.advanceTime(60 * 1000);
    await flushDueDepositConfirmations();
    assert.equal(sb.getMessengerTexts('psid_pay1').length, 1);
    assert.ok(sb.getMessengerTexts('psid_pay1')[0].includes('DL261222-A1'));
    assert.ok(!sb.getMessengerTexts('psid_pay1')[0].includes('tự động nhận được'));
  });

  it('TC25: duplicate SePay transaction_id is ignored (no duplicate tx or message)', async () => {
    const sb = useSandbox({
      bookings: [
        {
          booking_id: 'DL261222-A2',
          psid: 'psid_pay2',
          customer_name: 'Pham Van D',
          phone: '0907778890',
          room_id: 'DL-THONG',
          unit_no: '1',
          check_in: '2026-12-24 14:00:00',
          check_out: '2026-12-25 12:00:00',
          guests: '2',
          total_amount: '500000',
          deposit_amount: '250000',
          status: 'HOLD',
          hold_expires_at: '2026-12-22 09:20:00',
          note: '',
        },
      ],
    });

    const payload = {
      id: 99002,
      gateway: 'MBBank',
      transferType: 'in',
      transferAmount: 250000,
      transferContent: 'DL261222-A2',
    };
    await processSepayWebhook(payload);
    await processSepayWebhook(payload);

    assert.equal(sb.getTabObjects('TRANSACTIONS').length, 1);
    assert.equal(sb.getMessengerTexts('psid_pay2').length, 0);

    sb.advanceTime(60 * 1000);
    await flushDueDepositConfirmations();
    assert.equal(sb.getMessengerTexts('psid_pay2').length, 1);

    // Flush lần 2 cũng không gửi trùng
    await flushDueDepositConfirmations();
    assert.equal(sb.getMessengerTexts('psid_pay2').length, 1);
  });

  it('TC26: underpaid SePay transfer keeps HOLD, logs UNDERPAID, alerts Telegram', async () => {
    const sb = useSandbox({
      bookings: [
        {
          booking_id: 'DL261222-U1',
          psid: 'psid_under',
          customer_name: 'Vo Thi E',
          phone: '0906667778',
          room_id: 'DL-THONG',
          unit_no: '1',
          check_in: '2026-12-24 14:00:00',
          check_out: '2026-12-25 12:00:00',
          guests: '2',
          total_amount: '500000',
          deposit_amount: '250000',
          status: 'HOLD',
          hold_expires_at: '2026-12-22 09:20:00',
          note: '',
        },
      ],
    });

    await processSepayWebhook({
      id: 99003,
      gateway: 'MBBank',
      transferType: 'in',
      transferAmount: 150000,
      transferContent: 'DL261222-U1',
    });

    assert.equal(sb.getTabObjects('BOOKINGS')[0].status, 'HOLD');
    assert.equal(sb.getTabObjects('TRANSACTIONS')[0].matched_status, 'UNDERPAID');
    assert.ok(sb.telegramLog.some((m) => String(m.payload?.text || '').includes('THIẾU TIỀN')));
  });

  it('TC27: late SePay transfer after HOLD expired & unit rebooked does NOT overwrite new booking; sends urgent Telegram alert', async () => {
    const sb = useSandbox({
      bookings: [
        {
          booking_id: 'DL261222-L1',
          psid: 'psid_late',
          customer_name: 'Khach Tre',
          phone: '0901119999',
          room_id: 'DL-THONG',
          unit_no: '1',
          check_in: '2026-12-24 14:00:00',
          check_out: '2026-12-25 12:00:00',
          guests: '2',
          total_amount: '500000',
          deposit_amount: '250000',
          status: 'CANCELLED',
          hold_expires_at: '',
          note: '[AUTO_CANCEL_EXPIRED_HOLD]',
        },
        {
          booking_id: 'DL261222-N1',
          psid: 'psid_new',
          customer_name: 'Khach Moi',
          phone: '0902228888',
          room_id: 'DL-THONG',
          unit_no: '1',
          check_in: '2026-12-24 14:00:00',
          check_out: '2026-12-25 12:00:00',
          guests: '2',
          total_amount: '500000',
          deposit_amount: '250000',
          status: 'CONFIRMED',
          hold_expires_at: '',
          note: '',
        },
      ],
    });

    await processSepayWebhook({
      id: 99004,
      gateway: 'MBBank',
      transferType: 'in',
      transferAmount: 250000,
      transferContent: 'DL261222-L1',
    });

    const rows = sb.getTabObjects('BOOKINGS');
    assert.equal(rows.find((r) => r.booking_id === 'DL261222-L1').status, 'CANCELLED');
    assert.equal(rows.find((r) => r.booking_id === 'DL261222-N1').status, 'CONFIRMED');
    assert.equal(sb.getTabObjects('TRANSACTIONS')[0].matched_status, 'LATE_CONFLICT');
    assert.ok(
      sb.telegramLog.some((m) => {
        const t = String(m.payload?.text || '').toUpperCase();
        return t.includes('TRỄ') || t.includes('ĐÃ HỦY') || t.includes('HOÀN TIỀN');
      })
    );
  });

  it('TC28: Telegram confirm/cancel callbacks are idempotent and /pause /resume /today work on mock sheets', async () => {
    const sb = useSandbox({
      bookings: [
        {
          booking_id: 'DL261222-T1',
          psid: 'psid_tg',
          customer_name: 'Hoang Anh',
          phone: '0909990001',
          room_id: 'DL-MAY',
          unit_no: '1',
          check_in: '2026-12-22 14:00:00',
          check_out: '2026-12-23 12:00:00',
          guests: '2',
          total_amount: '600000',
          deposit_amount: '300000',
          status: 'HOLD',
          hold_expires_at: '2026-12-22 09:20:00',
          note: '',
        },
      ],
    });

    // Double confirm click -> only 1 Messenger message sent
    await processTelegramUpdate({
      callback_query: {
        id: 'cq_1',
        data: 'confirm:DL261222-T1',
        from: { id: 1, first_name: 'An' },
        message: { chat: { id: -5307366345 }, message_id: 10, text: 'Don moi' },
      },
    });
    await processTelegramUpdate({
      callback_query: {
        id: 'cq_2',
        data: 'confirm:DL261222-T1',
        from: { id: 2, first_name: 'Binh' },
        message: { chat: { id: -5307366345 }, message_id: 10, text: 'Don moi' },
      },
    });

    assert.equal(sb.getTabObjects('BOOKINGS')[0].status, 'CONFIRMED');
    assert.equal(sb.getMessengerTexts('psid_tg').length, 0);

    sb.advanceTime(60 * 1000);
    await flushDueDepositConfirmations();
    assert.equal(sb.getMessengerTexts('psid_tg').length, 1);
    assert.ok(sb.getMessengerTexts('psid_tg')[0].includes('DL261222-T1'));

    // /pause -> /resume -> /today
    await processTelegramUpdate({
      message: { chat: { id: -5307366345 }, text: '/pause psid_tg' },
    });
    assert.ok(sb.getTabObjects('CUSTOMERS').find((c) => c.psid === 'psid_tg').bot_paused_until);

    await processTelegramUpdate({
      message: { chat: { id: -5307366345 }, text: '/resume psid_tg' },
    });
    assert.equal(sb.getTabObjects('CUSTOMERS').find((c) => c.psid === 'psid_tg').bot_paused_until, '');

    await processTelegramUpdate({
      message: { chat: { id: -5307366345 }, text: '/today' },
    });
    assert.ok(sb.telegramLog.some((m) => String(m.payload?.text || '').includes('DL261222-T1')));
  });

  it('TC29: EARLY_CHECKIN / LATE_CHECKOUT parse PERCENT values with "%" and time windows from note column', () => {
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DL-THONG'); // weekday 500k
    const rulesFromSheet = [
      {
        rule_type: 'EARLY_CHECKIN',
        start_date: '',
        end_date: '',
        room_id: 'ALL',
        surcharge_type: 'PERCENT',
        value: '50%',
        note: 'Từ 05:00 - 09:00 phụ thu 50% giá đêm đầu',
      },
      {
        rule_type: 'LATE_CHECKOUT',
        start_date: '',
        end_date: '',
        room_id: 'ALL',
        surcharge_type: 'PERCENT',
        value: '50%',
        note: 'Từ 12h đến 18h phụ thu 50% giá đêm cuối',
      },
    ];
    const pricing = calculateStayPrice({
      room,
      checkIn: '2026-12-23 06:00',
      checkOut: '2026-12-24 15:00',
      guests: 2,
      pricingRules: rulesFromSheet,
    });
    assert.equal(pricing.earlyCheckInSurcharge, 250000);
    assert.equal(pricing.lateCheckOutSurcharge, 250000);
    assert.equal(pricing.totalPrice, 1000000);
  });

  it('TC30: full-stay check flags single-night shortage (guests & rooms_needed) and parses DD/MM/YYYY bookings', async () => {
    useSandbox({
      bookings: [
        {
          booking_id: 'BK-NYE-1',
          room_id: 'DL-MAY',
          unit_no: '1',
          check_in: '31/12/2026',
          check_out: '01/01/2027',
          status: 'CONFIRMED',
        },
        {
          booking_id: 'BK-NYE-2',
          room_id: 'DL-MAY',
          unit_no: '2',
          check_in: '2026-12-31 14:00:00',
          check_out: '2027-01-01 12:00:00',
          status: 'CONFIRMED',
        },
        {
          booking_id: 'BK-NYE-3',
          room_id: 'DON-LUX',
          unit_no: '1',
          check_in: '2026-12-31 14:00:00',
          check_out: '2027-01-01 12:00:00',
          status: 'CONFIRMED',
        },
        {
          booking_id: 'BK-NYE-4',
          room_id: 'DOI-3NG',
          unit_no: '1',
          check_in: '2026-12-31 14:00:00',
          check_out: '2027-01-01 12:00:00',
          status: 'CONFIRMED',
        },
        {
          booking_id: 'BK-NYE-5',
          room_id: 'DL-VILLA',
          unit_no: '1',
          check_in: '2026-12-31 14:00:00',
          check_out: '2027-01-01 12:00:00',
          status: 'CONFIRMED',
        },
      ],
    });

    const byGuests = await toolCheckAvailability({
      check_in: '2026-12-29 14:00',
      check_out: '2027-01-02 12:00',
      guests: 10,
    });
    assert.equal(byGuests.available_count, 0);
    assert.equal(byGuests.insufficient_for_full_stay, true);
    assert.ok(byGuests.insufficient_dates.includes('2026-12-31'));
    assert.deepEqual(byGuests.available_rooms, []);

    const byRooms = await toolCheckAvailability({
      check_in: '2026-12-29 14:00',
      check_out: '2027-01-02 12:00',
      guests: 2,
      rooms_needed: 4,
    });
    assert.equal(byRooms.available_count, 0);
    assert.equal(byRooms.insufficient_for_full_stay, true);
    assert.ok(byRooms.insufficient_dates.includes('2026-12-31'));
    assert.deepEqual(byRooms.available_rooms, []);
  });

  it('TC31: manual duplicate/blank unit_no overflow locks all units and split-night block rejects full stay', () => {
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DL-MAY'); // total_units = 2
    const now = parseVnDateTime(DEFAULT_NOW_VN);

    const dupUnits = findAvailableUnits({
      room,
      checkIn: '2026-12-25 14:00',
      checkOut: '2026-12-26 12:00',
      now,
      bookings: [
        {
          booking_id: 'BK-DUP-1',
          room_id: 'DL-MAY',
          unit_no: '1',
          check_in: '2026-12-25 14:00',
          check_out: '2026-12-26 12:00',
          status: 'CONFIRMED',
        },
        {
          booking_id: 'BK-DUP-2',
          room_id: 'DL-MAY',
          unit_no: '1',
          check_in: '2026-12-25 14:00',
          check_out: '2026-12-26 12:00',
          status: 'CONFIRMED',
        },
      ],
    });
    assert.equal(dupUnits.available, false);
    assert.deepEqual(dupUnits.availableUnits, []);

    const blankUnits = findAvailableUnits({
      room,
      checkIn: '2026-12-25 14:00',
      checkOut: '2026-12-26 12:00',
      now,
      bookings: [
        {
          booking_id: 'BK-BL-1',
          room_id: 'DL-MAY',
          unit_no: '',
          check_in: '25/12/2026',
          check_out: '26/12/2026',
          status: 'CONFIRMED',
        },
        {
          booking_id: 'BK-BL-2',
          room_id: 'DL-MAY',
          unit_no: '',
          check_in: '25/12/2026',
          check_out: '26/12/2026',
          status: 'CONFIRMED',
        },
      ],
    });
    assert.equal(blankUnits.available, false);
    assert.deepEqual(blankUnits.availableUnits, []);

    const splitBookings = [
      {
        booking_id: 'BK-SP-1',
        room_id: 'DL-MAY',
        unit_no: '1',
        check_in: '2026-12-25 14:00',
        check_out: '2026-12-26 12:00',
        status: 'CONFIRMED',
      },
      {
        booking_id: 'BK-SP-2',
        room_id: 'DL-MAY',
        unit_no: '2',
        check_in: '2026-12-26 14:00',
        check_out: '2026-12-28 12:00',
        status: 'CONFIRMED',
      },
    ];
    const splitCheck = findAvailableUnits({
      room,
      checkIn: '2026-12-25 14:00',
      checkOut: '2026-12-28 12:00',
      now,
      bookings: splitBookings,
    });
    assert.equal(splitCheck.available, false);

    const stayEval = evaluateStayAvailability({
      rooms: [room],
      bookings: splitBookings,
      checkIn: '2026-12-25 14:00',
      checkOut: '2026-12-28 12:00',
      guests: 2,
      now,
    });
    assert.equal(stayEval.isSufficientForFullStay, false);
    assert.equal(stayEval.continuousTotalUnits, 0);
  });

  it('TC32: omits suggestedCheckIn for multi-day middle conflicts and parses "sau X ... trước Y" early check-in rules', () => {
    const room = DEFAULT_ROOMS.find((r) => r.room_id === 'DL-THONG'); // 1 unit, weekday 500k
    const now = parseVnDateTime(DEFAULT_NOW_VN);

    const middleConflict = findAvailableUnits({
      room,
      checkIn: '2026-12-24 14:00',
      checkOut: '2026-12-28 12:00',
      now,
      bookings: [
        {
          booking_id: 'BK-MID',
          room_id: 'DL-THONG',
          unit_no: '1',
          check_in: '2026-12-25 14:00',
          check_out: '2026-12-27 12:00',
          status: 'CONFIRMED',
        },
      ],
    });
    assert.equal(middleConflict.available, false);
    assert.equal(middleConflict.suggestedCheckIn, undefined);

    const liveRules = [
      {
        rule_type: 'EARLY_CHECKIN',
        start_date: '',
        end_date: '',
        room_id: 'ALL',
        surcharge_type: 'PERCENT',
        value: '100',
        note: 'Check-in sớm trước 03:00 sáng: phụ thu 100% tiền phòng',
      },
      {
        rule_type: 'EARLY_CHECKIN',
        start_date: '',
        end_date: '',
        room_id: 'ALL',
        surcharge_type: 'PERCENT',
        value: '50',
        note: 'Check-in sớm từ 03:00 đến 05:00 sáng: phụ thu 50% tiền phòng',
      },
      {
        rule_type: 'EARLY_CHECKIN',
        start_date: '',
        end_date: '',
        room_id: 'ALL',
        surcharge_type: 'PERCENT',
        value: '30',
        note: 'Check-in sớm sau 05:00 sáng (đến trước 14:00): phụ thu 30% tiền phòng',
      },
    ];

    const at0800 = calculateStayPrice({
      room,
      checkIn: '2026-12-23 08:00',
      checkOut: '2026-12-24 12:00',
      guests: 2,
      pricingRules: liveRules,
    });
    assert.equal(at0800.earlyCheckInSurcharge, 150000);

    const at0500 = calculateStayPrice({
      room,
      checkIn: '2026-12-23 05:00',
      checkOut: '2026-12-24 12:00',
      guests: 2,
      pricingRules: liveRules,
    });
    assert.equal(at0500.earlyCheckInSurcharge, 250000);

    const at0200 = calculateStayPrice({
      room,
      checkIn: '2026-12-23 02:00',
      checkOut: '2026-12-24 12:00',
      guests: 2,
      pricingRules: liveRules,
    });
    assert.equal(at0200.earlyCheckInSurcharge, 500000);
  });

  it('TC33: 3-tier check on live sheet data (standard vs extra-mattress proposal vs full sold-out)', async () => {
    const liveRooms = [
      {
        room_id: 'DON-TC',
        room_name: 'Phòng Tiêu Chuẩn',
        max_guests: '2',
        total_units: '3',
        price_weekday: '450.000 ₫',
        price_weekend: '450.000 ₫',
        deposit_pct: '50',
        cleaning_buffer_hrs: '2',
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
      },
    ];
    const liveBookings = [
      { booking_id: 'DL261224-01', room_id: 'DOI-4NG', unit_no: '1', check_in: '2026-12-25 14:00', check_out: '2026-12-27 12:00', guests: '4', status: 'CONFIRMED' },
      { booking_id: 'DL261230-01', room_id: 'DON-TC', unit_no: '1', check_in: '2026-12-30 14:00:00', check_out: '2027-01-02 12:00:00', guests: '2', status: 'CONFIRMED' },
      { booking_id: 'DL261230-02', room_id: 'DON-VD', unit_no: '1', check_in: '2026-12-30 14:00:00', check_out: '2027-01-02 12:00:00', guests: '2', status: 'CONFIRMED' },
      { booking_id: 'DL261230-03', room_id: 'DOI-3NG', unit_no: '1', check_in: '2026-12-30 14:00:00', check_out: '2027-01-02 12:00:00', guests: '3', status: 'CONFIRMED' },
      { booking_id: 'DL261230-04', room_id: 'DOI-4NG', unit_no: '1', check_in: '2026-12-30 14:00:00', check_out: '2027-01-02 12:00:00', guests: '4', status: 'CONFIRMED' },
      { booking_id: 'DL261231-01', room_id: 'DON-VD', unit_no: '2', check_in: '2026-12-31 14:00:00', check_out: '2027-01-03 12:00:00', guests: '4', status: 'CONFIRMED' },
      { booking_id: 'DL270107-01', room_id: 'DON-TC', unit_no: '1', check_in: '2027-01-07 14:00:00', check_out: '2027-01-10 12:00:00', guests: '2', status: 'CONFIRMED' },
      { booking_id: 'DL270107-02', room_id: 'DON-VD', unit_no: '2', check_in: '2027-01-07 14:00:00', check_out: '2027-01-10 12:00:00', guests: '4', status: 'CONFIRMED' },
    ];
    const livePricingRules = [
      { rule_type: 'HOLIDAY', start_date: '2027-01-01', end_date: '2027-01-02', room_id: 'ALL', surcharge_type: 'PERCENT', value: '50', note: 'Phụ thu lễ cuối năm/Tết Dương lịch' },
      { rule_type: 'EXTRA_GUEST', start_date: '', end_date: '', room_id: 'ALL', surcharge_type: 'FIXED', value: '150000', note: 'Phụ thu khách phát sinh mỗi người/đêm' },
    ];
    useSandbox({ rooms: liveRooms, bookings: liveBookings, pricingRules: livePricingRules });

    // Tier A: 8 guests fits standard capacity
    const for8 = await toolCheckAvailability({
      check_in: '2027-01-01 14:00',
      check_out: '2027-01-03 12:00',
      guests: 8,
    });
    assert.equal(for8.insufficient_for_full_stay, false);
    assert.equal(Boolean(for8.requires_extra_mattress_proposal), false);
    assert.equal(for8.total_available_capacity, 8);
    assert.equal(for8.available_count, 3);

    // Tier B: 9 & 10 guests exceed standard capacity (8 on 01/01) but fit with DON-LUX extra mattress (10)
    const for9 = await toolCheckAvailability({
      check_in: '2027-01-01 14:00',
      check_out: '2027-01-03 12:00',
      guests: 9,
    });
    assert.equal(for9.insufficient_for_full_stay, false);
    assert.equal(for9.requires_extra_mattress_proposal, true);
    assert.deepEqual(for9.standard_shortage_dates, ['2027-01-01']);
    assert.equal(for9.total_standard_capacity, 8);
    assert.equal(for9.total_available_capacity, 10);

    const for10 = await toolCheckAvailability({
      check_in: '2027-01-01 14:00',
      check_out: '2027-01-03 12:00',
      guests: 10,
    });
    assert.equal(for10.insufficient_for_full_stay, false);
    assert.equal(for10.requires_extra_mattress_proposal, true);
    assert.deepEqual(for10.standard_shortage_dates, ['2027-01-01']);
    assert.equal(for10.total_standard_capacity, 8);
    assert.equal(for10.total_available_capacity, 10);
    assert.equal(for10.extra_mattress_proposal.extra_guests_needed, 2);
    assert.equal(for10.extra_mattress_proposal.total_extra_guest_surcharge, 600000);
    assert.equal(for10.extra_mattress_proposal.grand_total_price, 7350000);

    // Tier C: 11 & 12 guests exceed even max capacity with extra mattress (10 on 01/01)
    const for11 = await toolCheckAvailability({
      check_in: '2027-01-01 14:00',
      check_out: '2027-01-03 12:00',
      guests: 11,
    });
    assert.equal(for11.available_count, 0);
    assert.equal(for11.insufficient_for_full_stay, true);
    assert.equal(for11.exceeds_max_capacity, true);
    assert.deepEqual(for11.insufficient_dates, ['2027-01-01']);
    assert.deepEqual(for11.available_rooms, []);

    const for12 = await toolCheckAvailability({
      check_in: '2027-01-01 14:00',
      check_out: '2027-01-03 12:00',
      guests: 12,
    });
    assert.equal(for12.available_count, 0);
    assert.equal(for12.insufficient_for_full_stay, true);
    assert.equal(for12.exceeds_max_capacity, true);
    assert.deepEqual(for12.insufficient_dates, ['2027-01-01']);
    assert.deepEqual(for12.available_rooms, []);

    // 24/12-28/12: 20 guests -> Tier B (stdCap=18, maxCap=21), 22 guests -> Tier C
    const for20 = await toolCheckAvailability({
      check_in: '2026-12-24 14:00',
      check_out: '2026-12-28 12:00',
      guests: 20,
    });
    assert.equal(for20.insufficient_for_full_stay, false);
    assert.equal(for20.requires_extra_mattress_proposal, true);
    assert.deepEqual(for20.standard_shortage_dates, ['2026-12-25', '2026-12-26']);
    assert.equal(for20.total_standard_capacity, 18);
    assert.equal(for20.total_available_capacity, 21);

    const for22 = await toolCheckAvailability({
      check_in: '2026-12-24 14:00',
      check_out: '2026-12-28 12:00',
      guests: 22,
    });
    assert.equal(for22.available_count, 0);
    assert.equal(for22.insufficient_for_full_stay, true);
    assert.deepEqual(for22.insufficient_dates, ['2026-12-25', '2026-12-26']);
    assert.deepEqual(for22.available_rooms, []);

    // Specific single room DON-LUX for 4 guests still works directly
    const luxSingle = await toolCheckAvailability({
      check_in: '2027-01-01 14:00',
      check_out: '2027-01-03 12:00',
      guests: 4,
      room_id: 'DON-LUX',
    });
    assert.equal(luxSingle.available_count, 1);
    assert.equal(luxSingle.insufficient_for_full_stay, false);
  });

  it('TC34: matches typo "Phòng Doulbe Lớn" & category queries, and flags split-stay capacity conflicts', async () => {
    const liveRooms = [
      { room_id: 'DON-TC', room_name: 'Phòng Tiêu Chuẩn', max_guests: '2', total_units: '1', price_weekday: '450000', price_weekend: '450000', deposit_pct: '50', cleaning_buffer_hrs: '2' },
      { room_id: 'DON-VD', room_name: 'Phòng View Đồi', max_guests: '2', total_units: '1', price_weekday: '600000', price_weekend: '600000', deposit_pct: '50', cleaning_buffer_hrs: '2' },
      { room_id: 'DON-LUX', room_name: 'Phòng Luxury', max_guests: '2', total_units: '1', price_weekday: '750000', price_weekend: '750000', deposit_pct: '50', cleaning_buffer_hrs: '2' },
      { room_id: 'DOI-3NG', room_name: 'Phòng Double Nhỏ', max_guests: '4', total_units: '1', price_weekday: '700000', price_weekend: '700000', deposit_pct: '50', cleaning_buffer_hrs: '2' },
      { room_id: 'DOI-4NG', room_name: 'Phòng Doulbe Lớn', max_guests: '5', total_units: '1', price_weekday: '800000', price_weekend: '800000', deposit_pct: '50', cleaning_buffer_hrs: '2' },
    ];

    const m1 = matchTargetRooms(liveRooms, 'Phòng Double Lớn');
    assert.equal(m1.requestedRoomFallback, false);
    assert.equal(m1.matchedRooms.length, 1);
    assert.equal(m1.matchedRooms[0].room_id, 'DOI-4NG');

    const m2 = matchTargetRooms(liveRooms, 'phòng đôi lớn');
    assert.equal(m2.requestedRoomFallback, false);
    assert.equal(m2.matchedRooms[0].room_id, 'DOI-4NG');

    useSandbox({
      rooms: liveRooms,
      bookings: [
        { booking_id: 'BK-D4', room_id: 'DOI-4NG', unit_no: '1', check_in: '2026-12-25 14:00', check_out: '2026-12-27 12:00', guests: '4', status: 'CONFIRMED' },
      ],
    });

    const doubleRes = await toolCheckAvailability({
      check_in: '2026-12-24 14:00',
      check_out: '2026-12-28 12:00',
      guests: 4,
      room_id: 'Phòng Double Lớn',
    });
    assert.equal(doubleRes.requested_room_unavailable, true);
    assert.deepEqual(doubleRes.requested_room_insufficient_dates, ['2026-12-25', '2026-12-26']);

    // Split-stay conflict on rooms with NO extra mattress (DON-TC x2, DON-VD x1):
    // Night 1 free {DON-TC#2, DON-VD#1} (cap=4), Night 2 free {DON-TC#1, DON-TC#2} (cap=4)
    // Only DON-TC#2 is continuously free (continuousStandardCapacity = continuousMaxCapacity = 2 < 4)
    useSandbox({
      rooms: [
        { room_id: 'DON-TC', room_name: 'Phòng Tiêu Chuẩn', max_guests: '2', total_units: '2', price_weekday: '450000', price_weekend: '450000', deposit_pct: '50', cleaning_buffer_hrs: '2' },
        { room_id: 'DON-VD', room_name: 'Phòng View Đồi', max_guests: '2', total_units: '1', price_weekday: '600000', price_weekend: '600000', deposit_pct: '50', cleaning_buffer_hrs: '2' },
      ],
      bookings: [
        { booking_id: 'BK-S1', room_id: 'DON-TC', unit_no: '1', check_in: '2026-12-25 14:00', check_out: '2026-12-26 12:00', guests: '2', status: 'CONFIRMED' },
        { booking_id: 'BK-S2', room_id: 'DON-VD', unit_no: '1', check_in: '2026-12-26 14:00', check_out: '2026-12-27 12:00', guests: '2', status: 'CONFIRMED' },
      ],
    });

    const splitRes = await toolCheckAvailability({
      check_in: '2026-12-25 14:00',
      check_out: '2026-12-27 12:00',
      guests: 4,
    });
    assert.equal(splitRes.available_count, 0);
    assert.equal(splitRes.insufficient_for_full_stay, true);
    assert.equal(splitRes.has_split_stay_conflict, true);
    assert.deepEqual(splitRes.available_rooms, []);
  });

  it('TC35: auto-rolls past dates to next year in check_availability & create_booking_and_qr, keeps same-day intact', async () => {
    const sb = createHomestaySandbox({
      now: '2026-12-22 21:26:00',
      rooms: [
        {
          room_id: 'DON-VD',
          room_name: 'Phòng View Đồi',
          max_guests: '2',
          total_units: '2',
          price_weekday: '600.000 ₫',
          price_weekend: '600.000 ₫',
          deposit_pct: '50',
          cleaning_buffer_hrs: '2',
          video_attachment_ids: '2846287169099804',
        },
      ],
    });
    activeSandbox = sb;

    // 1. Cross-year check: 2026-12-30 -> 2026-01-02 rolls check-out to 2027-01-02
    const crossYear = normalizeFutureStayDates({
      checkIn: '2026-12-30 14:00',
      checkOut: '2026-01-02 12:00',
      now: parseVnDateTime('2026-12-22 21:26:00'),
    });
    assert.equal(crossYear.checkIn, '2026-12-30 14:00');
    assert.equal(crossYear.checkOut, '2027-01-02 12:00');
    assert.equal(crossYear.rolledForward, true);

    // 2. Same-day booking after 14:00 keeps 2026-12-22 (does NOT jump to 2027)
    const sameDay = normalizeFutureStayDates({
      checkIn: '2026-12-22 14:00',
      checkOut: '2026-12-23 12:00',
      now: parseVnDateTime('2026-12-22 21:26:00'),
    });
    assert.equal(sameDay.checkIn, '2026-12-22 14:00');
    assert.equal(sameDay.checkOut, '2026-12-23 12:00');
    assert.equal(sameDay.rolledForward, false);

    // 3. Past month/day ("2026-01-16 -> 2026-01-18") auto-rolls to 2027-01-16 -> 2027-01-18
    const avail = await toolCheckAvailability({
      check_in: '2026-01-16 14:00',
      check_out: '2026-01-18 12:00',
      guests: 2,
    });
    assert.equal(avail.error, undefined);
    assert.equal(avail.check_in, '2027-01-16 14:00');
    assert.equal(avail.check_out, '2027-01-18 12:00');
    assert.equal(avail.available_rooms[0].display_nightly_price, '600.000đ/đêm');

    const bookingRes = await toolCreateBookingAndQr({
      psid: 'psid_next_year',
      customer_name: 'Tâm Nguyễn',
      phone: '0945006413',
      room_id: 'DON-VD',
      check_in: '2026-01-16 14:00',
      check_out: '2026-01-18 12:00',
      guests: 2,
    });
    assert.equal(bookingRes.success, true);
    assert.ok(String(bookingRes.check_in).startsWith('2027-01-16'));
    assert.ok(String(bookingRes.check_out).startsWith('2027-01-18'));
    assert.equal(Number(bookingRes.nights), 2);
    assert.equal(Number(bookingRes.total_price), 1200000);
    assert.equal(Number(bookingRes.deposit_amount), 600000);
    assert.equal(bookingRes.hold_expires_at, '2026-12-22 21:56:00');
    assert.ok(bookingRes.instruction_note.includes('30 phút'));

    // 4. toolSendRoomPhotos skips carousel card when video was sent
    const photoRes = await toolSendRoomPhotos({ room_id: 'DON-VD' }, 'psid_next_year');
    assert.equal(photoRes.sent_videos, 1);
    assert.equal(photoRes.sent_card, false);
    assert.ok(photoRes.instruction_note.includes('tham khảo thêm phòng nào nữa không'));
  });

  it('TC36: suppresses redundant greeting for short follow-up text right after receipt image', async () => {
    const sb = createHomestaySandbox({ now: '2026-12-22 21:26:00' });
    activeSandbox = sb;
    setMessageDebounceMs(0);
    setReceiptClassifier(async () => ({ isReceipt: true, reason: 'mock_receipt' }));
    try {
      const psid = 'psid_receipt_followup';
      await handleIncomingCustomerMessage({
        psid,
        text: '',
        attachments: [{ type: 'image', payload: { url: 'mock://receipt.png' } }],
      });
      advanceMockTime(2000);
      await handleIncomingCustomerMessage({
        psid,
        text: 'mình gửi nhé',
      });

      const texts = sb.getMessengerTexts(psid);
      assert.equal(texts.length, 1);
      assert.ok(texts[0].includes('chuyển quản lý kiểm tra'));
    } finally {
      resetReceiptClassifier();
    }
  });

  it('TC37: gallery media item CANH-QUAN is excluded from availability/bookings and sends gallery images safely', async () => {
    const sb = createHomestaySandbox({
      now: '2026-12-22 21:26:00',
      rooms: [
        {
          room_id: 'DON-TC',
          room_name: 'Phòng Tiêu Chuẩn',
          max_guests: '2',
          total_units: '2',
          price_weekday: '450.000 ₫',
          price_weekend: '450.000 ₫',
          deposit_pct: '50',
          cleaning_buffer_hrs: '2',
          video_attachment_ids: '123456',
        },
        {
          room_id: 'CANH-QUAN',
          room_name: 'Cảnh quan & Sân thượng',
          max_guests: '0',
          total_units: '0',
          price_weekday: '0',
          price_weekend: '0',
          deposit_pct: '0',
          cleaning_buffer_hrs: '0',
          image_attachment_ids: '111222333,444555666',
        },
      ],
    });
    activeSandbox = sb;

    // 1. Excluded from availability & capacity
    const avail = await toolCheckAvailability({
      check_in: '2026-12-24 14:00',
      check_out: '2026-12-25 12:00',
      guests: 2,
    });
    assert.equal(avail.available_count, 1);
    assert.equal(avail.total_available_capacity, 4);
    assert.ok(!avail.available_rooms.some((r) => r.room_id === 'CANH-QUAN'));
    assert.ok(!(avail.unavailable_rooms || []).some((r) => r.room_id === 'CANH-QUAN'));

    // 2. Rejected from booking
    const bookRes = await toolCreateBookingAndQr({
      psid: 'psid_gallery_book',
      customer_name: 'Nguyen Van A',
      phone: '0901234567',
      room_id: 'CANH-QUAN',
      check_in: '2026-12-24 14:00',
      check_out: '2026-12-25 12:00',
      guests: 2,
    });
    assert.equal(bookRes.success, false);
    assert.equal(bookRes.reason, 'ROOM_NOT_BOOKABLE');

    // 3. Sends 2 images for CANH-QUAN and SAN-THUONG fallback (no carousel card)
    const galRes = await toolSendRoomPhotos({ room_id: 'CANH-QUAN' }, 'psid_gallery_1');
    assert.equal(galRes.success, true);
    assert.equal(galRes.is_gallery, true);
    assert.equal(galRes.sent_attachments, 2);
    assert.equal(galRes.sent_card, false);
    assert.ok(galRes.instruction_note.includes('CANH-QUAN'));

    const aliasRes = await toolSendRoomPhotos({ room_id: 'SAN-THUONG' }, 'psid_gallery_2');
    assert.equal(aliasRes.success, true);
    assert.equal(aliasRes.is_gallery, true);
    assert.equal(aliasRes.room_id, 'CANH-QUAN');
    assert.equal(aliasRes.sent_attachments, 2);
    assert.equal(aliasRes.sent_card, false);

    // 4. When CANH-QUAN has no media yet, returns no_media_yet without sending a booking card
    const sbEmpty = createHomestaySandbox({
      now: '2026-12-22 21:26:00',
      rooms: [
        {
          room_id: 'DON-TC',
          room_name: 'Phòng Tiêu Chuẩn',
          max_guests: '2',
          total_units: '1',
          price_weekday: '450.000 ₫',
          price_weekend: '450.000 ₫',
          deposit_pct: '50',
          cleaning_buffer_hrs: '2',
        },
        {
          room_id: 'CANH-QUAN',
          room_name: 'Cảnh quan & Sân thượng',
          max_guests: '0',
          total_units: '0',
          price_weekday: '0',
          price_weekend: '0',
          deposit_pct: '0',
          cleaning_buffer_hrs: '0',
        },
      ],
    });
    activeSandbox = sbEmpty;
    const emptyRes = await toolSendRoomPhotos({ room_id: 'CANH-QUAN' }, 'psid_gallery_empty');
    assert.equal(emptyRes.success, false);
    assert.equal(emptyRes.is_gallery, true);
    assert.equal(emptyRes.no_media_yet, true);
    assert.equal(emptyRes.sent_card, false);
    assert.equal(sbEmpty.getMessengerTexts('psid_gallery_empty').length, 0);
  });

  it('TC38: hydrates 24h thread history after cold start, resolves reply_to quote, and tracks human Page echoes', async () => {
    const sb = createHomestaySandbox({ now: '2026-12-23 11:36:00' });
    activeSandbox = sb;
    clearConversationState();
    clearBotSentMessageIds();
    clearProcessedMessageMidsCache();
    setMessageDebounceMs(0);
    setReceiptClassifier(async () => ({ isReceipt: true, reason: 'mock_receipt' }));

    const psid = '3382112261823573';
    const quotedCalls = [];

    setMessengerHistoryFetcher(async (req) => {
      if (req.type === 'quoted') {
        quotedCalls.push(req.mid);
        if (req.mid === 'm_orig_26_27') {
          return 'Cho mình hỏi còn phòng 2ng ngày 26,27/12 ko ạ';
        }
        return null;
      }
      if (req.type === 'thread') {
        return {
          ownerId: '101759054678553',
          messages: [
            {
              id: 'm_old_2024',
              created_time: '2024-05-30T15:34:07+0000',
              from: { id: psid },
              message: 'Tin nhắn cũ năm 2024 không được nạp',
            },
            {
              id: 'm_orig_26_27',
              created_time: '2026-12-23T04:16:10+0000',
              from: { id: psid },
              message: 'Cho mình hỏi còn phòng 2ng ngày 26,27/12 ko ạ',
            },
            {
              id: 'm_instant_reply',
              created_time: '2026-12-23T04:16:13+0000',
              from: { id: '101759054678553' },
              message: 'Cảm ơn bạn đã liên hệ Soda House, Chúng tôi sẽ trả lời bạn sớm nhất.',
            },
            {
              id: 'm_bot_reply',
              created_time: '2026-12-23T04:19:59+0000',
              from: { id: '101759054678553' },
              message: 'Dạ ngày 26-28/12 bên em còn phòng cho 2 người ạ',
            },
            {
              id: 'm_crm_tag',
              created_time: '2026-12-23T04:20:00+0000',
              from: { id: '101759054678553' },
              message: 'Đã thêm nhãn tự động: Đã đặt giai đoạn của khách hàng tiềm năng thành Tiếp nhận.',
            },
            {
              id: 'm_current_incoming',
              created_time: '2026-12-23T04:35:53+0000',
              from: { id: psid },
              message: 'Nãy mình hỏi ngày này á',
            },
          ],
        };
      }
      return null;
    });

    try {
      // 1. Cold-start hydration drops 2024, noise, and excluded current mid
      await ensureConversationHistoryHydrated(psid, { excludeMids: ['m_current_incoming'] });
      const hydrated = getConversationHistorySnapshot(psid);
      assert.equal(hydrated.length, 2);
      assert.equal(hydrated[0].role, 'user');
      assert.equal(hydrated[0].parts[0].text, 'Cho mình hỏi còn phòng 2ng ngày 26,27/12 ko ạ');
      assert.equal(hydrated[1].role, 'model');
      assert.equal(hydrated[1].parts[0].text, 'Dạ ngày 26-28/12 bên em còn phòng cho 2 người ạ');

      // 2. Human Page admin echo is recorded; bot echo & Instant Reply noise are ignored
      markBotSentMessageId('m_bot_own_echo');
      await processMessengerWebhook({
        object: 'page',
        entry: [
          {
            id: '101759054678553',
            messaging: [
              {
                sender: { id: '101759054678553' },
                recipient: { id: psid },
                message: { is_echo: true, mid: 'm_bot_own_echo', text: 'Tin của chính bot' },
              },
              {
                sender: { id: '101759054678553' },
                recipient: { id: psid },
                message: {
                  is_echo: true,
                  mid: 'm_noise_echo',
                  text: 'Việt Ân đã chỉ định cuộc trò chuyện này cho Việt Ân.',
                },
              },
              {
                sender: { id: '101759054678553' },
                recipient: { id: psid },
                message: {
                  is_echo: true,
                  mid: 'm_admin_confirm',
                  text: 'Dạ em chôt mình ngày 26-28 nhen',
                },
              },
            ],
          },
        ],
      });

      const afterEcho = getConversationHistorySnapshot(psid);
      const modelTexts = afterEcho.filter((e) => e.role === 'model').map((e) => e.parts[0].text).join('\n');
      assert.ok(modelTexts.includes('[Nhân viên lễ tân Page nhắn]: Dạ em chôt mình ngày 26-28 nhen'));
      assert.ok(!modelTexts.includes('Tin của chính bot'));
      assert.ok(!modelTexts.includes('đã chỉ định'));
      // Human admin echo pauses the bot for 45 minutes; advance past pause window to test reply_to quote
      assert.equal(await isBotPausedForCustomer(psid), true);
      advanceMockTime(46 * 60 * 1000);
      assert.equal(await isBotPausedForCustomer(psid), false);

      // 3. reply_to.mid quoted message is fetched and prepended to the customer turn
      await processMessengerWebhook({
        object: 'page',
        entry: [
          {
            id: '101759054678553',
            messaging: [
              {
                sender: { id: psid },
                recipient: { id: '101759054678553' },
                message: {
                  mid: 'm_reply_msg',
                  text: 'Nãy mình hỏi ngày này á',
                  reply_to: { mid: 'm_orig_26_27' },
                  attachments: [{ type: 'image', payload: { url: 'mock://receipt.png' } }],
                },
              },
            ],
          },
        ],
      });

      assert.deepEqual(quotedCalls, ['m_orig_26_27']);
      const afterReply = getConversationHistorySnapshot(psid);
      const lastUser = [...afterReply].reverse().find((e) => e.role === 'user');
      assert.ok(lastUser.parts[0].text.includes('Cho mình hỏi còn phòng 2ng ngày 26,27/12 ko ạ'));
      assert.ok(lastUser.parts[0].text.includes('Nãy mình hỏi ngày này á'));
    } finally {
      resetMessengerHistoryFetcher();
      resetReceiptClassifier();
      clearBotSentMessageIds();
      clearProcessedMessageMidsCache();
      clearConversationState();
    }
  });

  it('TC39: sanitizes Markdown, splits ||SPLIT|| into max 2 bubbles with sequential typing_on, and enforces debounce cap', async () => {
    // 1. Clean text sanitizer
    const dirty = '### Tiêu đề\nDạ **Phòng View Đồi** có giá `600.000đ/đêm` *thoáng lắm*\n* Có thang máy\n* 2*3 khách';
    const clean = sanitizeMessengerText(dirty);
    assert.ok(!clean.includes('###'));
    assert.ok(!clean.includes('**'));
    assert.ok(!clean.includes('`'));
    assert.ok(!clean.includes('*thoáng'));
    assert.ok(clean.includes('- Có thang máy'));
    assert.ok(clean.includes('2*3 khách'));
    assert.ok(clean.includes('Phòng View Đồi'));

    // 2. Split max 2 bubbles & drop empty segments
    const bubbles = splitMessengerBubbles('Bong bóng 1||SPLIT|| ||SPLIT||Bong bóng 2||SPLIT||Bong bóng 3');
    assert.equal(bubbles.length, 2);
    assert.equal(bubbles[0], 'Bong bóng 1');
    assert.equal(bubbles[1], 'Bong bóng 2\n\nBong bóng 3');

    // 3. Typing delay bounds (700ms - 2000ms)
    assert.equal(computeTypingDelayMs('hi'), 700);
    assert.equal(computeTypingDelayMs('a'.repeat(50)), 900);
    assert.equal(computeTypingDelayMs('a'.repeat(500)), 2000);

    // 4. Sequential typing_on -> text -> typing_on -> text ordering
    const sb = createHomestaySandbox({ now: DEFAULT_NOW_VN });
    activeSandbox = sb;
    setTypingSimulationEnabled(false);
    try {
      await sendNaturalMessengerReply('psid_nat', 'Chào mình nha||SPLIT||**Giá phòng** 600k/đêm');
      const seq = sb.messengerLog.map((e) =>
        e.payload?.sender_action ? `action:${e.payload.sender_action}` : `text:${e.payload?.message?.text}`
      );
      assert.deepEqual(seq, [
        'action:typing_on',
        'text:Chào mình nha',
        'action:typing_on',
        'text:Giá phòng 600k/đêm',
      ]);

      // 5. Debounce sliding window + max cap + immediate receipt flush
      clearConversationState();
      setMessageDebounceMs(80);
      setMaxMessageDebounceMs(160);
      setReceiptClassifier(async () => ({ isReceipt: true, reason: 'mock_receipt' }));

      const start = Date.now();
      const p1 = handleIncomingCustomerMessage({
        psid: 'psid_deb',
        text: 'Shop ơi',
      });
      await new Promise((r) => setTimeout(r, 30));
      const p2 = handleIncomingCustomerMessage({
        psid: 'psid_deb',
        text: 'đây là bill nha',
        attachments: [{ type: 'image', payload: { url: 'mock://receipt.png' } }],
      });
      await Promise.all([p1, p2]);
      const elapsed = Date.now() - start;
      assert.ok(elapsed < 400, `Expected merged attachment flush < 400ms, got ${elapsed}ms`);
      assert.equal(sb.getMessengerTexts('psid_deb').length, 1);
      assert.ok(sb.getMessengerTexts('psid_deb')[0].includes('chuyển quản lý kiểm tra'));

      // 6. Pure immediate postback flushes immediately without waiting full debounce
      const pImm = handleIncomingCustomerMessage({
        psid: 'psid_imm',
        text: 'gửi bill',
        attachments: [{ type: 'image', payload: { url: 'mock://receipt.png' } }],
        immediate: true,
      });
      await pImm;
      assert.equal(sb.getMessengerTexts('psid_imm').length, 1);
    } finally {
      setTypingSimulationEnabled(true);
      resetReceiptClassifier();
      resetMessageDebounceMs();
    }
  });

  it('TC40: hides double rooms when quoting 1-2 guests if single rooms remain, normalizes Doulbe typo', async () => {
    const realRooms = [
      { room_id: 'DON-TC', room_name: 'Phòng Tiêu Chuẩn', max_guests: '2', total_units: '1', price_weekday: '450.000 ₫', price_weekend: '450.000 ₫', deposit_pct: '50', cleaning_buffer_hrs: '2' },
      { room_id: 'DON-VD', room_name: 'Phòng View Đồi', max_guests: '2', total_units: '1', price_weekday: '600.000 ₫', price_weekend: '600.000 ₫', deposit_pct: '50', cleaning_buffer_hrs: '2' },
      { room_id: 'DON-LUX', room_name: 'Phòng Luxury', max_guests: '2', total_units: '1', price_weekday: '750.000 ₫', price_weekend: '750.000 ₫', deposit_pct: '50', cleaning_buffer_hrs: '2' },
      { room_id: 'DOI-3NG', room_name: 'Phòng Double Nhỏ', max_guests: '4', total_units: '1', price_weekday: '700.000 ₫', price_weekend: '700.000 ₫', deposit_pct: '50', cleaning_buffer_hrs: '2' },
      { room_id: 'DOI-4NG', room_name: 'Phòng Doulbe Lớn', max_guests: '5', total_units: '1', price_weekday: '800.000 ₫', price_weekend: '800.000 ₫', deposit_pct: '50', cleaning_buffer_hrs: '2' },
    ];

    // 1. guests=2 with single rooms available -> rooms_to_quote only has 3 single rooms
    let sb = createHomestaySandbox({ now: DEFAULT_NOW_VN, rooms: realRooms });
    activeSandbox = sb;
    const res2 = await toolCheckAvailability({
      check_in: '2026-12-25 14:00',
      check_out: '2026-12-27 12:00',
      guests: 2,
    });
    assert.deepEqual(
      res2.rooms_to_quote.map((r) => r.room_id),
      ['DON-TC', 'DON-VD', 'DON-LUX']
    );
    assert.equal(res2.only_double_rooms_left_for_small_group, false);
    // Typo normalized in public room_name
    const doi4 = res2.available_rooms.find((r) => r.room_id === 'DOI-4NG');
    assert.equal(doi4.room_name, 'Phòng Double Lớn');

    // 2. guests=3 -> includes both single and double rooms
    const res3 = await toolCheckAvailability({
      check_in: '2026-12-25 14:00',
      check_out: '2026-12-27 12:00',
      guests: 3,
    });
    assert.ok(res3.rooms_to_quote.some((r) => r.room_id === 'DOI-3NG'));
    assert.ok(res3.rooms_to_quote.some((r) => r.room_id === 'DOI-4NG'));

    // 3. guests=2 when ALL single rooms are sold out -> falls back to double rooms
    sb = createHomestaySandbox({
      now: DEFAULT_NOW_VN,
      rooms: realRooms,
      bookings: ['DON-TC', 'DON-VD', 'DON-LUX'].map((rid, idx) => ({
        booking_id: `DL261225-S${idx}`,
        room_id: rid,
        unit_no: '1',
        check_in: '2026-12-25 14:00:00',
        check_out: '2026-12-27 12:00:00',
        guests: '2',
        status: 'CONFIRMED',
      })),
    });
    activeSandbox = sb;
    const res2Fallback = await toolCheckAvailability({
      check_in: '2026-12-25 14:00',
      check_out: '2026-12-27 12:00',
      guests: 2,
    });
    assert.equal(res2Fallback.only_double_rooms_left_for_small_group, true);
    assert.deepEqual(
      res2Fallback.rooms_to_quote.map((r) => r.room_id),
      ['DOI-3NG', 'DOI-4NG']
    );
  });

  it('TC41: detectReplyViolations catches spatial conflation, unsolicited transport, AI phrases, and triggers single rewrite', async () => {
    const badUser = 'Cuối tháng 12 chị lên chạy giải trail Cầu Đất dịp Festival Hoa, hỏi phòng đôi cho 3 chị em nhé';
    const badDraft =
      'Đoạn đường lên Cầu Đất bên em ô tô 4-7 chỗ vào tới cửa homestay luôn, nếu chị cần thuê xe máy đi lại cứ báo! **Phòng khả dụng**? Ngày đi? Mấy người? Cho xin SĐT?';
    const violations = detectReplyViolations(badUser, badDraft);
    const codes = new Set(violations.map((v) => v.code));
    assert.ok(codes.has('MARKDOWN_OR_NUMBERED_LIST'));
    assert.ok(codes.has('BANNED_AI_PHRASE'));
    assert.ok(codes.has('SPATIAL_CONFLATION'));
    assert.ok(codes.has('UNSOLICITED_CAR_MENTION'));
    assert.ok(codes.has('UNSOLICITED_MOTORBIKE_MENTION'));
    assert.ok(codes.has('MIXED_TRANSPORT_CLAUSE'));
    assert.ok(codes.has('TOO_MANY_QUESTIONS'));

    let rewriteCalls = 0;
    const polished = await verifyAndPolishReply(
      badUser,
      badDraft,
      {},
      async () => {
        rewriteCalls += 1;
        return 'Dạ dịp đó bên em còn Phòng Double Nhỏ 700.000đ/đêm ạ. Chị cần tụi em hỗ trợ mở cổng sớm ngày chạy thì dặn em nhé!';
      }
    );
    assert.equal(rewriteCalls, 1);
    assert.equal(polished.rewritten, true);
    assert.ok(!polished.text.includes('ô tô'));
    assert.ok(!polished.text.includes('thuê xe máy'));

    // Clean draft skips rewrite (0 calls)
    const cleanRes = await verifyAndPolishReply(
      'Xe 7 chỗ nhà anh vào hẻm được không?',
      'Dạ hẻm 17 Nam Hồ rộng rãi, xe 7 chỗ chạy thẳng tới tận cửa nhà em luôn ạ.',
      {},
      async () => {
        rewriteCalls += 1;
        return 'should not run';
      }
    );
    assert.equal(rewriteCalls, 1);
    assert.equal(cleanRes.rewritten, false);
    assert.equal(cleanRes.violations.length, 0);
  });

  it('TC42: delays deposit confirmation 1 min, handles early/late receipt images logically, and cancels if voided', async () => {
    setMessageDebounceMs(0);
    setReceiptClassifier(async () => ({ isReceipt: true, reason: 'mock_receipt' }));
    try {
      // 1) Luồng Trâm Lacii: SePay khớp lúc T=0s -> gửi ảnh bill lúc T=20s -> tin xác nhận gửi lúc T=60s
      const sb1 = useSandbox({
        bookings: [
          {
            booking_id: 'DL261223-LE',
            created_at: '2026-12-22 08:55:00',
            psid: 'psid_tram',
            customer_name: 'Tram Lacii',
            phone: '0778928926',
            room_id: 'DL-MAY',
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
      });

      await processSepayWebhook({
        id: 99042,
        gateway: 'MBBank',
        transferType: 'in',
        transferAmount: 600000,
        transferContent: 'Tram 0778928926',
      });
      assert.equal(sb1.getTabObjects('BOOKINGS')[0].status, 'CONFIRMED');
      assert.equal(sb1.getMessengerTexts('psid_tram').length, 0);

      // T = 20s: khách gửi ảnh bill + câu rời "Chị gửi nha em"
      sb1.advanceTime(20 * 1000);
      await handleIncomingCustomerMessage({
        psid: 'psid_tram',
        attachments: [{ type: 'image', payload: { url: 'https://scontent.fbcdn.net/receipt-tram.jpg' } }],
      });
      await handleIncomingCustomerMessage({
        psid: 'psid_tram',
        text: 'Chị gửi nha em',
      });

      const msgsAt20s = sb1.getMessengerTexts('psid_tram');
      assert.equal(msgsAt20s.length, 1);
      assert.ok(msgsAt20s[0].includes('nhận được ảnh bill'));
      const receiptTg1 = sb1.telegramLog.find((m) =>
        String(m.payload?.caption || '').includes('Đơn đã khớp cọc')
      );
      assert.ok(receiptTg1);
      assert.equal(receiptTg1.payload?.reply_markup, undefined);

      // T = 60s: tin xác nhận cọc được gửi tiếp nối đúng thứ tự
      sb1.advanceTime(40 * 1000);
      await flushDueDepositConfirmations();
      const msgsAt60s = sb1.getMessengerTexts('psid_tram');
      assert.equal(msgsAt60s.length, 2);
      assert.ok(msgsAt60s[1].includes('DL261223-LE'));
      assert.ok(msgsAt60s[1].includes('giữ phòng thành công'));
      sb1.teardown();

      // 2) Khách gửi ảnh bill sát giây thứ 55 -> dời ít nhất 15s sau câu nhận ảnh bill
      const sbBump = useSandbox({
        bookings: [
          {
            booking_id: 'DL261223-BP',
            created_at: '2026-12-22 08:55:00',
            psid: 'psid_bump',
            customer_name: 'Minh Anh',
            phone: '0908887776',
            room_id: 'DL-THONG',
            unit_no: '1',
            check_in: '2026-12-26 14:00:00',
            check_out: '2026-12-27 12:00:00',
            guests: '2',
            total_amount: '500000',
            deposit_amount: '250000',
            status: 'HOLD',
            hold_expires_at: '2026-12-22 09:25:00',
            note: '',
          },
        ],
      });
      await processSepayWebhook({
        id: 99043,
        gateway: 'MBBank',
        transferType: 'in',
        transferAmount: 250000,
        transferContent: 'DL261223-BP',
      });
      sbBump.advanceTime(55 * 1000);
      await handleIncomingCustomerMessage({
        psid: 'psid_bump',
        attachments: [{ type: 'image', payload: { url: 'https://scontent.fbcdn.net/receipt-bp.jpg' } }],
      });
      sbBump.advanceTime(5 * 1000); // T = 60s, mới cách ảnh bill 5s
      await flushDueDepositConfirmations();
      assert.equal(sbBump.getMessengerTexts('psid_bump').length, 1);
      sbBump.advanceTime(10 * 1000); // T = 70s, đủ 15s sau ảnh bill
      await flushDueDepositConfirmations();
      assert.equal(sbBump.getMessengerTexts('psid_bump').length, 2);
      sbBump.teardown();

      // 3) Khách gửi ảnh bill trễ hơn 1 phút (sau khi đã gửi tin xác nhận cọc)
      const sb2 = useSandbox({
        bookings: [
          {
            booking_id: 'DL261223-LT',
            created_at: '2026-12-22 08:55:00',
            psid: 'psid_late_bill',
            customer_name: 'Lan Chi',
            phone: '0911222333',
            room_id: 'DL-THONG',
            unit_no: '1',
            check_in: '2026-12-26 14:00:00',
            check_out: '2026-12-27 12:00:00',
            guests: '2',
            total_amount: '500000',
            deposit_amount: '250000',
            status: 'HOLD',
            hold_expires_at: '2026-12-22 09:25:00',
            note: '',
          },
        ],
      });
      await processSepayWebhook({
        id: 99044,
        gateway: 'MBBank',
        transferType: 'in',
        transferAmount: 250000,
        transferContent: 'DL261223-LT',
      });
      sb2.advanceTime(60 * 1000);
      await flushDueDepositConfirmations();
      assert.equal(sb2.getMessengerTexts('psid_late_bill').length, 1);

      sb2.advanceTime(30 * 1000);
      await handleIncomingCustomerMessage({
        psid: 'psid_late_bill',
        attachments: [{ type: 'image', payload: { url: 'https://scontent.fbcdn.net/receipt-lt.jpg' } }],
      });
      const lateMsgs = sb2.getMessengerTexts('psid_late_bill');
      assert.equal(lateMsgs.length, 2);
      assert.ok(lateMsgs[1].includes('DL261223-LT'));
      assert.ok(lateMsgs[1].includes('đã nhận đủ'));
      assert.ok(!lateMsgs[1].includes('chuyển quản lý kiểm tra'));
      sb2.teardown();

      // 4) Hủy đơn trong thời gian chờ 1 phút -> không gửi tin giữ phòng thành công
      const sb3 = useSandbox({
        bookings: [
          {
            booking_id: 'DL261223-CN',
            psid: 'psid_cancel_1m',
            customer_name: 'Tuan',
            phone: '0905556667',
            room_id: 'DL-THONG',
            unit_no: '1',
            check_in: '2026-12-26 14:00:00',
            check_out: '2026-12-27 12:00:00',
            guests: '2',
            total_amount: '500000',
            deposit_amount: '250000',
            status: 'HOLD',
            hold_expires_at: '2026-12-22 09:25:00',
            note: '',
          },
        ],
      });
      await processTelegramUpdate({
        callback_query: {
          id: 'cq_c1',
          data: 'confirm:DL261223-CN',
          from: { id: 1, first_name: 'An' },
          message: { chat: { id: -5307366345 }, message_id: 21, text: 'Don moi' },
        },
      });
      sb3.advanceTime(20 * 1000);
      await processTelegramUpdate({
        callback_query: {
          id: 'cq_c2',
          data: 'cancel:DL261223-CN',
          from: { id: 1, first_name: 'An' },
          message: { chat: { id: -5307366345 }, message_id: 21, text: 'Don moi' },
        },
      });
      sb3.advanceTime(60 * 1000);
      await flushDueDepositConfirmations();
      const cancelMsgs = sb3.getMessengerTexts('psid_cancel_1m');
      assert.equal(cancelMsgs.length, 1);
      assert.ok(cancelMsgs[0].includes('đã được hủy'));
      assert.ok(!cancelMsgs.some((t) => t.includes('giữ phòng thành công')));
      sb3.teardown();
    } finally {
      resetReceiptClassifier();
      resetMessageDebounceMs();
    }
  });

  it('TC43: enforces accurate double room capacities (DOI-4NG=5, DOI-3NG=4/5) and catches WRONG_DOUBLE_ROOM_CAPACITY', async () => {
    assert.ok(ROOM_MATTRESS_POLICIES['DOI-4NG'].policy_note.includes('5 người lớn'));
    assert.ok(ROOM_MATTRESS_POLICIES['DOI-4NG'].policy_note.includes('3m6'));
    assert.ok(ROOM_MATTRESS_POLICIES['DOI-3NG'].policy_note.includes('4 người lớn'));
    assert.ok(ROOM_MATTRESS_POLICIES['DOI-3NG'].policy_note.includes('5 người lớn'));

    useSandbox({
      rooms: [
        {
          room_id: 'DOI-3NG',
          room_name: 'Phòng Double Nhỏ',
          max_guests: '4',
          total_units: '1',
          price_weekday: '700.000 ₫',
          price_weekend: '700.000 ₫',
          deposit_pct: '50',
          cleaning_buffer_hrs: '2',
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
          description: '2 nệm 1m8 ghép thành nệm 3m6',
        },
      ],
    });

    const avail = await toolCheckAvailability({
      check_in: '2027-01-08 14:00',
      check_out: '2027-01-10 12:00',
      guests: 4,
    });
    assert.equal(avail.available_count, 2);
    const small = avail.available_rooms.find((r) => r.room_id === 'DOI-3NG');
    const large = avail.available_rooms.find((r) => r.room_id === 'DOI-4NG');
    assert.equal(small.max_guests, 4);
    assert.equal(small.max_guests_with_extra_mattress, 5);
    assert.ok(small.description.includes('2m4'));
    assert.equal(large.max_guests, 5);
    assert.equal(large.max_guests_with_extra_mattress, 5);
    assert.equal(large.room_name, 'Phòng Double Lớn');
    assert.ok(large.description.includes('3m6'));

    const badDraft =
      'Dạ Phòng Double Nhỏ ở tối đa 5 người, còn Phòng Double Lớn thì không lót thêm nệm nên ở chuẩn 2 người lớn ạ.';
    const violations = detectReplyViolations('Phòng Double ngủ được tối đa mấy người?', badDraft);
    assert.ok(violations.some((v) => v.code === 'WRONG_DOUBLE_ROOM_CAPACITY'));

    let rewrites = 0;
    const polished = await verifyAndPolishReply(
      'Phòng Double ngủ được tối đa mấy người?',
      badDraft,
      {},
      async () => {
        rewrites += 1;
        return 'Dạ Phòng Double Nhỏ (nệm 2m4) chuẩn 4 người lớn, lót thêm nệm ở tối đa 5 người lớn ạ. Còn Phòng Double Lớn (nệm 3m6) chuẩn và tối đa 5 người lớn, không cần lót thêm nệm nha.';
      }
    );
    assert.equal(rewrites, 1);
    assert.equal(polished.rewritten, true);
    assert.ok(polished.text.includes('5 người lớn'));
  });

  it('TC44: toolSendRoomPhotos sends ALL bookable rooms or multiple room_ids sequentially with room labels before each group', async () => {
    const sb = useSandbox({
      rooms: [
        {
          room_id: 'DON-VD',
          room_name: 'Phòng View Đồi',
          max_guests: '2',
          total_units: '3',
          price_weekday: '600.000 ₫',
          price_weekend: '600.000 ₫',
          deposit_pct: '50',
          cleaning_buffer_hrs: '2',
          image_attachment_ids: '101,102,103,104',
          video_attachment_ids: '901',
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
          image_attachment_ids: '201,202',
          video_attachment_ids: '902',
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
          image_attachment_ids: '301,302',
          video_attachment_ids: '903',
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
          image_attachment_ids: '999',
        },
      ],
    });

    // 1. room_id: "ALL" skips CANH-QUAN, sends label BEFORE every room's images & video
    const allRes = await toolSendRoomPhotos({ room_id: 'ALL' }, 'psid_all_photos');
    assert.equal(allRes.success, true);
    assert.equal(allRes.sent_all_rooms, true);
    assert.equal(allRes.rooms_sent.length, 3);
    assert.equal(allRes.sent_attachments, 8);
    assert.equal(allRes.sent_videos, 3);
    assert.ok(allRes.instruction_note.includes('TUYỆT ĐỐI KHÔNG hỏi "có muốn tham khảo thêm phòng nào nữa không"'));

    const seq = sb.messengerLog
      .filter((e) => e.type === 'api' && e.payload?.recipient?.id === 'psid_all_photos')
      .map((e) => {
        const msg = e.payload?.message || {};
        if (msg.text) return { kind: 'text', value: msg.text };
        if (msg.attachment) {
          return { kind: msg.attachment.type, value: msg.attachment.payload?.attachment_id };
        }
        return { kind: 'other' };
      });

    // Verify exact room-by-room grouping with caption immediately preceding media
    assert.equal(seq[0].kind, 'text');
    assert.equal(seq[0].value, 'Phòng View Đồi (600.000đ/đêm - chuẩn 2 khách):');
    assert.deepEqual(seq.slice(1, 5).map((x) => x.value).sort(), ['101', '102', '103', '104']);
    assert.equal(seq[5].kind, 'video');
    assert.equal(seq[5].value, '901');

    assert.equal(seq[6].kind, 'text');
    assert.equal(
      seq[6].value,
      'Phòng Luxury (750.000đ/đêm - chuẩn 2 khách, lót thêm nệm tối đa 4 người lớn):'
    );
    assert.deepEqual(seq.slice(7, 9).map((x) => x.value).sort(), ['201', '202']);
    assert.equal(seq[9].kind, 'video');
    assert.equal(seq[9].value, '902');

    assert.equal(seq[10].kind, 'text');
    assert.equal(seq[10].value, 'Phòng Double Lớn (800.000đ/đêm - chuẩn 5 khách):');
    assert.deepEqual(seq.slice(11, 13).map((x) => x.value).sort(), ['301', '302']);
    assert.equal(seq[13].kind, 'video');
    assert.equal(seq[13].value, '903');
    assert.equal(seq.length, 14);

    // 2. room_ids array sends selected rooms with labels
    const multiRes = await toolSendRoomPhotos(
      { room_ids: ['DON-VD', 'DOI-4NG', 'DON-VD'] },
      'psid_multi_photos'
    );
    assert.equal(multiRes.success, true);
    assert.equal(multiRes.sent_all_rooms, false);
    assert.equal(multiRes.rooms_sent.length, 2);
    assert.equal(multiRes.sent_attachments, 6);
    assert.equal(multiRes.sent_videos, 2);
    const multiTexts = sb.getMessengerTexts('psid_multi_photos');
    assert.deepEqual(multiTexts, [
      'Phòng View Đồi (600.000đ/đêm - chuẩn 2 khách):',
      'Phòng Double Lớn (800.000đ/đêm - chuẩn 5 khách):',
    ]);

    // 3. Exact single room ID sends ONLY that room
    const singleRes = await toolSendRoomPhotos({ room_id: 'DON-VD' }, 'psid_single_vd');
    assert.equal(singleRes.success, true);
    assert.equal(singleRes.room_id, 'DON-VD');
    assert.equal(singleRes.sent_attachments, 4);
    assert.equal(singleRes.sent_videos, 1);
    assert.deepEqual(sb.getMessengerTexts('psid_single_vd'), [
      'Phòng View Đồi (600.000đ/đêm - chuẩn 2 khách):',
    ]);

    // 4. Vietnamese alias "Phòng Đôi Lớn" resolves strictly to DOI-4NG only
    const aliasSingleRes = await toolSendRoomPhotos(
      { room_id: 'Phòng Đôi Lớn' },
      'psid_single_doi_lon'
    );
    assert.equal(aliasSingleRes.success, true);
    assert.equal(aliasSingleRes.room_id, 'DOI-4NG');
    assert.equal(aliasSingleRes.sent_attachments, 2);
    assert.equal(aliasSingleRes.sent_videos, 1);
    assert.deepEqual(sb.getMessengerTexts('psid_single_doi_lon'), [
      'Phòng Double Lớn (800.000đ/đêm - chuẩn 5 khách):',
    ]);
  });

  it('TC45: catches repeated questions, robotic farewells, verbose courtesy replies, and suppresses duplicate courtesy acks', async () => {
    useSandbox();
    setMessageDebounceMs(0);

    // 1. Repeated follow-up question from recentModelReplies
    const vRepeat = detectReplyViolations(
      'Cho mình xin ảnh phòng view đồi',
      'Dạ em gửi video thực tế ạ. Mình có muốn tham khảo thêm phòng nào nữa không ạ?',
      {
        recentModelReplies: [
          'Dạ em gửi video Phòng Double Nhỏ ạ. Mình có muốn tham khảo thêm hình ảnh phòng nào khác không ạ?',
        ],
      }
    );
    assert.ok(vRepeat.some((v) => v.code === 'REPEATED_QUESTION_OR_FILLER'));

    // 2. Banned robotic farewell phrases + verbose courtesy ack
    const vFarewell = detectReplyViolations(
      'Cảm ơn nhé',
      'Dạ em không có chi ạ. Mình cần hỗ trợ thêm thông tin gì về phòng hay lịch trình ở Đà Lạt, cứ nhắn em bất cứ lúc nào nhé. Chúc mình một ngày làm việc thật nhiều năng lượng ạ!'
    );
    const fCodes = new Set(vFarewell.map((v) => v.code));
    assert.ok(fCodes.has('BANNED_AI_PHRASE'));
    assert.ok(fCodes.has('VERBOSE_COURTESY_ACK'));

    // Clean short courtesy reply passes with 0 violations
    const vClean = detectReplyViolations(
      'Cảm ơn nhé',
      'Dạ không có chi ạ, cần gì thêm mình cứ nhắn em nha.'
    );
    assert.equal(vClean.length, 0);

    // Question without "?" mentioning "tham khảo gia đình" must NOT be treated as closing courtesy
    assert.equal(
      isClosingCourtesyMessage('Phòng còn nhiều không để mình tham khảo gia đình'),
      false
    );
    assert.equal(isClosingCourtesyMessage('Mình đã gửi ảnh cho gia đình tham khảo nhé'), true);

    // 3. Duplicate courtesy ack within 25s is suppressed cleanly without sending a second reply
    const psid = 'psid_courtesy_dup';
    markCourtesyAckSent(psid);
    advanceMockTime(4000);
    await handleIncomingCustomerMessage({ psid, text: 'Cảm ơn nhé' });
    assert.equal(activeSandbox.getMessengerTexts(psid).length, 0);
    const hist = getConversationHistorySnapshot(psid);
    assert.equal(hist.length, 1);
    assert.equal(hist[0].parts[0].text, 'Cảm ơn nhé');
  });

  it('TC46: PARKING and THUE-XE-MAY galleries are excluded from bookings/ALL photos, send dedicated captions, and never fall back to CANH-QUAN', async () => {
    const sb = useSandbox({
      rooms: [
        {
          room_id: 'DON-TC',
          room_name: 'Phòng Tiêu Chuẩn',
          max_guests: '2',
          total_units: '2',
          price_weekday: '450.000 ₫',
          price_weekend: '450.000 ₫',
          deposit_pct: '50',
          cleaning_buffer_hrs: '2',
          image_attachment_ids: '101',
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
          image_attachment_ids: '999',
        },
        {
          room_id: 'PARKING',
          room_name: 'Chỗ đậu xe ô tô SODA HOUSE',
          max_guests: '0',
          total_units: '0',
          price_weekday: '0 ₫',
          price_weekend: '0 ₫',
          deposit_pct: '0',
          cleaning_buffer_hrs: '0',
          image_attachment_ids: '701,702',
          video_attachment_ids: '709',
        },
        {
          room_id: 'THUE-XE-MAY',
          room_name: 'Dịch vụ thuê xe máy SODA HOUSE',
          max_guests: '0',
          total_units: '0',
          price_weekday: '0 ₫',
          price_weekend: '0 ₫',
          deposit_pct: '0',
          cleaning_buffer_hrs: '0',
          image_attachment_ids: '801,802',
        },
      ],
    });

    // 1. Excluded from availability & capacity
    const avail = await toolCheckAvailability({
      check_in: '2026-12-24 14:00',
      check_out: '2026-12-25 12:00',
      guests: 2,
    });
    assert.equal(avail.available_count, 1);
    assert.equal(avail.total_available_capacity, 4);
    assert.ok(!avail.available_rooms.some((r) => r.room_id === 'PARKING' || r.room_id === 'THUE-XE-MAY'));

    // 2. Excluded from room_id: "ALL"
    const allRes = await toolSendRoomPhotos({ room_id: 'ALL' }, 'psid_all_excl');
    assert.equal(allRes.rooms_sent.length, 1);
    assert.equal(allRes.rooms_sent[0].room_id, 'DON-TC');

    // 3. Rejected from booking
    for (const gid of ['PARKING', 'THUE-XE-MAY']) {
      const bookRes = await toolCreateBookingAndQr({
        psid: 'psid_gallery_rej',
        customer_name: 'Nguyen Van A',
        phone: '0901234567',
        room_id: gid,
        check_in: '2026-12-24 14:00',
        check_out: '2026-12-25 12:00',
        guests: 2,
      });
      assert.equal(bookRes.success, false);
      assert.equal(bookRes.reason, 'ROOM_NOT_BOOKABLE');
    }

    // 4. Sends dedicated captions & media for codes AND Vietnamese aliases
    const p1 = await toolSendRoomPhotos({ room_id: 'PARKING' }, 'psid_park_1');
    assert.equal(p1.success, true);
    assert.equal(p1.is_gallery, true);
    assert.equal(p1.room_id, 'PARKING');
    assert.equal(p1.sent_attachments, 2);
    assert.equal(p1.sent_videos, 1);
    assert.equal(sb.getMessengerTexts('psid_park_1')[0], 'Hình ảnh chỗ đậu xe ô tô tại SODA HOUSE ạ:');

    const p2 = await toolSendRoomPhotos({ room_id: 'chỗ đậu xe ô tô' }, 'psid_park_2');
    assert.equal(p2.success, true);
    assert.equal(p2.room_id, 'PARKING');
    assert.equal(sb.getMessengerTexts('psid_park_2')[0], 'Hình ảnh chỗ đậu xe ô tô tại SODA HOUSE ạ:');

    const m1 = await toolSendRoomPhotos({ room_id: 'THUE-XE-MAY' }, 'psid_bike_1');
    assert.equal(m1.success, true);
    assert.equal(m1.is_gallery, true);
    assert.equal(m1.room_id, 'THUE-XE-MAY');
    assert.equal(m1.sent_attachments, 2);
    assert.equal(sb.getMessengerTexts('psid_bike_1')[0], 'Hình ảnh xe máy cho thuê tại SODA HOUSE ạ:');

    const m2 = await toolSendRoomPhotos({ room_id: 'thuê xe máy' }, 'psid_bike_2');
    assert.equal(m2.success, true);
    assert.equal(m2.room_id, 'THUE-XE-MAY');
    assert.equal(sb.getMessengerTexts('psid_bike_2')[0], 'Hình ảnh xe máy cho thuê tại SODA HOUSE ạ:');

    // 5. When PARKING / THUE-XE-MAY have NO media yet (even though CANH-QUAN HAS images),
    //    must return no_media_yet and NEVER fall back to CANH-QUAN
    const sbEmpty = useSandbox({
      rooms: [
        {
          room_id: 'CANH-QUAN',
          room_name: 'Cảnh quan & Sân thượng',
          max_guests: '0',
          total_units: '0',
          price_weekday: '0 ₫',
          price_weekend: '0 ₫',
          deposit_pct: '0',
          cleaning_buffer_hrs: '0',
          image_attachment_ids: '999',
        },
        {
          room_id: 'PARKING',
          room_name: 'Chỗ đậu xe ô tô SODA HOUSE',
          max_guests: '0',
          total_units: '0',
          price_weekday: '0 ₫',
          price_weekend: '0 ₫',
          deposit_pct: '0',
          cleaning_buffer_hrs: '0',
        },
      ],
    });

    const emptyPark = await toolSendRoomPhotos({ room_id: 'PARKING' }, 'psid_park_empty');
    assert.equal(emptyPark.success, false);
    assert.equal(emptyPark.is_gallery, true);
    assert.equal(emptyPark.no_media_yet, true);
    assert.equal(sbEmpty.getMessengerTexts('psid_park_empty').length, 0);

    const emptyBike = await toolSendRoomPhotos({ room_id: 'thuê xe máy' }, 'psid_bike_empty');
    assert.equal(emptyBike.success, false);
    assert.equal(emptyBike.is_gallery, true);
    assert.equal(emptyBike.no_media_yet, true);
    assert.equal(sbEmpty.getMessengerTexts('psid_bike_empty').length, 0);
  });

  it('TC47: blocks duplicate room media sends within same chat session, hydrates sent media after restart, allows explicit resend, and includes parking/motorbike guidance', async () => {
    const sb = useSandbox({
      rooms: [
        {
          room_id: 'DON-TC',
          room_name: 'Phòng Tiêu Chuẩn',
          max_guests: '2',
          total_units: '2',
          price_weekday: '450.000 ₫',
          price_weekend: '450.000 ₫',
          deposit_pct: '50',
          cleaning_buffer_hrs: '2',
          image_attachment_ids: '101',
        },
        {
          room_id: 'DON-VD',
          room_name: 'Phòng View Đồi',
          max_guests: '2',
          total_units: '2',
          price_weekday: '600.000 ₫',
          price_weekend: '600.000 ₫',
          deposit_pct: '50',
          cleaning_buffer_hrs: '2',
          image_attachment_ids: '201,202',
          video_attachment_ids: '209',
        },
        {
          room_id: 'PARKING',
          room_name: 'Chỗ đậu xe ô tô SODA HOUSE',
          max_guests: '0',
          total_units: '0',
          price_weekday: '0 ₫',
          price_weekend: '0 ₫',
          deposit_pct: '0',
          cleaning_buffer_hrs: '0',
          image_attachment_ids: '701',
        },
        {
          room_id: 'THUE-XE-MAY',
          room_name: 'Dịch vụ thuê xe máy SODA HOUSE',
          max_guests: '0',
          total_units: '0',
          price_weekday: '0 ₫',
          price_weekend: '0 ₫',
          deposit_pct: '0',
          cleaning_buffer_hrs: '0',
          image_attachment_ids: '801',
        },
      ],
    });

    const psid = 'psid_xuan_phuong';
    // 1. First send of DON-VD succeeds
    const first = await toolSendRoomPhotos({ room_id: 'DON-VD' }, psid);
    assert.equal(first.success, true);
    assert.equal(first.sent_attachments, 2);
    assert.equal(first.sent_videos, 1);
    assert.ok(!first.already_sent);
    const countAfterFirst = sb.messengerLog.filter(
      (e) => e.type === 'api' && e.payload?.recipient?.id === psid
    ).length;

    // 2. Follow-up question "có view 2 bên luôn phải không?" -> blocked from resending DON-VD
    const dup = await toolSendRoomPhotos(
      { room_id: 'DON-VD' },
      psid,
      { userText: 'Phòng này có view 2 bên luôn phải không?' }
    );
    assert.equal(dup.success, true);
    assert.equal(dup.already_sent, true);
    assert.equal(dup.skipped_duplicate, true);
    assert.equal(dup.sent_attachments, 0);
    assert.equal(dup.sent_videos, 0);
    assert.equal(
      sb.messengerLog.filter((e) => e.type === 'api' && e.payload?.recipient?.id === psid).length,
      countAfterFirst
    );

    // 3. room_id: "ALL" skips already-sent DON-VD and only sends DON-TC
    const allRes = await toolSendRoomPhotos({ room_id: 'ALL' }, psid);
    assert.equal(allRes.success, true);
    assert.deepEqual(
      allRes.rooms_sent.map((r) => r.room_id),
      ['DON-TC']
    );
    assert.deepEqual(allRes.skipped_already_sent_rooms, ['DON-VD']);

    // 4. Explicit resend request or force_resend: true allows resending DON-VD
    const resend = await toolSendRoomPhotos(
      { room_id: 'DON-VD' },
      psid,
      { userText: 'Gửi lại ảnh phòng view đồi giúp mình nha' }
    );
    assert.equal(resend.success, true);
    assert.ok(!resend.already_sent);
    assert.equal(resend.sent_attachments, 2);

    // 5. Cold-start hydration detects recently sent media captions (< 2h) and suppresses resend
    clearConversationState();
    const restartPsid = 'psid_after_restart';
    setMessengerHistoryFetcher(async (req) => {
      if (req.type === 'thread') {
        return {
          ownerId: 'page_1',
          messages: [
            {
              mid: 'm_old_cap',
              role: 'model',
              text: 'Phòng View Đồi (600.000đ/đêm - chuẩn 2 khách):',
              createdTimeMs: Date.parse('2026-12-22T01:50:00Z'), // 10 min before DEFAULT_NOW_VN (02:00Z)
            },
          ],
        };
      }
      return null;
    });
    try {
      await ensureConversationHistoryHydrated(restartPsid);
      const afterRestartDup = await toolSendRoomPhotos({ room_id: 'DON-VD' }, restartPsid);
      assert.equal(afterRestartDup.already_sent, true);
      assert.equal(afterRestartDup.skipped_duplicate, true);
      assert.equal(afterRestartDup.sent_attachments, 0);
    } finally {
      resetMessengerHistoryFetcher();
    }

    // 6. PARKING & THUE-XE-MAY instruction notes include exact required guidance
    const parkRes = await toolSendRoomPhotos({ room_id: 'PARKING' }, 'psid_park_note');
    assert.ok(parkRes.instruction_note.includes('ngay trước cửa nhà như hình'));
    const bikeRes = await toolSendRoomPhotos({ room_id: 'THUE-XE-MAY' }, 'psid_bike_note');
    assert.ok(bikeRes.instruction_note.includes('120.000đ/ngày'));
    assert.ok(bikeRes.instruction_note.includes('150.000đ/ngày'));
  });

  it('TC48: recognizes returning customers with recent CONFIRMED/HOLD bookings and hydrates 30-day chat history', async () => {
    useSandbox({
      rooms: [
        {
          room_id: 'DON-VD',
          room_name: 'Phòng View Đồi',
          max_guests: '2',
          total_units: '2',
          price_weekday: '600.000 ₫',
          price_weekend: '600.000 ₫',
          deposit_pct: '50',
          cleaning_buffer_hrs: '2',
        },
      ],
      bookings: [
        {
          booking_id: 'DL261221-OK',
          created_at: '2026-12-21 15:00:00',
          psid: 'psid_returning_confirmed',
          customer_name: 'Xuân Phương',
          phone: '0922530842',
          room_id: 'DON-VD',
          unit_no: '2',
          check_in: '2027-02-09 14:00:00',
          check_out: '2027-02-13 12:00:00',
          guests: '2',
          total_amount: '3300000',
          deposit_amount: '1650000',
          status: 'CONFIRMED',
          hold_expires_at: '',
          note: '',
        },
        {
          booking_id: 'DL261222-HD',
          created_at: '2026-12-22 08:50:00',
          psid: 'psid_active_hold',
          customer_name: 'Minh Thư',
          phone: '0901234567',
          room_id: 'DON-VD',
          unit_no: '1',
          check_in: '2026-12-28 14:00:00',
          check_out: '2026-12-30 12:00:00',
          guests: '2',
          total_amount: '1200000',
          deposit_amount: '600000',
          status: 'HOLD',
          hold_expires_at: '2026-12-22 09:20:00',
          note: '',
        },
        {
          booking_id: 'DL261222-BR',
          created_at: '2026-12-22 08:00:00',
          psid: 'psid_hold_receipt',
          customer_name: 'Hoàng Nam',
          phone: '0911223344',
          room_id: 'DON-VD',
          unit_no: '1',
          check_in: '2026-12-28 14:00:00',
          check_out: '2026-12-29 12:00:00',
          guests: '2',
          total_amount: '600000',
          deposit_amount: '300000',
          status: 'HOLD',
          hold_expires_at: '2026-12-22 08:30:00', // expired by clock, but has receipt tag
          note: '[CHO_DUYET_BIEN_LAI]',
        },
        {
          booking_id: 'DL261220-EX',
          created_at: '2026-12-20 08:00:00',
          psid: 'psid_expired_or_cancelled',
          customer_name: 'Khách Hủy',
          phone: '0988776655',
          room_id: 'DON-VD',
          unit_no: '1',
          check_in: '2026-12-28 14:00:00',
          check_out: '2026-12-29 12:00:00',
          guests: '2',
          total_amount: '600000',
          deposit_amount: '300000',
          status: 'HOLD',
          hold_expires_at: '2026-12-20 08:30:00',
          note: '',
        },
        {
          booking_id: 'DL261220-CN',
          created_at: '2026-12-20 09:00:00',
          psid: 'psid_expired_or_cancelled',
          customer_name: 'Khách Hủy',
          phone: '0988776655',
          room_id: 'DON-VD',
          unit_no: '1',
          check_in: '2026-12-28 14:00:00',
          check_out: '2026-12-29 12:00:00',
          guests: '2',
          total_amount: '600000',
          deposit_amount: '300000',
          status: 'CANCELLED',
          hold_expires_at: '',
          note: '',
        },
        {
          booking_id: 'DL261101-OLD',
          created_at: '2026-11-01 09:00:00',
          psid: 'psid_old_past_stay',
          customer_name: 'Khách Cũ',
          phone: '0977665544',
          room_id: 'DON-VD',
          unit_no: '1',
          check_in: '2026-11-10 14:00:00',
          check_out: '2026-11-12 12:00:00',
          guests: '2',
          total_amount: '1200000',
          deposit_amount: '600000',
          status: 'CONFIRMED',
          hold_expires_at: '',
          note: '',
        },
      ],
    });

    // 1. Recent CONFIRMED booking appears in context and system instruction
    const confirmedCtx = await getRecentCustomerBookingContext('psid_returning_confirmed');
    assert.equal(confirmedCtx.hasActiveOrRecentBooking, true);
    assert.equal(confirmedCtx.bookings.length, 1);
    assert.equal(confirmedCtx.bookings[0].room_name, 'Phòng View Đồi');
    const sysPrompt = buildSystemInstruction('psid_returning_confirmed', confirmedCtx);
    assert.ok(sysPrompt.includes('DL261221-OK'));
    assert.ok(sysPrompt.includes('ĐÃ CHỐT CỌC (CONFIRMED)'));
    assert.ok(sysPrompt.includes('Phòng View Đồi'));
    assert.ok(sysPrompt.includes('Xuân Phương'));
    assert.ok(sysPrompt.includes('TUYỆT ĐỐI KHÔNG chào mở đầu như khách mới'));

    // 2. Active HOLD & HOLD awaiting receipt are recognized; expired HOLD & CANCELLED are ignored
    const holdCtx = await getRecentCustomerBookingContext('psid_active_hold');
    assert.equal(holdCtx.hasActiveOrRecentBooking, true);
    assert.equal(holdCtx.bookings[0].booking_id, 'DL261222-HD');

    const receiptHoldCtx = await getRecentCustomerBookingContext('psid_hold_receipt');
    assert.equal(receiptHoldCtx.hasActiveOrRecentBooking, true);
    assert.equal(receiptHoldCtx.bookings[0].awaiting_receipt, true);

    const cancelledCtx = await getRecentCustomerBookingContext('psid_expired_or_cancelled');
    assert.equal(cancelledCtx.hasActiveOrRecentBooking, false);

    // 3. Old completed CONFIRMED stay (> 14d created & > 2d checked out) is ignored
    const oldCtx = await getRecentCustomerBookingContext('psid_old_past_stay');
    assert.equal(oldCtx.hasActiveOrRecentBooking, false);

    // 4. Cold-start hydration keeps messages from 15 days ago (< 30d) and drops messages from 40 days ago (> 30d)
    clearConversationState();
    const hydratePsid = 'psid_hydrate_30d';
    setMessengerHistoryFetcher(async (req) => {
      if (req.type === 'thread') {
        return {
          ownerId: 'page_1',
          messages: [
            {
              mid: 'm_40d_old',
              role: 'user',
              text: 'Tin nhắn 40 ngày trước không được nạp',
              createdTimeMs: Date.parse('2026-11-12T02:00:00Z'),
            },
            {
              mid: 'm_15d_user',
              role: 'user',
              text: 'Mình chốt Phòng View Đồi ngày 9-13/2 nha',
              createdTimeMs: Date.parse('2026-12-07T02:00:00Z'),
            },
            {
              mid: 'm_15d_model',
              role: 'model',
              text: 'Dạ em đã giữ Phòng View Đồi cho mình rồi ạ',
              createdTimeMs: Date.parse('2026-12-07T02:01:00Z'),
            },
          ],
        };
      }
      return null;
    });
    try {
      await ensureConversationHistoryHydrated(hydratePsid);
      const snap = getConversationHistorySnapshot(hydratePsid);
      assert.equal(snap.length, 2);
      assert.equal(snap[0].parts[0].text, 'Mình chốt Phòng View Đồi ngày 9-13/2 nha');
      assert.equal(snap[1].parts[0].text, 'Dạ em đã giữ Phòng View Đồi cho mình rồi ạ');
    } finally {
      resetMessengerHistoryFetcher();
    }
  });

  it('TC49: reports accurate room floor locations, enforces high-floor rule (>=2 units) for DON-TC/DON-VD, and catches WRONG_ROOM_FLOOR_INFO', async () => {
    const rooms5 = [
      {
        room_id: 'DON-TC',
        room_name: 'Phòng Tiêu Chuẩn',
        max_guests: '2',
        total_units: '3',
        price_weekday: '450.000 ₫',
        price_weekend: '450.000 ₫',
        deposit_pct: '50',
        cleaning_buffer_hrs: '2',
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
      },
      {
        room_id: 'DOI-4NG',
        room_name: 'Phòng Double Lớn',
        max_guests: '5',
        total_units: '1',
        price_weekday: '800.000 ₫',
        price_weekend: '800.000 ₫',
        deposit_pct: '50',
        cleaning_buffer_hrs: '2',
      },
    ];

    // 1. All rooms free (DON-TC=3, DON-VD=3) -> high_floor_available=true for DON-TC/DON-VD
    useSandbox({ rooms: rooms5, bookings: [] });
    const availAll = await toolCheckAvailability({
      check_in: '2026-12-28 14:00',
      check_out: '2026-12-29 12:00',
      guests: 4,
    });
    const byId = new Map(availAll.available_rooms.map((r) => [r.room_id, r]));
    assert.equal(byId.get('DOI-4NG').floor_location, 'Tầng 2 (trên cao nhất)');
    assert.equal(byId.get('DOI-4NG').high_floor_available, true);
    assert.equal(byId.get('DOI-3NG').floor_location, 'Tầng dưới');
    assert.equal(byId.get('DOI-3NG').high_floor_available, false);
    assert.equal(byId.get('DON-LUX').floor_location, 'Tầng thấp nhất');
    assert.equal(byId.get('DON-LUX').high_floor_available, false);
    assert.ok(byId.get('DON-TC').floor_location.includes('nhiều tầng'));
    assert.equal(byId.get('DON-TC').high_floor_available, true);
    assert.ok(byId.get('DON-TC').high_floor_note.includes('để em sắp xếp phòng trên cao cho mình'));
    assert.equal(byId.get('DON-VD').high_floor_available, true);
    assert.ok(byId.get('DON-VD').high_floor_note.includes('để em sắp xếp phòng trên cao cho mình'));

    // 2. Only 1 DON-VD and 1 DON-TC left (2 booked/blocked each) -> high_floor_available=false
    useSandbox({
      rooms: rooms5,
      bookings: [
        { booking_id: 'B1', room_id: 'DON-VD', unit_no: '1', check_in: '2026-12-28 14:00:00', check_out: '2026-12-29 12:00:00', status: 'CONFIRMED' },
        { booking_id: 'B2', room_id: 'DON-VD', unit_no: '2', check_in: '2026-12-28 14:00:00', check_out: '2026-12-29 12:00:00', status: 'BLOCKED' },
        { booking_id: 'B3', room_id: 'DON-TC', unit_no: '1', check_in: '2026-12-28 14:00:00', check_out: '2026-12-29 12:00:00', status: 'CONFIRMED' },
        { booking_id: 'B4', room_id: 'DON-TC', unit_no: '2', check_in: '2026-12-28 14:00:00', check_out: '2026-12-29 12:00:00', status: 'CONFIRMED' },
      ],
    });
    const availTight = await toolCheckAvailability({
      check_in: '2026-12-28 14:00',
      check_out: '2026-12-29 12:00',
      guests: 2,
    });
    const tcTight = availTight.available_rooms.find((r) => r.room_id === 'DON-TC');
    const vdTight = availTight.available_rooms.find((r) => r.room_id === 'DON-VD');
    assert.equal(tcTight.available_units_count, 1);
    assert.equal(tcTight.high_floor_available, false);
    assert.ok(tcTight.high_floor_note.includes('đã có khách đặt hết phòng cao'));
    assert.equal(vdTight.available_units_count, 1);
    assert.equal(vdTight.high_floor_available, false);
    assert.ok(vdTight.high_floor_note.includes('đã có khách đặt hết phòng cao'));

    // Helper boundary check
    assert.equal(getRoomFloorAvailability('DON-VD', 2).high_floor_available, true);
    assert.equal(getRoomFloorAvailability('DON-VD', 1).high_floor_available, false);

    // 3. detectReplyViolations catches WRONG_ROOM_FLOOR_INFO
    assert.ok(
      detectReplyViolations('Phòng Luxury ở tầng mấy?', 'Dạ Phòng Luxury nằm ở tầng trên cùng ạ.').some(
        (v) => v.code === 'WRONG_ROOM_FLOOR_INFO'
      )
    );
    assert.ok(
      detectReplyViolations('Phòng Double Nhỏ ở tầng mấy?', 'Dạ Phòng Double Nhỏ ở tầng cao lắm nha.').some(
        (v) => v.code === 'WRONG_ROOM_FLOOR_INFO'
      )
    );
    assert.ok(
      detectReplyViolations('Phòng Double Lớn ở tầng mấy?', 'Dạ Phòng Double Lớn nằm ở tầng dưới cùng ạ.').some(
        (v) => v.code === 'WRONG_ROOM_FLOOR_INFO'
      )
    );
    assert.equal(
      detectReplyViolations(
        'Phòng Double Lớn ở tầng mấy?',
        'Dạ Phòng Double Lớn nằm ở tầng trên cùng, còn Phòng Luxury nằm ở tầng dưới cùng nha.'
      ).length,
      0
    );
  });

  it('TC50: history hydration runs even after an admin echo, fetches >= 50 msgs, and strips leaked tool-call syntax', async () => {
    useSandbox();
    clearConversationState();
    clearKnownFbPageId();
    resetMessengerHistoryFetcher();

    const psid = 'psid-hydrate-after-echo';
    const baseMs = parseVnDateTime('2026-12-28 14:00:00');
    let requestedLimit = 0;

    setMessengerHistoryFetcher(async ({ type, limit }) => {
      if (type !== 'thread') return null;
      requestedLimit = limit;
      return {
        ownerId: 'PAGE_1',
        messages: [
          {
            id: 'm_old_1',
            from: { id: psid },
            message: 'Em muốn hỏi phòng Tết cho 2 người lớn 2 bé',
            created_time: baseMs - 3 * 24 * 60 * 60 * 1000,
          },
          {
            id: 'm_old_2',
            from: { id: 'PAGE_1' },
            message: 'Dạ bên em còn Phòng View Đồi với Phòng Luxury nha anh.',
            created_time: baseMs - 3 * 24 * 60 * 60 * 1000 + 5000,
          },
          {
            id: 'm_media_empty_1',
            from: { id: 'PAGE_1' },
            message: '',
            created_time: baseMs - 10000,
          },
          {
            id: 'm_echo_latest',
            from: { id: 'PAGE_1' },
            message: 'dạ video phòng 4 người đây ạ',
            created_time: baseMs - 2000,
          },
        ],
      };
    });

    try {
      // Simulate cold start where human admin echo arrives BEFORE customer message triggers hydration
      recordPageAdminEchoMessage(psid, 'dạ video phòng 4 người đây ạ');
      assert.ok(getConversationHistorySnapshot(psid).some((e) => e.role === 'model' && e.parts[0].text.includes('dạ video phòng 4 người đây ạ')));

      await ensureConversationHistoryHydrated(psid, { incomingText: 'Phòng này bao nhiêu vậy ạ' });

      assert.ok(requestedLimit >= 50, `Expected fetch limit >= 50, got ${requestedLimit}`);
      const history = getConversationHistorySnapshot(psid);
      const joined = history
        .map((h) => h.parts.map((p) => p.text || '').join(' '))
        .join('\n');
      assert.ok(joined.includes('Em muốn hỏi phòng Tết cho 2 người lớn 2 bé'));
      assert.ok(joined.includes('Phòng View Đồi với Phòng Luxury'));
      assert.ok(!joined.includes('[Bắt đầu phiên hỗ trợ khách hàng]'), 'Synthetic placeholder must not dangle after hydration');
      // Admin echo should NOT be duplicated after merging
      const echoOccurrences = (joined.match(/dạ video phòng 4 người đây ạ/g) || []).length;
      assert.equal(echoOccurrences, 1);

      // Verify leaked Gemini tool-call syntax is stripped before sending to Messenger
      const dirty = '><call:default_api:check_availability{check_in:2027-02-13 14:00,guests:6}\nDạ em chào anh ạ';
      assert.equal(sanitizeMessengerText(dirty), 'Dạ em chào anh ạ');
    } finally {
      resetMessengerHistoryFetcher();
    }
  });

  it('TC51: Vietnamese Lunar calendar (UTC+7) accuracy, prompt rules, and wrong-mapping guardrail', async () => {
    useSandbox({
      pricingRules: [
        ...DEFAULT_PRICING_RULES,
        {
          rule_type: 'HOLIDAY',
          start_date: '2027-02-04',
          end_date: '2027-02-10',
          room_id: 'ALL',
          surcharge_type: 'PERCENT',
          value: '50',
          note: 'Phụ thu Tết Âm lịch (28 tháng Chạp - Mùng 5 Tết)',
        },
      ],
    });

    const cases = [
      ['2026-12-28', 20, 11, 2026, false],
      ['2027-01-01', 24, 11, 2026, false],
      ['2027-01-08', 1, 12, 2026, false],
      ['2027-01-30', 23, 12, 2026, false],
      ['2027-02-02', 26, 12, 2026, false],
      ['2027-02-04', 28, 12, 2026, false],
      ['2027-02-05', 29, 12, 2026, true],
      ['2027-02-06', 1, 1, 2027, false],
      ['2027-02-08', 3, 1, 2027, false],
      ['2027-02-09', 4, 1, 2027, false],
      ['2027-02-11', 6, 1, 2027, false],
      ['2027-02-13', 8, 1, 2027, false],
      ['2027-02-15', 10, 1, 2027, false],
      ['2027-02-20', 15, 1, 2027, false],
      ['2027-04-16', 10, 3, 2027, false],
    ];
    for (const [iso, d, m, y, isEve] of cases) {
      const lunar = solarDateStrToLunar(iso);
      assert.equal(lunar.day, d, `${iso} lunar day`);
      assert.equal(lunar.month, m, `${iso} lunar month`);
      assert.equal(lunar.year, y, `${iso} lunar year`);
      assert.equal(lunar.isTetEve, isEve, `${iso} isTetEve`);
    }
    assert.equal(convertLunar2Solar(1, 1, 2027).dateStr, '2027-02-06');
    assert.equal(convertLunar2Solar(29, 12, 2026).dateStr, '2027-02-05');

    // System instruction must include lunar reference table & Lunar/Solar clarification rule
    const sys = buildSystemInstruction('psid-lunar-test');
    assert.ok(sys.includes('BẢNG ĐỐI CHIẾU LỊCH ÂM'));
    assert.ok(sys.includes('06/02/2027'));
    assert.ok(sys.includes('HỎI XÁC NHẬN ÂM LỊCH HAY DƯƠNG LỊCH'));

    // check_availability attaches lunar_date to nightly_breakdown
    const avail = await toolCheckAvailability({
      check_in: '2027-02-08 14:00',
      check_out: '2027-02-10 12:00',
      guests: 2,
    });
    assert.ok(avail.check_in_lunar.includes('Mùng 3 Tết'));
    assert.ok(avail.check_out_lunar.includes('Mùng 5 Tết'));
    assert.ok(avail.available_rooms[0].nightly_breakdown[0].lunar_date.includes('Mùng 3 Tết'));

    // Verify Tết 50% surcharge stops after 2027-02-10 (Mùng 5 Tết), NOT on 2027-02-11 (Mùng 6 Tết)
    const tetEdge = await toolCheckAvailability({
      check_in: '2027-02-09 14:00',
      check_out: '2027-02-12 12:00',
      guests: 2,
    });
    const edgeRoom = tetEdge.available_rooms[0];
    assert.deepEqual(edgeRoom.holiday_dates, ['2027-02-09', '2027-02-10']);
    assert.equal(edgeRoom.nightly_breakdown.find((n) => n.date === '2027-02-11').dayType, 'weekday');

    // detectReplyViolations catches WRONG_LUNAR_SOLAR_MAPPING
    assert.ok(
      detectReplyViolations(
        '8/2 còn không?',
        'Dạ ngày mùng 8 Tết (8/2) bên em kín phòng rồi ạ.'
      ).some((v) => v.code === 'WRONG_LUNAR_SOLAR_MAPPING')
    );
    assert.ok(
      detectReplyViolations(
        '13/2 còn không?',
        'Dạ đêm 26 tháng Chạp (13/2 dương lịch) còn phòng ạ.'
      ).some((v) => v.code === 'WRONG_LUNAR_SOLAR_MAPPING')
    );
    assert.equal(
      detectReplyViolations(
        '9/2 đến 13/2 còn không?',
        'Dạ mình cho em hỏi ngày 9/2 đến 13/2 là lịch Dương (tức mùng 4 Tết (9/2) đến mùng 8 Tết (13/2)) hay lịch Âm ạ?'
      ).filter((v) => v.code === 'WRONG_LUNAR_SOLAR_MAPPING').length,
      0
    );
  });

  it('TC52: human admin echo pauses bot for 45 minutes (FB & IG, text & attachment, debounce cancel, bot-echo safe)', async () => {
    const sb = useSandbox();
    clearConversationState();
    clearProcessedMessageMidsCache();
    clearBotSentMessageIds();

    assert.equal(HUMAN_ADMIN_PAUSE_MINUTES, 45);
    const fbPsid = 'fb-human-takeover';
    const igRawId = '17840000012345';
    const igPsid = `ig:${igRawId}`;

    // 1. Bot's own message echo (tracked by mid) and Meta system noise must NOT pause the bot
    markBotSentMessageId('m_bot_own_1');
    await processMessengerWebhook({
      object: 'page',
      entry: [
        {
          id: 'PAGE_SODA',
          messaging: [
            {
              recipient: { id: fbPsid },
              message: { is_echo: true, mid: 'm_bot_own_1', text: 'Dạ phòng còn trống ạ' },
            },
            {
              recipient: { id: fbPsid },
              message: {
                is_echo: true,
                mid: 'm_meta_noise_1',
                text: 'Cảm ơn bạn đã liên hệ Soda House, Chúng tôi sẽ trả lời bạn sớm nhất.',
              },
            },
            {
              recipient: { id: fbPsid },
              message: {
                is_echo: true,
                mid: 'm_meta_noise_2',
                text: 'Đã thêm nhãn tự động: Đã đặt giai đoạn của khách hàng tiềm năng thành Tiếp nhận.',
              },
            },
          ],
        },
      ],
    });
    assert.equal(await isBotPausedForCustomer(fbPsid), false);

    // 2. Outgoing send recorded before mid returns (race condition) must NOT pause the bot
    recordBotOutgoingSend(fbPsid, { text: 'Dạ em gửi thông tin ạ' });
    await processMessengerWebhook({
      object: 'page',
      entry: [
        {
          id: 'PAGE_SODA',
          messaging: [
            {
              recipient: { id: fbPsid },
              message: { is_echo: true, mid: 'm_bot_race_1', text: 'Dạ em gửi thông tin ạ' },
            },
          ],
        },
      ],
    });
    assert.equal(await isBotPausedForCustomer(fbPsid), false);

    // 3. Queue a customer debounce message, then human admin replies -> debounce cancelled & paused 45m
    setMessageDebounceMs(2000);
    setMaxMessageDebounceMs(5000);
    let queuedResolved = false;
    const queuedPromise = handleIncomingCustomerMessage({
      psid: fbPsid,
      text: 'Cho em hỏi giá phòng',
    }).then(() => {
      queuedResolved = true;
    });

    await processMessengerWebhook({
      object: 'page',
      entry: [
        {
          id: 'PAGE_SODA',
          messaging: [
            {
              recipient: { id: fbPsid },
              message: { is_echo: true, mid: 'm_human_1', text: 'dạ để em kiểm tra lịch giúp anh nha' },
            },
          ],
        },
      ],
    });
    await queuedPromise;
    assert.equal(queuedResolved, true);
    assert.equal(sb.getMessengerTexts(fbPsid).length, 0);
    assert.equal(await isBotPausedForCustomer(fbPsid), true);

    const customerRow = sb.getTabObjects('CUSTOMERS').find((c) => String(c.psid) === fbPsid);
    assert.ok(customerRow?.bot_paused_until, 'CUSTOMERS.bot_paused_until should be written');
    const pausedMs = parseVnDateTime(customerRow.bot_paused_until);
    const diffMinutes = Math.round((pausedMs - parseVnDateTime(DEFAULT_NOW_VN)) / 60000);
    assert.equal(diffMinutes, 45);

    // 4. Customer message while paused sends 0 replies
    await handleIncomingCustomerMessage({
      psid: fbPsid,
      text: 'Alo shop ơi',
      immediate: true,
    });
    assert.equal(sb.getMessengerTexts(fbPsid).length, 0);

    // 5. Attachment-only human admin echo on FB pauses bot 45 minutes
    const fbAttachPsid = 'fb-human-attach';
    await processMessengerWebhook({
      object: 'page',
      entry: [
        {
          id: 'PAGE_SODA',
          messaging: [
            {
              recipient: { id: fbAttachPsid },
              message: {
                is_echo: true,
                mid: 'm_human_vid',
                attachments: [{ type: 'video', payload: { url: 'https://video.fbcdn.net/v.mp4' } }],
              },
            },
          ],
        },
      ],
    });
    assert.equal(await isBotPausedForCustomer(fbAttachPsid), true);

    // 6. Instagram human admin echo pauses bot 45 minutes
    await processMessengerWebhook({
      object: 'instagram',
      entry: [
        {
          id: '17841444851604259',
          messaging: [
            {
              recipient: { id: igRawId },
              message: { is_echo: true, mid: 'm_ig_human_1', text: 'Chào bạn nha' },
            },
          ],
        },
      ],
    });
    assert.equal(await isBotPausedForCustomer(igPsid), true);

    // 7. Telegram /resume clears BOTH in-memory and Sheets pause immediately
    await processTelegramUpdate({
      message: {
        chat: { id: '-5307366345' },
        text: `/resume ${fbAttachPsid}`,
      },
    });
    assert.equal(await isBotPausedForCustomer(fbAttachPsid), false);

    // 8. After 46 minutes, pause expires automatically
    advanceMockTime(46 * 60 * 1000);
    assert.equal(await isBotPausedForCustomer(fbPsid), false);
    assert.equal(await isBotPausedForCustomer(igPsid), false);

    resetMessageDebounceMs();
  });

  it('TC53: blocks dummy/hallucinated phones, prevents self-HOLD "hết phòng" conflict, and exposes customer_existing_holds', async () => {
    const sb = useSandbox();
    clearConversationState();

    const psid = '9150290685002749';
    const otherPsid = 'other-guest-psid';

    // 1. Dummy placeholder phones are rejected by validateCustomerInfo
    assert.equal(
      validateCustomerInfo({ customerName: 'Nguyễn Thị Bích Tuyền', phone: '0900000000' }).valid,
      false
    );
    assert.equal(
      validateCustomerInfo({ customerName: 'Nguyễn Thị Bích Tuyền', phone: '0999999999' }).valid,
      false
    );
    assert.equal(
      validateCustomerInfo({ customerName: 'Nguyễn Thị Bích Tuyền', phone: '0800000000' }).valid,
      false
    );
    assert.equal(
      validateCustomerInfo({ customerName: 'Nguyễn Thị Bích Tuyền', phone: '0908726908' }).valid,
      true
    );

    // 2. When customer only sent her name, even a realistic-looking invented phone (0901234567) is blocked
    const blocked = await toolCreateBookingAndQr(
      {
        psid,
        customer_name: 'Nguyễn thị Bích tuyền',
        phone: '0901234567',
        room_id: 'DON-LUX',
        check_in: '2027-02-09 14:00',
        check_out: '2027-02-13 12:00',
        guests: 2,
      },
      { enforceConversationPhone: true, userText: 'Nguyễn thị Bích tuyền' }
    );
    assert.equal(blocked.success, false);
    assert.equal(blocked.reason, 'PHONE_NOT_PROVIDED_BY_CUSTOMER');
    assert.equal(sb.getTabObjects('BOOKINGS').length, 0);

    // 3. Once customer provides real phone 0908726908, HOLD booking succeeds on 1-unit DON-LUX
    const first = await toolCreateBookingAndQr(
      {
        psid,
        customer_name: 'Nguyễn thị Bích tuyền',
        phone: '0908726908',
        room_id: 'DON-LUX',
        check_in: '2027-02-09 14:00',
        check_out: '2027-02-13 12:00',
        guests: 2,
        note: '2 người lớn + 2 bé (7 tuổi, 3 tuổi miễn phí)',
      },
      { enforceConversationPhone: true, userText: '0908726908' }
    );
    assert.equal(first.success, true);
    assert.equal(sb.getTabObjects('BOOKINGS').length, 1);

    // 4. Retry / updated booking for SAME customer + DON-LUX + same dates reuses SAME HOLD (no self-conflict!)
    const second = await toolCreateBookingAndQr(
      {
        psid,
        customer_name: 'Nguyễn Thị Bích Tuyền',
        phone: '0908726908',
        room_id: 'DON-LUX',
        check_in: '2027-02-09 14:00',
        check_out: '2027-02-13 12:00',
        guests: 2,
      },
      { enforceConversationPhone: true, userText: '0908726908' }
    );
    assert.equal(second.success, true);
    assert.equal(second.reused_existing_hold, true);
    assert.equal(second.booking_id, first.booking_id);
    assert.equal(sb.getTabObjects('BOOKINGS').length, 1);

    // 5. check_availability for the SAME customer includes customer_existing_holds so bot never blames "khách khác"
    const availOwn = await toolCheckAvailability({
      check_in: '2027-02-09 14:00',
      check_out: '2027-02-13 12:00',
      guests: 2,
      room_id: 'DON-LUX',
      psid,
    });
    assert.ok(Array.isArray(availOwn.customer_existing_holds));
    assert.equal(availOwn.customer_existing_holds.length, 1);
    assert.equal(availOwn.customer_existing_holds[0].booking_id, first.booking_id);
    assert.ok(availOwn.own_hold_note.includes('CHÍNH KHÁCH NÀY'));

    // 6. A DIFFERENT customer trying to book the same 1-unit DON-LUX is STILL rejected
    const otherAttempt = await toolCreateBookingAndQr(
      {
        psid: otherPsid,
        customer_name: 'Khách Khác',
        phone: '0987654321',
        room_id: 'DON-LUX',
        check_in: '2027-02-09 14:00',
        check_out: '2027-02-13 12:00',
        guests: 2,
      },
      { enforceConversationPhone: true, userText: 'Khách Khác 0987654321' }
    );
    assert.equal(otherAttempt.success, false);
    assert.equal(otherAttempt.reason, 'NO_AVAILABLE_UNIT');
  });

  it('TC54: recognizes customer bathroom shorthands (nvs / nhà vs = nhà vệ sinh)', () => {
    useSandbox();
    const sys = buildSystemInstruction('psid-shorthand-test');
    assert.ok(sys.includes('nvs'));
    assert.ok(sys.includes('nhà vs'));
    assert.ok(sys.includes('nhà vệ sinh'));

    assert.ok(annotateCustomerShorthands('phòng có nvs riêng ko').includes('nhà vệ sinh'));
    assert.ok(annotateCustomerShorthands('NVS chung hay riêng').includes('nhà vệ sinh'));
    assert.ok(annotateCustomerShorthands('nhà vs sạch không').includes('nhà vệ sinh'));
    assert.ok(annotateCustomerShorthands('nha vs trong phong').includes('nhà vệ sinh'));

    assert.equal(annotateCustomerShorthands('nhân viên hỗ trợ giúp mình'), 'nhân viên hỗ trợ giúp mình');
    assert.equal(annotateCustomerShorthands('phòng 2 người'), 'phòng 2 người');
  });

  it('TC55: tracks exact GoHost room units & floors, detects high-floor accurately, hides room codes from customers', async () => {
    const roomsWithUnits = [
      {
        room_id: 'DON-TC',
        room_name: 'Phòng Tiêu Chuẩn',
        max_guests: '2',
        total_units: '3',
        units: '202,B102,B202',
        price_weekday: '450.000 ₫',
        price_weekend: '450.000 ₫',
        deposit_pct: '50',
        cleaning_buffer_hrs: '2',
      },
      {
        room_id: 'DON-VD',
        room_name: 'Phòng View Đồi',
        max_guests: '2',
        total_units: '3',
        units: '203,102,B103',
        price_weekday: '600.000 ₫',
        price_weekend: '600.000 ₫',
        deposit_pct: '50',
        cleaning_buffer_hrs: '2',
      },
      {
        room_id: 'DON-LUX',
        room_name: 'Phòng Luxury',
        max_guests: '2',
        total_units: '1',
        units: 'B201',
        price_weekday: '750.000 ₫',
        price_weekend: '750.000 ₫',
        deposit_pct: '50',
        cleaning_buffer_hrs: '2',
      },
      {
        room_id: 'DOI-3NG',
        room_name: 'Phòng Double Nhỏ',
        max_guests: '4',
        total_units: '1',
        units: 'B101',
        price_weekday: '700.000 ₫',
        price_weekend: '700.000 ₫',
        deposit_pct: '50',
        cleaning_buffer_hrs: '2',
      },
      {
        room_id: 'DOI-4NG',
        room_name: 'Phòng Double Lớn',
        max_guests: '5',
        total_units: '1',
        units: '201',
        price_weekday: '800.000 ₫',
        price_weekend: '800.000 ₫',
        deposit_pct: '50',
        cleaning_buffer_hrs: '2',
      },
    ];

    // 1. DON-TC: 202 booked -> 2 lower units (B102, B202) free => high_floor_available = false
    //    DON-VD: 203 booked -> 102 (floor 1) still free => high_floor_available = true
    useSandbox({
      rooms: roomsWithUnits,
      bookings: [
        { booking_id: 'B1', room_id: 'DON-TC', unit_no: '202', check_in: '2027-01-10 14:00:00', check_out: '2027-01-12 12:00:00', status: 'BLOCKED' },
        { booking_id: 'B2', room_id: 'DON-VD', unit_no: '203', check_in: '2027-01-10 14:00:00', check_out: '2027-01-12 12:00:00', status: 'CONFIRMED' },
      ],
    });
    const avail1 = await toolCheckAvailability({
      check_in: '2027-01-10 14:00',
      check_out: '2027-01-12 12:00',
      guests: 2,
    });
    const tc1 = avail1.available_rooms.find((r) => r.room_id === 'DON-TC');
    const vd1 = avail1.available_rooms.find((r) => r.room_id === 'DON-VD');
    assert.equal(tc1.available_units_count, 2);
    assert.equal(tc1.high_floor_available, false);
    assert.ok(tc1.high_floor_note.includes('đã có khách đặt hết phòng cao'));
    assert.equal(vd1.high_floor_available, true);
    assert.ok(vd1.high_floor_note.includes('để em sắp xếp phòng trên cao cho mình'));

    // 2. DON-TC: B102 & B202 booked -> ONLY 202 (floor 2) free => high_floor_available = true!
    //    DON-VD: 203 & 102 booked -> ONLY B103 (lower) free => high_floor_available = false!
    useSandbox({
      rooms: roomsWithUnits,
      bookings: [
        { booking_id: 'B3', room_id: 'DON-TC', unit_no: 'B102', check_in: '2027-01-15 14:00:00', check_out: '2027-01-17 12:00:00', status: 'BLOCKED' },
        { booking_id: 'B4', room_id: 'DON-TC', unit_no: 'B202', check_in: '2027-01-15 14:00:00', check_out: '2027-01-17 12:00:00', status: 'BLOCKED' },
        { booking_id: 'B5', room_id: 'DON-VD', unit_no: '203', check_in: '2027-01-15 14:00:00', check_out: '2027-01-17 12:00:00', status: 'CONFIRMED' },
        { booking_id: 'B6', room_id: 'DON-VD', unit_no: '102', check_in: '2027-01-15 14:00:00', check_out: '2027-01-17 12:00:00', status: 'CONFIRMED' },
      ],
    });
    const avail2 = await toolCheckAvailability({
      check_in: '2027-01-15 14:00',
      check_out: '2027-01-17 12:00',
      guests: 2,
    });
    const tc2 = avail2.available_rooms.find((r) => r.room_id === 'DON-TC');
    const vd2 = avail2.available_rooms.find((r) => r.room_id === 'DON-VD');
    assert.equal(tc2.available_units_count, 1);
    assert.equal(tc2.high_floor_available, true);
    assert.equal(vd2.available_units_count, 1);
    assert.equal(vd2.high_floor_available, false);

    // 3. Conservative fallback when 2 unassigned bookings exist (unit_no empty)
    useSandbox({
      rooms: roomsWithUnits,
      bookings: [
        { booking_id: 'B7', room_id: 'DON-VD', unit_no: '', check_in: '2027-01-20 14:00:00', check_out: '2027-01-22 12:00:00', status: 'BLOCKED' },
        { booking_id: 'B8', room_id: 'DON-VD', unit_no: '', check_in: '2027-01-20 14:00:00', check_out: '2027-01-22 12:00:00', status: 'BLOCKED' },
      ],
    });
    const avail3 = await toolCheckAvailability({
      check_in: '2027-01-20 14:00',
      check_out: '2027-01-22 12:00',
      guests: 2,
    });
    assert.equal(avail3.available_rooms.find((r) => r.room_id === 'DON-VD').high_floor_available, false);

    // 4. detectReplyViolations catches LEAKED_ROOM_UNIT_CODE without false positives on bank accounts
    for (const badReply of [
      'Dạ bên em còn phòng 203 ở tầng 2 ạ.',
      'Mình ở phòng 102 tầng 1 nha.',
      'Còn căn B103 tầng dưới ạ.',
      'Phòng Luxury là B201 tầng thấp nhất.',
    ]) {
      assert.ok(
        detectReplyViolations('Còn phòng cao không?', badReply).some(
          (v) => v.code === 'LEAKED_ROOM_UNIT_CODE'
        ),
        `Expected LEAKED_ROOM_UNIT_CODE for: ${badReply}`
      );
    }
    assert.equal(
      detectReplyViolations(
        'Cho mình STK',
        'Anh chuyển qua MBBank 0927156102 nha. Bên em còn phòng tầng 2 ạ.'
      ).filter((v) => v.code === 'LEAKED_ROOM_UNIT_CODE').length,
      0
    );

    // 5. Customer deposit confirmation message never reveals unit_no
    const msg = buildDepositConfirmedMessage({
      booking: { booking_id: 'DL270110-AA', unit_no: '203', check_in: '2027-01-10 14:00:00' },
      roomName: 'Phòng View Đồi',
      amount: 600000,
    });
    assert.ok(!msg.includes('203'));
    assert.ok(!msg.includes('Căn '));
  });
});
