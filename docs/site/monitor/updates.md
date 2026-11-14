# Updates

The **Updates** tab shows what's waiting to be installed on the server, the kernel, and whether a reboot is needed. It reads what the server's own tools say, and changes nothing.

## Security updates

The tab lists each pending security update with its package, the version installed and the version waiting, where it comes from (for example `noble-security`), and how long it has been waiting. Since the server doesn't record when an update arrived, the wait counts from the first check that saw it.

**Copy command** copies the line to install them yourself, for example:

```bash
sudo apt-get install --only-upgrade libssl3t64 openssl
```

**Other updates** folds the updates that aren't security ones. A line at the bottom says when the server last updated its package lists.

On Debian and Ubuntu, {applet.monitor} asks apt what an upgrade would do, without changing anything and without root. On RHEL, Rocky and AlmaLinux, it reads dnf's cache. It runs this at most every 30 minutes.

## The kernel and reboots

The **Kernel** card shows the kernel running, the newest one installed and one waiting to be installed. When a newer kernel is installed than the one running, the server needs a **Reboot to load** it. The card also says when a reboot is required and which packages asked for it.

**Services running old libraries** lists the services still using a library an update replaced, from needrestart, until they restart.

## Automatic updates

The tab says whether unattended upgrades are installed and switched on, when they last ran and how it went. When they're off, **Turn on…** opens {applet.deploy}'s [Provisioning](../deploy/provisioning.md) with unattended upgrades set, for you to review and apply there.
