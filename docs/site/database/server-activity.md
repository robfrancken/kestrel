# Server activity

Server activity shows what is running on a connection's server right now: its sessions and their queries, who is blocking whom, the locks held, and the server's status and settings. Use it when a database is slow or stuck, and to stop a query that runs away.

## Open it

Choose **Server activity** in the **Connection** menu, from the connection's right-click menu in the object tree, or from the command palette. It opens in a tab of its own. Refresh it with <kbd>⌘R</kbd> / <kbd>Ctrl+R</kbd>, or turn on **Auto-refresh** every 2, 5 or 10 seconds.

<DocsScreenshot name="server-activity" alt="The Server activity tab on prod-eu, Sessions view: session 4101 of shop_app selected, with session 4102 waiting for it shown under it, and the details: Copy statement, Open in query tab, Explain, Stop this session's query and End session on the server, its UPDATE orders statement, and Blocking 4102" caption="Server activity: Sessions" light-only />

## Sessions, locks and the server

The line under the title counts the sessions and how many are waiting. **Sessions**, **Locks** and **Server** switch between three lists:

- **Sessions:** every connection to the server, its user, what it's doing in words ("Running · 14 s", "Waiting for 412 · 9 s", "Idle in a transaction · 3 min") and its statement. Its database, client and application are in the details. A session waiting for another one is shown under it. **Hide idle**, **Hide background** and **Hide {brand}'s sessions** keep the list short.
- **Locks:** the locks held and waited for. **Only waiting** shows just the ones holding someone up.
- **Server:** the version, how long it has been up, connections, replication and SSL, and its **Variables** and **Status counters**.

Without the right privilege the server shows only your own sessions in full, and {brand} says so.

## Stop a query or end a session

Select a session to see its statement, then:

- **Copy statement**, **Open in query tab**, or **Explain** it as a [query plan](./query-plans.md).
- **Stop this session's query** cancels what it is running and keeps the session.
- **End session** disconnects it.

Both ask you first, through the connection's [safe mode](./safety.md); on production you type the connection's name. {brand} never stops its own session, and a read-only connection can't stop anything.

## Engines

PostgreSQL, MySQL and MariaDB show everything. CockroachDB shows sessions and variables, and can end a session, but has no locks or status counters. Other engines don't have server activity.
