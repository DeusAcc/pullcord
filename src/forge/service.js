// Service layer: the use cases behind the resolver, the escalation consumer and the scheduled trigger.
// Pure core logic (src/core) + injected adapters: d = { repo, jira, realtime, queue, now(), newId() }.
// Order of a state change: SQL (event first, then the alarm row) -> Jira work item and property -> Realtime.
// Jira or Realtime failures are logged and never undo the SQL change: the floor must keep working.

import { CoreError, openAlarm as coreOpen, transition, isActive } from '../core/alarm.js';
import { escalate, nextEscalationAt, queueDelaySeconds, escalationComment } from '../core/escalation.js';
import { mergeSettings, isConfigured, requireId, issueProperty, realtimeEvent, issueSummary, DEFAULT_SETTINGS } from '../core/settings.js';
import { pareto, byShift, totalsSince } from '../core/stats.js';
import { shiftOf, shiftWindow, overlapMinutes } from '../core/shift.js';
import { sampleFactory } from '../core/sample.js';
import { adviseStop, adviceText, ADVICE_DAYS } from '../core/advice.js';
import { LIMITS, CAUSE_COLORS, cleanName, cleanProcedure, nextId, causeId as newCauseId, requireUniqueName } from '../core/layout.js';
import { planSync, assetsUrl, ASSETS_SCHEMA } from '../core/assets.js';
import { isDuplicate } from './db.js';

export { CoreError };

const log = (...a) => console.log('[pullcord]', ...a);
const warn = (...a) => console.warn('[pullcord]', ...a);

// ---------------- settings and realtime channel ----------------

export async function getSettings(d) {
  return mergeSettings(await d.repo.getMeta('settings'));
}

export async function saveSettings(d, patch) {
  const s = mergeSettings(await d.repo.getMeta('settings'), patch);
  await d.repo.setMeta('settings', s);
  await publishSafe(d, { type: 'reset', at: d.now() });
  return s;
}

/** Channel name: `pullcord.<random secret>`, created once per installation (first writer wins). */
export async function channel(d) {
  const secret = await d.repo.claimMeta('realtime-secret', d.newId().replace(/[^a-zA-Z0-9]/g, '') + d.newId().replace(/[^a-zA-Z0-9]/g, ''));
  return `pullcord.${secret}`;
}

export async function realtimeToken(d) {
  return d.realtime.subscribeToken(await channel(d));
}

async function publishSafe(d, payload) {
  try {
    await d.realtime.publish(await channel(d), payload);
    return true;
  } catch (e) {
    warn('realtime publish failed', e?.message || e);
    return false;
  }
}

// ---------------- read models ----------------

function decorate(alarm, settings, baseUrl) {
  if (!alarm) return null;
  const { isDemo, ...a } = alarm;
  return { ...a, nextEscalationAt: nextEscalationAt(alarm, settings.escalationSeconds), issueUrl: alarm.issueKey && baseUrl ? `${baseUrl}/browse/${alarm.issueKey}` : null };
}

async function baseUrlSafe(d) {
  try {
    return await d.jira.baseUrl();
  } catch {
    return null;
  }
}

function startOfLocalDay(nowIso, tz) {
  const local = new Date(Date.parse(nowIso) + tz * 60000);
  local.setUTCHours(0, 0, 0, 0);
  return new Date(local.getTime() - tz * 60000).toISOString();
}

export async function bootstrap(d) {
  const [settings, lines, stations, causes, rt] = await Promise.all([getSettings(d), d.repo.listLines(), d.repo.listStations(), d.repo.listCauses(), realtimeToken(d)]);
  return { now: d.now(), configured: isConfigured(settings), settings, lines, stations, causes, realtime: rt };
}

const JUST_RESOLVED_MS = 60000;

