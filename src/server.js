import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';
import express from 'express';
import {
  sendText,
  sendPrivateReplyByCommentId,
  fetchQuotedMessageText,
  isPageSystemNoiseMessage,
  wasMessageSentByBot,
  recordKnownFbPageId,
  isRecentBotOutgoingEcho,
  isOwnAppEcho,
} from './services/messenger.js';
import {
  handleCallbackQuery,
  editTelegramMessageText,
  editTelegramMessageCaption,
  sendTelegramMessage,
} from './services/telegram.js';
import {
  getBookings,
  getRooms,
  getTransactions,
  appendTransaction,
  updateBookingStatus,
  setCustomerBotPaused,
  resumeCustomerBot,
  withRoomLock,
} from './services/sheets.js';
import {
  handleIncomingCustomerMessage,
  pendingReceiptBookings,
  recordPageAdminEchoMessage,
  pauseBotForHumanAdmin,
  clearInMemoryBotPause,
  HUMAN_ADMIN_PAUSE_MINUTES,
} from './services/ai.js';
import { getVnDateParts, parseVnDateTime, parseVndAmount } from './utils/availability.js';
import { nowMs, nowDate } from './utils/clock.js';
import { startHoldCleanupJob, runHoldCleanupOnce } from './jobs/cleanup.js';
import {
  formatPendingConfirmTag,
  stripPendingConfirmTag,
  getDepositConfirmDelayMs,
  scheduleDepositConfirmationNotice,
  cancelPendingDepositConfirmation,
  flushDueDepositConfirmations,
  getNextPendingConfirmationWaitMs,
  setDepositConfirmKeepaliveTrigger,
} from './services/deposit-confirm.js';
import {
  classifyCommentTier,
  DEFAULT_TIER2_DM_MESSAGE,
  extractCommentEventsFromWebhook,
} from './utils/tier2-classifier.js';
import {
  isGohostEnabled,
  verifyGohostWebhookSignature,
  syncGohostBookingToSheet,
  pushConfirmedBookingToGohost,
  cancelBookingOnGohost,
} from './services/gohost.js';

const MAX_SENT_PRIVATE_REPLY_CACHE = 5000;
const sentPrivateReplyCommentIds = new Set();
const MAX_PROCESSED_MIDS_CACHE = 5000;
const processedMessageMids = new Set();
const MAX_GOHOST_EVENT_CACHE = 5000;
const processedGohostEventIds = new Set();
const GOHOST_WEBHOOK_WAIT_MS = 4200;

function markGohostEventProcessed(eventId) {
  if (!eventId) return;
  if (processedGohostEventIds.size >= MAX_GOHOST_EVENT_CACHE) {
    const first = processedGohostEventIds.values().next().value;
    if (first !== undefined) processedGohostEventIds.delete(first);
  }
  processedGohostEventIds.add(eventId);
}

function clearGohostEventCache() {
  processedGohostEventIds.clear();
}
const META_WEBHOOK_WAIT_MS = 18500;
const TELEGRAM_WEBHOOK_WAIT_MS = 15000;
const SEPAY_WEBHOOK_WAIT_MS = 6500;

function markMessageMidProcessed(key) {
  if (processedMessageMids.size >= MAX_PROCESSED_MIDS_CACHE) {
    const first = processedMessageMids.values().next().value;
    if (first !== undefined) processedMessageMids.delete(first);
  }
  processedMessageMids.add(key);
}

function clearProcessedMessageMidsCache() {
  processedMessageMids.clear();
}

