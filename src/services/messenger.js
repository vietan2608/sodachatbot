import { nowMs } from '../utils/clock.js';

const GRAPH_API_VERSION = 'v27.0';
const GRAPH_API_BASE = `https://graph.facebook.com/${GRAPH_API_VERSION}`;
const DEFAULT_IG_USER_ID = '17841444851604259';
const MAX_BOT_SENT_MIDS = 5000;
const BOT_OUTGOING_ECHO_TTL_MS = 12_000;

let messengerTransport = null;
let messengerHistoryFetcher = null;
let typingSimulationEnabled = true;
let knownFbPageId = '';
const botSentMessageIds = new Set();
const recentBotOutgoingSends = new Map();

export function recordKnownFbPageId(pageId) {
  const clean = String(pageId || '').trim();
  if (clean && !clean.startsWith('ig:')) {
    knownFbPageId = clean;
  }
}

export function clearKnownFbPageId() {
  knownFbPageId = '';
}

function pruneRecentBotOutgoingSends(now = nowMs()) {
  for (const [key, list] of recentBotOutgoingSends.entries()) {
    const alive = list.filter((item) => now - item.atMs <= BOT_OUTGOING_ECHO_TTL_MS);
    if (alive.length === 0) {
      recentBotOutgoingSends.delete(key);
    } else if (alive.length !== list.length) {
      recentBotOutgoingSends.set(key, alive);
    }
  }
}

/**
 * Record an outgoing bot message before the Send API returns, closing the race window
 * where Meta delivers the `is_echo` webhook before the HTTP response provides `message_id`.
 */
export function recordBotOutgoingSend(psid, { text = '', hasAttachment = false } = {}) {
  const key = String(psid || '').trim();
  if (!key) return;
  const now = nowMs();
  pruneRecentBotOutgoingSends(now);
  const normText = sanitizeMessengerText(text).replace(/\s+/g, ' ').trim();
  if (!normText && !hasAttachment) return;
  const list = recentBotOutgoingSends.get(key) || [];
  list.push({
    text: normText,
    hasAttachment: Boolean(hasAttachment),
    atMs: now,
  });
  recentBotOutgoingSends.set(key, list.slice(-40));
}

export function isRecentBotOutgoingEcho(psid, { text = '', hasAttachment = false } = {}) {
  const key = String(psid || '').trim();
  if (!key) return false;
  const now = nowMs();
  pruneRecentBotOutgoingSends(now);
  const list = recentBotOutgoingSends.get(key);
  if (!list || list.length === 0) return false;

  const normText = sanitizeMessengerText(text).replace(/\s+/g, ' ').trim();
  const idx = list.findIndex((item) => {
    if (normText && item.text) {
      return item.text === normText;
    }
    if (!normText && hasAttachment && item.hasAttachment) {
      return true;
    }
    return false;
  });

  if (idx === -1) return false;
  list.splice(idx, 1);
  if (list.length === 0) recentBotOutgoingSends.delete(key);
  return true;
}

export function clearBotOutgoingSends() {
  recentBotOutgoingSends.clear();
}

export function isOwnAppEcho(message) {
  const configuredAppId = String(process.env.FB_APP_ID || '').trim();
  if (!configuredAppId) return false;
  const msgAppId = String(message?.app_id || '').trim();
  return Boolean(msgAppId) && msgAppId === configuredAppId;
}

export function setTypingSimulationEnabled(enabled) {
  typingSimulationEnabled = Boolean(enabled);
}

/**
 * Strip accidental Markdown tokens and leaked tool-call syntax so Facebook Messenger
 * always displays clean natural text.
 */
export function sanitizeMessengerText(text) {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/>?<call:[^>}\n]*\}?/gi, '')
    .replace(/\|\|\s*SPLIT\s*(?:\|\|)?/gi, '\n\n')
    .replace(/```/g, '')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*\*[ \t]+/gm, '- ')
    .replace(/^[ \t]*[1-9]\.[ \t]+(?=\p{L})/gmu, '- ')
    .replace(/\*\*(.*?)\*\*/gs, '$1')
    .replace(/__(.*?)__/gs, '$1')
    .replace(/\*\*/g, '')
    .replace(/__/g, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/`/g, '')
    .replace(/(^|[\s(])\*([^*\n]+?)\*(?=$|[\s.,!?;:)])/g, '$1$2')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Split a model reply on `||SPLIT||` (or malformed `||SPLIT`) into at most 2 clean Messenger bubbles.
 */
