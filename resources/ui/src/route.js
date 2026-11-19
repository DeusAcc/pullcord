// Route + query parsing. Forge passes sub-paths through view.createHistory(); outside Forge we read location.
import { view } from '@forge/bridge';
import { inForge } from './api.js';

let search = typeof location !== 'undefined' ? location.search : '';
export const params = () => new URLSearchParams(search);

// Returns { view: 'station'|'board'|'gadget'|'home', id, moduleType, history }
export async function resolveRoute() {
  let path = typeof location !== 'undefined' ? (location.hash.replace(/^#/, '') || '') : '';
  let moduleType = null; let history = null;
  if (inForge()) {
    let ctx = null;
    try { ctx = await view.getContext(); moduleType = ctx?.extension?.type || null; } catch { /* ignore */ }
    if (moduleType === 'jira:issueContext' || moduleType === 'jira:issuePanel') return { view: 'panel', id: ctx?.extension?.issue?.key, moduleType };
    try {
      history = await view.createHistory();
      path = history.location.pathname || path;
      if (history.location.search) search = history.location.search;
    } catch { /* gadget has no history */ }
  } else {
    path = path || new URLSearchParams(search).get('view') || '';
  }
  if (moduleType === 'jira:dashboardGadget' || /gadget/.test(path)) return { view: 'gadget', moduleType, history };
  const m = path.match(/station\/([^/?#]+)/);
  if (m) return { view: 'station', id: decodeURIComponent(m[1]), moduleType, history };
  if (/board/.test(path)) return { view: 'board', moduleType, history };
  return { view: moduleType === 'global:fullPage' ? 'board' : 'home', moduleType, history };
}
