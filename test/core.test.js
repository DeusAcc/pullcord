import { describe, it, expect } from 'vitest';
import { openAlarm, transition, isActive, downtimeMinutes, CoreError } from '../src/core/alarm.js';
import { dueLevel, nextEscalationAt, escalate, queueDelaySeconds, normaliseThresholds, escalationComment } from '../src/core/escalation.js';
import { shiftOf, shiftWindow, elapsedSeconds, formatClock, overlapMinutes } from '../src/core/shift.js';
import { pareto, byShift, totalsSince, meanTimes } from '../src/core/stats.js';
import { sampleFactory, rng } from '../src/core/sample.js';
import { mergeSettings, requireId, issueProperty, realtimeEvent, applyEvent, isConfigured, issueSummary } from '../src/core/settings.js';
import { isCallablePerson } from '../src/core/people.js';

const station = { id: 'L1-S3', lineId: 'L1', name: 'Press 2' };
const T0 = '2026-11-17T08:00:00.000Z';
const plus = (s) => new Date(Date.parse(T0) + s * 1000).toISOString();
const fresh = () => openAlarm({ id: 'a-1', station, causeId: 'material-missing', at: T0, actor: 'u1' }).alarm;
const TH = [60, 300, 900];

describe('alarm states', () => {
  it('opens red at level 0 with seq 1 and an open event', () => {
    const { alarm, event } = openAlarm({ id: 'a-1', station, causeId: 'material-missing', at: T0, actor: 'u1' });
    expect(alarm).toMatchObject({ state: 'open', level: 0, seq: 1, lineId: 'L1', openedAt: T0, openedBy: 'u1', minutes: null });
    expect(event).toMatchObject({ seq: 1, action: 'open', fromState: null, toState: 'open' });
  });
  it('rejects open without station or cause', () => {
    expect(() => openAlarm({ id: 'a', station: null, causeId: 'x', at: T0 })).toThrow(CoreError);
    expect(() => openAlarm({ id: 'a', station, causeId: '', at: T0 })).toThrow(/cause/);
    expect(() => openAlarm({ station, causeId: 'x', at: T0 })).toThrow(/id/);
  });
  it('acknowledges: amber, seq+1, ackedAt and ackedBy', () => {
    const r = transition(fresh(), 'ack', { at: plus(30), actor: 'u2' });
    expect(r.changed).toBe(true);
    expect(r.alarm).toMatchObject({ state: 'acknowledged', seq: 2, ackedAt: plus(30), ackedBy: 'u2' });
    expect(r.event).toMatchObject({ seq: 2, action: 'ack', fromState: 'open', toState: 'acknowledged' });
  });
  it('double ack is idempotent', () => {
    const a = transition(fresh(), 'ack', { at: plus(30) }).alarm;
    const r = transition(a, 'ack', { at: plus(31) });
    expect(r).toEqual({ alarm: a, event: null, changed: false });
  });
  it('resolves from acknowledged with downtime minutes', () => {
    const a = transition(fresh(), 'ack', { at: plus(30) }).alarm;
    const r = transition(a, 'resolve', { at: plus(390), actor: 'u3', note: 'fed' });
    expect(r.alarm).toMatchObject({ state: 'resolved', seq: 3, minutes: 6.5, resolvedBy: 'u3', note: 'fed' });
  });
  it('resolves directly from open', () => {
    expect(transition(fresh(), 'resolve', { at: plus(60) }).alarm).toMatchObject({ state: 'resolved', seq: 2, minutes: 1 });
  });
  it('double resolve is idempotent', () => {
    const a = transition(fresh(), 'resolve', { at: plus(60) }).alarm;
    expect(transition(a, 'resolve', { at: plus(70) }).changed).toBe(false);
  });
  it('rejects ack of a resolved alarm', () => {
    const a = transition(fresh(), 'resolve', { at: plus(60) }).alarm;
    expect(() => transition(a, 'ack', { at: plus(70) })).toThrow(expect.objectContaining({ code: 'INVALID_TRANSITION' }));
  });
  it('rejects resolve of a cancelled alarm', () => {
    const a = transition(fresh(), 'cancel', { at: plus(10) }).alarm;
    expect(a.state).toBe('cancelled');
    expect(() => transition(a, 'resolve', { at: plus(70) })).toThrow(/cancelled/);
  });
  it('rejects cancel of a resolved alarm', () => {
    const a = transition(fresh(), 'resolve', { at: plus(60) }).alarm;
    expect(() => transition(a, 'cancel', { at: plus(70) })).toThrow(expect.objectContaining({ code: 'INVALID_TRANSITION' }));
  });
  it('rejects unknown actions and times before opening', () => {
    expect(() => transition(fresh(), 'reopen', { at: plus(1) })).toThrow(/Unknown action/);
    expect(() => transition(fresh(), 'ack', { at: plus(-5) })).toThrow(/before/);
  });
  it('does not mutate the input alarm', () => {
    const a = fresh();
    transition(a, 'ack', { at: plus(5) });
    expect(a.state).toBe('open');
  });
  it('isActive only for open and acknowledged', () => {
    expect(isActive(fresh())).toBe(true);
    expect(isActive({ state: 'acknowledged' })).toBe(true);
    expect(isActive({ state: 'resolved' })).toBe(false);
    expect(isActive(null)).toBe(false);
  });
  it('downtime is never negative', () => {
    expect(downtimeMinutes(plus(60), T0)).toBe(0);
    expect(downtimeMinutes(T0, plus(90))).toBe(1.5);
  });
});