async function awaitWithTimeout(workPromise, timeoutMs, label) {
  let timer = null;
  const guarded = Promise.resolve(workPromise).catch((err) => {
    console.error(`[${label}] Processing error:`, err);
  });
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      console.warn(`[${label}] Still running after ${timeoutMs}ms; returning HTTP 200 early`);
      resolve('timeout');
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  try {
    await Promise.race([guarded, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function escapeHtmlSafe(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function markPrivateReplySent(key) {
  if (sentPrivateReplyCommentIds.size >= MAX_SENT_PRIVATE_REPLY_CACHE) {
    const first = sentPrivateReplyCommentIds.values().next().value;
    if (first !== undefined) sentPrivateReplyCommentIds.delete(first);
  }
  sentPrivateReplyCommentIds.add(key);
}

function clearSentPrivateReplyCache() {
  sentPrivateReplyCommentIds.clear();
}

const app = express();
const PORT = Number(process.env.PORT || 3000);
const DEFAULT_IG_USER_ID = '17841444851604259';
const ALLOWED_CLOUD_RUN_HOST_RE = /^sodachatbot-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i;
const INTERNAL_BOOT_SECRET = crypto.randomBytes(32).toString('hex');
const MAX_FLUSH_KEEPALIVE_MS = 90 * 1000;
let flushKeepaliveInFlight = false;

function getInternalFlushToken() {
  const baseSecret =
    String(
      process.env.FB_APP_SECRET ||
        process.env.SEPAY_API_KEY ||
        process.env.TELEGRAM_WEBHOOK_SECRET ||
        INTERNAL_BOOT_SECRET
    ).trim();
  return crypto
    .createHmac('sha256', baseSecret)
    .update('soda-deposit-confirm-flush-v1')
    .digest('hex');
}

function resolveAllowedSelfOrigin(req) {
  const configured = String(process.env.PUBLIC_BASE_URL || '').trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed PUBLIC_BASE_URL
    }
  }
  const host = String(req?.get?.('host') || '').trim().toLowerCase();
  if (host && ALLOWED_CLOUD_RUN_HOST_RE.test(host)) {
    return `https://${host}`;
  }
  return '';
}

function verifyInternalFlushHeader(req) {
  const provided = String(req.get('X-Soda-Internal-Flush') || '').trim();
  if (!provided) return false;
  const expected = getInternalFlushToken();
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function triggerSelfKeepalive(originBaseUrl) {
  if (!originBaseUrl || flushKeepaliveInFlight) return;
  flushKeepaliveInFlight = true;
  const token = getInternalFlushToken();
  try {
    await fetch(`${originBaseUrl}/internal/flush-confirmations`, {
      method: 'POST',
      headers: {
        'X-Soda-Internal-Flush': token,
      },
      signal: AbortSignal.timeout(MAX_FLUSH_KEEPALIVE_MS + 10000),
    });
  } catch (err) {
    console.warn('[DepositConfirm] Keepalive request ended with warning:', err.message);
  } finally {
    flushKeepaliveInFlight = false;
  }
}

setDepositConfirmKeepaliveTrigger(triggerSelfKeepalive);

function isProdEnv() {
  return String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
}

function getManagerChatId() {
  return (
    String(process.env.TELEGRAM_MANAGER_CHAT_ID || process.env.TELEGRAM_ADMIN_CHAT_ID || '').trim() ||
    (isProdEnv() ? '' : 'LOCAL_TEST_CHAT')
  );
}

// Capture rawBody for Meta X-Hub-Signature-256 verification
app.use(
  express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);

function verifyMetaSignature(req) {
  const appSecret = process.env.FB_APP_SECRET;
  if (!appSecret) {
    if (isProdEnv()) {
      console.error('[Webhook] Missing FB_APP_SECRET in production — failing closed');
      return false;
    }
    return true; // Skip if not configured in local dev
  }

  const signature = req.get('X-Hub-Signature-256');
  if (!signature || !req.rawBody) return false;

  const expected =
    'sha256=' +
    crypto.createHmac('sha256', appSecret).update(req.rawBody).digest('hex');

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

const HEALTH_CLEANUP_THROTTLE_MS = 2 * 60 * 1000;
let lastThrottledCleanupMs = 0;

function triggerThrottledHoldCleanup() {
  const wallNow = Date.now();
  if (wallNow - lastThrottledCleanupMs < HEALTH_CLEANUP_THROTTLE_MS) return;
  lastThrottledCleanupMs = wallNow;
  runHoldCleanupOnce().catch((err) => {
    console.warn('[Cleanup] Throttled cleanup error:', err.message);
  });
}

function verifyInternalCleanupAuth(req) {
  if (verifyInternalFlushHeader(req)) return true;
  return verifyOutreachSecret(req);
}

/**
 * Health check endpoint
 */
app.get('/health', (_req, res) => {
  triggerThrottledHoldCleanup();
  res.status(200).json({
    status: 'ok',
    service: 'soda-homestay-chatbot',
    uptime: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

/**
 * Internal endpoint for Cloud Scheduler (optional) to trigger expired HOLD cleanup
 * and cancel corresponding GoHost holds even during idle midnight hours.
 */
app.post('/internal/run-cleanup', async (req, res) => {
  if (!verifyInternalCleanupAuth(req)) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }
  const result = await runHoldCleanupOnce();
  return res.status(200).json({ ok: true, ...result });
});

/**
 * Facebook Messenger Webhook Verification
 */
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = String(req.query['hub.verify_token'] || '').trim();
  const challenge = req.query['hub.challenge'];
  const expectedToken = String(process.env.FB_VERIFY_TOKEN || '').trim();

  if (mode === 'subscribe' && token && expectedToken && token === expectedToken) {
    return res.status(200).send(String(challenge || ''));
  }

  return res.sendStatus(403);
});

/**
 * Facebook Messenger Webhook Receiver
 * Keeps Cloud Run CPU allocated while processing (bounded by META_WEBHOOK_WAIT_MS < Meta's 20s timeout),
 * so replies finish in ~2-5s instead of getting CPU-throttled after an instant HTTP 200.
 */
app.post('/webhook', async (req, res) => {
  if (!verifyMetaSignature(req)) {
    console.warn('[Webhook] Rejected POST /webhook: invalid X-Hub-Signature-256');
    return res.sendStatus(403);
  }

  const body = req.body;
  if (body?.object !== 'page' && body?.object !== 'instagram') {
    return res.sendStatus(404);
  }

  console.log(`[Webhook] Received ${body.object} event, entries:`, body.entry?.length || 0);
  triggerThrottledHoldCleanup();

  await awaitWithTimeout(processMessengerWebhook(body), META_WEBHOOK_WAIT_MS, 'Webhook');
  return res.status(200).send('EVENT_RECEIVED');
});

function verifyTelegramSecret(req) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret) {
    if (isProdEnv()) {
      console.error('[Telegram] Missing TELEGRAM_WEBHOOK_SECRET in production — failing closed');
      return false;
    }
    return true; // Skip if not configured in local dev
  }

  const headerToken = req.get('X-Telegram-Bot-Api-Secret-Token');
  if (!headerToken) return false;

  const a = Buffer.from(headerToken);
  const b = Buffer.from(secret);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function formatApproverName(from = {}) {
  const fullName = [from.first_name, from.last_name].filter(Boolean).join(' ').trim();
  if (fullName && from.username) return `${fullName} (@${from.username})`;
  if (fullName) return fullName;
  if (from.username) return `@${from.username}`;
  return String(from.id || 'Quản lý');
}

function formatCurrentVnTime() {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(nowDate());
}

async function updateTelegramActionMessage(cq, statusFooter) {
  if (!cq.message) return;
  const chatId = cq.message.chat.id;
  const messageId = cq.message.message_id;

  if (Array.isArray(cq.message.photo) && cq.message.photo.length > 0) {
    const baseCaption = cq.message.caption || '';
    const updatedCaption = baseCaption ? `${baseCaption}\n\n${statusFooter}` : statusFooter;
    await editTelegramMessageCaption(chatId, messageId, updatedCaption, {
      inlineKeyboard: [],
    });
  } else {
    const baseText = cq.message.text || '';
    const updatedText = baseText ? `${baseText}\n\n${statusFooter}` : statusFooter;
    await editTelegramMessageText(chatId, messageId, updatedText, {
      inlineKeyboard: [],
    });
  }
}

async function handleTelegramCommand(message) {
  const text = String(message?.text || '').trim();
  const chatId = message?.chat?.id;
  if (!text.startsWith('/') || !chatId) return;

  const match = text.match(/^\/([a-zA-Z0-9_]+)(?:@\S+)?(?:\s+(.*))?$/);
  if (!match) return;

  const command = match[1].toLowerCase();
  const arg = (match[2] || '').trim();

  if (command === 'pause') {
    if (!arg) {
      await sendTelegramMessage(chatId, 'Cú pháp: <code>/pause &lt;psid&gt;</code>');
      return;
    }
    await setCustomerBotPaused(arg, 60);
    await sendTelegramMessage(
      chatId,
      `⏸️ Đã tạm dừng bot <b>60 phút</b> cho PSID <code>${arg}</code>.`
    );
    return;
  }

  if (command === 'resume') {
    if (!arg) {
      await sendTelegramMessage(chatId, 'Cú pháp: <code>/resume &lt;psid&gt;</code>');
      return;
    }
    clearInMemoryBotPause(arg);
    await resumeCustomerBot(arg);
    await sendTelegramMessage(
      chatId,
      `▶️ Đã bật lại bot cho PSID <code>${arg}</code>.`
    );
    return;
  }

  if (command === 'today') {
    const todayStr = getVnDateParts(nowMs()).dateStr;
    const [bookings, rooms] = await Promise.all([getBookings(), getRooms()]);
    const roomMap = new Map(rooms.map((r) => [String(r.room_id).trim(), r.room_name || r.room_id]));

    const active = bookings.filter(
      (b) => String(b.status || '').trim().toUpperCase() !== 'CANCELLED'
    );

    const checkIns = [];
    const checkOuts = [];

    for (const b of active) {
      try {
        const inDate = getVnDateParts(parseVnDateTime(b.check_in)).dateStr;
        const outDate = getVnDateParts(parseVnDateTime(b.check_out)).dateStr;
        const roomLabel = `${roomMap.get(String(b.room_id).trim()) || b.room_id} (Căn ${b.unit_no})`;
        const gName = b.customer_name || b.guest_name || 'N/A';
        const gPhone = b.phone || b.guest_phone || 'N/A';
        const line = `• <code>${b.booking_id}</code> - ${gName} (${gPhone}) - ${roomLabel} [${b.status}]`;

        if (inDate === todayStr) checkIns.push(`${line} | In: ${b.check_in}`);
        if (outDate === todayStr) checkOuts.push(`${line} | Out: ${b.check_out}`);
      } catch {
        // Ignore malformed date rows
      }
    }

    const reply = [
      `📅 <b>LỊCH ĐÀ LẠT HÔM NAY (${todayStr})</b>`,
      '',
      `<b>📥 Check-in hôm nay (${checkIns.length}):</b>`,
      checkIns.length > 0 ? checkIns.join('\n') : '• Không có',
      '',
      `<b>📤 Check-out hôm nay (${checkOuts.length}):</b>`,
      checkOuts.length > 0 ? checkOuts.join('\n') : '• Không có',
    ].join('\n');

    await sendTelegramMessage(chatId, reply);
  }
}

export async function processTelegramUpdate(body, { originBaseUrl = '' } = {}) {
  const callbackQuery = body?.callback_query;
  const message = body?.message;

  if (callbackQuery) {
    await handleCallbackQuery(callbackQuery, {
      confirm: async ({ payload: bookingId, callbackQuery: cq }) => {
        const cleanId = String(bookingId).trim();
        return withRoomLock(`BOOKING_${cleanId}`, async () => {
          const [bookings] = await Promise.all([
            getBookings(),
            getRooms().catch(() => []),
          ]);
          const existing = bookings.find(
            (b) => String(b.booking_id || '').trim() === cleanId
          );
          if (!existing) {
            return { text: `Không tìm thấy đơn ${cleanId} trên Google Sheets.`, showAlert: true };
          }

          const currentStatus = String(existing.status || '').trim().toUpperCase();
          if (currentStatus === 'CONFIRMED') {
            await updateTelegramActionMessage(
              cq,
              `✅ <b>ĐƠN ĐÃ ĐƯỢC CHỐT TRƯỚC ĐÓ</b> (trên Google Sheets)`
            );
            return { text: `Đơn ${cleanId} đã được chốt trước đó rồi.` };
          }
          if (currentStatus === 'CANCELLED') {
            await updateTelegramActionMessage(
              cq,
              `⚠️ <b>ĐƠN ĐÃ BỊ HỦY TRƯỚC ĐÓ</b> (trên Google Sheets)`
            );
            return { text: `Đơn ${cleanId} đã bị hủy trước đó, không thể chốt.`, showAlert: true };
          }

          pendingReceiptBookings.delete(cleanId);
          const approver = formatApproverName(cq.from);
          const timeStr = formatCurrentVnTime();
          const prevNote = stripPendingConfirmTag(existing.note || existing.notes || '');
          const auditTag = `[CONFIRMED by ${approver} at ${timeStr}]`;
          const dueMs = nowMs() + getDepositConfirmDelayMs();
          const pendingTag = existing.psid ? formatPendingConfirmTag(dueMs, 0) : '';
          const nextNote = [prevNote, auditTag, pendingTag].filter(Boolean).join(' ');

          const updated = await updateBookingStatus(cleanId, {
            status: 'CONFIRMED',
            hold_expires_at: '',
            note: nextNote,
            notes: nextNote,
          });

          const noticeLine = updated.psid ? '\n• Thông báo khách: Tự động gửi sau 1 phút' : '';
          let gohostLine = '';
          if (isGohostEnabled()) {
            const ghRes = await pushConfirmedBookingToGohost(updated, {
              paidAmount: parseVndAmount(updated.deposit_amount, 0),
            }).catch((err) => ({ ok: false, error: err.message }));
            if (ghRes?.gohostId) {
              gohostLine = ghRes.upgradedFromHold
                ? `\n• GoHost PMS: Đã ghi nhận cọc (<code>${escapeHtmlSafe(ghRes.gohostId)}</code>)`
                : `\n• GoHost PMS: Đã đồng bộ (<code>${escapeHtmlSafe(ghRes.gohostId)}</code>)`;
            } else if (ghRes?.ok === false) {
              gohostLine = `\n• ⚠️ GoHost PMS lỗi: ${escapeHtmlSafe(ghRes.error || ghRes.reason || 'unknown')} (vui lòng nhập tay trên GoHost)`;
            }
          }
          await updateTelegramActionMessage(
            cq,
            `✅ <b>ĐÃ XÁC NHẬN CỌC (CHỐT)</b>\n• Duyệt bởi: ${approver}\n• Thời gian: ${timeStr}${noticeLine}${gohostLine}`
          );

          if (updated.psid) {
            scheduleDepositConfirmationNotice({
              bookingId: cleanId,
              psid: updated.psid,
              amount: 0,
              dueMs,
              originBaseUrl,
            });
          }
          return { text: `Đã chốt đơn ${cleanId} trên Google Sheets` };
        });
      },
      cancel: async ({ payload: bookingId, callbackQuery: cq }) => {
        const cleanId = String(bookingId).trim();
        return withRoomLock(`BOOKING_${cleanId}`, async () => {
          const bookings = await getBookings();
          const existing = bookings.find(
            (b) => String(b.booking_id || '').trim() === cleanId
          );
          if (!existing) {
            return { text: `Không tìm thấy đơn ${cleanId} trên Google Sheets.`, showAlert: true };
          }

          const currentStatus = String(existing.status || '').trim().toUpperCase();
          if (currentStatus === 'CANCELLED') {
            await updateTelegramActionMessage(
              cq,
              `❌ <b>ĐƠN ĐÃ ĐƯỢC NHẢ PHÒNG TRƯỚC ĐÓ</b> (trên Google Sheets)`
            );
            return { text: `Đơn ${cleanId} đã được hủy trước đó rồi.` };
          }

          pendingReceiptBookings.delete(cleanId);
          cancelPendingDepositConfirmation(cleanId);
          const approver = formatApproverName(cq.from);
          const timeStr = formatCurrentVnTime();
          const prevNote = stripPendingConfirmTag(existing.note || existing.notes || '');
          const auditTag = `[CANCELLED by ${approver} at ${timeStr}]`;
          const nextNote = prevNote ? `${prevNote} ${auditTag}` : auditTag;

          const updated = await updateBookingStatus(cleanId, {
            status: 'CANCELLED',
            hold_expires_at: '',
            note: nextNote,
            notes: nextNote,
          });

          let gohostCancelLine = '';
          if (isGohostEnabled()) {
            const ghCancel = await cancelBookingOnGohost(
              existing,
              `Hủy đơn ${cleanId} từ Telegram (${approver})`
            ).catch((err) => ({ ok: false, error: err.message }));
            if (ghCancel?.gohostId && ghCancel?.ok) {
              gohostCancelLine = `\n• GoHost PMS: Đã hủy (<code>${escapeHtmlSafe(ghCancel.gohostId)}</code>)`;
            } else if (ghCancel?.ok === false) {
              gohostCancelLine = `\n• ⚠️ GoHost PMS lỗi hủy: ${escapeHtmlSafe(ghCancel.error || 'unknown')} (vui lòng hủy tay trên GoHost)`;
            }
          }
          await updateTelegramActionMessage(
            cq,
            `❌ <b>ĐÃ HỦY / NHẢ PHÒNG</b>\n• Xử lý bởi: ${approver}\n• Thời gian: ${timeStr}${gohostCancelLine}`
          );

          if (updated.psid) {
            await sendText(
              updated.psid,
              `Dạ mã đơn ${cleanId} đã được hủy và nhả phòng theo cập nhật mới nhất ạ. Nếu cần hỗ trợ đặt lại phòng khác, anh/chị cứ nhắn em nhé!`
            );
          }
          return { text: `Đã hủy đơn ${cleanId} trên Google Sheets` };
        });
      },
    });
    return;
  }

  if (message?.text) {
    await handleTelegramCommand(message);
  }
}

async function telegramWebhookHandler(req, res) {
  if (!verifyTelegramSecret(req)) {
    return res.sendStatus(403);
  }

  await awaitWithTimeout(
    processTelegramUpdate(req.body, { originBaseUrl: resolveAllowedSelfOrigin(req) }),
    TELEGRAM_WEBHOOK_WAIT_MS,
    'Telegram'
  );
  return res.sendStatus(200);
}

/**
 * Telegram Webhook endpoints (primary /telegram-webhook + /telegram/webhook alias)
 */
app.post('/telegram-webhook', telegramWebhookHandler);
app.post('/telegram/webhook', telegramWebhookHandler);

function verifyOutreachSecret(req) {
  const secret = String(
    process.env.OUTREACH_WEBHOOK_SECRET || process.env.FB_VERIFY_TOKEN || ''
  ).trim();
  if (!secret) return false;

  const headerToken = String(req.get('X-Soda-Outreach-Secret') || '').trim();
  if (!headerToken) return false;

  const a = Buffer.from(headerToken);
  const b = Buffer.from(secret);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Internal endpoint for Tier 2 comment-to-DM outreach (dry-run by default).
 */
app.post('/internal/tier2-outreach', async (req, res) => {
  if (!verifyOutreachSecret(req)) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

  const body = req.body || {};
  const platform = String(body.platform || '').trim().toLowerCase();
  const commentId = String(body.comment_id || '').trim();
  const igUserId = String(body.ig_user_id || '').trim();
  const isLive = body.confirm_live === true;
  const messageText = String(body.message || '').trim() || DEFAULT_TIER2_DM_MESSAGE;

  if (platform === 'tiktok') {
    return res.status(200).json({
      ok: false,
      proactive_dm_allowed: false,
      reason: 'TIKTOK_HOTLINE_ONLY',
      platform,
      public_reply_suggestion:
        'Dạ để tụi mình kiểm tra phòng trống và báo giá chính xác theo ngày đi, bạn gọi/nhắn Zalo hotline quản lý 0583324447 hoặc nhắn tin qua Fanpage Facebook (Soda House Đà Lạt) / Instagram @sodahouse_dalat giúp tụi mình nha 🤍',
    });
  }

  if (platform === 'threads') {
    return res.status(200).json({
      ok: false,
      supported: false,
      reason: 'THREADS_DM_API_UNSUPPORTED',
      platform,
      public_reply_suggestion:
        'Dạ để tụi mình báo giá chính xác theo ngày đi và kiểm tra phòng trống ngay, bạn nhắn tin qua Facebook Messenger (Soda House Đà Lạt) / Instagram @sodahouse_dalat (chatbot tụi mình trực 24/7) hoặc gọi/Zalo quản lý 0583324447 nha 🤍',
    });
  }

  if (platform !== 'facebook' && platform !== 'instagram') {
    return res.status(400).json({
      ok: false,
      error: 'Invalid platform (expected facebook|instagram|threads|tiktok)',
    });
  }

  if (!commentId) {
    return res.status(400).json({ ok: false, error: 'Missing comment_id' });
  }

  if (!isLive) {
    const targetId =
      platform === 'instagram'
        ? igUserId || String(process.env.IG_USER_ID || DEFAULT_IG_USER_ID).trim()
        : String(process.env.FB_PAGE_ID || '').trim();
    return res.status(200).json({
      ok: true,
      mode: 'dry_run',
      platform,
      comment_id: commentId,
      target_id_set: Boolean(targetId),
      message_preview: messageText,
    });
  }

  const dedupKey = `${platform}:${commentId}`;
  if (sentPrivateReplyCommentIds.has(dedupKey)) {
    return res.status(200).json({
      ok: true,
      skipped: true,
      reason: 'ALREADY_SENT_PRIVATE_REPLY',
      platform,
      comment_id: commentId,
    });
  }

  markPrivateReplySent(dedupKey);
  try {
    const result = await sendPrivateReplyByCommentId({
      platform,
      commentId,
      text: messageText,
      igUserId,
    });
    return res.status(200).json({
      ok: true,
      mode: 'live',
      platform,
      comment_id: commentId,
      result,
    });
  } catch (err) {
    const errMsg = String(err?.message || err);
    if (!/already/i.test(errMsg)) {
      sentPrivateReplyCommentIds.delete(dedupKey);
    }
    return res.status(502).json({
      ok: false,
      mode: 'live',
      platform,
      comment_id: commentId,
      error: errMsg,
    });
  }
});

function verifySepayApiKey(req) {
  const apiKey = process.env.SEPAY_API_KEY;
  if (!apiKey) {
    if (isProdEnv()) {
      console.error('[SePay] Missing SEPAY_API_KEY in production — failing closed');
      return false;
    }
    return true; // Skip if not configured in local dev
  }

  const authHeader = String(req.get('Authorization') || '').trim();
  const match = authHeader.match(/^Apikey\s+(.+)$/i);
  if (!match) return false;

  const provided = Buffer.from(match[1].trim());
  const expected = Buffer.from(apiKey);
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}

/**
 * Internal Cloud Run keepalive endpoint that holds CPU allocated during the
 * 60-second delayed deposit confirmation window and flushes due notices.
 */
app.post('/internal/flush-confirmations', async (req, res) => {
  if (!verifyInternalFlushHeader(req)) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

  const deadlineMs = Date.now() + MAX_FLUSH_KEEPALIVE_MS;
  while (Date.now() < deadlineMs) {
    const waitMs = getNextPendingConfirmationWaitMs();
    if (waitMs <= 0) break;
    const sleepMs = Math.min(waitMs + 250, 15000, Math.max(0, deadlineMs - Date.now()));
    if (sleepMs <= 0) break;
    await new Promise((resolve) => {
      const t = setTimeout(resolve, sleepMs);
      if (typeof t.unref === 'function') t.unref();
    });
  }

  const result = await flushDueDepositConfirmations();
  return res.status(200).json({ ok: true, ...result });
});

/**
 * SePay Webhook Receiver:
 * - Authenticates Authorization: Apikey <SEPAY_API_KEY>
 * - Keeps Cloud Run CPU allocated while matching (bounded by SEPAY_WEBHOOK_WAIT_MS)
 */
app.post('/sepay-webhook', async (req, res) => {
  if (!verifySepayApiKey(req)) {
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  }

  await awaitWithTimeout(
    processSepayWebhook(req.body, { originBaseUrl: resolveAllowedSelfOrigin(req) }),
    SEPAY_WEBHOOK_WAIT_MS,
    'SePay'
  );
  return res.status(200).json({ success: true });
});

async function processSepayWebhook(payload, { originBaseUrl = '' } = {}) {
  if (!payload || payload.id === undefined || payload.id === null) {
    return;
  }

  const transactionId = String(payload.id).trim();
  const transferType = String(payload.transferType || '').trim().toLowerCase();
  const transferAmount = Number(payload.transferAmount || 0);
  const transferContent = String(payload.transferContent ?? payload.content ?? '').trim();

  await withRoomLock('SEPAY_TRANSACTIONS', async () => {
    // 1. Chống xử lý trùng theo transaction_id trong tab TRANSACTIONS
    const existingTxs = await getTransactions();
    const alreadyProcessed = existingTxs.some(
      (tx) => String(tx.transaction_id || '').trim() === transactionId
    );
    if (alreadyProcessed) {
      console.log(`[SePay] Duplicate transaction_id ignored: ${transactionId}`);
      return { duplicate: true };
    }

    const managerChatId = getManagerChatId();

    // Chỉ xử lý giao dịch tiền vào
    if (transferType !== 'in') {
      await appendTransaction({
        transaction_id: transactionId,
        gateway: payload.gateway || '',
        transaction_date: payload.transactionDate || '',
        account_number: payload.accountNumber || '',
        transfer_type: transferType,
        transfer_amount: transferAmount,
        transfer_content: transferContent,
        booking_id: '',
        matched_status: 'IGNORED_OUT',
        status: 'IGNORED_OUT',
        note: 'Giao dịch tiền ra',
      });
      return;
    }

    // 2. Tìm đơn theo mã DLyymmdd-XX, hoặc fallback theo Số điện thoại trong nội dung CK
    const bookings = await getBookings();
    const codeMatch = transferContent.match(/\b(DL\d{6}-[A-Z0-9]{2})\b/i);

    let booking = null;
    let bookingId = codeMatch ? codeMatch[1].toUpperCase() : '';

    if (bookingId) {
      booking = bookings.find(
        (b) => String(b.booking_id || '').trim().toUpperCase() === bookingId
      );
    } else {
      const digitTokens = transferContent.match(/\d{9,11}/g) || [];
      if (digitTokens.length > 0) {
        const normalizedTokens = digitTokens.map((d) => d.slice(-9));
        const holdMatches = bookings.filter((b) => {
          if (String(b.status || '').trim().toUpperCase() !== 'HOLD') return false;
          const bPhone = String(b.phone || b.guest_phone || '').replace(/\D/g, '');
          if (bPhone.length < 9) return false;
          return normalizedTokens.includes(bPhone.slice(-9));
        });

        if (holdMatches.length === 1) {
          booking = holdMatches[0];
          bookingId = String(booking.booking_id || '').trim().toUpperCase();
        } else if (holdMatches.length > 1) {
          booking =
            holdMatches.find(
              (b) => parseVndAmount(b.deposit_amount, 0) === transferAmount
            ) || holdMatches[holdMatches.length - 1];
          bookingId = String(booking.booking_id || '').trim().toUpperCase();
        }
      }
    }

    if (!booking) {
      await appendTransaction({
        transaction_id: transactionId,
        gateway: payload.gateway || '',
        transaction_date: payload.transactionDate || '',
        account_number: payload.accountNumber || '',
        transfer_type: transferType,
        transfer_amount: transferAmount,
        transfer_content: transferContent,
        booking_id: bookingId,
        matched_status: bookingId ? 'BOOKING_NOT_FOUND' : 'UNMATCHED',
        status: bookingId ? 'BOOKING_NOT_FOUND' : 'UNMATCHED',
        note: 'Không tìm thấy đơn phù hợp',
      });
      return;
    }

    const bookingStatus = String(booking.status || '').trim().toUpperCase();
    const depositAmount = parseVndAmount(booking.deposit_amount, 0);
    const gName = booking.customer_name || booking.guest_name || 'N/A';
    const gPhone = booking.phone || booking.guest_phone || 'N/A';

    // Đơn không còn ở trạng thái HOLD (ví dụ khách chuyển tiền trễ sau khi đơn đã CANCELLED)
    if (bookingStatus !== 'HOLD') {
      const isLateCancelled = bookingStatus === 'CANCELLED';
      const matchedStatus = isLateCancelled ? 'LATE_CONFLICT' : `BOOKING_${bookingStatus}`;
      await appendTransaction({
        transaction_id: transactionId,
        gateway: payload.gateway || '',
        transaction_date: payload.transactionDate || '',
        account_number: payload.accountNumber || '',
        transfer_type: transferType,
        transfer_amount: transferAmount,
        transfer_content: transferContent,
        booking_id: bookingId,
        matched_status: matchedStatus,
        status: matchedStatus,
        note: isLateCancelled
          ? 'Khách chuyển tiền trễ sau khi đơn đã hủy — cần quản lý kiểm tra hoàn tiền/đổi phòng'
          : `Đơn đang ở trạng thái ${bookingStatus}`,
      });

      if (isLateCancelled) {
        await sendTelegramMessage(
          managerChatId,
          [
            `🚨 <b>CẢNH BÁO KHẨN: KHÁCH CHUYỂN TIỀN TRỄ (ĐƠN ĐÃ HỦY)</b>`,
            `• Mã đơn: <code>${bookingId}</code>`,
            `• Khách: ${gName} (${gPhone})`,
            `• Phòng cũ: ${booking.room_id} (Căn ${booking.unit_no})`,
            `• Lịch: ${booking.check_in} → ${booking.check_out}`,
            `• Số tiền nhận: <b>${transferAmount.toLocaleString('vi-VN')}đ</b>`,
            `• Mã GD SePay: <code>${transactionId}</code>`,
            `⚠️ <b>KHÔNG tự động xác nhận đè đơn mới.</b> Vui lòng kiểm tra phòng trống để đổi phòng hoặc hoàn tiền cho khách.`,
          ].join('\n'),
          { parseMode: 'HTML' }
        ).catch((err) => {
          console.warn('[SePay] Telegram late conflict alert failed:', err.message);
        });
      }
      return;
    }

    // 3. Kiểm tra số tiền chuyển khoản (khóa theo room_id để chống xung đột)
    await withRoomLock(booking.room_id, async () => {
      if (transferAmount >= depositAmount) {
        pendingReceiptBookings.delete(bookingId);
        const dueMs = nowMs() + getDepositConfirmDelayMs();
        const baseNote = stripPendingConfirmTag(booking.note || booking.notes || '');
        const pendingTag = booking.psid ? formatPendingConfirmTag(dueMs, transferAmount) : '';
        const nextNote = [baseNote, pendingTag].filter(Boolean).join(' ');

        await updateBookingStatus(bookingId, {
          status: 'CONFIRMED',
          hold_expires_at: '',
          note: nextNote,
          notes: nextNote,
        });

        await appendTransaction({
          transaction_id: transactionId,
          gateway: payload.gateway || '',
          transaction_date: payload.transactionDate || '',
          account_number: payload.accountNumber || '',
          transfer_type: transferType,
          transfer_amount: transferAmount,
          transfer_content: transferContent,
          booking_id: bookingId,
          matched_status: 'MATCHED',
          status: 'MATCHED',
          note: 'Tự động khớp đủ cọc',
        });

        // Schedule customer's 1-minute confirmation notice BEFORE making external GoHost calls
        // so a slow PMS response can never starve the confirmation timer.
        if (booking.psid) {
          scheduleDepositConfirmationNotice({
            bookingId,
            psid: booking.psid,
            amount: transferAmount,
            dueMs,
            originBaseUrl,
          });
        }

        const ghPushRes = isGohostEnabled()
          ? await pushConfirmedBookingToGohost(
              { ...booking, status: 'CONFIRMED', note: nextNote, notes: nextNote },
              { paidAmount: transferAmount }
            ).catch((err) => ({ ok: false, error: err.message }))
          : null;

        const gohostLines = [];
        if (ghPushRes?.gohostId) {
          gohostLines.push(
            ghPushRes.upgradedFromHold
              ? `• GoHost PMS: Đã ghi nhận cọc (<code>${escapeHtmlSafe(ghPushRes.gohostId)}</code>)`
              : `• GoHost PMS: Đã khóa phòng (<code>${escapeHtmlSafe(ghPushRes.gohostId)}</code>)`
          );
        } else if (ghPushRes?.ok === false) {
          gohostLines.push(
            `• ⚠️ GoHost PMS lỗi đồng bộ: ${escapeHtmlSafe(ghPushRes.error || ghPushRes.reason || 'unknown')} — vui lòng nhập tay lên GoHost!`
          );
        }

        await sendTelegramMessage(
          managerChatId,
          [
            `💸 <b>TỰ ĐỘNG KHỚP CỌC</b>`,
            `• Mã đơn: <code>${bookingId}</code>`,
            `• Khách: ${gName} (${gPhone})`,
            `• Phòng: ${booking.room_id} (Căn ${booking.unit_no})`,
            `• Số tiền nhận: <b>${transferAmount.toLocaleString('vi-VN')}đ</b> (Yêu cầu cọc: ${depositAmount.toLocaleString('vi-VN')}đ)`,
            `• Mã GD SePay: <code>${transactionId}</code>`,
            ...(booking.psid ? [`• Thông báo khách: Tự động gửi sau 1 phút`] : []),
            ...gohostLines,
          ].join('\n'),
          { parseMode: 'HTML' }
        ).catch((err) => {
          console.warn('[SePay] Telegram notify failed:', err.message);
        });
      } else {
        // Chuyển thiếu tiền: giữ nguyên HOLD và cảnh báo quản lý kiểm tra
        const shortfall = depositAmount - transferAmount;
        await appendTransaction({
          transaction_id: transactionId,
          gateway: payload.gateway || '',
          transaction_date: payload.transactionDate || '',
          account_number: payload.accountNumber || '',
          transfer_type: transferType,
          transfer_amount: transferAmount,
          transfer_content: transferContent,
          booking_id: bookingId,
          matched_status: 'UNDERPAID',
          status: 'UNDERPAID',
          note: `Chuyển thiếu ${shortfall.toLocaleString('vi-VN')}đ`,
        });

        await sendTelegramMessage(
          managerChatId,
          [
            `⚠️ <b>KHÁCH CHUYỂN THIẾU TIỀN CỌC (GIỮ NGUYÊN HOLD)</b>`,
            `• Mã đơn: <code>${bookingId}</code>`,
            `• Khách: ${gName} (${gPhone})`,
            `• Đã nhận: <b>${transferAmount.toLocaleString('vi-VN')}đ</b>`,
            `• Tiền cọc yêu cầu: <b>${depositAmount.toLocaleString('vi-VN')}đ</b> (Thiếu ${shortfall.toLocaleString('vi-VN')}đ)`,
            `• Mã GD SePay: <code>${transactionId}</code>`,
            `Vui lòng kiểm tra và liên hệ khách hoặc bấm chốt thủ công nếu đồng ý.`,
          ].join('\n'),
          {
            parseMode: 'HTML',
            inlineKeyboard: [
              [
                {
                  text: '✅ Chấp nhận & Chốt đơn',
                  callback_data: `confirm:${bookingId}`,
                },
                {
                  text: '❌ Hủy / Nhả phòng',
                  callback_data: `cancel:${bookingId}`,
                },
              ],
            ],
          }
        ).catch((err) => {
          console.warn('[SePay] Telegram underpaid alert failed:', err.message);
        });
      }
    });
  });
}

/**
 * Option A: Auto-send Private Reply DM on Tier 2 comments (`feed` / `comments` webhook).
 * Does NOT post public comments from Soda_chatbot; public reply is handled by care agents.
 */
async function handleCommentWebhookChanges(body) {
  if (String(process.env.AUTO_TIER2_COMMENT_DM || 'true').trim().toLowerCase() === 'false') {
    return { processed: 0, sent: 0, tier3: 0 };
  }

  const events = extractCommentEventsFromWebhook(body, {
    pageId: process.env.FB_PAGE_ID || '',
    igUserId: process.env.IG_USER_ID || DEFAULT_IG_USER_ID,
  });
  const managerChatId = getManagerChatId();

  let sent = 0;
  let tier3 = 0;

  for (const ev of events) {
    const { tier, matched } = classifyCommentTier(ev.text);
    const dedupKey = `${ev.platform}:${ev.commentId}`;

    if (tier === 'tier3') {
      tier3 += 1;
      if (process.env.TELEGRAM_BOT_TOKEN && managerChatId) {
        await sendTelegramMessage(
          managerChatId,
          [
            '🚨 <b>BÌNH LUẬN TẦNG 3 (KHÔNG TỰ ĐỘNG NHẮN)</b>',
            `• Kênh: <b>${escapeHtmlSafe(ev.platform)}</b>`,
            `• Khách: ${escapeHtmlSafe(ev.authorName || 'N/A')}`,
            `• Comment ID: <code>${escapeHtmlSafe(ev.commentId)}</code>`,
            `• Từ khóa: <code>${escapeHtmlSafe(matched || '')}</code>`,
            `• Nội dung (UNTRUSTED): ${escapeHtmlSafe(String(ev.text).slice(0, 240))}`,
          ].join('\n'),
          { parseMode: 'HTML' }
        ).catch((err) => {
          console.warn('[CommentWebhook] Telegram Tier 3 alert failed:', err.message);
        });
      }
      continue;
    }

    if (tier !== 'tier2') continue;
    if (sentPrivateReplyCommentIds.has(dedupKey)) continue;

    markPrivateReplySent(dedupKey);
    try {
      await sendPrivateReplyByCommentId({
        platform: ev.platform,
        commentId: ev.commentId,
        text: DEFAULT_TIER2_DM_MESSAGE,
      });
      sent += 1;

      if (process.env.TELEGRAM_BOT_TOKEN && managerChatId) {
        await sendTelegramMessage(
          managerChatId,
          [
            '💬 <b>TỰ ĐỘNG NHẮN TIN TẦNG 2 (PRIVATE REPLY)</b>',
            `• Kênh: <b>${escapeHtmlSafe(ev.platform)}</b>`,
            `• Khách: ${escapeHtmlSafe(ev.authorName || 'N/A')}`,
            `• Comment ID: <code>${escapeHtmlSafe(ev.commentId)}</code>`,
            `• Nội dung (UNTRUSTED): ${escapeHtmlSafe(String(ev.text).slice(0, 200))}`,
          ].join('\n'),
          { parseMode: 'HTML' }
        ).catch((err) => {
          console.warn('[CommentWebhook] Telegram Tier 2 alert failed:', err.message);
        });
      }
    } catch (err) {
      const errMsg = String(err?.message || err);
      if (!/already/i.test(errMsg)) {
        sentPrivateReplyCommentIds.delete(dedupKey);
      }
      console.error(`[CommentWebhook] Private Reply failed (${dedupKey}):`, errMsg);
    }
  }

  return { processed: events.length, sent, tier3 };
}

/**
 * Asynchronous handler for Meta Page & Instagram webhook entries.
 */
async function processMessengerWebhook(body) {
  const isInstagram = body?.object === 'instagram';
  const configuredIgId = String(process.env.IG_USER_ID || DEFAULT_IG_USER_ID).trim();
  const entries = Array.isArray(body?.entry) ? body.entry : [];
  for (const entry of entries) {
    const entryId = String(entry?.id || '').trim();
    if (!isInstagram && entryId) {
      recordKnownFbPageId(entryId);
    }
    const events = Array.isArray(entry.messaging) ? entry.messaging : [];
    for (const event of events) {
      if (event.message?.is_echo) {
        const rawRecipientId = String(event.recipient?.id || '').trim();
        if (!rawRecipientId) continue;
        const psid = isInstagram ? `ig:${rawRecipientId}` : rawRecipientId;
        const echoMid = String(event.message.mid || '').trim();
        const echoText = String(event.message.text || '').trim();
        const hasAttachments =
          Array.isArray(event.message.attachments) && event.message.attachments.length > 0;
        if (!echoText && !hasAttachments) continue;

        if (wasMessageSentByBot(echoMid)) continue;
        if (isOwnAppEcho(event.message)) continue;
        if (
          isRecentBotOutgoingEcho(psid, {
            text: echoText,
            hasAttachment: hasAttachments,
          })
        ) {
          continue;
        }
        if (!hasAttachments && isPageSystemNoiseMessage(echoText)) continue;

        const echoKey = echoMid ? `echo:${echoMid}` : '';
        if (!echoKey || !processedMessageMids.has(echoKey)) {
          if (echoKey) markMessageMidProcessed(echoKey);
          await pauseBotForHumanAdmin(psid, {
            text: echoText,
            hasAttachments,
          });
          console.log(
            `[Webhook] Human admin replied to ${psid} — paused bot for ${HUMAN_ADMIN_PAUSE_MINUTES} minutes`
          );
        }
        continue;
      }
      if (isInstagram) {
        const senderId = String(event?.sender?.id || '').trim();
        if (!senderId) continue;
        if (senderId === entryId || (configuredIgId && senderId === configuredIgId)) continue;
        if (!event.message && !event.postback) continue;
      }
      const rawMid = String(event.message?.mid || '').trim();
      if (rawMid) {
        const midKey = `${isInstagram ? 'ig' : 'fb'}:${rawMid}`;
        if (processedMessageMids.has(midKey)) {
          console.log(`[Webhook] Duplicate message mid ignored: ${midKey}`);
          continue;
        }
        markMessageMidProcessed(midKey);
      }
      await handleMessagingEvent(event, {
        channel: isInstagram ? 'instagram' : 'facebook',
      });
    }
  }

  await handleCommentWebhookChanges(body);
}

async function handleMessagingEvent(event, { channel = 'facebook' } = {}) {
  const rawSenderId = event?.sender?.id;
  if (!rawSenderId) return;
  const psid = channel === 'instagram' ? `ig:${rawSenderId}` : String(rawSenderId);

  try {
    if (event.message) {
      const text = event.message.text || '';
      const attachments = event.message.attachments || [];
      const replyToMid = event.message.reply_to?.mid || '';
      const quotedText = replyToMid
        ? await fetchQuotedMessageText(replyToMid, { channel }).catch(() => null)
        : null;
      if (!text && !quotedText && (!Array.isArray(attachments) || attachments.length === 0)) return;
      await handleIncomingCustomerMessage({
        psid,
        text,
        attachments,
        mid: event.message.mid || '',
        quotedText: quotedText || '',
      });
    } else if (event.postback?.payload) {
      const payload = String(event.postback.payload);
      const postbackText = payload.startsWith('BOOK_ROOM:')
        ? `Tôi muốn đặt phòng mã ${payload.slice('BOOK_ROOM:'.length)}`
        : event.postback.title || payload;

      await handleIncomingCustomerMessage({
        psid,
        text: postbackText,
        attachments: [],
        immediate: true,
      });
    }
  } catch (err) {
    const label = channel === 'instagram' ? 'Instagram' : 'Messenger';
    console.error(`[${label}] Failed handling event for ${psid}:`, err);
  }
}

/**
 * GoHost PMS Webhook Receiver (Direction 1: OTA/PMS -> Google Sheet BOOKINGS)
 * Must reply 2xx within 5 seconds; verifies X-Gohost-Signature HMAC-SHA256.
 */
async function processGohostWebhook(body, headers = {}) {
  const eventType = String(
    headers['x-gohost-event'] || body?.event || body?.type || ''
  ).trim().toLowerCase();
  const eventId = String(
    headers['x-gohost-event-id'] || body?.id || ''
  ).trim();

  if (eventType === 'webhook.ping') {
    return { ok: true, pong: true };
  }

  if (eventId && processedGohostEventIds.has(eventId)) {
    console.log(`[GoHost] Duplicate webhook event ignored: ${eventId}`);
    return { ok: true, duplicate: true };
  }
  if (eventId) markGohostEventProcessed(eventId);

  const supported = new Set([
    'booking.created',
    'booking.updated',
    'booking.confirmed',
    'booking.cancelled',
    'booking.checked_in',
    'booking.checked_out',
  ]);
  if (eventType && !supported.has(eventType)) {
    return { ok: true, ignored: true, eventType };
  }

  const result = await syncGohostBookingToSheet(body, { eventType });
  const managerChatId = getManagerChatId();
  if (result?.ok && managerChatId && (result.created > 0 || result.cancelled > 0 || result.unmapped > 0)) {
    const srcLabel = escapeHtmlSafe(result.sourceName || 'GoHost/OTA');
    const summaryLines = [];
    if (result.created > 0) {
      summaryLines.push(
        `🛎️ <b>ĐỒNG BỘ ĐƠN MỚI TỪ GOHOST (BLOCKED)</b>`,
        `• Kênh: <b>${srcLabel}</b> | Mã: <code>GH-${escapeHtmlSafe(result.gohostId)}</code>`,
        `• Số phòng đã khóa trên Sheet: <b>${result.created}</b>`
      );
    } else if (result.cancelled > 0) {
      summaryLines.push(
        `❌ <b>ĐÃ NHẢ PHÒNG TỪ GOHOST (CANCELLED)</b>`,
        `• Kênh: <b>${srcLabel}</b> | Mã: <code>GH-${escapeHtmlSafe(result.gohostId)}</code>`,
        `• Số phòng đã nhả trên Sheet: <b>${result.cancelled}</b>`
      );
    } else if (result.unmapped > 0) {
      summaryLines.push(
        `⚠️ <b>ĐƠN GOHOST CHƯA KHỚP HẠNG PHÒNG</b>`,
        `• Mã: <code>${escapeHtmlSafe(result.gohostId)}</code> | Vui lòng kiểm tra tab ROOMS/BOOKINGS.`
      );
    }
    if (summaryLines.length > 0 && process.env.TELEGRAM_BOT_TOKEN) {
      await sendTelegramMessage(managerChatId, summaryLines.join('\n'), {
        parseMode: 'HTML',
      }).catch((err) => {
        console.warn('[GoHost] Telegram notify failed:', err.message);
      });
    }
  }
  return result;
}

app.post('/gohost-webhook', async (req, res) => {
  const sigCheck = verifyGohostWebhookSignature(req.rawBody, req.get('X-Gohost-Signature'));
  if (!sigCheck.ok) {
    console.warn(`[GoHost] Rejected POST /gohost-webhook: ${sigCheck.reason}`);
    return res.status(401).json({ ok: false, error: sigCheck.reason || 'Unauthorized' });
  }

  const eventType = String(req.get('X-Gohost-Event') || req.body?.event || req.body?.type || '')
    .trim()
    .toLowerCase();
  if (eventType === 'webhook.ping') {
    return res.status(200).json({ ok: true, pong: true });
  }

  triggerThrottledHoldCleanup();
  await awaitWithTimeout(
    processGohostWebhook(req.body, req.headers),
    GOHOST_WEBHOOK_WAIT_MS,
    'GoHost'
  );
  return res.status(200).json({ ok: true });
});

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  startHoldCleanupJob();
  app.listen(PORT, () => {
    console.log(`Soda Homestay Chatbot server listening on port ${PORT}`);
  });
}

export {
  app,
  clearGohostEventCache,
  clearProcessedMessageMidsCache,
  clearSentPrivateReplyCache,
  handleCommentWebhookChanges,
  processGohostWebhook,
  processMessengerWebhook,
  processSepayWebhook,
};
