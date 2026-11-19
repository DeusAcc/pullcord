// Shared empty / error / not-configured / loading panels.
import { useState } from 'react';
import { Icon } from './icons.jsx';
import { createSampleFactory } from './api.js';

// One click from an empty site to a populated board (admins only; the resolver checks).
export function SeedButton({ onDone, label = 'Create sample factory' }) {
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(null);
  const go = async () => { setBusy(true); setErr(null); try { await createSampleFactory(); await onDone?.(); } catch (e) { setErr(String(e.message || e)); } finally { setBusy(false); } };
  return (<>
    <button type="button" className="btn btn-primary btn-seed" disabled={busy} onClick={go}>{busy ? 'Building the factory…' : label}</button>
    {err && <p className="state-sub" role="alert">{err}</p>}
  </>);
}

export const Loading = ({ label = 'Loading Pullcord…' }) => (
  <div className="state" role="status"><div className="spinner" /><p className="state-sub">{label}</p></div>
);

export const ErrorState = ({ error, onRetry }) => (
  <div className="state" role="alert">
    <div className="state-badge danger"><Icon name="safety" size={40} /></div>
    <h1 className="state-title">Pullcord can’t reach its data</h1>
    <p className="state-sub">{error || 'Unknown error'}. Alarms raised on other screens are still saved; this view will catch up.</p>
    {onRetry && <button type="button" className="btn btn-primary" onClick={onRetry}>Try again</button>}
  </div>
);

export const Unconfigured = ({ compact, onSeed }) => (
  <div className={'state' + (compact ? ' compact' : '')}>
    <div className="state-badge neutral"><Icon name="tooling" size={40} /></div>
    <h1 className="state-title">Pullcord isn’t set up on this site yet</h1>
    <p className="state-sub">A Jira admin adds lines, stations and causes in Pullcord settings — or creates the sample factory in one click. This screen goes live as soon as the first station exists.</p>
    {onSeed && !compact && <SeedButton onDone={onSeed} />}
  </div>
);

export const Empty = ({ title, sub }) => (
  <div className="state">
    <div className="state-badge success"><Icon name="check" size={40} /></div>
    <h1 className="state-title">{title}</h1>
    {sub && <p className="state-sub">{sub}</p>}
  </div>
);

export const kindOf = (c) => {
  const s = `${c?.kind || ''} ${c?.id || ''} ${c?.label || c?.causeLabel || ''}`.toLowerCase();
  if (/materi|part|supply/.test(s)) return 'material';
  if (/machin|fault|break|equip/.test(s)) return 'machine';
  if (/qualit|defect|scrap/.test(s)) return 'quality';
  if (/safe|injur|hazard/.test(s)) return 'safety';
  if (/tool|change|setup/.test(s)) return 'tooling';
  if (/operator|help|assist/.test(s)) return 'help';
  if (/\bit\b|scanner|system|software/.test(s)) return 'it';
  return 'other';
};

export const RtBadge = ({ rt, nopoll }) => {
  const map = { live: ['live', 'Live'], connecting: ['wait', 'Connecting'], off: ['wait', nopoll ? 'Realtime off' : 'Refresh every 10 s'], offline: ['wait', 'Preview data'], error: ['bad', nopoll ? 'Realtime lost' : 'Realtime lost · refresh every 10 s'] };
  const [cls, label] = map[rt] || map.connecting;
  return <span className={'rt rt-' + cls}><span className="rt-dot" />{label}</span>;
};

// ---- The one name of each state, used by the tablet, the board, the gadget and the work item panel ----
// Levels are the Jira ones (comment, pullcordLevel): 0 = cord pulled, team leader called; N = Nth escalation.
export const LABEL = {
  waiting: 'Waiting for help',
  escalated: (shown) => `Escalated to level ${shown}`,
  onTheWay: (name) => (name ? `${name} is on the way` : 'Help on the way'),
  onTheWayCount: 'Help on the way',
  running: 'Running',
  runningAgain: 'Line running again',
  cancelled: 'Cancelled',
  stopped: 'Stopped',
  level: (shown) => `LEVEL ${shown}`,
  procedure: 'Procedure',
};

/** State name of an alarm (open / escalated / acknowledged / resolved / cancelled). */
export function stateLabel(a, takerName) {
  if (!a || a.state === 'resolved') return LABEL.runningAgain;
  if (a.state === 'cancelled') return LABEL.cancelled;
  if (a.state === 'acknowledged') return LABEL.onTheWay(takerName);
  return a.level ? LABEL.escalated(a.level) : LABEL.waiting;
}

/** What comes next, as { label, value }: the countdown to the next level, or how long help took to answer. */
export function nextStep(a, now, fmt) {
  if (a.state === 'acknowledged') return { label: 'Answered after', value: fmt(toMs(a.acknowledgedAt ?? a.ackedAt ?? now) - toMs(a.openedAt)) };
  if (a.state !== 'open') return null;
  const next = a.nextEscalationAt != null ? toMs(a.nextEscalationAt) : null;
  if (next == null) return { label: 'Highest level called', value: `L${a.level}` };
  return { label: a.level ? `Level ${a.level + 1} called in` : 'Escalation in', value: fmt(Math.max(0, next - now)) };
}
const toMs = (v) => (typeof v === 'number' ? v : Date.parse(v));
export const isSafety = (c) => kindOf(c) === 'safety';
