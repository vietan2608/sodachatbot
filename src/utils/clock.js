const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

let mockEpochMs = null;

function parseClockInput(input) {
  if (input instanceof Date) {
    const ms = input.getTime();
    if (Number.isNaN(ms)) throw new Error(`Invalid mock Date: ${input}`);
    return ms;
  }
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error(`Invalid mock timestamp: ${input}`);
    return input;
  }
  if (typeof input === 'string' && input.trim()) {
    const raw = input.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      const ms = Date.parse(`${raw}T00:00:00+07:00`);
      if (Number.isNaN(ms)) throw new Error(`Invalid mock VN date: ${raw}`);
      return ms;
    }
    const normalized = raw.includes(' ') && !raw.includes('T')
      ? raw.replace(' ', 'T')
      : raw;
    const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized);
    const ms = Date.parse(hasTz ? normalized : `${normalized}+07:00`);
    if (Number.isNaN(ms)) throw new Error(`Invalid mock datetime string: ${input}`);
    return ms;
  }
  throw new Error(`Invalid mock time value: ${input}`);
}

export function nowMs() {
  return mockEpochMs !== null ? mockEpochMs : Date.now();
}

export function nowDate() {
  return new Date(nowMs());
}

export function setMockNow(input) {
  mockEpochMs = parseClockInput(input);
  return mockEpochMs;
}

export function advanceMockTime(deltaMs) {
  const base = nowMs();
  mockEpochMs = base + Number(deltaMs || 0);
  return mockEpochMs;
}

export function resetMockNow() {
  mockEpochMs = null;
}

/**
 * Format an epoch ms timestamp into YYYY-MM-DD HH:mm:ss in Asia/Ho_Chi_Minh.
 */
export function formatVnDateTime(epochMs = nowMs()) {
  const vnDate = new Date(epochMs + VN_OFFSET_MS);
  const yyyy = vnDate.getUTCFullYear();
  const mm = String(vnDate.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(vnDate.getUTCDate()).padStart(2, '0');
  const hh = String(vnDate.getUTCHours()).padStart(2, '0');
  const min = String(vnDate.getUTCMinutes()).padStart(2, '0');
  const ss = String(vnDate.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}`;
}