export async function getBoard(d, { lineId } = {}) {
  if (lineId != null) requireId(lineId, 'line');
  const now = d.now();
  const settings = await getSettings(d);
  const [lines, stations, causes, active, todays, baseUrl] = await Promise.all([
    d.repo.listLines(),
    d.repo.listStations(lineId),
    d.repo.listCauses(),
    d.repo.listActiveAlarms(lineId),
    d.repo.listAlarmsSince(startOfLocalDay(now, settings.tzOffsetMinutes), lineId),
    baseUrlSafe(d),
  ]);
  const byStation = new Map(active.map((a) => [a.stationId, decorate(a, settings, baseUrl)]));
  // Current shift: minutes of stops already closed, counted only for the part that falls inside the shift (a stop
  // opened at 21:50 and closed at 22:10 gives 10 minutes to shift C). Open stops are added by the screen as they
  // run, so a stop moves from "running" to "closed" without being counted twice. Cancelled = false alarm, not lost.
  const win = shiftWindow(now, settings.tzOffsetMinutes);
  const inShift = (await d.repo.listAlarmsSince(new Date(Date.parse(win.start) - 12 * 3600000).toISOString(), lineId))
    .filter((a) => a.state === 'resolved' && a.resolvedAt && Date.parse(a.resolvedAt) > Date.parse(win.start));
  const closedMinutes = Math.round(inShift.reduce((n, a) => n + overlapMinutes(a, win.start, win.end, now), 0) * 10) / 10;
  // Stops closed in the last minute: the board shows them as a short green card with the duration from SQL
  // (resolvedAt - openedAt), the same number the tablet and the work item panel show, and who took them.
  const recentMs = Date.parse(now) - JUST_RESOLVED_MS;
  const justSeen = new Set();
  const justResolved = [...inShift, ...todays].filter((a) => a.state === 'resolved' && a.resolvedAt && Date.parse(a.resolvedAt) >= recentMs && !justSeen.has(a.id) && justSeen.add(a.id))
    .map((a) => ({ id: a.id, stationId: a.stationId, lineId: a.lineId, causeId: a.causeId, level: a.level, openedAt: a.openedAt, ackedAt: a.ackedAt, ackedBy: a.ackedBy, resolvedAt: a.resolvedAt }));
  return {
    now,
    shift: { id: win.shift, date: win.date, start: win.start, closedStops: inShift.length, closedMinutes },
    lines,
    causes,
    stations: stations.map((s) => {
      const mine = inShift.filter((a) => a.stationId === s.id);
      const shiftMinutes = Math.round(mine.reduce((n, a) => n + overlapMinutes(a, win.start, win.end, now), 0) * 10) / 10;
      return { ...s, alarm: byStation.get(s.id) || null, shiftStops: mine.length, shiftMinutes };
    }),
    openAlarms: active.map((a) => byStation.get(a.stationId)),
    justResolved,
    today: totalsSince(todays, startOfLocalDay(now, settings.tzOffsetMinutes), now),
  };
}

export async function getStation(d, { stationId }) {
  requireId(stationId, 'station');
  const station = await d.repo.getStation(stationId);
  if (!station) throw new CoreError('This station does not exist. Pick one from the board.', 'NOT_FOUND');
  const settings = await getSettings(d);
  const [lines, causes, alarm, recent, baseUrl] = await Promise.all([d.repo.listLines(), d.repo.listCauses(), d.repo.activeAlarmForStation(stationId), d.repo.listRecentForStation(stationId, 5), baseUrlSafe(d)]);
  return {
    now: d.now(),
    station,
    line: lines.find((l) => l.id === station.lineId) || null,
    causes,
    alarm: decorate(alarm, settings, baseUrl),
    recent: recent.map((a) => decorate(a, settings, baseUrl)),
  };
}

export async function getAlarm(d, { alarmId }) {
  requireId(alarmId, 'alarm');
  const alarm = await d.repo.getAlarm(alarmId);
  if (!alarm) throw new CoreError('Alarm not found.', 'NOT_FOUND');
  const [settings, events, baseUrl] = await Promise.all([getSettings(d), d.repo.getEvents(alarmId), baseUrlSafe(d)]);
  return { now: d.now(), alarm: decorate(alarm, settings, baseUrl), events };
}

export async function getStats(d, { lineId, days = 7 } = {}) {
  if (lineId != null) requireId(lineId, 'line');
  const n = Math.min(Math.max(Number(days) || 7, 1), 90);
  const now = d.now();
  const settings = await getSettings(d);
  const since = new Date(Date.parse(now) - n * 86400000).toISOString();
  const [alarms, causes] = await Promise.all([d.repo.listAlarmsSince(since, lineId), d.repo.listCauses({ all: true })]);
  return { now, pareto: pareto(alarms, causes, now), byShift: byShift(alarms, now, settings.tzOffsetMinutes), currentShift: shiftOf(now, settings.tzOffsetMinutes) };
}

// ---------------- state changes ----------------