export function splitMessengerBubbles(rawText) {
  const rawParts = String(rawText ?? '')
    .split(/\|\|\s*SPLIT\s*(?:\|\|)?/i)
    .map((part) => sanitizeMessengerText(part))
    .filter(Boolean);

  if (rawParts.length <= 2) return rawParts;
  return [rawParts[0], rawParts.slice(1).join('\n\n')];
}

/**
 * Natural human typing delay scaled by message length, clamped to [700ms, 2000ms].
 */
export function computeTypingDelayMs(text) {
  const len = String(text ?? '').length;
  return Math.min(Math.max(len * 18, 700), 2000);
}

export function setMessengerTransport(fn) {
  messengerTransport = typeof fn === 'function' ? fn : null;
}

export function resetMessengerTransport() {
  messengerTransport = null;
}

export function setMessengerHistoryFetcher(fn) {
  messengerHistoryFetcher = typeof fn === 'function' ? fn : null;
}

export function resetMessengerHistoryFetcher() {
  messengerHistoryFetcher = null;
}

export function markBotSentMessageId(mid) {
  const clean = String(mid || '').trim();
  if (!clean) return;
  if (botSentMessageIds.size >= MAX_BOT_SENT_MIDS) {
    const first = botSentMessageIds.values().next().value;
    if (first !== undefined) botSentMessageIds.delete(first);
  }
  botSentMessageIds.add(clean);
}

export function wasMessageSentByBot(mid) {
  const clean = String(mid || '').trim();
  return clean ? botSentMessageIds.has(clean) : false;
}

export function clearBotSentMessageIds() {
  botSentMessageIds.clear();
  recentBotOutgoingSends.clear();
}

/**
 * Filter out Facebook Page automated system notices / Instant Replies / CRM tags
 * so they do not pollute the AI conversation history.
 */
export function isPageSystemNoiseMessage(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  return (
    /^Cảm ơn bạn đã liên hệ Soda House/i.test(t) ||
    /^Đã thêm nhãn tự động:/i.test(t) ||
    /đã chỉ định cuộc trò chuyện này cho/i.test(t) ||
    /đã đánh dấu trạng thái đơn đặt hàng/i.test(t)
  );
}

function getPageAccessToken() {
  const token = process.env.FB_PAGE_ACCESS_TOKEN;
  if (!token) {
    throw new Error('Missing FB_PAGE_ACCESS_TOKEN environment variable');
  }
  return token;
}

