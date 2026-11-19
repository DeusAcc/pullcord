// Shift-lead board for the 1920×1080 TV (and the compact dashboard gadget).
// Top band: every active stop as a big card (red = waiting, dark red pulsing = escalated, amber = someone on it),
// plus a short green "Line running again" card when a stop closes. With one or two stops the card also shows what
// comes next (countdown to the next level) and the procedure. Below: one tile per station, filling the screen; the
// tile of a station that just restarted stays green-highlighted for a few seconds, so the eye finds it.
import { useCallback, useEffect, useState } from 'react';
import { getBoard, displayName } from './api.js';
import { useLive, useTick, toMs, stopMs, fmtTimer, fmtClock } from './live.js';
import { params } from './route.js';
import { Loading, ErrorState, Unconfigured, kindOf, RtBadge, LABEL, stateLabel, nextStep } from './states.jsx';
import { Icon } from './icons.jsx';

const FLASH_MS = 15000;
const TILE_FLASH_MS = 8000;

// Minutes lost this shift = closed stops (server) + open stops running since the shift began. Never double counted.
export function lostMinutes(lines, shift, now) {
  let ms = 0;
  for (const l of lines) for (const s of l.stations) if (s.alarm) ms += Math.max(0, now - Math.max(s.alarm.openedAt, shift?.startsAt || 0));
  return Math.floor((shift?.minutesClosed || 0) + ms / 60000);
}
const tone = (a) => (!a ? 'ok' : a.state === 'acknowledged' ? 'ack' : a.level ? 'esc' : 'open');

