/**
 * Vietnamese Lunar Calendar (Âm lịch Việt Nam, UTC+7 / Asia/Ho_Chi_Minh)
 * Pure ESM implementation based on Hồ Ngọc Đức's astronomical algorithm.
 * Zero external dependencies.
 */

import { getVnDateParts } from './availability.js';
import { nowMs } from './clock.js';

const PI = Math.PI;

function INT(d) {
  return Math.floor(d);
}

/**
 * Compute Julian day number from Gregorian calendar date (dd/mm/yy).
 */
export function jdFromDate(dd, mm, yy) {
  const a = INT((14 - mm) / 12);
  const y = yy + 4800 - a;
  const m = mm + 12 * a - 3;
  let jd =
    dd +
    INT((153 * m + 2) / 5) +
    365 * y +
    INT(y / 4) -
    INT(y / 100) +
    INT(y / 400) -
    32045;
  if (jd < 2299161) {
    jd = dd + INT((153 * m + 2) / 5) + 365 * y + INT(y / 4) - 32083;
  }
  return jd;
}

/**
 * Convert Julian day number back to Gregorian calendar date.
 */
export function jdToDate(jd) {
  let a;
  let b;
  let c;
  if (jd > 2299160) {
    a = jd + 32044;
    b = INT((4 * a + 3) / 146097);
    c = a - INT((b * 146097) / 4);
  } else {
    b = 0;
    c = jd + 32082;
  }
  const d = INT((4 * c + 3) / 1461);
  const e = c - INT((1461 * d) / 4);
  const m = INT((5 * e + 2) / 153);
  const day = e - INT((153 * m + 2) / 5) + 1;
  const month = m + 3 - 12 * INT(m / 10);
  const year = b * 100 + d - 4800 + INT(m / 10);
  return { day, month, year };
}

/**
 * Compute Julian day number of the k-th new moon after 1/1/1900 13:52 UTC.
 */
function getNewMoonDay(k, timeZone) {
  const T = k / 1236.85;
  const T2 = T * T;
  const T3 = T2 * T;
  const dr = PI / 180;
  let Jd1 = 2415020.75933 + 29.53058868 * k + 0.0001178 * T2 - 0.000000155 * T3;
  Jd1 += 0.00033 * Math.sin((166.56 + 132.87 * T - 0.009173 * T2) * dr);
  const M = 359.2242 + 29.10535608 * k - 0.0000333 * T2 - 0.00000347 * T3;
  const Mpr = 306.0253 + 385.81691806 * k + 0.0107306 * T2 + 0.00001236 * T3;
  const F = 21.2964 + 390.67050646 * k - 0.0016528 * T2 - 0.00000239 * T3;
  let C1 =
    (0.1734 - 0.000393 * T) * Math.sin(M * dr) + 0.0021 * Math.sin(2 * dr * M);
  C1 = C1 - 0.4068 * Math.sin(Mpr * dr) + 0.0161 * Math.sin(dr * 2 * Mpr);
  C1 -= 0.0004 * Math.sin(dr * 3 * Mpr);
  C1 = C1 + 0.0104 * Math.sin(dr * 2 * F) - 0.0051 * Math.sin(dr * (M + Mpr));
  C1 = C1 - 0.0074 * Math.sin(dr * (M - Mpr)) + 0.0004 * Math.sin(dr * (2 * F + M));
  C1 = C1 - 0.0004 * Math.sin(dr * (2 * F - M)) - 0.0006 * Math.sin(dr * (2 * F + Mpr));
  C1 = C1 + 0.001 * Math.sin(dr * (2 * F - Mpr)) + 0.0005 * Math.sin(dr * (2 * Mpr + M));
  let deltat;
  if (T < -11) {
    deltat = 0.001 + 0.000839 * T + 0.0002261 * T2 - 0.00000845 * T3 - 0.000000081 * T * T3;
  } else {
    deltat = -0.000278 + 0.000265 * T + 0.000262 * T2;
  }
  const JdNew = Jd1 + C1 - deltat;
  return INT(JdNew + 0.5 + timeZone / 24);
}