function redactGraphError(msg) {
  return String(msg)
    .replace(/(access_token=)[^&\s"']+/gi, '$1<REDACTED>')
    .replace(/\b(EAA[A-Za-z0-9_-]{20,}|THAA[A-Za-z0-9_-]{20,})\b/g, '<REDACTED_TOKEN>');
}

/**
 * Parse a recipient identifier into channel + raw platform ID.
 * Instagram recipients are prefixed with `ig:` (e.g. `ig:17841999999999999`).
 *
 * @param {string} recipientId
 * @returns {{ channel: 'facebook'|'instagram', id: string }}
 */
export function parseRecipient(recipientId) {
  const raw = String(recipientId ?? '').trim();
  if (raw.startsWith('ig:')) {
    return { channel: 'instagram', id: raw.slice(3).trim() };
  }
  return { channel: 'facebook', id: raw };
}

/**
 * Return true when the recipient identifier routes to Instagram DM.
 *
 * @param {string} recipientId
 * @returns {boolean}
 */
export function isInstagramRecipient(recipientId) {
  return parseRecipient(recipientId).channel === 'instagram';
}

/**
 * Truncate text safely to at most maxLen characters (default 80 for Generic Template).
 *
 * @param {string} text
 * @param {number} [maxLen=80]
 * @returns {string}
 */
export function truncateText(text, maxLen = 80) {
  const str = String(text ?? '').trim();
  if (str.length <= maxLen) return str;
  return `${str.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

async function callSendApi(payload, { channel = 'facebook' } = {}) {
  const recipientId = String(payload?.recipient?.id || '').trim();
  if (recipientId && payload?.message) {
    const psidKey = channel === 'instagram' ? `ig:${recipientId}` : recipientId;
    recordBotOutgoingSend(psidKey, {
      text: payload.message.text || '',
      hasAttachment: Boolean(payload.message.attachment),
    });
  }

  if (messengerTransport) {
    const res =
      channel === 'instagram'
        ? await messengerTransport({ type: 'api', channel: 'instagram', payload })
        : await messengerTransport({ type: 'api', payload });
    if (res?.message_id) markBotSentMessageId(res.message_id);
    return res;
  }

  if (channel === 'instagram') {
    const token = process.env.IG_ACCESS_TOKEN || getPageAccessToken();
    const igUserId = String(process.env.IG_USER_ID || DEFAULT_IG_USER_ID).trim();
    const igPayload = { ...payload };
    delete igPayload.messaging_type;
    const url = `${GRAPH_API_BASE}/${encodeURIComponent(igUserId)}/messages?access_token=${encodeURIComponent(token)}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(igPayload),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errMsg = data?.error?.message || res.statusText || 'Unknown Instagram Messaging API error';
      throw new Error(`Instagram Messaging API error (${res.status}): ${redactGraphError(errMsg)}`);
    }
    if (data?.message_id) markBotSentMessageId(data.message_id);
    return data;
  }

  const token = getPageAccessToken();
  const url = `${GRAPH_API_BASE}/me/messages?access_token=${encodeURIComponent(token)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errMsg = data?.error?.message || res.statusText || 'Unknown Messenger API error';
    throw new Error(`Messenger API error (${res.status}): ${redactGraphError(errMsg)}`);
  }
  if (data?.message_id) markBotSentMessageId(data.message_id);
  return data;
}

/**
 * Fetch the text of a message that a customer replied to (`event.message.reply_to.mid`).
 * Returns null cleanly during offline tests or if the message cannot be loaded.
 */
export async function fetchQuotedMessageText(mid, { channel = 'facebook' } = {}) {
  const cleanMid = String(mid || '').trim();
  if (!cleanMid) return null;

  if (messengerHistoryFetcher) {
    const res = await messengerHistoryFetcher({ type: 'quoted', mid: cleanMid, channel });
    const txt = String(res || '').trim();
    return txt || null;
  }

  if (messengerTransport) return null;
  if (channel !== 'facebook') return null;
  const token = process.env.FB_PAGE_ACCESS_TOKEN;
  if (!token) return null;

  const url = `${GRAPH_API_BASE}/${encodeURIComponent(cleanMid)}?fields=id,created_time,from,message&access_token=${encodeURIComponent(token)}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.warn(
        `[Messenger] fetchQuotedMessageText failed (${res.status}): ${redactGraphError(data?.error?.message || res.statusText)}`
      );
      return null;
    }
    const text = String(data?.message || '').trim();
    return text && !isPageSystemNoiseMessage(text) ? text : null;
  } catch (err) {
    console.warn(`[Messenger] fetchQuotedMessageText error: ${redactGraphError(err.message)}`);
    return null;
  }
}

/**
 * Fetch recent messages from the Meta Conversations API to re-hydrate AI memory
 * after a Cloud Run container restart / cold start.
 * Returns { ok, messages } where messages are sorted oldest -> newest within maxAgeMs (default 30 days).
 */
