import { nowMs, formatVnDateTime } from './clock.js';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

export const ROOM_MATTRESS_POLICIES = Object.freeze({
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
  'DL-THONG': {
    mattress: '1m6',
    can_add_extra_mattress: false,
    max_adults_with_extra_mattress: 2,
    policy_note:
      'Nệm 1m6, KHÔNG thể lót thêm nệm. Tối đa 2 khách.',
  },
  'DL-MAY': {
    mattress: '1m6',
    can_add_extra_mattress: false,
    max_adults_with_extra_mattress: 2,
    policy_note:
      'Nệm 1m6, KHÔNG thể lót thêm nệm. Tối đa 2 khách.',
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
  'DL-VILLA': {
    mattress: '3 phòng ngủ',
    can_add_extra_mattress: false,
    max_adults_with_extra_mattress: 6,
    policy_note: 'Nguyên căn tối đa 6 khách, sân BBQ riêng.',
  },
});

/**
 * Validate calendar date parts strictly (rejects 2027-02-29, 2026-04-31, etc.).
 */
function assertValidCalendarDate(year, month, day, originalInput) {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error(`Invalid calendar date: ${originalInput}`);
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`Non-existent calendar date: ${originalInput}`);
  }
}

/**
 * Validate customer name and Vietnamese phone number.
 *
 * @param {{ customerName?: string, phone?: string }} params
 * @returns {{ valid: boolean, error?: string, normalizedPhone?: string, normalizedName?: string }}
 */
export function validateCustomerInfo({ customerName = '', phone = '' }) {
  const normalizedName = String(customerName ?? '').trim();
  if (normalizedName.length < 2) {
    return {
      valid: false,
      error: 'Thiếu hoặc sai họ tên khách hàng (cần ít nhất 2 ký tự).',
    };
  }

  const rawPhone = String(phone ?? '').trim();
  if (!rawPhone || /[a-zA-Z]/.test(rawPhone)) {
    return {
      valid: false,
      error: 'Số điện thoại không hợp lệ (không được chứa chữ cái).',
    };
  }

  const digits = rawPhone.replace(/[\s.-]/g, '').replace(/^\+84/, '0');
  if (!/^0\d{9,10}$/.test(digits)) {
    return {
      valid: false,
      error: 'Số điện thoại không hợp lệ (cần đúng 10-11 chữ số bắt đầu bằng 0).',
    };
  }

  return {
    valid: true,
    normalizedName,
    normalizedPhone: digits,
  };
}

/**
 * Parse a date/time input into UTC epoch milliseconds, interpreting naive strings
 * (without timezone offset) in Asia/Ho_Chi_Minh (+07:00).
 * Strictly rejects impossible calendar dates (e.g. 2027-02-29, 2026-04-31).
 *
 * @param {string|number|Date} value
 * @returns {number}
 */
