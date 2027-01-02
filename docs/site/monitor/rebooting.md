# Rebooting

A new kernel, or some library updates, only take effect after a reboot. {applet.monitor} can reboot a server, then watch it come back and check it.

## Plan the reboot

Press **Reboot…** in the **Kernel** card of the **Updates** tab. The plan shows:

- the services that will stop;
- the Project environments the server serves;
- other servers of those environments, with **Reboot them one at a time**, so your app stays up on one while the other restarts;
- the kernel the server should come back with.

Rebooting is a **Provision** action on the [safety ladder](../guide/safety.md): on production you type the server's name, elsewhere you confirm.

## A minute to cancel

The reboot is scheduled a minute ahead, and the page shows **Rebooting at 10:42 · Cancel**. **Cancel** stops it within that minute.

From then until the server is back, nothing else changes it, and {applet.monitor} pauses its checks, so the reboot doesn't count as the server being unreachable.

## After the reboot

{applet.monitor} waits up to 3 minutes for the server to go down, then up to 10 minutes for it to come back, trying every 10 seconds. Once it answers, it checks that:

- it runs the kernel the plan named;
- the services you watch that were running before are running again, giving them a minute to start.

Then every check runs again.

## When it goes wrong

{applet.monitor} opens an alert (**rebootFailed** in the rules) and tells you:

- **web-1 · Didn't come back after the reboot**: the server didn't answer over SSH within 10 minutes. Look at it from your provider's console. The alert closes once {applet.monitor} reaches the server again.
- **web-1 · Came back from the reboot with problems**: it runs another kernel than planned (for example, the boot loader is set to an older one), or a watched service isn't running, and the alert names which. It stays until a later reboot comes back as planned, or you snooze it.

The alert is on by default; switch it in Settings → Tools → {applet.monitor}, as the [other alerts](./alerts.md).