/**
 * Compute sun longitude sector (0..11) at midnight local time for a Julian day.
 */
function getSunLongitude(jdn, timeZone) {
  const T = (jdn - 2451545.5 - timeZone / 24) / 36525;
  const T2 = T * T;
  const dr = PI / 180;
  const M = 357.5291 + 35999.0503 * T - 0.0001559 * T2 - 0.00000048 * T * T2;
  const L0 = 280.46645 + 36000.76983 * T + 0.0003032 * T2;
  let DL = (1.9146 - 0.004817 * T - 0.000014 * T2) * Math.sin(dr * M);
  DL += (0.019993 - 0.000101 * T) * Math.sin(dr * 2 * M) + 0.00029 * Math.sin(dr * 3 * M);
  let L = L0 + DL;
  L *= dr;
  L -= PI * 2 * INT(L / (PI * 2));
  return INT((L / PI) * 6);
}

/**
 * Find the Julian day of the start of lunar month 11 in the given Gregorian year.
 */
function getLunarMonth11(yy, timeZone) {
  const off = jdFromDate(31, 12, yy) - 2415021;
  const k = INT(off / 29.530588853);
  let nm = getNewMoonDay(k, timeZone);
  const sunLong = getSunLongitude(nm, timeZone);
  if (sunLong >= 9) {
    nm = getNewMoonDay(k - 1, timeZone);
  }
  return nm;
}

/**
 * Determine the leap month offset after lunar month 11 starting at a11.
 */
function getLeapMonthOffset(a11, timeZone) {
  const k = INT((a11 - 2415021.076998695) / 29.530588853 + 0.5);
  let last = 0;
  let i = 1;
  let arc = getSunLongitude(getNewMoonDay(k + i, timeZone), timeZone);
  do {
    last = arc;
    i += 1;
    arc = getSunLongitude(getNewMoonDay(k + i, timeZone), timeZone);
  } while (arc !== last && i < 14);
  return i - 1;
}

/**
 * Convert a Gregorian (Solar) date to Vietnamese Lunar date (UTC+7 by default).
 */
