# Projects and environments

A **Project** is a codebase's folder, as {brand} sees it: its **environments** (such as Local, Staging and Production) and, for each environment, the databases, servers and scratchpads that belong to it. With a Project chosen, every applet knows which environment you're working in, puts that environment's things first, and applies its safety rules.

Projects are personal: they live on your computer. A team can share a Project's environments and safety rules by committing a [project file](#the-project-file) to the repository.

## Open a folder as a Project

1. Click the Project picker at the top of the sidebar (it reads **No Project yet** until you have a Project, and **No Project** while none is chosen) and choose **Open a project folder…**. You can also click **Open a project folder…** on [Home](./home.md), or run **Open a project folder…** from the command palette.
2. Choose the codebase's folder.
3. {brand} looks at the folder and shows what it found. Check the **Name**.
4. Set up its **Environments**: give each a name and an **Environment** (local, development, testing, staging or production), which says how careful {brand} is there. A new Project starts with one, **Local**; **Add an environment** adds another. If the folder already has a project file, the dialog says so instead: the file brings its own environments. A project file that can't be read stays untouched, and the Project starts with one **Local** environment until it's fixed.
5. Click **Open as Project**.

<DocsScreenshot name="open-folder" alt="The Open a project folder dialog for /Users/dev/Code/blog, with its name, what was detected in the folder and one Local environment" caption="Open a project folder" />

{brand} only reads the folder: it never runs the project's code, and it never writes to the folder unless you ask it to save the [project file](#the-project-file). Under **Name** it lists what it found: the framework (such as Laravel), the PHP and Node.js versions the project asks for, its Git remote and default branch.

## The Project switcher

The button at the top of the sidebar shows the window's Project, such as **shop**. Click it to change it. Each window has its own, so you can work on production in one window and on your local copy in another.

<DocsScreenshot name="project-picker" alt="The Project switcher open, with No Project, the Projects shop, broken and old-shop (Folder missing), Open a project folder… and Manage Projects…" caption="The Project switcher" light-only />