export async function fetchRecentThreadMessagesWithStatus(
  psid,
  { limit = 50, maxAgeMs = 30 * 24 * 60 * 60 * 1000 } = {}
) {
  const { channel, id } = parseRecipient(psid);
  if (!id) return { ok: true, messages: [] };

  let rawMessages = [];
  let ownerId = '';

  if (messengerHistoryFetcher) {
    const fetched = await messengerHistoryFetcher({ type: 'thread', psid, limit, maxAgeMs });
    if (Array.isArray(fetched)) {
      rawMessages = fetched;
    } else if (fetched && Array.isArray(fetched.messages)) {
      rawMessages = fetched.messages;
      ownerId = String(fetched.ownerId || '').trim();
    }
  } else {
    if (messengerTransport) return { ok: false, messages: [] };
    const token =
      channel === 'instagram'
        ? process.env.IG_ACCESS_TOKEN || process.env.FB_PAGE_ACCESS_TOKEN
        : process.env.FB_PAGE_ACCESS_TOKEN;
    if (!token) return { ok: false, messages: [] };

    ownerId =
      channel === 'instagram'
        ? String(process.env.IG_USER_ID || DEFAULT_IG_USER_ID).trim()
        : String(process.env.FB_PAGE_ID || knownFbPageId || '').trim();

    if (!ownerId && channel === 'facebook') {
      try {
        const meRes = await fetch(
          `${GRAPH_API_BASE}/me?fields=id&access_token=${encodeURIComponent(token)}`,
          { signal: AbortSignal.timeout(4000) }
        );
        const meData = await meRes.json().catch(() => ({}));
        if (meRes.ok && meData?.id) {
          ownerId = String(meData.id).trim();
          recordKnownFbPageId(ownerId);
        }
      } catch (err) {
        console.warn(`[Messenger] /me lookup error: ${redactGraphError(err.message)}`);
      }
    }

    if (!ownerId) return { ok: false, messages: [] };

    const url =
      channel === 'instagram'
        ? `${GRAPH_API_BASE}/${encodeURIComponent(ownerId)}/conversations?platform=instagram&user_id=${encodeURIComponent(id)}&fields=id,messages.limit(${encodeURIComponent(limit)}){id,created_time,from,message}&access_token=${encodeURIComponent(token)}`
        : `${GRAPH_API_BASE}/${encodeURIComponent(ownerId)}/conversations?user_id=${encodeURIComponent(id)}&fields=id,messages.limit(${encodeURIComponent(limit)}){id,created_time,from,message}&access_token=${encodeURIComponent(token)}`;

    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        console.warn(
          `[Messenger] fetchRecentThreadMessages failed (${channel}, ${res.status}): ${redactGraphError(data?.error?.message || res.statusText)}`
        );
        return { ok: false, messages: [] };
      }
      rawMessages = data?.data?.[0]?.messages?.data || [];
    } catch (err) {
      console.warn(
        `[Messenger] fetchRecentThreadMessages error (${channel}): ${redactGraphError(err.message)}`
      );
      return { ok: false, messages: [] };
    }
  }

  const cutoffMs = nowMs() - maxAgeMs;
  const parsed = [];

  for (const m of rawMessages) {
    if (!m) continue;
    const text = String(m.text ?? m.message ?? '').trim();
    if (!text || isPageSystemNoiseMessage(text)) continue;

    const createdRaw = m.createdTimeMs ?? m.created_time;
    const createdTimeMs =
      typeof createdRaw === 'number' ? createdRaw : Date.parse(String(createdRaw || ''));
    if (!Number.isFinite(createdTimeMs) || createdTimeMs < cutoffMs) continue;

    const fromId = String(m.from?.id || '').trim();
    const role =
      m.role === 'user' || m.role === 'model'
        ? m.role
        : ownerId && fromId === ownerId
          ? 'model'
          : 'user';

    parsed.push({
      mid: String(m.mid || m.id || '').trim(),
      role,
      text,
      createdTimeMs,
    });
  }

  parsed.sort((a, b) => a.createdTimeMs - b.createdTimeMs);
  return { ok: true, messages: parsed };
}

export async function fetchRecentThreadMessages(
  psid,
  { limit = 50, maxAgeMs = 30 * 24 * 60 * 60 * 1000 } = {}
) {
  const res = await fetchRecentThreadMessagesWithStatus(psid, { limit, maxAgeMs });
  return res.messages;
}

/**
 * Send sender_action (e.g. 'typing_on', 'typing_off', 'mark_seen') in a separate request.
 *
 * @param {string} psid
 * @param {'typing_on'|'typing_off'|'mark_seen'} [action='typing_on']
 */
export async function sendSenderAction(psid, action = 'typing_on') {
  const { channel, id } = parseRecipient(psid);
  return callSendApi(
    {
      recipient: { id },
      sender_action: action,
    },
    { channel }
  );
}

/**
 * Convenience wrapper for typing_on indicator.
 *
 * @param {string} psid
 */
export async function sendTypingOn(psid) {
  return sendSenderAction(psid, 'typing_on');
}

/**
 * Send a text message with messaging_type: 'RESPONSE'.
 *
 * @param {string} psid
 * @param {string} text
 */
export async function sendText(psid, text) {
  const { channel, id } = parseRecipient(psid);
  const cleanText = sanitizeMessengerText(text);
  if (!cleanText) return null;
  const payload = {
    recipient: { id },
    ...(channel === 'facebook' ? { messaging_type: 'RESPONSE' } : {}),
    message: {
      text: cleanText,
    },
  };
  return callSendApi(payload, { channel });
}

/**
 * Send a model reply as 1-2 natural Messenger chat bubbles with sequential typing_on pacing.
 */
