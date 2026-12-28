import fs from 'node:fs';
import path from 'node:path';
import { google } from 'googleapis';
import {
  calculateStayPrice,
  findAvailableUnits,
  isBookingActive,
  parseVnDateTime,
  getVnDateParts,
  validateCustomerInfo,
  getRoomGuestLimits,
  resolveRoomBufferHrs,
  isBookableRoom,
} from '../utils/availability.js';
import { nowMs, formatVnDateTime } from '../utils/clock.js';

let sheetsAdapter = null;
let liveInventoryOverlay = null;

export function setSheetsAdapter(adapter) {
  sheetsAdapter = adapter || null;
}

export function resetSheetsAdapter() {
  sheetsAdapter = null;
}

export function setLiveInventoryOverlay(fn) {
  liveInventoryOverlay = typeof fn === 'function' ? fn : null;
}

export function resetLiveInventoryOverlay() {
  liveInventoryOverlay = null;
}

export const SHEET_TABS = Object.freeze({
  ROOMS: 'ROOMS',
  BOOKINGS: 'BOOKINGS',
  CUSTOMERS: 'CUSTOMERS',
  PRICING_RULES: 'PRICING_RULES',
  TRANSACTIONS: 'TRANSACTIONS',
});

// In-memory mutex queue keyed by room_id
const roomLocks = new Map();

/**
 * Serialize async tasks per room_id using an in-memory promise queue.
 * Ensures two concurrent requests for the same room_id cannot read stale
 * availability and assign the same unit_no.
 *
 * @template T
 * @param {string} roomId
 * @param {() => Promise<T>} taskFn
 * @returns {Promise<T>}
 */
export function withRoomLock(roomId, taskFn) {
  const key = String(roomId || 'DEFAULT').trim();
  const previous = roomLocks.get(key) || Promise.resolve();

  let releaseCurrent;
  const current = new Promise((resolve) => {
    releaseCurrent = resolve;
  });

  const queuedTail = previous.then(() => current);
  roomLocks.set(key, queuedTail);

  return previous
    .catch(() => {})
    .then(() => taskFn())
    .finally(() => {
      releaseCurrent();
      if (roomLocks.get(key) === queuedTail) {
        roomLocks.delete(key);
      }
    });
}

let cachedSheetsClient = null;

/**
 * Create or return cached Google Sheets v4 client using Service Account.
 * Supports GOOGLE_SERVICE_ACCOUNT_JSON or GOOGLE_SERVICE_ACCOUNT_PATH.
 */
export async function getSheetsClient() {
  if (cachedSheetsClient) return cachedSheetsClient;

  const scopes = ['https://www.googleapis.com/auth/spreadsheets'];
  let auth;

  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
    auth = new google.auth.GoogleAuth({ credentials, scopes });
  } else {
    const keyPath = path.resolve(
      process.cwd(),
      process.env.GOOGLE_SERVICE_ACCOUNT_PATH ||
        process.env.GOOGLE_SERVICE_ACCOUNT_KEY_PATH ||
        process.env.GOOGLE_APPLICATION_CREDENTIALS ||
        './service-account.json'
    );
    if (!fs.existsSync(keyPath)) {
      throw new Error(`Service account key file not found at: ${keyPath}`);
    }
    auth = new google.auth.GoogleAuth({ keyFile: keyPath, scopes });
  }

  cachedSheetsClient = google.sheets({ version: 'v4', auth });
  return cachedSheetsClient;
}

function getSpreadsheetId() {
  const id = process.env.GOOGLE_SHEET_ID || process.env.SPREADSHEET_ID;
  if (!id) {
    throw new Error('Missing GOOGLE_SHEET_ID or SPREADSHEET_ID environment variable');
  }
  return id;
}

function rowsToObjects(values) {
  if (!values || values.length === 0) return { headers: [], rows: [] };
  const headers = values[0].map((h) => String(h).trim());
  const rows = values.slice(1).map((row, index) => {
    const obj = { _rowIndex: index + 2 }; // 1-indexed sheet row
    headers.forEach((header, colIdx) => {
      if (header) {
        obj[header] = row[colIdx] ?? '';
      }
    });
    return obj;
  });
  return { headers, rows };
}

