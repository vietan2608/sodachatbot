const GRAPH_API_VERSION = 'v27.0';
const GRAPH_API_BASE = `https://graph.facebook.com/${GRAPH_API_VERSION}`;
const DEFAULT_IG_USER_ID = '17841444851604259';

let messengerTransport = null;

export function setMessengerTransport(fn) {
  messengerTransport = typeof fn === 'function' ? fn : null;
}

export function resetMessengerTransport() {
  messengerTransport = null;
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
  if (messengerTransport) {
    if (channel === 'instagram') {
      return messengerTransport({ type: 'api', channel: 'instagram', payload });
    }
    return messengerTransport({ type: 'api', payload });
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
  return data;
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
  const payload = {
    recipient: { id },
    ...(channel === 'facebook' ? { messaging_type: 'RESPONSE' } : {}),
    message: {
      text: String(text),
    },
  };
  return callSendApi(payload, { channel });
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
export async function sendMultipleImages(psid, attachmentIds = []) {
  const ids = attachmentIds.map((id) => String(id).trim()).filter(Boolean);
  const results = [];
  for (const attachmentId of ids) {
    const res = await sendImageByAttachmentId(psid, attachmentId);
    results.push(res);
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
