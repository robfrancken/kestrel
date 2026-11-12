# Projects and environments

A **Project** is a codebase's folder, as {brand} sees it: its **environments** (such as Local, Staging and Production) and, for each environment, the databases, servers and scratchpads that belong to it. With a Project chosen, every applet knows which environment you're working in, puts that environment's things first, and applies its safety rules.

Projects are personal: they live on your computer. A team can share a Project's environments and safety rules by committing a [project file](#the-project-file) to the repository.

## Open a folder as a Project

1. Click the Project picker at the left of the title bar (it reads **No Project** until you choose one) and choose **Open folder as Project…**. You can also click **Open folder as Project…** on [Home](./home.md), or run **Open folder as Project…** from the command palette.
2. Choose the codebase's folder.
3. {brand} looks at the folder and shows what it found. Check the **Name**.
4. Set up its **Environments**: give each a name and an **Environment** (local, development, testing, staging or production), which says how careful {brand} is there. A new Project starts with one, **Local**; **Add environment** adds another. If the folder already has a project file, the dialog says so instead: the file brings its own environments. A project file that can't be read stays untouched, and the Project starts with one **Local** environment until it's fixed.
5. Click **Open as Project**.

<DocsScreenshot name="open-folder" alt="The Open folder as Project dialog for /Users/dev/Code/blog, with its name, what was detected in the folder and one Local environment" caption="Open folder as Project" />

{brand} only reads the folder: it never runs the project's code, and it never writes to the folder unless you ask it to save the [project file](#the-project-file). Under **Detected** it lists what it found: the framework (such as Laravel), the PHP and Node.js versions the project asks for, its Git remote and default branch.

## The Project switcher

The button at the top of the sidebar shows the window's Project and environment, such as **shop · Local**, with a small dot in the environment's colour. Click it to change them. Each window has its own, so you can work on production in one window and on your local copy in another.

<DocsScreenshot name="project-picker" alt="The Project switcher open, with No Project, the Projects shop, broken and old-shop (Folder missing), Open folder as Project… and Manage Projects…" caption="The Project switcher" light-only />

- **Projects** lists **No Project** and your Projects. A Project whose folder has gone shows **Folder missing** and can't be chosen until you [locate it](#when-a-folder-moves). Press <kbd>⌥⌘P</kbd> / <kbd>Ctrl+Alt+P</kbd> to open the switcher from the keyboard.
- **Environments** shows once a Project is chosen: the Project's environments, each with its tag, and **Edit environments…**. The status bar's pill in {applet.database} is the open connection's environment, and the window colour follows the connection while one is open. <kbd>⌥⌘N</kbd> / <kbd>Ctrl+Alt+N</kbd> opens the switcher too.
- **Open folder as Project…** and **Manage Projects…** close the menu.

<DocsScreenshot name="environment-picker" alt="The Project switcher open on shop, listing the Projects, then Local, Staging and Production with their tags, and Edit environments…" caption="The Project switcher with a Project chosen" light-only />

The environment you choose decides:

