# Install {brand}

::: info macOS beta
The first public beta of {brand} is out for macOS, on the [releases page](https://github.com/robfrancken/kestrel/releases). Windows and Linux follow later. On any system, you can also [build it from source](./contributing/setup.md).
:::

{brand} is one app for macOS, Windows and Linux, with every feature on every platform. It's free, and there's no account to create.

## What you need

| System  | Versions                                                                                                     | Processors                            |
| ------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| macOS   | The versions supported by the current Electron release                                                       | Apple silicon (arm64) and Intel (x64) |
| Windows | 10 and 11                                                                                                    | x64 and arm64                         |
| Linux   | Ubuntu 22.04 or later, Debian 12 or later, Fedora 40 or later, and other glibc distributions of the same age | x64 and arm64                         |

{brand} works with PostgreSQL 14 to 18, CockroachDB 25.4, MySQL 8.0, 8.4 and 9.x, MariaDB 10.11, 11.4 and 11.8, SQLite files, Turso databases and libSQL servers, DuckDB databases, with Parquet, CSV and JSON files opened as tables, and ClickHouse 25.3 or later, including ClickHouse Cloud. Amazon Redshift is a preview, not checked against a live cluster yet.

## macOS

| How                                        | Status      |
| ------------------------------------------ | ----------- |
| Disk image (`.dmg`) from the releases page | Beta        |
| Homebrew cask                              | Coming soon |

Download the disk image for your Mac: the file ending in `-mac-arm64.dmg` for Apple silicon, or the one ending in `-mac-x64.dmg` for Intel. Open it and drag {brand} to your **Applications** folder.

### Opening the beta the first time

The beta isn't notarised by Apple yet, so the first time you open it, macOS says it can't verify that {brand} is free of malware. To open it anyway:

1. Click **Done**.
2. Open **System Settings → Privacy & Security**.
3. Scroll down to **Security**, where macOS says it blocked {brand}, and click **Open Anyway**.
4. Confirm with your password when macOS asks.

You do this once for each beta you download. After that, {brand} opens like any other app.

The beta doesn't update itself on macOS: see [Updates](#updates).

## Windows

| How                                       | Status      |
| ----------------------------------------- | ----------- |
| Installer (`.exe`) from the releases page | Coming soon |
| winget                                    | Coming soon |
| Scoop                                     | Coming soon |

The installer installs {brand} for your user only and doesn't need administrator rights. You can choose the folder.

## Linux

| How                                     | Status      |
| --------------------------------------- | ----------- |
| AppImage                                | Coming soon |
| `.deb` package (Debian, Ubuntu)         | Coming soon |
| `.rpm` package (Fedora, RHEL, openSUSE) | Coming soon |
| AUR package (Arch Linux)                | Coming soon |
| Flatpak (Flathub)                       | Planned     |

To run the AppImage, make it executable and start it:

```sh
chmod +x ./<file>.AppImage
./<file>.AppImage
```

If it closes straight away on Ubuntu 24.04 or later, see [Troubleshooting](./troubleshooting.md#the-app-closes-at-once-on-ubuntu-24-04-or-later).

Saved passwords are encrypted with your desktop's keyring, such as GNOME Keyring or KWallet. If there's none, {brand} warns you and asks for passwords each time instead. See [secret storage on Linux](./troubleshooting.md#secret-storage-on-linux).

In a Flatpak, {brand} still runs the programs installed on your computer (`pg_dump`, `git`, PHP, Docker, your editor), the same ones it would run outside the sandbox. It keeps its data in `~/.var/app/<app id>/config/` instead of `~/.config/`. See [Flatpak](./troubleshooting.md#flatpak) if a program or a folder isn't found.

## Command-line tool

{brand} comes with a command for your terminal. This page writes it as `<command>`; it's the name of {brand}'s executable. Give it a connection URL or a database file:

```sh
<command> postgres://me@db.example.com/sales
<command> ./app.sqlite
```

A URL opens a filled-in connection form and never connects without asking. A file opens straight away. If {brand} is already running, the request goes to its open window. See [From the command line](./database/connections.md#from-the-command-line).

Quote a URL that has a query string (`?…&…`), or the shell splits it at the `&`. In Windows PowerShell, put it in double quotes inside single quotes, because PowerShell drops the quotes it passes to the command:

```powershell
<command> '"postgres://me@db.example.com/sales?sslmode=require&application_name=me"'
```

| System                      | How the command gets on your `PATH`                                                                         |
| --------------------------- | ----------------------------------------------------------------------------------------------------------- |
| macOS                       | Choose **{brand} → Install Command-Line Tool…**. **Uninstall Command-Line Tool** removes it.                |
| Windows                     | The installer adds it to your user `PATH`; open a new terminal afterwards. Uninstalling {brand} removes it. |
| Linux (`.deb`, `.rpm`, AUR) | The package installs `/usr/bin/<command>` and removes it when you uninstall.                                |
| Linux (AppImage)            | Link the AppImage into a folder on your `PATH` yourself, as shown below.                                    |

On macOS, install the command from the copy of {brand} in your **Applications** folder, not from the disk image. The command goes in `/usr/local/bin`. If {brand} can't write there (on a new Mac the folder may not exist), it goes in `~/.local/bin` instead, and {brand} tells you so: add that folder to your `PATH` if your terminal can't find the command.

For the AppImage, give the file a name without a version number and keep it somewhere permanent, then link it. Updates replace a file named like that in place, so the link keeps working; a file with the version in its name is replaced by a new file, and the link breaks.

```sh
mkdir -p ~/Applications ~/.local/bin
mv ./<file>.AppImage ~/Applications/<command>.AppImage
ln -s ~/Applications/<command>.AppImage ~/.local/bin/<command>
```

## Updates

{brand} checks GitHub for a new version when it starts, and installs it when you agree. Downloads are checked against their signature before they install. Updates install themselves from the Windows installer and the Linux AppImage. If you installed with a package manager, update with it instead.

In **Settings → General**:

- **Check for updates** turns the check off. {brand} then never contacts GitHub.
- **Update channel** picks **Stable** or **Beta**. Beta gets new features earlier, with more risk of bugs.

A Flatpak or an AUR install (both planned) is updated by Flatpak or pacman, so {brand} never checks GitHub at all. Update it with your package manager. **Check for updates** and **Update channel** have no effect there.

### The macOS beta

The beta can't update itself on macOS: only an app signed with an Apple Developer ID can, and the beta isn't signed that way yet. Instead, {brand} tells you when a newer beta is out, as long as **Update channel** is set to **Beta**. On **Stable**, the default, it waits for the first stable release.

Click the notification to open the new beta's release page, and download its disk image. Quit {brand}, then drag the new copy to your **Applications** folder to replace the old one. Your connections, Projects and settings stay, because they're in {brand}'s data folder, not in the app. Open the new copy the [same way as the first time](#opening-the-beta-the-first-time).

## Uninstall

Remove the app the usual way for your system. Your connections, Projects, history and settings stay in {brand}'s data folder, in case you reinstall; the [FAQ](./faq.md#where-is-my-data-stored) says where it is, so you can delete it too.

## Next

[Getting started](./getting-started.md) takes you from Home to your first connection.
