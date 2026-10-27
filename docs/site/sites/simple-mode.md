# Simple mode, idle sites and worktrees

## Simple mode

**Simple mode**, in [Settings](../guide/settings.md#sites), is for someone who wants a site running without reading its processes and checks: a designer, a writer, a tester. Each site then shows one **Start** button, its address once it runs, and one sentence about the first thing to fix, with one button for it, such as **Run composer install**. With nothing to fix, it says **Ready to start.**

<!-- screenshot: sites-simple: a site in simple mode: its name and state, Start, and the sentence for vendor/ missing with Run composer install -->

**Start** does what the site needs first, in order, then starts it:

1. installs PHP or Node.js, when none on the computer suits the project (see [Managed runtimes](./php-and-node.md#managed-runtimes));
2. runs `composer install`;
3. installs the packages, with the project's package manager.

Each step asks as it does outside simple mode, and a step you decline, or one that fails, stops there: the sentence then says what's left. Simple mode never skips an approval: a [recipe](./recipe.md)'s commands still ask **Run a program?** before they run.

**Details** shows the full view of the site, with its tabs, until you pick another site.

**A missing `.env`** isn't made by **Start** yet. The sentence offers **Create .env from .env.example**, which copies the file. A Laravel site then needs its key: **Copy the command** copies `php artisan key:generate`, to run in the site's folder yourself.

## Idle sites

**Suspend idle sites after (minutes)**, in [Settings](../guide/settings.md#sites), stops a site no one has visited for that long, and starts it again on the next visit. It's 0 out of the box: never.

- **What counts as a visit:** a request through the site's {brand} address, such as `http://shop.localhost:8180`. A visit to its direct `127.0.0.1` address neither counts nor wakes it.
- **What stops:** every process of the site, its queue workers and scheduler too. The header says **Suspended while idle: the next visit to its address starts it again.**
- **The next visit** waits while the site starts, then loads. Up to 64 requests wait (32 on its `http` address and 32 on `https`); after 30 seconds, they get a page that says the site is starting and reloads every 2 seconds.
- **Open in browser** starts a suspended site first.

A site isn't suspended while it's [shared](./sharing.md), while a branch run or a fix from its checks is under way, or while {brand}'s router isn't listening. A visit doesn't wake a site whose start would need your approval, such as one whose recipe changed or one in a protected environment: start it yourself.

## Worktrees you made yourself {#worktrees}

A git worktree you made yourself, such as with `git worktree add ../shop-feature feature`, can run as a branch site too. When the Project you're in has worktrees with no site, the sidebar lists them under **Worktrees not running here**, between **This project** and **Other sites**.

**Adopt** makes one a branch site of the Project's main site, at once: it runs nothing and asks nothing. The branch site:

- keeps the worktree's own `.env`, untouched;
- runs the main site's [recipe](./recipe.md), with its approval;
- belongs to you, not to {brand}. {brand} never deletes the worktree, and never drops or resets its database.

So, for an adopted site:

- **Remove…** stops it and forgets it. Its plan says the worktree and the database stay, because {brand} didn't make them.
- **Reset database…** isn't offered.
- **Run branch** won't update it: change the worktree yourself, with git.

{brand} adopts only a folder that git lists as a worktree of the Project at that moment.