describe('escalation', () => {
  it('due level counts thresholds passed', () => {
    const a = fresh();
    expect(dueLevel(a, plus(59), TH)).toBe(0);
    expect(dueLevel(a, plus(60), TH)).toBe(1);
    expect(dueLevel(a, plus(301), TH)).toBe(2);
    expect(dueLevel(a, plus(5000), TH)).toBe(3);
  });
  it('acknowledged alarms do not escalate', () => {
    const a = transition(fresh(), 'ack', { at: plus(10) }).alarm;
    expect(escalate(a, plus(5000), TH).changed).toBe(false);
  });
  it('escalate raises level with one event and seq+1', () => {
    const r = escalate(fresh(), plus(61), TH);
    expect(r.alarm).toMatchObject({ level: 1, seq: 2, state: 'open' });
    expect(r.event).toMatchObject({ action: 'escalate', level: 1, seq: 2 });
  });
  it('a late check jumps several levels in one event', () => {
    const r = escalate(fresh(), plus(1000), TH);
    expect(r.alarm.level).toBe(3);
    expect(r.alarm.seq).toBe(2);
  });
  it('escalate is idempotent at the same time', () => {
    const a = escalate(fresh(), plus(61), TH).alarm;
    expect(escalate(a, plus(62), TH).changed).toBe(false);
  });
  it('level never goes down', () => {
    expect(dueLevel({ ...fresh(), level: 2 }, plus(10), TH)).toBe(2);
  });
  it('next escalation time follows the current level', () => {
    expect(nextEscalationAt(fresh(), TH)).toBe(plus(60));
    expect(nextEscalationAt({ ...fresh(), level: 2 }, TH)).toBe(plus(900));
    expect(nextEscalationAt({ ...fresh(), level: 3 }, TH)).toBeNull();
    expect(nextEscalationAt({ ...fresh(), state: 'acknowledged' }, TH)).toBeNull();
  });
  it('queue delay is capped at 900 s and at least 1 s', () => {
    expect(queueDelaySeconds(fresh(), TH, T0)).toBe(60);
    expect(queueDelaySeconds(fresh(), [3600], T0)).toBe(900);
    expect(queueDelaySeconds(fresh(), TH, plus(120))).toBe(1);
    expect(queueDelaySeconds({ ...fresh(), state: 'resolved' }, TH, T0)).toBeNull();
  });
  it('thresholds are validated', () => {
    expect(normaliseThresholds(undefined)).toEqual([60, 300, 900]);
    expect(normaliseThresholds(['30', 90])).toEqual([30, 90]);
    expect(() => normaliseThresholds([60, 60])).toThrow(/increase/);
    expect(() => normaliseThresholds([5])).toThrow(/between/);
    expect(() => normaliseThresholds([])).toThrow(/1 to 5/);
  });
  it('comment names level, station, cause and who is called', () => {
    const t = escalationComment({ level: 2 }, { stationName: 'Press 2', causeLabel: 'Material missing', thresholds: TH });
    expect(t).toMatch(/level 2/);
    expect(t).toMatch(/Press 2/);
    expect(t).toMatch(/5 min/);
    expect(t).toMatch(/production manager/);
  });
});

