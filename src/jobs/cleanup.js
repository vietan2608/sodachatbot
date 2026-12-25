import { getBookings, getCustomers, updateBookingStatus } from '../services/sheets.js';
import { sendText } from '../services/messenger.js';
import { sendTelegramMessage } from '../services/telegram.js';
import { parseVnDateTime } from '../utils/availability.js';
import { nowMs } from '../utils/clock.js';
import { pendingReceiptBookings } from '../services/ai.js';
import { flushDueDepositConfirmations } from '../services/deposit-confirm.js';
import {
  isGohostEnabled,
  syncGohostBookingsWindow,
  syncGohostRoomBlocksWindow,
  cancelBookingOnGohost,
} from '../services/gohost.js';

const CLEANUP_INTERVAL_MS = 2 * 60 * 1000;
const GOHOST_PULL_INTERVAL_MS = 10 * 60 * 1000;
const GOHOST_BLOCKS_PULL_INTERVAL_MS = 15 * 60 * 1000;
const MS_24_HOURS = 24 * 60 * 60 * 1000;

let isCleanupRunning = false;
let lastGohostPullMs = 0;
let lastGohostBlocksPullMs = 0;

function isAwaitingReceiptReview(booking) {
  const bookingId = String(booking.booking_id || '').trim();
  if (pendingReceiptBookings.has(bookingId)) return true;
  const noteText = `${booking.note || ''} ${booking.notes || ''}`;
  if (noteText.includes('[CHO_DUYET_BIEN_LAI]')) return true;
  if (String(booking.receipt_status || '').trim().toUpperCase() === 'PENDING_REVIEW') {
    return true;
  }
  return false;
}

function isWithin24HourWindow(booking, customer, nowMs) {
  const refTimeStr = customer?.updated_at || booking.updated_at || booking.created_at;
  if (!refTimeStr) return false;
  try {
    const refMs = parseVnDateTime(refTimeStr);
    return nowMs - refMs >= 0 && nowMs - refMs < MS_24_HOURS;
  } catch {
    return false;
  }
}

/**
 * Scan BOOKINGS for expired HOLD rows (excluding those awaiting receipt review),
 * mark them CANCELLED to free the room unit, notify Telegram, and notify customer if < 24h.
 */
export async function runHoldCleanupOnce() {
  if (isCleanupRunning) return { skipped: true };
  isCleanupRunning = true;

  try {
    await flushDueDepositConfirmations().catch((err) => {
      console.warn('[Cleanup] Flush pending confirmations failed:', err.message);
    });
    const currentNowMs = nowMs();

    // Safety pull from GoHost every 10 minutes in case any webhook delivery was missed
    if (isGohostEnabled() && currentNowMs - lastGohostPullMs >= GOHOST_PULL_INTERVAL_MS) {
      lastGohostPullMs = currentNowMs;
      await syncGohostBookingsWindow({ daysBack: 1, daysForward: 60 }).catch((err) => {
        console.warn('[Cleanup] GoHost safety pull failed:', err.message);
      });
    }

    // Pull manual calendar blocks / maintenance from GoHost every 15 minutes (after bookings pull)
    if (isGohostEnabled() && currentNowMs - lastGohostBlocksPullMs >= GOHOST_BLOCKS_PULL_INTERVAL_MS) {
      lastGohostBlocksPullMs = currentNowMs;
      await syncGohostRoomBlocksWindow({ daysForward: 60 }).catch((err) => {
        console.warn('[Cleanup] GoHost blocks sync failed:', err.message);
      });
    }
    const [bookings, customers] = await Promise.all([
      getBookings(),
      getCustomers().catch(() => []),
    ]);

    const customerByPsid = new Map(
      customers.map((c) => [String(c.psid || '').trim(), c])
    );

    const expiredHolds = bookings.filter((b) => {
      if (String(b.status || '').trim().toUpperCase() !== 'HOLD') return false;
      if (!b.hold_expires_at || !String(b.hold_expires_at).trim()) return false;
      if (isAwaitingReceiptReview(b)) return false;

      try {
        return currentNowMs >= parseVnDateTime(b.hold_expires_at);
      } catch {
        return false;
      }
    });

    if (expiredHolds.length === 0) {
      return { cleaned: 0 };
    }

    const managerChatId =
      process.env.TELEGRAM_MANAGER_CHAT_ID ||
      process.env.TELEGRAM_ADMIN_CHAT_ID ||
      '-5307366345';

    let cleanedCount = 0;

    for (const booking of expiredHolds) {
      const existingNote = String(booking.note || booking.notes || '').trim();
      const autoNote = existingNote
        ? `${existingNote} [AUTO_CANCEL_EXPIRED_HOLD]`
        : '[AUTO_CANCEL_EXPIRED_HOLD]';

      await updateBookingStatus(booking.booking_id, {
        status: 'CANCELLED',
        note: autoNote,
        notes: autoNote,
      });

      cleanedCount += 1;

      let gohostNote = '';
      if (isGohostEnabled()) {
        const ghCancel = await cancelBookingOnGohost(
          booking,
          `Tự động nhả phòng quá hạn 30 phút (${booking.booking_id})`
        ).catch((err) => ({ ok: false, error: err.message }));
        if (ghCancel?.gohostId && ghCancel?.ok) {
          gohostNote = ` | GoHost: đã hủy <code>${ghCancel.gohostId}</code>`;
        } else if (ghCancel?.ok === false) {
          gohostNote = ` | ⚠️ GoHost lỗi hủy: ${ghCancel.error || 'unknown'} (vui lòng hủy tay)`;
        }
      }

      await sendTelegramMessage(
        managerChatId,
        `⏱️ Tự động nhả phòng đơn quá hạn giữ chỗ <code>${booking.booking_id}</code> (Phòng ${booking.room_id} - Căn ${booking.unit_no}, khách ${booking.customer_name || booking.guest_name || 'N/A'})${gohostNote}.`,
        { parseMode: 'HTML' }
      ).catch((err) => {
        console.warn('[Cleanup] Telegram notify failed:', err.message);
      });

      const psid = String(booking.psid || '').trim();
      const customer = customerByPsid.get(psid);
      if (psid && isWithin24HourWindow(booking, customer, currentNowMs)) {
        await sendText(
          psid,
          `Dạ mã đơn giữ chỗ ${booking.booking_id} của anh/chị đã quá hạn 30 phút nên hệ thống tự động nhả phòng rồi ạ. Nếu anh/chị vẫn muốn đặt phòng thì nhắn lại giúp em để em kiểm tra và giữ lại nhé ạ!`
        ).catch((err) => {
          console.warn(`[Cleanup] Messenger notify failed for ${psid}:`, err.message);
        });
      }
    }

    return { cleaned: cleanedCount };
  } finally {
    isCleanupRunning = false;
  }
}

/**
 * Start the recurring 2-minute HOLD cleanup interval.
 *
 * @param {number} [intervalMs=120000]
 * @returns {NodeJS.Timeout}
 */
export function startHoldCleanupJob(intervalMs = CLEANUP_INTERVAL_MS) {
  const timer = setInterval(() => {
    runHoldCleanupOnce().catch((err) => {
      console.error('[Cleanup] Hold cleanup job error:', err);
    });
  }, intervalMs);

  // Do not block process exit in tests or graceful shutdowns
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return timer;
}
