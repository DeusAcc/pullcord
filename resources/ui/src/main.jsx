// Pullcord Custom UI entry: picks the view from the Forge route (station/<id>, board) or module type (gadget).
import { createRoot } from 'react-dom/client';
import { useCallback, useEffect, useState } from 'react';
import { view, router } from '@forge/bridge';
import './styles.css';
import { inForge, getBoard } from './api.js';
import Panel from './Panel.jsx';
import Settings from './Settings.jsx';
import Layout from './Layout.jsx';
import { resolveRoute } from './route.js';
import { useLive } from './live.js';
import Station from './Station.jsx';
import Board from './Board.jsx';
import { Loading, ErrorState, Unconfigured } from './states.jsx';
import { Icon } from './icons.jsx';

// The address Jira itself gives the full-page module (no "rerouted" banner); the old /forge-apps address otherwise.
async function fullPageUrl(p) {
  if (!inForge()) return null;
  try {
    const u = await router.getUrl({ target: 'module', moduleKey: 'pullcord-full', path: p });
    if (u) return u.toString();
  } catch { /* older hosts: build it */ }
  try {
    const ctx = await view.getContext();
    const m = String(ctx?.localId || '').match(/extension\/([0-9a-f-]{36})\/([0-9a-f-]{36})\//);
    if (m) return `${ctx.siteUrl || ''}/forge-apps/a/${m[1]}/e/${m[2]}/r/pullcord${p}`;
  } catch { /* in-frame route */ }
  return null;
}

// The board address to put on the shift-lead TV (bookmark it once; it opens full screen, without Jira's menus).
function TvAddress() {
  const [url, setUrl] = useState(null); const [copied, setCopied] = useState(false);
  useEffect(() => { fullPageUrl('/board').then(setUrl); }, []);
  if (!url) return null;
  const copy = async () => { try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* select by hand */ } };
  return (
    <section className="tv-addr" aria-label="TV address"><h2>On the shift-lead TV</h2>
      <p>Open this address once on the TV browser and bookmark it. Tablets: the same address ending in <code>/station/&lt;id&gt;</code>.</p>
      <div className="tv-row"><input readOnly value={url} onFocus={(e) => e.target.select()} /><button type="button" className="btn btn-subtle" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button></div>
    </section>
  );
}

function Home({ history }) {
  const load = useCallback(() => getBoard(), []);
  const live = useLive(load);
  if (live.status === 'loading') return <Loading />;
  if (live.status === 'unconfigured') return <Unconfigured onSeed={live.refresh} />;
  if (live.status === 'error') return <ErrorState error={live.error} onRetry={live.refresh} />;
  // Board and tablets live in the global:fullPage (no Jira chrome); inside the Jira frame they would be squeezed.
  const go = async (p) => {
    const url = await fullPageUrl(p);
    if (url) return router.navigate(url);
    return history ? history.push(p) : (location.hash = p);
  };
  const lines = live.data.lines || [];
  if (!lines.length) return <div className="home-empty"><Unconfigured onSeed={live.refresh} /><Layout onChange={live.refresh} /></div>;
  return (
    <div className="home">
      <header className="home-head"><span className="logo"><Icon name="bell" size={26} /></span><div><h1>Pullcord</h1><p>Open the board on the shift-lead TV, and one station on each tablet.</p></div>
        <button type="button" className="btn btn-primary" onClick={() => go('/board')}>Open the board</button></header>
      {lines.map((l) => (
        <section key={l.id} className="home-line"><h2>{l.name}</h2>
          <div className="home-grid">{l.stations.map((s) => (
            <button type="button" key={s.id} className="home-st" onClick={() => go('/station/' + encodeURIComponent(s.id))}><b>{s.id}</b><span>{s.name}</span></button>
          ))}</div>
        </section>
      ))}
      <TvAddress />
      <Layout onChange={live.refresh} />
      <Settings onChange={live.refresh} />
    </div>
  );
}

function App({ route }) {
  if (route.view === 'station') return <Station id={route.id} />;
  if (route.view === 'board') return <Board />;
  if (route.view === 'gadget') return <Board compact />;
  if (route.view === 'panel') return <Panel issueKey={route.id} />;
  return <Home history={route.history} />;
}

(async () => {
  const root = createRoot(document.getElementById('root'));
  root.render(<Loading />);
  if (inForge()) { try { await view.theme.enable(); } catch { /* tokens fall back to light values */ } }
  try {
    const route = await resolveRoute();
    document.body.dataset.view = route.view;
    if (route.history) route.history.listen(async () => { const r = await resolveRoute(); document.body.dataset.view = r.view; root.render(<App route={r} key={r.view + (r.id || '')} />); });
    root.render(<App route={route} key={route.view + (route.id || '')} />);
  } catch (e) { root.render(<ErrorState error={String(e.message || e)} />); }
  document.body.dataset.ready = '1';
})();
