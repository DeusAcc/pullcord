// In-memory doubles for the repository and adapters (same interface as src/forge/db.js and src/forge/atlassian.js).
const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));
const dup = () => Object.assign(new Error("Duplicate entry for key 'PRIMARY'"), { code: 'ER_DUP_ENTRY' });
const ACTIVE = ['open', 'acknowledged'];

export function memoryRepo() {
  const s = { meta: new Map(), lines: new Map(), stations: new Map(), causes: new Map(), alarms: new Map(), events: [] };
  const alarms = () => [...s.alarms.values()].sort((a, b) => a.openedAt.localeCompare(b.openedAt));
  return {
    _s: s,
    async getMeta(k) { return s.meta.has(k) ? clone(s.meta.get(k)) : null; },
    async setMeta(k, v) { s.meta.set(k, clone(v)); },
    async claimMeta(k, v) { if (!s.meta.has(k)) s.meta.set(k, clone(v)); return clone(s.meta.get(k)); },
    async listLines() { return [...s.lines.values()].sort((a, b) => a.id.localeCompare(b.id)).map(({ isDemo, ...l }) => clone(l)); },
    async listStations(lineId) {
      return [...s.stations.values()].filter((x) => !lineId || x.lineId === lineId).sort((a, b) => a.lineId.localeCompare(b.lineId) || a.position - b.position).map(({ isDemo, ...x }) => clone(x));
    },
    async getStation(id) { const x = s.stations.get(id); if (!x) return null; const { isDemo, ...r } = x; return clone(r); },
    async listCauses({ all = false } = {}) { return [...s.causes.values()].filter((c) => all || !c.archived).sort((a, b) => a.position - b.position).map(({ isDemo, position, ...c }) => clone(c)); },
    async getCause(id) { const x = s.causes.get(id); if (!x) return null; const { isDemo, position, ...r } = x; return clone(r); },
    async upsertLine(l, isDemo = false) { s.lines.set(l.id, { ...clone(l), isDemo }); },
    async upsertStation(x, isDemo = false) { s.stations.set(x.id, { ...clone(x), isDemo }); },
    async upsertCause(c, position = 0, isDemo = false) { const old = s.causes.get(c.id); s.causes.set(c.id, { ...clone(c), position, isDemo, ...(old?.archived ? { archived: true } : {}) }); },
    async renameLine(id, name) { if (s.lines.has(id)) s.lines.get(id).name = name; },
    async deleteLine(id) { for (const [k, v] of s.stations) if (v.lineId === id) s.stations.delete(k); s.lines.delete(id); },
    async renameStation(id, name) { if (s.stations.has(id)) s.stations.get(id).name = name; },
    async deleteStation(id) { s.stations.delete(id); },
    async updateCause(id, { label, procedure }) { const c = s.causes.get(id); if (c) { c.label = label; c.procedure = procedure ?? null; delete c.archived; } },
    async archiveCause(id) { if (s.causes.has(id)) s.causes.get(id).archived = true; },
    async deleteCause(id) { s.causes.delete(id); },
    async countAlarmsWithCause(id) { return [...s.alarms.values()].filter((a) => a.causeId === id).length; },
    async insertAlarm(a) {
      if (s.alarms.has(a.id)) throw dup();
      if (ACTIVE.includes(a.state) && [...s.alarms.values()].some((x) => x.stationId === a.stationId && ACTIVE.includes(x.state))) throw dup();
      s.alarms.set(a.id, { isDemo: false, ...clone(a) });
    },
    async insertAlarms(list) { for (const a of list) await this.insertAlarm(a); },
    async updateAlarm(a, prevSeq) {
      const cur = s.alarms.get(a.id);
      if (!cur || cur.seq !== prevSeq) return false;
      s.alarms.set(a.id, { ...cur, ...clone(a) });
      return true;
    },
    async setIssueKey(id, k) { s.alarms.get(id).issueKey = k; },
    async getAlarmByIssueKey(k) { return clone([...s.alarms.values()].filter((a) => a.issueKey === k).sort((x, y) => (x.openedAt < y.openedAt ? 1 : -1))[0] || null); },
    async setCausePage(id, pageId) { s.causes.get(id).confluencePageId = pageId; },
    async getAlarm(id) { return clone(s.alarms.get(id) || null); },
    async activeAlarmForStation(id) { return clone(alarms().find((a) => a.stationId === id && ACTIVE.includes(a.state)) || null); },
    async listActiveAlarms(lineId) { return alarms().filter((a) => ACTIVE.includes(a.state) && (!lineId || a.lineId === lineId)).map(clone); },
    async listOpenAlarms() { return alarms().filter((a) => a.state === 'open').map(clone); },
    async listRecentForStation(id, limit = 5) { return alarms().filter((a) => a.stationId === id && !ACTIVE.includes(a.state)).reverse().slice(0, limit).map(clone); },
    async listAlarmsSince(since, lineId) { return alarms().filter((a) => a.openedAt >= since && (!lineId || a.lineId === lineId)).map(clone); },
    async appendEvent(e) {
      if (s.events.some((x) => x.alarmId === e.alarmId && x.seq === e.seq)) throw dup();
      s.events.push(clone(e));
    },
    async getEvents(id) { return s.events.filter((e) => e.alarmId === id).sort((a, b) => a.seq - b.seq).map(clone); },
    async deleteDemo() {
      for (const [k, v] of s.alarms) if (!['open', 'acknowledged'].includes(v.state) && s.stations.get(v.stationId)?.isDemo) s.alarms.delete(k);
      for (const m of ['lines', 'stations', 'causes', 'alarms']) for (const [k, v] of s[m]) if (v.isDemo) s[m].delete(k);
      s.events = s.events.filter((e) => s.alarms.has(e.alarmId));
    },
  };
}