describe('clocks and shifts', () => {
  it('maps hours to shifts A, B, C', () => {
    expect(shiftOf('2026-11-17T06:00:00Z')).toEqual({ date: '2026-11-17', shift: 'A' });
    expect(shiftOf('2026-11-17T13:59:59Z').shift).toBe('A');
    expect(shiftOf('2026-11-17T14:00:00Z').shift).toBe('B');
    expect(shiftOf('2026-11-17T22:00:00Z')).toEqual({ date: '2026-11-17', shift: 'C' });
  });
  it('night shift after midnight belongs to the previous day', () => {
    expect(shiftOf('2026-11-18T03:00:00Z')).toEqual({ date: '2026-11-17', shift: 'C' });
    expect(shiftOf('2026-01-01T02:00:00Z')).toEqual({ date: '2025-12-31', shift: 'C' });
  });
  it('applies the plant offset', () => {
    expect(shiftOf('2026-11-17T05:30:00Z', 60)).toEqual({ date: '2026-11-17', shift: 'A' });
    expect(shiftOf('2026-11-17T05:30:00Z', 0).shift).toBe('C');
  });
  it('shift window in UTC', () => {
    expect(shiftWindow('2026-11-18T03:00:00Z')).toMatchObject({ shift: 'C', start: '2026-11-17T22:00:00.000Z', end: '2026-11-18T06:00:00.000Z' });
    expect(shiftWindow('2026-11-17T10:00:00Z', 60)).toMatchObject({ shift: 'A', start: '2026-11-17T05:00:00.000Z', end: '2026-11-17T13:00:00.000Z' });
  });
  it('elapsed seconds never negative', () => {
    expect(elapsedSeconds(T0, plus(75.9))).toBe(75);
    expect(elapsedSeconds(plus(10), T0)).toBe(0);
  });
  it('formats clocks', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(75)).toBe('1:15');
    expect(formatClock(3725)).toBe('1:02:05');
    expect(formatClock(-3)).toBe('0:00');
  });
  it('overlap splits a stop across a shift boundary', () => {
    const a = { openedAt: '2026-11-17T13:50:00Z', resolvedAt: '2026-11-17T14:20:00Z' };
    expect(overlapMinutes(a, '2026-11-17T06:00:00Z', '2026-11-17T14:00:00Z')).toBe(10);
    expect(overlapMinutes(a, '2026-11-17T14:00:00Z', '2026-11-17T22:00:00Z')).toBe(20);
    expect(overlapMinutes({ openedAt: T0 }, T0, plus(3600), plus(120))).toBe(2);
  });
});

describe('stats', () => {
  const causes = [{ id: 'm', label: 'Material' }, { id: 'q', label: 'Quality' }];
  const alarms = [
    { causeId: 'm', state: 'resolved', openedAt: '2026-11-17T08:00:00Z', resolvedAt: '2026-11-17T08:10:00Z', minutes: 10 },
    { causeId: 'm', state: 'resolved', openedAt: '2026-11-17T15:00:00Z', resolvedAt: '2026-11-17T15:05:00Z', minutes: 5 },
    { causeId: 'q', state: 'resolved', openedAt: '2026-11-17T23:00:00Z', resolvedAt: '2026-11-17T23:30:00Z', minutes: 30, ackedAt: '2026-11-17T23:02:00Z' },
    { causeId: 'q', state: 'cancelled', openedAt: '2026-11-17T09:00:00Z', resolvedAt: '2026-11-17T09:01:00Z', minutes: 1 },
  ];
  it('pareto sorts by minutes with cumulative share and labels', () => {
    const p = pareto(alarms, causes, '2026-11-18T00:00:00Z');
    expect(p.map((r) => r.causeId)).toEqual(['q', 'm']);
    expect(p[0]).toMatchObject({ label: 'Quality', stops: 1, minutes: 30, cumulative: 66.7 });
    expect(p[1].cumulative).toBe(100);
  });
  it('pareto excludes cancelled stops and counts open ones until now', () => {
    const p = pareto([...alarms, { causeId: 'x', state: 'open', openedAt: '2026-11-18T00:00:00Z', minutes: null }], causes, '2026-11-18T01:00:00Z');
    expect(p[0]).toMatchObject({ causeId: 'x', minutes: 60, label: 'x' });
    expect(p.reduce((s, r) => s + r.stops, 0)).toBe(4);
  });
  it('pareto of nothing is empty', () => {
    expect(pareto([], causes, T0)).toEqual([]);
  });
  it('by shift groups by opening shift', () => {
    expect(byShift(alarms, T0)).toEqual([
      { date: '2026-11-17', shift: 'A', stops: 1, minutes: 10 },
      { date: '2026-11-17', shift: 'B', stops: 1, minutes: 5 },
      { date: '2026-11-17', shift: 'C', stops: 1, minutes: 30 },
    ]);
  });
  it('totals since a time', () => {
    expect(totalsSince(alarms, '2026-11-17T14:00:00Z', T0)).toEqual({ stops: 2, minutes: 35 });
  });
  it('mean times to ack and resolve', () => {
    expect(meanTimes(alarms)).toEqual({ toAck: 2, toResolve: 15 });
    expect(meanTimes([])).toEqual({ toAck: null, toResolve: null });
  });
});

