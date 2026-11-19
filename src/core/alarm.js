// Alarm state machine (pure). An alarm is a line stop raised from a station: open (red) -> acknowledged (amber)
// -> resolved (green), or cancelled. Every change produces one append-only event with seq = previous seq + 1.
// Repeating the same action on the same state is a no-op (double tap on a tablet), not an error.

export class CoreError extends Error {
  constructor(message, code = 'BAD_INPUT') {
    super(message);
    this.code = code;
  }
}

export const STATES = ['open', 'acknowledged', 'resolved', 'cancelled'];
export const ACTIVE_STATES = ['open', 'acknowledged'];
export const isActive = (a) => Boolean(a) && ACTIVE_STATES.includes(a.state);

// action -> { from: allowed source states, to: target state, same: state(s) where the action is an idempotent no-op }
export const TRANSITIONS = {
  ack: { from: ['open'], to: 'acknowledged', same: ['acknowledged'] },
  resolve: { from: ['open', 'acknowledged'], to: 'resolved', same: ['resolved'] },
  cancel: { from: ['open', 'acknowledged'], to: 'cancelled', same: ['cancelled'] },
};

const iso = (t) => new Date(t).toISOString();
const round1 = (x) => Math.round(x * 10) / 10;

/** Downtime minutes between two instants, one decimal. */
export function downtimeMinutes(openedAt, closedAt) {
  const ms = Date.parse(closedAt) - Date.parse(openedAt);
  return ms > 0 ? round1(ms / 60000) : 0;
}

/** Builds a new open alarm plus its first event. */
export function openAlarm({ id, station, causeId, at, actor = null, note = null }) {
  if (!id) throw new CoreError('Alarm id is required.');
  if (!station?.id || !station?.lineId) throw new CoreError('Unknown station.', 'NOT_FOUND');
  if (!causeId) throw new CoreError('Choose a cause.');
  const openedAt = iso(at);
  const alarm = {
    id,
    stationId: station.id,
    lineId: station.lineId,
    causeId,
    state: 'open',
    level: 0,
    seq: 1,
    openedAt,
    ackedAt: null,
    resolvedAt: null,
    openedBy: actor,
    ackedBy: null,
    resolvedBy: null,
    note: note ? String(note).slice(0, 500) : null,
    minutes: null,
    issueKey: null,
  };
  const event = { alarmId: id, seq: 1, action: 'open', fromState: null, toState: 'open', level: 0, at: openedAt, actor, note: alarm.note };
  return { alarm, event };
}

/**
 * Applies `action` to `alarm`. Returns { alarm, event, changed }. `changed: false` (and `event: null`) when the
 * action was already applied. Throws CoreError('INVALID_TRANSITION') for anything else.
 */
export function transition(alarm, action, { at, actor = null, note = null } = {}) {
  const t = TRANSITIONS[action];
  if (!t) throw new CoreError(`Unknown action "${action}".`);
  if (!alarm || !STATES.includes(alarm.state)) throw new CoreError('Unknown alarm.', 'NOT_FOUND');
  if (t.same.includes(alarm.state)) return { alarm, event: null, changed: false };
  if (!t.from.includes(alarm.state)) throw new CoreError(`Cannot ${action} an alarm that is ${alarm.state}.`, 'INVALID_TRANSITION');
  const when = iso(at);
  if (Date.parse(when) < Date.parse(alarm.openedAt)) throw new CoreError('Time is before the alarm was opened.');
  const next = { ...alarm, state: t.to, seq: alarm.seq + 1 };
  if (action === 'ack') Object.assign(next, { ackedAt: when, ackedBy: actor });
  if (action === 'resolve' || action === 'cancel') {
    Object.assign(next, { resolvedAt: when, resolvedBy: actor, minutes: downtimeMinutes(alarm.openedAt, when) });
    if (note) next.note = String(note).slice(0, 500);
  }
  const event = { alarmId: alarm.id, seq: next.seq, action, fromState: alarm.state, toState: t.to, level: next.level, at: when, actor, note: note ? String(note).slice(0, 500) : null };
  return { alarm: next, event, changed: true };
}
