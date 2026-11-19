// Jira Assets as the home of the factory layout (pure): the object schema Pullcord keeps one "Production line" and
// one "Station" object per line/station, so the stations are configuration items next to the rest of the plant.
// Forge SQL keeps a copy (alarms point at station ids and the board must answer in milliseconds without Assets).
//
// planSync compares the two and returns the operations that make them equal:
// - mode 'pull' (Assets wins): names, lines and positions edited in Assets reach the app; objects created in Assets
//   become stations (they get a Station ID); objects deleted in Assets remove the station, unless a stop is running
//   there (then the object is put back). Rows Assets has never seen (sample data, edits made while Assets was
//   unreachable) are created in Assets.
// - mode 'push' (the app wins): after an edit in the app, Assets gets the same names, lines and positions, and
//   loses the objects of stations removed in the app.
// `known` = ids that were in both at the end of the last sync: it tells "deleted in Assets" from "never synced".

import { nextId } from './layout.js';

export const ASSETS_SCHEMA = {
  key: 'PULLCORD',
  name: 'Pullcord',
  description: 'Andon lines and stations of Pullcord, in sync with the app.', // Assets limit: short
  line: { name: 'Production line', icons: ['Factory', 'Building'], idAttr: 'Line ID' },
  station: { name: 'Station', icons: ['Gears', 'Engineering', 'Factory'], idAttr: 'Station ID', lineAttr: 'Line', positionAttr: 'Position' },
};

const emptyKnown = () => ({ lines: {}, stations: {} });

/**
 * @param mode 'pull' | 'push'
 * @param sql { lines: [{id,name}], stations: [{id,lineId,name,position}] }
 * @param assets { lines: [{objectId,key,id,name}], stations: [{objectId,key,id,name,lineObjectId,position}] }
 * @param known { lines: {id: ref}, stations: {id: ref} } from the last sync
 * @param activeStations ids of stations with a stop in progress
 * @param limits { lines, stationsPerLine }
 * @returns { sql: ops[], assets: ops[], skipped: string[], keep: { lines: Set, stations: Set } }
 */