describe('sample factory', () => {
  const now = '2026-11-17T12:00:00.000Z';
  const f = sampleFactory({ now });
  it('has 2 lines, 12 stations, 8 causes, 6 procedures', () => {
    expect(f.lines).toHaveLength(2);
    expect(f.stations).toHaveLength(12);
    expect(f.causes).toHaveLength(8);
    expect(f.causes.filter((c) => c.procedure)).toHaveLength(6);
  });
  it('has about 350 closed stops over 3 weeks (~6 per shift)', () => {
    expect(f.alarms.length).toBeGreaterThanOrEqual(300);
    expect(f.alarms.length).toBeLessThanOrEqual(400);
    expect(f.alarms.every((a) => ['resolved', 'cancelled'].includes(a.state))).toBe(true);
    const first = Date.parse(f.alarms[0].openedAt);
    expect(Date.parse(now) - first).toBeLessThanOrEqual(21 * 86400000 + 8 * 3600000);
    expect(Date.parse(now) - Date.parse(f.alarms.at(-1).openedAt)).toBeLessThan(2 * 86400000);
  });
  it('is deterministic for the same seed and now', () => {
    expect(sampleFactory({ now })).toEqual(f);
    expect(sampleFactory({ now, seed: 7 }).alarms[0]).not.toEqual(f.alarms[0]);
  });
  it('never overlaps stops on one station and ends before now', () => {
    const by = new Map();
    for (const a of f.alarms) {
      const prev = by.get(a.stationId);
      if (prev) expect(Date.parse(a.openedAt)).toBeGreaterThanOrEqual(Date.parse(prev.resolvedAt));
      by.set(a.stationId, a);
      expect(Date.parse(a.resolvedAt)).toBeLessThan(Date.parse(now));
      expect(Date.parse(a.ackedAt)).toBeLessThanOrEqual(Date.parse(a.resolvedAt));
    }
  });
  it('the running shift already has a few closed stops, the last one ending minutes before now', () => {
    // 12:00 UTC -> shift A since 06:00: 6 hours at ~0.75 stops per hour
    const inShift = f.alarms.filter((a) => a.openedAt >= '2026-11-17T06:00:00.000Z');
    expect(inShift.length).toBeGreaterThanOrEqual(3);
    expect(inShift.length).toBeLessThanOrEqual(6);
    const lastEnd = Math.max(...inShift.map((a) => Date.parse(a.resolvedAt)));
    expect(Date.parse(now) - lastEnd).toBeGreaterThanOrEqual(4 * 60000);
    expect(Date.parse(now) - lastEnd).toBeLessThan(3 * 3600000);
    // nothing from the history crosses into the shift
    expect(f.alarms.filter((a) => a.openedAt < '2026-11-17T06:00:00.000Z').every((a) => a.resolvedAt <= '2026-11-17T06:00:00.000Z')).toBe(true);
    // early in a shift there is nothing yet
    expect(sampleFactory({ now: '2026-11-17T06:10:00.000Z' }).alarms.every((a) => a.openedAt < '2026-11-17T06:00:00.000Z')).toBe(true);
  });
  it('durations vary (seconds, not whole minutes) and a station rarely repeats a cause', () => {
    const secs = f.alarms.map((a) => (Date.parse(a.resolvedAt) - Date.parse(a.openedAt)) / 1000);
    expect(secs.filter((x) => x % 60 !== 0).length).toBeGreaterThan(secs.length * 0.9);
    expect(new Set(secs.map((x) => Math.round(x / 60))).size).toBeGreaterThan(30);
    let repeats = 0;
    const last = new Map();
    for (const a of f.alarms) { if (last.get(a.stationId) === a.causeId) repeats += 1; last.set(a.stationId, a.causeId); }
    expect(repeats).toBeLessThan(f.alarms.length * 0.03);
  });
  it('every stop references a known station and cause, ids unique', () => {
    const st = new Set(f.stations.map((s) => s.id));
    const cs = new Set(f.causes.map((c) => c.id));
    expect(f.alarms.every((a) => st.has(a.stationId) && cs.has(a.causeId) && a.lineId === a.stationId.split('-')[0])).toBe(true);
    expect(new Set(f.alarms.map((a) => a.id)).size).toBe(f.alarms.length);
  });
  it('gives a Pareto where material missing or machine fault leads', () => {
    expect(['material-missing', 'machine-fault']).toContain(pareto(f.alarms, f.causes, now)[0].causeId);
  });
  it('prng is in [0,1) and repeatable', () => {
    const a = rng(1);
    const b = rng(1);
    for (let i = 0; i < 50; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x >= 0 && x < 1).toBe(true);
    }
  });
});

