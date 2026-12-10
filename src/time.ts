/** Timestamps are always YYYY-MM-DDTHH:MM:SS+06:00 (Bangladesh time, no DST). */
const TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DHAKA_OFFSET = 6 * 3600;

function validYmd(y: number, mo: number, d: number): boolean {
  if (mo < 1 || mo > 12 || d < 1) return false;
  const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return d <= dim;
}

/** Epoch seconds, or null if not a strict, real timestamp. */
export function parseTs(s: unknown): number | null {
  if (typeof s !== 'string') return null;
  const m = TS_RE.exec(s);
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number);
  if (!validYmd(y, mo, d) || h > 23 || mi > 59 || se > 59) return null;
  return Date.UTC(y, mo - 1, d, h, mi, se) / 1000 - DHAKA_OFFSET;
}

/** Day number (days since 1970-01-01) of a YYYY-MM-DD date, or null. */
export function parseDateDay(s: unknown): number | null {
  if (typeof s !== 'string') return null;
  const m = DATE_RE.exec(s);
  if (!m) return null;
  const [y, mo, d] = m.slice(1).map(Number);
  if (!validYmd(y, mo, d)) return null;
  return Date.UTC(y, mo - 1, d) / 86400000;
}

/** Hour 0-23 on a Dhaka clock. */
export function dhakaHour(epochSec: number): number {
  return Math.floor((((epochSec + DHAKA_OFFSET) % 86400) + 86400) % 86400 / 3600);
}

/** Calendar day number on a Dhaka clock. */
export function dhakaDay(epochSec: number): number {
  return Math.floor((epochSec + DHAKA_OFFSET) / 86400);
}

/** Unique id of the Dhaka-clock hour containing the instant (date + hour). */
export function dhakaHourBucket(epochSec: number): number {
  return Math.floor((epochSec + DHAKA_OFFSET) / 3600);
}