/** Pulls the cord. Idempotent per station: a second tap returns the active alarm with created: false. */
export async function openAlarm(d, { stationId, causeId, note }, actor) {
  requireId(stationId, 'station');
  requireId(causeId, 'cause');
  const [station, cause, settings] = await Promise.all([d.repo.getStation(stationId), d.repo.getCause(causeId), getSettings(d)]);
  if (!station) throw new CoreError('This station does not exist. Pick one from the board.', 'NOT_FOUND');
  if (!cause) throw new CoreError('Unknown cause.', 'NOT_FOUND');
  const t0 = Date.now();
  // No pre-check read: the UNIQUE active_station index rejects a second active alarm (double tap -> duplicate).
  const { alarm, event } = coreOpen({ id: `a-${d.newId()}`, station, causeId, at: d.now(), actor, note });
  try {
    await d.repo.insertAlarm(alarm);
  } catch (e) {
    if (!isDuplicate(e)) throw e;
    const winner = await d.repo.activeAlarmForStation(stationId); // simultaneous tap: the other one won
    return { now: d.now(), alarm: decorate(winner, settings, await baseUrlSafe(d)), created: false };
  }
  const appended = d.repo.appendEvent(event);
  log('alarm opened', alarm.id, stationId, causeId);

  // The board first (the red tile is the point of the andon), while the escalation timer and the Jira work item
  // are created in parallel. The work item key is not part of the event: screens re-read it.
  const published = publishSafe(d, realtimeEvent(alarm, d.now())).then((ok) => log('open published', alarm.id, `${Date.now() - t0} ms after insert start`, ok));
  const delay = queueDelaySeconds(alarm, settings.escalationSeconds, alarm.openedAt);
  const timer = delay ? d.queue.push({ kind: 'escalate', alarmId: alarm.id }, delay).catch((e) => warn('enqueue failed', e?.message || e)) : null;
  let current = alarm;
  if (isConfigured(settings)) {
    try {
      const advice = await adviceFor(d, alarm, station, settings).catch((e) => warn('advice skipped', e?.message || e));
      const issue = await d.jira.createIssue({
        projectKey: settings.projectKey,
        issueTypeName: settings.issueTypeName,
        summary: issueSummary(station, cause),
        description: `Line stop raised with Pullcord at ${station.name} (${station.id}).\nCause: ${cause.label}${note ? `\nNote: ${note}` : ''}${advice ? `\n\n${adviceText(advice)}` : ''}${cause.procedure ? `\n\nProcedure: ${cause.procedure}` : ''}`,
        property: issueProperty(alarm),
      });
      await d.repo.setIssueKey(alarm.id, issue.key);
      current = { ...alarm, issueKey: issue.key };
    } catch (e) {
      warn('create work item failed', alarm.id, e?.message || e);
    }
  }
  await Promise.all([published, timer, appended]);
  return { now: d.now(), alarm: decorate(current, settings, await baseUrlSafe(d)), created: true };
}

/**
 * Applies `change(alarm)` -> { alarm, event, changed } with optimistic concurrency: the event insert (PK alarm_id+seq)
 * and the `WHERE seq = ?` update both reject a lost race; then it reloads and retries (max 3 times).
 */
async function mutate(d, alarmId, change) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await d.repo.getAlarm(alarmId);
    if (!current) throw new CoreError('Alarm not found.', 'NOT_FOUND');
    const r = change(current);
    if (!r.changed) return { ...r, before: current };
    try {
      await d.repo.appendEvent(r.event);
    } catch (e) {
      if (isDuplicate(e)) continue;
      throw e;
    }
    if (await d.repo.updateAlarm(r.alarm, current.seq)) return { ...r, before: current };
  }
  throw new CoreError('Someone else changed this alarm at the same moment. Try again.', 'CONFLICT');
}

async function afterChange(d, r, settings, comment) {
  const a = r.alarm;
  const published = publishSafe(d, realtimeEvent(a, d.now())); // board first, Jira in parallel
  if (a.issueKey) {
    await d.jira.setProperty(a.issueKey, issueProperty(a)).catch((e) => warn('set property failed', a.issueKey, e?.message || e));
    if (comment) await d.jira.addComment(a.issueKey, comment).catch((e) => warn('comment failed', a.issueKey, e?.message || e));
    if (a.state === 'resolved' || a.state === 'cancelled') await d.jira.transitionToDone(a.issueKey).catch((e) => warn('transition failed', a.issueKey, e?.message || e));
  }
  await published;
}

const ACTION_TEXT = {
  ack: (a) => `Pullcord: acknowledged - someone is on the way (${a.ackedAt}).`,
  resolve: (a) => `Pullcord: resolved after ${a.minutes} min of downtime.${a.note ? ` Note: ${a.note}` : ''}`,
  cancel: (a) => `Pullcord: cancelled after ${a.minutes} min (false alarm).`,
};

