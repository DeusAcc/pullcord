// Pullcord entry points: UI resolver (contract in docs/contratto.md), escalation consumer, scheduled safety net,
// development-only webtrigger probe, Rovo action.

import Resolver from '@forge/resolver';
import { sql, migrationRunner } from '@forge/sql';
import { Queue } from '@forge/events';
import { getAppContext } from '@forge/api';
import { randomUUID } from 'node:crypto';
import { createRepository } from './forge/db.js';
import { MIGRATIONS } from './forge/migrations.js';
import { jira, realtime, confluence } from './forge/atlassian.js';
import { assets } from './forge/assets.js';
import * as svc from './forge/service.js';

const exec = (query, params = []) => sql.prepare(query).bindParams(...params).execute();
const queue = new Queue({ key: 'pullcord-escalation' });

for (const [name, ddl] of MIGRATIONS) migrationRunner.enqueue(name, ddl);

// Migrations run once per warm container, before the first query (install, upgrade or cold start).
let migrated;
const ready = () => {
  // On a fresh install several containers migrate at once and one loses the race on a DDL: wait and run again
  // (the DDLs are idempotent), so the first screen does not fail.
  migrated ||= migrationRunner.run()
    .catch(() => new Promise((r) => setTimeout(r, 1500)).then(() => migrationRunner.run()))
    .catch((e) => {
      migrated = undefined;
      throw e;
    });
  return migrated;
};

const deps = () => ({
  repo: createRepository(exec),
  jira,
  confluence,
  assets,
  realtime,
  queue: { push: (body, delayInSeconds) => queue.push({ body, delayInSeconds }) },
  now: () => new Date().toISOString(),
  newId: () => randomUUID().replace(/-/g, '').slice(0, 20),
});

// ---------------- helpers ----------------

const ok = (data) => ({ ok: true, data });
function fail(e) {
  if (e instanceof svc.CoreError) return { ok: false, error: e.message, code: e.code };
  console.error('[pullcord]', e?.stack || e);
  if (e?.status === 401 || e?.status === 403) return { ok: false, error: 'You do not have permission to do this in Jira.', code: 'FORBIDDEN' };
  return { ok: false, error: 'Something went wrong. Try again, or check the app logs.', code: 'INTERNAL' };
}
const handle = (fn) => async (req) => {
  try {
    await ready();
    return ok(await fn(deps(), req.payload || {}, req.context?.accountId || null));
  } catch (e) {
    return fail(e);
  }
};
async function requireAdmin(d) {
  if (!(await d.jira.isAdmin())) throw new svc.CoreError('Only a Jira administrator can change Pullcord settings.', 'FORBIDDEN');
}

// ---------------- UI resolver ----------------

const resolver = new Resolver();
resolver.define('bootstrap', handle((d) => svc.bootstrap(d)));
resolver.define('realtimeToken', handle((d) => svc.realtimeToken(d)));
resolver.define('getBoard', handle((d, p) => svc.getBoard(d, p)));
resolver.define('getStation', handle((d, p) => svc.getStation(d, p)));
resolver.define('getAlarm', handle((d, p) => svc.getAlarm(d, p)));
resolver.define('getStats', handle((d, p) => svc.getStats(d, p)));
resolver.define('getIssueContext', handle((d, p) => svc.getIssueContext(d, p)));
resolver.define('openAlarm', handle((d, p, actor) => svc.openAlarm(d, p, actor)));
resolver.define('ackAlarm', handle((d, p, actor) => svc.ackAlarm(d, p, actor)));
resolver.define('resolveAlarm', handle((d, p, actor) => svc.resolveAlarm(d, p, actor)));
resolver.define('cancelAlarm', handle((d, p, actor) => svc.cancelAlarm(d, p, actor)));
resolver.define(
  'getSettings',
  handle(async (d) => ({ settings: await svc.getSettings(d), projects: await d.jira.listProjects().catch(() => []) })),
);
resolver.define(
  'saveSettings',
  handle(async (d, p) => {
    await requireAdmin(d);
    return { settings: await svc.saveSettings(d, p) };
  }),
);
resolver.define('getLayout', handle(async (d) => ({ ...(await svc.getLayout(d)), canEdit: await d.jira.isAdmin().catch(() => false) })));
resolver.define(
  'editLayout',
  handle(async (d, p) => {
    await requireAdmin(d);
    return svc.editLayout(d, p);
  }),
);
// Pull from Jira Assets (edits made there reach the board). Anyone on the page may trigger it, at most every 15 s;
// "Sync now" (admins) always runs.
resolver.define(
  'syncAssets',
  handle(async (d, p) => {
    const force = Boolean(p.force) && (await d.jira.isAdmin().catch(() => false));
    const meta = await d.repo.getMeta('assets');
    const fresh = meta?.syncedAt && Date.parse(d.now()) - Date.parse(meta.syncedAt) < 15000;
    const r = force || !fresh ? await svc.syncAssetsSafe(d, 'pull') : { skipped: true };
    return { ...r, layout: { ...(await svc.getLayout(d)), canEdit: await d.jira.isAdmin().catch(() => false) } };
  }),
);
resolver.define(
  'createSampleFactory',
  handle(async (d) => {
    await requireAdmin(d);
    return svc.createSampleFactory(d);
  }),
);

