// Advice for a stop from the plant's own history (pure): how often this cause stopped this station, when (shift),
// how long it usually takes and how fast help answers, the probable cause when the operator picked a generic one,
// and the first step. Every number comes from closed stops in SQL; nothing here is canned text about the plant.

import { shiftOf } from './shift.js';

export const ADVICE_DAYS = 30;
const GENERIC = /^(other|others|unknown|operator[- ]help|help)$/i;

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return Math.round((s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) * 10) / 10;
};
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const daysAgo = (from, now) => {
  const d = Math.floor((Date.parse(now) - Date.parse(from)) / 86400000);
  return d < 1 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
};

/** First sentence of a procedure (what to do in the first minute). */
export function firstStepOf(procedure) {
  const t = String(procedure || '').trim();
  if (!t) return null;
  return (t.match(/^.*?[.!?](?=\s|$)/) || [t])[0].trim();
}

/** A generic cause ("Other", "Operator help") says little about what broke: history can propose a better one. */
export const isGenericCause = (c) => Boolean(c) && (GENERIC.test(String(c.id || '')) || GENERIC.test(String(c.label || '').trim()));

/**
 * alarm: the stop (open or closed); history: closed stops of the same line since `now - ADVICE_DAYS` (any order,
 * may include `alarm` itself); causes: all causes (archived too, for labels); station: { id, name }.
 */
export function adviseStop({ alarm, history, causes, station, now, tzOffsetMinutes = 0 }) {
  const label = (id) => causes.find((c) => c.id === id)?.label || id;
  const cause = causes.find((c) => c.id === alarm.causeId) || { id: alarm.causeId, label: alarm.causeId };
  const since = Date.parse(now) - ADVICE_DAYS * 86400000;
  const closed = history.filter((a) => a.id !== alarm.id && a.state === 'resolved' && Date.parse(a.openedAt) >= since && Date.parse(a.openedAt) < Date.parse(alarm.openedAt));
  const here = closed.filter((a) => a.stationId === alarm.stationId);
  const same = here.filter((a) => a.causeId === alarm.causeId);
  const lineSame = closed.filter((a) => a.causeId === alarm.causeId);

  const byCause = new Map();
  for (const a of here) {
    const r = byCause.get(a.causeId) || { causeId: a.causeId, label: label(a.causeId), stops: 0, minutes: 0 };
    r.stops += 1;
    r.minutes = Math.round((r.minutes + (a.minutes || 0)) * 10) / 10;
    byCause.set(a.causeId, r);
  }
  const topHere = [...byCause.values()].sort((x, y) => y.stops - x.stops || y.minutes - x.minutes).slice(0, 3);

  const shifts = new Map();
  for (const a of same) { const s = shiftOf(a.openedAt, tzOffsetMinutes).shift; shifts.set(s, (shifts.get(s) || 0) + 1); }
  const [peakShift, peakStops] = [...shifts.entries()].sort((x, y) => y[1] - x[1])[0] || [];
  const shiftPeak = same.length >= 3 && peakStops / same.length >= 0.5 ? { shift: peakShift, stops: peakStops } : null;
  const answer = (list) => median(list.filter((a) => a.ackedAt).map((a) => (Date.parse(a.ackedAt) - Date.parse(a.openedAt)) / 60000));
  const lastSame = same.reduce((m, a) => (!m || a.openedAt > m.openedAt ? a : m), null);

  const sameCause = {
    stops: same.length,
    minutes: Math.round(same.reduce((n, a) => n + (a.minutes || 0), 0) * 10) / 10,
    medianMinutes: median(same.map((a) => a.minutes || 0)),
    medianAnswerMinutes: answer(same),
    escalated: same.filter((a) => a.level > 0).length,
    lastAt: lastSame?.openedAt || null,
    shiftPeak,
    lineStops: lineSame.length,
    lineMedianMinutes: median(lineSame.map((a) => a.minutes || 0)),
  };

  // The probable cause: for a generic cause, the station's most frequent specific cause; otherwise the one picked,
  // qualified by how often it recurs here.
  const specificTop = topHere.find((t) => !isGenericCause(causes.find((c) => c.id === t.causeId) || { id: t.causeId, label: t.label }));
  const name = station?.name || alarm.stationId;
  let likely;
  if (isGenericCause(cause) && specificTop) {
    const share = Math.round((specificTop.stops / here.length) * 100);
    likely = { causeId: specificTop.causeId, label: specificTop.label, text: `Probably ${specificTop.label}: ${share}% of the stops at ${name} in ${ADVICE_DAYS} days (${plural(specificTop.stops, 'stop')}, ${Math.round(specificTop.minutes)} min).` };
  } else if (same.length >= 3) {
    const top = topHere[0]?.causeId === cause.id;
    likely = { causeId: cause.id, label: cause.label, recurring: true, text: `Recurring: ${cause.label} stopped ${name} ${same.length} times in ${ADVICE_DAYS} days${shiftPeak ? `, ${shiftPeak.stops} of them in shift ${shiftPeak.shift}` : ''}${top ? ', its top cause' : ''}. Fix this stop, then look for the root cause.` };
  } else if (same.length) {
    likely = { causeId: cause.id, label: cause.label, text: `${cause.label} stopped ${name} ${plural(same.length, 'time')} in ${ADVICE_DAYS} days (last ${daysAgo(lastSame.openedAt, now)}).` };
  } else if (topHere.length) {
    likely = { causeId: cause.id, label: cause.label, text: `First ${cause.label} at ${name} in ${ADVICE_DAYS} days; the usual cause here is ${topHere[0].label} (${plural(topHere[0].stops, 'stop')}).` };
  } else {
    likely = { causeId: cause.id, label: cause.label, text: `No stops at ${name} in the last ${ADVICE_DAYS} days.` };
  }

  const proc = causes.find((c) => c.id === likely.causeId)?.procedure || cause.procedure;
  const typical = sameCause.medianMinutes ?? sameCause.lineMedianMinutes;
  const basis = sameCause.medianMinutes != null ? `${plural(same.length, 'similar stop')} here` : sameCause.lineMedianMinutes != null ? `${plural(lineSame.length, 'similar stop')} on the line` : null;
  return {
    days: ADVICE_DAYS,
    stationStops: here.length,
    topHere,
    sameCause,
    likely,
    firstStep: firstStepOf(proc) || 'Call the team leader to the station and describe what stopped.',
    expect: typical != null ? `Usually back in ${Math.round(typical)} min${sameCause.medianAnswerMinutes != null ? `, help answers in ${Math.max(1, Math.round(sameCause.medianAnswerMinutes))} min` : ''} (median of ${basis}).` : null,
  };
}

/** Plain-text block for the Jira work item description. */
export function adviceText(a) {
  return [`From the history: ${a.likely.text}`, `First step: ${a.firstStep}`, a.expect].filter(Boolean).join('\n');
}
