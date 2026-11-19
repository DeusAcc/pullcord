// Factory layout editor on the Pullcord page (Jira admins): add, rename and remove lines, stations and causes.
// Every change is saved in Forge SQL at once and every board and tablet reloads (Realtime "reset").
import { useEffect, useRef, useState } from 'react';
import { router } from '@forge/bridge';
import { getLayout, editLayout, syncAssets } from './api.js';
import { kindOf } from './states.jsx';
import { Icon } from './icons.jsx';

export default function Layout({ onChange }) {
  const [data, setData] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const sync = async (force) => {
    setSyncing(true);
    try { const r = await syncAssets(force); setData(r.layout); if (r.changed) await onChange?.(); }
    catch (e) { if (force) setMsg({ bad: true, text: String(e.message || e) }); }
    finally { setSyncing(false); }
  };
  // Layout at once from Forge SQL, then a pull from Jira Assets (edits made there) in the background.
  useEffect(() => { getLayout().then((l) => { setData(l); sync(false); }).catch((e) => setMsg({ bad: true, text: String(e.message || e) })); }, []);
  if (!data) return msg ? <section className="layout"><p className="lay-msg is-bad" role="alert">{msg.text}</p></section> : null;
  const can = data.canEdit !== false;
  const run = async (op, done) => {
    setBusy(true); setMsg(null);
    try { setData({ ...(await editLayout(op)), canEdit: data.canEdit }); setMsg({ text: 'Saved — boards and tablets updated' }); done?.(); await onChange?.(); return true; }
    catch (e) { setMsg({ bad: true, text: String(e.message || e) }); return false; }
    finally { setBusy(false); }
  };
  const { limits } = data;
  return (
    <section className="layout" aria-label="Factory layout">
      <div className="lay-head">
        <div><h2>Factory layout</h2><p>{can ? 'Lines, stations and the causes on the tablets. Changes reach every board and tablet at once.' : 'Only a Jira administrator can change the layout.'}</p></div>
        {msg && <span className={'lay-msg' + (msg.bad ? ' is-bad' : '')} role={msg.bad ? 'alert' : 'status'}>{msg.text}</span>}
      </div>
      <AssetsBar a={data.assets} can={can} syncing={syncing} onSync={() => sync(true)} />
      <div className="lay-cols">
        <div className="lay-lines">
          {data.lines.map((l) => (
            <article key={l.id} className="lay-card">
              <header className="lay-card-head">
                <Editable value={l.name} label={`line ${l.name}`} can={can} busy={busy} big onSave={(name) => run({ kind: 'line', action: 'rename', id: l.id, name })}
                  onRemove={() => run({ kind: 'line', action: 'remove', id: l.id })} removeText={l.stations.length ? `Remove line and ${l.stations.length} stations?` : 'Remove line?'} />
                <AssetId id={l.id} asset={l.asset} />
              </header>
              <ul className="lay-list">
                {l.stations.map((s) => (
                  <li key={s.id}><AssetId id={s.id} asset={s.asset} />
                    <Editable value={s.name} label={`station ${s.name}`} can={can} busy={busy} onSave={(name) => run({ kind: 'station', action: 'rename', id: s.id, name })} onRemove={() => run({ kind: 'station', action: 'remove', id: s.id })} />
                  </li>
                ))}
              </ul>
              {can && l.stations.length < limits.stationsPerLine && <AddRow placeholder="New station, e.g. Press 3" busy={busy} onAdd={(name) => run({ kind: 'station', action: 'add', lineId: l.id, name })} />}
            </article>
          ))}
          {can && data.lines.length < limits.lines && (
            <article className="lay-card lay-new"><AddRow placeholder="New line, e.g. Line 3 - Paint shop" busy={busy} button="Add line" onAdd={(name) => run({ kind: 'line', action: 'add', name })} /></article>
          )}
        </div>
        <article className="lay-card lay-causes">
          <header className="lay-card-head"><h3>Causes on the tablets</h3><span className="lay-id">{data.causes.length}/{limits.causes}</span></header>
          <ul className="lay-list">
            {data.causes.map((c) => (
              <li key={c.id} className="lay-cause">
                <span className={'lay-swatch cause-' + kindOf(c)}><Icon name={kindOf(c)} size={18} /></span>
                <Editable value={c.label} label={`cause ${c.label}`} can={can} busy={busy} procedure={c.procedure}
                  onSave={(name, procedure) => run({ kind: 'cause', action: 'rename', id: c.id, name, procedure })} onRemove={() => run({ kind: 'cause', action: 'remove', id: c.id })} />
              </li>
            ))}
          </ul>
          {can && data.causes.length < limits.causes && <AddRow placeholder="New cause, e.g. Paint defect" busy={busy} withProcedure onAdd={(name, procedure) => run({ kind: 'cause', action: 'add', name, procedure })} />}
        </article>
      </div>
    </section>
  );
}

const openUrl = (url) => (router?.open ? router.open(url) : window.open(url, '_blank', 'noopener'));
const ago = (iso) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return !iso ? '' : m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

