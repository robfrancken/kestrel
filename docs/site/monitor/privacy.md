# Privacy

{applet.monitor} is built so that your servers' data stays with you.

## Nothing leaves your computer

{applet.monitor} connects only to the servers you watch, over SSH, through the same route and jump hosts as {applet.deploy}: no account, no hosted service, no analytics. **Settings → Network** lists each server it reached, under {applet.monitor}.

The one exception is the two switches you turn on yourself: vulnerability data from OSV.dev and end-of-life data from endoflife.date. They send only public package names, versions and ecosystems, and a fixed list of products. See [Vulnerability and end-of-life data](./data.md) for exactly what.

Notifications are shown by {brand} and your system, on this computer. They carry names and numbers, never a log line.

## What it reads

Only what a login can read: `/proc`, systemd's states, the package manager's answers, and the logs. It installs nothing on the server, runs nothing that changes it, and never reads your app's `.env` into {brand}: the mask for the `.env` values runs on the server, and only the masked lines come back.

## What it keeps

Everything stays on this computer, in {brand}'s data folder, readable by your user only:

- each server's samples, services, logs, error groups and updates, in a file of its own;
- which servers you watch, their settings and the alerts, with the rest of {brand}'s settings.

Before a log line is stored, {applet.monitor} takes the secrets it recognises out of it. The files aren't encrypted: what they hold has been redacted, and only you can read them. They're never synced to your other computers. Each one watches its own servers.

| What            | How long                                                                     |
| --------------- | ---------------------------------------------------------------------------- |
| Log lines       | 7 days, or 200 MiB per server, whichever comes first (Settings changes both) |
| Error groups    | 90 days after they were last seen                                            |
| Health samples  | each sample 48 hours, then averages for up to 400 days                       |
| Resolved alerts | 90 days                                                                      |

To remove it, see [Stop watching](./stop-watching.md).
