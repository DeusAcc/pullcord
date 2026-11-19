// Downtime statistics (pure): Pareto by cause and stops/minutes by shift. The SQL layer can do the same with
// GROUP BY; this version runs on plain alarm lists (tests, Rovo actions, sample data).

import { shiftOf } from './shift.js';
import { downtimeMinutes } from './alarm.js';

const round1 = (x) => Math.round(x * 10) / 10;
const minutesOf = (a, now) => (a.minutes != null ? a.minutes : downtimeMinutes(a.openedAt, a.resolvedAt || now));
const counted = (a) => a.state !== 'cancelled';

/** Causes sorted by downtime minutes (desc), with cumulative share 0-100 for the Pareto line. */
export function pareto(alarms, causes, now) {
  const by = new Map();
  for (const a of alarms.filter(counted)) {
    const r = by.get(a.causeId) || { causeId: a.causeId, stops: 0, minutes: 0 };
    r.stops += 1;
    r.minutes += minutesOf(a, now);
    by.set(a.causeId, r);
  }
  const label = new Map((causes || []).map((c) => [c.id, c.label]));
  const rows = [...by.values()].map((r) => ({ ...r, minutes: round1(r.minutes), label: label.get(r.causeId) || r.causeId }));
  rows.sort((x, y) => y.minutes - x.minutes || y.stops - x.stops || x.causeId.localeCompare(y.causeId));
  const total = rows.reduce((s, r) => s + r.minutes, 0);
  let cum = 0;
  return rows.map((r) => {
    cum += r.minutes;
    return { ...r, cumulative: total ? Math.round((cum / total) * 1000) / 10 : 0 };
  });
}

/** Stops and minutes per (date, shift), attributed to the shift in which the stop opened. Sorted by date, shift. */
export function byShift(alarms, now, tzOffsetMinutes = 0) {
  const by = new Map();
  for (const a of alarms.filter(counted)) {
    const { date, shift } = shiftOf(a.openedAt, tzOffsetMinutes);
    const k = `${date}|${shift}`;
    const r = by.get(k) || { date, shift, stops: 0, minutes: 0 };
    r.stops += 1;
    r.minutes += minutesOf(a, now);
    by.set(k, r);
  }
  return [...by.values()].map((r) => ({ ...r, minutes: round1(r.minutes) })).sort((x, y) => x.date.localeCompare(y.date) || x.shift.localeCompare(y.shift));
}

/** Stops and minutes since `since` (ISO), open alarms counted up to `now`. */
export function totalsSince(alarms, since, now) {
  const rows = alarms.filter((a) => counted(a) && Date.parse(a.openedAt) >= Date.parse(since));
  return { stops: rows.length, minutes: round1(rows.reduce((s, a) => s + minutesOf(a, now), 0)) };
}

/** Mean time to acknowledge and to resolve, in minutes (null when there is no data). */
export function meanTimes(alarms) {
  const acked = alarms.filter((a) => a.ackedAt);
  const resolved = alarms.filter((a) => a.state === 'resolved');
  const mean = (xs) => (xs.length ? round1(xs.reduce((s, x) => s + x, 0) / xs.length) : null);
  return {
    toAck: mean(acked.map((a) => downtimeMinutes(a.openedAt, a.ackedAt))),
    toResolve: mean(resolved.map((a) => downtimeMinutes(a.openedAt, a.resolvedAt))),
  };
}