export function parseVnDateTime(value) {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (Number.isNaN(ms)) throw new Error(`Invalid Date: ${value}`);
    return ms;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Invalid timestamp: ${value}`);
    return value;
  }

  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid date/time value: ${value}`);
  }

  const raw = value.trim();

  // Strict check for YYYY-MM-DD prefix
  const dateMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (dateMatch) {
    const y = Number(dateMatch[1]);
    const m = Number(dateMatch[2]);
    const d = Number(dateMatch[3]);
    assertValidCalendarDate(y, m, d, value);

    if (dateMatch[4] !== undefined) {
      const hh = Number(dateMatch[4]);
      const mm = Number(dateMatch[5]);
      const ss = dateMatch[6] !== undefined ? Number(dateMatch[6]) : 0;
      if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) {
        throw new Error(`Invalid time in date/time string: ${value}`);
      }
    }
  }

  // Date-only: YYYY-MM-DD -> 00:00:00+07:00
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const ms = Date.parse(`${raw}T00:00:00+07:00`);
    if (Number.isNaN(ms)) throw new Error(`Invalid VN date: ${raw}`);
    return ms;
  }

  // Space-separated without TZ: YYYY-MM-DD HH:mm(:ss)? -> +07:00
  const normalized = raw.includes(' ') && !raw.includes('T')
    ? raw.replace(' ', 'T')
    : raw;

  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized);
  const iso = hasTimezone ? normalized : `${normalized}+07:00`;

  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid VN date/time string: ${value}`);
  }
  return ms;
}

/**
 * Extract calendar & time parts in Asia/Ho_Chi_Minh (UTC+7, no DST).
 */
export function getVnDateParts(epochMs) {
  const vnDate = new Date(epochMs + VN_OFFSET_MS);
  const year = vnDate.getUTCFullYear();
  const month = vnDate.getUTCMonth() + 1;
  const day = vnDate.getUTCDate();
  const hour = vnDate.getUTCHours();
  const minute = vnDate.getUTCMinutes();
  const dayOfWeek = vnDate.getUTCDay(); // 0=Sun, 1=Mon, ..., 5=Fri, 6=Sat

  const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return { year, month, day, hour, minute, dateStr, timeStr, dayOfWeek };
}

/**
 * Add calendar days to a YYYY-MM-DD string in Asia/Ho_Chi_Minh.
 */
export function addVnDays(dateStr, days) {
  const baseMs = parseVnDateTime(dateStr);
  return getVnDateParts(baseMs + days * MS_PER_DAY).dateStr;
}

/**
 * Determine whether a booking currently blocks room inventory.
 * Ignores CANCELLED bookings and HOLD bookings whose hold_expires_at has passed.
 * BLOCKED (Airbnb/OTA) and CONFIRMED always lock inventory.
 */
export function isBookingActive(booking, currentNowMs = nowMs()) {
  if (!booking) return false;
  const status = String(booking.status || '').trim().toUpperCase();

  if (status === 'CANCELLED' || status === 'CANCELED') {
    return false;
  }

  if (status === 'HOLD') {
    const expiresRaw = booking.hold_expires_at;
    if (expiresRaw !== undefined && expiresRaw !== null && String(expiresRaw).trim() !== '') {
      const expiresMs = parseVnDateTime(expiresRaw);
      if (currentNowMs >= expiresMs) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Exact overlap check in Asia/Ho_Chi_Minh:
 * req_in < (existing_out + cleaning_buffer_hrs) && req_out > existing_in
 */
export function hasScheduleOverlap({
  reqIn,
  reqOut,
  existingIn,
  existingOut,
  cleaningBufferHrs = 2,
}) {
  const reqInMs = parseVnDateTime(reqIn);
  const reqOutMs = parseVnDateTime(reqOut);
  const existingInMs = parseVnDateTime(existingIn);
  const existingOutMs = parseVnDateTime(existingOut);
  const bufferMs = Number(cleaningBufferHrs || 0) * MS_PER_HOUR;

  if (reqOutMs <= reqInMs) {
    throw new Error('reqOut must be strictly after reqIn');
  }

  return reqInMs < (existingOutMs + bufferMs) && reqOutMs > existingInMs;
}

/**
 * Resolve unit identifiers for a room.
 */
export function resolveRoomUnits(room) {
  if (Array.isArray(room?.units) && room.units.length > 0) {
    return room.units.map((u) => String(u).trim()).filter(Boolean);
  }
  if (typeof room?.units === 'string' && room.units.trim()) {
    return room.units.split(',').map((u) => u.trim()).filter(Boolean);
  }
  const total = Number(room?.total_units || 1);
  const count = Number.isFinite(total) && total > 0 ? Math.floor(total) : 1;
  return Array.from({ length: count }, (_, idx) => String(idx + 1));
}

/**
 * Resolve cleaning buffer hours for a room.
 */
export function resolveRoomBufferHrs(room, explicitBufferHrs) {
  if (explicitBufferHrs !== undefined && explicitBufferHrs !== null && explicitBufferHrs !== '') {
    return Number(explicitBufferHrs);
  }
  if (room?.cleaning_buffer_hrs !== undefined && room?.cleaning_buffer_hrs !== null && String(room.cleaning_buffer_hrs).trim() !== '') {
    const parsed = Number(room.cleaning_buffer_hrs);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return Number(process.env.CLEANING_BUFFER_HRS || 2);
}

/**
 * Resolve standard max_guests and max allowed guests (with extra mattress policy).
 */
export function getRoomGuestLimits(room) {
  const roomIdKey = String(room?.room_id || '').trim();
  const baseMax = Number(room?.max_guests || 0) > 0 ? Number(room.max_guests) : 2;
  const policy = ROOM_MATTRESS_POLICIES[roomIdKey] || null;
  const absoluteMax = Math.max(baseMax, policy?.max_adults_with_extra_mattress || baseMax);
  return {
    baseMaxGuests: baseMax,
    maxAllowedGuests: absoluteMax,
    mattressPolicy: policy,
  };
}

/**
 * Find available and busy unit numbers for a room in the requested interval.
 * Respects per-room cleaning_buffer_hrs and provides suggestedCheckIn when blocked by buffer/overlap.
 */
export function findAvailableUnits({
  room,
  bookings = [],
  checkIn,
  checkOut,
  cleaningBufferHrs,
  now = nowMs(),
}) {
  if (!room?.room_id) {
    throw new Error('room.room_id is required');
  }

  const reqInMs = parseVnDateTime(checkIn);
  const reqOutMs = parseVnDateTime(checkOut);
  if (reqOutMs <= reqInMs) {
    throw new Error('reqOut must be strictly after reqIn');
  }

  const effectiveBufferHrs = resolveRoomBufferHrs(room, cleaningBufferHrs);
  const bufferMs = effectiveBufferHrs * MS_PER_HOUR;
  const currentNowMs = typeof now === 'number' ? now : parseVnDateTime(now);
  const allUnits = resolveRoomUnits(room);
  const busySet = new Set();
  const earliestFreeCandidates = [];

  const relevantBookings = bookings.filter(
    (b) => String(b.room_id).trim() === String(room.room_id).trim() && isBookingActive(b, currentNowMs)
  );

  for (const booking of relevantBookings) {
    const overlaps = hasScheduleOverlap({
      reqIn: checkIn,
      reqOut: checkOut,
      existingIn: booking.check_in,
      existingOut: booking.check_out,
      cleaningBufferHrs: effectiveBufferHrs,
    });

    if (overlaps) {
      const unitNo = booking.unit_no ? String(booking.unit_no).trim() : allUnits[0];
      busySet.add(unitNo);

      const existingOutMs = parseVnDateTime(booking.check_out);
      const readyMs = existingOutMs + bufferMs;
      if (readyMs > reqInMs) {
        earliestFreeCandidates.push(readyMs);
      }
    }
  }

  const availableUnits = allUnits.filter((u) => !busySet.has(u));
  const busyUnits = allUnits.filter((u) => busySet.has(u));

  let suggestedCheckIn;
  if (availableUnits.length === 0 && earliestFreeCandidates.length > 0) {
    const soonestMs = Math.min(...earliestFreeCandidates);
    suggestedCheckIn = formatVnDateTime(soonestMs).slice(0, 16); // YYYY-MM-DD HH:mm
  }

  return {
    available: availableUnits.length > 0,
    availableUnits,
    busyUnits,
    cleaningBufferHrs: effectiveBufferHrs,
    ...(suggestedCheckIn ? { suggestedCheckIn } : {}),
  };
}

function isRuleActive(rule) {
  if (rule.is_active === undefined || rule.is_active === null || rule.is_active === '') {
    return true;
  }
  if (typeof rule.is_active === 'boolean') return rule.is_active;
  const val = String(rule.is_active).trim().toUpperCase();
  return val === 'TRUE' || val === '1' || val === 'YES';
}

function doesRuleMatchRoom(rule, roomId) {
  const target = String(rule.room_id || '').trim();
  return !target || target === '*' || target.toUpperCase() === 'ALL' || target === String(roomId).trim();
}

function isIsoDateOnly(str) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(str || '').trim());
}

function isTimeOnly(str) {
  return /^\d{1,2}:\d{2}$/.test(String(str || '').trim());
}

function toMinutes(timeStr) {
  const [h, m] = String(timeStr).trim().split(':').map(Number);
  return h * 60 + m;
}

function parsePercentValue(val) {
  const cleaned = String(val ?? '').replace('%', '').trim();
  if (!cleaned) return NaN;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : NaN;
}

function extractRuleTimeWindow(rule, ruleType) {
  const start = String(rule.start_date || '').trim();
  const end = String(rule.end_date || '').trim();
  if (isTimeOnly(start) && isTimeOnly(end)) {
    return { startMin: toMinutes(start), endMin: toMinutes(end), isExplicit: true };
  }

  const note = String(rule.note || '');
  const rangeMatch = note.match(
    /(\d{1,2})(?:h|:(\d{2}))?\s*(?:-|–|—|đến|tới|->)\s*(\d{1,2})(?:h|:(\d{2}))?/i
  );
  if (rangeMatch) {
    const sH = Number(rangeMatch[1]);
    const sM = rangeMatch[2] ? Number(rangeMatch[2]) : 0;
    const eH = Number(rangeMatch[3]);
    const eM = rangeMatch[4] ? Number(rangeMatch[4]) : 0;
    if (sH <= 23 && eH <= 23 && sM <= 59 && eM <= 59) {
      return { startMin: sH * 60 + sM, endMin: eH * 60 + eM, isExplicit: true };
    }
  }

  const beforeMatch = note.match(/trước\s*(\d{1,2})(?:h|:(\d{2}))?/i);
  if (beforeMatch) {
    const eH = Number(beforeMatch[1]);
    const eM = beforeMatch[2] ? Number(beforeMatch[2]) : 0;
    if (eH <= 23 && eM <= 59) {
      return { startMin: 0, endMin: eH * 60 + eM, isExplicit: true };
    }
  }

  const afterMatch = note.match(/sau\s*(\d{1,2})(?:h|:(\d{2}))?/i);
  if (afterMatch) {
    const sH = Number(afterMatch[1]);
    const sM = afterMatch[2] ? Number(afterMatch[2]) : 0;
    if (sH <= 23 && sM <= 59) {
      return { startMin: sH * 60 + sM, endMin: 23 * 60 + 59, isExplicit: true };
    }
  }

  if (ruleType === 'EARLY_CHECKIN') {
    return { startMin: 0, endMin: 14 * 60, isExplicit: false };
  }
  if (ruleType === 'LATE_CHECKOUT') {
    return { startMin: 12 * 60, endMin: 23 * 60 + 59, isExplicit: false };
  }
  return null;
}

/**
 * Check if a HOLIDAY (or untyped date-range) rule matches a calendar date.
 * Explicitly excludes EARLY_CHECKIN / LATE_CHECKOUT / EXTRA_GUEST rules and non-YYYY-MM-DD ranges.
 */
function doesRuleMatchDate(rule, dateStr) {
  const ruleType = String(rule.rule_type || '').trim().toUpperCase();
  if (ruleType && ruleType !== 'HOLIDAY') {
    return false;
  }
  if (rule.date && isIsoDateOnly(rule.date) && String(rule.date).trim() === dateStr) {
    return true;
  }
  const start = rule.start_date ? String(rule.start_date).trim() : '';
  const end = rule.end_date ? String(rule.end_date).trim() : start;
  if (!isIsoDateOnly(start) || !isIsoDateOnly(end)) return false;
  return dateStr >= start && dateStr <= end;
}

/**
 * Match a time-of-day surcharge rule (EARLY_CHECKIN / LATE_CHECKOUT).
 * Supports HH:mm in start_date/end_date, time ranges parsed from note, or generic fallback rules.
 */
function findMatchingTimeRule(rules, ruleType, roomId, timeStr) {
  const targetMin = toMinutes(timeStr);
  const candidates = rules
    .filter((r) => {
      if (!isRuleActive(r)) return false;
      if (String(r.rule_type || '').trim().toUpperCase() !== ruleType) return false;
      if (!doesRuleMatchRoom(r, roomId)) return false;
      return true;
    })
    .map((r) => {
      const win = extractRuleTimeWindow(r, ruleType);
      if (!win) return null;
      const inRange =
        ruleType === 'EARLY_CHECKIN'
          ? targetMin >= win.startMin && (targetMin < win.endMin || win.endMin >= 23 * 60 + 59)
          : targetMin >= win.startMin && targetMin <= win.endMin;
      const boundaryFallback =
        ruleType === 'EARLY_CHECKIN' && targetMin === win.endMin;
      if (!inRange && !boundaryFallback) return null;
      const isRoomSpecific =
        r.room_id && r.room_id !== '*' && String(r.room_id).toUpperCase() !== 'ALL' ? 1 : 0;
      return { rule: r, win, inRange, isRoomSpecific };
    })
    .filter(Boolean)
    .sort((a, b) => {
      // Prefer strict inRange match over boundaryFallback
      if (a.inRange !== b.inRange) return a.inRange ? -1 : 1;
      // Prefer explicit time window over generic fallback
      if (a.win.isExplicit !== b.win.isExplicit) return a.win.isExplicit ? -1 : 1;
      // Prefer room-specific rule over ALL
      if (b.isRoomSpecific !== a.isRoomSpecific) return b.isRoomSpecific - a.isRoomSpecific;
      // At exact boundary (e.g. 18:00 for LATE_CHECKOUT), prefer the earlier window
      if (ruleType === 'LATE_CHECKOUT' && a.win.startMin !== b.win.startMin) {
        return a.win.startMin - b.win.startMin;
      }
      // Prefer narrower window
      const aSpan = a.win.endMin - a.win.startMin;
      const bSpan = b.win.endMin - b.win.startMin;
      return aSpan - bSpan;
    });

  return candidates[0]?.rule || null;
}

/**
 * Parse a VND currency string or number (e.g. "450.000 ₫", "450,000", 450000) into a finite number.
 */
export function parseVndAmount(val, fallback = 0) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  if (val === undefined || val === null) return fallback;
  const digits = String(val).replace(/[^\d-]/g, '');
  if (!digits || digits === '-') return fallback;
  const parsed = Number(digits);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function computeRuleSurcharge(rule, basePrice) {
  if (!rule) return 0;
  const sType = String(rule.surcharge_type || '').trim().toUpperCase();
  if (sType === 'PERCENT' && rule.value !== undefined && String(rule.value).trim() !== '') {
    const pct = parsePercentValue(rule.value);
    return Number.isFinite(pct) ? Math.round((basePrice * pct) / 100) : 0;
  }
  if (sType === 'FIXED' && rule.value !== undefined && String(rule.value).trim() !== '') {
    return parseVndAmount(rule.value, 0);
  }
  return 0;
}

/**
 * Calculate total stay price night-by-night in Asia/Ho_Chi_Minh:
 * - Weekday (Mon-Thu + Sun): price_weekday / weekday_price / base_price
 * - Weekend (Fri-Sat): price_weekend / weekend_price / base_price
 * - Holiday rules (HOLIDAY) from PRICING_RULES (fixed_price, PERCENT, FIXED, multiplier, surcharge)
 * - EARLY_CHECKIN (< 14:00) & LATE_CHECKOUT (> 12:00) surcharges
 * - EXTRA_GUEST surcharge when guests > room.max_guests
 */
export function calculateStayPrice({
  room,
  checkIn,
  checkOut,
  guests = 1,
  pricingRules = [],
  enforceGuestLimit = false,
}) {
  const inMs = parseVnDateTime(checkIn);
  const outMs = parseVnDateTime(checkOut);

  if (outMs <= inMs) {
    throw new Error('checkOut must be strictly after checkIn');
  }

  const guestCount = Number(guests) > 0 ? Number(guests) : 1;
  const { baseMaxGuests, maxAllowedGuests } = getRoomGuestLimits(room);
  if (enforceGuestLimit && guestCount > maxAllowedGuests) {
    throw new Error(
      `Phòng ${room.room_name || room.room_id} chỉ nhận tối đa ${maxAllowedGuests} khách (yêu cầu ${guestCount} khách).`
    );
  }

  const inParts = getVnDateParts(inMs);
  const outParts = getVnDateParts(outMs);

  const inDayMs = parseVnDateTime(inParts.dateStr);
  const outDayMs = parseVnDateTime(outParts.dateStr);
  const diffDays = Math.round((outDayMs - inDayMs) / MS_PER_DAY);
  const nights = Math.max(1, diffDays);

  const weekdayPrice = parseVndAmount(
    room.weekday_price ?? room.price_weekday ?? room.base_price,
    0
  );
  const weekendPrice = parseVndAmount(
    room.weekend_price ?? room.price_weekend ?? room.base_price,
    weekdayPrice
  );

  const activeHolidayRules = (pricingRules || []).filter(
    (r) => isRuleActive(r) && doesRuleMatchRoom(r, room.room_id)
  );

  const breakdown = [];
  let baseRoomTotal = 0;

  for (let i = 0; i < nights; i += 1) {
    const dateStr = addVnDays(inParts.dateStr, i);
    const { dayOfWeek } = getVnDateParts(parseVnDateTime(dateStr));
    // Friday (5) and Saturday (6) are weekend nights; Mon-Thu (1-4) and Sun (0) are weekday nights
    const isWeekend = dayOfWeek === 5 || dayOfWeek === 6;
    const baseNightPrice = isWeekend ? weekendPrice : weekdayPrice;

    const matchingRules = activeHolidayRules
      .filter((r) => doesRuleMatchDate(r, dateStr))
      .sort((a, b) => {
        const prioDiff = Number(b.priority || 0) - Number(a.priority || 0);
        if (prioDiff !== 0) return prioDiff;
        const aSpecific = a.room_id && a.room_id !== '*' && String(a.room_id).toUpperCase() !== 'ALL' ? 1 : 0;
        const bSpecific = b.room_id && b.room_id !== '*' && String(b.room_id).toUpperCase() !== 'ALL' ? 1 : 0;
        return bSpecific - aSpecific;
      });

    let finalPrice = baseNightPrice;
    let ruleApplied = null;
    let dayType = isWeekend ? 'weekend' : 'weekday';

    if (matchingRules.length > 0) {
      const rule = matchingRules[0];
      ruleApplied = rule.rule_name || rule.name || rule.rule_id || rule.rule_type || 'HOLIDAY_RULE';
      dayType = 'holiday';

      if (rule.fixed_price !== undefined && rule.fixed_price !== null && String(rule.fixed_price).trim() !== '') {
        finalPrice = parseVndAmount(rule.fixed_price, finalPrice);
      } else if (String(rule.surcharge_type || '').trim().toUpperCase() === 'PERCENT' && rule.value !== undefined && String(rule.value).trim() !== '') {
        const pct = parsePercentValue(rule.value);
        if (Number.isFinite(pct)) {
          finalPrice = Math.round(finalPrice * (1 + pct / 100));
        }
      } else if (String(rule.surcharge_type || '').trim().toUpperCase() === 'FIXED' && rule.value !== undefined && String(rule.value).trim() !== '') {
        finalPrice += parseVndAmount(rule.value, 0);
      } else {
        if (rule.multiplier !== undefined && rule.multiplier !== null && String(rule.multiplier).trim() !== '') {
          finalPrice = Math.round(finalPrice * Number(rule.multiplier));
        }
        if (rule.surcharge !== undefined && rule.surcharge !== null && String(rule.surcharge).trim() !== '') {
          finalPrice += parseVndAmount(rule.surcharge, 0);
        }
      }
    }

    baseRoomTotal += finalPrice;
    breakdown.push({
      date: dateStr,
      dayOfWeek,
      dayType,
      ruleApplied,
      price: finalPrice,
    });
  }

  // Extra guest surcharge (guests > baseMaxGuests)
  let extraGuestSurcharge = 0;
  const extraGuests = Math.max(0, guestCount - baseMaxGuests);
  if (extraGuests > 0) {
    const extraRule = (pricingRules || [])
      .filter(
        (r) =>
          isRuleActive(r) &&
          String(r.rule_type || '').trim().toUpperCase() === 'EXTRA_GUEST' &&
          doesRuleMatchRoom(r, room.room_id)
      )
      .sort((a, b) => {
        const aSpec = a.room_id && a.room_id !== '*' && String(a.room_id).toUpperCase() !== 'ALL' ? 1 : 0;
        const bSpec = b.room_id && b.room_id !== '*' && String(b.room_id).toUpperCase() !== 'ALL' ? 1 : 0;
        return bSpec - aSpec;
      })[0];
    if (extraRule) {
      const perGuestPerNight = parseVndAmount(extraRule.value, 0);
      extraGuestSurcharge = extraGuests * perGuestPerNight * nights;
    }
  }

  // Early check-in surcharge (strictly before 14:00)
  let earlyCheckInSurcharge = 0;
  if (toMinutes(inParts.timeStr) < toMinutes('14:00')) {
    const earlyRule = findMatchingTimeRule(
      pricingRules || [],
      'EARLY_CHECKIN',
      room.room_id,
      inParts.timeStr
    );
    if (earlyRule) {
      earlyCheckInSurcharge = computeRuleSurcharge(earlyRule, breakdown[0]?.price || weekdayPrice);
    }
  }

  // Late check-out surcharge (strictly after 12:00)
  let lateCheckOutSurcharge = 0;
  if (toMinutes(outParts.timeStr) > toMinutes('12:00')) {
    const lateRule = findMatchingTimeRule(
      pricingRules || [],
      'LATE_CHECKOUT',
      room.room_id,
      outParts.timeStr
    );
    if (lateRule) {
      lateCheckOutSurcharge = computeRuleSurcharge(
        lateRule,
        breakdown[breakdown.length - 1]?.price || weekdayPrice
      );
    }
  }

  const totalPrice =
    baseRoomTotal + extraGuestSurcharge + earlyCheckInSurcharge + lateCheckOutSurcharge;
  const depositPctRaw = Number(room.deposit_pct);
  const depositPct = Number.isFinite(depositPctRaw) && depositPctRaw > 0 ? depositPctRaw : 50;
  const depositAmount = Math.round((totalPrice * depositPct) / 100);

  return {
    nights,
    baseRoomTotal,
    extraGuestSurcharge,
    earlyCheckInSurcharge,
    lateCheckOutSurcharge,
    totalPrice,
    depositPct,
    depositAmount,
    breakdown,
  };
}
