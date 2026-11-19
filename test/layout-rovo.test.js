// Layout editor (admin), advice from the history and the Rovo actions that use them (suggest-next-step, take-stop).
import { describe, it, expect, beforeEach } from 'vitest';
import * as svc from '../src/forge/service.js';
import { adviseStop, firstStepOf, isGenericCause, adviceText } from '../src/core/advice.js';
import { causeId, nextId, cleanName } from '../src/core/layout.js';
import { fakeDeps } from './fakes/memory.js';

async function setup(opts) {
  const d = fakeDeps(opts);
  await svc.createSampleFactory(d);
  await svc.saveSettings(d, { projectKey: 'OPS' });
  d.realtime.published.length = 0;
  return d;
}
const edit = (d, op) => svc.editLayout(d, op);

describe('layout rules', () => {
  it('ids and names', () => {
    expect(nextId('L', ['L1', 'L2'])).toBe('L3');
    expect(nextId('L1-S', ['L1-S1', 'L1-S3'])).toBe('L1-S2');
    expect(causeId('IT / Scanner', [])).toBe('it-scanner');
    expect(causeId('Safety', ['safety'])).toBe('safety-2');
    expect(cleanName('  Press\n 3 ', 'station')).toBe('Press 3');
    expect(() => cleanName('   ', 'station')).toThrow(/name/);
    expect(() => cleanName('x'.repeat(61), 'station')).toThrow(/too long/);
  });
});