function objectToRow(headers, obj) {
  return headers.map((header) => {
    const val = obj[header];
    return val === undefined || val === null ? '' : String(val);
  });
}

function columnIndexToLetter(colIndex) {
  let letter = '';
  let n = colIndex + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    n = Math.floor((n - 1) / 26);
  }
  return letter;
}

export async function readTab(tabName) {
  if (sheetsAdapter) {
    const values = await sheetsAdapter.getValues(tabName);
    return rowsToObjects(values || []);
  }

  const sheets = await getSheetsClient();
  const spreadsheetId = getSpreadsheetId();
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${tabName}!A:ZZ`,
  });
  return rowsToObjects(res.data.values || []);
}

export async function appendTabRow(tabName, rowObject) {
  const { headers } = await readTab(tabName);

  if (headers.length === 0) {
    throw new Error(`Tab "${tabName}" has no header row`);
  }

  const rowValues = objectToRow(headers, rowObject);

  if (sheetsAdapter) {
    await sheetsAdapter.appendRow(tabName, rowValues);
    return rowObject;
  }

  const sheets = await getSheetsClient();
  const spreadsheetId = getSpreadsheetId();
  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${tabName}!A1`,
    valueInputOption: 'USER_ENTERED',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: [rowValues] },
  });

  return rowObject;
}

export async function updateTabRowByIndex(tabName, rowIndex, headers, updatedObject) {
  const rowValues = objectToRow(headers, updatedObject);

  if (sheetsAdapter) {
    await sheetsAdapter.updateRow(tabName, rowIndex, rowValues);
    return updatedObject;
  }

  const sheets = await getSheetsClient();
  const spreadsheetId = getSpreadsheetId();
  const endCol = columnIndexToLetter(Math.max(0, headers.length - 1));
  const range = `${tabName}!A${rowIndex}:${endCol}${rowIndex}`;

  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range,
    valueInputOption: 'USER_ENTERED',
    requestBody: {
      values: [rowValues],
    },
  });

  return updatedObject;
}

export async function getRooms() {
  const { rows } = await readTab(SHEET_TABS.ROOMS);
  return rows;
}

export async function getBookings() {
  const { rows } = await readTab(SHEET_TABS.BOOKINGS);
  return rows;
}

export async function getCustomers() {
  const { rows } = await readTab(SHEET_TABS.CUSTOMERS);
  return rows;
}

export async function getPricingRules() {
  const { rows } = await readTab(SHEET_TABS.PRICING_RULES);
  return rows;
}

export async function getTransactions() {
  const { rows } = await readTab(SHEET_TABS.TRANSACTIONS);
  return rows;
}

export async function appendTransaction(txRecord) {
  return appendTabRow(SHEET_TABS.TRANSACTIONS, {
    ...txRecord,
    created_at: txRecord.created_at || formatVnDateTime(nowMs()),
  });
}

/**
 * Create a new booking under a per-room_id in-memory mutex lock.
 * Guarantees two simultaneous guests cannot be assigned the same unit_no.
 */
