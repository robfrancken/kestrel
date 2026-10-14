# network

Settings → Network (suite principles §3.4, F2): the Network ledger. A suite-wide feature that contributes one settings section, `network` (order 75, after Privacy). It has no commands of its own; `settings.open { section: 'network' }` opens it, and the shared error block offers that for `EGRESS_DENIED`.

## What it shows

`egress.ledger`, loaded when the section is shown and on **Refresh**: every host {brand} reached or tried to reach, grouped by applet (`{applet.<id>}`, then `{brand}` for the shell and the core). Each row has host:port, the reason, what configured it ("Connection shop-prod", "The update check", …), first seen, last used, how many connections were made and refused, and whether it's allowed now. The core decides `allowed`: a live rule covers the host, or its owner's configuration still needs it.

**Open** goes to the owner when this app can show it: `connections.edit { connectionId }` for a connection that still exists, `settings.open { section: 'servers' }` for a Server once a Servers section is registered, `settings.open { section: 'general' }` for the update check.

**Export…** asks for a file (a typed path in browser mock mode) and calls `egress.export`, which writes the ledger as JSON.

## Files

| File                            | What it holds                                             |
| ------------------------------- | --------------------------------------------------------- |
| `composables/ledger.ts`         | grouping, owner wording and links (pure), and `useLedger` |
| `components/NetworkSection.vue` | the section                                               |
| `sections/network.ts`           | the section's definition                                  |

Test ids: `network.section`, `network.refresh`, `network.export`, `network.group.<applet id | suite>`, `network.row`, `network.row.host`, `network.row.owner`, `network.row.status`, `network.row.open`, `network.empty`; the error block's button is `shared.errorBlock.openLedger`.
