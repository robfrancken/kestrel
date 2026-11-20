# The safety ladder

{brand} is built to be safe with production. Before a risky action, in any applet, it checks two things: the **environment** you're acting on, and the **kind of action**. Together they pick a rung on the **safety ladder**, from going ahead without asking to never allowing it. The closer you are to production, the higher the rung.

SQL in {applet.database} has its own, finer controls: each connection's **safe mode** reads every statement before it runs. [Safe mode](../database/safety.md) explains it. The ladder's [team floors](#team-floors) can make safe mode stricter, never looser.

## Environments

Everything you can act on has an environment, and every environment has a **tag**: **local**, **development**, **testing**, **staging** or **production**.

- A [Project's environments](./projects.md#editing-environments) each have a tag, shown as their **Environment**. With a Project chosen in the sidebar, its environment is what the ladder looks at.
- A database connection has an environment, set in the connection form. See [Connections and SSH](../database/connections.md).
- A [server](./servers.md) has one too, its **Environment**, used when it's reached outside a Project.

The tag decides how careful {brand} is there, and how it looks: each tag has its colour, and production is always red. On staging and production a solid line in that colour runs along the top of the window, on production the whole title bar is red too, and in {applet.database} the status bar shows the connection's environment. See [The window](./window.md#the-title-bar).

## Kinds of action

| Kind of action  | Examples                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------ |
| **Write**       | Code that changes data and keeps the change; editing a file on a server                          |
| **Destructive** | Deleting a server, a database or a site; code that looks destructive, on a protected environment |
| **Run code**    | Running a scratchpad at Read-only or as a Dry run, which don't keep database changes             |
| **Deploy**      | A release, a rollback, running migrations                                                        |
| **Provision**   | Provisioning a server; installing PHP or a service; firewall changes                             |

A scratchpad run in {applet.code} is **Run code** at the **Read-only** and **Dry run** levels, and **Write** at the **Write** level or when it applies a dry run. On production, runs start at **Read-only**. [Run levels](../code/query-lens.md#run-levels) explains them. **Deploy** covers a deploy or a rollback in [{applet.deploy}](../deploy/index.md), whose plan is its preview (see [Approve and go live](../deploy/deploying.md#approve-and-go-live)). **Provision** covers changing a server in {applet.deploy}: [provisioning](../deploy/provisioning.md) it, installing PHP or a [service](../deploy/services.md), and [firewall](../deploy/firewall.md) changes. Each shows its change set first (see [Review changes](../deploy/servers.md#review-changes)).

## The rungs

From the lightest to the strictest:

| Rung              | What it does                                                                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Allow**         | Goes ahead without asking.                                                                                                                                        |
| **Confirm**       | Asks once, in the environment's colour, with a summary of what will happen.                                                                                       |
| **Preview first** | Needs a preview of exactly what will happen, such as a dry run, then asks. Any change needs a new preview, and a preview is good for 15 minutes and one approval. |
| **Type the name** | Asks you to type the environment's key in a Project, such as `production`, or else the target's name.                                                             |
| **Block**         | Never allowed there.                                                                                                                                              |

Out of the box:

| Environment                 | Write         | Destructive   | Run code | Deploy        | Provision     |
| --------------------------- | ------------- | ------------- | -------- | ------------- | ------------- |
| Local, Development, Testing | Allow         | Confirm       | Allow    | Allow         | Confirm       |
| Staging                     | Confirm       | Type the name | Confirm  | Confirm       | Confirm       |
| Production                  | Preview first | Type the name | Confirm  | Type the name | Type the name |

Where **Write** is **Preview first** (production, out of the box), {applet.code}'s preview is a **Dry run**, and a run at **Write** is refused. Run a Dry run, then **Apply** it within 15 minutes: Apply asks once, and keeps the changes only if they match the dry run's. See [Apply](../code/query-lens.md#apply).

## The confirmation

When a rung asks, {brand} shows **Confirm:** and the kind of action, such as **Confirm: Run code**, before anything happens, in the environment's colour.

<DocsScreenshot name="safety-ladder-confirm" alt="The Confirm dialog for a scratchpad run on shop · Production, naming the target server and the code, with Default for Production, Cancel and Run" caption="Confirm: a run on production" />

- It names the applet, what it acts on and the environment: **{applet.code} asks before it acts on shop · Production (server shop-prod:/var/www/shop/current) in this environment.**
- It shows what will happen, as plain text.
- It says where the rung came from: **Default for Production**, **Set by you**, or **The team's project file for shop requires this**.
- After a preview, it says how old the preview is: **Previewed 2 minutes ago: …**.
- For **Type the name**, it reads, for example, **Type production to confirm.**, and **Run** stays disabled until the **Name to type** field matches.

**Cancel**, <kbd>Escape</kbd> and closing the dialog all cancel. A blocked action doesn't ask: it fails with a message such as **Production doesn't allow deploy actions**, and says where to change it.

## Protected environments

An environment is **protected** when running code there asks first, that is when its **Run code** rung is above **Allow**. Out of the box, that's staging and production. {brand} takes extra care in protected environments: by default, {applet.code}'s [history](../code/runs.md#what-a-stored-run-keeps) doesn't keep the values of runs there, and what happens there goes in the Project's [timeline](#the-project-timeline).

Change the ladder in **Settings → Protected environments**:

<DocsScreenshot name="settings-protection" alt="Settings, Protected environments: a grid of rungs for each environment and kind of action, a Database read-only for code runs switch per environment, what each rung means, Reset to defaults and the team floors of shop" caption="Settings: Protected environments" light-only />

- Choose a rung for each environment and kind of action. A rung looser than the default says **Looser than the default**.
- **Code runs start read-only**, for the environment chosen at the top, starts {applet.code}'s runs there at the **Read-only** [run level](../code/query-lens.md#run-levels), where the database refuses writes, until you allow writes. It's on by default for production; turned off there, it says **Looser than the default**.
- **Reset to defaults** puts the whole ladder back.
- With a Project chosen, **Team floors for shop** lists the rungs its project file sets, and where each rung in force comes from: **default**, **yours**, **team** or **connection**. They're read-only here: change them in the project file.
- **Safety settings** goes to the [safe mode settings](./settings.md#safety) for SQL.

## Team floors

A team can commit a minimum rung for each environment of a Project in its [project file](./projects.md#the-project-file), under `safety`:

```json
"safety": { "production": { "execute": "typed", "write": "typed" } }
```

The keys are the environments' keys; the kinds of action are `write`, `destructive`, `execute` (run code), `deploy` and `provision`; the rungs are `allow`, `confirm`, `preview`, `typed` and `block`. Anything else makes the project file invalid.

What applies is the stricter of the team floor and your own setting: you can be stricter than your team, never looser. The confirmation says when the team's file asked for more ("The team's project file for shop requires this"), and **Settings → Protected environments** lists the chosen Project's floors. While the project file is invalid or missing, {brand} keeps the last valid floor; to remove a floor, commit a valid file without it.

Team floors also tighten SQL: for a connection linked to a Project environment with a floor, a statement that writes or destroys needs at least the floor's **write** or **destructive** rung. [Team floors and SQL](../database/safety.md#team-floors-and-sql) explains how.

## The Project timeline

Each Project keeps a timeline of what happened on its protected environments: every confirmation you approved or cancelled, every action the ladder blocked, with the rung and where it came from, and significant actions such as structure changes on a linked connection. It stays on your computer, and you can export it for an audit. [The Project timeline](./projects.md#the-project-timeline) explains how to open, filter and export it.
