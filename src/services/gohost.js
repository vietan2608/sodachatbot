import crypto from 'node:crypto';
import {
  getRooms,
  getBookings,
  appendExternalBookingRow,
  updateBookingStatus,
  withRoomLock,
  setLiveInventoryOverlay,
} from './sheets.js';
import {
  isBookableRoom,
  normalizeViText,
  getVnDateParts,
  parseVndAmount,
  findAvailableUnits,
  addVnDays,
  parseVnDateTime,
} from '../utils/availability.js';
import { nowMs, formatVnDateTime } from '../utils/clock.js';

const DEFAULT_BASE_URL = 'https://platform.gohost.vn/pms/api/public/v1';
const META_CACHE_TTL_MS = 30 * 60 * 1000;
const AVAILABILITY_CACHE_TTL_MS = 15 * 1000;
const MAX_BOOKINGS_WINDOW_DAYS = 29; // GoHost API enforces <= 30 days per request
const BLOCK_SCAN_MAX_FLAT_DAYS = 25;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const WEBHOOK_MAX_SKEW_SEC = 300;
const CANCELLED_STATUSES = new Set(['cancelled', 'canceled', 'no_show']);
const GOHOST_ID_RE = /\[GOHOST_ID:([^\]]+)\]/i;
const GOHOST_ROOM_RE = /\[GOHOST_ROOM:([^\]]+)\]/i;
const GOHOST_PAID_RE = /\[GOHOST_PAID\]/i;
const SODA_BOOKING_RE = /\[SODA_BOOKING:(DL\d{6}-[A-Z0-9]{2})\]/i;

let gohostTransport = null;
let disabledForTests = false;
let cachedMeta = null;
let cachedMetaAtMs = 0;
const availabilitySearchCache = new Map();

