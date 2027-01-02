# Applying updates

{applet.monitor} can install a server's waiting updates for you. It shows exactly what will be installed first, asks before anything changes, and never installs anything by itself. It works on Ubuntu and Debian servers; on other systems, use their own tools.

## Plan the updates

On the **Updates** tab, press **Apply security updates…**. {applet.monitor} refreshes the server's package lists, then asks apt what installing the updates would do, without changing anything. The plan shows:

- every package that will be installed, with the version it has and the exact version it gets, including new packages the updates bring in;
- **Reboot afterwards** when the kernel or the C library is among them;
- **Packages stay installed**: undoing a change never uninstalls a package;
- **The server will reach …**: the mirrors it downloads from.

If installing them would remove a package, nothing is planned: install those updates on the server yourself. If nothing is waiting, the plan says so.

## What gets installed

- **Exactly the versions shown.** Each package is installed at the version in the plan (`openssl=3.0.13-0ubuntu3.5`), never a newer one that arrived since.
- **Your config files are kept.** A config file you edited on the server stays as it is; the package's new version of it is saved beside it, ending in `.dpkg-dist`, for you to compare.
- **A last check first.** Just before installing, the server asks apt again. If the answer differs from the plan (a newer version arrived, a package more or fewer, something would be removed), it stops before installing anything: **The updates apt would install on web-1 changed since the plan: nothing was installed**. Plan again to see what's waiting now.

## Approve

Applying updates is a **Provision** action on the [safety ladder](../guide/safety.md): on production you type the server's name (or the environment's key, when the server serves a Project), elsewhere you confirm. Your team's project file can ask for more. The approval covers exactly the plan you saw, for 15 minutes.

The plan needs a login with root or passwordless sudo on the server: the one you watch it with, or another saved login to the same machine. {brand} never asks for a sudo password.

## While it runs

The updates install as a job of {applet.deploy}'s; **Show job** opens it there. One change runs on a server at a time.

When it ends, {applet.monitor} checks the updates again, so the counts drop. If the kernel changed, the Kernel card offers [**Reboot…**](./rebooting.md); if services still run old libraries, **Restart…** [restarts them](./restarting-services.md).
