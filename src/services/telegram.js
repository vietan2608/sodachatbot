const TELEGRAM_API_BASE = 'https://api.telegram.org';

let telegramTransport = null;

export function setTelegramTransport(fn) {
  telegramTransport = typeof fn === 'function' ? fn : null;
}

export function resetTelegramTransport() {
  telegramTransport = null;
}

function getBotToken() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    throw new Error('Missing TELEGRAM_BOT_TOKEN environment variable');
  }
  return token;
}

async function callTelegramApi(method, payload) {
  if (telegramTransport) {
    return telegramTransport({ method, payload });
  }

  const token = getBotToken();
  const url = `${TELEGRAM_API_BASE}/bot${token}/${method}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    const desc = data?.description || res.statusText || 'Unknown Telegram API error';
    throw new Error(`Telegram API error (${method}): ${desc}`);
  }
  return data.result;
}

/**
 * Send an HTML or Markdown message with optional inline_keyboard.
 *
 * @param {string|number} chatId
 * @param {string} text
 * @param {object} [options]
 * @param {'HTML'|'Markdown'|'MarkdownV2'} [options.parseMode='HTML']
 * @param {Array<Array<{ text: string, callback_data?: string, url?: string }>>} [options.inlineKeyboard]
 * @param {boolean} [options.disableWebPagePreview=true]
 */
export async function sendTelegramMessage(
  chatId = process.env.TELEGRAM_MANAGER_CHAT_ID ||
    process.env.TELEGRAM_ADMIN_CHAT_ID ||
    '-5307366345',
  text,
  options = {}
) {
  if (!chatId) {
    throw new Error('Missing Telegram chatId (or TELEGRAM_MANAGER_CHAT_ID)');
  }

  const {
    parseMode = 'HTML',
    inlineKeyboard,
    disableWebPagePreview = true,
  } = options;

  const payload = {
    chat_id: chatId,
    text,
    parse_mode: parseMode,
    disable_web_page_preview: disableWebPagePreview,
  };

  if (Array.isArray(inlineKeyboard) && inlineKeyboard.length > 0) {
    payload.reply_markup = {
      inline_keyboard: inlineKeyboard,
    };
  }

  return callTelegramApi('sendMessage', payload);
}

/**
 * Send a photo (by URL or Buffer) to Telegram with optional caption and inline_keyboard.
 *
 * @param {string|number} chatId
 * @param {string|{ buffer: Buffer|Uint8Array, filename?: string, mimeType?: string }} photo
 * @param {object} [options]
 * @param {string} [options.caption]
 * @param {'HTML'|'Markdown'|'MarkdownV2'} [options.parseMode='HTML']
 * @param {Array<Array<{ text: string, callback_data?: string, url?: string }>>} [options.inlineKeyboard]
 */
export async function sendTelegramPhoto(
  chatId = process.env.TELEGRAM_MANAGER_CHAT_ID ||
    process.env.TELEGRAM_ADMIN_CHAT_ID ||
    '-5307366345',
  photo,
  options = {}
) {
  if (!chatId) {
    throw new Error('Missing Telegram chatId (or TELEGRAM_MANAGER_CHAT_ID)');
  }

  const { caption = '', parseMode = 'HTML', inlineKeyboard } = options;

  if (telegramTransport) {
    const payload = {
      chat_id: chatId,
      photo:
        typeof photo === 'string'
          ? photo
          : { filename: photo.filename || 'receipt.jpg', mimeType: photo.mimeType || 'image/jpeg', bufferSize: photo.buffer?.length || 0 },
      caption,
      parse_mode: parseMode,
    };
    if (Array.isArray(inlineKeyboard) && inlineKeyboard.length > 0) {
      payload.reply_markup = { inline_keyboard: inlineKeyboard };
    }
    return telegramTransport({ method: 'sendPhoto', payload });
  }

  if (typeof photo === 'string') {
    const payload = {
      chat_id: chatId,
      photo,
      caption,
      parse_mode: parseMode,
    };
    if (Array.isArray(inlineKeyboard) && inlineKeyboard.length > 0) {
      payload.reply_markup = { inline_keyboard: inlineKeyboard };
    }
    return callTelegramApi('sendPhoto', payload);
  }

  const token = getBotToken();
  const url = `${TELEGRAM_API_BASE}/bot${token}/sendPhoto`;
  const formData = new FormData();
  formData.append('chat_id', String(chatId));
  formData.append(
    'photo',
    new Blob([photo.buffer], { type: photo.mimeType || 'image/jpeg' }),
    photo.filename || 'receipt.jpg'
  );
  if (caption) formData.append('caption', caption);
  if (parseMode) formData.append('parse_mode', parseMode);
  if (Array.isArray(inlineKeyboard) && inlineKeyboard.length > 0) {
    formData.append('reply_markup', JSON.stringify({ inline_keyboard: inlineKeyboard }));
  }

  const res = await fetch(url, {
    method: 'POST',
    body: formData,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    const desc = data?.description || res.statusText || 'Unknown Telegram sendPhoto error';
    throw new Error(`Telegram API error (sendPhoto): ${desc}`);
  }
  return data.result;
}

/**
 * Answer a Telegram callback_query so the loading spinner on the button stops.
 *
 * @param {string} callbackQueryId
 * @param {object} [options]
 * @param {string} [options.text]
 * @param {boolean} [options.showAlert=false]
 * @param {string} [options.url]
 * @param {number} [options.cacheTime]
 */
export async function answerCallbackQuery(callbackQueryId, options = {}) {
  const { text, showAlert = false, url, cacheTime } = options;
  const payload = {
    callback_query_id: callbackQueryId,
    show_alert: showAlert,
  };

  if (text !== undefined) payload.text = text;
  if (url !== undefined) payload.url = url;
  if (cacheTime !== undefined) payload.cache_time = cacheTime;

  return callTelegramApi('answerCallbackQuery', payload);
}

/**
 * Edit message text or inline_keyboard after handling a callback_query.
 */
export async function editTelegramMessageText(chatId, messageId, text, options = {}) {
  const { parseMode = 'HTML', inlineKeyboard } = options;
  const payload = {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: parseMode,
  };

  if (inlineKeyboard !== undefined) {
    payload.reply_markup = { inline_keyboard: inlineKeyboard };
  }

  return callTelegramApi('editMessageText', payload);
}

/**
 * Edit message caption (for photo messages like receipts) after handling a callback_query.
 */
export async function editTelegramMessageCaption(chatId, messageId, caption, options = {}) {
  const { parseMode = 'HTML', inlineKeyboard } = options;
  const payload = {
    chat_id: chatId,
    message_id: messageId,
    caption,
    parse_mode: parseMode,
  };

  if (inlineKeyboard !== undefined) {
    payload.reply_markup = { inline_keyboard: inlineKeyboard };
  }

  return callTelegramApi('editMessageCaption', payload);
}

/**
 * Process an incoming Telegram callback_query:
 * - Parses `action:payload` from `callbackQuery.data`
 * - Invokes matching handler in `handlers` (if provided)
 * - Always calls `answerCallbackQuery` to acknowledge the interaction
 *
 * @param {object} callbackQuery
 * @param {Record<string, (ctx: { action: string, payload: string, callbackQuery: object }) => Promise<{ text?: string, showAlert?: boolean }|void>>} [handlers={}]
 */
export async function handleCallbackQuery(callbackQuery, handlers = {}) {
  if (!callbackQuery?.id) {
    throw new Error('Invalid callback_query object');
  }

  const rawData = String(callbackQuery.data || '');
  const sepIndex = rawData.indexOf(':');
  const action = sepIndex >= 0 ? rawData.slice(0, sepIndex) : rawData;
  const payload = sepIndex >= 0 ? rawData.slice(sepIndex + 1) : '';

  let answerOptions = { text: 'Đã xử lý.' };

  try {
    const handler = handlers[action] || handlers.default;
    if (typeof handler === 'function') {
      const result = await handler({ action, payload, callbackQuery });
      if (result && typeof result === 'object') {
        answerOptions = { ...answerOptions, ...result };
      }
    }
  } catch (err) {
    answerOptions = {
      text: `Lỗi: ${err.message || 'Không thể xử lý yêu cầu'}`,
      showAlert: true,
    };
  }

  await answerCallbackQuery(callbackQuery.id, answerOptions);
  return { action, payload };
}