async function change(d, action, { alarmId, note }, actor) {
  requireId(alarmId, 'alarm');
  const settings = await getSettings(d);
  const r = await mutate(d, alarmId, (a) => transition(a, action, { at: d.now(), actor, note }));
  if (r.changed) {
    log('alarm', action, alarmId, `seq ${r.alarm.seq}`);
    await afterChange(d, r, settings, ACTION_TEXT[action](r.alarm));
  }
  return { now: d.now(), alarm: decorate(r.alarm, settings, await baseUrlSafe(d)) };
}

export const ackAlarm = (d, p, actor) => change(d, 'ack', p, actor);
export const resolveAlarm = (d, p, actor) => change(d, 'resolve', p, actor);
export const cancelAlarm = (d, p, actor) => change(d, 'cancel', p, actor);

// ---------------- escalation ----------------

/** Raises one alarm to its due level (consumer). Re-enqueues itself while thresholds remain. */
export async function escalateAlarm(d, alarmId) {
  const settings = await getSettings(d);
  const th = settings.escalationSeconds;
  const now = d.now();
  const r = await mutate(d, alarmId, (a) => escalate(a, now, th));
  if (r.changed) {
    const [station, cause] = await Promise.all([d.repo.getStation(r.alarm.stationId), d.repo.getCause(r.alarm.causeId)]);
    log('alarm escalated', alarmId, `level ${r.alarm.level}`);
    await afterChange(d, r, settings, escalationComment(r.alarm, { stationName: station?.name || r.alarm.stationId, causeLabel: cause?.label || r.alarm.causeId, thresholds: th }));
  }
  const delay = queueDelaySeconds(r.alarm, th, now);
  if (delay && isActive(r.alarm)) await d.queue.push({ kind: 'escalate', alarmId }, delay).catch((e) => warn('re-enqueue failed', e?.message || e));
  return { changed: r.changed, level: r.alarm.level, next: delay };
}

/** Safety net (scheduled trigger): escalates every open alarm that is overdue. */
export async function sweep(d) {
  const settings = await getSettings(d);
  const now = d.now();
  const out = [];
  for (const a of await d.repo.listOpenAlarms()) {
    const next = nextEscalationAt(a, settings.escalationSeconds);
    if (next && Date.parse(next) <= Date.parse(now)) out.push({ id: a.id, ...(await escalateAlarm(d, a.id)) });
  }
  return out;
}

// ---------------- sample factory ----------------

/**
 * Replaces the sample factory (lines, stations, causes, 3 weeks of closed stops + the current shift so far).
 * The closed stops of the sample stations go with it (test stops included), so the history and the shift minutes
 * are the sample's own; stops still open are kept.
 */
export async function createSampleFactory(d) {
  const settings = await getSettings(d);
  const f = sampleFactory({ now: d.now(), tzOffsetMinutes: settings.tzOffsetMinutes });
  await d.repo.deleteDemo();
  for (const l of f.lines) await d.repo.upsertLine(l, true);
  for (const s of f.stations) await d.repo.upsertStation(s, true);
  for (const [i, c] of f.causes.entries()) await d.repo.upsertCause(c, i, true);
  await d.repo.insertAlarms(f.alarms);
  const procedures = await publishProceduresSafe(d, f.causes);
  await syncAssetsSafe(d, 'push');
  await publishSafe(d, { type: 'reset', at: d.now() });
  if (!settings.projectKey) { // first run: stops become work items without a trip to the settings
    const first = (await d.jira?.listProjects?.().catch(() => []) || [])[0];
    if (first?.key) await saveSettings(d, { projectKey: first.key }).catch((e) => warn('project preselect skipped', e?.message || e));
  }
  return { lines: f.lines.length, stations: f.stations.length, causes: f.causes.length, alarms: f.alarms.length, procedures };
}

/** Procedures as Confluence pages when Confluence is there; otherwise the text in SQL is the procedure. */
async function publishProceduresSafe(d, causes) {
  const items = causes.filter((c) => c.procedure).map((c) => ({ causeId: c.id, title: `Procedure: ${c.label}`, text: c.procedure }));
  if (!items.length || !d.confluence) return 0;
  try {
    const ids = await d.confluence.publishProcedures(items);
    for (const [causeId, pageId] of ids) await d.repo.setCausePage(causeId, String(pageId));
    return ids.size;
  } catch (e) {
    warn('confluence procedures skipped', e?.message || e);
    return 0;
  }
}