export function planSync({ mode, sql, assets, known = emptyKnown(), activeStations = [], limits = { lines: 4, stationsPerLine: 8 } }) {
  const out = { sql: [], assets: [], skipped: [] };
  const busy = new Set(activeStations);
  const was = { lines: new Set(Object.keys(known?.lines || {})), stations: new Set(Object.keys(known?.stations || {})) };
  const sqlLines = new Map(sql.lines.map((l) => [l.id, l]));
  const sqlStations = new Map(sql.stations.map((s) => [s.id, s]));

  // Objects created in Assets have no id yet: give them one (written back to the object).
  const takenLines = [...sqlLines.keys(), ...assets.lines.map((a) => a.id).filter(Boolean)];
  const aLines = assets.lines.map((a) => {
    if (a.id || mode === 'push') return a;
    const id = nextId('L', takenLines);
    takenLines.push(id);
    out.assets.push({ op: 'updateLine', objectId: a.objectId, line: { id, name: a.name } });
    return { ...a, id };
  });
  const lineOfObject = new Map(aLines.filter((a) => a.id).map((a) => [a.objectId, a.id]));
  const aLineById = new Map(aLines.filter((a) => a.id).map((a) => [a.id, a]));
  const takenStations = [...sqlStations.keys(), ...assets.stations.map((a) => a.id).filter(Boolean)];
  const aStations = assets.stations.map((a) => ({ ...a, lineId: lineOfObject.get(a.lineObjectId) || null }));
  const aStationById = new Map(aStations.filter((a) => a.id).map((a) => [a.id, a]));
  const finalLines = new Set(sqlLines.keys());
  const finalStations = new Set(sqlStations.keys());

  if (mode === 'pull') {
    // ---- lines ----
    for (const a of aLines) {
      const s = sqlLines.get(a.id);
      if (s) {
        if (s.name !== a.name && a.name) out.sql.push({ op: 'renameLine', id: a.id, name: a.name });
      } else if (finalLines.size >= limits.lines) {
        out.skipped.push(`${a.name}: the board shows up to ${limits.lines} lines`);
      } else {
        out.sql.push({ op: 'upsertLine', line: { id: a.id, name: a.name || a.id } });
        finalLines.add(a.id);
      }
    }
    const goneLines = new Set();
    for (const l of sql.lines) {
      if (aLineById.has(l.id)) continue;
      const busyHere = sql.stations.some((s) => s.lineId === l.id && busy.has(s.id));
      if (was.lines.has(l.id) && !busyHere) {
        out.sql.push({ op: 'deleteLine', id: l.id });
        finalLines.delete(l.id);
        goneLines.add(l.id);
        for (const s of sql.stations) if (s.lineId === l.id) finalStations.delete(s.id);
      } else {
        if (busyHere) out.skipped.push(`${l.name}: a stop is in progress, the line was put back in Assets`);
        out.assets.push({ op: 'createLine', line: l });
      }
    }
    // ---- stations ----
    const perLine = new Map();
    for (const id of finalStations) {
      const s = sqlStations.get(id);
      perLine.set(s.lineId, (perLine.get(s.lineId) || 0) + 1);
    }
    for (const a of aStations) {
      if (!a.lineId || !finalLines.has(a.lineId)) {
        out.skipped.push(`${a.name || a.key}: pick a production line for this station in Assets`);
        continue;
      }
      let id = a.id;
      if (!id) {
        id = nextId(`${a.lineId}-S`, takenStations);
        takenStations.push(id);
      }
      const s = sqlStations.get(id);
      const sameLineCount = perLine.get(a.lineId) || 0;
      if (!s && sameLineCount >= limits.stationsPerLine) {
        out.skipped.push(`${a.name}: a line shows up to ${limits.stationsPerLine} stations`);
        continue;
      }
      const position = Number.isFinite(a.position) ? a.position : s?.position ?? sameLineCount + 1;
      const next = { id, lineId: a.lineId, name: a.name || s?.name || id, position };
      if (!a.id) out.assets.push({ op: 'updateStation', objectId: a.objectId, station: next });
      if (!s || s.name !== next.name || s.lineId !== next.lineId || s.position !== next.position) {
        out.sql.push({ op: 'upsertStation', station: next });
        if (!s) perLine.set(a.lineId, sameLineCount + 1);
        else if (s.lineId !== next.lineId) {
          perLine.set(s.lineId, (perLine.get(s.lineId) || 1) - 1);
          perLine.set(next.lineId, sameLineCount + 1);
        }
      }
      finalStations.add(id);
      aStationById.set(id, { ...a, id });
    }
    for (const s of sql.stations) {
      if (aStationById.has(s.id) || goneLines.has(s.lineId)) continue;
      if (was.stations.has(s.id) && !busy.has(s.id)) {
        out.sql.push({ op: 'deleteStation', id: s.id });
        finalStations.delete(s.id);
      } else {
        if (busy.has(s.id) && was.stations.has(s.id)) out.skipped.push(`${s.name}: a stop is in progress, the station was put back in Assets`);
        out.assets.push({ op: 'createStation', station: s });
      }
    }
  } else {
    // push: SQL is right, Assets follows
    for (const l of sql.lines) {
      const a = aLineById.get(l.id);
      if (!a) out.assets.push({ op: 'createLine', line: l });
      else if (a.name !== l.name) out.assets.push({ op: 'updateLine', objectId: a.objectId, line: l });
    }
    for (const a of aLines) if (a.id && !sqlLines.has(a.id) && was.lines.has(a.id)) out.assets.push({ op: 'deleteObject', objectId: a.objectId, what: `line ${a.id}` });
    for (const s of sql.stations) {
      const a = aStationById.get(s.id);
      if (!a) out.assets.push({ op: 'createStation', station: s });
      else if (a.name !== s.name || a.lineId !== s.lineId || a.position !== s.position) out.assets.push({ op: 'updateStation', objectId: a.objectId, station: s });
    }
    for (const a of aStations) if (a.id && !sqlStations.has(a.id) && was.stations.has(a.id)) out.assets.push({ op: 'deleteObject', objectId: a.objectId, what: `station ${a.id}` });
  }
  out.keep = { lines: finalLines, stations: finalStations };
  return out;
}

/** Link to an object (or the schema) in the Assets screens of the site. */
export function assetsUrl(baseUrl, { schemaId, objectId } = {}) {
  if (!baseUrl) return null;
  if (objectId) return `${baseUrl}/jira/assets/object/${objectId}`;
  return schemaId ? `${baseUrl}/jira/assets/object-schema/${schemaId}` : null;
}
