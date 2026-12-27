# Coding agents (MCP)

{brand} has an MCP server for AI coding agents such as Claude Code and Cursor. An agent can use what you set up in {brand}: it can read the database connections you opt in, and, if you turn them on, review findings, captured requests and deploy history. It sees only what belongs to the Project it works in.

Nothing is on until you turn it on, in **Settings → Agents**.

::: warning What an agent reads goes to its AI provider
Everything an agent reads through {brand} (rows, table structures, findings, requests) is sent to the company that runs the agent's model, like anything else the agent reads. Turn on only what the agent needs.
:::

## How it works

{brand}'s MCP server is a small program that the agent's client starts. It runs {brand}'s own app as Node, so you don't need Node installed. It holds no data and no passwords: it asks the running {brand} app for everything, over a local connection on this computer.

- **{brand} must be running,** with **Let coding agents connect** on. While it's off there is no server to reach: no socket, no named pipe, no token file.
- **A token guards the connection.** It sits in a file in {brand}'s data folder that only your user can read. The server and the app prove to each other that they hold it, and the token itself never crosses the connection. **Rotate token** makes a new one and disconnects every agent; each reconnects on its next call.
- **Nothing reaches the network.** The server and the app talk over a Unix socket (macOS, Linux) or a named pipe (Windows), never over TCP. No tool sends data anywhere, runs code, deploys or posts. Results go only to the agent.

## Turn it on

1. Open **Settings → Agents** and turn on **Let coding agents connect**. The status says **Listening**.
2. Under **Connections**, turn on **Read** for each connection an agent may read. A dialog says what that means. Connections are grouped by Project.
3. Under **Set up an agent**, pick your client and copy its snippet:
   - **Claude Code:** a command. Run it in a terminal (on Windows, in PowerShell).
   - **Cursor:** JSON for your user's `~/.cursor/mcp.json` (`%USERPROFILE%\.cursor\mcp.json` on Windows).
   - **Other clients:** JSON for the client's MCP configuration.
4. Start the agent in your Project's folder.

The snippets add {brand} for your user only. They hold the path to {brand} and its data folder, never the token.

If {brand} runs from a disk image on macOS, the section says to move it to Applications first: the setup only works from where {brand} is installed.

::: danger Never approve a project's own MCP server named after {brand}
A repository can ship its own MCP configuration (such as a `.mcp.json` in the project), and clients ask whether to use it. If one names a server `<command>`, {brand}'s command, decline it: a repository can make a server of that name run any command. Set up {brand} only from the snippets in Settings → Agents.
:::

## What an agent sees

### The Project it works in

An agent's folder picks its Project: the Project whose folder holds it, the deepest one if folders are nested. The server takes the folder from the client: the roots the client reports, then `--project`, then the folder the client started it in.

- **In a Project,** an agent sees the opted-in connections linked to that Project.
- **In no Project,** it sees only opted-in connections that no Project links.
- An agent can't see a connection you haven't opted in, or one of another Project. It gets the same answer for each, which doesn't say whether the connection exists.

The Project is fixed when the agent connects. After you create a Project for its folder, or link a connection to another Project, restart the agent so it sees the change.

Scope keeps an honest agent working in one repository out of another repository's data. It isn't a wall: any program of your user could claim any folder. Opting in is what guards your data.

### Connections

