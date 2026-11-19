// Data adapter: maps the resolver contract (docs/contratto.md) to the screens' view models.
// Every backend name lives here. Outside Forge (no bridge, local preview) it serves fake data.
import { invoke, requestJira } from '@forge/bridge';
import { NotConfigured } from './errors.js';
import * as fake from './fake.js';
import { shiftWindow } from '../../../src/core/shift.js';

fake.setShiftKey(() => { const w = shiftWindow(new Date().toISOString()); return { date: w.date, shift: w.shift }; });

export { NotConfigured };
export const inForge = () => typeof window !== 'undefined' && !!window.__bridge;

// A resolver that is not deployed yet answers with an error like "Resolver has no definition for 'x'".
const MISSING = /no definition|no (resolver|function)|function .*not (found|defined)/i;

async function call(name, payload = {}) {
  let res;
  try { res = inForge() ? await invoke(name, payload) : await fake.call(name, payload); } catch (e) {
    if (MISSING.test(String(e && e.message))) throw new NotConfigured(String(e.message));
    throw e;
  }
  if (res && res.ok === false) {
    if (res.code === 'NOT_CONFIGURED') throw new NotConfigured(res.error || 'not configured');
    const err = new Error(res.error || 'Something went wrong'); err.code = res.code; throw err;
  }
  if (res && res.ok === true) return res.data;
  if (res === undefined || res === null) throw new NotConfigured('empty response');
  return res;
}

// accountId -> display name (Custom UI asks Jira as the viewer; read:jira-user).
const names = new Map();
export function displayName(accountId, onReady) {
  if (!accountId) return null;
  if (names.has(accountId)) return names.get(accountId);
  names.set(accountId, null);
  if (inForge()) {
    requestJira(`/rest/api/3/user?accountId=${encodeURIComponent(accountId)}`)
      .then((r) => (r.ok ? r.json() : null)).then((u) => { if (u?.displayName) { names.set(accountId, u.displayName); onReady?.(); } })
      .catch(() => {});
  } else { names.set(accountId, accountId); }
  return null;
}

const ms = (iso) => (iso ? Date.parse(iso) : null);
const alarmVm = (a, causes) => a && (a.state === 'open' || a.state === 'acknowledged') ? ({
  id: a.id, state: a.state, seq: a.seq, causeId: a.causeId,
  causeLabel: causes.find((c) => c.id === a.causeId)?.label || a.causeId,
  openedAt: ms(a.openedAt), acknowledgedAt: ms(a.ackedAt), acknowledgedById: a.ackedBy,
  level: a.level || 0, nextEscalationAt: ms(a.nextEscalationAt), issueKey: a.issueKey, issueUrl: a.issueUrl,
  procedure: causes.find((c) => c.id === a.causeId)?.procedure || null,
}) : null;
const byPos = (x, y) => (x.position ?? 0) - (y.position ?? 0) || String(x.id).localeCompare(String(y.id));

// -> { serverNow, shift:{id,startsAt,minutesClosed}, lines:[{id,name,stations:[{id,name,alarm}]}] }
export async function getBoard() {
  const d = await call('getBoard', {});
  const win = d.shift || shiftWindow(d.now || new Date().toISOString());
  const causes = d.causes || [];
  const stations = (d.stations || []).slice().sort(byPos);
  const lines = (d.lines || []).map((l) => ({
    id: l.id, name: l.name,
    stations: stations.filter((s) => s.lineId === l.id).map((s) => ({ id: s.id, name: s.name, alarm: alarmVm(s.alarm, causes), shiftStops: s.shiftStops || 0, shiftMinutes: s.shiftMinutes || 0 })),
  }));
  // stops closed in the last minute (green card on the board), with the instants from SQL and who took them
  const justResolved = (d.justResolved || []).map((a) => {
    const st = stations.find((s) => s.id === a.stationId);
    return { id: a.id, stationId: a.stationId, name: st?.name || a.stationId, line: (d.lines || []).find((l) => l.id === a.lineId)?.name || '',
      causeLabel: causes.find((c) => c.id === a.causeId)?.label || a.causeId, level: a.level || 0,
      openedAt: ms(a.openedAt), acknowledgedAt: ms(a.ackedAt), acknowledgedById: a.ackedBy || null, resolvedAt: ms(a.resolvedAt) };
  });
  return { serverNow: ms(d.now), shift: { id: win.id || win.shift, startsAt: ms(win.start), minutesClosed: d.shift ? d.shift.closedMinutes : null }, lines, justResolved };
}

// -> { serverNow, station:{id,name,lineId,lineName}|null, causes:[{id,label}], alarm }
export async function getStation(stationId) {
  try {
    const d = await call('getStation', { stationId });
    const causes = d.causes || [];
    return { serverNow: ms(d.now), station: d.station && { ...d.station, lineName: d.line?.name }, causes, alarm: alarmVm(d.alarm, causes) };
  } catch (e) {
    if (e.code === 'NOT_FOUND') return { serverNow: null, station: null, causes: [], alarm: null };
    throw e;
  }
}

export const openAlarm = (stationId, causeId) => call('openAlarm', { stationId, causeId });
export const resolveAlarm = (alarmId) => call('resolveAlarm', { alarmId });
// -> { channel, token, expiresAt } (subscribe-only token signed by the resolver)
export const getRealtime = () => call('realtimeToken', {});
export const ackAlarm = (alarmId) => call('ackAlarm', { alarmId });
export const createSampleFactory = () => call('createSampleFactory', {});
export const getSettings = () => call('getSettings', {});
// -> { canEdit, limits, lines:[{id,name,stations:[...]}], causes:[{id,label,color,procedure}] }
export const getLayout = () => call('getLayout', {});
// op: { kind: 'line'|'station'|'cause', action: 'add'|'rename'|'remove', id?, lineId?, name?, procedure? } -> new layout
export const editLayout = (op) => call('editLayout', op);
// Pull from Jira Assets (stations edited there) -> { available, changed, skipped, layout }
export const syncAssets = (force = false) => call('syncAssets', { force });
export const saveSettings = (s) => call('saveSettings', s);
// -> raw contract for the work item panel (+ serverNow)
export async function getIssueContext(issueKey) {
  const d = await call('getIssueContext', { issueKey });
  return { ...d, serverNow: ms(d.now) };
}
