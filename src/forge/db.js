// Forge SQL repository. All SQL lives here; the service layer only sees plain objects.
// `exec(query, params)` is injected so the same code runs on Forge SQL or a test double.

const now = () => new Date().toISOString();
const bool = (v) => (v ? 1 : 0);
const num = (v) => (v == null ? null : Number(v));

/** Forge SQL returns DML results as a ResultSetHeader in `rows`. */
export const affectedRows = (res) => Number(res?.rows?.affectedRows ?? res?.rows?.[0]?.affectedRows ?? res?.affectedRows ?? 0);
export const isDuplicate = (e) => /duplicate/i.test(String(e?.message || '') + String(e?.code || '') + String(e?.context?.debug?.message || ''));

const ACTIVE = "('open','acknowledged')";

export function createRepository(exec) {
  const rows = async (q, p = []) => (await exec(q, p)).rows || [];

  const toLine = (r) => ({ id: r.id, name: r.name });
  const toStation = (r) => ({ id: r.id, lineId: r.line_id, name: r.name, position: Number(r.position) });
  const toCause = (r) => ({ id: r.id, label: r.label, color: r.color, procedure: r.procedure_text, confluencePageId: r.confluence_page_id, ...(Number(r.archived) ? { archived: true } : {}) });
  const toAlarm = (r) => ({
    id: r.id,
    stationId: r.station_id,
    lineId: r.line_id,
    causeId: r.cause_id,
    state: r.state,
    level: Number(r.level),
    seq: Number(r.seq),
    openedAt: r.opened_at,
    ackedAt: r.acked_at,
    resolvedAt: r.resolved_at,
    openedBy: r.opened_by,
    ackedBy: r.acked_by,
    resolvedBy: r.resolved_by,
    note: r.note,
    minutes: num(r.minutes),
    issueKey: r.issue_key,
    isDemo: Boolean(Number(r.is_demo)),
  });
  const toEvent = (r) => ({ alarmId: r.alarm_id, seq: Number(r.seq), action: r.action, fromState: r.from_state, toState: r.to_state, level: Number(r.level), at: r.at, actor: r.actor, note: r.note });
  const alarmParams = (a) => [
    a.id, a.stationId, a.lineId, a.causeId, a.state, a.level, a.seq, a.openedAt, a.ackedAt, a.resolvedAt, a.openedBy, a.ackedBy, a.resolvedBy,
    a.note, a.minutes, a.issueKey || null, ['open', 'acknowledged'].includes(a.state) ? a.stationId : null, bool(a.isDemo),
  ];
  const ALARM_COLS = 'id, station_id, line_id, cause_id, state, level, seq, opened_at, acked_at, resolved_at, opened_by, acked_by, resolved_by, note, minutes, issue_key, active_station, is_demo';

  return {
    // ---- meta (settings, realtime secret) ----
    async getMeta(k) {
      const r = await rows('SELECT v FROM app_meta WHERE k = ?', [k]);
      return r[0] ? JSON.parse(r[0].v) : null;
    },
    async setMeta(k, v) {
      await exec('INSERT INTO app_meta (k, v, updated_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v), updated_at = VALUES(updated_at)', [k, JSON.stringify(v), now()]);
    },
    /** Stores `v` only if `k` is absent; returns the stored value (first writer wins). */
    async claimMeta(k, v) {
      await exec('INSERT IGNORE INTO app_meta (k, v, updated_at) VALUES (?, ?, ?)', [k, JSON.stringify(v), now()]);
      return this.getMeta(k);
    },

    // ---- factory layout ----
    async listLines() {
      return (await rows('SELECT * FROM plant_lines ORDER BY id')).map(toLine);
    },
    async listStations(lineId) {
      const r = lineId ? await rows('SELECT * FROM stations WHERE line_id = ? ORDER BY line_id, position', [lineId]) : await rows('SELECT * FROM stations ORDER BY line_id, position');
      return r.map(toStation);
    },
    async getStation(id) {
      const r = await rows('SELECT * FROM stations WHERE id = ?', [id]);
      return r[0] ? toStation(r[0]) : null;
    },
    /** Causes offered on the tablets; `{ all: true }` adds the archived ones (labels of old stops). */
    async listCauses({ all = false } = {}) {
      return (await rows(`SELECT * FROM causes${all ? '' : ' WHERE archived = 0'} ORDER BY position, id`)).map(toCause);
    },
    async getCause(id) {
      const r = await rows('SELECT * FROM causes WHERE id = ?', [id]);
      return r[0] ? toCause(r[0]) : null;
    },
    async upsertLine(l, isDemo = false) {
      await exec('INSERT INTO plant_lines (id, name, is_demo) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name), is_demo = VALUES(is_demo)', [l.id, l.name, bool(isDemo)]);
    },
    async upsertStation(s, isDemo = false) {
      await exec('INSERT INTO stations (id, line_id, name, position, is_demo) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE line_id = VALUES(line_id), name = VALUES(name), position = VALUES(position), is_demo = VALUES(is_demo)', [
        s.id, s.lineId, s.name, s.position || 0, bool(isDemo),
      ]);
    },
    async upsertCause(c, position = 0, isDemo = false) {
      await exec(
        'INSERT INTO causes (id, label, color, procedure_text, confluence_page_id, position, is_demo) VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE label = VALUES(label), color = VALUES(color), procedure_text = VALUES(procedure_text), confluence_page_id = VALUES(confluence_page_id), position = VALUES(position), is_demo = VALUES(is_demo)',
        [c.id, c.label, c.color || null, c.procedure || null, c.confluencePageId || null, position, bool(isDemo)],
      );
    },

    // ---- layout editor ----
    async renameLine(id, name) {
      await exec('UPDATE plant_lines SET name = ? WHERE id = ?', [name, id]);
    },
    /** Removes a line and its stations (the caller checks there is no active stop). Closed stops stay as history. */
    async deleteLine(id) {
      await exec('DELETE FROM stations WHERE line_id = ?', [id]);
      await exec('DELETE FROM plant_lines WHERE id = ?', [id]);
    },
    async renameStation(id, name) {
      await exec('UPDATE stations SET name = ? WHERE id = ?', [name, id]);
    },
    async deleteStation(id) {
      await exec('DELETE FROM stations WHERE id = ?', [id]);
    },
    async updateCause(id, { label, procedure }) {
      await exec('UPDATE causes SET label = ?, procedure_text = ?, archived = 0 WHERE id = ?', [label, procedure ?? null, id]);
    },
    async archiveCause(id) {
      await exec('UPDATE causes SET archived = 1 WHERE id = ?', [id]);
    },
    async deleteCause(id) {
      await exec('DELETE FROM causes WHERE id = ?', [id]);
    },
    /** Stops (any state) that use a cause: an unused cause can be deleted, a used one is archived. */
    async countAlarmsWithCause(id) {
      const r = await rows('SELECT COUNT(*) AS n FROM alarms WHERE cause_id = ?', [id]);
      return Number(r[0]?.n || 0);
    },

    // ---- alarms ----
    /** Inserts a new alarm. Throws a duplicate error if the station already has an active alarm. */
    async insertAlarm(a) {
      await exec(`INSERT INTO alarms (${ALARM_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, alarmParams(a));
    },
    /** Bulk insert of closed alarms (sample history), in batches. */
    async insertAlarms(list) {
      for (let i = 0; i < list.length; i += 40) {
        const chunk = list.slice(i, i + 40);
        const ph = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
        await exec(`INSERT INTO alarms (${ALARM_COLS}) VALUES ${ph}`, chunk.flatMap(alarmParams));
      }
    },
    /** Optimistic update: only applies if the stored seq is still `prevSeq`. Returns true when applied. */
    async updateAlarm(a, prevSeq) {
      const res = await exec(
        'UPDATE alarms SET state = ?, level = ?, seq = ?, acked_at = ?, resolved_at = ?, acked_by = ?, resolved_by = ?, note = ?, minutes = ?, issue_key = ?, active_station = ? WHERE id = ? AND seq = ?',
        [a.state, a.level, a.seq, a.ackedAt, a.resolvedAt, a.ackedBy, a.resolvedBy, a.note, a.minutes, a.issueKey || null, ['open', 'acknowledged'].includes(a.state) ? a.stationId : null, a.id, prevSeq],
      );
      return affectedRows(res) > 0;
    },
    async getAlarmByIssueKey(issueKey) {
      const r = await rows('SELECT * FROM alarms WHERE issue_key = ? ORDER BY opened_at DESC LIMIT 1', [issueKey]);
      return r[0] ? toAlarm(r[0]) : null;
    },
    async setCausePage(id, pageId) {
      await exec('UPDATE causes SET confluence_page_id = ? WHERE id = ?', [pageId, id]);
    },
    async setIssueKey(id, issueKey) {
      await exec('UPDATE alarms SET issue_key = ? WHERE id = ?', [issueKey, id]);
    },
    async getAlarm(id) {
      const r = await rows('SELECT * FROM alarms WHERE id = ?', [id]);
      return r[0] ? toAlarm(r[0]) : null;
    },
    async activeAlarmForStation(stationId) {
      const r = await rows('SELECT * FROM alarms WHERE active_station = ?', [stationId]);
      return r[0] ? toAlarm(r[0]) : null;
    },
    async listActiveAlarms(lineId) {
      const r = lineId
        ? await rows(`SELECT * FROM alarms WHERE state IN ${ACTIVE} AND line_id = ? ORDER BY opened_at`, [lineId])
        : await rows(`SELECT * FROM alarms WHERE state IN ${ACTIVE} ORDER BY opened_at`);
      return r.map(toAlarm);
    },
    async listOpenAlarms() {
      return (await rows("SELECT * FROM alarms WHERE state = 'open' ORDER BY opened_at")).map(toAlarm);
    },
    async listRecentForStation(stationId, limit = 5) {
      const r = await rows(`SELECT * FROM alarms WHERE station_id = ? AND state NOT IN ${ACTIVE} ORDER BY opened_at DESC LIMIT ${Number(limit) | 0}`, [stationId]);
      return r.map(toAlarm);
    },
    async listAlarmsSince(since, lineId) {
      const r = lineId
        ? await rows('SELECT * FROM alarms WHERE opened_at >= ? AND line_id = ? ORDER BY opened_at', [since, lineId])
        : await rows('SELECT * FROM alarms WHERE opened_at >= ? ORDER BY opened_at', [since]);
      return r.map(toAlarm);
    },
    /** Pareto straight from SQL: closed stops per cause since `since`. */
    async paretoSince(since, lineId) {
      const where = `opened_at >= ? AND state = 'resolved'${lineId ? ' AND line_id = ?' : ''}`;
      const r = await rows(`SELECT cause_id, COUNT(*) AS stops, COALESCE(SUM(minutes), 0) AS minutes FROM alarms WHERE ${where} GROUP BY cause_id ORDER BY minutes DESC`, lineId ? [since, lineId] : [since]);
      return r.map((x) => ({ causeId: x.cause_id, stops: Number(x.stops), minutes: Math.round(Number(x.minutes) * 10) / 10 }));
    },

    // ---- events ----
    /** Insert-only. Throws a duplicate error if another change already took this seq. */
    async appendEvent(e) {
      await exec('INSERT INTO alarm_events (alarm_id, seq, action, from_state, to_state, level, at, actor, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
        e.alarmId, e.seq, e.action, e.fromState, e.toState, e.level, e.at, e.actor, e.note,
      ]);
    },
    async getEvents(alarmId) {
      return (await rows('SELECT * FROM alarm_events WHERE alarm_id = ? ORDER BY seq', [alarmId])).map(toEvent);
    },

    // ---- sample data ----
    /** Removes the sample data: its rows and every closed stop raised on a sample station (open stops stay). */
    async deleteDemo() {
      const doomed = `is_demo = 1 OR (state NOT IN ${ACTIVE} AND station_id IN (SELECT id FROM stations WHERE is_demo = 1))`;
      await exec(`DELETE FROM alarm_events WHERE alarm_id IN (SELECT id FROM alarms WHERE ${doomed})`);
      await exec(`DELETE FROM alarms WHERE ${doomed}`);
      await exec('DELETE FROM stations WHERE is_demo = 1');
      await exec('DELETE FROM plant_lines WHERE is_demo = 1');
      await exec('DELETE FROM causes WHERE is_demo = 1');
    },
  };
}
