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
      '2 nệm 1m2 ghép thành nệm 2m4, sức chứa chuẩn 4 người lớn; có thể lót thêm 1 nệm 1m2 dưới sàn để ở tối đa 5 người lớn (có phụ thu người ở thêm).',
  },
  'DOI-4NG': {
    mattress: '2 nệm 1m8 ghép 3m6',
    can_add_extra_mattress: false,
    max_adults_with_extra_mattress: 5,
    policy_note:
      '2 nệm 1m8 ghép thành nệm 3m6, sức chứa chuẩn và tối đa 5 người lớn (KHÔNG lót thêm nệm vì nệm 3m6 đã rất rộng).',
  },
  'DL-VILLA': {
    mattress: '3 phòng ngủ',
    can_add_extra_mattress: false,
    max_adults_with_extra_mattress: 6,
    policy_note: 'Nguyên căn tối đa 6 khách, sân BBQ riêng.',
  },
});

export const UNIT_FLOOR_TIERS = Object.freeze({
  201: { tier: 'floor2', label: 'Tầng 2 (trên cao nhất)', isHighFloor: true },
  202: { tier: 'floor2', label: 'Tầng 2 (trên cao nhất)', isHighFloor: true },
  203: { tier: 'floor2', label: 'Tầng 2 (trên cao nhất)', isHighFloor: true },
  102: { tier: 'floor1', label: 'Tầng 1 (trên cao)', isHighFloor: true },
  B101: { tier: 'lower', label: 'Tầng dưới', isHighFloor: false },
  B102: { tier: 'lower', label: 'Tầng dưới', isHighFloor: false },
  B103: { tier: 'lower', label: 'Tầng dưới', isHighFloor: false },
  B201: { tier: 'lowest', label: 'Tầng thấp nhất', isHighFloor: false },
  B202: { tier: 'lowest', label: 'Tầng thấp nhất', isHighFloor: false },
});

export const DEFAULT_ROOM_UNITS = Object.freeze({
  'DON-TC': ['202', 'B102', 'B202'],
  'DON-VD': ['203', '102', 'B103'],
  'DON-LUX': ['B201'],
  'DOI-3NG': ['B101'],
  'DOI-4NG': ['201'],
});

export function getUnitFloorInfo(unitCode) {
  const key = String(unitCode || '').trim().toUpperCase();
  return UNIT_FLOOR_TIERS[key] || null;
}

export function isHighFloorUnit(unitCode) {
  return Boolean(getUnitFloorInfo(unitCode)?.isHighFloor);
}

export const ROOM_FLOOR_POLICIES = Object.freeze({
  'DOI-4NG': {
    floor_location: 'Tầng 2 (trên cao nhất)',
    has_multiple_floors: false,
    fixed_high_floor: true,
  },
  'DOI-3NG': {
    floor_location: 'Tầng dưới',
    has_multiple_floors: false,
    fixed_high_floor: false,
  },
  'DON-LUX': {
    floor_location: 'Tầng thấp nhất',
    has_multiple_floors: false,
    fixed_high_floor: false,
  },
  'DON-TC': {
    floor_location: 'Có ở nhiều tầng (tầng 2, tầng dưới và tầng thấp nhất)',
    has_multiple_floors: true,
    min_units_for_high_floor: 2,
  },
  'DON-VD': {
    floor_location: 'Có ở nhiều tầng (tầng 2, tầng 1 và tầng dưới)',
    has_multiple_floors: true,
    min_units_for_high_floor: 2,
  },
});

const HIGH_FLOOR_AVAILABLE_NOTE =
  'Còn phòng ở tầng 1 hoặc tầng 2 của hạng phòng này: nếu khách yêu cầu phòng cao, báo khách "để em sắp xếp phòng trên cao cho mình" (TUYỆT ĐỐI KHÔNG ghi mã/số phòng như 102, 201, 202, 203).';
