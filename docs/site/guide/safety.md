# Safety

{brand} is built to be safe with production databases. Every connection has an environment and a safe mode level, and {brand} checks every statement against that level before it runs, wherever it comes from: the SQL editor, edits in the data grid, structure changes, imports, SQL files and backup restores.

## Environments

Each connection has an environment: **local**, **development**, **testing**, **staging** or **production**. You set it in the connection form, next to its colour. The environment decides:

- the connection's default safe mode level (below);
- how the window marks the connection, so you always know where you are.

## Safe mode levels

| Level                              | What it does                                                                       |
| ---------------------------------- | ---------------------------------------------------------------------------------- |
| **Off**                            | Everything runs without asking.                                                    |
| **Confirm destructive statements** | Asks before statements that drop, truncate or change every row.                    |
| **Confirm writes**                 | Asks before anything that changes data or structure.                               |
| **Confirm every statement**        | Asks before every statement you run from the editor or a SQL file.                 |
| **Read-only**                      | Only reads run. Changes are refused, and the database session itself is read-only. |

Browsing tables and the object tree never asks: {brand} only reads there.

### The default for each environment

A new connection uses **Use environment default**. Out of the box the defaults are:

| Environment | Default level                  |
| ----------- | ------------------------------ |
| Local       | Confirm destructive statements |
| Development | Confirm destructive statements |
| Testing     | Confirm destructive statements |
| Staging     | Confirm writes                 |
| Production  | Confirm writes                 |

Change them in **Settings → Safety → Default safe mode per environment**. Connections on the environment default pick up the change at once. Lowering the production default asks you first, and turning it off asks you to type `production`.

### Changing a connection's level

- In the connection form, set **Safe mode** to a level or to **Use environment default**.
- While connected, click the safe mode item in the status bar and pick a level, or run **Change safe mode level** from the command palette.

Lowering the level of a production connection asks you first. Turning safe mode off on production asks you to type the connection's name.

## What counts as destructive

{brand} reads each statement and sorts it into a kind: **READ**, **WRITE**, **DDL** (structure), **TRANSACTION**, **SESSION** or **UNKNOWN**. A statement is destructive when:

- an `UPDATE` or `DELETE` has no `WHERE` clause, so it affects every row;
- it deletes every row in a table;
- it drops an object, and everything in it;
- it truncates a table;
- it removes a column or constraint, and its data;
- it turns off read-only mode for the session.

A statement {brand} doesn't recognise is treated as a write, to be safe.

## The confirmation dialog

When a statement needs your OK, {brand} shows a dialog before anything runs.

<DocsScreenshot name="safety-confirm" alt="The confirmation dialog listing two statements, one marked destructive, on a production connection" />

- The heading names the connection and its environment, such as "Run 3 statements on prod-eu (production)?". For grid edits it reads "Commit changes to …", for structure changes "Apply structure changes to …", and so on.
- It lists every statement exactly as it will run, with its kind, and marks destructive ones with the reason in plain words.
- The button says what will happen: **Run 3 statements**, **Commit changes**, **Apply changes**, **Import**, **Run file** or **Restore**.
- **Cancel** has the focus, so pressing Enter by accident doesn't run anything.

What you review is exactly what runs: {brand} runs the statements you saw, byte for byte, or nothing.

### Typing the connection name on production

On a production connection, when at least one statement can't be undone, the dialog also asks you to type the connection's name. The confirm button stays disabled, and Enter does nothing, until the name matches exactly.

You can turn this off in **Settings → Safety** with **Type the connection name for destructive statements on production**. We recommend leaving it on.

## Read-only connections

With **Read-only**, {brand} refuses anything that isn't a read before it reaches the database. It also opens the database session read-only where the engine supports it, as a second line of defence:

- PostgreSQL: every transaction is read-only.
- MySQL and MariaDB: every transaction is read-only. These engines still allow some structure changes in a read-only transaction, so {brand}'s own check is what stops them.
- SQLite: the file is opened read-only.

Editing in the data grid is turned off, and the window title ends in "(read-only)".

## Knowing where you are

{brand} makes the connection you're working on hard to miss:

- **The environment badge** in the status bar shows the environment in its colour, or in the connection's colour if you picked one. On production it is always red and reads **PRODUCTION**.
- **The window title** names the connection, then "— production" on a production connection and "(read-only)" when safe mode is read-only.
- **Colours.** The connection's colour, or its environment's when it has none, marks it in the window and on the welcome screen.

## Every change shows its SQL first

Edits in the data grid, structure changes and imports all show the exact SQL they will run before you commit. That review counts as the confirmation, so you aren't asked twice.

## The safety ladder: every applet, every risky action

Statements in {applet.database} follow the safe mode levels above. Every other risky action in {brand}, such as running code on a server, deploying, or creating a server, follows the **safety ladder**: a rung for each kind of action, per environment.

| Kind of action  | Examples                                                           |
| --------------- | ------------------------------------------------------------------ |
| **Write**       | Code that changes data; editing a file on a server                 |
| **Destructive** | Deleting a server, a database or a site                            |
| **Run code**    | Running a scratchpad on a target                                   |
| **Deploy**      | A release, a rollback, running migrations                          |
| **Provision**   | Creating, resizing or destroying servers; firewall and key changes |

The rungs, lightest to strictest:

| Rung              | What it does                                                                                                                                              |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Allow**         | Goes ahead without asking.                                                                                                                                |
| **Confirm**       | Asks once, in the environment's colour, with a summary of what will happen.                                                                               |
| **Preview first** | Needs a dry run or preview of exactly what will happen, then asks. Any change needs a new preview, and a preview is good for 15 minutes and one approval. |
| **Type the name** | Asks you to type the environment (in a Project) or the target's name.                                                                                     |
| **Block**         | Never allowed there.                                                                                                                                      |

Running code can't be previewed yet: until the code applet's dry run arrives, **Preview first** for running code refuses every run, so use **Type the name** or **Block** there for now. The same goes for **Code runs start read-only** in Settings, which takes effect with the code applet's run levels.

Out of the box:

| Environment                 | Write         | Destructive   | Run code | Deploy        | Provision     |
| --------------------------- | ------------- | ------------- | -------- | ------------- | ------------- |
| Local, Development, Testing | Allow         | Confirm       | Allow    | Allow         | Confirm       |
| Staging                     | Confirm       | Type the name | Confirm  | Confirm       | Confirm       |
| Production                  | Preview first | Type the name | Confirm  | Type the name | Type the name |

Change any of this in **Settings → Protected environments**. An environment is **protected** when running code there asks first; by default that's staging and production.

### Team floors

A team can commit a minimum rung for each environment of a Project in its project file, under `safety`:

```json
"safety": { "production": { "execute": "typed", "write": "typed" } }
```

The keys are the environments' keys; the kinds of action are `write`, `destructive`, `execute` (run code), `deploy` and `provision`; the rungs are `allow`, `confirm`, `preview`, `typed` and `block`. Anything else makes the project file invalid.

What applies is the stricter of the team floor and your own setting: you can be stricter than your team, never looser. The confirmation before running code says where its rung came from ("The team's project file for shop requires this"), the SQL confirmation names the Project environment whose floor asked for more, and **Settings → Protected environments** lists the active Project's floors. While the project file is invalid or missing, {brand} keeps the last valid floor; to remove a floor, commit a valid file without it.

Team floors also tighten SQL. For a connection linked to a Project environment with a floor, a statement that writes needs at least the floor's **write** rung, and a destructive one at least its **destructive** rung (and never less than its write rung): **Confirm** or **Preview first** ask for a confirmation (the confirmation shows the exact statements, so it is the preview), **Type the name** asks you to type the connection's name, and **Block** refuses the statement. The dialog says which Project environment asked for it. Without a floor, safe modes work exactly as described above.

## The Project timeline

Each Project keeps a timeline of what happened on its protected environments: every confirmation you approved or cancelled and every action the safety ladder blocked, with the rung and where it came from (your setting, the default, or the team's project file), and structure changes applied to a linked connection. Open it from the Project overview's **Timeline** tab, or run **Show the Project timeline** (`timeline` in the command palette).

Filter it by environment, applet, who acted and what happened, and **Export…** it as Markdown (one table) or JSON, for an audit. The timeline stays on your computer: {brand} never sends it anywhere. Each Project keeps 90 days or 5,000 entries, whichever comes first; change that in **Settings → General → Project timeline**. Removing a Project removes its timeline.
