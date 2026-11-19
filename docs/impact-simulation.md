# Impact simulation (not a measurement)

Pullcord has not run on a real line yet, so this is a declared simulation. `node scripts/impact-sim.mjs` replays the stops of the sample factory and compares the minutes from a stop to "someone is on it" in three set-ups. The escalation timing is the real default from `src/core/escalation.js`; response times are assumptions, printed with the result and easy to change at the top of the script. Repair time is the same in every scenario, so every minute saved here is a minute of line downtime saved.

Simulation over 331 stops x 20 runs (sample factory, 21 days, 2 lines). Ladder pages at 0.0 min, 1.0 min, 5.0 min, 15.0 min.

| Scenario | Mean min to "on it" | Median | 90th pct | Stops waiting > 10 min | Waiting hours / week |
|---|---|---|---|---|---|
| No Pullcord | 5.8 | 4.0 | 12.4 | 15% | 10.7 |
| Pullcord, no ladder | 2.9 | 1.8 | 6.4 | 4% | 5.4 |
| Pullcord + ladder | 1.9 | 1.5 | 3.7 | 0% | 3.6 |

Assumptions: without Pullcord the team leader notices after a median 4 min (90th pct 12); a paged person reacts after a median 1.5 min (90th pct 5); 70% of pages are seen.

What it shows: most of the gain comes from the stop being visible at once (board + tablet), the ladder then removes the long tail: no stop waits more than 10 minutes, against about 1 in 7 without Pullcord. On the two sample lines that is about 7 hours a week less waiting with the line stopped.