// ---------------- work item context (jira:issueContext) ----------------

/** Everything the shift lead needs next to the work item: state, procedure, history, other stops, who to call. */
export async function getIssueContext(d, { issueKey }) {
  if (typeof issueKey !== 'string' || !/^[A-Z][A-Z0-9_]+-\d+$/.test(issueKey)) throw new CoreError('Missing or invalid work item.');
  const alarm = await d.repo.getAlarmByIssueKey(issueKey);
  if (!alarm) return { now: d.now(), alarm: null };
  const settings = await getSettings(d);
  const [station, cause, lines, recent, active, baseUrl, people] = await Promise.all([
    d.repo.getStation(alarm.stationId),
    d.repo.getCause(alarm.causeId),
    d.repo.listLines(),
    d.repo.listRecentForStation(alarm.stationId, 6),
    d.repo.listActiveAlarms(alarm.lineId),
    baseUrlSafe(d),
    d.jira.assignableUsers ? d.jira.assignableUsers(issueKey).catch(() => []) : [],
  ]);
  const [stationList, causes, advice] = await Promise.all([d.repo.listStations(alarm.lineId), d.repo.listCauses({ all: true }), adviceFor(d, alarm, station, settings)]);
  const stations = new Map(stationList.map((s) => [s.id, s]));
  const label = (id) => causes.find((x) => x.id === id)?.label || id;
  return {
    now: d.now(),
    alarm: decorate(alarm, settings, baseUrl),
    station,
    line: lines.find((l) => l.id === alarm.lineId) || null,
    cause,
    procedure: cause && (cause.procedure || cause.confluencePageId)
      ? { text: cause.procedure || null, url: cause.confluencePageId && baseUrl ? `${baseUrl}/wiki/pages/viewpage.action?pageId=${cause.confluencePageId}` : null }
      : null,
    // once the stop is closed it is the first line of the station's history (it happened); while it runs it is not
    recent: recent.filter((a) => a.id !== alarm.id || !isActive(alarm)).slice(0, 5).map((a) => ({ ...decorate(a, settings, baseUrl), causeLabel: label(a.causeId) })),
    lineActive: active.filter((a) => a.id !== alarm.id).map((a) => ({ ...decorate(a, settings, baseUrl), stationName: stations.get(a.stationId)?.name || a.stationId })),
    people,
    advice,
  };
}

// ---------------- advice from the history ----------------

/** Probable cause, first step and usual duration of a stop, from the closed stops of its line (last 30 days). */
export async function adviceFor(d, alarm, station, settings) {
  const now = d.now();
  const since = new Date(Date.parse(now) - ADVICE_DAYS * 86400000).toISOString();
  const [history, causes] = await Promise.all([d.repo.listAlarmsSince(since, alarm.lineId), d.repo.listCauses({ all: true })]);
  return adviseStop({ alarm, history, causes, station: station || { id: alarm.stationId, name: alarm.stationId }, now, tzOffsetMinutes: (settings || (await getSettings(d))).tzOffsetMinutes });
}

/** Finds the active stop by station id/name or by work item key (Rovo inputs). */
export async function findActiveStop(d, { stationId, workItem }) {
  const key = String(workItem || '').trim().toUpperCase();
  if (key) {
    if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) throw new CoreError(`"${workItem}" is not a work item key like OPS-12.`);
    const a = await d.repo.getAlarmByIssueKey(key);
    if (!a) throw new CoreError(`${key} was not raised with Pullcord.`, 'NOT_FOUND');
    return { alarm: a, station: await d.repo.getStation(a.stationId) };
  }
  const q = String(stationId || '').trim().toLowerCase();
  if (!q) {
    const active = await d.repo.listActiveAlarms();
    if (active.length === 1) return { alarm: active[0], station: await d.repo.getStation(active[0].stationId) };
    throw new CoreError(active.length ? `${active.length} stations are stopped: say which one (station id or work item).` : 'No station is stopped right now.', active.length ? 'BAD_INPUT' : 'NOT_FOUND');
  }
  const stations = await d.repo.listStations();
  const s = stations.find((x) => x.id.toLowerCase() === q) || stations.find((x) => x.name.toLowerCase() === q) || stations.find((x) => x.name.toLowerCase().includes(q));
  if (!s) throw new CoreError(`No station matches "${stationId}".`, 'NOT_FOUND');
  return { alarm: await d.repo.activeAlarmForStation(s.id), station: s };
}