// Where lines and stations live: the Pullcord schema in Jira Assets, or Pullcord alone when the site has no Assets.
function AssetsBar({ a, can, syncing, onSync }) {
  if (!a || (!a.available && !a.checked)) return null;
  if (!a.available) return <p className="lay-assets is-off"><Icon name="assets" size={18} /><span>Jira Assets is not on this site: lines and stations are kept in Pullcord.</span></p>;
  return (
    <div className={'lay-assets' + (a.error ? ' is-bad' : '')}>
      <Icon name="assets" size={20} />
      <span className="lay-assets-text">
        <strong>Stations are Jira Assets objects</strong>
        <span>Schema {a.schemaName} ({a.schemaKey}) · {a.lines} lines, {a.stations} stations · {syncing ? 'syncing…' : `synced ${ago(a.syncedAt)}`}. Edit them here or in Assets.</span>
        {a.error && <span className="lay-assets-err" role="alert">{a.error}</span>}
        {a.skipped?.length > 0 && <span className="lay-assets-err">Not on the board: {a.skipped.join('; ')}</span>}
      </span>
      <span className="lay-btns">
        {a.url && <button type="button" className="btn btn-ads-default btn-sm" onClick={() => openUrl(a.url)}><Icon name="external" size={14} />Open in Assets</button>}
        {can && <button type="button" className="btn btn-ads-default btn-sm" disabled={syncing} onClick={onSync}><Icon name="sync" size={14} />Sync now</button>}
      </span>
    </div>
  );
}

// Pullcord id; with Assets, a link to the object (its key in the tooltip).
function AssetId({ id, asset }) {
  if (!asset?.url) return <span className="lay-id">{id}</span>;
  return <button type="button" className="lay-id lay-id-link" title={`${asset.key} in Jira Assets`} aria-label={`Open ${id} (${asset.key}) in Jira Assets`} onClick={() => openUrl(asset.url)}>{id}</button>;
}

// A name with Rename / Remove; the procedure too for causes. Remove asks once more in place.
function Editable({ value, label, can, busy, big, procedure, onSave, onRemove, removeText = 'Remove?' }) {
  const [editing, setEditing] = useState(false); const [confirm, setConfirm] = useState(false);
  const [name, setName] = useState(value); const [proc, setProc] = useState(procedure || '');
  const ref = useRef(null);
  useEffect(() => { if (editing) ref.current?.focus(); }, [editing]);
  const isCause = procedure !== undefined;
  if (editing) {
    const save = async (e) => { e.preventDefault(); if (await onSave(name, isCause ? proc : undefined)) setEditing(false); };
    return (
      <form className="lay-edit" onSubmit={save}>
        <input ref={ref} value={name} maxLength={80} aria-label={`New name for ${label}`} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setEditing(false)} />
        {isCause && <textarea value={proc} maxLength={1000} rows={3} placeholder="Procedure: what to do, one sentence per step" aria-label="Procedure" onChange={(e) => setProc(e.target.value)} />}
        <span className="lay-btns"><button type="submit" className="btn btn-ads-primary btn-sm" disabled={busy || !name.trim()}>Save</button><button type="button" className="btn btn-ads-default btn-sm" onClick={() => { setEditing(false); setName(value); setProc(procedure || ''); }}>Cancel</button></span>
      </form>
    );
  }
  return (
    <span className="lay-item">
      <span className="lay-name-wrap"><span className={big ? 'lay-name is-big' : 'lay-name'}>{value}</span>{isCause && procedure && <small className="lay-proc">{procedure}</small>}</span>
      {can && (confirm ? (
        <span className="lay-btns"><button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={async () => { await onRemove(); setConfirm(false); }}>{removeText}</button><button type="button" className="btn btn-ads-default btn-sm" onClick={() => setConfirm(false)}>Keep</button></span>
      ) : (
        <span className="lay-btns lay-quiet"><button type="button" className="btn btn-link btn-sm" disabled={busy} onClick={() => { setName(value); setEditing(true); }} aria-label={`Rename ${label}`}>{isCause ? 'Edit' : 'Rename'}</button><button type="button" className="btn btn-link btn-sm" disabled={busy} onClick={() => setConfirm(true)} aria-label={`Remove ${label}`}>Remove</button></span>
      ))}
    </span>
  );
}

function AddRow({ placeholder, busy, onAdd, button = 'Add', withProcedure }) {
  const [name, setName] = useState(''); const [proc, setProc] = useState('');
  const add = async (e) => { e.preventDefault(); if (await onAdd(name, withProcedure ? proc : undefined)) { setName(''); setProc(''); } };
  return (
    <form className={'lay-add' + (withProcedure ? ' has-proc' : '')} onSubmit={add}>
      <input value={name} maxLength={80} placeholder={placeholder} aria-label={placeholder} onChange={(e) => setName(e.target.value)} />
      {withProcedure && name.trim() && <textarea value={proc} maxLength={1000} rows={2} placeholder="Procedure (optional): what to do, one sentence per step" aria-label="Procedure" onChange={(e) => setProc(e.target.value)} />}
      <button type="submit" className="btn btn-ads-default btn-sm" disabled={busy || !name.trim()}><Icon name="plus" size={14} />{button}</button>
    </form>
  );
}
