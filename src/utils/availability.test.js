import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseVnDateTime,
  isBookingActive,
  hasScheduleOverlap,
  findAvailableUnits,
  calculateStayPrice,
} from './availability.js';
import { withRoomLock } from '../services/sheets.js';

describe('availability.js - Asia/Ho_Chi_Minh timezone & schedule overlap', () => {
  it('parses naive datetime strings as Asia/Ho_Chi_Minh (+07:00)', () => {
    const naiveMs = parseVnDateTime('2026-12-24 14:00');
    const explicitMs = parseVnDateTime('2026-12-24T14:00:00+07:00');
    assert.equal(naiveMs, explicitMs);
  });

  it('detects overlap when req_in falls inside existing_out + cleaning_buffer_hrs', () => {
    // Existing: 2026-12-24 14:00 -> 2026-12-25 12:00 (+ 2h buffer = 14:00)
    // Request: 2026-12-25 13:00 -> 2026-12-26 12:00 (overlaps cleaning buffer!)
    const overlaps = hasScheduleOverlap({
      reqIn: '2026-12-25 13:00',
      reqOut: '2026-12-26 12:00',
      existingIn: '2026-12-24 14:00',
      existingOut: '2026-12-25 12:00',
      cleaningBufferHrs: 2,
    });
    assert.equal(overlaps, true);
  });

  it('allows back-to-back booking right at existing_out + cleaning_buffer_hrs', () => {
    // Existing out 12:00 + 2h = 14:00; reqIn 14:00 -> req_in < 14:00 is false -> no overlap
    const overlaps = hasScheduleOverlap({
      reqIn: '2026-12-25 14:00',
      reqOut: '2026-12-26 12:00',
      existingIn: '2026-12-24 14:00',
      existingOut: '2026-12-25 12:00',
      cleaningBufferHrs: 2,
    });
    assert.equal(overlaps, false);
  });

  it('ignores CANCELLED bookings and expired HOLD bookings', () => {
    const now = parseVnDateTime('2026-12-20 10:00');

    assert.equal(isBookingActive({ status: 'CANCELLED' }, now), false);
    assert.equal(
      isBookingActive({ status: 'HOLD', hold_expires_at: '2026-12-20 09:59' }, now),
      false
    );
    assert.equal(
      isBookingActive({ status: 'HOLD', hold_expires_at: '2026-12-20 10:00' }, now),
      false
    );
    assert.equal(
      isBookingActive({ status: 'HOLD', hold_expires_at: '2026-12-20 10:15' }, now),
      true
    );
    assert.equal(isBookingActive({ status: 'CONFIRMED' }, now), true);
  });

  it('finds available unit_no across multi-unit room while ignoring expired HOLD & CANCELLED', () => {
    const room = { room_id: 'PINE_01', total_units: 2 };
    const now = parseVnDateTime('2026-12-20 10:00');
    const bookings = [
      {
        booking_id: 'BK1',
        room_id: 'PINE_01',
        unit_no: '1',
        check_in: '2026-12-24 14:00',
        check_out: '2026-12-26 12:00',
        status: 'CONFIRMED',
      },
      {
        booking_id: 'BK2',
        room_id: 'PINE_01',
        unit_no: '2',
        check_in: '2026-12-24 14:00',
        check_out: '2026-12-26 12:00',
        status: 'HOLD',
        hold_expires_at: '2026-12-20 09:30', // expired
      },
      {
        booking_id: 'BK3',
        room_id: 'PINE_01',
        unit_no: '2',
        check_in: '2026-12-24 14:00',
        check_out: '2026-12-26 12:00',
        status: 'CANCELLED',
      },
    ];

    const res = findAvailableUnits({
      room,
      bookings,
      checkIn: '2026-12-24 14:00',
      checkOut: '2026-12-26 12:00',
      cleaningBufferHrs: 2,
      now,
    });

    assert.equal(res.available, true);
    assert.deepEqual(res.availableUnits, ['2']);
    assert.deepEqual(res.busyUnits, ['1']);
  });
});

