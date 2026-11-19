// Escalation (pure). An open alarm that nobody acknowledges climbs one level each time it passes a threshold
// (seconds since opening). Acknowledged, resolved and cancelled alarms never escalate.

import { CoreError } from './alarm.js';

export const DEFAULT_ESCALATION_SECONDS = [60, 300, 900];
export const MAX_QUEUE_DELAY_SECONDS = 900; // @forge/events limit on delayInSeconds

/** Validates and normalises the thresholds: 1-5 strictly increasing integers between 10 s and 24 h. */
export function normaliseThresholds(list) {
  if (list == null) return [...DEFAULT_ESCALATION_SECONDS];
  if (!Array.isArray(list) || list.length < 1 || list.length > 5) throw new CoreError('Escalation needs 1 to 5 steps.');
  const out = list.map((x) => Number(x));
  out.forEach((x, i) => {
    if (!Number.isInteger(x) || x < 10 || x > 86400) throw new CoreError('Each escalation step must be a whole number of seconds between 10 and 86400.');
    if (i > 0 && x <= out[i - 1]) throw new CoreError('Escalation steps must increase.');
  });
  return out;
}

/** Level an alarm should be at, given how long it has been open. */
export function dueLevel(alarm, now, thresholds) {
  if (!alarm || alarm.state !== 'open') return alarm?.level ?? 0;
  const secs = (Date.parse(now) - Date.parse(alarm.openedAt)) / 1000;
  let level = 0;
  for (const t of thresholds) if (secs >= t) level += 1;
  return Math.max(level, alarm.level || 0);
}

/** When the next threshold is crossed (ISO), or null if the alarm is not open or already at the top. */
export function nextEscalationAt(alarm, thresholds) {
  if (!alarm || alarm.state !== 'open') return null;
  const t = thresholds[alarm.level || 0];
  return t == null ? null : new Date(Date.parse(alarm.openedAt) + t * 1000).toISOString();
}

/** Seconds to wait (capped at the queue limit, at least 1) before checking again; null when nothing is pending. */
export function queueDelaySeconds(alarm, thresholds, now) {
  const next = nextEscalationAt(alarm, thresholds);
  if (!next) return null;
  const secs = Math.ceil((Date.parse(next) - Date.parse(now)) / 1000);
  return Math.min(Math.max(secs, 1), MAX_QUEUE_DELAY_SECONDS);
}

/**
 * Raises the alarm to its due level. Returns { alarm, event, changed }. One event per call even if several
 * thresholds passed (the event carries the final level), so a late consumer does not flood the board.
 */
export function escalate(alarm, now, thresholds) {
  const level = dueLevel(alarm, now, thresholds);
  if (alarm.state !== 'open' || level <= (alarm.level || 0)) return { alarm, event: null, changed: false };
  const at = new Date(now).toISOString();
  const next = { ...alarm, level, seq: alarm.seq + 1 };
  const event = { alarmId: alarm.id, seq: next.seq, action: 'escalate', fromState: 'open', toState: 'open', level, at, actor: null, note: null };
  return { alarm: next, event, changed: true };
}

/** Human text for the Jira comment posted at each level. */
export function escalationComment(alarm, { stationName, causeLabel, thresholds }) {
  const mins = Math.round((thresholds[alarm.level - 1] || 0) / 60);
  const who = ['team leader', 'shift supervisor', 'production manager', 'plant manager'][alarm.level] || 'plant manager';
  return `Pullcord escalation level ${alarm.level}: ${stationName} stopped for "${causeLabel}" with nobody acknowledging for ${mins || '<1'} min. Calling the ${who}.`;
}