export function fakeJira({ failCreate = false } = {}) {
  const issues = new Map();
  const comments = [];
  let n = 0;
  return {
    issues,
    comments,
    transitions: [],
    async baseUrl() { return 'https://site.example'; },
    async createIssue(f) {
      if (failCreate) throw Object.assign(new Error('Create work item failed (400)'), { status: 400 });
      n += 1;
      const key = `${f.projectKey}-${n}`;
      issues.set(key, { ...clone(f), key });
      return { key, id: String(10000 + n) };
    },
    async setProperty(k, v) { issues.get(k).property = clone(v); },
    async getProperty(k) { return clone(issues.get(k)?.property ?? null); },
    async addComment(k, text) { comments.push({ key: k, text }); },
    async transitionToDone(k) { this.transitions.push(k); return true; },
    async listProjects() { return [{ key: 'OPS', name: 'Operations' }]; },
    admin: true,
    canEdit: true,
    me: 'u-rovo',
    async isAdmin() { return this.admin; },
    async myself() { return this.me ? { accountId: this.me } : null; },
    async userCan(issueKey, permission) { return permission === 'EDIT_ISSUES' ? this.canEdit : true; },
    async assignableUsers() { return [{ accountId: 'u1', displayName: 'Dana Lead', avatarUrl: null }]; },
  };
}

export function fakeConfluence({ fail = false } = {}) {
  const pages = new Map();
  return {
    pages,
    async publishProcedures(items) {
      if (fail) throw new Error('confluence not installed');
      const out = new Map();
      for (const it of items) { const id = String(900 + pages.size); pages.set(id, clone(it)); out.set(it.causeId, id); }
      return out;
    },
  };
}

export function fakeRealtime({ fail = false } = {}) {
  const published = [];
  return {
    published,
    async subscribeToken(channel) { return { channel, token: 'tok', expiresAt: '2030-01-01T00:00:00.000Z' }; },
    async publish(channel, payload) { if (fail) throw new Error('rt down'); published.push({ channel, payload: clone(payload) }); },
  };
}

export function fakeQueue() {
  const pushed = [];
  return { pushed, async push(body, delay) { pushed.push({ body: clone(body), delay }); } };
}

/** Jira Assets double: objects in memory, same interface as src/forge/assets.js. `available: false` = no JSM. */
export function fakeAssets({ available = true, fail = false } = {}) {
  const objects = new Map();
  let n = 100;
  const cfg = { workspaceId: 'ws1', schemaId: '7', schemaKey: 'PULLCORD', line: { typeId: '1', attrs: { name: 'n', id: 'i' } }, station: { typeId: '2', attrs: { name: 'n', id: 'i', line: 'l', position: 'p' } } };
  const guard = () => { if (fail) throw Object.assign(new Error('Assets down'), { status: 503 }); };
  const save = (objectId, type, fields) => {
    const id = objectId || String(++n);
    objects.set(id, { objectId: id, key: `PULLCORD-${id}`, type, ...clone(fields) });
    return { objectId: id, key: `PULLCORD-${id}` };
  };
  return {
    objects,
    setupCalls: 0,
    async setup(cached) { guard(); this.setupCalls++; return available ? clone(cached || cfg) : null; },
    async list() {
      guard();
      const of = (t) => [...objects.values()].filter((o) => o.type === t).map(({ type, ...o }) => clone(o));
      return { lines: of('line').map(({ lineObjectId, position, ...o }) => o), stations: of('station') };
    },
    async createLine(c, l) { guard(); return save(null, 'line', { id: l.id, name: l.name }); },
    async updateLine(c, oid, l) { guard(); return save(oid, 'line', { id: l.id, name: l.name }); },
    async createStation(c, s, lineObjectId) { guard(); return save(null, 'station', { id: s.id, name: s.name, lineObjectId: lineObjectId || null, position: s.position ?? null }); },
    async updateStation(c, oid, s, lineObjectId) { guard(); return save(oid, 'station', { id: s.id, name: s.name, lineObjectId: lineObjectId || null, position: s.position ?? null }); },
    async remove(c, oid) { guard(); objects.delete(oid); },
    // test helpers: what an admin does in the Assets screens
    byId(id) { return [...objects.values()].find((o) => o.id === id); },
    edit(id, patch) { Object.assign(this.byId(id), patch); },
    add(type, fields) { return save(null, type, { id: null, ...fields }).objectId; },
  };
}

/** A full dependency set with a controllable clock. */
export function fakeDeps(opts = {}) {
  let t = Date.parse(opts.now || '2026-11-17T08:00:00.000Z');
  let id = 0;
  return {
    repo: memoryRepo(),
    jira: fakeJira(opts),
    confluence: fakeConfluence(opts),
    ...(opts.assets ? { assets: fakeAssets(opts.assets) } : {}),
    realtime: fakeRealtime(opts),
    queue: fakeQueue(),
    now: () => new Date(t).toISOString(),
    newId: () => `id${String(++id).padStart(4, '0')}`,
    advance(seconds) { t += seconds * 1000; },
  };
}