export async function createBookingWithLock({
  bookingId: customBookingId,
  roomId,
  checkIn,
  checkOut,
  psid = '',
  guestName = '',
  guestPhone = '',
  guestsCount = 1,
  status = 'HOLD',
  holdMinutes = Number(process.env.HOLD_EXPIRES_MINUTES || 30),
  cleaningBufferHrs,
  notes = '',
}) {
  const normalizedStatus = String(status).trim().toUpperCase();

  // Validate date/time range & prevent past bookings
  let reqInMs;
  let reqOutMs;
  try {
    reqInMs = parseVnDateTime(checkIn);
    reqOutMs = parseVnDateTime(checkOut);
  } catch (err) {
    return {
      success: false,
      reason: 'INVALID_DATE',
      message: `Ngày giờ không hợp lệ: ${err.message}`,
    };
  }

  if (reqOutMs <= reqInMs) {
    return {
      success: false,
      reason: 'INVALID_DATE_RANGE',
      message: 'Thời gian trả phòng phải sau thời gian nhận phòng.',
    };
  }

  const currentNowMs = nowMs();
  if (
    getVnDateParts(reqInMs).dateStr < getVnDateParts(currentNowMs).dateStr ||
    reqOutMs <= currentNowMs
  ) {
    return {
      success: false,
      reason: 'PAST_DATE',
      message: 'Không thể đặt phòng cho ngày/giờ trong quá khứ.',
    };
  }

  if (normalizedStatus === 'HOLD') {
    const infoCheck = validateCustomerInfo({ customerName: guestName, phone: guestPhone });
    if (!infoCheck.valid) {
      return {
        success: false,
        reason: 'INVALID_CUSTOMER_INFO',
        message: infoCheck.error,
      };
    }
    guestName = infoCheck.normalizedName;
    guestPhone = infoCheck.normalizedPhone;
  }

  return withRoomLock(roomId, async () => {
    const [rooms, bookings, pricingRules] = await Promise.all([
      getRooms(),
      getBookings(),
      getPricingRules(),
    ]);

    const room = rooms.find((r) => String(r.room_id).trim() === String(roomId).trim());
    if (!room) {
      return {
        success: false,
        reason: 'ROOM_NOT_FOUND',
        message: `Không tìm thấy hạng phòng: ${roomId}`,
      };
    }

    if (!isBookableRoom(room)) {
      return {
        success: false,
        reason: 'ROOM_NOT_BOOKABLE',
        message: `Mục ${room.room_name || roomId} là thư viện hình ảnh cảnh quan, không phải hạng phòng đặt lưu trú.`,
      };
    }

    const guestCount = Number(guestsCount) > 0 ? Number(guestsCount) : 1;
    const { maxAllowedGuests } = getRoomGuestLimits(room);
    if (guestCount > maxAllowedGuests) {
      return {
        success: false,
        reason: 'EXCEEDS_ROOM_CAPACITY',
        message: `Phòng ${room.room_name || roomId} chỉ nhận tối đa ${maxAllowedGuests} khách (yêu cầu ${guestCount} khách).`,
      };
    }

    const lockNowMs = nowMs();
    const effectiveBuffer = resolveRoomBufferHrs(room, cleaningBufferHrs);
    const effectiveBookings =
      typeof liveInventoryOverlay === 'function'
        ? await liveInventoryOverlay({
            rooms: [room],
            bookings,
            checkIn,
            checkOut,
            now: lockNowMs,
          }).catch((err) => {
            console.warn('[Sheets] liveInventoryOverlay warning:', err.message);
            return bookings;
          })
        : bookings;
    const availability = findAvailableUnits({
      room,
      bookings: effectiveBookings,
      checkIn,
      checkOut,
      cleaningBufferHrs: effectiveBuffer,
      now: lockNowMs,
    });

    // Idempotent reuse: if this SAME customer already holds an active HOLD for the exact same
    // room & dates, reuse & update it instead of triggering a false self-conflict "NO_AVAILABLE_UNIT"
    // or creating duplicate HOLD rows on retry.
    const cleanPsid = String(psid || '').trim();
    const existingOwnHold =
      normalizedStatus === 'HOLD' && cleanPsid
        ? bookings.find((b) => {
            if (String(b.psid || '').trim() !== cleanPsid) return false;
            if (String(b.room_id || '').trim() !== String(room.room_id).trim()) return false;
            if (String(b.status || '').trim().toUpperCase() !== 'HOLD') return false;
            if (!isBookingActive(b, lockNowMs)) return false;
            try {
              return (
                parseVnDateTime(b.check_in) === reqInMs &&
                parseVnDateTime(b.check_out) === reqOutMs
              );
            } catch {
              return false;
            }
          })
        : null;

    const shouldReuseExistingHold = (() => {
      if (!existingOwnHold) return false;
      if (!availability.available || availability.availableUnits.length === 0) {
        return true;
      }
      const sameIdentity =
        String(existingOwnHold.customer_name || existingOwnHold.guest_name || '').trim().toLowerCase() ===
          guestName.toLowerCase() &&
        String(existingOwnHold.phone || existingOwnHold.guest_phone || '').replace(/\D/g, '') ===
          guestPhone.replace(/\D/g, '');
      if (!sameIdentity) return false;
      try {
        const createdMs = parseVnDateTime(existingOwnHold.created_at);
        return lockNowMs - createdMs <= 120_000;
      } catch {
        return false;
      }
    })();

    if (shouldReuseExistingHold) {
      const pricing = calculateStayPrice({
        room,
        checkIn,
        checkOut,
        guests: guestCount,
        pricingRules,
        enforceGuestLimit: true,
      });
      const holdExpiresAt = formatVnDateTime(lockNowMs + holdMinutes * 60 * 1000);
      const updated = await updateBookingStatus(existingOwnHold.booking_id, {
        customer_name: guestName,
        guest_name: guestName,
        phone: guestPhone,
        guest_phone: guestPhone,
        guests: guestCount,
        guests_count: guestCount,
        total_amount: pricing.totalPrice,
        total_price: pricing.totalPrice,
        deposit_amount: pricing.depositAmount,
        hold_expires_at: holdExpiresAt,
        ...(notes ? { note: notes, notes } : {}),
      });
      return {
        success: true,
        reusedExistingHold: true,
        booking: {
          ...existingOwnHold,
          ...updated,
          booking_id: existingOwnHold.booking_id,
          unit_no: existingOwnHold.unit_no || updated.unit_no || '1',
          nights: pricing.nights,
          total_amount: pricing.totalPrice,
          total_price: pricing.totalPrice,
          deposit_amount: pricing.depositAmount,
          hold_expires_at: holdExpiresAt,
        },
        pricing,
      };
    }

    if (!availability.available || availability.availableUnits.length === 0) {
      return {
        success: false,
        reason: 'NO_AVAILABLE_UNIT',
        ...(availability.suggestedCheckIn ? { suggestedCheckIn: availability.suggestedCheckIn } : {}),
        message: availability.suggestedCheckIn
          ? `Phòng ${room.room_name || roomId} đang bận/dọn phòng trong khung giờ này. Giờ nhận phòng trống sớm nhất là ${availability.suggestedCheckIn}.`
          : `Phòng ${room.room_name || roomId} đã hết trống trong khung giờ này.`,
      };
    }

    const assignedUnitNo = availability.availableUnits[0];
    // Backend LUÔN tự tính lại tổng tiền & tiền cọc từ bảng giá Sheets (chống giả mạo giá từ AI/client)
    const pricing = calculateStayPrice({
      room,
      checkIn,
      checkOut,
      guests: guestCount,
      pricingRules,
      enforceGuestLimit: true,
    });

    const bookingId =
      customBookingId ||
      `BK-${lockNowMs.toString(36).toUpperCase()}-${Math.random()
        .toString(36)
        .slice(2, 6)
        .toUpperCase()}`;

    const holdExpiresAt =
      normalizedStatus === 'HOLD'
        ? formatVnDateTime(lockNowMs + holdMinutes * 60 * 1000)
        : '';

    const bookingRecord = {
      booking_id: bookingId,
      room_id: room.room_id,
      unit_no: assignedUnitNo,
      psid,
      customer_name: guestName,
      guest_name: guestName,
      phone: guestPhone,
      guest_phone: guestPhone,
      guests: guestCount,
      guests_count: guestCount,
      check_in: formatVnDateTime(reqInMs),
      check_out: formatVnDateTime(reqOutMs),
      nights: pricing.nights,
      total_amount: pricing.totalPrice,
      total_price: pricing.totalPrice,
      deposit_amount: pricing.depositAmount,
      status: normalizedStatus,
      hold_expires_at: holdExpiresAt,
      note: notes,
      notes,
      created_at: formatVnDateTime(lockNowMs),
      updated_at: formatVnDateTime(lockNowMs),
    };

    await appendTabRow(SHEET_TABS.BOOKINGS, bookingRecord);

    return {
      success: true,
      booking: bookingRecord,
      pricing,
    };
  });
}

