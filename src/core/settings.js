// Settings and input validation (pure).

import { CoreError } from './alarm.js';
import { normaliseThresholds } from './escalation.js';

export const DEFAULT_SETTINGS = { projectKey: null, issueTypeName: 'Task', escalationSeconds: [60, 300, 900], timezone: 'UTC', tzOffsetMinutes: 0 };

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Accepts a station/line/cause/alarm id or throws BAD_INPUT. */
export function requireId(v, what) {
  if (typeof v !== 'string' || !ID.test(v)) throw new CoreError(`Missing or invalid ${what}.`);
  return v;
}

/** Merges a partial settings update into the current settings, validating every field. */
export function mergeSettings(current, patch = {}) {
  const s = { ...DEFAULT_SETTINGS, ...(current || {}) };
  if (patch.projectKey !== undefined) {
    if (patch.projectKey !== null && !/^[A-Z][A-Z0-9_]{1,19}$/.test(String(patch.projectKey))) throw new CoreError('Choose a Jira project.');
    s.projectKey = patch.projectKey;
  }
  if (patch.issueTypeName !== undefined) {
    const t = String(patch.issueTypeName || '').trim();
    if (!t || t.length > 60) throw new CoreError('Choose a work type.');
    s.issueTypeName = t;
  }
  if (patch.escalationSeconds !== undefined) s.escalationSeconds = normaliseThresholds(patch.escalationSeconds);
  if (patch.tzOffsetMinutes !== undefined) {
    const o = Number(patch.tzOffsetMinutes);
    if (!Number.isInteger(o) || o < -720 || o > 840) throw new CoreError('Invalid timezone offset.');
    s.tzOffsetMinutes = o;
  }
  if (patch.timezone !== undefined) s.timezone = String(patch.timezone).slice(0, 64);
  return s;
}

export const isConfigured = (s) => Boolean(s?.projectKey);

/** Jira issue property value for an alarm (indexed by jira:entityProperty). */
export function issueProperty(alarm) {
  return {
    alarmId: alarm.id,
    stationId: alarm.stationId,
    lineId: alarm.lineId,
    causeId: alarm.causeId,
    state: alarm.state,
    level: alarm.level,
    openedAt: alarm.openedAt,
    ackedAt: alarm.ackedAt,
    resolvedAt: alarm.resolvedAt,
    minutes: alarm.minutes,
  };
}

/** Realtime event published at each state change: a hint, the client re-reads on a seq gap. */
export function realtimeEvent(alarm, at) {
  return { type: 'alarm', alarmId: alarm.id, seq: alarm.seq, state: alarm.state, level: alarm.level, stationId: alarm.stationId, lineId: alarm.lineId, at: new Date(at).toISOString() };
}

/** What a subscriber should do with an event, given the last seq it knows for that alarm (undefined = unknown). */
export function applyEvent(lastSeq, event) {
  if (lastSeq === undefined) return 'refetch';
  if (event.seq <= lastSeq) return 'ignore';
  if (event.seq === lastSeq + 1) return 'apply';
  return 'refetch';
}

/** Issue summary for an alarm. */
export function issueSummary(station, cause) {
  return `[Pullcord] ${station?.name || station?.id || 'Station'} - ${cause?.label || cause?.id || 'Stop'}`.slice(0, 250);
}