// The board is drawn for a 1920x1080 TV. On any other window (a 1440x900 laptop, a 1280 projector, the Jira frame)
// it keeps that layout and is scaled to fit, so the tiles never re-flow into broken words or clipped lines.
export const DESIGN = { w: 1920, h: 1080 };
export function fitScale(w, h, d = DESIGN) {
  const z = Math.min(2, Math.max(0.5, Math.min(w / d.w, h / d.h)));
  return { zoom: z, width: Math.round(w / z), height: Math.round(h / z) };
}
function useFit() {
  const read = () => fitScale(window.innerWidth || DESIGN.w, window.innerHeight || DESIGN.h);
  const [fit, setFit] = useState(read);
  useEffect(() => {
    const on = () => setFit(read());
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return fit;
}

export default function Board({ compact }) {
  const load = useCallback(() => getBoard(), []);
  const live = useLive(load);
  useTick();
  const fit = useFit();
  const nopoll = params().get('nopoll') === '1';
  const lines = live.status === 'ready' ? live.data.lines || [] : null;

  if (live.status === 'loading') return <Loading />;
  if (live.status === 'unconfigured') return <Unconfigured compact={compact} onSeed={live.refresh} />;
  if (live.status === 'error') return <ErrorState error={live.error} onRetry={live.refresh} />;
  const { shift } = live.data;
  const now = live.serverNow();
  if (!lines.length || !lines.some((l) => l.stations?.length)) return <Unconfigured compact={compact} onSeed={live.refresh} />;
  const all = lines.flatMap((l) => l.stations.map((s) => ({ ...s, lineName: l.name })));
  const active = all.filter((s) => s.alarm).sort((x, y) => (y.alarm.level - x.alarm.level) || (x.alarm.state === 'open' ? -1 : 1) || x.alarm.openedAt - y.alarm.openedAt);
  const open = active.filter((s) => s.alarm.state === 'open').length;
  const ack = active.length - open;
  const lost = lostMinutes(lines, shift, now);

  if (compact) return <Gadget lines={lines} now={now} open={open} ack={ack} lost={lost} rt={live.rt} />;

  const flashes = (live.data.justResolved || []).filter((f) => now - f.resolvedAt < FLASH_MS && !active.some((s) => s.id === f.stationId));
  const restarted = new Set(flashes.filter((f) => now - f.resolvedAt < TILE_FLASH_MS).map((f) => f.stationId));
  const cards = [...active.map((s) => ({ kind: 'alarm', s })), ...flashes.map((f) => ({ kind: 'done', f }))];
  const wide = cards.length <= 2;
  return (
    <div className="board" style={fit}>
      <header className="bd-head">
        <div className="bd-brand"><span className="logo"><Icon name="bell" size={30} /></span>Pullcord<span className="bd-shift">Shift {shift?.id || '–'}{shift?.startsAt ? ` · since ${fmtClock(shift.startsAt)}` : ''}</span></div>
        <div className="kpis">
          <Kpi tone={open ? 'danger' : 'neutral'} value={open} label={LABEL.waiting} />
          <Kpi tone={ack ? 'warning' : 'neutral'} value={ack} label={LABEL.onTheWayCount} />
          <Kpi tone={active.length ? 'neutral' : 'go'} value={`${all.length - active.length}/${all.length}`} label={LABEL.running} />
          {/* one rule: red while the number is growing (a station is stopped now), neutral when everything runs */}
          <Kpi tone={active.length ? 'danger-soft' : 'neutral'} value={lost} unit="min" label="Lost this shift" />
        </div>
        <div className="bd-right"><RtBadge rt={live.rt} nopoll={nopoll} /><span className="bd-clock">{fmtClock(now)}</span></div>
      </header>
      {live.stale && <div className="banner banner-warning">Connection trouble — showing the state at {fmtClock(live.at)}.</div>}
      <section className={'bd-band' + (cards.length ? ` n${Math.min(cards.length, 3)}` : ' is-calm')} style={cards.length ? { gridTemplateColumns: `repeat(${Math.min(cards.length, 3)}, minmax(0, 1fr))` } : undefined}>
        {cards.length === 0 ? (
          <div className="calm"><Icon name="check" size={56} /><div><b>All {all.length} stations running</b><span>Nobody is {LABEL.waiting.toLowerCase()}.</span></div></div>
        ) : cards.map((c) => (c.kind === 'alarm' ? <AlarmCard key={c.s.id} s={c.s} now={now} wide={wide} rerender={live.refresh} /> : <DoneCard key={'d' + c.f.id} f={c.f} wide={wide} rerender={live.refresh} />))}
      </section>
      <main className="bd-lines">
        {lines.map((l) => (
          <section key={l.id} className="bd-line">
            <div className="bd-line-head"><h2>{l.name}</h2></div>
            <div className="bd-grid" style={{ gridTemplateColumns: `repeat(${Math.max(4, Math.min(8, l.stations.length))}, 1fr)` }}>
              {l.stations.map((s) => <Tile key={s.id} s={s} now={now} restarted={restarted.has(s.id)} />)}
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}

const Kpi = ({ value, unit, label, tone: t }) => (
  <div className={'kpi kpi-' + t}><div className="kpi-v">{value}{unit && <small>{unit}</small>}</div><div className="kpi-l">{label}</div></div>
);

function AlarmCard({ s, now, wide, rerender }) {
  const a = s.alarm; const t = tone(a);
  const taker = a.state === 'acknowledged' ? displayName(a.acknowledgedById, rerender) : null;
  const next = nextStep(a, now, fmtTimer);
  return (
    <article className={'al-card al-' + t + (wide ? ' is-wide' : '')} data-station={s.id}>
      <div className="al-main">
        <div className="al-top">
          <div className="al-where"><span className="al-name">{s.name}</span><span className="al-sub">{s.id} · {s.lineName}</span></div>
          {a.level > 0 && a.state === 'open' && <span className="al-level"><Icon name="siren" size={34} />{LABEL.level(a.level)}</span>}
        </div>
        <div className="al-mid">
          <span className="al-timer">{fmtTimer(stopMs(a, now))}</span>
          <span className="al-cause"><Icon name={kindOf(a)} size={44} />{a.causeLabel}</span>
        </div>
        <div className="al-foot"><Icon name={a.state === 'acknowledged' ? 'walk' : a.level ? 'siren' : 'bell'} size={40} />{stateLabel(a, taker)}</div>
      </div>
      {wide && (
        <aside className="al-side">
          {next && <div className="al-next"><span className="al-k">{next.label}</span><span className="al-next-v">{next.value}</span></div>}
          <div className="al-proc"><span className="al-k">{LABEL.procedure}</span><p>{a.procedure || 'No procedure for this cause yet.'}</p></div>
        </aside>
      )}
    </article>
  );
}

function DoneCard({ f, wide, rerender }) {
  const taker = f.acknowledgedById ? displayName(f.acknowledgedById, rerender) : null;
  const answered = f.acknowledgedAt ? fmtTimer(f.acknowledgedAt - f.openedAt) : null;
  return (
    <article className={'al-card al-done' + (wide ? ' is-wide' : '')} data-station={f.stationId}>
      <div className="al-main">
        <div className="al-top"><div className="al-where"><span className="al-name">{f.name}</span><span className="al-sub">{f.stationId} · {f.line}</span></div></div>
        <div className="al-mid">
          <span className="al-cause"><Icon name="check" size={56} />{LABEL.runningAgain}</span>
        </div>
        <div className="al-foot"><Icon name={kindOf(f)} size={40} />{f.causeLabel}{wide ? '' : ` · ${fmtTimer(stopMs(f))}`}</div>
      </div>
      {wide && (
        <aside className="al-side">
          <div className="al-next"><span className="al-k">{LABEL.stopped}</span><span className="al-next-v">{fmtTimer(stopMs(f))}</span></div>
          <dl className="al-facts">
            <div><dt>Taken by</dt><dd>{f.acknowledgedById ? taker || 'Someone on the team' : 'Solved at the station'}</dd></div>
            {answered && <div><dt>Answered after</dt><dd>{answered}</dd></div>}
            <div><dt>Highest level</dt><dd>{f.level ? `Level ${f.level} (escalated)` : 'Not escalated'}</dd></div>
          </dl>
        </aside>
      )}
    </article>
  );
}

function Tile({ s, now, restarted }) {
  const a = s.alarm; const t = tone(a);
  return (
    <article className={'tile tile-' + t + (!a && restarted ? ' tile-restarted' : '')} aria-label={`${s.name}: ${!a ? (restarted ? LABEL.runningAgain : LABEL.running) : `${a.causeLabel}, ${stateLabel(a)}`}`}>
      <span className="tile-namebox"><span className="tile-name">{s.name}</span></span>
      <span className="tile-meta"><span className="tile-id">{s.id}</span>
        <span className="tile-state">{!a ? <><Icon name="check" size={28} />{restarted ? 'Restarted' : LABEL.running}</> : <>{fmtTimer(stopMs(a, now))}{a.level && a.state === 'open' ? ` · L${a.level}` : ''}</>}</span></span>
      <span className="tile-shift">{a ? `Stop ${s.shiftStops + 1} · in progress` : s.shiftStops ? `${s.shiftStops} ${s.shiftStops === 1 ? 'stop' : 'stops'} · ${s.shiftMinutes < 1 ? '<1' : Math.round(s.shiftMinutes)} min this shift` : 'No stops this shift'}</span>
    </article>
  );
}

function Gadget({ lines, now, open, ack, lost, rt }) {
  const alarms = lines.flatMap((l) => l.stations.filter((s) => s.alarm).map((s) => ({ s, l }))).sort((x, y) => toMs(x.s.alarm.openedAt) - toMs(y.s.alarm.openedAt));
  return (
    <div className="gadget">
      <div className="g-kpis">
        <div className={'g-kpi' + (open ? ' danger' : '')}><b>{open}</b>{LABEL.waiting.toLowerCase()}</div>
        <div className={'g-kpi' + (ack ? ' warning' : '')}><b>{ack}</b>{LABEL.onTheWayCount.toLowerCase()}</div>
        <div className="g-kpi"><b>{lost}</b>min lost</div>
        <RtBadge rt={rt} />
      </div>
      {alarms.length === 0 ? <div className="g-empty"><Icon name="check" size={20} />All stations {LABEL.running.toLowerCase()}</div> : (
        <ul className="g-list">
          {alarms.map(({ s, l }) => (
            <li key={s.id} className={'g-row ' + (s.alarm.state === 'acknowledged' ? 'ack' : 'open')}>
              <span className="g-dot" /><span className="g-st"><b>{s.id}</b> {s.name}<small>{l.name}</small></span>
              <span className="g-cause">{s.alarm.causeLabel}</span><span className="g-timer">{fmtTimer(stopMs(s.alarm, now))}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
