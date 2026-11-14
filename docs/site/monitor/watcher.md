# Alerts while the app is closed

{applet.monitor} checks your servers while {brand} runs. To keep checking while it's closed, install the **watcher**: a small script on the server that checks it every 5 minutes and tells you by webhook or e-mail.

## What it checks

It tells you when:

- a service you watch is down in 2 checks in a row;
- a disk, or its inodes, is filling up;
- the server asks for a reboot;
- a security update has waited too long (read once a day);
- a certificate is about to expire (read once a day).

These are the app's own alerts with your settings' thresholds (see [Alerts](./alerts.md)), so the two never tell you twice. It also keeps a week of CPU, memory, load and disk samples, which fill the charts when {brand} next connects. An alert the watcher already sent shows in the app as **Sent by the server at 03:12 by webhook**, and isn't notified again.

The watcher runs as {applet.monitor}'s own login on the server, never as root, and never changes, restarts or reboots anything. It needs that login, so set it up first from the server's page.

## Where it tells you

Settings → Tools → {applet.monitor} → **Alert channels**, for each server:

- **Webhook**: an https URL, sent as **JSON**, or formatted for **Slack**, **Discord** or **ntfy**. A URL with a user name or password is refused, and one whose host is an IP address or `localhost` needs **It's on my network**.
- **E-mail**: one address, sent with the server's own `sendmail`. {brand} keeps no mail passwords, so the server must be able to send mail.

Messages say what happened with names and numbers only, such as **web-1 · nginx is down**, never a log line. At most 6 go out an hour, the same limit as the app's notifications; the rest fold into one message.

## The addresses are kept secret

On this computer, {brand} keeps the webhook URL and the e-mail address encrypted with your system's keychain. They're never shown back: the page shows only the webhook's host and **set**, with **Replace** and **Clear**. On the server, they're written into a file only root can read, sent over the SSH connection, never on a command line, and they're never in a plan, a job's log or an approval.

## Install, change and remove

**Install the watcher** shows its files and units as a plan, like any server change, and asks as a **Provision** action on the [safety ladder](../guide/safety.md). Changing a channel or your alert settings plans the change of its config. The plan names the hosts the server will reach: the webhook's host, and the mail relay.

**Remove the watcher** plans taking away its script, config, units and the file with the addresses.