const HIGH_FLOOR_SOLD_OUT_NOTE =
  'Hạng phòng này chỉ còn phòng tầng dưới/tầng thấp nhất (hoặc đã có khách đặt hết phòng cao): nếu khách yêu cầu phòng cao, PHẢI báo "đã có khách đặt hết phòng cao" (chỉ còn phòng tầng dưới/tầng thấp), TUYỆT ĐỐI KHÔNG ghi mã/số phòng như B101, B102, B103, B201, B202.';

/**
 * Resolve floor location and high-floor availability note for a room type.
 * Supports BOTH real unit arrays (e.g. ['102', 'B103']) synced from GoHost
 * and legacy numeric counts (e.g. 2) for fallback when unit codes are unknown.
 */
export function getRoomFloorAvailability(
  roomId,
  availableUnitsOrCount = 0,
  { unassignedBusyCount = 0 } = {}
) {
  const key = String(roomId || '').trim().toUpperCase();
  const policy = ROOM_FLOOR_POLICIES[key];
  if (!policy) return null;

  if (policy.has_multiple_floors) {
    const isArray = Array.isArray(availableUnitsOrCount);
    const availableUnits = isArray
      ? availableUnitsOrCount.map((u) => String(u || '').trim().toUpperCase()).filter(Boolean)
      : [];
    const freeCount = isArray ? availableUnits.length : Number(availableUnitsOrCount) || 0;
    const minRequired = policy.min_units_for_high_floor || 2;
    const hasNamedFloorCodes = isArray && availableUnits.some((u) => Boolean(getUnitFloorInfo(u)));

    if (hasNamedFloorCodes) {
      const freeHighUnits = availableUnits.filter(isHighFloorUnit);
      const floorLabels = [];
      for (const u of availableUnits) {
        const lbl = getUnitFloorInfo(u)?.label;
        if (lbl && !floorLabels.includes(lbl)) floorLabels.push(lbl);
      }
      const highAvailable =
        unassignedBusyCount === 0
          ? freeHighUnits.length > 0
          : freeHighUnits.length > 0 && freeCount >= minRequired;
      return {
        floor_location: policy.floor_location,
        high_floor_available: highAvailable,
        available_floor_tiers: floorLabels,
        high_floor_note: highAvailable ? HIGH_FLOOR_AVAILABLE_NOTE : HIGH_FLOOR_SOLD_OUT_NOTE,
      };
    }

    if (freeCount >= minRequired) {
      return {
        floor_location: policy.floor_location,
        high_floor_available: true,
        high_floor_note: HIGH_FLOOR_AVAILABLE_NOTE,
      };
    }
    return {
      floor_location: policy.floor_location,
      high_floor_available: false,
      high_floor_note: HIGH_FLOOR_SOLD_OUT_NOTE,
    };
  }

  if (key === 'DOI-4NG') {
    return {
      floor_location: policy.floor_location,
      high_floor_available: true,
      high_floor_note:
        'Phòng Double Lớn nằm ở tầng 2 (tầng trên cao nhất). TUYỆT ĐỐI KHÔNG ghi số phòng 201 ra cho khách.',
    };
  }
  if (key === 'DOI-3NG') {
    return {
      floor_location: policy.floor_location,
      high_floor_available: false,
      high_floor_note:
        'Phòng Double Nhỏ nằm ở tầng dưới. TUYỆT ĐỐI KHÔNG ghi mã phòng B101 ra cho khách.',
    };
  }
  return {
    floor_location: policy.floor_location,
    high_floor_available: false,
    high_floor_note:
      'Phòng Luxury nằm ở tầng thấp nhất. TUYỆT ĐỐI KHÔNG ghi mã phòng B201 ra cho khách.',
  };
}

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

  // Reject obvious placeholder/dummy phone numbers often invented when customer only sent their name
  if (/^0\d0{7,8}$/.test(digits) || /^0(\d)\1{8,9}$/.test(digits)) {
    return {
      valid: false,
      error: 'Số điện thoại không hợp lệ (đây là số giả/mặc định, vui lòng hỏi lại SĐT thật của khách).',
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

  let raw = value.trim();

  // Support DD/MM/YYYY and DD/MM/YYYY HH:mm(:ss)? -> YYYY-MM-DD...
  const dmyMatch = raw.match(
    /^(\d{2})\/(\d{2})\/(\d{4})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (dmyMatch) {
    const [, dd, mm, yyyy, hh, min, ss] = dmyMatch;
    const datePart = `${yyyy}-${mm}-${dd}`;
    if (hh !== undefined) {
      raw = `${datePart} ${hh}:${min}${ss !== undefined ? `:${ss}` : ''}`;
    } else {
      raw = datePart;
    }
  }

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

function formatPartsWithYear(parts, year) {
  const dateStr = `${year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
  return `${dateStr} ${parts.timeStr}`;
}

/**
 * Automatically roll past stay dates forward to the next year (in Asia/Ho_Chi_Minh).
 * Example: on 2026-12-22, "2026-01-16 14:00 -> 2026-01-18 12:00" becomes
 * "2027-01-16 14:00 -> 2027-01-18 12:00".
 * Same-day bookings (check-in date === today) keep the current year.
 * Cross-year bookings with inverted year (2026-12-30 -> 2026-01-02) roll check-out to 2027-01-02.
 */
export function normalizeFutureStayDates({ checkIn, checkOut, now = nowMs() }) {
  const rawInMs = parseVnDateTime(checkIn);
  const rawOutMs = parseVnDateTime(checkOut);
  const currentNowMs = typeof now === 'number' ? now : parseVnDateTime(now);

  const todayDateStr = getVnDateParts(currentNowMs).dateStr;
  const inParts = getVnDateParts(rawInMs);
  const outParts = getVnDateParts(rawOutMs);

  let targetInYear = inParts.year;
  let normalizedIn = checkIn;
  let normalizedInMs = rawInMs;

  if (inParts.dateStr < todayDateStr) {
    while (true) {
      targetInYear += 1;
      const candidateStr = formatPartsWithYear(inParts, targetInYear);
      const candidateMs = parseVnDateTime(candidateStr);
      if (getVnDateParts(candidateMs).dateStr >= todayDateStr) {
        normalizedIn = candidateStr;
        normalizedInMs = candidateMs;
        break;
      }
    }
  }

  const yearDelta = targetInYear - inParts.year;
  let targetOutYear = outParts.year <= inParts.year ? outParts.year + yearDelta : outParts.year;
  let normalizedOut = yearDelta > 0 && outParts.year <= inParts.year
    ? formatPartsWithYear(outParts, targetOutYear)
    : checkOut;
  let normalizedOutMs = parseVnDateTime(normalizedOut);

  if (normalizedOutMs <= normalizedInMs && outParts.month < inParts.month) {
    targetOutYear = targetInYear + 1;
    normalizedOut = formatPartsWithYear(outParts, targetOutYear);
    normalizedOutMs = parseVnDateTime(normalizedOut);
  }

  return {
    checkIn: normalizedIn,
    checkOut: normalizedOut,
    inMs: normalizedInMs,
    outMs: normalizedOutMs,
    rolledForward: normalizedIn !== checkIn || normalizedOut !== checkOut,
  };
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

function normalizeBookingDateTime(value, defaultTime) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  const dmyDateOnly = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dmyDateOnly) {
    return `${dmyDateOnly[3]}-${dmyDateOnly[2]}-${dmyDateOnly[1]} ${defaultTime}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed} ${defaultTime}`;
  }
  return trimmed;
}

function normalizeBookingInterval(booking) {
  return {
    checkIn: normalizeBookingDateTime(booking.check_in, '14:00'),
    checkOut: normalizeBookingDateTime(booking.check_out, '12:00'),
  };
}

function computeBusyUnitsForWindow({
  allUnits,
  normalizedBookings,
  reqInMs,
  reqOutMs,
  bufferMs,
}) {
  const busySet = new Set();
  const explicitBusyUnits = [];
  const unassignedIntervals = [];
  const earliestFreeCandidates = [];

  for (const item of normalizedBookings) {
    const readyMs = item.existingOutMs + bufferMs;
    const overlaps = reqInMs < readyMs && reqOutMs > item.existingInMs;
    if (!overlaps) continue;

    const unitNorm = item.unitNo ? String(item.unitNo).trim().toUpperCase() : '';
    const matchedUnit = unitNorm
      ? allUnits.find((u) => String(u).trim().toUpperCase() === unitNorm)
      : null;

    if (matchedUnit && !busySet.has(matchedUnit)) {
      busySet.add(matchedUnit);
      explicitBusyUnits.push(matchedUnit);
    } else {
      unassignedIntervals.push({ start: item.existingInMs, end: readyMs });
    }

    if (readyMs > reqInMs) {
      earliestFreeCandidates.push(readyMs);
    }
  }

  // Interval Track Packing for unassigned/blank/duplicate unit_no bookings:
  // Back-to-back non-overlapping OTA stays pack onto the same virtual unit
  // instead of falsely consuming separate physical units.
  let unassignedBusyCount = 0;
  if (unassignedIntervals.length > 0) {
    unassignedIntervals.sort((a, b) => a.start - b.start || a.end - b.end);
    const trackEnds = [];
    for (const seg of unassignedIntervals) {
      let placed = false;
      for (let i = 0; i < trackEnds.length; i += 1) {
        if (trackEnds[i] <= seg.start) {
          trackEnds[i] = seg.end;
          placed = true;
          break;
        }
      }
      if (!placed) {
        trackEnds.push(seg.end);
      }
    }

    unassignedBusyCount = trackEnds.length;
    let remaining = unassignedBusyCount;
    // Pack lower-floor units first when named floor units exist so explicitly unbooked
    // high-floor units remain identifiable (while still conservatively flagging unassignedBusyCount > 0).
    const packingOrder = allUnits.some((u) => Boolean(getUnitFloorInfo(u)))
      ? [
          ...allUnits.filter((u) => !isHighFloorUnit(u)),
          ...allUnits.filter((u) => isHighFloorUnit(u)),
        ]
      : allUnits;

    for (const unit of packingOrder) {
      if (remaining <= 0) break;
      if (!busySet.has(unit)) {
        busySet.add(unit);
        remaining -= 1;
      }
    }
  }

  return { busySet, explicitBusyUnits, unassignedBusyCount, earliestFreeCandidates };
}

/**
 * Find available and busy unit numbers for a room in the requested interval.
 * Respects per-room cleaning_buffer_hrs, handles blank/duplicate manual unit_no
 * via overflow locking, and provides suggestedCheckIn only for same-day buffer conflicts.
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

  const relevantBookings = bookings.filter(
    (b) => String(b.room_id).trim() === String(room.room_id).trim() && isBookingActive(b, currentNowMs)
  );

  const normalizedBookings = relevantBookings.map((booking) => {
    const interval = normalizeBookingInterval(booking);
    return {
      unitNo: booking.unit_no ? String(booking.unit_no).trim() : '',
      existingInMs: parseVnDateTime(interval.checkIn),
      existingOutMs: parseVnDateTime(interval.checkOut),
    };
  });

  const {
    busySet,
    explicitBusyUnits,
    unassignedBusyCount,
    earliestFreeCandidates,
  } = computeBusyUnitsForWindow({
    allUnits,
    normalizedBookings,
    reqInMs,
    reqOutMs,
    bufferMs,
  });

  const availableUnits = allUnits.filter((u) => !busySet.has(u));
  const busyUnits = allUnits.filter((u) => busySet.has(u));

  let suggestedCheckIn;
  if (availableUnits.length === 0 && earliestFreeCandidates.length > 0) {
    const soonestMs = Math.min(...earliestFreeCandidates);
    const sameDay =
      getVnDateParts(soonestMs).dateStr === getVnDateParts(reqInMs).dateStr;
    if (sameDay && soonestMs < reqOutMs) {
      const recheck = computeBusyUnitsForWindow({
        allUnits,
        normalizedBookings,
        reqInMs: soonestMs,
        reqOutMs,
        bufferMs,
      });
      if (recheck.busySet.size < allUnits.length) {
        suggestedCheckIn = formatVnDateTime(soonestMs).slice(0, 16); // YYYY-MM-DD HH:mm
      }
    }
  }

  return {
    available: availableUnits.length > 0,
    availableUnits,
    busyUnits,
    explicitBusyUnits,
    unassignedBusyCount,
    cleaningBufferHrs: effectiveBufferHrs,
    ...(suggestedCheckIn ? { suggestedCheckIn } : {}),
  };
}

/**
 * Normalize Vietnamese text for accent-insensitive matching and common sheet typos.
 */
export function normalizeViText(str) {
  return String(str ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/\bdoulbe\b/g, 'double')
    .replace(/\s+/g, ' ');
}

const DOUBLE_CATEGORY_QUERIES = new Set([
  'phong doi',
  'doi',
  'double',
  'hang phong doi',
  'phong double',
]);

const SINGLE_CATEGORY_QUERIES = new Set([
  'phong don',
  'don',
  'single',
  'hang phong don',
]);

export const GALLERY_MEDIA_IDS = new Set([
  'CANH-QUAN',
  'SAN-THUONG',
  'KHU-CHUNG',
  'SAN-VUON',
  'KHU-BBQ',
  'PARKING',
  'THUE-XE-MAY',
]);

/**
 * Return true when a row in ROOMS represents a non-bookable gallery/common-area media entry
 * (e.g., CANH-QUAN, SAN-THUONG, GALLERY-*, MEDIA-*, or total_units <= 0).
 */
export function isGalleryMediaItem(room) {
  if (!room) return false;
  const idUpper = String(room.room_id || '').trim().toUpperCase();
  if (
    GALLERY_MEDIA_IDS.has(idUpper) ||
    idUpper.startsWith('GALLERY-') ||
    idUpper.startsWith('MEDIA-')
  ) {
    return true;
  }
  const rawUnits = room.total_units;
  if (rawUnits !== undefined && rawUnits !== null && String(rawUnits).trim() !== '') {
    const parsedUnits = Number(rawUnits);
    if (Number.isFinite(parsedUnits) && parsedUnits <= 0) {
      return true;
    }
  }
  return false;
}

/**
 * Return true when a row in ROOMS is an active, bookable accommodation room.
 */
export function isBookableRoom(room) {
  if (!room?.room_id) return false;
  if (isGalleryMediaItem(room)) return false;
  return (
    room.is_active === undefined ||
    room.is_active === '' ||
    String(room.is_active).trim().toUpperCase() === 'TRUE'
  );
}

/**
 * Match a room_id / room_name / category query against the ROOMS list.
 * Handles Vietnamese accents, "Phòng đôi" <-> "double", and common typos ("Doulbe").
 */
export function matchTargetRooms(rooms = [], roomQuery = '') {
  const list = (Array.isArray(rooms) ? rooms : []).filter(isBookableRoom);
  if (!roomQuery || !String(roomQuery).trim()) {
    return {
      matchedRooms: list,
      isSpecificSingleRoom: false,
      isCategoryQuery: false,
      requestedRoomFallback: false,
    };
  }

  const q = normalizeViText(roomQuery);

  // Step A: exact room_id match
  const exactIdMatches = list.filter((r) => normalizeViText(r?.room_id) === q);
  if (exactIdMatches.length > 0) {
    return {
      matchedRooms: exactIdMatches,
      isSpecificSingleRoom: exactIdMatches.length === 1,
      isCategoryQuery: false,
      requestedRoomFallback: false,
    };
  }

  // Step B: category match (phòng đôi / phòng đơn)
  if (DOUBLE_CATEGORY_QUERIES.has(q)) {
    const matched = list.filter((r) => {
      const idUpper = String(r?.room_id || '').trim().toUpperCase();
      const nameNorm = normalizeViText(r?.room_name);
      return (
        idUpper.startsWith('DOI-') ||
        nameNorm.includes('double') ||
        nameNorm.includes('phong doi')
      );
    });
    return {
      matchedRooms: matched.length > 0 ? matched : list,
      isSpecificSingleRoom: false,
      isCategoryQuery: matched.length > 0,
      requestedRoomFallback: matched.length === 0,
    };
  }

  if (SINGLE_CATEGORY_QUERIES.has(q)) {
    const matched = list.filter((r) => {
      const idUpper = String(r?.room_id || '').trim().toUpperCase();
      return (
        idUpper.startsWith('DON-') ||
        idUpper === 'DL-THONG' ||
        idUpper === 'DL-MAY'
      );
    });
    return {
      matchedRooms: matched.length > 0 ? matched : list,
      isSpecificSingleRoom: false,
      isCategoryQuery: matched.length > 0,
      requestedRoomFallback: matched.length === 0,
    };
  }

  // Step C: flexible room_name match ("phòng đôi lớn" <-> "Phòng Doulbe Lớn")
  const qAlias = q.replace(/\bphong doi\b/g, 'phong double').replace(/\bdoi\b/g, 'double');
  const nameMatches = list.filter((r) => {
    const nameNorm = normalizeViText(r?.room_name);
    if (!nameNorm) return false;
    return nameNorm.includes(q) || nameNorm.includes(qAlias);
  });
  if (nameMatches.length > 0) {
    return {
      matchedRooms: nameMatches,
      isSpecificSingleRoom: nameMatches.length === 1,
      isCategoryQuery: false,
      requestedRoomFallback: false,
    };
  }

  // Step D: fallback to all rooms
  return {
    matchedRooms: list,
    isSpecificSingleRoom: false,
    isCategoryQuery: false,
    requestedRoomFallback: true,
  };
}

/**
 * Evaluate full-stay availability night by night AND continuously across [checkIn, checkOut].
 * Uses standard room capacity (max_guests) by default so extra floor mattresses are NOT
 * silently inflated into homestay capacity unless allowExtraMattress is explicitly true.
 * If even ONE single night has 0 free units, fewer than roomsNeeded free units,
 * or effective capacity < guests, that date is recorded in insufficientDates and
 * isSufficientForFullStay is false.
 */
export function evaluateStayAvailability({
  rooms = [],
  bookings = [],
  checkIn,
  checkOut,
  guests = 1,
  roomsNeeded = 1,
  allowExtraMattress = false,
  now = nowMs(),
}) {
  const reqInMs = parseVnDateTime(checkIn);
  const reqOutMs = parseVnDateTime(checkOut);
  if (reqOutMs <= reqInMs) {
    throw new Error('checkOut must be strictly after checkIn');
  }

  const guestCount = Number(guests) > 0 ? Number(guests) : 1;
  const neededRooms = Number(roomsNeeded) > 0 ? Math.floor(Number(roomsNeeded)) : 1;
  const useExtraMattress = Boolean(allowExtraMattress);

  const activeRooms = (rooms || []).filter(isBookableRoom);

  const inParts = getVnDateParts(reqInMs);
  const outParts = getVnDateParts(reqOutMs);
  const inDayMs = parseVnDateTime(inParts.dateStr);
  const outDayMs = parseVnDateTime(outParts.dateStr);
  const diffDays = Math.round((outDayMs - inDayMs) / MS_PER_DAY);
  const nights = Math.max(1, diffDays);

  const perNightSummary = [];
  const insufficientDates = [];

  for (let i = 0; i < nights; i += 1) {
    const dateStr = addVnDays(inParts.dateStr, i);
    const nextDateStr = addVnDays(inParts.dateStr, i + 1);
    const nightIn = i === 0 ? checkIn : `${dateStr} 14:00`;
    const nightOut = i === nights - 1 ? checkOut : `${nextDateStr} 12:00`;

    let totalFreeUnits = 0;
    let standardCapacity = 0;
    let maxCapacity = 0;

    for (const room of activeRooms) {
      const { baseMaxGuests, maxAllowedGuests } = getRoomGuestLimits(room);
      const avail = findAvailableUnits({
        room,
        bookings,
        checkIn: nightIn,
        checkOut: nightOut,
        now,
      });
      const freeCount = avail.availableUnits.length;
      totalFreeUnits += freeCount;
      standardCapacity += freeCount * baseMaxGuests;
      maxCapacity += freeCount * maxAllowedGuests;
    }

    const effectiveCapacity = useExtraMattress ? maxCapacity : standardCapacity;
    const insufficient =
      totalFreeUnits === 0 || totalFreeUnits < neededRooms || guestCount > effectiveCapacity;
    if (insufficient) {
      insufficientDates.push(dateStr);
    }

    perNightSummary.push({
      date: dateStr,
      check_in: nightIn,
      check_out: nightOut,
      totalFreeUnits,
      standardCapacity,
      maxCapacity,
      insufficient,
    });
  }

  let continuousTotalUnits = 0;
  let continuousStandardCapacity = 0;
  let continuousMaxCapacity = 0;
  const roomAvailabilities = [];

  for (const room of activeRooms) {
    const { baseMaxGuests, maxAllowedGuests, mattressPolicy } = getRoomGuestLimits(room);
    const availability = findAvailableUnits({
      room,
      bookings,
      checkIn,
      checkOut,
      now,
    });
    const freeCount = availability.availableUnits.length;
    continuousTotalUnits += freeCount;
    continuousStandardCapacity += freeCount * baseMaxGuests;
    continuousMaxCapacity += freeCount * maxAllowedGuests;
    roomAvailabilities.push({
      room,
      availability,
      baseMaxGuests,
      maxAllowedGuests,
      mattressPolicy,
    });
  }

  const effectiveContinuousCapacity = useExtraMattress
    ? continuousMaxCapacity
    : continuousStandardCapacity;
  const hasSplitStayConflict =
    insufficientDates.length === 0 &&
    (continuousTotalUnits < neededRooms || guestCount > effectiveContinuousCapacity);

  const isSufficientForFullStay =
    insufficientDates.length === 0 &&
    continuousTotalUnits > 0 &&
    continuousTotalUnits >= neededRooms &&
    effectiveContinuousCapacity >= guestCount;

  return {
    nights,
    perNightSummary,
    insufficientDates,
    isSufficientForFullStay,
    allowExtraMattress: useExtraMattress,
    hasSplitStayConflict,
    effectiveContinuousCapacity,
    continuousTotalUnits,
    continuousStandardCapacity,
    continuousMaxCapacity,
    roomAvailabilities,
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

  const afterBeforeMatch = note.match(
    /sau\s*(\d{1,2})(?:h|:(\d{2}))?.*?(?:đến\s*)?trước\s*(\d{1,2})(?:h|:(\d{2}))?/i
  );
  if (afterBeforeMatch) {
    const sH = Number(afterBeforeMatch[1]);
    const sM = afterBeforeMatch[2] ? Number(afterBeforeMatch[2]) : 0;
    const eH = Number(afterBeforeMatch[3]);
    const eM = afterBeforeMatch[4] ? Number(afterBeforeMatch[4]) : 0;
    if (sH <= 23 && eH <= 23 && sM <= 59 && eM <= 59) {
      return {
        startMin: sH * 60 + sM,
        endMin: eH * 60 + eM,
        isExplicit: true,
        startExclusive: true,
      };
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
      const afterStart = win.startExclusive
        ? targetMin > win.startMin
        : targetMin >= win.startMin;
      const inRange =
        ruleType === 'EARLY_CHECKIN'
          ? afterStart && (targetMin < win.endMin || win.endMin >= 23 * 60 + 59)
          : afterStart && targetMin <= win.endMin;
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
