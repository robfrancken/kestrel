# FAQ

## Is it really free?

Yes. Every feature is free, for everyone, forever. There's no paid tier, no trial, no licence key, no limit on tabs, windows or filters, and no account to create. {brand} is open source under the MIT licence.

## Which databases does it support?

PostgreSQL 14 to 18, CockroachDB 25.4, MySQL 8.0, 8.4 and 9.x, MariaDB 10.11, 11.4 and 11.8, SQLite files, Turso databases and libSQL servers, DuckDB databases, with Parquet, CSV and JSON files opened as tables, and ClickHouse 25.3 or later, including ClickHouse Cloud. Amazon Redshift is a preview, not checked against a live cluster yet. Hosted PostgreSQL such as Amazon RDS, Aurora, Supabase and Neon should work too, through the same driver. More engines are planned.

## Does {brand} collect any data about me?

No. {brand} has no telemetry and no analytics of any kind. It connects only to endpoints you configured or explicitly invoked:

- the databases you connect to;
- the SSH hosts you connect through, and the Servers you add;
- your cloud's hosts, for a [cloud tunnel or sign-in](./database/cloud-connections.md): your own AWS CLI, `kubectl` or Azure CLI contacts them itself, so **Settings → Network** lists the hosts each is expected to contact (such as `ssm.<region>.amazonaws.com` or the cluster's API server), not what it actually reached;
- GitHub, to check for updates, if **Check for updates** is on in **Settings → General**;
- the driver registry's signed list on GitHub, only when you open **Settings → Drivers** or press **Check now**, and the archive of a driver you install from it (see [community drivers](database/drivers.md));
- as more of {brand} arrives: services you sign in to, cloud providers whose tokens you add, and downloads you start.

It never connects to a service run by the {brand} project, other than that list, a static file in a public repository whose request carries nothing about you, and it blocks a connection to any host nothing you configured needs. **Settings → Network** lists every host it has connected to, and what configured it.

Logs stay on your computer. Nothing is sent anywhere unless you copy it yourself, for example with **Copy diagnostics** for a bug report.

## Does it work offline?

Yes. {brand} needs no internet connection, only a way to reach your databases. The update check simply fails quietly when you're offline. Installed drivers need no network, and a driver can be installed from a `.suitedriver` file.

## How are my passwords stored?

Passwords, SSH key passphrases and SSH passwords are encrypted with your operating system's secret store:

- **macOS:** the Keychain.
- **Windows:** DPAPI, tied to your Windows account.
- **Linux:** your desktop's keyring, such as GNOME Keyring or KWallet.

Only the encrypted form is saved. A saved password is **write-only**: you can replace or delete it, but {brand} never shows it again, and it is never sent to the app's window, written to a log or included in an error message. It's decrypted only for the moment it takes to connect.

If you'd rather not save a password at all, set it to **Ask every time** in the connection form, and {brand} asks when you connect. If one is already saved, the choice reads **Ask every time (deletes the saved one)**: saving the connection deletes the saved password, after asking.

On Linux without a keyring, secrets could only be obfuscated, not truly encrypted. {brand} detects this, warns you, and asks for passwords each time unless you choose to store them. See [secret storage on Linux](./troubleshooting.md#secret-storage-on-linux).

## Can I share my connections?

Yes. Export connections to a file and import it on another computer or give it to a colleague. Exported files never contain passwords or passphrases. You can also [import connections from other apps](./database/migrate/tableplus.md).

## How does {brand} keep production safe?

Everything you act on has an environment, and the closer it is to production, the more {brand} asks before a risky action, in every applet: [the safety ladder](./guide/safety.md) sets how careful it is for each environment and kind of action, and a team can make it stricter for its Projects in the project file. In {applet.database}, production connections ask before anything that changes data, a destructive statement on production asks you to type the connection's name, and a connection can be made fully read-only. Every change made from the grid or structure editor shows its exact SQL before it runs. [Safe mode](./database/safety.md) has the details. Production is always marked in red, in the title bar and the status bar.

## How secure is the app itself?

- The window that shows your data has no direct access to your computer, your databases or your secrets. It asks a separate background process, which runs the queries.
- The window never loads anything from the internet. Links open in your browser.
- SSH host keys are checked against your known hosts. A changed key always stops the connection.
- SSH agent forwarding is never turned on.
- Updates are verified with their signature before they install.

Found a security problem? Please report it privately, as the project's `SECURITY.md` explains.

## Where is my data stored?

{brand} keeps your connections, groups, query history, saved queries, drafts, Projects and their timelines, servers, settings and encrypted secrets in one folder:

| System  | Folder                                              |
| ------- | --------------------------------------------------- |
| macOS   | `~/Library/Application Support/{brand}`             |
| Windows | `%APPDATA%\{brand}`                                 |
| Linux   | `~/.config/{brand}` (or `$XDG_CONFIG_HOME/{brand}`) |

Inside it:

- a SQLite database (a `.db` file) holds your connections, history, saved queries, Projects, servers, settings and encrypted secrets;
- `logs/` holds the log files (**Settings → Privacy and diagnostics → Open logs folder** opens it);
- `themes/` holds your [custom themes](./guide/settings.md#custom-themes);
- `windows.json` remembers your windows' size and position.

Large query results may be written temporarily to your system's temp folder while you work; they're deleted when {brand} quits.

## Can I move my settings to another computer?

Yes. Use **Export settings** and **Import settings from a file…** in [Settings](./guide/settings.md), and export your connections from {applet.database}'s start page (**More actions → Export connections…**). The import shows every value it would change before anything is applied, and leaves settings specific to each computer, such as program paths, as they are. Saved passwords don't travel; you'll be asked for them the first time you connect. A Project's environments travel with its repository if you [save its project file](./guide/projects.md#the-project-file); open the folder as a Project on the other computer and link your connections again.

## Does {brand} change my other apps' files when I import from them?

No. The import wizard only reads their files, never changes them, and nothing leaves your computer.