describe('availability.js - night-by-night pricing calculation', () => {
  it('splits weekday (Mon-Thu + Sun), weekend (Fri-Sat), and holiday rules', () => {
    const room = {
      room_id: 'ROSE_01',
      weekday_price: 500000,
      weekend_price: 700000,
    };

    // 2026-12-24 is Thursday (weekday)
    // 2026-12-25 is Friday (weekend) -> overridden by Christmas holiday rule (fixed_price: 900000)
    // 2026-12-26 is Saturday (weekend) -> 700000
    // 2026-12-27 is Sunday (weekday) -> 500000
    // Check-out 2026-12-28 12:00 -> 4 nights
    const pricingRules = [
      {
        rule_id: 'NOEL_2026',
        rule_name: 'Giáng Sinh',
        room_id: '*',
        start_date: '2026-12-25',
        end_date: '2026-12-25',
        fixed_price: 900000,
        priority: 10,
        is_active: 'TRUE',
      },
    ];

    const result = calculateStayPrice({
      room,
      checkIn: '2026-12-24 14:00',
      checkOut: '2026-12-28 12:00',
      pricingRules,
    });

    assert.equal(result.nights, 4);
    assert.equal(result.totalPrice, 500000 + 900000 + 700000 + 500000);
    assert.equal(result.breakdown[0].dayType, 'weekday');
    assert.equal(result.breakdown[1].dayType, 'holiday');
    assert.equal(result.breakdown[1].ruleApplied, 'Giáng Sinh');
    assert.equal(result.breakdown[2].dayType, 'weekend');
    assert.equal(result.breakdown[3].dayType, 'weekday');
  });

  it('supports multiplier and surcharge in PRICING_RULES', () => {
    const room = {
      room_id: 'PINE_01',
      weekday_price: 600000,
      weekend_price: 800000,
    };

    // 2026-12-31 is Thursday (weekday 600k), multiplier 1.5 + surcharge 100k = 1,000,000
    const pricingRules = [
      {
        rule_name: 'New Year Eve',
        room_id: 'PINE_01',
        start_date: '2026-12-31',
        end_date: '2026-12-31',
        multiplier: 1.5,
        surcharge: 100000,
        is_active: true,
      },
    ];

    const result = calculateStayPrice({
      room,
      checkIn: '2026-12-31 14:00',
      checkOut: '2027-01-01 12:00',
      pricingRules,
    });

    assert.equal(result.nights, 1);
    assert.equal(result.totalPrice, 1000000);
  });

  it('prefers room-specific holiday rule over global rule and handles inactive rules', () => {
    const room = {
      room_id: 'VIP_01',
      weekday_price: 800000,
      weekend_price: 1000000,
    };

    const pricingRules = [
      {
        rule_name: 'Global Holiday',
        room_id: '*',
        start_date: '2026-12-24',
        end_date: '2026-12-26',
        fixed_price: 1200000,
        priority: 5,
        is_active: 'TRUE',
      },
      {
        rule_name: 'VIP Xmas Override',
        room_id: 'VIP_01',
        start_date: '2026-12-25',
        end_date: '2026-12-25',
        fixed_price: 1500000,
        priority: 5,
        is_active: 'TRUE',
      },
      {
        rule_name: 'Disabled Rule',
        room_id: 'VIP_01',
        start_date: '2026-12-24',
        end_date: '2026-12-26',
        fixed_price: 9999999,
        priority: 99,
        is_active: 'FALSE',
      },
    ];

    // 2026-12-24 (global 1.2M), 2026-12-25 (VIP override 1.5M) -> 2 nights = 2.7M
    const result = calculateStayPrice({
      room,
      checkIn: '2026-12-24 14:00',
      checkOut: '2026-12-26 12:00',
      pricingRules,
    });

    assert.equal(result.nights, 2);
    assert.equal(result.totalPrice, 2700000);
    assert.equal(result.breakdown[0].ruleApplied, 'Global Holiday');
    assert.equal(result.breakdown[1].ruleApplied, 'VIP Xmas Override');
  });
});

describe('concurrency - parallel bookings under withRoomLock', () => {
  it('assigns distinct unit_no when 2 guests book the same 2-unit room simultaneously', async () => {
    const room = { room_id: 'PINE_01', total_units: 2 };
    const inMemoryBookings = [];

    const simulateConcurrentBooking = (guestName) =>
      withRoomLock(room.room_id, async () => {
        // Simulate async Google Sheets read latency
        await new Promise((r) => setTimeout(r, 15));
        const { available, availableUnits } = findAvailableUnits({
          room,
          bookings: inMemoryBookings,
          checkIn: '2026-12-24 14:00',
          checkOut: '2026-12-26 12:00',
        });
        if (!available) return { success: false, guestName };
        const unitNo = availableUnits[0];
        // Simulate async Google Sheets append latency
        await new Promise((r) => setTimeout(r, 10));
        inMemoryBookings.push({
          booking_id: `BK-${guestName}`,
          room_id: room.room_id,
          unit_no: unitNo,
          check_in: '2026-12-24 14:00',
          check_out: '2026-12-26 12:00',
          status: 'HOLD',
        });
        return { success: true, guestName, unitNo };
      });

    const [res1, res2, res3] = await Promise.all([
      simulateConcurrentBooking('GuestA'),
      simulateConcurrentBooking('GuestB'),
      simulateConcurrentBooking('GuestC'),
    ]);

    assert.equal(res1.success, true);
    assert.equal(res2.success, true);
    assert.notEqual(res1.unitNo, res2.unitNo);
    assert.deepEqual([res1.unitNo, res2.unitNo].sort(), ['1', '2']);
    assert.equal(res3.success, false);
  });
});