- **Projects** lists **Not in a Project** and your Projects, with a check on the window's. A Project whose folder has gone shows **Folder missing** and can't be chosen until you [locate it](#when-a-folder-moves). Press <kbd>⌥⌘P</kbd> / <kbd>Ctrl+Alt+P</kbd> to open the switcher from the keyboard.
- **Open a project folder…** and **Manage Projects…** close the menu.

### The environment switcher

Just under it, a slim line shows the window's environment, such as **Local**, with a small dot in its colour. It shows once a Project is chosen, even when its only environment is Local, so the window always says where it is; its menu can add another environment. Click it, or press <kbd>⌥⌘N</kbd> / <kbd>Ctrl+Alt+N</kbd>, to see the Project's environments, each with one line saying what its protection does, a check on the window's, and **Edit environments…**. While a connection in another environment is open, the title bar's environment chip opens the same menu. The status bar's pill in {applet.database} is the open connection's environment. The window colour follows the applet on screen: the open connection's environment in {applet.database}, the Project's environment in the others.

<DocsScreenshot name="environment-picker" alt="The environment switcher open on shop · Staging, listing Local, Staging and Production, each with what its protection does, and Edit environments…" caption="The environment switcher" light-only />

The environment you choose decides:

- **What you see.** A Project is a workspace: with one open, every tool lists only that Project's things. {applet.database} lists the databases linked to its environments, {applet.code} its scratchpads, {applet.sites} its site and branch sites, {applet.review} its repository's pull requests, and {applet.deploy} its environments and their servers. **No Project** shows everything that belongs to no Project: that's where loose databases, scratchpads and servers live. Settings stays app-wide: **Settings → Servers** lists every server.
- **Something of another Project.** Choosing another Project's repository in {applet.review}, a thing under **In other Projects** in [Search](./command-palette.md#things-by-name), or a link or hand-off to another Project's database, site, scratchpad or server switches the window to that Project first (or to **No Project**, when it belongs to none), and a message says so. A link to a Project that's been removed leaves the window where it is, and the tool says what it can't find. A database you add while a Project is open belongs to it, in the environment with the same tag (else the window's environment).
- **Where the [command palette](./command-palette.md#verbs)'s verbs act**: `connect`, `open`, `timeline` and `tinker here` use this environment.
- **How careful {brand} is.** Risky actions follow [the safety ladder](./safety.md) for the environment's tag, made stricter by any [team floor](./safety.md#team-floors) in the project file.
- **How the window looks.** On staging and production the title bar takes the environment's colour, and production is always red. See [The window](./window.md#the-title-bar).

## The Projects overview

The overview is a page in the main area. Open it with **Manage Projects…** in the Project picker, which shows **Projects**: a card for every Project with its folder, a dot for each environment, and how many databases, sites and servers its environments link. A card says when it's the window's Project (**Open now**), when its folder is missing, or when its project file has an error (**Fix it**). With none yet, it offers **Open a project folder…**. Click a card to see its page. **Show Project overview** in the command palette, and the cards on Home, open the Project's page directly. **← All Projects** goes back to the list; <kbd>Esc</kbd>, Home or an applet in the sidebar leave the page.

<DocsScreenshot name="projects-overview" alt="The Projects overview on shop: its folder as a sentence, Edit environments, a notice naming the database in .env, and Local, Staging and Production, each with its protection in words and its Database and Server rows with Open or Link one" caption="The Projects overview" light-only />

A Project's page shows, from the top:

- **Its name and folder**, and where its environments come from: **Shared in the project file**, or **Only on this computer**. See [The project file](#the-project-file).
- **Edit environments**, the main button. The **···** menu beside it has **Timeline**, **Write project file** (when the Project has no project file yet) and **Delete Project…**.
- **At most one notice:** the folder was moved or deleted (with **Locate…**), the project file can't be read (with the line and the problem), or the database the project's `.env` names: its driver, host, port, database and user (never the password), with **Add as a connection** and **Copy the database details**. **Add as a connection** opens the connection form filled from the `.env`, its password kept in {brand} (see [From a Project's `.env`](../database/connections.md#from-a-project-s-env)); nothing is saved until you press **Save**.
- **One section per environment:** its name with its colour, then what its protection does, in words (for example **Changes and deploys ask you to confirm. Deletions need you to type the name.**), from [the safety ladder](./safety.md) and any [team floor](./safety.md#team-floors).
- **More: what was found in the folder**, folded: what {brand} detected there.

### Links

Each environment lists what's **linked** to it, one row each: **Database**, **Site**, **Server** and so on. A connection or server can be linked to any number of Projects and environments.

- **Open** opens it: a connection in {applet.database}, a scratchpad in {applet.code}, a server in its [server form](./servers.md).
- A row's **···** menu has its other hand-offs, **Copy link** for each, and **Unlink**, which removes the link. The connection or server itself stays.
- When nothing of a kind is linked yet, its row says so (**No server yet**) and offers **Link one**: pick one you already have, or **Create new…**.

The environment's own **···** menu has **hand-offs** for the environment as a whole: **New scratchpad** starts a scratchpad there in {applet.code}, **Deploy…** deploys to it, and **Show the Project timeline** opens the [timeline](#the-project-timeline) filtered to it. Running a hand-off switches to the applet it belongs to. **Copy link** puts a [link](./command-palette.md#links) to a hand-off on the clipboard, to share with someone who has the same Project. The same menu has:

- **Link existing…**, to link another connection or server you already have.
- **Create new…**, which creates one and links it: a new connection opens the connection form, a new server opens the [server form](./servers.md).

When you delete a connection or a server, its links go too.

### When a folder moves

If a Project's folder is moved or deleted, the switcher says **Folder missing** and the overview says **The Project's folder was moved or deleted.** Click **Locate…** there and choose where the folder is now. The Project keeps its environments and links.

### Deleting a Project

**Delete Project…**, in the **···** menu of the Project's page, deletes the Project from {brand}, after asking. It deletes the Project's links, its timeline (approvals and blocks), its deploy history and its code runs on this computer, and it can't be undone. The folder and its project file are left as they are.

## Editing environments

Click **Edit environments** on the Project's page, or **Edit environments…** in the environment switcher. Each environment is a card with a bar in its colour, its name, the protection its tag gives (**Runs freely**, **Asks first** or **Read-only**) and its tag as a row of choices (Local, Development, Testing, Staging, Production); change them, **Add an environment**, or remove one with its bin button. Then click **Save**, at the top beside **Cancel**. With a project file, your team gets the same environments when they pull.

<DocsScreenshot name="projects-environments" alt="The Environments editor on the Projects overview, with Local, Staging and Production rows, each with a name, a tag and a remove button, and Add environment" caption="Editing environments" light-only />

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

- **Write project file**, in the **···** menu of the Project's page, writes the file from the environments you set up. It never commits or stages anything; that's up to you.
- Once the file exists, it's where the environments come from. Edit them in {brand} or in the file: {brand} notices changes to the file and keeps the parts it doesn't know as they are.
- Each applet keeps its own settings for the Project in its own key: `safety` holds the [team floors](./safety.md#team-floors), `code` says where {applet.code} runs scratchpads in each environment (see [Targets](../code/targets.md)), `review` holds the team's [checklists](../review/checklists.md), and `deploy` holds the [deploy recipe](../deploy/recipe.md).
- **No secrets.** The file must not contain passwords, tokens, passphrases, private keys, user names, or connection and server ids, at any depth: a file that does is invalid. Host names are fine. Each person links their own connections and servers.
- If the file is invalid, the overview says **The project file can’t be read** with the line and the problem, and the Project keeps working with the last good version.

## The Project timeline

Each Project keeps a timeline of what happened on its protected environments: every confirmation you approved or cancelled, every action [the safety ladder](./safety.md) blocked, code runs and structure changes on linked connections. Each entry says who did it, when, in which environment and applet, and which rung of the ladder applied and where that rung came from: **default**, **you**, or the **team**'s project file.

Open it with **Timeline** in the **···** menu of the Project's page (**← shop** goes back), with **Timeline** under **Activity** on Home, or with `timeline` or **Show the Project timeline** in the command palette.

<DocsScreenshot name="projects-timeline" alt="The timeline of shop, with filters for environment, applet, actor and kind, and entries for a deploy, a DROP TABLE, an UPDATE and a structure change" caption="The Project timeline" light-only />

- The entries sit in one card, newest first, under **Today**, **Yesterday** or the date: each with its time, its applet's icon, what happened, who, the kind, how it ended, and the environment on the right.
- Pick **Every environment** or one environment above it, and narrow it further by **Applet**, **Actor** (**Everyone**, **You** or **Agents**) and **Kind** (such as **Approval**, **Code run** or **Structure change**). **Load more** shows older entries. A line at the bottom says how many days this computer keeps it (**Settings**).
- An entry that points at something opens it.
- **Export…** saves the timeline, as filtered, as Markdown (one table) or JSON, for an audit.

The timeline stays on your computer: {brand} never sends it anywhere. Each Project keeps 90 days or 5,000 entries, whichever comes first; change that with **Project timeline** in **Settings → General**.