describe('settings, property and realtime event', () => {
  it('defaults are unconfigured', () => {
    const s = mergeSettings(null);
    expect(isConfigured(s)).toBe(false);
    expect(s.escalationSeconds).toEqual([60, 300, 900]);
  });
  it('merges a valid patch', () => {
    const s = mergeSettings(null, { projectKey: 'OPS', issueTypeName: ' Bug ', escalationSeconds: [30, 120] });
    expect(s).toMatchObject({ projectKey: 'OPS', issueTypeName: 'Bug', escalationSeconds: [30, 120] });
    expect(isConfigured(s)).toBe(true);
  });
  it('rejects bad project keys, types and offsets', () => {
    expect(() => mergeSettings(null, { projectKey: 'ops' })).toThrow(/project/);
    expect(() => mergeSettings(null, { issueTypeName: '' })).toThrow(/work type/);
    expect(() => mergeSettings(null, { tzOffsetMinutes: 2000 })).toThrow(/offset/);
  });
  it('requireId accepts station ids and rejects junk', () => {
    expect(requireId('L1-S3', 'station')).toBe('L1-S3');
    expect(() => requireId('L1 S3; DROP', 'station')).toThrow(/station/);
    expect(() => requireId(undefined, 'alarm')).toThrow(/alarm/);
  });
  it('issue property has the indexed fields', () => {
    expect(issueProperty({ ...fresh(), extra: 1 })).toEqual({ alarmId: 'a-1', stationId: 'L1-S3', lineId: 'L1', causeId: 'material-missing', state: 'open', level: 0, openedAt: T0, ackedAt: null, resolvedAt: null, minutes: null });
  });
  it('realtime event carries alarmId and seq', () => {
    expect(realtimeEvent(fresh(), T0)).toEqual({ type: 'alarm', alarmId: 'a-1', seq: 1, state: 'open', level: 0, stationId: 'L1-S3', lineId: 'L1', at: T0 });
  });
  it('subscriber applies next seq, ignores old, refetches on gaps and unknown alarms', () => {
    expect(applyEvent(1, { seq: 2 })).toBe('apply');
    expect(applyEvent(2, { seq: 2 })).toBe('ignore');
    expect(applyEvent(2, { seq: 4 })).toBe('refetch');
    expect(applyEvent(undefined, { seq: 1 })).toBe('refetch');
  });
  it('issue summary', () => {
    expect(issueSummary(station, { label: 'Material missing' })).toBe('[Pullcord] Press 2 - Material missing');
  });
});

describe('people to call', () => {
  const u = (displayName, extra = {}) => ({ accountType: 'atlassian', active: true, displayName, ...extra });
  it('keeps real people and drops bots, integration and test accounts', () => {
    expect(['Alexix Capurro', 'Ryan Lee', 'Max Taylor', 'Abbott Tester'].map((n) => isCallablePerson(u(n)))).toEqual([true, true, true, true]);
    for (const n of ['OneAtlassian Bitbucket0', 'OneAtlassian Bitbucket', 'Jira bot', 'deploy-bot', 'Automation for Jira', 'Slack integration', 'test user 2', 'Opsgenie'])
      expect(isCallablePerson(u(n)), n).toBe(false);
    expect(isCallablePerson(u('Ryan Lee', { active: false }))).toBe(false);
    expect(isCallablePerson(u('Ryan Lee', { accountType: 'app' }))).toBe(false);
  });
});
