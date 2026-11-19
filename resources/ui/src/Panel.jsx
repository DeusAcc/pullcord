// Work item context panel (jira:issueContext): the shift lead takes the stop and solves it from Jira,
// with the procedure, the station's recent stops, other stops on the line and who to call.
import { useCallback, useState } from 'react';
import { getIssueContext, ackAlarm, resolveAlarm, displayName } from './api.js';
import { useLive, useTick, toMs, stopMs, fmtTimer } from './live.js';
import { ErrorState, kindOf, LABEL, stateLabel, nextStep } from './states.jsx';
import { Icon } from './icons.jsx';

const ago = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

export default function Panel({ issueKey }) {
  const load = useCallback(() => getIssueContext(issueKey), [issueKey]);
  const live = useLive(load);
  const [pending, setPending] = useState(null);
  const [err, setErr] = useState(null);
  useTick();
  if (live.status === 'loading') return <div className="pn pn-muted">Loading…</div>;
  if (live.status === 'error') return <ErrorState error={live.error} onRetry={live.refresh} />;
  const c = live.data;
  if (!c.alarm) return <div className="pn pn-muted">This work item wasn’t raised with Pullcord.</div>;
  const a = c.alarm; const now = live.serverNow();
  const act = async (k, fn) => { setPending(k); setErr(null); try { await fn(); await live.refresh(); } catch (e) { setErr(String(e.message || e)); } finally { setPending(null); } };
  const active = a.state === 'open' || a.state === 'acknowledged';
  const tone = a.state === 'open' ? (a.level ? 'esc' : 'open') : a.state === 'acknowledged' ? 'ack' : 'done';
  const taker = a.ackedBy ? displayName(a.ackedBy, live.refresh) : null;
  const next = active ? nextStep(a, now, fmtTimer) : null;
  return (
    <div className="pn">
      <section className={'pn-status pn-' + tone}>
        <div className="pn-row"><Icon name={a.state === 'resolved' ? 'check' : kindOf(c.cause || a)} size={22} /><b className="pn-statename">{stateLabel(a, taker)}</b><span className="pn-timer" title={LABEL.stopped}>{fmtTimer(stopMs(a, now))}</span></div>
        <div className="pn-sub">{c.cause?.label || a.causeId} · {c.station?.name} · {c.line?.name}</div>
        {next && <div className="pn-next">{next.label} <b>{next.value}</b></div>}
        {a.state === 'resolved' && <div className="pn-next">{LABEL.stopped} <b>{fmtTimer(stopMs(a, now))}</b>{taker ? ` · taken by ${taker}` : ''}</div>}
      </section>
      {err && <div className="banner banner-danger" role="alert">{err}</div>}
      {active && (
        <div className="pn-actions">
          {a.state === 'open' && <button type="button" className="btn btn-take btn-ads-primary" disabled={!!pending} onClick={() => act('ack', () => ackAlarm(a.id))}><Icon name="walk" size={16} />{pending === 'ack' ? 'Sending…' : 'I’m on it'}</button>}
          <button type="button" className={'btn btn-solve ' + (a.state === 'open' ? 'btn-ads-default' : 'btn-ads-primary')} disabled={!!pending} onClick={() => act('resolve', () => resolveAlarm(a.id))}><Icon name="check" size={16} />{pending === 'resolve' ? 'Sending…' : 'Solved'}</button>
        </div>
      )}
      {c.advice && active && (
        <section className="pn-sec pn-advice" aria-label="From the history"><h3><Icon name="bulb" size={14} />From the last {c.advice.days} days</h3>
          <p className="pn-likely">{c.advice.likely.text}</p>
          <p className="pn-first"><b>First step</b> {c.advice.firstStep}</p>
          {c.advice.expect && <p className="pn-expect">{c.advice.expect}</p>}
        </section>
      )}
      {c.procedure && (
        <section className="pn-sec"><h3>Procedure</h3>
          {c.procedure.text && <p className="pn-proc">{c.procedure.text}</p>}
          {c.procedure.url && <a href={c.procedure.url} target="_blank" rel="noreferrer">Open the procedure in Confluence</a>}
        </section>
      )}
      {c.people?.length > 0 && (
        <section className="pn-sec"><h3>Who can take it</h3>
          <ul className="pn-people">{c.people.map((p) => <li key={p.accountId}>{p.avatarUrl ? <img src={p.avatarUrl} alt="" /> : <span className="pn-av" />}{p.displayName}</li>)}</ul>
        </section>
      )}
      <section className="pn-sec"><h3>Also stopped on {c.line?.name || 'this line'}</h3>
        {c.lineActive?.length ? <ul className="pn-list">{c.lineActive.map((x) => <li key={x.id}><span className={'pn-dot ' + (x.state === 'open' ? 'open' : 'ack')} />{x.stationName}<small>{fmtTimer(stopMs(x, now))}</small></li>)}</ul> : <p className="pn-none">Nothing else — the rest of the line is running.</p>}
      </section>
      <section className="pn-sec"><h3>Last stops at {c.station?.name}</h3>
        {c.recent?.length ? <ul className="pn-list">{c.recent.slice(0, 3).map((x) => <li key={x.id}><span className="pn-dot done" />{x.causeLabel}{x.id === a.id && <em className="pn-this">this stop</em>}<small>{fmtTimer(stopMs(x, now))} · {ago(now - toMs(x.resolvedAt || x.openedAt))}</small></li>)}</ul> : <p className="pn-none">No earlier stops.</p>}
      </section>
    </div>
  );
}