export const handler = resolver.getDefinitions();

// ---------------- async ----------------

/** Queue consumer: one escalation check for one alarm. */
export async function escalationConsumer(event) {
  const body = event?.body || event?.payload?.body || event?.payload || {};
  if (body.kind !== 'escalate' || !body.alarmId) return;
  await ready();
  const r = await svc.escalateAlarm(deps(), body.alarmId);
  console.log('[pullcord] escalation check', body.alarmId, JSON.stringify(r));
}

/** Every 5 minutes: migrations (fresh installs) and escalation of anything the queue missed. */
export async function sweep() {
  await ready();
  const d = deps();
  const r = await svc.sweep(d);
  if (r.length) console.log('[pullcord] sweep escalated', JSON.stringify(r));
  await svc.syncAssetsSafe(d, 'pull'); // stations edited in Jira Assets reach the board within 5 minutes
}

// ---------------- development probe ----------------

/**
 * Webtrigger, development environment only: lets a script drive the backend without a browser.
 * POST JSON { op: "open"|"ack"|"resolve"|"cancel"|"get"|"board"|"seed"|"settings"|"escalate", ...payload }.
 */
export async function devProbe(request) {
  const reply = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(body) });
  try {
    if (getAppContext()?.environmentType !== 'DEVELOPMENT') return reply(404, { error: 'not found' });
    await ready();
    const d = deps();
    const p = request?.body ? JSON.parse(request.body) : {};
    const actor = 'dev-probe';
    const ops = {
      open: () => svc.openAlarm(d, p, actor),
      ack: () => svc.ackAlarm(d, p, actor),
      resolve: () => svc.resolveAlarm(d, p, actor),
      cancel: () => svc.cancelAlarm(d, p, actor),
      get: () => svc.getAlarm(d, p),
      board: () => svc.getBoard(d, p),
      stats: () => svc.getStats(d, p),
      seed: () => svc.createSampleFactory(d),
      settings: () => svc.saveSettings(d, p.settings || {}),
      escalate: () => svc.escalateAlarm(d, p.alarmId),
      property: async () => ({ property: await d.jira.getProperty(p.issueKey) }),
      channel: async () => ({ channel: await svc.channel(d) }),
      context: () => svc.getIssueContext(d, p),
      wipe: async () => { await d.repo.deleteDemo(); return { wiped: true }; },
      assets: () => svc.syncAssets(d, p.mode || 'pull'),
      layout: () => svc.getLayout(d),
      edit: () => svc.editLayout(d, p),
    };
    if (!ops[p.op]) return reply(400, { error: `unknown op ${p.op}` });
    return reply(200, ok(await ops[p.op]()));
  } catch (e) {
    return reply(200, fail(e));
  }
}

// ---------------- Rovo (actions shared by the Line Coach agent and the MCP server) ----------------

const rovo = (name, fn) => async (payload, context) => {
  console.log('[pullcord] rovo action', name, JSON.stringify(payload && { lineId: payload.lineId, stationId: payload.stationId, workItem: payload.workItem, cause: payload.cause, days: payload.days }));
  try {
    await ready();
    return await fn(deps(), payload || {}, context?.principal?.accountId || payload?.context?.accountId || null);
  } catch (e) {
    console.error('[pullcord] rovo action failed', name, e?.message || e);
    return { error: e instanceof svc.CoreError ? e.message : 'Pullcord could not read its data.' };
  }
};
const optId = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const minutesSince = (iso, nowIso) => Math.round((Date.parse(nowIso) - Date.parse(iso)) / 6000) / 10;

export const actionOpenAlarms = rovo('get-open-alarms', async (d, p) => {
  const board = await svc.getBoard(d, optId(p.lineId) ? { lineId: optId(p.lineId) } : {});
  const station = new Map(board.stations.map((s) => [s.id, s]));
  const cause = new Map(board.causes.map((c) => [c.id, c]));
  return {
    now: board.now,
    openCount: board.openAlarms.length,
    alarms: board.openAlarms.map((a) => ({
      station: station.get(a.stationId)?.name || a.stationId, stationId: a.stationId, line: a.lineId,
      cause: cause.get(a.causeId)?.label || a.causeId, state: a.state === 'acknowledged' ? 'someone is on it' : 'waiting for help',
      escalation: a.level ? `escalated to level ${a.level + 1} (more people called)` : 'team leader called (level 1)', minutesStopped: minutesSince(a.openedAt, board.now), workItem: a.issueKey, workItemUrl: a.issueUrl,
    })),
  };
});