function clearAvailabilityCache() {
  availabilitySearchCache.clear();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function setGohostTransport(fn) {
  gohostTransport = typeof fn === 'function' ? fn : null;
  cachedMeta = null;
  cachedMetaAtMs = 0;
  clearAvailabilityCache();
}

export function resetGohostTransport() {
  gohostTransport = null;
  cachedMeta = null;
  cachedMetaAtMs = 0;
  clearAvailabilityCache();
}

export function setGohostDisabledForTests(flag) {
  disabledForTests = Boolean(flag);
}

export function clearGohostState() {
  cachedMeta = null;
  cachedMetaAtMs = 0;
  clearAvailabilityCache();
}

function getBaseUrl() {
  return String(process.env.GOHOST_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
}

function getCredentials() {
  const apiKey = String(process.env.GOHOST_API_KEY || '').trim();
  const apiSecret = String(process.env.GOHOST_API_SECRET || '').trim();
  return { apiKey, apiSecret };
}

export function isGohostEnabled() {
  if (disabledForTests) return false;
  if (String(process.env.GOHOST_SYNC_ENABLED || 'true').trim().toLowerCase() === 'false') {
    return false;
  }
  if (gohostTransport) return true;
  const { apiKey, apiSecret } = getCredentials();
  return Boolean(apiKey && apiSecret);
}

export function extractGohostIdFromNote(note = '') {
  const m = String(note || '').match(GOHOST_ID_RE);
  return m ? m[1].trim() : '';
}

export function extractGohostRoomIdFromNote(note = '') {
  const m = String(note || '').match(GOHOST_ROOM_RE);
  return m ? m[1].trim() : '';
}

export function hasGohostPaidTag(note = '') {
  return GOHOST_PAID_RE.test(String(note || ''));
}

export function extractSodaBookingIdFromText(text = '') {
  const m = String(text || '').match(SODA_BOOKING_RE);
  return m ? m[1].toUpperCase() : '';
}

function appendNoteTag(note = '', tag = '') {
  const base = String(note || '').trim();
  const cleanTag = String(tag || '').trim();
  if (!cleanTag) return base;
  if (base.toLowerCase().includes(cleanTag.toLowerCase())) return base;
  return base ? `${base} ${cleanTag}` : cleanTag;
}

function normalizeRoomKey(name = '') {
  return normalizeViText(String(name || ''))
    .replace(/\bdoulbe\b/g, 'double')
    .replace(/\bphong\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeDateOnly(value = '') {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const isoMatch = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const dmyMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (dmyMatch) {
    return `${dmyMatch[3]}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
  }
  return '';
}

function normalizeHour(value = '', fallback = '14:00:00') {
  const raw = String(value || '').trim();
  const m = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return fallback;
  return `${m[1].padStart(2, '0')}:${m[2]}:${m[3] || '00'}`;
}

function normalizePhoneDigits(phone = '') {
  return String(phone || '').replace(/\D/g, '');
}

function normalizeGohostRoomUnit(value = '') {
  const raw = String(value ?? '').trim();
  if (!raw || raw.toLowerCase() === 'null' || raw.toLowerCase() === 'undefined') {
    return '';
  }
  return raw.toUpperCase();
}

function addDaysToDateStr(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function extractNoteAndTags(existingNote, { gohostId, gohostRoomId, sourceName, rawRoomType }) {
  let note = String(existingNote || '').trim();
  if (gohostId) note = appendNoteTag(note, `[GOHOST_ID:${gohostId}]`);
  if (gohostRoomId) note = appendNoteTag(note, `[GOHOST_ROOM:${gohostRoomId}]`);
  if (sourceName) note = appendNoteTag(note, `[SRC:${sourceName}]`);
  if (!note && rawRoomType) note = String(rawRoomType).trim();
  return note;
}

async function gohostFetch(endpointPath, { method = 'GET', body = undefined } = {}) {
  const { apiKey, apiSecret } = getCredentials();
  const cleanPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  const url = `${getBaseUrl()}${cleanPath}`;

  if (gohostTransport) {
    const mockRes = await gohostTransport({
      method: method.toUpperCase(),
      path: cleanPath,
      url,
      body,
    });
    const status = Number(mockRes?.status ?? 200);
    const data = mockRes?.body ?? mockRes?.data ?? {};
    if (status < 200 || status >= 300) {
      const msg = data?.message || `GoHost mock HTTP ${status}`;
      const err = new Error(msg);
      err.status = status;
      err.responseData = data;
      throw err;
    }
    return data;
  }

  if (!apiKey || !apiSecret) {
    throw new Error('Missing GOHOST_API_KEY or GOHOST_API_SECRET');
  }

  const headers = {
    Authorization: `Bearer ${apiKey}:${apiSecret}`,
    Accept: 'application/json',
  };
  const fetchOptions = {
    method: method.toUpperCase(),
    headers,
    signal: AbortSignal.timeout(8000),
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    fetchOptions.body = JSON.stringify(body);
  }

  const maxAttempts = method.toUpperCase() === 'GET' ? 3 : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const res = await fetch(url, fetchOptions);
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text.slice(0, 300) };
    }

    if (res.status === 429 && attempt < maxAttempts) {
      const retryAfterSec = Number(res.headers.get('retry-after') || 0);
      const waitMs = retryAfterSec > 0 ? Math.min(retryAfterSec * 1000, 5000) : attempt === 1 ? 1500 : 3500;
      await sleep(waitMs);
      continue;
    }

    if (!res.ok) {
      const msg = data?.message || `GoHost HTTP ${res.status}`;
      const err = new Error(msg);
      err.status = res.status;
      err.responseData = data;
      throw err;
    }

    return data;
  }
}

/**
 * Fetch and cache GoHost property metadata & bidirectional room mappings against ROOMS tab.
 */
export async function getGohostPropertyMeta({ forceRefresh = false } = {}) {
  const currentNow = nowMs();
  if (!forceRefresh && cachedMeta && currentNow - cachedMetaAtMs < META_CACHE_TTL_MS) {
    return cachedMeta;
  }

  const [propsRes, sheetRooms] = await Promise.all([
    gohostFetch('/properties'),
    getRooms(),
  ]);

  const properties = Array.isArray(propsRes?.data)
    ? propsRes.data
    : Array.isArray(propsRes)
      ? propsRes
      : [];
  if (properties.length === 0) {
    throw new Error('No properties returned by GoHost /properties');
  }

  const desiredTenantId = String(process.env.GOHOST_TENANT_ID || '').trim();
  const property =
    (desiredTenantId
      ? properties.find((p) => String(p.id || '').trim() === desiredTenantId)
      : null) || properties[0];

  const tenantId = String(property.id || '').trim();
  const roomTypes = Array.isArray(property.room_types) ? property.room_types : [];
  const bookableSheetRooms = sheetRooms.filter(isBookableRoom);

  const bySheetRoomId = new Map();
  const byRoomTypeId = new Map();
  const byNormalizedTitle = new Map();

  for (const rt of roomTypes) {
    const rtId = String(rt.id || '').trim();
    const title = String(rt.title || '').trim();
    const normTitle = normalizeRoomKey(title);
    const ratePlans = Array.isArray(rt.rate_plans) ? rt.rate_plans : [];
    const defaultPlan = ratePlans.find((rp) => rp.is_default) || ratePlans[0] || null;
    const mapping = {
      roomTypeId: rtId,
      title,
      normalizedTitle: normTitle,
      quantity: Number(rt.quantity || 0),
      defaultRatePlanId: defaultPlan ? String(defaultPlan.id || '').trim() : '',
      sheetRoomId: '',
      sheetRoomName: '',
    };

    const sheetMatch = bookableSheetRooms.find((sr) => {
      const explicitRtId = String(sr.gohost_room_type_id || '').trim();
      if (explicitRtId && explicitRtId === rtId) return true;
      return normalizeRoomKey(sr.room_name || '') === normTitle;
    });

      if (sheetMatch) {
        mapping.sheetRoomId = String(sheetMatch.room_id || '').trim();
        mapping.sheetRoomName = String(sheetMatch.room_name || '').trim();
        mapping.sheetTotalUnits = Number(sheetMatch.total_units || 0);
        bySheetRoomId.set(mapping.sheetRoomId, mapping);
      }
    if (rtId) byRoomTypeId.set(rtId, mapping);
    if (normTitle) byNormalizedTitle.set(normTitle, mapping);
  }

  cachedMeta = {
    tenantId,
    propertyTitle: String(property.title || '').trim(),
    prefix: String(property.prefix || '').trim(),
    bySheetRoomId,
    byRoomTypeId,
    byNormalizedTitle,
    roomTypesCount: roomTypes.length,
  };
  cachedMetaAtMs = currentNow;
  return cachedMeta;
}

function resolveSheetRoomId(roomEntry, meta) {
  const rtId = String(
    roomEntry?.roomTypeId ||
      roomEntry?.room_type_id ||
      (typeof roomEntry?.room_type === 'object' ? roomEntry?.room_type?.id : '') ||
      ''
  ).trim();
  if (rtId && meta.byRoomTypeId.has(rtId)) {
    return meta.byRoomTypeId.get(rtId).sheetRoomId;
  }

  const rawTitle = String(
    roomEntry?.roomTypeTitle ||
      roomEntry?.room_type_title ||
      (typeof roomEntry?.room_type === 'string'
        ? roomEntry.room_type
        : roomEntry?.room_type?.title) ||
      ''
  ).trim();
  const norm = normalizeRoomKey(rawTitle);
  if (norm && meta.byNormalizedTitle.has(norm)) {
    return meta.byNormalizedTitle.get(norm).sheetRoomId;
  }

  return '';
}

/**
 * Verify GoHost HMAC-SHA256 webhook signature (`X-Gohost-Signature: t=<unix>,v1=<hex>`).
 */
export function verifyGohostWebhookSignature(rawBody, signatureHeader) {
  const secret = String(process.env.GOHOST_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    if (String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production') {
      return { ok: false, reason: 'missing_secret' };
    }
    return { ok: true, skipped: true };
  }

  const header = String(signatureHeader || '').trim();
  if (!header) {
    return { ok: false, reason: 'missing_signature' };
  }

  const parts = {};
  for (const segment of header.split(',')) {
    const eqIdx = segment.indexOf('=');
    if (eqIdx === -1) continue;
    parts[segment.slice(0, eqIdx).trim()] = segment.slice(eqIdx + 1).trim();
  }

  const timestamp = parts.t;
  const sigV1 = parts.v1;
  if (!timestamp || !sigV1 || !/^\d+$/.test(timestamp) || !/^[0-9a-f]+$/i.test(sigV1)) {
    return { ok: false, reason: 'invalid_format' };
  }

  const nowSec = Math.floor(nowMs() / 1000);
  if (Math.abs(nowSec - Number(timestamp)) > WEBHOOK_MAX_SKEW_SEC) {
    return { ok: false, reason: 'timestamp_expired' };
  }

  const rawUtf8 = Buffer.isBuffer(rawBody)
    ? rawBody.toString('utf8')
    : String(rawBody || '');
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawUtf8}`)
    .digest('hex');

  const providedBuf = Buffer.from(sigV1, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (providedBuf.length !== expectedBuf.length) {
    return { ok: false, reason: 'invalid_signature' };
  }
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, reason: 'invalid_signature' };
  }

  return { ok: true };
}

function normalizeGohostBookingPayload(rawPayload) {
  if (!rawPayload || typeof rawPayload !== 'object') return null;
  const core =
    rawPayload.data && typeof rawPayload.data === 'object' && !Array.isArray(rawPayload.data)
      ? rawPayload.data
      : rawPayload.booking && typeof rawPayload.booking === 'object'
        ? rawPayload.booking
        : rawPayload;

  const id = String(core.id || core.code || core.booking_code || '').trim();
  if (!id) return null;

  const customer = core.customer || core.guest || {};
  const customerName = String(
    customer.name ||
      [customer.first_name, customer.last_name].filter(Boolean).join(' ').trim() ||
      ''
  ).trim();
  const customerPhone = String(customer.phone || '').trim();

  const rawRooms = Array.isArray(core.booking_rooms)
    ? core.booking_rooms
    : Array.isArray(core.rooms)
      ? core.rooms
      : [];

  const expandedRooms = [];
  for (let i = 0; i < rawRooms.length; i += 1) {
    const rm = rawRooms[i];
    if (!rm || typeof rm !== 'object') continue;
    const qty = Math.max(1, Number(rm.quantity || 1));
    const count = rm.id ? 1 : Math.min(qty, 10);
    for (let q = 0; q < count; q += 1) {
      const occ = rm.occupancy || core.occupancy || {};
      const adults = Number(occ.adults ?? rm.adults ?? 0);
      const children = Number(occ.children ?? rm.children ?? 0);
      expandedRooms.push({
        gohostRoomId: rm.id ? String(rm.id).trim() : '',
        roomTypeId: String(
          rm.room_type_id || (typeof rm.room_type === 'object' ? rm.room_type?.id : '') || ''
        ).trim(),
        roomTypeTitle: String(
          rm.room_type_title ||
            (typeof rm.room_type === 'string' ? rm.room_type : rm.room_type?.title) ||
            ''
        ).trim(),
        roomUnit: String(rm.room_unit || '').trim(),
        checkinDate: normalizeDateOnly(rm.checkin_date || core.checkin_date),
        checkoutDate: normalizeDateOnly(rm.checkout_date || core.checkout_date),
        arrivalHour: normalizeHour(rm.arrival_hour || core.arrival_hour, '14:00:00'),
        departureHour: normalizeHour(rm.departure_hour || core.departure_hour, '12:00:00'),
        checkinStatus: String(rm.checkin_status || '').trim().toLowerCase(),
        guests: adults + children > 0 ? adults + children : Number(core.guests || 2),
        amount: parseVndAmount(rm.amount ?? rm.price ?? rm.room_charge ?? 0, 0),
        rawRoom: rm,
      });
    }
  }

  return {
    id,
    status: String(core.status || '').trim().toLowerCase(),
    notes: String(core.notes || '').trim(),
    sourceName: String(
      core.source_name || core.source || core.booking_source?.name || ''
    ).trim(),
    segment: String(core.segment || '').trim().toLowerCase(),
    customerName,
    customerPhone,
    totalAmount: parseVndAmount(core.amount ?? core.total_amount ?? core.room_charge ?? 0, 0),
    bookedAt: String(core.booked_at || core.created_at || '').trim(),
    rooms: expandedRooms,
  };
}

export async function fetchGohostBookingById(gohostId) {
  const cleanId = String(gohostId || '').trim();
  if (!cleanId) return null;
  const meta = await getGohostPropertyMeta();
  const res = await gohostFetch(
    `/properties/${meta.tenantId}/bookings/${encodeURIComponent(cleanId)}`
  );
  return res?.data || res || null;
}

/**
 * Safely probe whether the configured GoHost API key has bookings:write permission
 * by sending an empty JSON body (expects 422/400 validation error, never creates a booking).
 */
export async function probeGohostBookingsWritePermission() {
  const meta = await getGohostPropertyMeta();
  try {
    await gohostFetch(`/properties/${meta.tenantId}/bookings`, {
      method: 'POST',
      body: {},
    });
    return { ok: true, status: 200, hasWriteScope: true };
  } catch (err) {
    const status = Number(err?.status || 0);
    if (status === 401 || status === 403) {
      return { ok: false, status, hasWriteScope: false, error: err.message };
    }
    if (status === 400 || status === 422) {
      return { ok: true, status, hasWriteScope: true, message: err.message };
    }
    return { ok: false, status, hasWriteScope: false, error: err.message };
  }
}

/**
 * Direction 1: Sync one GoHost booking into the Google Sheet BOOKINGS tab.
 * Includes 4-tier anti-loop / deduplication matching so Direction 2 bookings
 * and existing manual entries are linked 1-1 instead of duplicated.
 */
export async function syncGohostBookingToSheet(
  rawPayload,
  { eventType = '', linkExistingManual = false, dryRun = false, meta: providedMeta = null, sheetRowsSnapshot = null } = {}
) {
  let booking = normalizeGohostBookingPayload(rawPayload);
  if (!booking) {
    return { ok: false, reason: 'invalid_payload', created: 0, updated: 0, linked: 0, cancelled: 0, skipped: 1, unmapped: 0, actions: [] };
  }

  return withRoomLock('GOHOST_SYNC', async () => {
    const meta = providedMeta || (await getGohostPropertyMeta());
    const isBookingCancelled =
      eventType === 'booking.cancelled' || CANCELLED_STATUSES.has(booking.status);

    // Fallback fetch detail when webhook omits booking_rooms/rooms on an active event
    if (!isBookingCancelled && booking.rooms.length === 0 && isGohostEnabled()) {
      try {
        const detail = await fetchGohostBookingById(booking.id);
        const hydrated = normalizeGohostBookingPayload(detail);
        if (hydrated && hydrated.rooms.length > 0) {
          booking = hydrated;
        }
      } catch (err) {
        console.warn(`[GoHost] Detail fallback fetch failed for ${booking.id}:`, err.message);
      }
    }

    const rows = sheetRowsSnapshot || (await getBookings());
    const sodaBookingCode = extractSodaBookingIdFromText(booking.notes);
    const bookingPhoneTail = normalizePhoneDigits(booking.customerPhone).slice(-9);
    const baseGhId = `GH-${booking.id}`;

    const claimedRowIndexes = new Set();
    const usedBookingIds = new Set(rows.map((r) => String(r.booking_id || '').trim()));
    const actions = [];
    const stats = { created: 0, updated: 0, linked: 0, cancelled: 0, skipped: 0, unmapped: 0 };

    const allGhRowsForBooking = rows.filter((r) => {
      const id = String(r.booking_id || '').trim();
      const note = String(r.note || r.notes || '');
      return (
        id === baseGhId ||
        id.startsWith(`${baseGhId}-`) ||
        extractGohostIdFromNote(note).toUpperCase() === booking.id.toUpperCase()
      );
    });

    const roomsList = booking.rooms.length > 0 ? booking.rooms : [];

    // Helper: pick an unclaimed matching row following the 4-tier hierarchy.
    // IMPORTANT: Tiers 3 & 4 (fuzzy phone/date/manual matching) MUST NOT run for cancelled
    // GoHost bookings, otherwise an old cancelled OTA reservation on the same dates would
    // mistakenly cancel an active booking on the Sheet.
    const findMatch = (rm, sheetRoomId, isRoomCancelled = false) => {
      // Tier 1a: Exact [GOHOST_ROOM:<id>] match
      if (rm.gohostRoomId) {
        const byGhRoom = rows.find(
          (r) =>
            !claimedRowIndexes.has(r._rowIndex) &&
            extractGohostRoomIdFromNote(r.note || r.notes || '') === rm.gohostRoomId
        );
        if (byGhRoom) return { row: byGhRoom, tier: 'gohost_room' };
      }

      // Tier 1b: Existing row already carrying [GOHOST_ID:<id>] or GH-<id> booking_id
      // Prefer same room_id; for single-room bookings also allow in-place room-type upgrade.
      const unclaimedGhRows = allGhRowsForBooking.filter((r) => !claimedRowIndexes.has(r._rowIndex));
      const byGhIdSameRoom = unclaimedGhRows.find(
        (r) => !sheetRoomId || String(r.room_id || '').trim() === sheetRoomId
      );
      if (byGhIdSameRoom) return { row: byGhIdSameRoom, tier: 'gohost_id' };
      if (roomsList.length === 1 && unclaimedGhRows.length === 1) {
        return { row: unclaimedGhRows[0], tier: 'gohost_id' };
      }

      // Tier 2: Anti-loop tag [SODA_BOOKING:DL...] pushed by Direction 2
      if (sodaBookingCode) {
        const sodaCandidates = rows.filter(
          (r) =>
            !claimedRowIndexes.has(r._rowIndex) &&
            String(r.booking_id || '').trim().toUpperCase() === sodaBookingCode
        );
        const bySodaSameRoom = sodaCandidates.find(
          (r) => !sheetRoomId || String(r.room_id || '').trim() === sheetRoomId
        );
        if (bySodaSameRoom) return { row: bySodaSameRoom, tier: 'soda_tag' };
        if (roomsList.length === 1 && sodaCandidates.length === 1) {
          return { row: sodaCandidates[0], tier: 'soda_tag' };
        }
      }

      if (isRoomCancelled) {
        return null;
      }

      // Tier 3: Existing CONFIRMED/HOLD row created by chatbot matching room + dates + phone
      if (sheetRoomId && rm.checkinDate && rm.checkoutDate && bookingPhoneTail.length >= 9) {
        const byPhone = rows.find((r) => {
          if (claimedRowIndexes.has(r._rowIndex)) return false;
          const st = String(r.status || '').trim().toUpperCase();
          if (st !== 'CONFIRMED' && st !== 'HOLD') return false;
          if (extractGohostIdFromNote(r.note || r.notes || '')) return false;
          if (String(r.room_id || '').trim() !== sheetRoomId) return false;
          if (normalizeDateOnly(r.check_in) !== rm.checkinDate) return false;
          if (normalizeDateOnly(r.check_out) !== rm.checkoutDate) return false;
          const rPhone = normalizePhoneDigits(r.phone || r.guest_phone || '').slice(-9);
          return rPhone.length >= 9 && rPhone === bookingPhoneTail;
        });
        if (byPhone) return { row: byPhone, tier: 'phone_date' };
      }

      // Tier 4: Initial sync only — link 1-1 with unlinked manual sheet entries (no psid, not GH-BLOCK-*)
      if (linkExistingManual && sheetRoomId && rm.checkinDate && rm.checkoutDate) {
        const byManual = rows.find((r) => {
          if (claimedRowIndexes.has(r._rowIndex)) return false;
          if (String(r.booking_id || '').trim().startsWith('GH-BLOCK-')) return false;
          if (String(r.psid || '').trim()) return false;
          const st = String(r.status || '').trim().toUpperCase();
          if (st === 'CANCELLED') return false;
          if (extractGohostIdFromNote(r.note || r.notes || '')) return false;
          if (String(r.room_id || '').trim() !== sheetRoomId) return false;
          return (
            normalizeDateOnly(r.check_in) === rm.checkinDate &&
            normalizeDateOnly(r.check_out) === rm.checkoutDate
          );
        });
        if (byManual) return { row: byManual, tier: 'manual_date' };
      }

      return null;
    };

    const nowStr = formatVnDateTime(nowMs());

    // Handle booking-level cancel when rooms array is empty
    if (roomsList.length === 0 && isBookingCancelled) {
      for (const r of allGhRowsForBooking) {
        const st = String(r.status || '').trim().toUpperCase();
        if (st === 'CANCELLED') {
          stats.skipped += 1;
          continue;
        }
        const nextNote = appendNoteTag(r.note || r.notes || '', '[GOHOST_CANCELLED]');
        if (!dryRun) {
          await updateBookingStatus(r.booking_id, { status: 'CANCELLED', note: nextNote, notes: nextNote });
          r.status = 'CANCELLED';
          r.note = nextNote;
        }
        stats.cancelled += 1;
        actions.push({ action: 'cancel', bookingId: r.booking_id, gohostId: booking.id });
      }
      return { ok: true, gohostId: booking.id, ...stats, actions };
    }

    for (let i = 0; i < roomsList.length; i += 1) {
      const rm = roomsList[i];
      const sheetRoomId = resolveSheetRoomId(rm, meta);
      const isRoomCancelled =
        isBookingCancelled || CANCELLED_STATUSES.has(rm.checkinStatus);

      const match = findMatch(rm, sheetRoomId, isRoomCancelled);
      if (match) {
        const { row, tier } = match;
        claimedRowIndexes.add(row._rowIndex);
        const rowId = String(row.booking_id || '').trim();
        const isGhRow = rowId === baseGhId || rowId.startsWith(`${baseGhId}-`);
        const currentStatus = String(row.status || '').trim().toUpperCase();

        if (isRoomCancelled) {
          if (currentStatus === 'CANCELLED') {
            stats.skipped += 1;
            continue;
          }
          const nextNote = appendNoteTag(
            extractNoteAndTags(row.note || row.notes || '', {
              gohostId: booking.id,
              gohostRoomId: rm.gohostRoomId,
              sourceName: booking.sourceName,
              rawRoomType: rm.roomTypeTitle,
            }),
            '[GOHOST_CANCELLED]'
          );
          if (!dryRun) {
            await updateBookingStatus(rowId, {
              status: 'CANCELLED',
              hold_expires_at: '',
              note: nextNote,
              notes: nextNote,
            });
            row.status = 'CANCELLED';
            row.note = nextNote;
          }
          stats.cancelled += 1;
          actions.push({ action: 'cancel', bookingId: rowId, gohostId: booking.id, roomId: row.room_id });
          continue;
        }

        // Preserve early check-in / late check-out times on linked non-GH bookings when dates stay the same
        const incomingInDate = rm.checkinDate;
        const incomingOutDate = rm.checkoutDate;
        const existingInDate = normalizeDateOnly(row.check_in);
        const existingOutDate = normalizeDateOnly(row.check_out);
        const checkInStr = incomingInDate
          ? !isGhRow && existingInDate === incomingInDate && row.check_in
            ? String(row.check_in).trim()
            : `${incomingInDate} ${rm.arrivalHour}`
          : row.check_in;
        const checkOutStr = incomingOutDate
          ? !isGhRow && existingOutDate === incomingOutDate && row.check_out
            ? String(row.check_out).trim()
            : `${incomingOutDate} ${rm.departureHour}`
          : row.check_out;
        const targetRoomId = sheetRoomId || row.room_id;
        const nextStatus = isGhRow ? 'BLOCKED' : currentStatus || 'CONFIRMED';
        const nextNote = extractNoteAndTags(row.note || row.notes || '', {
          gohostId: booking.id,
          gohostRoomId: rm.gohostRoomId,
          sourceName: isGhRow ? booking.sourceName : '',
          rawRoomType: rm.roomTypeTitle,
        });

        const incomingUnit = normalizeGohostRoomUnit(rm.roomUnit);
        const nextUnitNo = incomingUnit || String(row.unit_no || '').trim();

        const changed =
          String(row.room_id || '').trim() !== String(targetRoomId || '').trim() ||
          String(row.unit_no || '').trim() !== nextUnitNo ||
          normalizeDateOnly(row.check_in) !== normalizeDateOnly(checkInStr) ||
          normalizeDateOnly(row.check_out) !== normalizeDateOnly(checkOutStr) ||
          currentStatus !== nextStatus ||
          String(row.note || row.notes || '').trim() !== nextNote;

        if (!changed) {
          stats.skipped += 1;
          continue;
        }

        const updates = {
          room_id: targetRoomId,
          check_in: checkInStr,
          check_out: checkOutStr,
          status: nextStatus,
          note: nextNote,
          notes: nextNote,
        };
        if (incomingUnit) {
          updates.unit_no = nextUnitNo;
        }
        if (isGhRow && rm.amount > 0) {
          updates.total_amount = String(rm.amount);
        }
        if (!dryRun) {
          await updateBookingStatus(rowId, updates);
          Object.assign(row, updates);
        } else {
          // Mutate in-memory snapshot copy during dry-run so subsequent bookings see claimed links
          Object.assign(row, updates);
        }

        if (tier === 'soda_tag' || tier === 'phone_date' || tier === 'manual_date') {
          stats.linked += 1;
          actions.push({ action: 'link', tier, bookingId: rowId, gohostId: booking.id, roomId: targetRoomId });
        } else {
          stats.updated += 1;
          actions.push({ action: 'update', bookingId: rowId, gohostId: booking.id, roomId: targetRoomId });
        }
        continue;
      }

      // No matching row on Sheet
      if (isRoomCancelled) {
        stats.skipped += 1;
        continue;
      }

      if (!sheetRoomId) {
        stats.unmapped += 1;
        actions.push({
          action: 'unmapped',
          gohostId: booking.id,
          rawRoomType: rm.roomTypeTitle || rm.roomTypeId,
          checkIn: rm.checkinDate,
          checkOut: rm.checkoutDate,
        });
        continue;
      }

      if (!rm.checkinDate || !rm.checkoutDate) {
        stats.skipped += 1;
        continue;
      }

      let newBookingId = roomsList.length > 1 ? `${baseGhId}-${i + 1}` : baseGhId;
      let suffix = i + 1;
      while (usedBookingIds.has(newBookingId)) {
        suffix += 1;
        newBookingId = `${baseGhId}-${suffix}`;
      }
      usedBookingIds.add(newBookingId);

      const newRecord = {
        booking_id: newBookingId,
        created_at: nowStr,
        psid: '',
        customer_name: booking.customerName || `Khách ${booking.sourceName || 'GoHost'}`,
        phone: booking.customerPhone || '',
        room_id: sheetRoomId,
        unit_no: normalizeGohostRoomUnit(rm.roomUnit),
        check_in: `${rm.checkinDate} ${rm.arrivalHour}`,
        check_out: `${rm.checkoutDate} ${rm.departureHour}`,
        guests: String(rm.guests || 2),
        total_amount: String(rm.amount || (roomsList.length === 1 ? booking.totalAmount : 0)),
        deposit_amount: '0',
        status: 'BLOCKED',
        hold_expires_at: '',
        note: extractNoteAndTags('', {
          gohostId: booking.id,
          gohostRoomId: rm.gohostRoomId,
          sourceName: booking.sourceName,
          rawRoomType: rm.roomTypeTitle,
        }),
        notes: '',
      };
      newRecord.notes = newRecord.note;

      if (!dryRun) {
        await appendExternalBookingRow(newRecord);
        rows.push({ ...newRecord, _rowIndex: rows.length + 2 });
      }
      stats.created += 1;
      actions.push({
        action: 'create',
        bookingId: newBookingId,
        gohostId: booking.id,
        roomId: sheetRoomId,
        source: booking.sourceName,
        checkIn: rm.checkinDate,
        checkOut: rm.checkoutDate,
      });
    }

    // Cancel any orphaned GH- rows belonging to this GoHost booking if rooms were removed
    for (const r of allGhRowsForBooking) {
      if (claimedRowIndexes.has(r._rowIndex)) continue;
      const rowId = String(r.booking_id || '').trim();
      if (!(rowId === baseGhId || rowId.startsWith(`${baseGhId}-`))) continue;
      const st = String(r.status || '').trim().toUpperCase();
      if (st === 'CANCELLED') continue;
      const nextNote = appendNoteTag(r.note || r.notes || '', '[GOHOST_ROOM_REMOVED]');
      if (!dryRun) {
        await updateBookingStatus(rowId, { status: 'CANCELLED', note: nextNote, notes: nextNote });
        r.status = 'CANCELLED';
        r.note = nextNote;
      }
      stats.cancelled += 1;
      actions.push({ action: 'cancel_orphan', bookingId: rowId, gohostId: booking.id });
    }

    clearAvailabilityCache();
    return { ok: true, gohostId: booking.id, sourceName: booking.sourceName, ...stats, actions };
  });
}

/**
 * Direction 1 batch pull: chunks date range into <= 29-day windows (GoHost enforces <= 30d).
 */
export async function syncGohostBookingsWindow({
  daysBack = 2,
  daysForward = 90,
  linkExistingManual = false,
  dryRun = false,
} = {}) {
  if (!isGohostEnabled()) {
    return { ok: false, skipped: true, reason: 'gohost_disabled' };
  }

  const meta = await getGohostPropertyMeta();
  const todayStr = getVnDateParts(nowMs()).dateStr;
  const startAll = addDaysToDateStr(todayStr, -Math.max(0, Number(daysBack) || 0));
  const endAll = addDaysToDateStr(todayStr, Math.max(1, Number(daysForward) || 60));

  const seenById = new Map();
  let chunkStart = startAll;
  let windowsQueried = 0;

  while (chunkStart <= endAll) {
    const candidateEnd = addDaysToDateStr(chunkStart, MAX_BOOKINGS_WINDOW_DAYS);
    const chunkEnd = candidateEnd < endAll ? candidateEnd : endAll;
    windowsQueried += 1;

    let page = 1;
    let lastPage = 1;
    do {
      const qs = new URLSearchParams({
        start_date: chunkStart,
        end_date: chunkEnd,
        per_page: '50',
        page: String(page),
      });
      const res = await gohostFetch(`/properties/${meta.tenantId}/bookings?${qs.toString()}`);
      const items = Array.isArray(res?.data) ? res.data : [];
      for (const item of items) {
        const id = String(item?.id || '').trim();
        if (id && !seenById.has(id)) {
          seenById.set(id, item);
        }
      }
      lastPage = Number(res?.pagination?.last_page || res?.meta?.last_page || 1);
      page += 1;
    } while (page <= lastPage);

    chunkStart = addDaysToDateStr(chunkEnd, 1);
  }

  const sheetRowsSnapshot = await getBookings();
  const totals = {
    ok: true,
    dryRun,
    windowsQueried,
    fetchedBookings: seenById.size,
    created: 0,
    updated: 0,
    linked: 0,
    cancelled: 0,
    skipped: 0,
    unmapped: 0,
    actions: [],
  };

  for (const item of seenById.values()) {
    const r = await syncGohostBookingToSheet(item, {
      linkExistingManual,
      dryRun,
      meta,
      sheetRowsSnapshot,
    });
    totals.created += r.created || 0;
    totals.updated += r.updated || 0;
    totals.linked += r.linked || 0;
    totals.cancelled += r.cancelled || 0;
    totals.skipped += r.skipped || 0;
    totals.unmapped += r.unmapped || 0;
    if (Array.isArray(r.actions) && r.actions.length > 0) {
      totals.actions.push(...r.actions);
    }
  }

  return totals;
}

/**
 * Option A — Direction 2 (HOLD step): Immediately create and confirm a booking on GoHost PMS
 * (without recording payment yet) when a Facebook/Instagram guest receives the deposit QR,
 * locking OTA inventory across the full 30-minute hold window (avoids GoHost's 16-minute auto-cancel).
 * If payment does not arrive within 30 minutes, hold cleanup cancels both Sheet and GoHost.
 */
export async function pushHoldBookingToGohost(booking) {
  if (!isGohostEnabled()) {
    return { ok: true, skipped: true, reason: 'gohost_disabled' };
  }
  const bookingId = String(booking?.booking_id || '').trim();
  if (!bookingId || bookingId.startsWith('GH-')) {
    return { ok: true, skipped: true, reason: 'external_booking' };
  }

  return withRoomLock(`GOHOST_PUSH_${bookingId}`, async () => {
    const allRows = await getBookings().catch(() => []);
    const liveRow =
      allRows.find((r) => String(r.booking_id || '').trim() === bookingId) || booking;
    const existingNote = String(liveRow.note || liveRow.notes || '').trim();
    const existingGhId = extractGohostIdFromNote(existingNote);
    if (existingGhId) {
      return { ok: true, skipped: true, reason: 'already_pushed', gohostId: existingGhId };
    }

    const meta = await getGohostPropertyMeta();
    const roomMapping = meta.bySheetRoomId.get(String(liveRow.room_id || '').trim());
    if (!roomMapping || !roomMapping.roomTypeId || !roomMapping.defaultRatePlanId) {
      return {
        ok: false,
        reason: 'room_mapping_missing',
        error: `Không tìm thấy room_type_id/rate_plan_id trên GoHost cho phòng ${liveRow.room_id}`,
      };
    }

    const checkinDate = normalizeDateOnly(liveRow.check_in);
    const checkoutDate = normalizeDateOnly(liveRow.check_out);
    if (!checkinDate || !checkoutDate) {
      return { ok: false, reason: 'invalid_dates', error: 'Ngày check-in/check-out không hợp lệ' };
    }

    const customerName = String(
      liveRow.customer_name || liveRow.guest_name || 'Khách Facebook'
    ).trim();
    const customerPhone = String(liveRow.phone || liveRow.guest_phone || '').trim();
    const payload = {
      checkin_date: checkinDate,
      checkout_date: checkoutDate,
      source_name: 'facebook',
      notes: `[SODA_BOOKING:${bookingId}] [HOLD_CHO_COC_30P] Giữ chỗ chờ cọc 30 phút qua Chatbot SODA HOUSE`,
      customer: {
        name: customerName,
        ...(customerPhone ? { phone: customerPhone } : {}),
      },
      booking_rooms: [
        {
          room_type_id: roomMapping.roomTypeId,
          rate_plan_id: roomMapping.defaultRatePlanId,
        },
      ],
    };

    let createdRes;
    try {
      createdRes = await gohostFetch(`/properties/${meta.tenantId}/bookings`, {
        method: 'POST',
        body: payload,
      });
    } catch (err) {
      console.error(`[GoHost] Create HOLD booking failed for ${bookingId}:`, err.message);
      return { ok: false, reason: 'create_failed', error: err.message };
    }

    const createdData = createdRes?.data || createdRes;
    const gohostId = String(createdData?.id || createdData?.code || '').trim();
    const gohostRoomId = String(createdData?.booking_rooms?.[0]?.id || '').trim();
    if (!gohostId) {
      return { ok: false, reason: 'missing_gohost_id', error: 'GoHost không trả về mã đơn mới' };
    }

    // Persist anti-loop tags BEFORE calling /confirm so echo webhooks never duplicate or flip HOLD -> CONFIRMED
    const taggedNote = extractNoteAndTags(existingNote, {
      gohostId,
      gohostRoomId,
    });
    await updateBookingStatus(bookingId, {
      note: taggedNote,
      notes: taggedNote,
    }).catch((err) => {
      console.warn(`[GoHost] Failed saving [GOHOST_ID:${gohostId}] on ${bookingId}:`, err.message);
    });

    // Confirm immediately so GoHost does not auto-cancel at minute 16
    let confirmed = false;
    try {
      await gohostFetch(`/properties/${meta.tenantId}/bookings/${encodeURIComponent(gohostId)}/confirm`, {
        method: 'POST',
        body: {},
      });
      confirmed = true;
    } catch (err) {
      console.warn(`[GoHost] Confirm HOLD booking warning for ${gohostId}:`, err.message);
    }

    clearAvailabilityCache();
    console.log(`[GoHost] Locked HOLD ${bookingId} -> ${gohostId} (confirmed=${confirmed}, 30m hold)`);
    return { ok: true, gohostId, gohostRoomId, confirmed, holdLocked: true };
  });
}

/**
 * Direction 2 (CONFIRMED step):
 * - If booking already has [GOHOST_ID:...] (from HOLD push), ONLY record deposit payment (/payments)
 *   and tag [GOHOST_PAID] — never creates a duplicate GoHost booking.
 * - Otherwise creates + confirms + records deposit payment as fallback.
 */
export async function pushConfirmedBookingToGohost(booking, { paidAmount = 0 } = {}) {
  if (!isGohostEnabled()) {
    return { ok: true, skipped: true, reason: 'gohost_disabled' };
  }
  const bookingId = String(booking?.booking_id || '').trim();
  if (!bookingId || bookingId.startsWith('GH-')) {
    return { ok: true, skipped: true, reason: 'external_booking' };
  }

  return withRoomLock(`GOHOST_PUSH_${bookingId}`, async () => {
    const allRows = await getBookings().catch(() => []);
    const liveRow =
      allRows.find((r) => String(r.booking_id || '').trim() === bookingId) || booking;
    const existingNote = String(liveRow.note || liveRow.notes || '').trim();
    const existingGhId = extractGohostIdFromNote(existingNote);
    const cleanPaid = parseVndAmount(paidAmount || liveRow.deposit_amount || 0, 0);

    // Already locked during HOLD step -> just record deposit payment once
    if (existingGhId) {
      if (hasGohostPaidTag(existingNote)) {
        return { ok: true, skipped: true, reason: 'already_paid', gohostId: existingGhId };
      }

      const meta = await getGohostPropertyMeta();
      let paymentRecorded = false;
      if (cleanPaid > 0) {
        try {
          await gohostFetch(
            `/properties/${meta.tenantId}/bookings/${encodeURIComponent(existingGhId)}/payments`,
            {
              method: 'POST',
              body: {
                amount: cleanPaid,
                method: 'atm_transfer',
                notes: `Cọc đơn ${bookingId} qua Chatbot SODA HOUSE`,
              },
            }
          );
          paymentRecorded = true;
        } catch (err) {
          console.warn(`[GoHost] Record payment warning for ${existingGhId}:`, err.message);
        }
      }

      if (paymentRecorded) {
        const paidNote = appendNoteTag(existingNote, '[GOHOST_PAID]');
        await updateBookingStatus(bookingId, {
          note: paidNote,
          notes: paidNote,
        }).catch((err) => {
          console.warn(`[GoHost] Failed saving [GOHOST_PAID] on ${bookingId}:`, err.message);
        });
      }

      console.log(
        `[GoHost] Upgraded HOLD ${bookingId} -> ${existingGhId} (paymentRecorded=${paymentRecorded})`
      );
      return {
        ok: true,
        gohostId: existingGhId,
        confirmed: true,
        paymentRecorded,
        upgradedFromHold: true,
      };
    }

    const meta = await getGohostPropertyMeta();
    const roomMapping = meta.bySheetRoomId.get(String(liveRow.room_id || '').trim());
    if (!roomMapping || !roomMapping.roomTypeId || !roomMapping.defaultRatePlanId) {
      return {
        ok: false,
        reason: 'room_mapping_missing',
        error: `Không tìm thấy room_type_id/rate_plan_id trên GoHost cho phòng ${liveRow.room_id}`,
      };
    }

    const checkinDate = normalizeDateOnly(liveRow.check_in);
    const checkoutDate = normalizeDateOnly(liveRow.check_out);
    if (!checkinDate || !checkoutDate) {
      return { ok: false, reason: 'invalid_dates', error: 'Ngày check-in/check-out không hợp lệ' };
    }

    const customerName = String(
      liveRow.customer_name || liveRow.guest_name || 'Khách Facebook'
    ).trim();
    const customerPhone = String(liveRow.phone || liveRow.guest_phone || '').trim();
    const payload = {
      checkin_date: checkinDate,
      checkout_date: checkoutDate,
      source_name: 'facebook',
      notes: `[SODA_BOOKING:${bookingId}] Đặt qua Chatbot SODA HOUSE`,
      customer: {
        name: customerName,
        ...(customerPhone ? { phone: customerPhone } : {}),
      },
      booking_rooms: [
        {
          room_type_id: roomMapping.roomTypeId,
          rate_plan_id: roomMapping.defaultRatePlanId,
        },
      ],
    };

    let createdRes;
    try {
      createdRes = await gohostFetch(`/properties/${meta.tenantId}/bookings`, {
        method: 'POST',
        body: payload,
      });
    } catch (err) {
      console.error(`[GoHost] Create booking failed for ${bookingId}:`, err.message);
      return { ok: false, reason: 'create_failed', error: err.message };
    }

    const createdData = createdRes?.data || createdRes;
    const gohostId = String(createdData?.id || createdData?.code || '').trim();
    const gohostRoomId = String(createdData?.booking_rooms?.[0]?.id || '').trim();
    if (!gohostId) {
      return { ok: false, reason: 'missing_gohost_id', error: 'GoHost không trả về mã đơn mới' };
    }

    // Persist anti-loop tag on Google Sheet immediately before calling confirm/webhook fires
    const taggedNote = extractNoteAndTags(existingNote, {
      gohostId,
      gohostRoomId,
    });
    await updateBookingStatus(bookingId, {
      note: taggedNote,
      notes: taggedNote,
    }).catch((err) => {
      console.warn(`[GoHost] Failed saving [GOHOST_ID:${gohostId}] on ${bookingId}:`, err.message);
    });

    // Confirm booking immediately so GoHost does not auto-cancel after 16 minutes
    let confirmed = false;
    try {
      await gohostFetch(`/properties/${meta.tenantId}/bookings/${encodeURIComponent(gohostId)}/confirm`, {
        method: 'POST',
        body: {},
      });
      confirmed = true;
    } catch (err) {
      console.warn(`[GoHost] Confirm booking warning for ${gohostId}:`, err.message);
    }

    // Record deposit payment best-effort
    let paymentRecorded = false;
    if (cleanPaid > 0) {
      try {
        await gohostFetch(`/properties/${meta.tenantId}/bookings/${encodeURIComponent(gohostId)}/payments`, {
          method: 'POST',
          body: {
            amount: cleanPaid,
            method: 'atm_transfer',
            notes: `Cọc đơn ${bookingId} qua Chatbot SODA HOUSE`,
          },
        });
        paymentRecorded = true;
        const paidNote = appendNoteTag(taggedNote, '[GOHOST_PAID]');
        await updateBookingStatus(bookingId, {
          note: paidNote,
          notes: paidNote,
        }).catch(() => {});
      } catch (err) {
        console.warn(`[GoHost] Record payment warning for ${gohostId}:`, err.message);
      }
    }

    clearAvailabilityCache();
    console.log(
      `[GoHost] Pushed ${bookingId} -> ${gohostId} (confirmed=${confirmed}, paymentRecorded=${paymentRecorded})`
    );
    return { ok: true, gohostId, gohostRoomId, confirmed, paymentRecorded };
  });
}

/**
 * Direction 2: Cancel a linked GoHost booking when cancelled in Telegram/Sheets.
 */
export async function cancelBookingOnGohost(booking, reason = 'Hủy đơn từ Telegram/Chatbot') {
  if (!isGohostEnabled()) {
    return { ok: true, skipped: true, reason: 'gohost_disabled' };
  }
  const gohostId = extractGohostIdFromNote(booking?.note || booking?.notes || '');
  if (!gohostId) {
    return { ok: true, skipped: true, reason: 'no_gohost_id' };
  }

  try {
    const meta = await getGohostPropertyMeta();
    await gohostFetch(`/properties/${meta.tenantId}/bookings/${encodeURIComponent(gohostId)}/cancel`, {
      method: 'POST',
      body: { reason },
    });
    clearAvailabilityCache();
    console.log(`[GoHost] Cancelled linked booking ${gohostId}`);
    return { ok: true, gohostId };
  } catch (err) {
    console.error(`[GoHost] Cancel booking failed for ${gohostId}:`, err.message);
    return { ok: false, gohostId, error: err.message };
  }
}

/**
 * Fetch real-time remaining available room quantities from GoHost
 * (`GET /properties/{tid}/room_types/search`), which automatically subtracts
 * bookings, maintenance schedules, AND manual calendar blocks.
 */
export async function fetchGohostAvailableQuantities({
  checkinDate,
  checkoutDate,
  meta: providedMeta = null,
  skipCache = false,
} = {}) {
  const inDate = normalizeDateOnly(checkinDate);
  const outDate = normalizeDateOnly(checkoutDate);
  if (!inDate || !outDate || outDate <= inDate) {
    return { ok: false, error: 'invalid_dates', availableBySheetRoomId: new Map() };
  }

  const cacheKey = `${inDate}_${outDate}`;
  const currentNow = nowMs();
  if (!skipCache && availabilitySearchCache.has(cacheKey)) {
    const cached = availabilitySearchCache.get(cacheKey);
    if (currentNow - cached.cachedAtMs < AVAILABILITY_CACHE_TTL_MS) {
      return { ok: true, availableBySheetRoomId: new Map(cached.map), fromCache: true };
    }
    availabilitySearchCache.delete(cacheKey);
  }

  const meta = providedMeta || (await getGohostPropertyMeta());
  const qs = new URLSearchParams({
    checkin_date: inDate,
    checkout_date: outDate,
  });

  let res;
  try {
    res = await gohostFetch(`/properties/${meta.tenantId}/room_types/search?${qs.toString()}`);
  } catch (err) {
    return { ok: false, status: Number(err?.status || 0), error: err.message, availableBySheetRoomId: new Map() };
  }

  if (!Array.isArray(res?.data)) {
    return { ok: false, error: 'invalid_search_response', availableBySheetRoomId: new Map() };
  }

  const availableBySheetRoomId = new Map();
  for (const mapping of meta.byRoomTypeId.values()) {
    if (mapping.sheetRoomId) {
      availableBySheetRoomId.set(mapping.sheetRoomId, 0);
    }
  }

  for (const item of res.data) {
    const rt = item?.room_types || item;
    if (!rt || typeof rt !== 'object') continue;
    const rtId = String(rt.id || '').trim();
    const qty = Math.max(0, Number(rt.quantity ?? 0));
    let sheetRoomId = '';
    if (rtId && meta.byRoomTypeId.has(rtId)) {
      sheetRoomId = meta.byRoomTypeId.get(rtId).sheetRoomId;
    } else if (rt.title) {
      const norm = normalizeRoomKey(rt.title);
      if (norm && meta.byNormalizedTitle.has(norm)) {
        sheetRoomId = meta.byNormalizedTitle.get(norm).sheetRoomId;
      }
    }
    if (sheetRoomId) {
      availableBySheetRoomId.set(sheetRoomId, qty);
    }
  }

  availabilitySearchCache.set(cacheKey, {
    cachedAtMs: currentNow,
    map: new Map(availableBySheetRoomId),
  });

  return { ok: true, availableBySheetRoomId, fromCache: false };
}

/**
 * Layer 1 (real-time guard): Check GoHost live availability for [checkIn, checkOut]
 * and inject temporary synthetic BLOCKED rows into the returned bookings copy whenever
 * GoHost has fewer free units than Google Sheet (e.g., manual calendar blocks / maintenance).
 * Fail-safe: on API error/429/invalid payload, returns the original bookings untouched.
 */
export async function overlayGohostLiveBlocks({
  rooms = [],
  bookings = [],
  checkIn,
  checkOut,
  now = nowMs(),
} = {}) {
  if (!isGohostEnabled()) {
    return { bookings, detectedDeficits: [], usedLiveCheck: false };
  }

  let inDate = '';
  let outDate = '';
  try {
    inDate = getVnDateParts(parseVnDateTime(checkIn)).dateStr;
    outDate = getVnDateParts(parseVnDateTime(checkOut)).dateStr;
  } catch {
    return { bookings, detectedDeficits: [], usedLiveCheck: false };
  }
  if (!inDate || !outDate || outDate <= inDate) {
    return { bookings, detectedDeficits: [], usedLiveCheck: false };
  }

  let meta;
  try {
    meta = await getGohostPropertyMeta();
  } catch (err) {
    console.warn('[GoHost] overlayGohostLiveBlocks meta failed:', err.message);
    return { bookings, detectedDeficits: [], usedLiveCheck: false };
  }

  const bookableRooms = (rooms || []).filter(isBookableRoom);
  if (bookableRooms.length === 0) {
    return { bookings, detectedDeficits: [], usedLiveCheck: false };
  }

  const fullRes = await fetchGohostAvailableQuantities({
    checkinDate: inDate,
    checkoutDate: outDate,
    meta,
  });
  if (!fullRes.ok) {
    return { bookings, detectedDeficits: [], usedLiveCheck: false };
  }

  const overallDeficits = [];
  for (const room of bookableRooms) {
    if (!meta.bySheetRoomId.has(String(room.room_id || '').trim())) continue;
    const sheetFree = findAvailableUnits({ room, bookings, checkIn, checkOut, now }).availableUnits.length;
    const ghFree = fullRes.availableBySheetRoomId.get(String(room.room_id || '').trim()) ?? 0;
    if (ghFree < sheetFree) {
      overallDeficits.push({
        roomId: room.room_id,
        sheetFree,
        ghFree,
        deficit: sheetFree - ghFree,
      });
    }
  }

  if (overallDeficits.length === 0) {
    return { bookings, detectedDeficits: [], usedLiveCheck: true };
  }

  const nights = Math.max(
    1,
    Math.round((parseVnDateTime(outDate) - parseVnDateTime(inDate)) / MS_PER_DAY)
  );
  const syntheticRows = [];

  if (nights === 1 || nights > 14) {
    for (const d of overallDeficits) {
      for (let slot = 1; slot <= d.deficit; slot += 1) {
        syntheticRows.push({
          booking_id: `GH-LIVE-BLOCK-${d.roomId}-${inDate}-${slot}`,
          room_id: d.roomId,
          unit_no: '',
          check_in: `${inDate} 14:00:00`,
          check_out: `${outDate} 12:00:00`,
          status: 'BLOCKED',
          hold_expires_at: '',
          note: '[GOHOST_LIVE_BLOCK]',
        });
      }
    }
  } else {
    // 2..14 nights: check night-by-night (concurrency 2) so exact blocked dates are flagged
    const nightPairs = [];
    for (let i = 0; i < nights; i += 1) {
      nightPairs.push({ d1: addVnDays(inDate, i), d2: addVnDays(inDate, i + 1) });
    }
    const deficitRoomIds = new Set(overallDeficits.map((d) => String(d.roomId).trim()));
    const deficitRooms = bookableRooms.filter((r) => deficitRoomIds.has(String(r.room_id).trim()));

    for (let idx = 0; idx < nightPairs.length; idx += 2) {
      const batch = nightPairs.slice(idx, idx + 2);
      const batchResults = await Promise.all(
        batch.map(async ({ d1, d2 }) => ({
          d1,
          d2,
          res: await fetchGohostAvailableQuantities({ checkinDate: d1, checkoutDate: d2, meta }),
        }))
      );

      for (const { d1, d2, res } of batchResults) {
        if (!res.ok) {
          for (const d of overallDeficits) {
            for (let slot = 1; slot <= d.deficit; slot += 1) {
              syntheticRows.push({
                booking_id: `GH-LIVE-BLOCK-${d.roomId}-${d1}-${slot}`,
                room_id: d.roomId,
                unit_no: '',
                check_in: `${d1} 14:00:00`,
                check_out: `${d2} 12:00:00`,
                status: 'BLOCKED',
                hold_expires_at: '',
                note: '[GOHOST_LIVE_BLOCK]',
              });
            }
          }
          continue;
        }

        for (const room of deficitRooms) {
          const rid = String(room.room_id).trim();
          const sheetFree = findAvailableUnits({
            room,
            bookings,
            checkIn: `${d1} 14:00`,
            checkOut: `${d2} 12:00`,
            now,
          }).availableUnits.length;
          const ghFree = res.availableBySheetRoomId.get(rid) ?? 0;
          const deficit = Math.max(0, sheetFree - ghFree);
          for (let slot = 1; slot <= deficit; slot += 1) {
            syntheticRows.push({
              booking_id: `GH-LIVE-BLOCK-${rid}-${d1}-${slot}`,
              room_id: rid,
              unit_no: '',
              check_in: `${d1} 14:00:00`,
              check_out: `${d2} 12:00:00`,
              status: 'BLOCKED',
              hold_expires_at: '',
              note: '[GOHOST_LIVE_BLOCK]',
            });
          }
        }
      }
    }
  }

  return {
    bookings: syntheticRows.length > 0 ? [...bookings, ...syntheticRows] : bookings,
    detectedDeficits: overallDeficits,
    usedLiveCheck: true,
  };
}

// Register Layer 1 real-time overlay automatically into sheets.js createBookingWithLock()
setLiveInventoryOverlay(async ({ rooms, bookings, checkIn, checkOut, now }) => {
  if (!isGohostEnabled()) return bookings;
  const result = await overlayGohostLiveBlocks({ rooms, bookings, checkIn, checkOut, now });
  return result.bookings;
});

/**
 * Layer 2 (Sheet mirror): Detect manual room blocks / maintenance on GoHost across
 * [startDate, endDate) using chunk-and-bisect against /room_types/search (minimizing API calls),
 * coalesce consecutive nights into clean GH-BLOCK-* rows, and release old rows once unblocked.
 */
export async function syncGohostRoomBlocksWindow({
  startDate = '',
  endDate = '',
  daysForward = 60,
  dryRun = false,
} = {}) {
  if (!isGohostEnabled()) {
    return { ok: false, skipped: true, reason: 'gohost_disabled' };
  }

  return withRoomLock('GOHOST_BLOCK_SYNC', async () => {
    const meta = await getGohostPropertyMeta();
    const todayStr = getVnDateParts(nowMs()).dateStr;
    const rangeStart = normalizeDateOnly(startDate) || todayStr;
    const rangeEnd =
      normalizeDateOnly(endDate) ||
      addDaysToDateStr(rangeStart, Math.max(1, Number(daysForward) || 60));

    if (rangeEnd <= rangeStart) {
      return {
        ok: true,
        dryRun,
        startDate: rangeStart,
        endDate: rangeEnd,
        apiCalls: 0,
        scannedNights: 0,
        failedNights: 0,
        created: 0,
        updated: 0,
        released: 0,
        skipped: 0,
        actions: [],
      };
    }

    const [rawRooms, allBookings] = await Promise.all([getRooms(), getBookings()]);
    const rooms = rawRooms.filter(
      (r) => isBookableRoom(r) && meta.bySheetRoomId.has(String(r.room_id || '').trim())
    );
    const nonBlockBookings = allBookings.filter(
      (b) => !String(b.booking_id || '').trim().startsWith('GH-BLOCK-')
    );
    const existingBlockRows = allBookings.filter((b) => {
      const id = String(b.booking_id || '').trim();
      const st = String(b.status || '').trim().toUpperCase();
      return id.startsWith('GH-BLOCK-') && st !== 'CANCELLED' && st !== 'CANCELED';
    });
    const usedBookingIds = new Set(allBookings.map((b) => String(b.booking_id || '').trim()));

    // Precompute Sheet free units (excluding GH-BLOCK-*) for every night in [rangeStart, rangeEnd)
    const allDates = [];
    let cur = rangeStart;
    while (cur < rangeEnd) {
      allDates.push(cur);
      cur = addDaysToDateStr(cur, 1);
    }

    const currentNowMs = nowMs();
    const sheetFreeByRoomDate = new Map();
    for (const room of rooms) {
      const rid = String(room.room_id).trim();
      const dateMap = new Map();
      for (const d of allDates) {
        const nextD = addDaysToDateStr(d, 1);
        const free = findAvailableUnits({
          room,
          bookings: nonBlockBookings,
          checkIn: `${d} 14:00`,
          checkOut: `${nextD} 12:00`,
          now: currentNowMs,
        }).availableUnits.length;
        dateMap.set(d, free);
      }
      sheetFreeByRoomDate.set(rid, dateMap);
    }

    const scannedDates = new Set();
    const failedDates = new Set();
    const manualBlockedByRoomDate = new Map();
    for (const room of rooms) {
      manualBlockedByRoomDate.set(String(room.room_id).trim(), new Map());
    }

    let apiCalls = 0;

    const scanSegment = async (segDates) => {
      if (segDates.length === 0) return;
      const segStart = segDates[0];
      const segEnd = addDaysToDateStr(segDates[segDates.length - 1], 1);

      let anyPossibleFree = false;
      const maxSheetFreeInSeg = new Map();
      for (const room of rooms) {
        const rid = String(room.room_id).trim();
        const dm = sheetFreeByRoomDate.get(rid);
        let mx = 0;
        for (const d of segDates) {
          const val = dm.get(d) || 0;
          if (val > mx) mx = val;
        }
        maxSheetFreeInSeg.set(rid, mx);
        if (mx > 0) anyPossibleFree = true;
      }

      if (!anyPossibleFree) {
        for (const d of segDates) {
          scannedDates.add(d);
          for (const room of rooms) {
            manualBlockedByRoomDate.get(String(room.room_id).trim()).set(d, 0);
          }
        }
        return;
      }

      if (!gohostTransport && apiCalls > 0) {
        await sleep(150);
      }
      apiCalls += 1;
      const res = await fetchGohostAvailableQuantities({
        checkinDate: segStart,
        checkoutDate: segEnd,
        meta,
        skipCache: true,
      });

      if (!res.ok) {
        if (segDates.length === 1) {
          failedDates.add(segDates[0]);
        } else {
          const mid = Math.ceil(segDates.length / 2);
          await scanSegment(segDates.slice(0, mid));
          await scanSegment(segDates.slice(mid));
        }
        return;
      }

      let allMatchUpperBound = true;
      for (const room of rooms) {
        const rid = String(room.room_id).trim();
        const ghFree = res.availableBySheetRoomId.get(rid) ?? 0;
        if (ghFree < (maxSheetFreeInSeg.get(rid) || 0)) {
          allMatchUpperBound = false;
          break;
        }
      }

      if (allMatchUpperBound) {
        for (const d of segDates) {
          scannedDates.add(d);
          for (const room of rooms) {
            manualBlockedByRoomDate.get(String(room.room_id).trim()).set(d, 0);
          }
        }
        return;
      }

      if (segDates.length === 1) {
        const d = segDates[0];
        scannedDates.add(d);
        for (const room of rooms) {
          const rid = String(room.room_id).trim();
          const sheetFree = sheetFreeByRoomDate.get(rid).get(d) || 0;
          const ghFree = res.availableBySheetRoomId.get(rid) ?? 0;
          const blocked = Math.max(0, sheetFree - ghFree);
          manualBlockedByRoomDate.get(rid).set(d, blocked);
        }
        return;
      }

      const mid = Math.ceil(segDates.length / 2);
      await scanSegment(segDates.slice(0, mid));
      await scanSegment(segDates.slice(mid));
    };

    // Partition allDates into flat-profile segments (identical sheetFree across all rooms,
    // capped at BLOCK_SCAN_MAX_FLAT_DAYS) so stretches without bookings only take 1 API call.
    const flatSegments = [];
    let currentSeg = [];
    let currentProfile = null;
    for (const d of allDates) {
      const profileKey = rooms
        .map((r) => sheetFreeByRoomDate.get(String(r.room_id).trim()).get(d) || 0)
        .join(',');
      if (
        currentSeg.length > 0 &&
        (profileKey !== currentProfile || currentSeg.length >= BLOCK_SCAN_MAX_FLAT_DAYS)
      ) {
        flatSegments.push(currentSeg);
        currentSeg = [];
      }
      currentSeg.push(d);
      currentProfile = profileKey;
    }
    if (currentSeg.length > 0) {
      flatSegments.push(currentSeg);
    }

    for (const seg of flatSegments) {
      await scanSegment(seg);
    }

    // Coalesce consecutive nights per room & unit slot into clean GH-BLOCK-* spans
    const desiredSpans = [];
    for (const room of rooms) {
      const rid = String(room.room_id).trim();
      const dm = manualBlockedByRoomDate.get(rid);
      let maxBlocked = 0;
      for (const v of dm.values()) {
        if (v > maxBlocked) maxBlocked = v;
      }

      for (let slot = 1; slot <= maxBlocked; slot += 1) {
        let spanStart = null;
        let prevDate = null;
        for (const d of allDates) {
          const blocked = scannedDates.has(d) ? dm.get(d) || 0 : 0;
          if (blocked >= slot) {
            if (!spanStart) {
              spanStart = d;
            } else if (prevDate && addDaysToDateStr(prevDate, 1) !== d) {
              desiredSpans.push({
                roomId: rid,
                slot,
                inDate: spanStart,
                outDate: addDaysToDateStr(prevDate, 1),
              });
              spanStart = d;
            }
            prevDate = d;
          } else if (spanStart) {
            desiredSpans.push({
              roomId: rid,
              slot,
              inDate: spanStart,
              outDate: addDaysToDateStr(prevDate, 1),
            });
            spanStart = null;
            prevDate = null;
          }
        }
        if (spanStart && prevDate) {
          desiredSpans.push({
            roomId: rid,
            slot,
            inDate: spanStart,
            outDate: addDaysToDateStr(prevDate, 1),
          });
        }
      }
    }

    // Helper: true when every night of [inDate, outDate) was scanned successfully
    const isSpanFullyScanned = (inDate, outDate) => {
      if (!inDate || !outDate || outDate <= inDate) return false;
      let d = inDate;
      while (d < outDate) {
        if (!scannedDates.has(d)) return false;
        d = addDaysToDateStr(d, 1);
      }
      return true;
    };

    const claimedExistingIndexes = new Set();
    const actions = [];
    let created = 0;
    let updated = 0;
    let released = 0;
    let skipped = 0;
    const nowStr = formatVnDateTime(nowMs());

    // Pass 1: exact matches (room_id, inDate, outDate)
    const unmatchedSpans = [];
    for (const span of desiredSpans) {
      const existingMatch = existingBlockRows.find(
        (r) =>
          !claimedExistingIndexes.has(r._rowIndex) &&
          String(r.room_id || '').trim() === span.roomId &&
          normalizeDateOnly(r.check_in) === span.inDate &&
          normalizeDateOnly(r.check_out) === span.outDate
      );
      if (existingMatch) {
        claimedExistingIndexes.add(existingMatch._rowIndex);
        skipped += 1;
      } else {
        unmatchedSpans.push(span);
      }
    }

    // Pass 2: in-place checkout update for same (room_id, inDate) inside scannedDates
    for (const span of unmatchedSpans) {
      const sameStartMatch = existingBlockRows.find((r) => {
        if (claimedExistingIndexes.has(r._rowIndex)) return false;
        if (String(r.room_id || '').trim() !== span.roomId) return false;
        if (normalizeDateOnly(r.check_in) !== span.inDate) return false;
        return isSpanFullyScanned(normalizeDateOnly(r.check_in), normalizeDateOnly(r.check_out));
      });
      if (sameStartMatch) {
        claimedExistingIndexes.add(sameStartMatch._rowIndex);
        const nextCheckOut = `${span.outDate} 12:00:00`;
        if (!dryRun) {
          await updateBookingStatus(sameStartMatch.booking_id, {
            check_out: nextCheckOut,
          });
        }
        updated += 1;
        actions.push({
          action: 'update_block',
          bookingId: sameStartMatch.booking_id,
          roomId: span.roomId,
          checkIn: span.inDate,
          checkOut: span.outDate,
        });
        continue;
      }

      const compactDate = span.inDate.replace(/-/g, '');
      let newId = `GH-BLOCK-${span.roomId}-${compactDate}-${span.slot}`;
      let suffix = span.slot;
      while (usedBookingIds.has(newId)) {
        suffix += 1;
        newId = `GH-BLOCK-${span.roomId}-${compactDate}-${suffix}`;
      }
      usedBookingIds.add(newId);

      const record = {
        booking_id: newId,
        created_at: nowStr,
        psid: '',
        customer_name: 'Khóa phòng trên GoHost',
        phone: '',
        room_id: span.roomId,
        unit_no: '',
        check_in: `${span.inDate} 14:00:00`,
        check_out: `${span.outDate} 12:00:00`,
        guests: '1',
        total_amount: '0',
        deposit_amount: '0',
        status: 'BLOCKED',
        hold_expires_at: '',
        note: '[GOHOST_MANUAL_BLOCK] Khóa phòng/bảo trì trên GoHost',
        notes: '[GOHOST_MANUAL_BLOCK] Khóa phòng/bảo trì trên GoHost',
      };

      if (!dryRun) {
        await appendExternalBookingRow(record);
      }
      created += 1;
      actions.push({
        action: 'create_block',
        bookingId: newId,
        roomId: span.roomId,
        checkIn: span.inDate,
        checkOut: span.outDate,
      });
    }

    // Release active GH-BLOCK-* rows fully inside scannedDates that are no longer blocked on GoHost
    for (const row of existingBlockRows) {
      if (claimedExistingIndexes.has(row._rowIndex)) continue;
      const rIn = normalizeDateOnly(row.check_in);
      const rOut = normalizeDateOnly(row.check_out);
      if (!isSpanFullyScanned(rIn, rOut)) continue;

      const nextNote = appendNoteTag(row.note || row.notes || '', '[GOHOST_BLOCK_RELEASED]');
      if (!dryRun) {
        await updateBookingStatus(row.booking_id, {
          status: 'CANCELLED',
          note: nextNote,
          notes: nextNote,
        });
      }
      released += 1;
      actions.push({
        action: 'release_block',
        bookingId: row.booking_id,
        roomId: row.room_id,
        checkIn: rIn,
        checkOut: rOut,
      });
    }

    return {
      ok: true,
      dryRun,
      startDate: rangeStart,
      endDate: rangeEnd,
      apiCalls,
      scannedNights: scannedDates.size,
      failedNights: failedDates.size,
      created,
      updated,
      released,
      skipped,
      actions,
    };
  });
}

export async function listGohostWebhooks() {
  const meta = await getGohostPropertyMeta();
  return gohostFetch(`/properties/${meta.tenantId}/webhooks`);
}

export async function registerGohostWebhook(webhookUrl, events = null) {
  const meta = await getGohostPropertyMeta();
  const payload = {
    url: webhookUrl,
    events: events || [
      'booking.created',
      'booking.updated',
      'booking.confirmed',
      'booking.cancelled',
      'booking.checked_in',
      'booking.checked_out',
    ],
  };
  return gohostFetch(`/properties/${meta.tenantId}/webhooks`, {
    method: 'POST',
    body: payload,
  });
}

export async function pingGohostWebhook(webhookCode) {
  const meta = await getGohostPropertyMeta();
  return gohostFetch(
    `/properties/${meta.tenantId}/webhooks/${encodeURIComponent(webhookCode)}/ping`,
    { method: 'POST', body: {} }
  );
}
