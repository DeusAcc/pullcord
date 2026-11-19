import { describe, it, expect, beforeEach } from 'vitest';
import * as svc from '../src/forge/service.js';
import { fakeDeps } from './fakes/memory.js';

async function setup(opts) {
  const d = fakeDeps(opts);
  await svc.createSampleFactory(d);
  await svc.saveSettings(d, { projectKey: 'OPS' });
  d.realtime.published.length = 0;
  return d;
}
const open = (d, stationId = 'L1-S3', causeId = 'material-missing') => svc.openAlarm(d, { stationId, causeId }, 'u1');

describe('service: open', () => {
  let d;
  beforeEach(async () => { d = await setup(); });

  it('creates the SQL row, the event, the work item with property, the timer and one Realtime event', async () => {
    const r = await open(d);
    expect(r.created).toBe(true);
    expect(r.alarm).toMatchObject({ state: 'open', seq: 1, stationId: 'L1-S3', issueKey: 'OPS-1', issueUrl: 'https://site.example/browse/OPS-1', nextEscalationAt: '2026-11-17T08:01:00.000Z' });
    expect(d.repo._s.alarms.get(r.alarm.id).issueKey).toBe('OPS-1');
    expect(await d.repo.getEvents(r.alarm.id)).toHaveLength(1);
    const issue = d.jira.issues.get('OPS-1');
    expect(issue.summary).toBe('[Pullcord] Press 2 - Material missing');
    expect(issue.property).toMatchObject({ alarmId: r.alarm.id, state: 'open', stationId: 'L1-S3' });
    expect(d.queue.pushed).toEqual([{ body: { kind: 'escalate', alarmId: r.alarm.id }, delay: 60 }]);
    expect(d.realtime.published).toHaveLength(1);
    expect(d.realtime.published[0].payload).toMatchObject({ type: 'alarm', alarmId: r.alarm.id, seq: 1, state: 'open' });
    expect(d.realtime.published[0].channel).toMatch(/^pullcord\.[A-Za-z0-9]+$/);
  });
  it('double tap returns the same alarm with created false and publishes nothing', async () => {
    const a = await open(d);
    const b = await open(d, 'L1-S3', 'machine-fault');
    expect(b.created).toBe(false);
    expect(b.alarm.id).toBe(a.alarm.id);
    expect(d.realtime.published).toHaveLength(1);
    expect(d.jira.issues.size).toBe(1);
  });
  it('rejects unknown station and cause', async () => {
    await expect(open(d, 'L9-S9')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(open(d, 'L1-S3', 'nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(svc.openAlarm(d, { stationId: "x'; DROP", causeId: 'm' })).rejects.toMatchObject({ code: 'BAD_INPUT' });
  });
  it('works without Jira settings (no work item)', async () => {
    const d2 = fakeDeps();
    await svc.createSampleFactory(d2);
    expect((await svc.getSettings(d2)).projectKey).toBeTruthy(); // first run preselects a project
    await svc.saveSettings(d2, { projectKey: null });
    const r = await open(d2);
    expect(r.alarm.issueKey).toBeNull();
    expect(d2.jira.issues.size).toBe(0);
    expect(d2.realtime.published.at(-1).payload.type).toBe('alarm');
  });
  it('a Jira or Realtime failure does not lose the alarm', async () => {
    const d2 = await setup({ failCreate: true, fail: true });
    const r = await open(d2);
    expect(r.created).toBe(true);
    expect(r.alarm.issueKey).toBeNull();
    expect(await d2.repo.getAlarm(r.alarm.id)).toMatchObject({ state: 'open' });
  });
});

describe('service: changes', () => {
  let d;
  let id;
  beforeEach(async () => { d = await setup(); id = (await open(d)).alarm.id; });

  it('ack: amber, property updated, comment, event with seq 2', async () => {
    d.advance(30);
    const r = await svc.ackAlarm(d, { alarmId: id }, 'u2');
    expect(r.alarm).toMatchObject({ state: 'acknowledged', seq: 2, ackedBy: 'u2', nextEscalationAt: null });
    expect(d.jira.issues.get('OPS-1').property.state).toBe('acknowledged');
    expect(d.jira.comments.at(-1).text).toMatch(/acknowledged/);
    expect(d.realtime.published.at(-1).payload).toMatchObject({ seq: 2, state: 'acknowledged' });
  });
  it('double ack is idempotent: no second event, comment or publish', async () => {
    await svc.ackAlarm(d, { alarmId: id });
    const n = d.realtime.published.length;
    const r = await svc.ackAlarm(d, { alarmId: id });
    expect(r.alarm.seq).toBe(2);
    expect(d.realtime.published).toHaveLength(n);
    expect(await d.repo.getEvents(id)).toHaveLength(2);
  });
  it('resolve: minutes in SQL and property, work item moved to done, station free again', async () => {
    d.advance(300);
    const r = await svc.resolveAlarm(d, { alarmId: id, note: 'refilled' }, 'u3');
    expect(r.alarm).toMatchObject({ state: 'resolved', minutes: 5, note: 'refilled' });
    expect(d.jira.issues.get('OPS-1').property).toMatchObject({ state: 'resolved', minutes: 5 });
    expect(d.jira.transitions).toEqual(['OPS-1']);
    expect((await svc.getStation(d, { stationId: 'L1-S3' })).alarm).toBeNull();
    expect((await open(d)).created).toBe(true);
  });
  it('invalid transition is rejected with its code', async () => {
    await svc.resolveAlarm(d, { alarmId: id });
    await expect(svc.ackAlarm(d, { alarmId: id })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  });
  it('unknown alarm', async () => {
    await expect(svc.ackAlarm(d, { alarmId: 'a-missing' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('lost race on the event seq retries on fresh state', async () => {
    const orig = d.repo.appendEvent.bind(d.repo);
    let first = true;
    d.repo.appendEvent = async (e) => {
      if (first) { first = false; await d.repo.updateAlarm({ ...(await d.repo.getAlarm(id)), level: 1, seq: 2 }, 1); await orig({ ...e, action: 'escalate', level: 1 }); }
      return orig(e);
    };
    const r = await svc.ackAlarm(d, { alarmId: id });
    expect(r.alarm).toMatchObject({ state: 'acknowledged', seq: 3, level: 1 });
  });
});

describe('service: escalation', () => {
  let d;
  let id;
  beforeEach(async () => { d = await setup(); id = (await open(d)).alarm.id; d.queue.pushed.length = 0; });

  it('consumer before the threshold changes nothing and re-enqueues', async () => {
    d.advance(30);
    const r = await svc.escalateAlarm(d, id);
    expect(r).toMatchObject({ changed: false, level: 0, next: 30 });
    expect(d.queue.pushed).toHaveLength(1);
  });
  it('consumer after 60 s raises to level 1, comments, publishes, schedules the next', async () => {
    d.advance(61);
    const r = await svc.escalateAlarm(d, id);
    expect(r).toMatchObject({ changed: true, level: 1, next: 239 });
    expect(d.jira.comments.at(-1).text).toMatch(/level 1/);
    expect(d.jira.issues.get('OPS-1').property.level).toBe(1);
    expect(d.realtime.published.at(-1).payload).toMatchObject({ seq: 2, level: 1, state: 'open' });
  });
  it('acknowledged alarms stop escalating and are not re-enqueued', async () => {
    await svc.ackAlarm(d, { alarmId: id });
    d.advance(1000);
    expect(await svc.escalateAlarm(d, id)).toMatchObject({ changed: false, next: null });
    expect(d.queue.pushed).toHaveLength(0);
  });
  it('sweep escalates only overdue open alarms', async () => {
    const other = (await open(d, 'L2-S1')).alarm.id;
    await svc.ackAlarm(d, { alarmId: other });
    d.advance(400);
    const r = await svc.sweep(d);
    expect(r.map((x) => x.id)).toEqual([id]);
    expect((await d.repo.getAlarm(id)).level).toBe(2);
    expect(await svc.sweep(d)).toEqual([]);
  });
  it('consumer and sweep together escalate once', async () => {
    d.advance(70);
    await svc.escalateAlarm(d, id);
    await svc.escalateAlarm(d, id);
    expect((await d.repo.getEvents(id)).filter((e) => e.action === 'escalate')).toHaveLength(1);
  });
});

describe('service: reads', () => {
  let d;
  beforeEach(async () => { d = await setup(); });

  it('bootstrap gives layout, settings and a subscribe token on the secret channel', async () => {
    const b = await svc.bootstrap(d);
    expect(b).toMatchObject({ configured: true, settings: { projectKey: 'OPS' } });
    expect(b.stations).toHaveLength(12);
    expect(b.causes).toHaveLength(8);
    expect(b.realtime.channel).toBe(await svc.channel(d));
    expect(b.realtime.token).toBe('tok');
  });
  it('channel secret is stable', async () => {
    expect(await svc.channel(d)).toBe(await svc.channel(d));
  });
  it('board puts the active alarm on its station and counts today', async () => {
    const a = (await open(d)).alarm;
    const b = await svc.getBoard(d);
    expect(b.stations.find((s) => s.id === 'L1-S3').alarm.id).toBe(a.id);
    expect(b.stations.filter((s) => s.alarm)).toHaveLength(1);
    expect(b.openAlarms.map((x) => x.id)).toEqual([a.id]);
    expect(b.today.stops).toBeGreaterThanOrEqual(1);
    expect((await svc.getBoard(d, { lineId: 'L2' })).stations.every((s) => s.lineId === 'L2')).toBe(true);
  });
  it('station view has line, causes and the last 5 closed stops', async () => {
    const s = await svc.getStation(d, { stationId: 'L1-S1' });
    expect(s.line.id).toBe('L1');
    expect(s.causes).toHaveLength(8);
    expect(s.recent.length).toBeLessThanOrEqual(5);
    expect(s.recent.every((a) => a.stationId === 'L1-S1' && a.state !== 'open')).toBe(true);
  });
  it('alarm view returns its events', async () => {
    const a = (await open(d)).alarm;
    await svc.ackAlarm(d, { alarmId: a.id });
    const r = await svc.getAlarm(d, { alarmId: a.id });
    expect(r.events.map((e) => e.action)).toEqual(['open', 'ack']);
  });
  it('stats: pareto and shifts over the sample history', async () => {
    const s = await svc.getStats(d, { days: 21 });
    expect(s.pareto.length).toBeGreaterThan(3);
    expect(s.pareto.at(-1).cumulative).toBe(100);
    expect(s.byShift.length).toBeGreaterThan(10);
  });
  it('sample factory is repeatable, keeps open stops and clears closed test stops of its stations', async () => {
    const t = (await open(d, 'L1-S1')).alarm;
    d.advance(30);
    await svc.resolveAlarm(d, { alarmId: t.id }, 'u1');
    const a = (await open(d)).alarm;
    const r = await svc.createSampleFactory(d);
    expect(r).toMatchObject({ lines: 2, stations: 12, causes: 8 });
    expect(await d.repo.getAlarm(a.id)).not.toBeNull();
    expect(await d.repo.getAlarm(t.id)).toBeNull();
    expect(d.realtime.published.at(-1).payload.type).toBe('reset');
  });
  it('settings validate and publish a reset', async () => {
    await expect(svc.saveSettings(d, { escalationSeconds: [5] })).rejects.toMatchObject({ code: 'BAD_INPUT' });
    const s = await svc.saveSettings(d, { escalationSeconds: [60, 120] });
    expect(s).toMatchObject({ projectKey: 'OPS', escalationSeconds: [60, 120] });
  });
});

describe('service: sample factory procedures and work item context', () => {
  it('publishes one Confluence page per cause with a procedure and stores the page id', async () => {
    const d = fakeDeps();
    const r = await svc.createSampleFactory(d);
    expect(r.procedures).toBe(6);
    expect((await d.repo.getCause('material-missing')).confluencePageId).toMatch(/^\d+$/);
    expect((await d.repo.getCause('other')).confluencePageId).toBeNull();
  });

  it('keeps the text procedures when Confluence is missing', async () => {
    const d = fakeDeps({ fail: false });
    d.confluence = { async publishProcedures() { throw new Error('no confluence'); } };
    const r = await svc.createSampleFactory(d);
    expect(r.procedures).toBe(0);
    expect((await d.repo.getCause('material-missing')).procedure).toMatch(/line feeder/);
  });

  it('returns state, procedure, station history, other stops on the line and people for a work item', async () => {
    const d = await setup();
    await open(d, 'L1-S1', 'machine-fault');
    const r = await open(d);
    const c = await svc.getIssueContext(d, { issueKey: r.alarm.issueKey });
    expect(c.alarm).toMatchObject({ id: r.alarm.id, state: 'open' });
    expect(c.station.name).toBe('Press 2');
    expect(c.procedure.text).toMatch(/line feeder/);
    expect(c.procedure.url).toMatch(/^https:\/\/site\.example\/wiki\/pages\/viewpage\.action\?pageId=\d+$/);
    expect(c.lineActive.map((a) => a.stationName)).toEqual(['Coil feed']);
    expect(c.recent.length).toBeLessThanOrEqual(5);
    expect(c.people[0].displayName).toBe('Dana Lead');
  });

  it('once the stop is closed, the station history starts with it', async () => {
    const d = await setup();
    const r = await open(d);
    expect((await svc.getIssueContext(d, { issueKey: r.alarm.issueKey })).recent.some((a) => a.id === r.alarm.id)).toBe(false);
    d.advance(100);
    await svc.resolveAlarm(d, { alarmId: r.alarm.id }, 'u1');
    const c = await svc.getIssueContext(d, { issueKey: r.alarm.issueKey });
    expect(c.recent[0]).toMatchObject({ id: r.alarm.id, state: 'resolved', resolvedAt: '2026-11-17T08:01:40.000Z' });
  });

  it('answers alarm: null for a work item that is not a Pullcord stop, and rejects bad keys', async () => {
    const d = await setup();
    expect((await svc.getIssueContext(d, { issueKey: 'OPS-999' })).alarm).toBeNull();
    await expect(svc.getIssueContext(d, { issueKey: 'nope' })).rejects.toThrow(/work item/);
  });
});

describe('service: just resolved on the board', () => {
  it('lists a stop for one minute after it closes, with opened and resolved times from SQL', async () => {
    const d = await setup();
    expect((await svc.getBoard(d)).justResolved).toEqual([]);
    const r = await open(d);
    d.advance(100);
    await svc.resolveAlarm(d, { alarmId: r.alarm.id }, 'u1');
    expect((await svc.getBoard(d)).justResolved).toEqual([{ id: r.alarm.id, stationId: 'L1-S3', lineId: 'L1', causeId: 'material-missing', level: 0, openedAt: r.alarm.openedAt, ackedAt: null, ackedBy: null, resolvedAt: '2026-11-17T08:01:40.000Z' }]);
    d.advance(61);
    expect((await svc.getBoard(d)).justResolved).toEqual([]);
  });
});

describe('service: shift minutes on the board', () => {
  it('counts only closed stops of the current shift, so a stop is never counted twice', async () => {
    const d = await setup({ now: '2026-11-17T10:00:00.000Z' });
    const before = (await svc.getBoard(d)).shift;
    expect(before).toMatchObject({ id: 'A', start: '2026-11-17T06:00:00.000Z' });
    const r = await open(d);
    d.advance(90);
    expect((await svc.getBoard(d)).shift.closedMinutes).toBe(before.closedMinutes);
    await svc.resolveAlarm(d, { alarmId: r.alarm.id }, 'u1');
    expect((await svc.getBoard(d)).shift.closedMinutes).toBeCloseTo(before.closedMinutes + 1.5, 1);
  });
  it('starts from the sample shift so far and counts only the part of a stop inside the shift', async () => {
    const d = await setup({ now: '2026-11-17T10:00:00.000Z' });
    const s = (await svc.getBoard(d)).shift;
    expect(s.closedStops).toBeGreaterThanOrEqual(2);
    expect(s.closedMinutes).toBeGreaterThan(5);
    expect(s.closedMinutes).toBeLessThan(150);
    // a stop opened 10 minutes before the shift and closed 5 minutes into it adds 5 minutes, not 15
    const d2 = await setup({ now: '2026-11-17T13:50:00.000Z' });
    const r = await open(d2, 'L2-S6');
    d2.advance(15 * 60);
    const before = (await svc.getBoard(d2)).shift;
    expect(before).toMatchObject({ id: 'B', closedMinutes: 0 });
    await svc.resolveAlarm(d2, { alarmId: r.alarm.id }, 'u1');
    expect((await svc.getBoard(d2)).shift.closedMinutes).toBeCloseTo(5, 1);
  });
});
