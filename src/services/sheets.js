import fs from 'node:fs';
import path from 'node:path';
import { google } from 'googleapis';
import {
  calculateStayPrice,
  findAvailableUnits,
  parseVnDateTime,
} from '../utils/availability.js';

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
  const sheets = await getSheetsClient();
  const spreadsheetId = getSpreadsheetId();
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${tabName}!A:ZZ`,
  });
  return rowsToObjects(res.data.values || []);
}

export async function appendTabRow(tabName, rowObject) {
  const sheets = await getSheetsClient();
  const spreadsheetId = getSpreadsheetId();
  const { headers } = await readTab(tabName);

  if (headers.length === 0) {
    throw new Error(`Tab "${tabName}" has no header row`);
  }

  const values = [objectToRow(headers, rowObject)];
  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${tabName}!A1`,
    valueInputOption: 'USER_ENTERED',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values },
  });

  return rowObject;
}

export async function updateTabRowByIndex(tabName, rowIndex, headers, updatedObject) {
  const sheets = await getSheetsClient();
  const spreadsheetId = getSpreadsheetId();
  const endCol = columnIndexToLetter(Math.max(0, headers.length - 1));
  const range = `${tabName}!A${rowIndex}:${endCol}${rowIndex}`;

  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range,
    valueInputOption: 'USER_ENTERED',
    requestBody: {
      values: [objectToRow(headers, updatedObject)],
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
    created_at: txRecord.created_at || formatVnDateTime(Date.now()),
  });
}

/**
 * Format an epoch ms timestamp into YYYY-MM-DD HH:mm:ss in Asia/Ho_Chi_Minh.
 */
function formatVnDateTime(epochMs) {
  const vnDate = new Date(epochMs + 7 * 60 * 60 * 1000);
  const yyyy = vnDate.getUTCFullYear();
  const mm = String(vnDate.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(vnDate.getUTCDate()).padStart(2, '0');
  const hh = String(vnDate.getUTCHours()).padStart(2, '0');
  const min = String(vnDate.getUTCMinutes()).padStart(2, '0');
  const ss = String(vnDate.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}`;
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
  holdMinutes = Number(process.env.HOLD_EXPIRES_MINUTES || 20),
  cleaningBufferHrs = Number(process.env.CLEANING_BUFFER_HRS || 2),
  notes = '',
}) {
  return withRoomLock(roomId, async () => {
    const [rooms, bookings, pricingRules] = await Promise.all([
      getRooms(),
      getBookings(),
      getPricingRules(),
    ]);

    const room = rooms.find((r) => String(r.room_id).trim() === String(roomId).trim());
    if (!room) {
      throw new Error(`Room not found: ${roomId}`);
    }

    const nowMs = Date.now();
    const { available, availableUnits } = findAvailableUnits({
      room,
      bookings,
      checkIn,
      checkOut,
      cleaningBufferHrs,
      now: nowMs,
    });

    if (!available || availableUnits.length === 0) {
      return {
        success: false,
        reason: 'NO_AVAILABLE_UNIT',
        message: `Phòng ${room.room_name || roomId} đã hết trống trong khung giờ này.`,
      };
    }

    const assignedUnitNo = availableUnits[0];
    const pricing = calculateStayPrice({
      room,
      checkIn,
      checkOut,
      pricingRules,
    });

    const bookingId =
      customBookingId ||
      `BK-${Date.now().toString(36).toUpperCase()}-${Math.random()
        .toString(36)
        .slice(2, 6)
        .toUpperCase()}`;

    const normalizedStatus = String(status).trim().toUpperCase();
    const holdExpiresAt =
      normalizedStatus === 'HOLD'
        ? formatVnDateTime(nowMs + holdMinutes * 60 * 1000)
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
      guests: guestsCount,
      guests_count: guestsCount,
      check_in: formatVnDateTime(parseVnDateTime(checkIn)),
      check_out: formatVnDateTime(parseVnDateTime(checkOut)),
      nights: pricing.nights,
      total_amount: pricing.totalPrice,
      total_price: pricing.totalPrice,
      deposit_amount: Math.round(pricing.totalPrice * 0.5),
      status: normalizedStatus,
      hold_expires_at: holdExpiresAt,
      note: notes,
      notes,
      created_at: formatVnDateTime(nowMs),
      updated_at: formatVnDateTime(nowMs),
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
 * Update a booking row by booking_id (e.g. CONFIRMED, CANCELLED).
 */
export async function updateBookingStatus(bookingId, updates = {}) {
  const { headers, rows } = await readTab(SHEET_TABS.BOOKINGS);
  const target = rows.find((r) => String(r.booking_id).trim() === String(bookingId).trim());
  if (!target) {
    throw new Error(`Booking not found: ${bookingId}`);
  }

  const merged = {
    ...target,
    ...updates,
    updated_at: formatVnDateTime(Date.now()),
  };
  delete merged._rowIndex;

  await updateTabRowByIndex(SHEET_TABS.BOOKINGS, target._rowIndex, headers, merged);
  return merged;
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
  const pausedUntilStr = formatVnDateTime(Date.now() + pausedMinutes * 60 * 1000);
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
  const nowStr = formatVnDateTime(Date.now());

  if (existing) {
    const merged = {
      ...existing,
      ...customer,
      updated_at: nowStr,
    };
    delete merged._rowIndex;
    await updateTabRowByIndex(SHEET_TABS.CUSTOMERS, existing._rowIndex, headers, merged);
    return merged;
  }

  const newCustomer = {
    ...customer,
    created_at: nowStr,
    updated_at: nowStr,
  };
  await appendTabRow(SHEET_TABS.CUSTOMERS, newCustomer);
  return newCustomer;
}
