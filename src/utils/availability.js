const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

/**
 * Parse a date/time input into UTC epoch milliseconds, interpreting naive strings
 * (without timezone offset) in Asia/Ho_Chi_Minh (+07:00).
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
 * Extract calendar parts in Asia/Ho_Chi_Minh (UTC+7, no DST).
 *
 * @param {number} epochMs
 * @returns {{ year: number, month: number, day: number, dateStr: string, dayOfWeek: number }}
 */
export function getVnDateParts(epochMs) {
  const vnDate = new Date(epochMs + VN_OFFSET_MS);
  const year = vnDate.getUTCFullYear();
  const month = vnDate.getUTCMonth() + 1;
  const day = vnDate.getUTCDate();
  const dayOfWeek = vnDate.getUTCDay(); // 0=Sun, 1=Mon, ..., 5=Fri, 6=Sat

  const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, dateStr, dayOfWeek };
}

/**
 * Add calendar days to a YYYY-MM-DD string in Asia/Ho_Chi_Minh.
 *
 * @param {string} dateStr
 * @param {number} days
 * @returns {string}
 */
export function addVnDays(dateStr, days) {
  const baseMs = parseVnDateTime(dateStr);
  return getVnDateParts(baseMs + days * MS_PER_DAY).dateStr;
}

/**
 * Determine whether a booking currently blocks room inventory.
 * Ignores CANCELLED bookings and HOLD bookings whose hold_expires_at has passed.
 *
 * @param {object} booking
 * @param {number} [nowMs=Date.now()]
 * @returns {boolean}
 */
export function isBookingActive(booking, nowMs = Date.now()) {
  if (!booking) return false;
  const status = String(booking.status || '').trim().toUpperCase();

  if (status === 'CANCELLED' || status === 'CANCELED') {
    return false;
  }

  if (status === 'HOLD') {
    const expiresRaw = booking.hold_expires_at;
    if (expiresRaw !== undefined && expiresRaw !== null && String(expiresRaw).trim() !== '') {
      const expiresMs = parseVnDateTime(expiresRaw);
      if (nowMs >= expiresMs) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Exact overlap check in Asia/Ho_Chi_Minh:
 * req_in < (existing_out + cleaning_buffer_hrs) && req_out > existing_in
 *
 * @param {object} params
 * @param {string|number|Date} params.reqIn
 * @param {string|number|Date} params.reqOut
 * @param {string|number|Date} params.existingIn
 * @param {string|number|Date} params.existingOut
 * @param {number} [params.cleaningBufferHrs=2]
 * @returns {boolean}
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
 *
 * @param {object} room
 * @returns {string[]}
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
 * Find available and busy unit numbers for a room in the requested interval.
 *
 * @param {object} params
 * @param {object} params.room
 * @param {Array<object>} params.bookings
 * @param {string|number|Date} params.checkIn
 * @param {string|number|Date} params.checkOut
 * @param {number} [params.cleaningBufferHrs=2]
 * @param {number} [params.now=Date.now()]
 * @returns {{ available: boolean, availableUnits: string[], busyUnits: string[] }}
 */
export function findAvailableUnits({
  room,
  bookings = [],
  checkIn,
  checkOut,
  cleaningBufferHrs = 2,
  now = Date.now(),
}) {
  if (!room?.room_id) {
    throw new Error('room.room_id is required');
  }

  const nowMs = typeof now === 'number' ? now : parseVnDateTime(now);
  const allUnits = resolveRoomUnits(room);
  const busySet = new Set();

  const relevantBookings = bookings.filter(
    (b) => String(b.room_id).trim() === String(room.room_id).trim() && isBookingActive(b, nowMs)
  );

  for (const booking of relevantBookings) {
    const overlaps = hasScheduleOverlap({
      reqIn: checkIn,
      reqOut: checkOut,
      existingIn: booking.check_in,
      existingOut: booking.check_out,
      cleaningBufferHrs,
    });

    if (overlaps) {
      const unitNo = booking.unit_no ? String(booking.unit_no).trim() : allUnits[0];
      busySet.add(unitNo);
    }
  }

  const availableUnits = allUnits.filter((u) => !busySet.has(u));
  const busyUnits = allUnits.filter((u) => busySet.has(u));

  return {
    available: availableUnits.length > 0,
    availableUnits,
    busyUnits,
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

function doesRuleMatchDate(rule, dateStr) {
  const ruleType = String(rule.rule_type || '').trim().toUpperCase();
  if (ruleType && ruleType !== 'HOLIDAY' && !rule.start_date && !rule.date) {
    return false;
  }
  if (rule.date && String(rule.date).trim() === dateStr) {
    return true;
  }
  const start = rule.start_date ? String(rule.start_date).trim() : '';
  const end = rule.end_date ? String(rule.end_date).trim() : start;
  if (!start) return false;
  return dateStr >= start && dateStr <= end;
}

/**
 * Parse a VND currency string or number (e.g. "450.000 ₫", "450,000", 450000) into a finite number.
 *
 * @param {string|number} val
 * @param {number} [fallback=0]
 * @returns {number}
 */
export function parseVndAmount(val, fallback = 0) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  if (val === undefined || val === null) return fallback;
  const digits = String(val).replace(/[^\d-]/g, '');
  if (!digits || digits === '-') return fallback;
  const parsed = Number(digits);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Calculate total stay price night-by-night in Asia/Ho_Chi_Minh:
 * - Weekday (Mon-Thu + Sun): weekday_price (fallback base_price)
 * - Weekend (Fri-Sat): weekend_price (fallback base_price)
 * - Holiday / custom rules from PRICING_RULES (fixed_price, multiplier, surcharge)
 *
 * @param {object} params
 * @param {object} params.room
 * @param {string|number|Date} params.checkIn
 * @param {string|number|Date} params.checkOut
 * @param {Array<object>} [params.pricingRules=[]]
 * @returns {{ nights: number, totalPrice: number, breakdown: Array<{ date: string, dayOfWeek: number, dayType: string, ruleApplied: string|null, price: number }> }}
 */
export function calculateStayPrice({
  room,
  checkIn,
  checkOut,
  pricingRules = [],
}) {
  const inMs = parseVnDateTime(checkIn);
  const outMs = parseVnDateTime(checkOut);

  if (outMs <= inMs) {
    throw new Error('checkOut must be strictly after checkIn');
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

  const activeRules = (pricingRules || []).filter(
    (r) => isRuleActive(r) && doesRuleMatchRoom(r, room.room_id)
  );

  const breakdown = [];
  let totalPrice = 0;

  for (let i = 0; i < nights; i += 1) {
    const dateStr = addVnDays(inParts.dateStr, i);
    const { dayOfWeek } = getVnDateParts(parseVnDateTime(dateStr));
    // Friday (5) and Saturday (6) are weekend nights; Mon-Thu (1-4) and Sun (0) are weekday nights
    const isWeekend = dayOfWeek === 5 || dayOfWeek === 6;
    const baseNightPrice = isWeekend ? weekendPrice : weekdayPrice;

    const matchingRules = activeRules
      .filter((r) => doesRuleMatchDate(r, dateStr))
      .sort((a, b) => {
        const prioDiff = Number(b.priority || 0) - Number(a.priority || 0);
        if (prioDiff !== 0) return prioDiff;
        // Prefer room-specific rule over global rule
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
        const pct = Number(rule.value);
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

    totalPrice += finalPrice;
    breakdown.push({
      date: dateStr,
      dayOfWeek,
      dayType,
      ruleApplied,
      price: finalPrice,
    });
  }

  return {
    nights,
    totalPrice,
    breakdown,
  };
}