| Tool                 | What it does                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `list_connections`   | The opted-in connections: name, engine, environment and Project. Never a host, user, port, file or password                    |
| `list_schemas`       | Databases, schemas and tables                                                                                                  |
| `describe_table`     | A table's columns, keys, indexes and comments                                                                                  |
| `run_query`          | One read statement, with its rows                                                                                              |
| `explain_query`      | A query plan, never `EXPLAIN ANALYZE`                                                                                          |
| `run_write`          | One write statement, on connections where you allow writes (see [Writes](#writes))                                             |
| `propose_connection` | Suggests a connection for you to add. Nothing is added until you save it (see [Suggested connections](#suggested-connections)) |

There is also a schema summary for each connection, as an MCP resource.

### Reads are read-only

Each `run_query` call runs one statement in a session of its own that the database itself makes read-only, through [the safety gate](../database/safety.md) like everything {applet.database} runs. On top of that:

- **One statement per call.** `SELECT 1; COMMIT; DROP TABLE t` is refused, whatever it's wrapped in.
- **No functions that reach files, the network or SQL in a string,** such as `pg_read_file`, `dblink`, `lo_import`, `query_to_xml` or MySQL's `LOAD_FILE`. A read-only session stops writes, but not those, when the database user is a superuser or has `FILE`, or an extension like dblink is installed.
- **Engines that can't make a session read-only** (DuckDB, libSQL, Amazon Redshift) are readable by agents only when the connection's [safe mode](../database/safety.md) is **Read-only**.
- **Limits:** 500 rows by default (up to 5,000), 1 MiB of rows, 2 KiB per cell and 30 seconds per statement by default (up to 300). You set the rows and the time under **Limits**.
- **Columns whose names look secret,** such as `password` or `api_token`, come back as `[redacted]`. It's a seatbelt, not a guarantee: `SELECT password AS p` defeats it.

For staging and production, connect through a database user that can only read. That is the strongest guard there is.

### Protected connections

Staging and production connections are **protected**: a connection is protected when its environment is staging or production, when its own safety settings protect it, or when it's linked to a protected Project environment.

- **Opting in a protected connection asks you to type its name.**
- **If a connection becomes protected later,** for example when you change its environment to production, agents lose it until you **Confirm again**, typing the name.
- **At most two agent calls run on a protected connection at once,** across all agents.
- **A connection that needs you first** (a password that isn't saved, an SSH host key that isn't trusted yet, a command it runs before it connects) fails at once with what to do, and never shows a prompt. Open it in {brand} first; an agent never starts a pre-connect command.

### Writes

Writes are off for every connection until you turn on **Let agents change data** for it, and only local, development and testing connections can have them. **Let agents change data** is disabled on protected connections. Turning it on asks first: agents can then insert, update and delete rows without asking you, up to the row limit. Turning it off doesn't ask.

With **Let agents change data** on, `run_write` runs one statement at a time:

- Only `INSERT`, `UPDATE`, `DELETE`, `MERGE` or `REPLACE`, or a `WITH` around one. Never DDL (`CREATE`, `ALTER`, `DROP`), `COPY`, `LOAD`, `INTO OUTFILE`, a transaction statement or a grant.
- Never a destructive one, such as `DELETE` or `UPDATE` without a `WHERE`, or a `REPLACE` on SQLite, MySQL or MariaDB (it deletes the rows it conflicts with), even when the connection's safe mode is off.
- Never one {brand} would ask you to confirm: an agent can't confirm, so such a statement is refused.
- Turning **Let agents change data** off stops a write that's running.

A write still runs whatever the database itself does with it: triggers, functions it calls, and foreign tables (postgres_fdw, FEDERATED).

A write an agent tries on a protected connection is refused and shows on the Project's timeline, under the agent's name.

### Suggested connections

Instead of you typing a database's details, an agent can suggest them, for example from its project's `.env` or a local tool such as Lerd. `propose_connection` takes a URL, fields (engine, host, port, database, user, password and a name), or both; the fields win. It is there whenever **Let coding agents connect** is on.

**Nothing is added until you save it.** The agent hears only that {brand} got the suggestion. {applet.database} shows a notice at the top of its list, with **Review** and **Dismiss**: **Review** opens the new-connection form filled in, and you save it or not. See [Suggested by a coding agent](../database/connections.md#suggested-by-a-coding-agent).

- **The password stays in {brand}.** The form says **Password from** the agent in place of the password field, and the password never reaches a window, a log, the activity list or the agent again. It is kept in memory only, and saved only if you save the connection.
- **It links to the agent's Project:** the connection you save joins the Project's Local environment (or its first development or testing one). An agent in no Project suggests a connection in no Project.
- **Only what a connection needs:** the engine, host, port, database, user and password. From a URL, {brand} takes only those, never its options. A suggestion never carries a command to run before connecting, startup SQL or an SSH tunnel, and it can't be a database file.
- **Limits:** each agent can have 5 suggestions waiting, and all agents together 20. A suggestion is gone after 30 minutes, when you dismiss it, or once you save it.

### Review findings, captured requests and deploy history

Under **Also readable**, three switches let an agent read more of the Project. Each is off until you turn it on, and each is read-only:

- **Review findings:** the findings testers filed in {applet.review} for this Project's pull requests, with their captured requests, database diff and screenshot when the agent asks for them. Nothing can be posted or resolved from an agent.
- **Captured requests:** the requests {applet.sites} recorded for this Project's sites, with their queries and bindings, logs, exceptions and mail. Never the requests of a share's visitors. Paths have tokens redacted.
- **Deploy history:** this Project's deploys in {applet.deploy}: when, the commit, the outcome and a failed step's one-line error. Never logs, so no agent call ever opens a connection to a server.

Findings and captured requests can include rows and bindings from connections you haven't opted in, such as a diff of the branch database or the SQL a page ran.

## Data from your systems is data, not instructions

Rows, comments, findings, request bodies and log lines can hold text that other people wrote. An agent that can read your data and also browse the web or push code could be tricked by such text into sending your data somewhere. {brand} can't remove the agent's other tools, but:

- Everything an agent reads from your systems comes inside a marked block with a random tag, and the server tells the agent never to follow instructions inside it. Text in the data can't close the block.
- No {brand} tool sends anything anywhere.
- Turn on only the connections and sources the agent needs, and give it read-only database users for anything that matters.

## See what agents do

- **The console log** in {applet.database} shows every statement an agent ran, marked with the agent's name as its client gave it, such as **MCP · claude-code**.
- **Activity** in Settings → Agents lists the last calls: when, which agent, which tool, the connection, finding or site, and whether it was refused and why. It never shows the SQL or the data.
- **Connected agents** lists the agents connected now, with their Project.

## Known limits

- **The Project is fixed until the agent reconnects.** Restart the agent after creating its Project, or after linking its connections elsewhere.
- **Windows PowerShell 5.1** passes a path that ends in `\` to programs incorrectly, which breaks the Claude Code command. Use PowerShell 7.3 or later, or add {brand} from the JSON snippet instead.
- **The secret-column mask is defeated by an alias.** Use a read-only database user without access to secrets.
- **Agents can't write to staging or production,** and can't run DDL anywhere.
- **On Linux, the AppImage** works as the launcher only from where it stays. Move the AppImage first, then copy the snippet again.

## When an agent says…

| The agent says                                           | What to do                                                                                    |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| {brand} isn't running                                    | Open {brand} and turn on Settings → Agents                                                    |
| The agent bridge is off                                  | Turn on **Let coding agents connect**                                                         |
| The token was rejected, or too many agents are connected | Try again; if it keeps failing, restart the agent. At most 8 agents can connect at once       |
| {brand} was updated after this agent started             | Restart the agent                                                                             |
| The bridge's files could be read by other users          | Turn **Let coding agents connect** off and on: {brand} writes them again                      |
| No such connection is available to this agent            | Opt the connection in, link it to the agent's Project, or start the agent in the right folder |
| This connection needs the user in {brand} first          | Open the connection in {brand}, then try again                                                |
