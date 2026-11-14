# mcp

Settings → Agents (WP 5.18 plan §3.8, MCP-2, MCP-6, MCP-8): the suite MCP server as the user controls it. A suite-wide
feature that contributes one settings section, `mcp` (order 78, after Network), and no commands. The core holds the
bridge's switch, each connection's access and the sources (`mcp.*`, 2.39.0), never settings or a connection, and checks
them again on every bridge call; this section only shows and changes them.

## What it shows, top to bottom

1. **MCP server:** the bridge's switch, Listening / Not running / Off, and the connected agents (name, version,
   Project, since), from `mcp.status` and `mcp.changed`. Not running means the switch is on but nothing listens.
2. **Set up an agent:** `mcp.snippets` in tabs (Claude Code, Cursor, other clients), each with **Copy**. They hold the
   launcher, never the token. A temporary copy (a disk image) gets "Move {brand} to Applications first"; no launcher
   (a build without one) says there is nothing to set up, and so does a core that can't build snippets yet.
3. **Connections,** grouped by Project (from `projects.list` and `projects.resolve`'s Database links), then No Project.
   Each row has **Read** and **Let agents change data** (Writes). Turning Writes on asks first, saying agents change
   rows without asking, up to the row limit.
   - A connection is protected by the core's rule (plan §3.1.4, review of #430): its tag is staging or production,
     its tag's effective policy is protected (`safety.effectivePolicy`), or any environment it is linked to is
     protected by tag or by policy. Writes is disabled there with the reason beside it, and needs Read everywhere.
   - Turning Read on always opens the opt-in dialog, which says "What an agent reads is sent to its AI provider."
     A protected connection adds the trifecta warning and the read-only-user advice and needs its name typed; one
     with a pre-connect command says agents can use it only while it is open in {brand}. If the core finds a
     connection protected where this list didn't (`nameMismatch`), the dialog asks for the name after all.
   - A row whose access has `needsConfirm` (it became protected after it was opted in) shows **Confirm again** in place
     of its switches, which always opens the typed dialog.
   - The list is read again on `projects.changed`, `mcp.changed` and a saved connection (the shell's connections
     store), since each can protect a connection or change its access.
4. **Also readable:** review findings, captured requests and deploy history, each off by default, each saying what it
   exposes and "What an agent reads is sent to its AI provider." Findings and captured requests also say they can
   include rows and bindings from connections that aren't turned on (Q6). Server monitoring sits with them, worded the
   same way: the monitor's tools, behind the setting `mcp.monitor`, which stays on this computer (never synced or
   imported) where the others are the core's sources.
5. **Token:** **Rotate token** (`mcp.rotateToken`), which disconnects every agent; offered only while the bridge
   listens.
6. **Limits:** `mcp.maxRows`, `mcp.timeoutSeconds` and `mcp.writeRowsMax` (#448), applied on change, with an inline
   error when the core rejects a value. Their labels live under `settings.setting.mcp.*` in this feature's locale.
7. **Activity:** the last 100 calls, newest first (`mcp.activity.list`, then `mcp.activity`): when, agent, tool,
   target, outcome and reason.

Agent, connection and Project names, versions and targets are shown as text only, with control characters made
visible (`visibleControls`). The console log's `mcp` origin and its "MCP · <agent>" pill are in the database applet's
console-log feature.

## Files

| File                           | What it holds                                                                                                   |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `composables/agents.ts`        | `useAgents`: loading, events and the core calls                                                                 |
| `composables/connections.ts`   | the opt-in request and the rows' types; grouping and protection are `#app/shared/composables/connection-groups` |
| `composables/activity.ts`      | `addActivity` (pure): newest first, the last 100                                                                |
| `components/AgentsSection.vue` | the section                                                                                                     |
| `components/OptInDialog.vue`   | the opt-in and Confirm again dialog                                                                             |
| `sections/agents.ts`           | the section's definition                                                                                        |

Test ids: `mcp.section`, `mcp.bridge.switch`, `mcp.bridge.status`, `mcp.clients`, `mcp.client`, `mcp.clients.none`,
`mcp.snippets.tab.<client>`, `mcp.snippets.text.<client>`, `mcp.snippets.copy.<client>`, `mcp.snippets.temporary`,
`mcp.snippets.none`, `mcp.connections.group.<project id | none>`, `mcp.connection.<id>`, `mcp.connection.<id>.read`,
`mcp.connection.<id>.writes`, `mcp.connection.<id>.writesReason`, `mcp.connection.<id>.confirmAgain`,
`mcp.connections.empty`, `mcp.optIn.dialog`, `mcp.optIn.provider`, `mcp.optIn.again`, `mcp.optIn.trifecta`,
`mcp.optIn.readOnlyUser`, `mcp.optIn.preConnect`, `mcp.optIn.typedName`, `mcp.optIn.error`, `mcp.optIn.cancel`,
`mcp.optIn.confirm`, `mcp.source.<source>`, `mcp.source.<source>.description`, `mcp.rotate`, `mcp.limits.<field>`,
`mcp.limits.<field>.error`, `mcp.activity.row`, `mcp.activity.empty`.