export async function sendNaturalMessengerReply(psid, rawText) {
  const bubbles = splitMessengerBubbles(rawText);
  const results = [];
  for (const bubble of bubbles) {
    await sendTypingOn(psid).catch((err) => {
      console.warn('[Messenger] typing_on failed:', err.message);
    });
    if (typingSimulationEnabled) {
      const delayMs = computeTypingDelayMs(bubble);
      await new Promise((r) => setTimeout(r, delayMs));
    }
    const res = await sendText(psid, bubble);
    results.push(res);
  }
  return results;
}

/**
 * Send a reusable Meta attachment_id of a given type ('image' | 'video').
 *
 * @param {string} psid
 * @param {'image'|'video'} type
 * @param {string} attachmentId
 */
async function sendAttachmentById(psid, type, attachmentId) {
  const { channel, id } = parseRecipient(psid);
  const payload = {
    recipient: { id },
    ...(channel === 'facebook' ? { messaging_type: 'RESPONSE' } : {}),
    message: {
      attachment: {
        type,
        payload: {
          attachment_id: String(attachmentId),
        },
      },
    },
  };
  return callSendApi(payload, { channel });
}

/**
 * Send a single image using a reusable Meta attachment_id.
 *
 * @param {string} psid
 * @param {string} attachmentId
 */
export async function sendImageByAttachmentId(psid, attachmentId) {
  return sendAttachmentById(psid, 'image', attachmentId);
}

/**
 * Send a single video using a reusable Meta attachment_id.
 *
 * @param {string} psid
 * @param {string} attachmentId
 */
export async function sendVideoByAttachmentId(psid, attachmentId) {
  return sendAttachmentById(psid, 'video', attachmentId);
}

/**
 * Send a single image using a direct public URL.
 *
 * @param {string} psid
 * @param {string} imageUrl
 */
export async function sendImageUrl(psid, imageUrl) {
  const { channel, id } = parseRecipient(psid);
  if (channel === 'instagram') {
    return callSendApi(
      {
        recipient: { id },
        message: {
          attachment: {
            type: 'image',
            payload: {
              url: String(imageUrl),
            },
          },
        },
      },
      { channel: 'instagram' }
    );
  }

  return callSendApi({
    recipient: { id },
    messaging_type: 'RESPONSE',
    message: {
      attachment: {
        type: 'image',
        payload: {
          url: String(imageUrl),
          is_reusable: false,
        },
      },
    },
  });
}

/**
 * Upload an image Buffer to Messenger Attachment Upload API and send it to the user.
 *
 * @param {string} psid
 * @param {Buffer|Uint8Array} buffer
 * @param {string} [filename='qr.png']
 * @param {string} [mimeType='image/png']
 */
