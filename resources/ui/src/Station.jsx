// Station view for the 1024×768 tablet: one big button per cause; after the pull, the honest alarm status;
// "Problem solved" needs a 1-second hold; then a short "Done, thanks" before the causes come back.
import { useCallback, useEffect, useRef, useState } from 'react';
import { getStation, openAlarm, resolveAlarm, displayName } from './api.js';
import { useLive, useTick, toMs, stopMs, fmtTimer, fmtClock } from './live.js';
import { Loading, ErrorState, Unconfigured, Empty, kindOf, RtBadge, LABEL, stateLabel, nextStep } from './states.jsx';
import { Icon } from './icons.jsx';

const HOLD_MS = 1000;
const DONE_MS = 5000;

function HoldButton({ onConfirm, disabled, filled, children }) {
  const [holding, setHolding] = useState(false);
  const t = useRef(null);
  const start = (e) => { if (disabled || (e.button != null && e.button !== 0)) return; setHolding(true); t.current = setTimeout(() => { setHolding(false); onConfirm(); }, HOLD_MS); };
  const stop = () => { clearTimeout(t.current); setHolding(false); };
  useEffect(() => () => clearTimeout(t.current), []);
  return (
    <button type="button" className={'btn btn-resolve' + (holding || filled ? ' is-holding' : '')} disabled={disabled}
      onPointerDown={start} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop}
      onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); start(e); } }} onKeyUp={stop}
      onContextMenu={(e) => e.preventDefault()} style={{ '--hold': HOLD_MS + 'ms' }}>
      <span className="hold-label">{children}</span>
      {/* the same label in white on solid green, revealed left to right while the finger stays down */}
      <span className="hold-fill" aria-hidden="true"><span className="hold-label">{children}</span></span>
    </button>
  );
}

export default function Station({ id }) {
  const load = useCallback(() => getStation(id), [id]);
  const live = useLive(load);
  const [pending, setPending] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [done, setDone] = useState(null);
  useTick();
  useEffect(() => { if (!done) return undefined; const t = setTimeout(() => setDone(null), DONE_MS); return () => clearTimeout(t); }, [done]);

  if (live.status === 'loading') return <Loading />;
  if (live.status === 'unconfigured') return <Unconfigured />;
  if (live.status === 'error') return <ErrorState error={live.error} onRetry={live.refresh} />;
  const { station, causes = [], alarm } = live.data;
  if (!station) return <Empty title={`Station “${id}” doesn’t exist`} sub="Check the address on this tablet, or add the station in Pullcord settings." />;

  const act = async (key, fn) => {
    setPending(key); setActionError(null);
    try { await fn(); await live.refresh(); } catch (e) { setActionError(String(e.message || e)); } finally { setPending(null); }
  };
  const now = live.serverNow();
  const ordered = causes.slice().sort((x, y) => (kindOf(y) === 'safety') - (kindOf(x) === 'safety'));
  const solve = () => act('resolve', async () => { const r = await resolveAlarm(alarm.id); setDone({ cause: alarm.causeLabel, ms: stopMs({ openedAt: alarm.openedAt, resolvedAt: r.alarm?.resolvedAt }, now) }); });

  let body;
  if (done && !alarm) {
    body = (
      <main className="st-done" role="status">
        <Icon name="check" size={120} />
        <div className="st-done-title">Done, thanks</div>
        <div className="st-done-sub">{LABEL.runningAgain} · {LABEL.stopped} {fmtTimer(done.ms)} · {done.cause}</div>
      </main>
    );
  } else if (!alarm) {
    body = (
      <main className="st-pick">
        <p className="st-prompt">What’s stopping you?</p>
        {causes.length === 0 ? <Empty title="No causes configured" sub="Add causes in Pullcord settings." /> : (
          <div className={'cause-grid n' + Math.min(causes.length, 8)}>
            {ordered.map((c) => (
              <button key={c.id} type="button" className={'cause cause-' + kindOf(c)} disabled={!!pending}
                onClick={() => act(c.id, () => openAlarm(station.id, c.id))}>
                <span className="cause-icon"><Icon name={kindOf(c)} size={64} /></span>
                <span className="cause-label">{pending === c.id ? 'Sending…' : c.label}</span>
              </button>
            ))}
          </div>
        )}
      </main>
    );
  } else {
    const st = alarm.state === 'acknowledged' ? 'is-ack' : alarm.level ? 'is-esc' : 'is-open';
    const taker = alarm.state === 'acknowledged' ? displayName(alarm.acknowledgedById, live.refresh) : null;
    const next = nextStep(alarm, now, fmtTimer);
    const help = alarm.state === 'acknowledged'
      ? { icon: 'walk', sub: `Took it at ${fmtClock(toMs(alarm.acknowledgedAt || now))}. Keep the area safe until they arrive.` }
      : alarm.level
        ? { icon: 'siren', sub: `Nobody took it in time: escalation level ${alarm.level}, more people have been called.` }
        : { icon: 'bell', sub: 'Your team leader has been called.' };
    body = (
      <main className={'st-alarm ' + st}>
        <div className="st-alarm-top">
          <span className="cause-icon big"><Icon name={kindOf(alarm)} size={64} /></span>
          <div>
            <div className="st-alarm-cause">{alarm.causeLabel}</div>
            <div className="st-alarm-sub">Raised at {fmtClock(toMs(alarm.openedAt))}{alarm.issueKey ? ` · ${alarm.issueKey}` : ''}</div>
          </div>
          <div className="st-timer" aria-label={LABEL.stopped}>{fmtTimer(stopMs(alarm, now))}</div>
        </div>
        <div className="st-help">
          <Icon name={help.icon} size={56} />
          <div className="st-help-text">
            <div className="st-help-title">{stateLabel(alarm, taker)}</div>
            <div className="st-help-sub">{help.sub}</div>
          </div>
          {alarm.level > 0 && alarm.state === 'open' && <span className="st-level">{LABEL.level(alarm.level)}</span>}
        </div>
        <div className="st-info">
          <section className="st-proc">
            <span className="st-k">{LABEL.procedure}</span>
            <p>{alarm.procedure || 'No procedure for this cause yet. Stay at the station: help is coming here.'}</p>
          </section>
          {next && <section className="st-next"><span className="st-k">{next.label}</span><span className="st-next-v">{next.value}</span></section>}
        </div>
        <HoldButton disabled={!!pending} filled={pending === 'resolve'} onConfirm={solve}>
          <Icon name="check" size={32} />{pending === 'resolve' ? 'Sending…' : 'Hold to confirm: problem solved'}
        </HoldButton>
      </main>
    );
  }

  return (
    <div className="station">
      <header className="st-head">
        <div>
          <div className="eyebrow">{station.lineName || station.lineId}</div>
          <h1 className="st-name">{station.name} <span className="st-id">{station.id}</span></h1>
        </div>
        <div className="st-meta"><RtBadge rt={live.rt} /><span className="st-clock">{fmtClock(now)}</span></div>
      </header>
      {actionError && <div className="banner banner-danger" role="alert">Couldn’t send: {actionError}. Tap again — a second tap never opens a second alarm.</div>}
      {live.stale && <div className="banner banner-warning">Connection trouble — showing the last known state.</div>}
      {body}
    </div>
  );
}
