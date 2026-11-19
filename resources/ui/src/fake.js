// Fake resolver used only outside Forge (local vite preview): answers in the contract's raw shapes
// (docs/contratto.md), so the real adapter in api.js is what gets exercised.
const min = 60000;
const iso = (t) => new Date(t).toISOString();
const t0 = Date.now();
const causes = [
  ['material-missing', 'Material missing'], ['machine-fault', 'Machine fault'], ['quality-issue', 'Quality issue'],
  ['safety', 'Safety'], ['tooling', 'Tooling / changeover'], ['other', 'Other / need help'],
].map(([id, label]) => ({ id, label, color: null, procedure: id === 'material-missing' ? 'Call the line feeder on channel 2. Check the kanban card and the supermarket slot. If the part is not in the supermarket, escalate to logistics and record the part number.' : null, confluencePageId: null }));
const lines = [{ id: 'L1', name: 'Line 1 · Body assembly' }, { id: 'L2', name: 'Line 2 · Final assembly' }];
const names = { L1: ['Press load', 'Spot weld A', 'Spot weld B', 'Sealing', 'Inspection', 'Unload'], L2: ['Harness', 'Dashboard', 'Seats', 'Wheels', 'Fluids', 'End of line'] };
const stations = lines.flatMap((l) => names[l.id].map((name, i) => ({ id: `${l.id}-S${i + 1}`, lineId: l.id, name, position: i + 1 })));
const alarms = {};
const mk = (stationId, causeId, agoMin, extra = {}) => {
  const s = stations.find((x) => x.id === stationId);
  alarms[stationId] = { id: 'a-' + stationId, stationId, lineId: s.lineId, causeId, state: 'open', level: 0, seq: 1, openedAt: iso(t0 - agoMin * min), ackedAt: null, resolvedAt: null, openedBy: null, ackedBy: null, resolvedBy: null, note: null, minutes: null, nextEscalationAt: null, issueKey: 'PULL-' + (40 + Object.keys(alarms).length), issueUrl: null, ...extra };
};
mk('L1-S3', 'material-missing', 2.4);
mk('L2-S2', 'machine-fault', 7.1, { state: 'acknowledged', level: 1, ackedAt: iso(t0 - 3 * min), ackedBy: 'Maria Rossi' });
mk('L2-S5', 'quality-issue', 11.5, { level: 2 });
const q0 = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
if (q0.get('fake') === 'one') { delete alarms['L2-S2']; delete alarms['L2-S5']; Object.assign(alarms['L1-S3'], { level: 1, nextEscalationAt: iso(t0 + 4 * min) }); }

const q = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
const ok = (data) => ({ ok: true, data });
export async function call(name, p) {
  await new Promise((r) => setTimeout(r, 120));
  if (q.get('fake') === 'unconfigured') return { ok: false, code: 'NOT_CONFIGURED', error: 'Pullcord is not configured' };
  if (q.get('fake') === 'error') return { ok: false, code: 'INTERNAL', error: 'Forge SQL timed out' };
  const now = iso(Date.now());
  const withAlarm = (s) => ({ ...s, alarm: alarms[s.id] || null });
  switch (name) {
    case 'getBoard': return ok({ now, lines: q.get('fake') === 'empty' ? [] : lines, causes, stations: stations.map(withAlarm), openAlarms: Object.values(alarms), today: { stops: 9, minutes: 46 } });
    case 'getStats': return ok({ now, pareto: [], byShift: [{ ...shiftKey(), stops: 7, minutes: 38.5 }] });
    case 'getStation': {
      const s = stations.find((x) => x.id === p.stationId);
      if (!s) return { ok: false, code: 'NOT_FOUND', error: 'No such station' };
      return ok({ now, station: s, line: lines.find((l) => l.id === s.lineId), causes, alarm: alarms[s.id] || null, recent: [] });
    }
    case 'openAlarm': if (!alarms[p.stationId]) mk(p.stationId, p.causeId, 0); return ok({ now, alarm: alarms[p.stationId], created: true });
    case 'resolveAlarm': for (const k of Object.keys(alarms)) if (alarms[k].id === p.alarmId) delete alarms[k]; return ok({ now, alarm: null });
    case 'getLayout': return ok({ canEdit: true, limits: { lines: 4, stationsPerLine: 8, causes: 8 }, lines: lines.map((l) => ({ ...l, stations: stations.filter((s) => s.lineId === l.id) })), causes });
    case 'syncAssets': return ok({ available: false, layout: { canEdit: true, limits: { lines: 4, stationsPerLine: 8, causes: 8 }, lines: lines.map((l) => ({ ...l, stations: stations.filter((s) => s.lineId === l.id) })), causes } });
    case 'editLayout': return { ok: false, code: 'FORBIDDEN', error: 'Preview data: changes are not saved' };
    case 'realtimeToken': return ok({ channel: null, token: null, expiresAt: null });
    default: return { ok: false, code: 'BAD_INPUT', error: 'unknown ' + name };
  }
}
let shiftKey = () => ({});
export const setShiftKey = (f) => { shiftKey = f; };