/**
 * "I'm on it" from Rovo, as the person asking. Jira decides: the user must be able to edit the stop's work item
 * (checked with the user's own token); a stop without a work item can be taken by any signed-in Jira user, like
 * the button on the work item panel. Returns what happened, in words Rovo can repeat.
 */
export async function takeStop(d, input, principalAccountId) {
  const me = await d.jira.myself().catch(() => null);
  const accountId = me?.accountId || principalAccountId;
  if (!accountId) throw new CoreError('Pullcord could not tell who you are, so it did not take the stop.', 'FORBIDDEN');
  const { alarm, station } = await findActiveStop(d, input);
  const where = station?.name || alarm?.stationId;
  if (!alarm || !isActive(alarm)) return { done: false, station: where, message: `${where} is not stopped right now: nothing to take.` };
  if (alarm.issueKey && !(await d.jira.userCan(alarm.issueKey, 'EDIT_ISSUES', accountId))) {
    throw new CoreError(`You can't edit ${alarm.issueKey} in Jira, so Pullcord did not mark you as on the way.`, 'FORBIDDEN');
  }
  const cause = await d.repo.getCause(alarm.causeId);
  if (alarm.state === 'acknowledged') {
    return { done: false, station: where, workItem: alarm.issueKey, takenBy: alarm.ackedBy, message: `${where} was already taken${alarm.ackedBy === accountId ? ' by you' : ''}: someone is on the way.` };
  }
  const r = await ackAlarm(d, { alarmId: alarm.id }, accountId);
  const advice = await adviceFor(d, r.alarm, station).catch(() => null);
  return {
    done: true, station: where, stationId: alarm.stationId, cause: cause?.label || alarm.causeId, workItem: alarm.issueKey, workItemUrl: r.alarm.issueUrl,
    message: `Done: the board and the tablet at ${where} now say you are on the way.`,
    firstStep: advice?.firstStep || null, history: advice?.likely.text || null,
  };
}

// ---------------- factory layout editor (admin) ----------------

export async function getLayout(d) {
  const [lines, stations, causes, meta, baseUrl] = await Promise.all([d.repo.listLines(), d.repo.listStations(), d.repo.listCauses(), d.repo.getMeta('assets'), d.assets ? baseUrlSafe(d) : null]);
  const known = meta?.known || { lines: {}, stations: {} };
  const ref = (r) => (r ? { asset: { key: r.key, url: assetsUrl(baseUrl, { objectId: r.objectId }) } } : {});
  return {
    limits: LIMITS,
    lines: lines.map((l) => ({ ...l, ...ref(known.lines[l.id]), stations: stations.filter((s) => s.lineId === l.id).map((s) => ({ ...s, ...ref(known.stations[s.id]) })) })),
    causes: causes.map(({ id, label, color, procedure }) => ({ id, label, color, procedure })),
    assets: assetsStatus(meta, baseUrl, Boolean(d.assets)),
  };
}

// ---------------- Jira Assets (home of lines and stations) ----------------

function assetsStatus(meta, baseUrl, supported) {
  if (!supported || !meta) return { available: false, checked: false };
  if (!meta.cfg) return { available: false, checked: true, error: meta.error || null, checkedAt: meta.syncedAt || null };
  return {
    available: true,
    schemaKey: meta.cfg.schemaKey,
    schemaName: ASSETS_SCHEMA.name,
    url: assetsUrl(baseUrl, { schemaId: meta.cfg.schemaId }),
    syncedAt: meta.syncedAt || null,
    lines: Object.keys(meta.known?.lines || {}).length,
    stations: Object.keys(meta.known?.stations || {}).length,
    skipped: meta.skipped || [],
    error: meta.error || null,
  };
}

/**
 * Brings Forge SQL and the Assets objects in line. mode 'pull': Assets wins (edits made in Assets reach the board);
 * 'push': the app wins (right after an edit in the app). No Assets on the site -> { available: false }, nothing
 * changes and the app keeps working on Forge SQL alone.
 */