describe('layout editor', () => {
  let d;
  beforeEach(async () => { d = await setup(); });

  it('adds, renames and removes a line with its stations; screens reload', async () => {
    let l = await edit(d, { kind: 'line', action: 'add', name: 'Line 3 - Paint' });
    const line = l.lines.find((x) => x.name === 'Line 3 - Paint');
    expect(line.id).toBe('L3');
    l = await edit(d, { kind: 'station', action: 'add', lineId: 'L3', name: 'Primer booth' });
    expect(l.lines.find((x) => x.id === 'L3').stations).toEqual([{ id: 'L3-S1', lineId: 'L3', name: 'Primer booth', position: 1 }]);
    expect(d.realtime.published.at(-1).payload.type).toBe('reset');
    l = await edit(d, { kind: 'line', action: 'rename', id: 'L3', name: 'Line 3 - Paint shop' });
    expect(l.lines.find((x) => x.id === 'L3').name).toBe('Line 3 - Paint shop');
    // the new station works on the floor right away
    const r = await svc.openAlarm(d, { stationId: 'L3-S1', causeId: 'quality-issue' }, 'u1');
    expect(r.alarm).toMatchObject({ stationId: 'L3-S1', lineId: 'L3', issueKey: 'OPS-1' });
    await expect(edit(d, { kind: 'line', action: 'remove', id: 'L3' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await svc.resolveAlarm(d, { alarmId: r.alarm.id }, 'u1');
    l = await edit(d, { kind: 'line', action: 'remove', id: 'L3' });
    expect(l.lines.map((x) => x.id)).toEqual(['L1', 'L2']);
    expect(await d.repo.getStation('L3-S1')).toBeNull();
    expect((await svc.getBoard(d)).stations.some((s) => s.lineId === 'L3')).toBe(false);
  });

  it('renames and removes a station; refuses while it is stopped', async () => {
    await edit(d, { kind: 'station', action: 'rename', id: 'L1-S3', name: 'Press 2 (800 t)' });
    expect((await svc.getStation(d, { stationId: 'L1-S3' })).station.name).toBe('Press 2 (800 t)');
    const r = await svc.openAlarm(d, { stationId: 'L1-S3', causeId: 'machine-fault' }, 'u1');
    await expect(edit(d, { kind: 'station', action: 'remove', id: 'L1-S3' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await svc.cancelAlarm(d, { alarmId: r.alarm.id }, 'u1');
    const l = await edit(d, { kind: 'station', action: 'remove', id: 'L1-S3' });
    expect(l.lines[0].stations.map((s) => s.id)).not.toContain('L1-S3');
  });

  it('validates names, duplicates and limits', async () => {
    await expect(edit(d, { kind: 'station', action: 'add', lineId: 'L1', name: 'press 1' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(edit(d, { kind: 'station', action: 'add', lineId: 'L1', name: '' })).rejects.toMatchObject({ code: 'BAD_INPUT' });
    await expect(edit(d, { kind: 'station', action: 'add', lineId: 'L9', name: 'X' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await edit(d, { kind: 'station', action: 'add', lineId: 'L1', name: 'Seventh' });
    await edit(d, { kind: 'station', action: 'add', lineId: 'L1', name: 'Eighth' });
    await expect(edit(d, { kind: 'station', action: 'add', lineId: 'L1', name: 'Ninth' })).rejects.toMatchObject({ code: 'LIMIT' });
    await expect(edit(d, { kind: 'cause', action: 'add', name: 'Ninth cause' })).rejects.toMatchObject({ code: 'LIMIT' }); // sample has 8
    await expect(edit(d, { kind: 'bogus', action: 'add' })).rejects.toMatchObject({ code: 'BAD_INPUT' });
    await expect(edit(d, { kind: 'station', action: 'rename', id: "x'; DROP", name: 'a' })).rejects.toMatchObject({ code: 'BAD_INPUT' });
  });

  it('a removed cause leaves the tablets but keeps its label in the history; adding it back restores it', async () => {
    const before = (await svc.getStats(d, { days: 30 })).pareto.find((x) => x.causeId === 'machine-fault');
    let l = await edit(d, { kind: 'cause', action: 'remove', id: 'machine-fault' });
    expect(l.causes.map((c) => c.id)).not.toContain('machine-fault');
    expect((await svc.getStation(d, { stationId: 'L1-S1' })).causes.map((c) => c.id)).not.toContain('machine-fault');
    expect((await svc.getStats(d, { days: 30 })).pareto.find((x) => x.causeId === 'machine-fault')).toEqual(before);
    await expect(svc.openAlarm(d, { stationId: 'L1-S1', causeId: 'machine-fault' }, 'u1')).resolves.toBeTruthy(); // stale tablet: still accepted
    l = await edit(d, { kind: 'cause', action: 'add', name: 'Machine fault', procedure: 'Press the machine stop. Call maintenance.' });
    expect(l.causes.find((c) => c.id === 'machine-fault')).toMatchObject({ label: 'Machine fault', procedure: 'Press the machine stop. Call maintenance.' });
  });

  it('a new cause gets an id, a color and its procedure; an unused cause is deleted for good', async () => {
    await edit(d, { kind: 'cause', action: 'remove', id: 'other' });
    let l = await edit(d, { kind: 'cause', action: 'add', name: 'Paint defect', procedure: 'Tag the body. Call the paint lead.' });
    const c = l.causes.find((x) => x.label === 'Paint defect');
    expect(c).toMatchObject({ id: 'paint-defect', procedure: 'Tag the body. Call the paint lead.' });
    expect(c.color).toMatch(/^#[0-9A-F]{6}$/i);
    l = await edit(d, { kind: 'cause', action: 'rename', id: 'paint-defect', name: 'Paint / finish defect' });
    expect(l.causes.find((x) => x.id === 'paint-defect').procedure).toBe('Tag the body. Call the paint lead.');
    await edit(d, { kind: 'cause', action: 'remove', id: 'paint-defect' });
    expect(d.repo._s.causes.has('paint-defect')).toBe(false);
  });

  it('user stations survive a rebuild of the sample factory', async () => {
    await edit(d, { kind: 'station', action: 'add', lineId: 'L2', name: 'Rework bay' });
    await svc.createSampleFactory(d);
    expect((await svc.getLayout(d)).lines.find((l) => l.id === 'L2').stations.map((s) => s.name)).toContain('Rework bay');
  });
});

describe('advice from the history', () => {
  const causes = [
    { id: 'machine-fault', label: 'Machine fault', procedure: 'Press the machine stop, read the HMI code. Call maintenance.' },
    { id: 'other', label: 'Other', procedure: null },
    { id: 'material-missing', label: 'Material missing', procedure: 'Call the line feeder on channel 2. Check the kanban.' },
  ];
  const now = '2026-11-18T10:00:00.000Z';
  const stop = (i, causeId, openedAt, minutes, extra = {}) => ({ id: `h${i}`, stationId: 'L1-S3', lineId: 'L1', causeId, state: 'resolved', level: 0, openedAt, ackedAt: new Date(Date.parse(openedAt) + 120000).toISOString(), minutes, ...extra });
  const history = [
    stop(1, 'machine-fault', '2026-11-02T15:00:00.000Z', 20),
    stop(2, 'machine-fault', '2026-11-09T16:00:00.000Z', 30, { level: 1 }),
    stop(3, 'machine-fault', '2026-11-16T17:00:00.000Z', 24),
    stop(4, 'material-missing', '2026-11-10T08:00:00.000Z', 9),
    stop(5, 'machine-fault', '2026-09-01T08:00:00.000Z', 99), // older than 30 days
    { ...stop(6, 'machine-fault', '2026-11-17T08:00:00.000Z', 5), stationId: 'L1-S1' }, // another station, same line
  ];
  const station = { id: 'L1-S3', name: 'Press 2' };
  const alarm = (causeId) => ({ id: 'now', stationId: 'L1-S3', lineId: 'L1', causeId, state: 'open', openedAt: '2026-11-18T09:55:00.000Z' });

  it('a recurring cause: count, shift peak, median duration and answer time, first step', () => {
    const a = adviseStop({ alarm: alarm('machine-fault'), history, causes, station, now });
    expect(a.sameCause).toMatchObject({ stops: 3, medianMinutes: 24, medianAnswerMinutes: 2, escalated: 1, shiftPeak: { shift: 'B', stops: 3 }, lineStops: 4 });
    expect(a.likely).toMatchObject({ causeId: 'machine-fault', recurring: true });
    expect(a.likely.text).toBe('Recurring: Machine fault stopped Press 2 3 times in 30 days, 3 of them in shift B, its top cause. Fix this stop, then look for the root cause.');
    expect(a.firstStep).toBe('Press the machine stop, read the HMI code.');
    expect(a.expect).toBe('Usually back in 24 min, help answers in 2 min (median of 3 similar stops here).');
    expect(adviceText(a)).toMatch(/^From the history: Recurring.*\nFirst step: Press the machine stop/);
  });
  it('a generic cause gets the station\'s most frequent specific cause as the probable one', () => {
    const a = adviseStop({ alarm: alarm('other'), history, causes, station, now });
    expect(a.likely).toMatchObject({ causeId: 'machine-fault', label: 'Machine fault' });
    expect(a.likely.text).toBe('Probably Machine fault: 75% of the stops at Press 2 in 30 days (3 stops, 74 min).');
    expect(a.firstStep).toBe('Press the machine stop, read the HMI code.');
  });
  it('a first-time cause and an empty history', () => {
    expect(adviseStop({ alarm: alarm('material-missing'), history: history.filter((h) => h.causeId !== 'material-missing'), causes, station, now }).likely.text)
      .toBe('First Material missing at Press 2 in 30 days; the usual cause here is Machine fault (3 stops).');
    const empty = adviseStop({ alarm: alarm('other'), history: [], causes, station, now });
    expect(empty.likely.text).toBe('No stops at Press 2 in the last 30 days.');
    expect(empty.firstStep).toMatch(/team leader/);
    expect(empty.expect).toBeNull();
  });
  it('helpers', () => {
    expect(firstStepOf('Stop. Make the area safe.')).toBe('Stop.');
    expect(firstStepOf(null)).toBeNull();
    expect(isGenericCause({ id: 'operator-help', label: 'Operator help' })).toBe(true);
    expect(isGenericCause({ id: 'safety', label: 'Safety' })).toBe(false);
  });
});

describe('advice on the stop', () => {
  let d;
  beforeEach(async () => { d = await setup(); });

  it('goes into the work item description and the work item panel, from the sample history', async () => {
    const r = await svc.openAlarm(d, { stationId: 'L1-S3', causeId: 'machine-fault' }, 'u1');
    const desc = d.jira.issues.get(r.alarm.issueKey).description;
    expect(desc).toMatch(/From the history: .*Press 2/);
    expect(desc).toMatch(/First step: Press the machine stop, read the HMI alarm code, apply lockout-tagout before opening guards\./);
    const ctx = await svc.getIssueContext(d, { issueKey: r.alarm.issueKey });
    expect(ctx.advice.sameCause.stops).toBeGreaterThan(0);
    expect(ctx.advice.likely.causeId).toBe('machine-fault');
  });
});

describe('Rovo: take-stop and suggest-next-step', () => {
  let d;
  beforeEach(async () => { d = await setup(); });

  it('takes the only stop as the person asking: amber, comment, Realtime', async () => {
    const r = await svc.openAlarm(d, { stationId: 'L1-S3', causeId: 'material-missing' }, 'op');
    const t = await svc.takeStop(d, {}, null);
    expect(t).toMatchObject({ done: true, station: 'Press 2', workItem: r.alarm.issueKey });
    expect(t.firstStep).toMatch(/line feeder/);
    expect(await d.repo.getAlarm(r.alarm.id)).toMatchObject({ state: 'acknowledged', ackedBy: 'u-rovo' });
    expect(d.jira.comments.at(-1).text).toMatch(/acknowledged/);
    expect(d.realtime.published.at(-1).payload).toMatchObject({ state: 'acknowledged' });
    // twice: no second change
    const again = await svc.takeStop(d, { workItem: r.alarm.issueKey }, null);
    expect(again).toMatchObject({ done: false });
    expect(again.message).toMatch(/already taken by you/);
  });
  it('refuses when Jira says the user cannot edit the work item', async () => {
    const r = await svc.openAlarm(d, { stationId: 'L1-S3', causeId: 'material-missing' }, 'op');
    d.jira.canEdit = false;
    await expect(svc.takeStop(d, { stationId: 'Press 2' }, null)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await d.repo.getAlarm(r.alarm.id)).state).toBe('open');
  });
  it('uses the function principal when Jira cannot say who it is, and refuses with nobody', async () => {
    await svc.openAlarm(d, { stationId: 'L1-S3', causeId: 'material-missing' }, 'op');
    d.jira.me = null;
    await expect(svc.takeStop(d, { stationId: 'L1-S3' }, null)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(svc.takeStop(d, { stationId: 'L1-S3' }, 'acct-7')).resolves.toMatchObject({ done: true });
  });
  it('needs a station when several are stopped; says so when nothing is', async () => {
    await expect(svc.takeStop(d, {}, null)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await svc.openAlarm(d, { stationId: 'L1-S3', causeId: 'material-missing' }, 'op');
    await svc.openAlarm(d, { stationId: 'L2-S1', causeId: 'safety' }, 'op');
    await expect(svc.takeStop(d, {}, null)).rejects.toThrow(/2 stations are stopped/);
    expect(await svc.takeStop(d, { stationId: 'Coil feed' }, null)).toMatchObject({ done: false, message: 'Coil feed is not stopped right now: nothing to take.' });
    await expect(svc.takeStop(d, { workItem: 'nope' }, null)).rejects.toMatchObject({ code: 'BAD_INPUT' });
  });
});
