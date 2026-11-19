// Stations as Jira Assets objects: first sync, edits in the app (push), edits in Assets (pull), fallback without Assets.
import { describe, it, expect } from 'vitest';
import * as svc from '../src/forge/service.js';
import { planSync } from '../src/core/assets.js';
import { fakeDeps } from './fakes/memory.js';

async function setup(assets = {}) {
  const d = fakeDeps({ assets });
  await svc.createSampleFactory(d);
  await svc.saveSettings(d, { projectKey: 'OPS' });
  d.realtime.published.length = 0;
  return d;
}
const sqlNames = async (d, lineId) => (await d.repo.listStations(lineId)).map((s) => s.name);

describe('Jira Assets: stations as objects', () => {
  it('the sample factory becomes 2 line objects and 12 station objects, linked to their line', async () => {
    const d = await setup();
    const objs = [...d.assets.objects.values()];
    expect(objs.filter((o) => o.type === 'line')).toHaveLength(2);
    const st = objs.filter((o) => o.type === 'station');
    expect(st).toHaveLength(12);
    const press2 = d.assets.byId('L1-S3');
    expect(press2).toMatchObject({ name: 'Press 2', position: 3, lineObjectId: d.assets.byId('L1').objectId });
    const layout = await svc.getLayout(d);
    expect(layout.assets).toMatchObject({ available: true, schemaKey: 'PULLCORD', lines: 2, stations: 12 });
    expect(layout.lines[0].stations[2].asset.key).toBe(press2.key);
  });

  it('add, rename and remove in the app reach Assets', async () => {
    const d = await setup();
    await svc.editLayout(d, { kind: 'station', action: 'add', lineId: 'L2', name: 'Rework bay' });
    expect(d.assets.byId('L2-S7')).toMatchObject({ name: 'Rework bay', position: 7, lineObjectId: d.assets.byId('L2').objectId });
    await svc.editLayout(d, { kind: 'station', action: 'rename', id: 'L1-S1', name: 'Coil feeder' });
    expect(d.assets.byId('L1-S1').name).toBe('Coil feeder');
    await svc.editLayout(d, { kind: 'station', action: 'remove', id: 'L2-S7' });
    expect(d.assets.byId('L2-S7')).toBeUndefined();
    await svc.editLayout(d, { kind: 'line', action: 'add', name: 'Line 3 - Paint' });
    expect(d.assets.byId('L3').name).toBe('Line 3 - Paint');
    await svc.editLayout(d, { kind: 'line', action: 'remove', id: 'L3' });
    expect(d.assets.byId('L3')).toBeUndefined();
  });

  it('edits made in Assets reach the board: rename, move, new object, deleted object', async () => {
    const d = await setup();
    d.assets.edit('L1-S2', { name: 'Press 1 (800 t)' });
    d.assets.edit('L1-S6', { position: 0 });
    const newId = d.assets.add('station', { name: 'Laser cutter', lineObjectId: d.assets.byId('L1').objectId, position: 7 });
    d.assets.objects.delete(d.assets.byId('L2-S6').objectId);
    const r = await svc.syncAssets(d, 'pull');
    expect(r).toMatchObject({ available: true, changed: 4 });
    expect(await sqlNames(d, 'L1')).toEqual(['Inspection', 'Coil feed', 'Press 1 (800 t)', 'Press 2', 'Welding cell', 'Hemming', 'Laser cutter']);
    expect(d.assets.objects.get(newId).id).toBe('L1-S7'); // id written back to the object
    expect(await sqlNames(d, 'L2')).not.toContain('End of line test');
    expect(d.realtime.published.at(-1).payload.type).toBe('reset');
    expect((await svc.syncAssets(d, 'pull')).changed).toBe(0); // stable
  });

  it('a station deleted in Assets while it is stopped is put back, the stop goes on', async () => {
    const d = await setup();
    const { alarm } = await svc.openAlarm(d, { stationId: 'L1-S3', causeId: 'machine-fault' }, 'op1');
    d.assets.objects.delete(d.assets.byId('L1-S3').objectId);
    const r = await svc.syncAssets(d, 'pull');
    expect(r.skipped[0]).toMatch(/Press 2: a stop is in progress/);
    expect(await d.repo.getStation('L1-S3')).toBeTruthy();
    expect(d.assets.byId('L1-S3')).toBeTruthy();
    expect((await svc.getAlarm(d, { alarmId: alarm.id })).alarm.state).toBe('open');
  });

  it('a station without a line in Assets is reported, not imported', async () => {
    const d = await setup();
    d.assets.add('station', { name: 'Orphan', lineObjectId: null });
    const r = await svc.syncAssets(d, 'pull');
    expect(r.skipped).toEqual(['Orphan: pick a production line for this station in Assets']);
    expect((await d.repo.listStations()).some((s) => s.name === 'Orphan')).toBe(false);
  });

  it('respects the board limits on pull', async () => {
    const d = await setup();
    const l1 = d.assets.byId('L1').objectId;
    d.assets.add('station', { name: 'Extra 1', lineObjectId: l1 });
    d.assets.add('station', { name: 'Extra 2', lineObjectId: l1 });
    d.assets.add('station', { name: 'Extra 3', lineObjectId: l1 });
    const r = await svc.syncAssets(d, 'pull');
    expect((await d.repo.listStations('L1')).length).toBe(8);
    expect(r.skipped).toEqual(['Extra 3: a line shows up to 8 stations']);
  });

  it('no Assets on the site: the layout stays in Forge SQL and editing works', async () => {
    const d = await setup({ available: false });
    expect(d.assets.objects.size).toBe(0);
    await svc.editLayout(d, { kind: 'station', action: 'rename', id: 'L1-S1', name: 'Coil feeder' });
    expect(await sqlNames(d, 'L1')).toContain('Coil feeder');
    expect((await svc.getLayout(d)).assets).toMatchObject({ available: false, checked: true });
  });

  it('Assets down: the edit is saved, the error is shown, the next sync catches up', async () => {
    const d = await setup();
    d.assets.objects.clear();
    const healthy = d.assets;
    d.assets = { ...healthy, async list() { throw Object.assign(new Error('down'), { status: 503 }); } };
    await svc.editLayout(d, { kind: 'station', action: 'rename', id: 'L1-S1', name: 'Coil feeder' });
    expect(await sqlNames(d, 'L1')).toContain('Coil feeder');
    expect((await svc.getLayout(d)).assets.error).toMatch(/did not answer/);
    d.assets = healthy;
    await svc.syncAssets(d, 'pull'); // all objects gone (known) -> but SQL is right: rows removed in Assets go
    expect((await svc.getLayout(d)).assets.error).toBeNull();
  });

  it('without the assets adapter nothing changes (unit tests, older installs)', async () => {
    const d = fakeDeps();
    expect(await svc.syncAssets(d)).toEqual({ available: false });
    await svc.createSampleFactory(d);
    expect((await svc.getLayout(d)).assets).toEqual({ available: false, checked: false });
  });

  it('planSync push never deletes objects it has never seen', () => {
    const plan = planSync({
      mode: 'push',
      sql: { lines: [{ id: 'L1', name: 'Line 1' }], stations: [] },
      assets: { lines: [{ objectId: '1', id: 'L1', name: 'Line 1' }, { objectId: '2', id: 'L9', name: 'Typed by hand' }], stations: [] },
      known: { lines: { L1: {} }, stations: {} },
    });
    expect(plan.assets).toEqual([]);
  });
});
