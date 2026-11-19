// Jira Assets adapter (Forge, runs as the app): creates the Pullcord object schema once, then reads and writes the
// "Production line" and "Station" objects. Product API only (requestJira), so the app keeps no egress.
// `setup` returns null when the site has no Assets (no Jira Service Management): the app then keeps the layout in
// Forge SQL alone.

import api, { route } from '@forge/api';
import { ASSETS_SCHEMA as S } from '../core/assets.js';

// As the app first; on 403 again as the signed-in admin (Assets lets only its administrators create a schema, and
// the app account is not one). Without a user (sweep) the 403 stands and the next page visit completes the job.
async function call(path, method = 'GET', body) {
  const opts = () => ({
    method,
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let res = await api.asApp().requestJira(path, opts());
  if (res.status === 403) res = (await Promise.resolve().then(() => api.asUser().requestJira(path, opts())).catch(() => null)) || res;
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`Assets ${method} failed (${res.status}): ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}

const value = (o, attrId) => o.attributes?.find((a) => String(a.objectTypeAttributeId) === String(attrId))?.objectAttributeValues?.[0];
const attrs = (pairs) => pairs.filter(([id]) => id).map(([id, v]) => ({ objectTypeAttributeId: String(id), objectAttributeValues: v == null || v === '' ? [] : [{ value: String(v) }] }));

export const assets = {
  /** Finds the workspace and makes sure schema, object types and attributes exist. Cached by the caller. */
  async setup(cached) {
    if (cached?.workspaceId && cached?.station?.attrs?.line && cached?.line?.attrs?.id) return cached;
    let ws;
    try {
      ws = (await call(route`/rest/servicedeskapi/assets/workspace`))?.values?.[0]?.workspaceId;
    } catch (e) {
      if ([401, 403, 404].includes(e.status)) return null;
      throw e;
    }
    if (!ws) return null;
    const base = (strings, ...v) => route([`/jsm/assets/workspace/`, ...strings.map((s, i) => (i === 0 ? `/v1${s}` : s))], ws, ...v);

    const schemas = (await call(base`/objectschema/list?maxResults=100`))?.values || [];
    const schema = schemas.find((x) => x.objectSchemaKey === S.key)
      || (await call(base`/objectschema/create`, 'POST', { name: S.name, objectSchemaKey: S.key, description: S.description }));
    const types = (await call(base`/objectschema/${schema.id}/objecttypes/flat`)) || [];
    let icons;
    const iconFor = async (names) => {
      icons ||= (await call(base`/icon/global`)) || [];
      return (names.map((n) => icons.find((i) => i.name === n)).find(Boolean) || icons[0])?.id;
    };
    const ensureType = async (def) => types.find((t) => t.name === def.name)
      || call(base`/objecttype/create`, 'POST', { name: def.name, iconId: await iconFor(def.icons), objectSchemaId: String(schema.id), description: `Pullcord ${def.name.toLowerCase()}` });
    const lineType = await ensureType(S.line);
    const stationType = await ensureType(S.station);
    const ensureAttrs = async (typeId, wanted) => {
      const have = (await call(base`/objecttype/${typeId}/attributes`)) || [];
      const ids = { name: have.find((a) => a.label)?.id || have.find((a) => a.name === 'Name')?.id };
      for (const [k, def] of Object.entries(wanted)) {
        const found = have.find((a) => a.name === def.name);
        ids[k] = (found || (await call(base`/objecttypeattribute/${typeId}`, 'POST', { name: def.name, description: def.description, ...def.body })))?.id;
      }
      return ids;
    };
    const lineAttrs = await ensureAttrs(lineType.id, { id: { name: S.line.idAttr, description: 'Id used by Pullcord (L1, L2…). Leave empty on a new line: Pullcord fills it.', body: { type: 0, defaultTypeId: 0, uniqueAttribute: true } } });
    let refType;
    const refTypeId = async () => {
      refType ||= ((await call(base`/config/referencetype`)) || []).sort((a, b) => (b.name === 'Reference') - (a.name === 'Reference'))[0];
      return refType?.id;
    };
    const stationWanted = {
      id: { name: S.station.idAttr, description: 'Id used by Pullcord (L1-S3…). Leave empty on a new station: Pullcord fills it.', body: { type: 0, defaultTypeId: 0, uniqueAttribute: true } },
      line: { name: S.station.lineAttr, description: 'The production line of the station.', body: { type: 1, typeValue: String(lineType.id) } },
      position: { name: S.station.positionAttr, description: 'Order on the board, left to right.', body: { type: 0, defaultTypeId: 1 } },
    };
    const have = (await call(base`/objecttype/${stationType.id}/attributes`)) || [];
    if (!have.some((a) => a.name === S.station.lineAttr)) stationWanted.line.body.additionalValue = await refTypeId();
    const stationAttrs = await ensureAttrs(stationType.id, stationWanted);
    return {
      workspaceId: ws,
      schemaId: String(schema.id),
      schemaKey: schema.objectSchemaKey,
      line: { typeId: String(lineType.id), attrs: lineAttrs },
      station: { typeId: String(stationType.id), attrs: stationAttrs },
    };
  },

  /** Every line and station object of the schema. */
  async list(cfg) {
    const base = (strings, ...v) => route([`/jsm/assets/workspace/`, ...strings.map((s, i) => (i === 0 ? `/v1${s}` : s))], cfg.workspaceId, ...v);
    const aql = async (typeId) => {
      const out = [];
      for (let start = 0; ; start += 100) {
        const r = await call(base`/object/aql?startAt=${start}&maxResults=100&includeAttributes=true`, 'POST', { qlQuery: `objectTypeId = ${Number(typeId)}` });
        out.push(...(r?.values || []));
        if (!r?.values?.length || r.isLast !== false || out.length >= 500) return out;
      }
    };
    const [l, s] = await Promise.all([aql(cfg.line.typeId), aql(cfg.station.typeId)]);
    const a = cfg.station.attrs;
    return {
      lines: l.map((o) => ({ objectId: String(o.id), key: o.objectKey, id: value(o, cfg.line.attrs.id)?.value?.trim() || null, name: String(o.label || '').trim() })),
      stations: s.map((o) => {
        const pos = Number(value(o, a.position)?.value);
        return {
          objectId: String(o.id),
          key: o.objectKey,
          id: value(o, a.id)?.value?.trim() || null,
          name: String(o.label || '').trim(),
          lineObjectId: value(o, a.line)?.referencedObject?.id != null ? String(value(o, a.line).referencedObject.id) : null,
          position: Number.isFinite(pos) && value(o, a.position)?.value !== '' ? pos : null,
        };
      }),
    };
  },

  async createLine(cfg, line) {
    return saveObject(cfg, null, cfg.line.typeId, attrs([[cfg.line.attrs.name, line.name], [cfg.line.attrs.id, line.id]]));
  },
  async updateLine(cfg, objectId, line) {
    return saveObject(cfg, objectId, cfg.line.typeId, attrs([[cfg.line.attrs.name, line.name], [cfg.line.attrs.id, line.id]]));
  },
  async createStation(cfg, s, lineObjectId) {
    const a = cfg.station.attrs;
    return saveObject(cfg, null, cfg.station.typeId, attrs([[a.name, s.name], [a.id, s.id], [a.line, lineObjectId], [a.position, s.position]]));
  },
  async updateStation(cfg, objectId, s, lineObjectId) {
    const a = cfg.station.attrs;
    return saveObject(cfg, objectId, cfg.station.typeId, attrs([[a.name, s.name], [a.id, s.id], [a.line, lineObjectId], [a.position, s.position]]));
  },
  async remove(cfg, objectId) {
    await call(route`/jsm/assets/workspace/${cfg.workspaceId}/v1/object/${objectId}`, 'DELETE');
  },
};

async function saveObject(cfg, objectId, objectTypeId, attributes) {
  const body = { objectTypeId: String(objectTypeId), attributes };
  const o = objectId
    ? await call(route`/jsm/assets/workspace/${cfg.workspaceId}/v1/object/${objectId}`, 'PUT', body)
    : await call(route`/jsm/assets/workspace/${cfg.workspaceId}/v1/object/create`, 'POST', body);
  return { objectId: String(o?.id ?? objectId), key: o?.objectKey || null };
}