/**
 * Append an external booking row (e.g. GoHost/OTA BLOCKED row) through the active sheetsAdapter.
 */
export async function appendExternalBookingRow(record) {
  await appendTabRow(SHEET_TABS.BOOKINGS, record);
  return record;
}

const PRESERVED_NOTE_TAG_PATTERNS = [
  /\[GOHOST_ID:[^\]]+\]/gi,
  /\[GOHOST_ROOM:[^\]]+\]/gi,
  /\[GOHOST_PAID\]/gi,
  /\[CONFIRM_MSG_SENT\]/gi,
];

function preserveSystemNoteTags(existingNote, nextNote) {
  let result = String(nextNote ?? '').trim();
  const prev = String(existingNote ?? '');
  for (const pattern of PRESERVED_NOTE_TAG_PATTERNS) {
    const matches = prev.match(pattern) || [];
    for (const tag of matches) {
      if (!result.toLowerCase().includes(tag.toLowerCase())) {
        result = result ? `${result} ${tag}` : tag;
      }
    }
  }
  return result;
}

/**
 * Update a booking row by booking_id (e.g. CONFIRMED, CANCELLED).
 * Serialized per booking_id and preserves critical system tags in note/notes
 * against concurrent writers (deposit-confirm, receipt review, GoHost sync).
 */
