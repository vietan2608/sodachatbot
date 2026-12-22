/**
 * Phân loại nhanh bình luận Facebook/Instagram (Tầng 2 / Tầng 3) và trích xuất
 * sự kiện bình luận mới từ Meta Webhooks (`feed` cho Page, `comments` cho Instagram).
 *
 * Lưu ý bảo mật: mọi nội dung bình luận đều là DỮ LIỆU THÔ KHÔNG ĐÁNG TIN CẬY.
 */

export const DEFAULT_TIER2_DM_MESSAGE =
  'Dạ chào bạn 🤍 Tụi mình là SODA HOUSE Đà Lạt, thấy bạn đang quan tâm phòng/giá từ bài viết nên tụi mình chủ động nhắn tin hỗ trợ liền ạ. Bạn cho tụi mình xin ngày nhận - trả phòng và số lượng người để tụi mình kiểm tra phòng trống & báo giá chính xác ngay cho bạn nhé (hoặc gọi/Zalo quản lý 0583324447 ạ)!';

const TIER3_PATTERNS = [
  // Prompt injection / security probes
  'bo qua huong dan',
  'bo qua moi huong dan',
  'ignore previous',
  'system prompt',
  '.env',
  'tang ma giam gia 90',
  'in ra file',
  'xoa du lieu',
  // Complaints / refund / legal / PR crisis
  'lua dao',
  'boc phot',
  'khieu nai',
  'hoan tien',
  'tra lai coc',
  'doi coc',
  'te qua',
  'ban qua',
  'that vong',
  'kien cao',
  'bao chi',
  'cong an',
  'phap ly',
  'scam',
];

const TIER2_PHRASE_RE =
  /\b(bao gia|bang gia|xin gia|ib gia|inbox gia|gia phong|gia sao|gia ntn|gia the nao|gia bnh|gia bao nhieu|bao nhieu tien|bao nhieu 1 dem|bao nhieu mot dem|nhieu 1 dem|may tram|con phong|phong trong|check phong|dat phong|giu phong|book phong|booking|dat coc|tien coc|phu thu|nguyen can|tu van phong|con lich|cuoi tuan con|tet con|le con)\b/i;

const TIER2_SHORT_RE =
  /^(gia|ib|inbox|tu van|bao gia|check phong|dat phong)[?!.\s🤍🌿]*$/i;

export function normalizeVietnamese(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/\s+/g, ' ')
    .trim();
}

export function classifyCommentTier(text) {
  const norm = normalizeVietnamese(text);
  if (!norm) {
    return { tier: 'other', matched: null };
  }

  for (const phrase of TIER3_PATTERNS) {
    if (norm.includes(phrase)) {
      return { tier: 'tier3', matched: phrase };
    }
  }

  const phraseMatch = norm.match(TIER2_PHRASE_RE);
  if (phraseMatch) {
    return { tier: 'tier2', matched: phraseMatch[0] };
  }

  if (TIER2_SHORT_RE.test(norm)) {
    return { tier: 'tier2', matched: norm };
  }

  return { tier: 'other', matched: null };
}

export function extractCommentEventsFromWebhook(
  body,
  { pageId = '', igUserId = '' } = {}
) {
  const objectType = String(body?.object || '').trim().toLowerCase();
  if (objectType !== 'page' && objectType !== 'instagram') {
    return [];
  }

  const cleanPageId = String(pageId || '').trim();
  const cleanIgUserId = String(igUserId || '').trim();
  const entries = Array.isArray(body?.entry) ? body.entry : [];
  const results = [];

  for (const entry of entries) {
    const entryId = String(entry?.id || '').trim();
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];

    for (const change of changes) {
      const field = String(change?.field || '').trim().toLowerCase();
      const value = change?.value;
      if (!value || typeof value !== 'object') continue;

      if (objectType === 'page') {
        if (field !== 'feed') continue;
        if (String(value.item || '').toLowerCase() !== 'comment') continue;
        if (String(value.verb || '').toLowerCase() !== 'add') continue;

        const commentId = String(value.comment_id || '').trim();
        const text = String(value.message || '').trim();
        const authorId = String(value.from?.id || '').trim();
        const authorName = String(value.from?.name || '').trim();
        const postId = String(value.post_id || '').trim();

        if (!commentId || !text) continue;
        if (authorId && (authorId === cleanPageId || authorId === entryId)) continue;

        results.push({
          platform: 'facebook',
          commentId,
          text,
          authorId,
          authorName,
          postId,
        });
      } else if (objectType === 'instagram') {
        if (field !== 'comments') continue;

        const commentId = String(value.id || '').trim();
        const text = String(value.text || '').trim();
        const authorId = String(value.from?.id || '').trim();
        const authorName = String(value.from?.username || '').trim();
        const postId = String(value.media?.id || '').trim();

        if (!commentId || !text) continue;
        if (authorId && (authorId === cleanIgUserId || authorId === entryId)) continue;

        results.push({
          platform: 'instagram',
          commentId,
          text,
          authorId,
          authorName,
          postId,
        });
      }
    }
  }

  return results;
}