export const actionLineStops = rovo('get-line-stops', async (d, p) => {
  const days = Math.min(Math.max(Number(p.days) || 7, 1), 90);
  const st = await svc.getStats(d, { lineId: optId(p.lineId), days });
  const shifts = new Map();
  for (const b of st.byShift) { const x = shifts.get(b.shift) || { shift: b.shift, stops: 0, minutes: 0 }; x.stops += b.stops; x.minutes += b.minutes; shifts.set(b.shift, x); }
  return {
    days, line: optId(p.lineId) || 'all lines',
    byCause: st.pareto.map((x) => ({ cause: x.label, stops: x.stops, minutesLost: x.minutes })),
    totalStops: st.pareto.reduce((n, x) => n + x.stops, 0),
    totalMinutesLost: Math.round(st.pareto.reduce((n, x) => n + x.minutes, 0)),
    byShift: [...shifts.values()].map((x) => ({ ...x, minutes: Math.round(x.minutes) })),
  };
});

export const actionStationHistory = rovo('get-station-history', async (d, p) => {
  const q = String(p.stationId || p.station || '').trim();
  const stations = await d.repo.listStations();
  const s = stations.find((x) => x.id.toLowerCase() === q.toLowerCase()) || stations.find((x) => x.name.toLowerCase() === q.toLowerCase()) || stations.find((x) => q && x.name.toLowerCase().includes(q.toLowerCase()));
  if (!s) return { error: `No station matches "${q}".`, stations: stations.map((x) => `${x.id} ${x.name}`) };
  const causes = new Map((await d.repo.listCauses()).map((c) => [c.id, c.label]));
  const [active, recent] = await Promise.all([d.repo.activeAlarmForStation(s.id), d.repo.listRecentForStation(s.id, 10)]);
  const now = d.now();
  return {
    station: s.name, stationId: s.id, line: s.lineId,
    now: active ? { cause: causes.get(active.causeId), state: active.state, minutesStopped: minutesSince(active.openedAt, now), workItem: active.issueKey } : 'running',
    lastStops: recent.map((a) => ({ cause: causes.get(a.causeId) || a.causeId, openedAt: a.openedAt, minutes: a.minutes, outcome: a.state, workItem: a.issueKey })),
  };
});

export const actionFindProcedure = rovo('find-procedure', async (d, p) => {
  const q = String(p.cause || '').trim().toLowerCase();
  const causes = await d.repo.listCauses();
  const c = causes.find((x) => x.id === q || x.label.toLowerCase() === q) || causes.find((x) => q && (x.label.toLowerCase().includes(q) || q.includes(x.label.toLowerCase().split(' ')[0])));
  if (!c) return { error: `No cause matches "${p.cause}".`, causes: causes.map((x) => x.label) };
  const base = await d.jira.baseUrl().catch(() => null);
  return {
    cause: c.label,
    procedure: c.procedure || 'No written procedure for this cause yet: call the team leader.',
    confluencePage: c.confluencePageId && base ? `${base}/wiki/pages/viewpage.action?pageId=${c.confluencePageId}` : null,
  };
});

export const actionSuggestNextStep = rovo('suggest-next-step', async (d, p) => {
  const { alarm, station } = await svc.findActiveStop(d, { stationId: optId(p.stationId), workItem: optId(p.workItem) });
  if (!alarm) return { station: station?.name, message: `${station?.name || 'This station'} is running: there is no stop to advise on.` };
  const [a, cause] = await Promise.all([svc.adviceFor(d, alarm, station), d.repo.getCause(alarm.causeId)]);
  return {
    station: station?.name || alarm.stationId, stationId: alarm.stationId, causePicked: cause?.label || alarm.causeId, workItem: alarm.issueKey,
    minutesStopped: minutesSince(alarm.openedAt, d.now()), state: alarm.state === 'acknowledged' ? 'someone is on it' : 'waiting for help',
    probableCause: a.likely.label, why: a.likely.text, firstStep: a.firstStep, expect: a.expect,
    history: { days: a.days, stopsAtStation: a.stationStops, sameCause: a.sameCause, topCausesAtStation: a.topHere },
  };
});

export const actionTakeStop = rovo('take-stop', async (d, p, principal) => {
  try {
    return await svc.takeStop(d, { stationId: optId(p.stationId), workItem: optId(p.workItem) }, principal);
  } catch (e) {
    if (e instanceof svc.CoreError) return { done: false, error: e.message };
    throw e;
  }
});
