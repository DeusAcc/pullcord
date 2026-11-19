// Sample factory (pure, fixed seed): 2 lines, 12 stations, 8 causes, 6 procedures and ~3 weeks of closed stops
// (plus the stops already closed in the shift that is running),
// so an empty site becomes a populated board in one click. Same seed + same `now` -> identical output.

import { downtimeMinutes } from './alarm.js';
import { shiftWindow } from './shift.js';

/** Small deterministic PRNG (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const SAMPLE_LINES = [
  { id: 'L1', name: 'Line 1 - Body assembly' },
  { id: 'L2', name: 'Line 2 - Final assembly' },
];

const STATION_NAMES = {
  L1: ['Coil feed', 'Press 1', 'Press 2', 'Welding cell', 'Hemming', 'Inspection'],
  L2: ['Kitting', 'Wiring', 'Torque station', 'Glazing', 'Fluids fill', 'End of line test'],
};

// weight = relative frequency, mean = mean minutes of a stop for that cause
export const SAMPLE_CAUSES = [
  { id: 'material-missing', label: 'Material missing', color: '#E2483D', weight: 9, mean: 11, procedure: 'Call the line feeder on channel 2. Check the kanban card and the supermarket slot. If the part is not in the supermarket, escalate to logistics and record the part number.' },
  { id: 'machine-fault', label: 'Machine fault', color: '#F18D13', weight: 7, mean: 24, procedure: 'Press the machine stop, read the HMI alarm code, apply lockout-tagout before opening guards. Call maintenance with the alarm code.' },
  { id: 'quality-issue', label: 'Quality issue', color: '#8F7EE7', weight: 6, mean: 15, procedure: 'Quarantine the last 5 parts with a red tag. Compare against the boundary sample. Call quality; do not restart until the first part is approved.' },
  { id: 'tool-change', label: 'Tool change', color: '#357DE8', weight: 4, mean: 18, procedure: 'Follow the SMED sheet at the station. Pre-stage the next tool before stopping. Verify torque and first part after the change.' },
  { id: 'safety', label: 'Safety', color: '#C9372C', weight: 1, mean: 9, procedure: 'Stop. Make the area safe and call the team leader. Injuries go to first aid and the incident form before the line restarts.' },
  { id: 'operator-help', label: 'Operator help', color: '#22A06B', weight: 5, mean: 6, procedure: 'The team leader comes to the station. Explain the step that blocks you; the team leader decides whether to stop the line.' },
  { id: 'it-system', label: 'IT / scanner', color: '#6A9A23', weight: 2, mean: 13, procedure: null },
  { id: 'other', label: 'Other', color: '#8590A2', weight: 2, mean: 10, procedure: null },
];

/** Picks an item according to `weight`. */
function weighted(items, r) {
  const total = items.reduce((s, x) => s + x.weight, 0);
  let x = r() * total;
  for (const it of items) {
    x -= it.weight;
    if (x < 0) return it;
  }
  return items[items.length - 1];
}

/**
 * Builds the sample factory. Alarms are all closed (resolved, a few cancelled), never overlapping on the same
 * station, and consistent with the shift that is running at `now`: `days` of history up to the start of the
 * current shift, then a few stops already closed in the current shift (so "Lost this shift" starts from a
 * believable number), the last one ending a few minutes before `now` (the live demo starts on a calm board).
 * Durations have seconds and vary by cause; a station never gets the same cause twice in a row.
 */
export function sampleFactory({ now, seed = 42, days = 21, stopsPerDay = 18, tzOffsetMinutes = 0 } = {}) {
  const r = rng(seed);
  const lines = SAMPLE_LINES.map((l) => ({ ...l }));
  const stations = lines.flatMap((l) => STATION_NAMES[l.id].map((name, i) => ({ id: `${l.id}-S${i + 1}`, lineId: l.id, name, position: i + 1 })));
  const causes = SAMPLE_CAUSES.map(({ weight, mean, ...c }) => ({ ...c, confluencePageId: null }));
  const nowMs = Date.parse(now);
  const shiftStart = Date.parse(shiftWindow(now, tzOffsetMinutes).start);
  const liveEnd = nowMs - 4 * 60000;
  const start = shiftStart - days * 86400000;
  const busyUntil = new Map();
  const lastCause = new Map();
  const alarms = [];
  let n = 0;

  const pickCause = (stationId) => {
    let c = weighted(SAMPLE_CAUSES, r);
    for (let i = 0; i < 3 && c.id === lastCause.get(stationId); i++) c = weighted(SAMPLE_CAUSES, r);
    return c;
  };
  const durationMs = (cause) => Math.max(60, Math.round(cause.mean * 60 * (0.35 + r() * 1.5))) * 1000;
  const push = (station, cause, at, ms) => {
    const closeAt = at + ms;
    busyUntil.set(station.id, closeAt);
    lastCause.set(station.id, cause.id);
    const ackAfter = Math.min(ms - 30000, Math.round((0.3 + r() * 2.6) * 60000));
    const cancelled = r() < 0.04;
    n += 1;
    const openedAt = new Date(at).toISOString();
    const resolvedAt = new Date(closeAt).toISOString();
    alarms.push({
      id: `demo-${String(n).padStart(4, '0')}`,
      stationId: station.id,
      lineId: station.lineId,
      causeId: cause.id,
      state: cancelled ? 'cancelled' : 'resolved',
      level: ackAfter > 60000 ? 1 : 0,
      seq: ackAfter > 60000 ? 4 : 3,
      openedAt,
      ackedAt: new Date(at + Math.max(15000, ackAfter)).toISOString(),
      resolvedAt,
      openedBy: null,
      ackedBy: null,
      resolvedBy: null,
      note: null,
      minutes: downtimeMinutes(openedAt, resolvedAt),
      issueKey: null,
      isDemo: true,
    });
  };

  // history: candidate start times in chronological order, so the per-station "busy until" check is valid
  const candidates = Array.from({ length: Math.round(days * stopsPerDay * 1.05) }, () => start + Math.floor(r() * (shiftStart - start))).sort((x, y) => x - y);
  for (const at of candidates) {
    if (new Date(at + tzOffsetMinutes * 60000).getUTCDay() === 0) continue; // Sunday: plant closed
    const station = stations[Math.floor(r() * stations.length)];
    const cause = pickCause(station.id);
    const ms = durationMs(cause);
    if (at + ms > shiftStart || (busyUntil.get(station.id) || 0) > at) continue;
    push(station, cause, at, ms);
  }

  // current shift: same rate as the history, at least one stop once the shift has run 20 minutes
  const span = liveEnd - shiftStart;
  const k = span < 20 * 60000 ? 0 : Math.max(1, Math.ceil((span / 3600000) * (stopsPerDay / 24)));
  const slot = span / Math.max(k, 1);
  for (let i = 0; i < k; i++) {
    const slotStart = shiftStart + i * slot;
    const station = stations[Math.floor(r() * stations.length)];
    const cause = pickCause(station.id);
    const ms = Math.min(durationMs(cause), Math.max(60000, slot * 0.7));
    const at = Math.max(slotStart + Math.floor(r() * Math.max(0, slot - ms - 60000)), busyUntil.get(station.id) || 0);
    if (at + ms > liveEnd) continue;
    push(station, cause, at, ms);
  }
  alarms.sort((a, b) => a.openedAt.localeCompare(b.openedAt));
  return { lines, stations, causes, alarms };
}