export async function sendImageFromBuffer(
  psid,
  buffer,
  filename = 'qr.png',
  mimeType = 'image/png'
) {
  if (isInstagramRecipient(psid)) {
    throw new Error(
      'Instagram DM does not support Messenger binary message_attachments upload; use sendImageUrl'
    );
  }

  if (messengerTransport) {
    return messengerTransport({
      type: 'upload_image',
      psid: String(psid),
      bufferSize: buffer?.length || 0,
      filename,
      mimeType,
    });
  }

  const token = getPageAccessToken();
  const pageId = process.env.FB_PAGE_ID || 'me';
  const url = `${GRAPH_API_BASE}/${encodeURIComponent(pageId)}/message_attachments?access_token=${encodeURIComponent(token)}`;

  const formData = new FormData();
  formData.append(
    'message',
    JSON.stringify({
      attachment: {
        type: 'image',
        payload: {
          is_reusable: false,
        },
      },
    })
  );
  formData.append('filedata', new Blob([buffer], { type: mimeType }), filename);

  const res = await fetch(url, {
    method: 'POST',
    body: formData,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.attachment_id) {
    const errMsg = data?.error?.message || res.statusText || 'Attachment upload failed';
    throw new Error(`Messenger Attachment Upload error (${res.status}): ${errMsg}`);
  }

  return sendImageByAttachmentId(psid, data.attachment_id);
}

/**
 * Send multiple images in sequence using reusable attachment_ids.
 *
 * @param {string} psid
 * @param {string[]} attachmentIds
 */
export async function sendMultipleImages(psid, attachmentIds = [], { concurrency = 3 } = {}) {
  const ids = attachmentIds.map((id) => String(id).trim()).filter(Boolean);
  const step = Math.max(1, Math.floor(Number(concurrency) || 1));
  const results = [];
  for (let i = 0; i < ids.length; i += step) {
    const chunk = ids.slice(i, i + step);
    const chunkResults = await Promise.all(
      chunk.map((attachmentId) => sendImageByAttachmentId(psid, attachmentId))
    );
    results.push(...chunkResults);
  }
  return results;
}

/**
 * Send multiple videos in sequence using reusable attachment_ids.
 *
 * @param {string} psid
 * @param {string[]} attachmentIds
 */
export async function sendMultipleVideos(psid, attachmentIds = []) {
  const ids = attachmentIds.map((id) => String(id).trim()).filter(Boolean);
  const results = [];
  for (const attachmentId of ids) {
    const res = await sendVideoByAttachmentId(psid, attachmentId);
    results.push(res);
  }
  return results;
}

/**
 * Send a Generic Template Carousel (max 10 cards, title & subtitle <= 80 chars).
 *
 * @param {string} psid
 * @param {Array<{
 *   title: string,
 *   subtitle?: string,
 *   image_url?: string,
 *   default_action?: object,
 *   buttons?: Array<object>
 * }>} cards
 */
export async function sendGenericCarousel(psid, cards = []) {
  if (!Array.isArray(cards) || cards.length === 0) {
    throw new Error('sendGenericCarousel requires at least 1 card');
  }

  const elements = cards.slice(0, 10).map((card) => {
    const element = {
      title: truncateText(card.title, 80),
    };

    if (card.subtitle) {
      element.subtitle = truncateText(card.subtitle, 80);
    }
    if (card.image_url) {
      element.image_url = card.image_url;
    }
    if (card.default_action) {
      element.default_action = card.default_action;
    }
    if (Array.isArray(card.buttons) && card.buttons.length > 0) {
      element.buttons = card.buttons.slice(0, 3);
    }

    return element;
  });

  const { channel, id } = parseRecipient(psid);
  return callSendApi(
    {
      recipient: { id },
      ...(channel === 'facebook' ? { messaging_type: 'RESPONSE' } : {}),
      message: {
        attachment: {
          type: 'template',
          payload: {
            template_type: 'generic',
            elements,
          },
        },
      },
    },
    { channel }
  );
}

/**
 * Send a Meta Private Reply DM triggered from a public Facebook or Instagram comment_id.
 * Supports `messengerTransport` mock during unit tests.
 *
 * @param {{ platform?: 'facebook'|'instagram', commentId: string, text: string, igUserId?: string }} options
 */
export async function sendPrivateReplyByCommentId({
  platform = 'facebook',
  commentId,
  text,
  igUserId = '',
} = {}) {
  const normPlatform = String(platform || '').trim().toLowerCase();
  if (normPlatform !== 'facebook' && normPlatform !== 'instagram') {
    throw new Error(`Unsupported private reply platform: ${normPlatform}`);
  }
  const cleanCommentId = String(commentId || '').trim();
  const cleanText = String(text || '').trim();
  if (!cleanCommentId) {
    throw new Error('sendPrivateReplyByCommentId requires commentId');
  }
  if (!cleanText) {
    throw new Error('sendPrivateReplyByCommentId requires non-empty text');
  }

  const targetId =
    normPlatform === 'instagram'
      ? String(igUserId || process.env.IG_USER_ID || DEFAULT_IG_USER_ID).trim()
      : String(process.env.FB_PAGE_ID || 'me').trim() || 'me';

  if (normPlatform === 'instagram' && !targetId) {
    throw new Error('Missing IG_USER_ID for Instagram Private Reply');
  }

  if (messengerTransport) {
    return messengerTransport({
      type: 'private_reply',
      platform: normPlatform,
      commentId: cleanCommentId,
      text: cleanText,
      targetId,
    });
  }

  const token =
    normPlatform === 'instagram'
      ? process.env.IG_ACCESS_TOKEN || getPageAccessToken()
      : getPageAccessToken();

  const url = `${GRAPH_API_BASE}/${encodeURIComponent(targetId)}/messages?access_token=${encodeURIComponent(token)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      recipient: { comment_id: cleanCommentId },
      message: { text: cleanText },
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const rawMsg = data?.error?.message || res.statusText || 'Unknown Private Reply API error';
    const safeMsg = String(rawMsg)
      .replace(/(access_token=)[^&\s"']+/gi, '$1<REDACTED>')
      .replace(/\b(EAA[A-Za-z0-9_-]{20,}|THAA[A-Za-z0-9_-]{20,})\b/g, '<REDACTED_TOKEN>');
    throw new Error(`Private Reply API error (${normPlatform}, ${res.status}): ${safeMsg}`);
  }
  return data;
}
