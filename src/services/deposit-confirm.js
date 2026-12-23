import { getBookings, getRooms, updateBookingStatus, withRoomLock } from './sheets.js';
import { sendText } from './messenger.js';
import { nowMs } from '../utils/clock.js';

export const DEFAULT_DEPOSIT_CONFIRM_DELAY_MS = 60 * 1000;
export const MIN_GAP_AFTER_RECEIPT_MS = 15 * 1000;
const CONFIRM_MSG_SENT_TAG = '[CONFIRM_MSG_SENT]';
const PENDING_TAG_RE = /\[PENDING_CONFIRM_MSG:(\d+)(?:\|amt:(\d+))?\]/i;

function readConfiguredDelayMs() {
  if (process.env.DEPOSIT_CONFIRM_DELAY_MS !== undefined && process.env.DEPOSIT_CONFIRM_DELAY_MS !== '') {
    const parsed = Number(process.env.DEPOSIT_CONFIRM_DELAY_MS);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return DEFAULT_DEPOSIT_CONFIRM_DELAY_MS;
}

let depositConfirmDelayMs = readConfiguredDelayMs();
let historyRecorder = null;
let psidLockRunner = null;
let keepaliveTrigger = null;

// bookingId -> { bookingId, psid, dueMs, amount, timer }
const pendingConfirmations = new Map();
const sentConfirmations = new Set();
const MAX_SENT_CONFIRM_CACHE = 5000;

function markSentConfirmation(bookingId) {
  const cleanId = String(bookingId || '').trim();
  if (!cleanId) return;
  if (sentConfirmations.size >= MAX_SENT_CONFIRM_CACHE) {
    const first = sentConfirmations.values().next().value;
    if (first !== undefined) sentConfirmations.delete(first);
  }
  sentConfirmations.add(cleanId);
}

export function getDepositConfirmDelayMs() {
  return depositConfirmDelayMs;
}

export function setDepositConfirmDelayMs(ms) {
  depositConfirmDelayMs = Math.max(0, Number(ms) || 0);
}

export function resetDepositConfirmDelayMs() {
  depositConfirmDelayMs = readConfiguredDelayMs();
}

export function setDepositConfirmHistoryRecorder(fn) {
  historyRecorder = typeof fn === 'function' ? fn : null;
}

export function setDepositConfirmPsidLock(fn) {
  psidLockRunner = typeof fn === 'function' ? fn : null;
}

export function setDepositConfirmKeepaliveTrigger(fn) {
  keepaliveTrigger = typeof fn === 'function' ? fn : null;
}

export function formatPendingConfirmTag(dueMs, amount = 0) {
  const cleanDue = Math.round(Number(dueMs) || nowMs() + depositConfirmDelayMs);
  const cleanAmt = Math.max(0, Math.round(Number(amount) || 0));
  return cleanAmt > 0
    ? `[PENDING_CONFIRM_MSG:${cleanDue}|amt:${cleanAmt}]`
    : `[PENDING_CONFIRM_MSG:${cleanDue}]`;
}

export function stripPendingConfirmTag(note = '') {
  return String(note || '')
    .replace(/\[PENDING_CONFIRM_MSG:\d+(?:\|amt:\d+)?\]/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function parsePendingConfirmTag(note = '') {
  const match = String(note || '').match(PENDING_TAG_RE);
  if (!match) return null;
  const dueMs = Number(match[1]);
  const amount = match[2] ? Number(match[2]) : 0;
  if (!Number.isFinite(dueMs) || dueMs <= 0) return null;
  return { dueMs, amount: Number.isFinite(amount) ? amount : 0 };
}

export function hasPendingDepositConfirmation(booking) {
  if (!booking) return false;
  const cleanId = String(booking.booking_id || '').trim();
  if (cleanId && pendingConfirmations.has(cleanId)) return true;
  const note = String(booking.note || booking.notes || '');
  if (note.includes(CONFIRM_MSG_SENT_TAG)) return false;
  return parsePendingConfirmTag(note) !== null;
}

export function hasSentDepositConfirmation(booking) {
  if (!booking) return false;
  const cleanId = String(booking.booking_id || '').trim();
  if (cleanId && sentConfirmations.has(cleanId)) return true;
  const note = String(booking.note || booking.notes || '');
  return note.includes(CONFIRM_MSG_SENT_TAG);
}

export function buildDepositConfirmedMessage({ booking, roomName = 'homestay', amount = 0 }) {
  const bookingId = String(booking?.booking_id || '').trim();
  const cleanRoomName = String(roomName || 'homestay').trim() || 'homestay';
  const unitNo = booking?.unit_no ?? '';
  const checkIn = booking?.check_in ?? '';
  const cleanAmt = Math.max(0, Math.round(Number(amount) || 0));

  if (cleanAmt > 0) {
    return `Dạ homestay đã nhận được tiền cọc ${cleanAmt.toLocaleString('vi-VN')}đ cho mã đơn ${bookingId} và giữ phòng thành công rồi ạ (${cleanRoomName} - Căn ${unitNo}, nhận phòng ${checkIn}). Hẹn gặp anh/chị tại Đà Lạt nhé!`;
  }
  return `Dạ homestay đã nhận được tiền cọc cho mã đơn ${bookingId} và giữ phòng thành công rồi ạ (${cleanRoomName} - Căn ${unitNo}, nhận phòng ${checkIn}). Hẹn gặp anh/chị tại Đà Lạt nhé!`;
}

function armTimer(entry) {
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  const waitMs = Math.max(0, entry.dueMs - nowMs());
  const timer = setTimeout(() => {
    deliverDepositConfirmationNotice(entry.bookingId).catch((err) => {
      console.error(`[DepositConfirm] Delivery error for ${entry.bookingId}:`, err.message);
    });
  }, waitMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  entry.timer = timer;
}

/**
 * Schedule delayed deposit confirmation message (default 60s after matching/approval).
 */
export function scheduleDepositConfirmationNotice({
  bookingId,
  psid = '',
  amount = 0,
  dueMs,
  originBaseUrl = '',
} = {}) {
  const cleanId = String(bookingId || '').trim();
  if (!cleanId) return null;

  const targetDueMs =
    Number.isFinite(Number(dueMs)) && Number(dueMs) > 0
      ? Math.round(Number(dueMs))
      : nowMs() + depositConfirmDelayMs;

  const existing = pendingConfirmations.get(cleanId);
  if (existing?.timer) {
    clearTimeout(existing.timer);
  }

  const entry = {
    bookingId: cleanId,
    psid: String(psid || existing?.psid || '').trim(),
    dueMs: targetDueMs,
    amount: Math.max(0, Math.round(Number(amount || existing?.amount || 0))),
    timer: null,
  };
  pendingConfirmations.set(cleanId, entry);
  armTimer(entry);

  if (originBaseUrl && keepaliveTrigger) {
    Promise.resolve(keepaliveTrigger(originBaseUrl)).catch((err) => {
      console.warn('[DepositConfirm] Keepalive trigger failed:', err.message);
    });
  }

  return { bookingId: cleanId, dueMs: targetDueMs, amount: entry.amount };
}

/**
 * Ensure deposit confirmation arrives at least minGapMs after the customer's receipt ack message.
 */
export async function bumpPendingDepositConfirmationAfterReceipt(
  bookingId,
  minGapMs = MIN_GAP_AFTER_RECEIPT_MS
) {
  const cleanId = String(bookingId || '').trim();
  if (!cleanId) return false;

  const entry = pendingConfirmations.get(cleanId);
  if (!entry) return false;

  const targetMinDue = nowMs() + Math.max(0, Number(minGapMs) || 0);
  if (entry.dueMs >= targetMinDue) return false;

  entry.dueMs = targetMinDue;
  armTimer(entry);

  try {
    const bookings = await getBookings();
    const booking = bookings.find((b) => String(b.booking_id || '').trim() === cleanId);
    if (booking && String(booking.status || '').trim().toUpperCase() === 'CONFIRMED') {
      const baseNote = stripPendingConfirmTag(booking.note || booking.notes || '');
      const tag = formatPendingConfirmTag(entry.dueMs, entry.amount);
      const nextNote = baseNote ? `${baseNote} ${tag}` : tag;
      await updateBookingStatus(cleanId, { note: nextNote, notes: nextNote });
    }
  } catch (err) {
    console.warn(`[DepositConfirm] Failed persisting bumped tag for ${cleanId}:`, err.message);
  }

  return true;
}

export function cancelPendingDepositConfirmation(bookingId) {
  const cleanId = String(bookingId || '').trim();
  if (!cleanId) return false;
  const entry = pendingConfirmations.get(cleanId);
  if (entry?.timer) {
    clearTimeout(entry.timer);
  }
  return pendingConfirmations.delete(cleanId);
}

/**
 * Deliver the confirmation notice for a booking if confirmed, due, and not yet sent.
 */
export async function deliverDepositConfirmationNotice(bookingId) {
  const cleanId = String(bookingId || '').trim();
  if (!cleanId) return { skipped: true, reason: 'missing_id' };

  const entry = pendingConfirmations.get(cleanId);
  if (entry && nowMs() < entry.dueMs) {
    armTimer(entry);
    return { deferred: true, dueMs: entry.dueMs };
  }

  const runCore = async () =>
    withRoomLock(`CONFIRM_NOTICE_${cleanId}`, async () => {
      const currentEntry = pendingConfirmations.get(cleanId);
      if (currentEntry && nowMs() < currentEntry.dueMs) {
        armTimer(currentEntry);
        return { deferred: true, dueMs: currentEntry.dueMs };
      }

      if (sentConfirmations.has(cleanId)) {
        cancelPendingDepositConfirmation(cleanId);
        return { skipped: true, reason: 'already_sent' };
      }

      const [bookings, rooms] = await Promise.all([
        getBookings(),
        getRooms().catch(() => []),
      ]);
      const booking = bookings.find((b) => String(b.booking_id || '').trim() === cleanId);
      if (!booking) {
        cancelPendingDepositConfirmation(cleanId);
        return { skipped: true, reason: 'not_found' };
      }

      const status = String(booking.status || '').trim().toUpperCase();
      if (status !== 'CONFIRMED') {
        cancelPendingDepositConfirmation(cleanId);
        return { skipped: true, reason: `status_${status}` };
      }

      const rawNote = String(booking.note || booking.notes || '').trim();
      if (rawNote.includes(CONFIRM_MSG_SENT_TAG)) {
        markSentConfirmation(cleanId);
        cancelPendingDepositConfirmation(cleanId);
        return { skipped: true, reason: 'already_sent_sheet' };
      }

      const tagInfo = parsePendingConfirmTag(rawNote);
      if (!currentEntry && tagInfo && nowMs() < tagInfo.dueMs) {
        scheduleDepositConfirmationNotice({
          bookingId: cleanId,
          psid: booking.psid,
          amount: tagInfo.amount,
          dueMs: tagInfo.dueMs,
        });
        return { deferred: true, dueMs: tagInfo.dueMs };
      }

      const amount = currentEntry?.amount || tagInfo?.amount || 0;
      const targetPsid = String(booking.psid || currentEntry?.psid || '').trim();

      const cleanedBase = stripPendingConfirmTag(rawNote);
      const nextNote = cleanedBase
        ? `${cleanedBase} ${CONFIRM_MSG_SENT_TAG}`
        : CONFIRM_MSG_SENT_TAG;

      await updateBookingStatus(cleanId, {
        note: nextNote,
        notes: nextNote,
      }).catch((err) => {
        console.warn(`[DepositConfirm] Failed marking sent tag for ${cleanId}:`, err.message);
      });

      markSentConfirmation(cleanId);
      cancelPendingDepositConfirmation(cleanId);

      if (!targetPsid) {
        return { skipped: true, reason: 'missing_psid' };
      }

      const roomName =
        rooms.find(
          (r) => String(r.room_id || '').trim() === String(booking.room_id || '').trim()
        )?.room_name || 'homestay';
      const msg = buildDepositConfirmedMessage({ booking, roomName, amount });

      if (historyRecorder) {
        try {
          historyRecorder(targetPsid, msg);
        } catch (err) {
          console.warn(`[DepositConfirm] History record failed for ${targetPsid}:`, err.message);
        }
      }

      await sendText(targetPsid, msg);
      console.log(`[DepositConfirm] Sent confirmation message for ${cleanId} to PSID ${targetPsid}`);
      return { sent: true, bookingId: cleanId, psid: targetPsid };
    });

  const lockPsid = entry?.psid || '';
  if (lockPsid && psidLockRunner) {
    return psidLockRunner(lockPsid, runCore);
  }
  return runCore();
}

/**
 * Flush any due confirmation messages in memory or persisted on CONFIRMED rows in Sheets.
 */
export async function flushDueDepositConfirmations() {
  const currentNow = nowMs();
  const dueIds = new Set();

  for (const [id, entry] of pendingConfirmations.entries()) {
    if (currentNow >= entry.dueMs) {
      dueIds.add(id);
    }
  }

  let bookings = [];
  try {
    bookings = await getBookings();
  } catch (err) {
    console.warn('[DepositConfirm] Failed scanning BOOKINGS for pending tags:', err.message);
  }

  for (const b of bookings) {
    const cleanId = String(b.booking_id || '').trim();
    if (!cleanId) continue;
    const status = String(b.status || '').trim().toUpperCase();
    if (status !== 'CONFIRMED') continue;
    const rawNote = String(b.note || b.notes || '');
    if (rawNote.includes(CONFIRM_MSG_SENT_TAG)) continue;
    const tagInfo = parsePendingConfirmTag(rawNote);
    if (!tagInfo) continue;

    if (currentNow >= tagInfo.dueMs) {
      dueIds.add(cleanId);
    } else if (!pendingConfirmations.has(cleanId)) {
      scheduleDepositConfirmationNotice({
        bookingId: cleanId,
        psid: b.psid,
        amount: tagInfo.amount,
        dueMs: tagInfo.dueMs,
      });
    }
  }

  let sentCount = 0;
  for (const id of dueIds) {
    const res = await deliverDepositConfirmationNotice(id).catch((err) => {
      console.error(`[DepositConfirm] Flush failed for ${id}:`, err.message);
      return { error: err.message };
    });
    if (res?.sent) sentCount += 1;
  }

  return { flushed: sentCount, checked: dueIds.size };
}

/**
 * Return the ms remaining until the latest pending confirmation expires (0 if none).
 */
export function getNextPendingConfirmationWaitMs() {
  const currentNow = nowMs();
  let maxWait = 0;
  for (const entry of pendingConfirmations.values()) {
    const rem = entry.dueMs - currentNow;
    if (rem > maxWait) maxWait = rem;
  }
  return maxWait > 0 ? maxWait : 0;
}

export function clearPendingDepositConfirmations() {
  for (const entry of pendingConfirmations.values()) {
    if (entry.timer) clearTimeout(entry.timer);
  }
  pendingConfirmations.clear();
  sentConfirmations.clear();
}
