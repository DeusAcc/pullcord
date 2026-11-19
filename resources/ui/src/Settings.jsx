// Admin settings on the Pullcord home page: Jira project for stop work items, escalation pace, sample factory.
import { useEffect, useState } from 'react';
import { getSettings, saveSettings } from './api.js';
import { SeedButton } from './states.jsx';

const PACES = [['60,300,900', 'Demo: 1, 5, 15 min'], ['300,900,1800', 'Standard: 5, 15, 30 min'], ['600,1800,3600', 'Relaxed: 10, 30, 60 min']];

export default function Settings({ onChange }) {
  const [s, setS] = useState(null); const [projects, setProjects] = useState([]);
  const [msg, setMsg] = useState(null); const [busy, setBusy] = useState(false);
  useEffect(() => { getSettings().then((r) => { setS(r.settings); setProjects(r.projects || []); }).catch((e) => setMsg(String(e.message || e))); }, []);
  if (!s) return msg ? <section className="settings"><p role="alert">{msg}</p></section> : null;
  const save = async (patch) => {
    setBusy(true); setMsg(null);
    try { const r = await saveSettings(patch); setS(r.settings); setMsg('Saved'); await onChange?.(); } catch (e) { setMsg(String(e.message || e)); } finally { setBusy(false); }
  };
  return (
    <section className="settings" aria-label="Pullcord settings">
      <h2>Settings</h2>
      <p>Every stop becomes a work item in this project, with its state as an indexed property (JQL: <code>pullcordState = open</code>).</p>
      <div className="settings-row">
        <label>Jira project<select value={s.projectKey || ''} disabled={busy} onChange={(e) => save({ projectKey: e.target.value || null })}>
          <option value="">No work items</option>{projects.map((p) => <option key={p.key} value={p.key}>{p.name} ({p.key})</option>)}
        </select></label>
        <label>Escalation<select value={s.escalationSeconds.join(',')} disabled={busy} onChange={(e) => save({ escalationSeconds: e.target.value.split(',').map(Number) })}>
          {PACES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          {!PACES.some(([v]) => v === s.escalationSeconds.join(',')) && <option value={s.escalationSeconds.join(',')}>Custom</option>}
        </select></label>
        <SeedButton label="Rebuild sample factory" onDone={async () => { await onChange?.(); const r = await getSettings(); setS(r.settings); }} />
        {msg && <span className={msg === 'Saved' ? 'settings-ok' : ''} role="status">{msg}</span>}
      </div>
    </section>
  );
}