export async function syncAssets(d, mode = 'pull') {
  if (!d.assets) return { available: false };
  const meta = (await d.repo.getMeta('assets')) || {};
  let cfg = await d.assets.setup(meta.cfg);
  if (!cfg) {
    await d.repo.setMeta('assets', { cfg: null, known: meta.known || null, syncedAt: d.now(), error: null });
    return { available: false };
  }
  let found;
  try {
    found = await d.assets.list(cfg);
  } catch (e) {
    if (!meta.cfg || ![400, 404].includes(e?.status)) throw e;
    cfg = await d.assets.setup(null); // schema or type removed in Assets: build it again
    if (!cfg) return { available: false };
    found = await d.assets.list(cfg);
  }
  const [lines, stations, active] = await Promise.all([d.repo.listLines(), d.repo.listStations(), d.repo.listActiveAlarms()]);
  const plan = planSync({ mode, sql: { lines, stations }, assets: found, known: meta.known, activeStations: active.map((a) => a.stationId), limits: LIMITS });

  for (const op of plan.sql) {
    if (op.op === 'upsertLine') await d.repo.upsertLine(op.line);
    else if (op.op === 'renameLine') await d.repo.renameLine(op.id, op.name);
    else if (op.op === 'deleteLine') await d.repo.deleteLine(op.id);
    else if (op.op === 'upsertStation') await d.repo.upsertStation(op.station);
    else if (op.op === 'deleteStation') await d.repo.deleteStation(op.id);
  }
  // object refs by id, completed as objects are created
  const refs = { lines: {}, stations: {} };
  for (const a of found.lines) if (a.id) refs.lines[a.id] = { objectId: a.objectId, key: a.key };
  for (const a of found.stations) if (a.id) refs.stations[a.id] = { objectId: a.objectId, key: a.key };
  const lineOps = plan.assets.filter((o) => o.op === 'createLine' || o.op === 'updateLine');
  const rest = plan.assets.filter((o) => !lineOps.includes(o));
  for (const op of [...lineOps, ...rest]) {
    if (op.op === 'createLine') refs.lines[op.line.id] = await d.assets.createLine(cfg, op.line);
    else if (op.op === 'updateLine') refs.lines[op.line.id] = { ...(await d.assets.updateLine(cfg, op.objectId, op.line)), objectId: op.objectId };
    else if (op.op === 'createStation') refs.stations[op.station.id] = await d.assets.createStation(cfg, op.station, refs.lines[op.station.lineId]?.objectId);
    else if (op.op === 'updateStation') refs.stations[op.station.id] = { ...(await d.assets.updateStation(cfg, op.objectId, op.station, refs.lines[op.station.lineId]?.objectId)), objectId: op.objectId };
    else if (op.op === 'deleteObject') await d.assets.remove(cfg, op.objectId);
  }
  const known = { lines: {}, stations: {} };
  for (const id of plan.keep.lines) if (refs.lines[id]) known.lines[id] = { objectId: refs.lines[id].objectId, key: refs.lines[id].key || found.lines.find((a) => a.objectId === refs.lines[id].objectId)?.key || null };
  for (const id of plan.keep.stations) if (refs.stations[id]) known.stations[id] = { objectId: refs.stations[id].objectId, key: refs.stations[id].key || found.stations.find((a) => a.objectId === refs.stations[id].objectId)?.key || null };
  await d.repo.setMeta('assets', { cfg, known, syncedAt: d.now(), skipped: plan.skipped, error: null });
  if (plan.sql.length) {
    log('assets pull', plan.sql.length, 'changes');
    await publishSafe(d, { type: 'reset', at: d.now() });
  }
  return { available: true, mode, changed: plan.sql.length, written: plan.assets.length, skipped: plan.skipped };
}

/** syncAssets that never throws: an Assets outage must not stop an edit or the board. */
export async function syncAssetsSafe(d, mode = 'pull') {
  try {
    return await syncAssets(d, mode);
  } catch (e) {
    warn('assets sync failed', mode, e?.message || e);
    const meta = (await d.repo.getMeta('assets').catch(() => null)) || {};
    await d.repo.setMeta('assets', { ...meta, error: 'Jira Assets did not answer: the layout is saved in Pullcord and will sync again.' }).catch(() => {});
    return { available: Boolean(meta.cfg), error: true };
  }
}

async function requireNoActiveStop(d, filter, what) {
  const active = (await d.repo.listActiveAlarms()).filter(filter);
  if (active.length) throw new CoreError(`${what} has a stop in progress: close it first.`, 'CONFLICT');
}

/**
 * One edit of the layout: { kind: 'line'|'station'|'cause', action: 'add'|'rename'|'remove', id, name, lineId,
 * procedure }. Returns the new layout; every screen reloads (Realtime "reset").
 */
