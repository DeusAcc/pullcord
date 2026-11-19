<!-- judges.md — how to test Pullcord. Install link generated 18/11/2026 (Distribution: Sharing with anyone, production). -->
# Testing Pullcord

**You need:** a Jira Cloud site where you are a **site/Jira administrator** (Pullcord writes work items and properties, and only admins can build the sample factory or change settings), with at least one Jira project (Jira now calls them *spaces*) that has the **Task** work type — any Scrum/Kanban software space will do. On a brand-new site Jira asks you to create one first. Confluence on the same site is optional: with it, procedures become Confluence pages; without it, they stay as text.

1. Install Pullcord from the link in the submission (also below) and accept the scopes (Jira read/write, Confluence pages, app storage).
2. Open **Apps → Pullcord**. On an empty site you see "Pullcord isn't set up on this site yet": click **Create sample factory** (about 10 seconds).
3. In **Settings** at the bottom of the same page, pick the Jira project (space) for stop work items in **Jira project** — it starts on "No work items" — and wait for "Saved". Leave escalation on "Demo: 1, 5, 15 min".
4. Open two windows side by side:
   - TV board, full screen (replace only `<your-site>`): `https://<your-site>.atlassian.net/forge-apps/a/535ceadd-fe5b-46d0-bd52-eec2311f8eea/e/1d5dfdb8-c71f-40d0-84cd-c85480158484/r/pullcord/board`
   - Tablet: the same address ending in `/station/L1-S3` instead of `/board`.
   - (**Open the board** and the **L1-S3** tile on the Pullcord page open the same screens inside the Jira frame, with the sidebar; the addresses above are the TV/tablet view.)
5. On the tablet tap **Material missing**. The L1-S3 tile on the board turns red within 1-3 seconds (no refresh: Forge Realtime) and starts counting.
6. Wait one minute without doing anything: the board and the tablet show "Escalated to level 1" and the work item gets an escalation comment.
7. Open the work item (its key is on the tablet, e.g. OPS-1). At the bottom of the right column, expand **Pullcord line stop** (it opens as the **Pullcord** panel) and click **I'm on it**: the board turns amber and the tablet says who is coming.
8. On the tablet **press and hold** **Hold to confirm: problem solved** for about a second: green again ("Done, thanks"). The work item is moved to Done and its property holds the minutes. Try JQL `pullcordState = resolved ORDER BY created DESC`.
9. Rovo (if your site has it): click **Ask Rovo**, pick **Line Coach** from the agent menu at the top of the chat ("Rovo ⌄"), and ask "Which stations are stopped right now?" or "What cost us the most minutes this week?".

**Known limits:** lines and stations live in Jira Assets only on sites with Jira Service Management (elsewhere in Pullcord alone). The Rovo MCP server is declared and deployed, but we have tested the actions only through the Rovo agent.

## Install
- **Installation link** (production, Jira; connects to Confluence if present): https://developer.atlassian.com/console/install/535ceadd-fe5b-46d0-bd52-eec2311f8eea?signature=AYABeJmlkOYqVgBrsu9umPGhy4YAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBYe%2Btp%2FjUkw3QlkRu4swWxgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDCtNJE7IYzSjFCGZkgIBEIA7Jv0PuFQnTCHAN3JmhQ2bwAv2zxGs9pshUKlx3RVBhyck09dCh%2F1IpGzI2aqIdZE7ejUkOITQIGWIyVgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgE%2Fnql0DG4%2FVD3tjkYzDtu1AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMWu4MyfYReuO2iQZcAgEQgDu%2BHGxcMaFw%2BGPz7ds1cHN33BLzJmQLA9x1wAgeOeE6Oco5AkhBboV7YoO91sfQFroQLnE8hr1wTz%2BWpgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEATt565bajj6TB9E0%2FdP22%2BoAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzxlYXaaALOdie2uVsCARCAO4LSg8PCM0zkwGdPSE6bdmJIKBAMf4G0vjLbWYHfX%2BJcE6ROIPbd8DdrQPXixoP2u0eDs1LyddFRh1s1AgAAAAAMAAAQAAAAAAAAAAAAAAAAAB8veygUYeltuLgaQVsNm9b%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJlxd%2F4TjwbDjTalUq%2FNkJC0tf2zzm9vTxjno2k4zm5mYCm8Ys8DXmGvIpIoWPwQWhLfTuvUtlBNoaNBEOoJqhMIxo%3D&product=jira&product=confluence
- Privacy policy: https://one-atlas-uxvi.atlassian.net/wiki/external/OWVlZjczNDg1MzVjNGY1ZGI3MDcxNDcyZmQxZGE4MzQ
- Terms of use: https://one-atlas-uxvi.atlassian.net/wiki/external/MDA1ZjJkYzZlMjYyNGRmMWE2YTg3ZDIxMjdhYTIwMjU
- Support: https://one-atlas-uxvi.atlassian.net/wiki/external/Y2Q4MjQ2ODU3ZDBhNDYwZTkyODJlYjQ0NDE3ZjE4NGY (gare@piratefly.com)