export async function updateBookingStatus(bookingId, updates = {}) {
  const cleanId = String(bookingId || '').trim();
  return withRoomLock(`ROW_UPDATE_${cleanId}`, async () => {
    const { headers, rows } = await readTab(SHEET_TABS.BOOKINGS);
    const target = rows.find((r) => String(r.booking_id).trim() === cleanId);
    if (!target) {
      throw new Error(`Booking not found: ${bookingId}`);
    }

    const sanitizedUpdates = { ...updates };
    const allowStrip = sanitizedUpdates._allowStripSystemTags === true;
    delete sanitizedUpdates._allowStripSystemTags;

    if (!allowStrip && (sanitizedUpdates.note !== undefined || sanitizedUpdates.notes !== undefined)) {
      const prevNote = String(target.note || target.notes || '').trim();
      const incomingNote =
        sanitizedUpdates.note !== undefined ? sanitizedUpdates.note : sanitizedUpdates.notes;
      const mergedNote = preserveSystemNoteTags(prevNote, incomingNote);
      if (sanitizedUpdates.note !== undefined) sanitizedUpdates.note = mergedNote;
      if (sanitizedUpdates.notes !== undefined) sanitizedUpdates.notes = mergedNote;
    }

    const merged = {
      ...target,
      ...sanitizedUpdates,
      updated_at: formatVnDateTime(nowMs()),
    };
    delete merged._rowIndex;

    await updateTabRowByIndex(SHEET_TABS.BOOKINGS, target._rowIndex, headers, merged);
    return merged;
  });
}

/**
 * Find a customer row by psid.
 */
export async function getCustomerByPsid(psid) {
  const rows = await getCustomers();
  return rows.find((r) => String(r.psid).trim() === String(psid).trim()) || null;
}

/**
 * Pause bot replies for a customer for N minutes (writes bot_paused_until to CUSTOMERS).
 */
export async function setCustomerBotPaused(psid, pausedMinutes = 60, extraFields = {}) {
  const pausedUntilStr = formatVnDateTime(nowMs() + pausedMinutes * 60 * 1000);
  return upsertCustomer({
    psid: String(psid),
    bot_paused_until: pausedUntilStr,
    ...extraFields,
  });
}

/**
 * Resume bot replies for a customer by clearing bot_paused_until.
 */
export async function resumeCustomerBot(psid) {
  return upsertCustomer({
    psid: String(psid),
    bot_paused_until: '',
  });
}

/**
 * Upsert customer into CUSTOMERS tab keyed by psid.
 */
export async function upsertCustomer(customer) {
  if (!customer?.psid) {
    throw new Error('customer.psid is required');
  }

  const { headers, rows } = await readTab(SHEET_TABS.CUSTOMERS);
  const existing = rows.find((r) => String(r.psid).trim() === String(customer.psid).trim());
  const nowStr = formatVnDateTime(nowMs());
  const normalized = { ...customer };
  if (normalized.name && !normalized.full_name) {
    normalized.full_name = normalized.name;
  }
  if (normalized.full_name && !normalized.name) {
    normalized.name = normalized.full_name;
  }

  if (existing) {
    const merged = {
      ...existing,
      ...normalized,
      last_message_at: normalized.last_message_at || existing.last_message_at || nowStr,
      updated_at: nowStr,
    };
    delete merged._rowIndex;
    await updateTabRowByIndex(SHEET_TABS.CUSTOMERS, existing._rowIndex, headers, merged);
    return merged;
  }

  const newCustomer = {
    ...normalized,
    last_message_at: normalized.last_message_at || nowStr,
    created_at: nowStr,
    updated_at: nowStr,
  };
  await appendTabRow(SHEET_TABS.CUSTOMERS, newCustomer);
  return newCustomer;
}