- **What comes first.** {applet.database}'s start page lists each Project's connections first, under the Project's name, and {applet.code} lists the Project's scratchpads under **This project**. Nothing else is hidden.
- **Where the [command palette](./command-palette.md#verbs)'s verbs act**: `connect`, `open`, `timeline` and `tinker here` use this environment.
- **How careful {brand} is.** Risky actions follow [the safety ladder](./safety.md) for the environment's tag, made stricter by any [team floor](./safety.md#team-floors) in the project file.
- **How the window looks.** On staging and production the title bar takes the environment's colour, and production is always red. See [The window](./window.md#the-title-bar).

## The Projects overview

Open it with **Manage Projects…** in the Project picker, **Show Project overview** in the command palette, or **All Projects** on Home; with no Projects yet, it opens on **Open folder as Project…**. Your Projects are listed on the left; the one you pick shows on the right, with its folder, **Delete Project…**, and two tabs: **Overview** and **Timeline**.

<DocsScreenshot name="projects-overview" alt="The Projects overview on shop, scrolled to its environments: what was detected in its folder, the database in .env, and Local, Staging and Production with their linked connections and the server shop-prod, each with New scratchpad, Show the Project timeline, Link existing… and Create new…" caption="The Projects overview" light-only />

The **Overview** tab shows, from the top:

- **The project file's state:** **Environments come from the project file in the repository.**, or **Local only: environments are stored on this computer.** with **Write project file**, or **The project file is invalid** with the line and the problem. See [The project file](#the-project-file).
- **Detected:** what {brand} found in the folder.
- **Database in .env:** when the project's `.env` names a database, its driver, host, port, database and user (never the password), with a button to copy them. {brand} never creates a connection from it on its own; use the details in **New connection**.
- **Environments:** one card per environment, with its tag.

### Links

Each environment card lists what's **linked** to it, grouped by applet: connections under **{applet.database}**, servers under **Servers**. A connection or server can be linked to any number of Projects and environments. For each link:

- **Open** opens it: a connection in {applet.database}, a scratchpad in {applet.code}, a server in its [server form](./servers.md).
- **Unlink** (the broken-chain icon) removes the link. The connection or server itself stays.

The card's header has **hand-offs** for the environment as a whole: **New scratchpad** starts a scratchpad there in {applet.code}, and **Show the Project timeline** opens the [timeline](#the-project-timeline) filtered to it. Running a hand-off switches to the applet it belongs to. **Copy link** (the chain icon beside a hand-off) puts a [link](./command-palette.md#links) to it on the clipboard, to share with someone who has the same Project.

Under the links:

- **Link existing…** links a connection or server you already have.
- **Create new…** creates one and links it: a new connection opens the connection form, a new server opens the [server form](./servers.md).

When you delete a connection or a server, its links go too.

### When a folder moves

If a Project's folder is moved or deleted, Home and the overview say **Folder not found**. Click **Locate…** (or **Locate folder…** on Home) and choose where the folder is now. The Project keeps its environments and links.

### Deleting a Project

**Delete Project…** deletes the Project from {brand}, after asking. It deletes the Project's links, its timeline (approvals and blocks), its deploy history and its code runs on this computer, and it can't be undone. The folder and its project file are left as they are.

## Editing environments

Click **Edit environments…** in the overview or in the environment picker. Each environment has a name and a tag; change them, **Add environment**, or remove one with its bin button. Then click **Save**.

<DocsScreenshot name="projects-environments" alt="The Environments editor in the Projects overview, with Local, Staging and Production rows, each with a name, a tag and a remove button, and Add environment" caption="Editing environments" light-only />

- The tag, shown as **Environment**, decides the environment's colour and how careful {brand} is before risky actions on everything linked to the environment. Production is the strictest. It's saved with the Project, and in its project file when it has one.
- A tag that makes {brand} less careful than before shows **Looser than before**, and **Save** asks first (**Lower protection**). You can raise it again later.
- Each environment also has a **key**, made from its first name, such as `staging`. Links, the project file and [links you share](./command-palette.md#links) use the key, so renaming an environment later keeps everything pointing at it.
- Removing an environment that has links asks first and names them: **These are unlinked**. The connections and servers themselves stay.

When the Project has a project file, saving writes the new environments to it.

## The project file

A Project's environments can live in a file committed to the repository, so the whole team shares them: `.<command>/project.json` in the project's folder, where `<command>` is the name of {brand}'s [command-line tool](../install.md#command-line-tool).

```json
{
  "version": 1,
  "name": "shop",
  "environments": [
    { "key": "local", "name": "Local", "tag": "local" },
    { "key": "staging", "name": "Staging", "tag": "staging" },
    { "key": "production", "name": "Production", "tag": "production" }
  ],
  "safety": { "production": { "execute": "typed" } }
}
```

- **Write project file**, in the overview, writes the file from the environments you set up. It never commits or stages anything; that's up to you.
- Once the file exists, it's where the environments come from. Edit them in {brand} or in the file: {brand} notices changes to the file and keeps the parts it doesn't know as they are.
- Each applet keeps its own settings for the Project in its own key: `safety` holds the [team floors](./safety.md#team-floors), `code` says where {applet.code} runs scratchpads in each environment (see [Targets](../code/targets.md)), `review` holds the team's [checklists](../review/checklists.md), and `deploy` holds the [deploy recipe](../deploy/recipe.md).
- **No secrets.** The file must not contain passwords, tokens, passphrases, private keys, user names, or connection and server ids, at any depth: a file that does is invalid. Host names are fine. Each person links their own connections and servers.
- If the file is invalid, the overview says **The project file is invalid** with the line and the problem, and the Project keeps working with the last good version.

## The Project timeline

Each Project keeps a timeline of what happened on its protected environments: every confirmation you approved or cancelled, every action [the safety ladder](./safety.md) blocked, code runs and structure changes on linked connections. Each entry says who did it, when, in which environment and applet, and which rung of the ladder applied and where that rung came from: **default**, **you**, or the **team**'s project file.

Open it from the overview's **Timeline** tab, from **Recent activity** on Home, or with `timeline` or **Show the Project timeline** in the command palette.

<DocsScreenshot name="projects-timeline" alt="The Timeline tab of shop, with filters for environment, applet, actor and kind, and entries for a deploy, a DROP TABLE, an UPDATE and a structure change" caption="The Project timeline" light-only />

- Filter it by **Environment**, **Applet**, **Actor** (**Everyone**, **You** or **Agents**) and **Kind** (such as **Approval**, **Code run** or **Structure change**). **Load more** shows older entries.
- An entry that points at something opens it.
- **Export…** saves the timeline, as filtered, as Markdown (one table) or JSON, for an audit.

The timeline stays on your computer: {brand} never sends it anywhere. Each Project keeps 90 days or 5,000 entries, whichever comes first; change that with **Project timeline** in **Settings → General**.
