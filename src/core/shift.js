// Clocks and shifts (pure). Three 8-hour shifts in the plant's local time: A 06-14, B 14-22, C 22-06.
// A night shift belongs to the date it started on (C on the 3rd runs 22:00 3rd -> 06:00 4th).
// `tzOffsetMinutes` is the plant's offset from UTC (e.g. +60 for CET), so no timezone database is needed.

export const SHIFTS = [
  { id: 'A', start: 6, end: 14 },
  { id: 'B', start: 14, end: 22 },
  { id: 'C', start: 22, end: 30 },
];

const pad = (n) => String(n).padStart(2, '0');

/** { date: 'YYYY-MM-DD', shift: 'A'|'B'|'C' } for an instant. */
export function shiftOf(at, tzOffsetMinutes = 0) {
  const local = new Date(Date.parse(at) + tzOffsetMinutes * 60000);
  const h = local.getUTCHours();
  let shift = 'A';
  if (h >= 14 && h < 22) shift = 'B';
  else if (h >= 22 || h < 6) shift = 'C';
  if (h < 6) local.setUTCDate(local.getUTCDate() - 1);
  return { date: `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`, shift };
}

/** UTC start and end (ISO) of the shift containing `at`. */
export function shiftWindow(at, tzOffsetMinutes = 0) {
  const { date, shift } = shiftOf(at, tzOffsetMinutes);
  const s = SHIFTS.find((x) => x.id === shift);
  const day = Date.parse(`${date}T00:00:00Z`) - tzOffsetMinutes * 60000;
  return { date, shift, start: new Date(day + s.start * 3600000).toISOString(), end: new Date(day + s.end * 3600000).toISOString() };
}

/** Seconds elapsed since `from`, never negative (clock skew). */
export function elapsedSeconds(from, now) {
  return Math.max(0, Math.floor((Date.parse(now) - Date.parse(from)) / 1000));
}

/** "m:ss" under an hour, "h:mm:ss" above. */
export function formatClock(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}

/**
 * Minutes of downtime inside [start, end) for an alarm (open alarms count until `now`). Used to split a stop
 * that crosses a shift boundary.
 */
export function overlapMinutes(alarm, start, end, now) {
  const a = Date.parse(alarm.openedAt);
  const b = alarm.resolvedAt ? Date.parse(alarm.resolvedAt) : Date.parse(now);
  const ms = Math.min(b, Date.parse(end)) - Math.max(a, Date.parse(start));
  return ms > 0 ? Math.round((ms / 60000) * 10) / 10 : 0;
}
