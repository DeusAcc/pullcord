<!-- how-built.md — Pullcord architecture and evidence (17/11/2026). -->
# How Pullcord is built

## Modules (manifest.yml)
| Module | Use |
|---|---|
| `jira:globalPage` (Custom UI) | Pullcord home: station list, settings, sample factory |
| `global:fullPage` (Custom UI, `routePrefix: pullcord`) | TV board `/board` and station tablet `/station/<id>`, full screen with no Jira frame (`jira:fullPage` is refused by the deploy) |
| `jira:issueContext` (Custom UI) | Panel on each stop work item: take / solve, procedure, history, line, people |
| `jira:dashboardGadget` | Compact board (same bundle) |
| `sql` (Forge SQL, MySQL) | `plant_lines`, `stations`, `causes`, `alarms`, `alarm_events` (append-only), `app_meta` |
| `consumer` + `@forge/events` Queue | Escalation timer per stop (`delayInSeconds`), re-queues itself up to the last level |
| `scheduledTrigger` (5 min) | Safety net: escalates anything overdue the queue missed |
| Jira Assets (`/jsm/assets/workspace/…/v1`) | Schema `PULLCORD` with `Production line` and `Station` objects (Station ID, Line reference, Position). Two-way sync in `src/core/assets.js` (pure plan) + `src/forge/assets.js`: pull on page open and in the 5-min sweep, push after each edit; the schema is created as the admin on the app's 403 |
| `jira:entityProperty` | Indexes the `pullcord` property: `pullcordState`, `pullcordStation`, `pullcordLine`, `pullcordCause`, `pullcordLevel`, `pullcordMinutes`, `pullcordOpened` |
| `action` ×4, `rovo:agent`, `rovo:mcp` | `get-open-alarms`, `get-line-stops`, `get-station-history`, `find-procedure`; agent "Line Coach"; same four tools over MCP |
| `webtrigger` | Development-only probe for scripts (answers 404 outside the development environment) |

## Code
- `src/core/` — pure logic (state machine, escalation, shifts, Pareto, sample factory, settings), tested with vitest.
- `src/forge/service.js` — use cases. Order of a change: SQL (event + row with optimistic `seq`) → Realtime publish → Jira (work item, property, comment, transition) in parallel. Jira failures never undo the stop.
- `src/forge/db.js` — every SQL statement; `src/forge/atlassian.js` — Jira, Confluence, Realtime adapters.
- `resources/ui/` — React + vite: `Station.jsx`, `Board.jsx`, `Panel.jsx`, `Settings.jsx`; `live.js` = Realtime subscription with seq de-duplication and a 10 s safety re-read (off with `?nopoll=1`).

## Realtime
One channel per installation, `pullcord.<random secret in SQL>`. The resolver signs subscribe-only tokens; the server signs publish tokens. Events are hints (`{type, alarmId, seq, state, level}`); screens re-read state when `seq` advances. Publishing works from resolvers, the dev webtrigger and the queue consumer.

## Evidence (development environment, demo site)
- Tests: 85 vitest cases green (`npx vitest run`).
- Live round (`scripts/live/p6-giro.cjs`, output `docs/foto/p6/giro.txt`): tap→red 1.0–1.6 s with polling off (3 warm runs: 1430/1375/1369 ms), timer +3 s over 3 s, escalation at 62–66 s, amber 1.9–3.0 s after "I'm on it" in the Jira panel, green 1.4 s after "Problem solved", 1.5 min in SQL equal to the property read via REST, events `open>escalate>ack>resolve`.
- Empty site → one click → 12 tiles in 9 s (`docs/foto/p4/`).
- Rovo: six questions, seven action calls in `forge logs` with the right parameters, answers grounded in the data (`docs/foto/p5/`).
- Not proven: the MCP server from an external client; Teamwork Graph names (the Graph returns only team IDs to the app, so "who can take it" uses Jira assignable users).
