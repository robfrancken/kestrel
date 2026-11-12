# Community drivers

{applet.database} ships drivers for the databases most people use. A **community driver** adds another one: a small program, written by someone outside the {brand} project, that {brand} starts on your computer and talks to when you connect. Drivers live in **Settings → Drivers**.

## Installing a driver means trusting it with your account

A driver runs on your computer as you. It runs with your permissions: it can read {brand}'s data folder, including your saved connections, and open its own network connections. On Windows and Linux it can also decrypt every password {brand} has saved. Installing a driver means trusting it with your account, the same as installing any other program.

{brand} checks that a driver's files are the ones its listing names, that nothing in its archive can land outside its own folder, and that it says honestly which engines, links and files it handles. It can't check what the driver does once it runs. Install a driver only when you trust the person or organisation that publishes it.

## Where drivers come from

::: info The driver registry isn't set up yet
Until the {brand} project publishes the registry, **Settings → Drivers** says **The driver registry isn't set up yet. Installed drivers keep working.**, and **Available** is empty, so there's nothing to install or update from it. [Installing from a file](#installing-from-a-file) works now. The sections about the registry below say how it will work once it's set up.
:::

**Settings → Drivers** shows two lists:

- **Installed**: the drivers on this computer, each with its version, where it came from, and whether it's ready.
- **Available**: the drivers in the **driver registry**, a list kept in a public GitHub repository. Each one shows its publisher, licence, repository, the engines it adds, what it reads from your servers, and its conformance results (the checks it passed when it was tested against {brand}'s driver test suite).

{brand} fetches the registry's list only when you open **Settings → Drivers** or press **Check now**. The list is one file, signed with a key built into {brand}: a list that isn't signed by that key, is older than one already seen, or has expired is refused, and the last good list is kept for browsing offline. The request carries nothing about you, and **Settings → Network** lists it.

## The trust prompt

Before a driver is installed, {brand} shows its own dialog, which no page or extension can show or answer for you. It says:

- the driver's name, id and version, and that it runs on this computer as you;
- what installing it means (the paragraph above);
- who published it: their name and GitHub account, or, for a file you picked, that the publisher is unknown;
- its repository and licence (never for a file: a file can claim anything);
- the engines it adds, the links (`csv://`) and files (`.csv`) it opens, and what it reads from your servers;
- its conformance results, naming any group of checks it failed;
- the SHA-256 of the archive.

**Cancel** is the default. If you cancel, {brand} won't ask about that driver again until it restarts.

You're asked again whenever the publisher changes, the driver claims something new (another engine, link, file type or server read), or it comes from a file instead of the registry, or the other way round. The dialog then lists what changed. An update from the same publisher that claims nothing new installs without asking.

## Installing, updating and rolling back

- **Install** downloads the driver's archive for your computer, checks its size and SHA-256 against the registry's list, unpacks it into a private folder, checks its manifest and program, and moves it into place in one step. If anything doesn't match, nothing is installed.
- **Update to X** appears when the registry has a newer version. Open connections through the driver reconnect to the new version; a transaction in progress is lost, so {brand} asks first when connections are open.
- **Roll back** returns to the version you had before the last update. {brand} keeps one previous version for this, and always asks first.
- **Uninstall** stops the driver first, then removes its files. Saved connections that use it stay, and connect again once it's installed.

## Installing from a file

**Install from file…** installs a `.suitedriver` file someone gave you, with no network at all: the same checks, and the trust prompt says the publisher is unknown. If the registry's list (from your last **Check now**) names exactly that file, it counts as the registry's, with its publisher.

## When a driver is revoked

The registry's maintainers can withdraw a driver version, for example one found to leak passwords. The next time {brand} fetches the list, a revoked version stops, its connections end, and **Settings → Drivers** lists it as revoked with the reason. Install another version, or uninstall it.

## Drivers copied in by hand

{brand} runs only drivers installed through **Settings → Drivers** or a `.suitedriver` file. A driver folder copied into {brand}'s data folder by hand is listed as unavailable and never starts. Install it from a file instead.

## The registry's address

**Settings → Drivers** shows the address of the registry's list, which you can change to a mirror. A mirror can't change what you install: the list must still be signed by {brand}'s key, and {brand} never accepts a list older than one it has already seen, from any address.