export function convertSolar2Lunar(dd, mm, yy, timeZone = 7) {
  const dayNumber = jdFromDate(dd, mm, yy);
  const k = INT((dayNumber - 2415021.076998695) / 29.530588853);
  let monthStart = getNewMoonDay(k + 1, timeZone);
  if (monthStart > dayNumber) {
    monthStart = getNewMoonDay(k, timeZone);
  }
  let a11 = getLunarMonth11(yy, timeZone);
  let b11 = a11;
  let lunarYear;
  if (a11 >= monthStart) {
    lunarYear = yy;
    a11 = getLunarMonth11(yy - 1, timeZone);
  } else {
    lunarYear = yy + 1;
    b11 = getLunarMonth11(yy + 1, timeZone);
  }
  const lunarDay = dayNumber - monthStart + 1;
  const diff = INT((monthStart - a11) / 29);
  let lunarLeap = false;
  let lunarMonth = diff + 11;
  if (b11 - a11 > 365) {
    const leapMonthDiff = getLeapMonthOffset(a11, timeZone);
    if (diff >= leapMonthDiff) {
      lunarMonth = diff + 10;
      if (diff === leapMonthDiff) {
        lunarLeap = true;
      }
    }
  }
  if (lunarMonth > 12) {
    lunarMonth -= 12;
  }
  if (lunarMonth >= 11 && diff < 4) {
    lunarYear -= 1;
  }
  return {
    day: lunarDay,
    month: lunarMonth,
    year: lunarYear,
    isLeap: lunarLeap,
  };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatIsoDate(day, month, year) {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Convert a Vietnamese Lunar date to Gregorian (Solar) date (UTC+7 by default).
 */
export function convertLunar2Solar(lunarDay, lunarMonth, lunarYear, lunarLeap = false, timeZone = 7) {
  let a11;
  let b11;
  if (lunarMonth < 11) {
    a11 = getLunarMonth11(lunarYear - 1, timeZone);
    b11 = getLunarMonth11(lunarYear, timeZone);
  } else {
    a11 = getLunarMonth11(lunarYear, timeZone);
    b11 = getLunarMonth11(lunarYear + 1, timeZone);
  }
  const k = INT(0.5 + (a11 - 2415021.076998695) / 29.530588853);
  let off = lunarMonth - 11;
  if (off < 0) {
    off += 12;
  }
  if (b11 - a11 > 365) {
    const leapOff = getLeapMonthOffset(a11, timeZone);
    let leapMonth = leapOff - 2;
    if (leapMonth < 0) {
      leapMonth += 12;
    }
    if (lunarLeap && lunarMonth !== leapMonth) {
      return null;
    }
    if (lunarLeap || off >= leapOff) {
      off += 1;
    }
  }
  const monthStart = getNewMoonDay(k + off, timeZone);
  const { day, month, year } = jdToDate(monthStart + lunarDay - 1);
  return {
    day,
    month,
    year,
    dateStr: formatIsoDate(day, month, year),
  };
}

/**
 * Format a Vietnamese Lunar date into a clear human-readable label.
 */
export function formatLunarLabel({ day, month, year, isLeap = false }, { isMonth12LastDay = false } = {}) {
  const dd = pad2(day);
  const mm = pad2(month);
  if (!isLeap && month === 1 && day >= 1 && day <= 10) {
    return `Mùng ${day} Tết (${dd}/01 ÂL)`;
  }
  if (!isLeap && month === 1 && day === 15) {
    return `Rằm tháng Giêng (15/01 ÂL)`;
  }
  if (!isLeap && month === 3 && day === 10) {
    return `Giỗ Tổ Hùng Vương (10/03 ÂL)`;
  }
  if (!isLeap && month === 12) {
    if (isMonth12LastDay) {
      return `${day} Tết / Đêm Giao thừa (${day}/12 ÂL)`;
    }
    if (day === 23) {
      return `23 tháng Chạp / Ông Công Ông Táo (23/12 ÂL)`;
    }
    if (day >= 28) {
      return `${day} Tết (${day}/12 ÂL)`;
    }
    if (day === 1) {
      return `Mùng 1 tháng Chạp (01/12 ÂL)`;
    }
    return `${day} tháng Chạp (${dd}/12 ÂL)`;
  }
  return `${dd}/${mm}${isLeap ? ' nhuận' : ''} ÂL`;
}

/**
 * Convert an ISO date string (YYYY-MM-DD or YYYY-MM-DD HH:mm) to lunar info with labels.
 */
export function solarDateStrToLunar(dateStr, timeZone = 7) {
  const match = String(dateStr || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!match) return null;
  const yy = Number(match[1]);
  const mm = Number(match[2]);
  const dd = Number(match[3]);
  if (!Number.isFinite(yy) || !Number.isFinite(mm) || !Number.isFinite(dd)) return null;

  const lunar = convertSolar2Lunar(dd, mm, yy, timeZone);
  let isTetEve = false;
  if (!lunar.isLeap && lunar.month === 12 && lunar.day >= 29) {
    const nextSolar = jdToDate(jdFromDate(dd, mm, yy) + 1);
    const nextLunar = convertSolar2Lunar(nextSolar.day, nextSolar.month, nextSolar.year, timeZone);
    if (!nextLunar.isLeap && nextLunar.month === 1 && nextLunar.day === 1) {
      isTetEve = true;
    }
  }

  const label = formatLunarLabel(lunar, { isMonth12LastDay: isTetEve });
  const shortLabel = `${pad2(lunar.day)}/${pad2(lunar.month)}${lunar.isLeap ? ' nhuận' : ''} ÂL`;
  return {
    ...lunar,
    isTetEve,
    label,
    shortLabel,
  };
}

function getWeekdayLabelVi(day, month, year) {
  const dt = new Date(Date.UTC(year, month - 1, day));
  const names = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
  return names[dt.getUTCDay()];
}

const CAN = ['Giáp', 'Ất', 'Bính', 'Đinh', 'Mậu', 'Kỷ', 'Canh', 'Tân', 'Nhâm', 'Quý'];
const CHI = ['Tý', 'Sửu', 'Dần', 'Mão', 'Thìn', 'Tỵ', 'Ngọ', 'Mùi', 'Thân', 'Dậu', 'Tuất', 'Hợi'];

function getCanChiYear(year) {
  return `${CAN[(year + 6) % 10]} ${CHI[(year + 8) % 12]}`;
}

function formatShortSolarVi(solar) {
  return `${pad2(solar.day)}/${pad2(solar.month)}/${solar.year} (${getWeekdayLabelVi(solar.day, solar.month, solar.year)})`;
}

/**
 * Build an exact Solar ↔ Lunar reference table for the upcoming or current Tết season
 * so the LLM never hallucinates Lunar/Solar mappings.
 */
export function getTetLunarReferenceTable(referenceDateMs = nowMs()) {
  const vnParts = getVnDateParts(referenceDateMs);
  const currentMonth = vnParts.month;
  const currentYear = vnParts.year;
  // If April..December, focus on next year's Tết; if Jan..March, focus on current year's Tết
  const tetYear = currentMonth >= 4 ? currentYear + 1 : currentYear;
  const prevLunarYear = tetYear - 1;
  const tetCanChi = getCanChiYear(tetYear);
  const prevCanChi = getCanChiYear(prevLunarYear);

  const month12Start = convertLunar2Solar(1, 12, prevLunarYear);
  const m1 = convertLunar2Solar(1, 1, tetYear);
  if (!month12Start || !m1) return '';

  const m1Jd = jdFromDate(m1.day, m1.month, m1.year);
  const month12StartJd = jdFromDate(month12Start.day, month12Start.month, month12Start.year);
  const month12Length = m1Jd - month12StartJd; // 29 or 30
  const has30Tet = month12Length === 30;

  const lines = [
    `# BẢNG ĐỐI CHIẾU LỊCH ÂM — DƯƠNG TẾT NGUYÊN ĐÁN ${tetCanChi.toUpperCase()} ${tetYear} (CHUẨN UTC+7)`,
    `- Lưu ý tháng Chạp năm ${prevCanChi}: có **${month12Length} ngày** (${has30Tet ? 'CÓ 30 Tết' : 'tháng thiếu, KHÔNG có 30 Tết — đêm Giao thừa là 29 Tết'}).`,
  ];

  const entries = [
    { day: 1, month: 12, year: prevLunarYear, title: `Mùng 1 tháng Chạp (${prevCanChi})` },
    { day: 23, month: 12, year: prevLunarYear, title: '23 tháng Chạp (Ông Công Ông Táo)' },
    { day: 26, month: 12, year: prevLunarYear, title: '26 tháng Chạp' },
    { day: 27, month: 12, year: prevLunarYear, title: '27 tháng Chạp' },
    { day: 28, month: 12, year: prevLunarYear, title: '28 Tết' },
    { day: 29, month: 12, year: prevLunarYear, title: has30Tet ? '29 Tết' : '29 Tết (Đêm Giao thừa)' },
  ];
  if (has30Tet) {
    entries.push({ day: 30, month: 12, year: prevLunarYear, title: '30 Tết (Đêm Giao thừa)' });
  }
  for (let d = 1; d <= 10; d += 1) {
    entries.push({
      day: d,
      month: 1,
      year: tetYear,
      title: d === 1 ? `Mùng 1 Tết ${tetCanChi}` : d === 10 ? 'Mùng 10 Tết (Vía Thần Tài)' : `Mùng ${d} Tết`,
    });
  }
  entries.push({ day: 15, month: 1, year: tetYear, title: 'Rằm tháng Giêng (15/01 ÂL)' });
  entries.push({ day: 10, month: 3, year: tetYear, title: 'Giỗ Tổ Hùng Vương (10/03 ÂL)' });

  for (const e of entries) {
    const solar = convertLunar2Solar(e.day, e.month, e.year);
    if (!solar) continue;
    lines.push(`- ${e.title} = ${formatShortSolarVi(solar)} Dương lịch`);
  }

  return lines.join('\n');
}
