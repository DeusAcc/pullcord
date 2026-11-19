// Impact SIMULATION (declared as such, not a measurement): replays the stops of the sample factory's event log
// and compares the minutes from stop to "someone is on it" with and without Pullcord's escalation ladder.
// The ladder timing is the real one (src/core/escalation.js); response times are stated assumptions (ASSUME).
// Usage: node scripts/impact-sim.mjs [--md]   (--md prints the markdown table used in docs/impact-simulation.md)

import { sampleFactory, rng } from '../src/core/sample.js';
import { DEFAULT_ESCALATION_SECONDS } from '../src/core/escalation.js';

const ASSUME = {
  // no Pullcord: operator leaves the station or waves until the team leader notices (lognormal, minutes)
  baseline: { median: 4, p90: 12 },
  // with Pullcord: the board/tablet turns red at once; each person paged reacts after (lognormal, minutes)
  responder: { median: 1.5, p90: 5 },
  // share of pages that are seen at all (busy, away, phone in the locker)
  seen: 0.7,
};

const Z90 = 1.2816;
const lognormal = (r, { median, p90 }) => {
  const sigma = Math.log(p90 / median) / Z90;
  const u = Math.max(1e-9, r()), v = r();
  return median * Math.exp(sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v));
};

function simulate({ seed = 7, runs = 20 } = {}) {
  const now = '2026-11-16T13:00:00.000Z';
  const { alarms } = sampleFactory({ now, days: 21 });
  const stops = alarms.filter((a) => a.state === 'resolved');
  const steps = [0, ...DEFAULT_ESCALATION_SECONDS].map((s) => s / 60); // page times: level 0 at once, then the ladder
  const r = rng(seed);
  const base = [], pull = [], flat = [];
  for (let k = 0; k < runs; k++) {
    for (const _ of stops) {
      base.push(lognormal(r, ASSUME.baseline));
      // flat = Pullcord without the ladder: only level 0 is paged, a missed page falls back to the baseline
      const first = r() < ASSUME.seen ? lognormal(r, ASSUME.responder) : Infinity;
      flat.push(Math.min(first, lognormal(r, ASSUME.baseline)));
      // ladder: a new person is paged at each threshold still unanswered; the first one to react takes it
      let take = first;
      for (const t of steps.slice(1)) {
        if (take <= t) break;
        if (r() < ASSUME.seen) take = Math.min(take, t + lognormal(r, ASSUME.responder));
      }
      pull.push(Math.min(take, lognormal(r, ASSUME.baseline)));
    }
  }
  const days = 21 * 6 / 7; // plant closed on Sunday
  const stat = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    const q = (p) => s[Math.floor(p * (s.length - 1))];
    const mean = s.reduce((a, b) => a + b, 0) / s.length;
    return { mean, p50: q(0.5), p90: q(0.9), over10: s.filter((x) => x > 10).length / s.length, perWeek: (mean * stops.length / days) * 6 / 60 };
  };
  return { stops: stops.length, runs, steps, rows: { 'No Pullcord': stat(base), 'Pullcord, no ladder': stat(flat), 'Pullcord + ladder': stat(pull) } };
}

const res = simulate();
const f = (x) => x.toFixed(1);
const lines = [
  `Simulation over ${res.stops} stops x ${res.runs} runs (sample factory, 21 days, 2 lines). Ladder pages at ${res.steps.map((m) => `${f(m)} min`).join(', ')}.`,
  '',
  '| Scenario | Mean min to "on it" | Median | 90th pct | Stops waiting > 10 min | Waiting hours / week |',
  '|---|---|---|---|---|---|',
  ...Object.entries(res.rows).map(([k, v]) => `| ${k} | ${f(v.mean)} | ${f(v.p50)} | ${f(v.p90)} | ${(v.over10 * 100).toFixed(0)}% | ${f(v.perWeek)} |`),
  '',
  `Assumptions: without Pullcord the team leader notices after a median ${ASSUME.baseline.median} min (90th pct ${ASSUME.baseline.p90}); a paged person reacts after a median ${ASSUME.responder.median} min (90th pct ${ASSUME.responder.p90}); ${ASSUME.seen * 100}% of pages are seen.`,
];
console.log(lines.join('\n'));
