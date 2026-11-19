# Pullcord — the andon cord for factories that run on Jira

A line stops. One tap on the station tablet turns the shift-lead TV board red in 1–3 seconds, opens a Jira work item, escalates until someone takes it, and counts the lost minutes by itself. Built on Atlassian Forge (Runs on Atlassian).

- **Station tablet** — one large button per cause, made for gloves; double taps never open a second stop.
- **Shift-lead TV board** — every station of every line: red = waiting, amber = someone is on it, green = running, with live timers pushed through Forge Realtime.
- **Jira panel** — take / solve the stop, procedure from Confluence, history, people.
- **Line Coach (Rovo agent)** — answers questions about stops and can take one; the same tools are exposed over MCP.
- **Jira Assets** — lines and stations synced two ways with the `PULLCORD` schema.

## Install and try it
See [docs/judges.md](docs/judges.md): installation link, scopes, and how to load the sample factory in one click.

## Build
```
npm install
npm run build      # Custom UI bundles
npx vitest run     # tests
forge deploy && forge install
```

Architecture and evidence: [docs/how-built.md](docs/how-built.md). Impact simulation (declared, not a measurement): [docs/impact-simulation.md](docs/impact-simulation.md).

## License
MIT — see [LICENSE](LICENSE).
