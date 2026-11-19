// Thin adapters over Jira REST and Forge Realtime. The service layer receives these as `deps`, so tests swap them
// for fakes (test/fakes/memory.js). Jira writes run as the app: the andon must work for every operator on the
// floor, and the resolver checks Jira permissions itself where it matters (settings, sample data).

import api, { route } from '@forge/api';
import { publishGlobal, signRealtimeToken } from '@forge/realtime';
import { isCallablePerson } from '../core/people.js';

async function json(res, what) {
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`${what} failed (${res.status}): ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}
const send = (method, body) => ({ method, headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const adf = (text) => ({ type: 'doc', version: 1, content: String(text).split('\n').map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })) });

let baseUrl;

export const jira = {
  async baseUrl() {
    if (!baseUrl) baseUrl = (await json(await api.asApp().requestJira(route`/rest/api/3/serverInfo`), 'Server info'))?.baseUrl || '';
    return baseUrl;
  },
  async createIssue({ projectKey, issueTypeName, summary, description, property }) {
    const body = {
      fields: { project: { key: projectKey }, issuetype: { name: issueTypeName }, summary, description: adf(description), labels: ['pullcord'] },
      properties: [{ key: 'pullcord', value: property }],
    };
    return json(await api.asApp().requestJira(route`/rest/api/3/issue`, send('POST', body)), 'Create work item');
  },
  async setProperty(issueKey, value) {
    return json(await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/properties/pullcord`, send('PUT', value)), `Set property on ${issueKey}`);
  },
  async getProperty(issueKey) {
    return (await json(await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/properties/pullcord`), `Read property on ${issueKey}`))?.value ?? null;
  },
  async addComment(issueKey, text) {
    return json(await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, send('POST', { body: adf(text) })), `Comment on ${issueKey}`);
  },
  /** Moves the work item to the first transition whose target status is in the "done" category (best effort). */
  async transitionToDone(issueKey) {
    const data = await json(await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/transitions`), `Transitions of ${issueKey}`);
    const t = (data?.transitions || []).find((x) => x.to?.statusCategory?.key === 'done');
    if (!t) return false;
    await json(await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, send('POST', { transition: { id: t.id } })), `Transition ${issueKey}`);
    return true;
  },
  /** Projects the current user can browse (for the settings screen). */
  async listProjects() {
    const data = await json(await api.asUser().requestJira(route`/rest/api/3/project/search?maxResults=100&orderBy=name`), 'List projects');
    return (data?.values || []).map((p) => ({ key: p.key, name: p.name }));
  },
  /** "Who to call" fallback (Teamwork Graph only returns team ids): people who can be assigned the work item. */
  async assignableUsers(issueKey, max = 5) {
    const data = await json(await api.asApp().requestJira(route`/rest/api/3/user/assignable/search?issueKey=${issueKey}&maxResults=${max * 4}`), 'Assignable users');
    return (data || []).filter((u) => u.accountType === 'atlassian' && isCallablePerson(u)).slice(0, max)
      .map((u) => ({ accountId: u.accountId, displayName: u.displayName, avatarUrl: u.avatarUrls?.['48x48'] || null }));
  },
  /** The person behind the request (resolver or Rovo action), as Jira sees them. */
  async myself() {
    return json(await api.asUser().requestJira(route`/rest/api/3/myself`), 'Who am I');
  },
  /** Whether the current user holds `permission` on the work item (Jira decides, through the user's own token). */
  async userCan(issueKey, permission, accountId) {
    try {
      const data = await json(await api.asUser().requestJira(route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=${permission}`), 'Check permissions');
      return Boolean(data?.permissions?.[permission]?.havePermission);
    } catch (e) {
      if (!accountId) throw e;
      // no user token here (some Rovo hosts): Jira's bulk check answers the same question for that account
      const issue = await json(await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=project`), `Read ${issueKey}`);
      const body = { accountId, projectPermissions: [{ permissions: [permission], issues: [Number(issue.id)] }] };
      const data = await json(await api.asApp().requestJira(route`/rest/api/3/permissions/check`, send('POST', body)), 'Check permissions');
      return (data?.projectPermissions || []).some((p) => p.permission === permission && (p.issues || []).map(Number).includes(Number(issue.id)));
    }
  },
  async isAdmin() {
    const data = await json(await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`), 'Check permissions');
    return Boolean(data?.permissions?.ADMINISTER?.havePermission);
  },
};

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const confluence = {
  /**
   * Publishes one procedure page per cause under a "Pullcord procedures" parent in the first global space
   * (find-or-create by title, so it is idempotent). items: [{ causeId, title, text }] -> Map causeId -> pageId.
   */
  async publishProcedures(items) {
    const c = (path, opts) => api.asApp().requestConfluence(path, opts);
    const spaces = await json(await c(route`/wiki/api/v2/spaces?type=global&status=current&limit=5`), 'List spaces');
    const space = spaces?.results?.[0];
    if (!space) throw new Error('No Confluence space');
    const page = async (title, html, parentId) => {
      const found = await json(await c(route`/wiki/api/v2/pages?space-id=${space.id}&title=${title}&limit=1`), 'Find page');
      if (found?.results?.[0]) return found.results[0].id;
      const body = { spaceId: space.id, status: 'current', title, body: { representation: 'storage', value: html }, ...(parentId ? { parentId } : {}) };
      return (await json(await c(route`/wiki/api/v2/pages`, send('POST', body)), `Create page ${title}`)).id;
    };
    const parent = await page('Pullcord procedures', '<p>Standard responses to line stops raised with Pullcord. One page per cause; the Jira work item of each stop links here.</p>');
    const out = new Map();
    for (const it of items) {
      const steps = String(it.text).split(/(?<=\.)\s+/).filter(Boolean).map((x) => `<li>${esc(x)}</li>`).join('');
      out.set(it.causeId, await page(it.title, `<p>What to do when a station pulls the cord for <strong>${esc(it.title.replace(/^Procedure: /, ''))}</strong>.</p><ol>${steps}</ol>`, parent));
    }
    return out;
  },
};

// Publish tokens are cached per container until shortly before expiry (each signature counts toward the
// 50 Realtime operations per second per installation).
const tokenCache = new Map();
/** expiresAt may come back as epoch seconds, epoch ms or an ISO string; default 10 minutes. */
export function toEpochSeconds(x) {
  const n = typeof x === 'string' && !/^\d+$/.test(x) ? Date.parse(x) / 1000 : Number(x);
  if (!Number.isFinite(n) || n <= 0) return Math.floor(Date.now() / 1000) + 600;
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}
async function token(channel, claims) {
  const k = `${channel}|${claims.join(',')}`;
  const c = tokenCache.get(k);
  if (c && c.expiresAt - 60 > Date.now() / 1000) return c;
  const t = await signRealtimeToken(channel, {}, claims);
  if (t.errors?.length || !t.token) throw new Error(`Realtime token failed: ${JSON.stringify(t.errors || null)}`);
  const v = { token: t.token, expiresAt: toEpochSeconds(t.expiresAt) };
  tokenCache.set(k, v);
  return v;
}

export const realtime = {
  /** Subscribe-only token for the screens. */
  async subscribeToken(channel) {
    const t = await token(channel, ['subscribe']);
    return { channel, token: t.token, expiresAt: new Date(t.expiresAt * 1000).toISOString() };
  },
  async publish(channel, payload) {
    const t = await token(channel, ['publish']);
    const r = await publishGlobal(channel, payload, { token: t.token });
    if (r?.errors?.length) throw new Error(`Realtime publish failed: ${JSON.stringify(r.errors)}`);
    return r;
  },
};