export async function editLayout(d, op = {}) {
  const { kind, action } = op;
  if (kind !== 'cause') await syncAssetsSafe(d, 'pull'); // take in edits made in Assets meanwhile
  const [lines, stations, causes] = await Promise.all([d.repo.listLines(), d.repo.listStations(), d.repo.listCauses({ all: true })]);
  const live = causes.filter((c) => !c.archived);
  const find = (list, what) => {
    const x = list.find((y) => y.id === requireId(op.id, what));
    if (!x) throw new CoreError(`This ${what} no longer exists. Reload the page.`, 'NOT_FOUND');
    return x;
  };
  if (kind === 'line') {
    if (action === 'add') {
      if (lines.length >= LIMITS.lines) throw new CoreError(`The board shows up to ${LIMITS.lines} lines.`, 'LIMIT');
      const name = cleanName(op.name, 'line', 80);
      requireUniqueName(lines, name, null, 'line');
      await d.repo.upsertLine({ id: nextId('L', lines.map((l) => l.id)), name });
    } else if (action === 'rename') {
      const l = find(lines, 'line');
      const name = cleanName(op.name, 'line', 80);
      requireUniqueName(lines, name, l.id, 'line');
      await d.repo.renameLine(l.id, name);
    } else if (action === 'remove') {
      const l = find(lines, 'line');
      await requireNoActiveStop(d, (a) => a.lineId === l.id, l.name);
      await d.repo.deleteLine(l.id);
    } else throw new CoreError('Unknown change.');
  } else if (kind === 'station') {
    if (action === 'add') {
      const l = lines.find((x) => x.id === requireId(op.lineId, 'line'));
      if (!l) throw new CoreError('Pick the line for the station.', 'NOT_FOUND');
      const mine = stations.filter((s) => s.lineId === l.id);
      if (mine.length >= LIMITS.stationsPerLine) throw new CoreError(`A line shows up to ${LIMITS.stationsPerLine} stations on the board.`, 'LIMIT');
      const name = cleanName(op.name, 'station');
      requireUniqueName(mine, name, null, `station on ${l.name}`);
      const position = mine.reduce((m, s) => Math.max(m, s.position), 0) + 1;
      await d.repo.upsertStation({ id: nextId(`${l.id}-S`, stations.map((s) => s.id)), lineId: l.id, name, position });
    } else if (action === 'rename') {
      const s = find(stations, 'station');
      const name = cleanName(op.name, 'station');
      requireUniqueName(stations.filter((x) => x.lineId === s.lineId), name, s.id, 'station on this line');
      await d.repo.renameStation(s.id, name);
    } else if (action === 'remove') {
      const s = find(stations, 'station');
      await requireNoActiveStop(d, (a) => a.stationId === s.id, s.name);
      await d.repo.deleteStation(s.id);
    } else throw new CoreError('Unknown change.');
  } else if (kind === 'cause') {
    if (action === 'add') {
      if (live.length >= LIMITS.causes) throw new CoreError(`A tablet shows up to ${LIMITS.causes} causes.`, 'LIMIT');
      const label = cleanName(op.name, 'cause', 40);
      requireUniqueName(live, label, null, 'cause');
      const procedure = cleanProcedure(op.procedure);
      const old = causes.find((c) => c.archived && c.label.toLowerCase() === label.toLowerCase());
      if (old) await d.repo.updateCause(old.id, { label, procedure }); // same name as a removed cause: bring it back with its history
      else {
        const position = causes.reduce((m, c, i) => Math.max(m, c.position ?? i), 0) + 1;
        await d.repo.upsertCause({ id: newCauseId(label, causes.map((c) => c.id)), label, color: CAUSE_COLORS[live.length % CAUSE_COLORS.length], procedure }, position);
      }
    } else if (action === 'rename') {
      const c = find(live, 'cause');
      const label = cleanName(op.name, 'cause', 40);
      requireUniqueName(live, label, c.id, 'cause');
      await d.repo.updateCause(c.id, { label, procedure: op.procedure !== undefined ? cleanProcedure(op.procedure) : c.procedure });
    } else if (action === 'remove') {
      const c = find(live, 'cause');
      if (live.length <= 1) throw new CoreError('Keep at least one cause: the tablets need something to tap.', 'CONFLICT');
      await requireNoActiveStop(d, (a) => a.causeId === c.id, `"${c.label}"`);
      if (await d.repo.countAlarmsWithCause(c.id)) await d.repo.archiveCause(c.id);
      else await d.repo.deleteCause(c.id);
    } else throw new CoreError('Unknown change.');
  } else throw new CoreError('Unknown change.');
  log('layout', kind, action, op.id || op.lineId || '');
  if (kind !== 'cause') await syncAssetsSafe(d, 'push');
  await publishSafe(d, { type: 'reset', at: d.now() });
  return getLayout(d);
}

export { DEFAULT_SETTINGS };
