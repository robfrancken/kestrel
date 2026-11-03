# The firewall

The [Server page](./servers.md)'s **Firewall** tab edits the server's ufw rules. A firewall change can cut you off from the server, so {brand} refuses rules that would block your own SSH connection, and every change undoes itself unless a new connection still reaches the server afterwards.

## Rules

The tab says whether ufw is on: **ufw is on. Incoming traffic is denied unless a rule allows it.**, or **ufw is off. Its rules apply once it is on.** Reading the firewall needs root or passwordless sudo.

**Rules** lists them in ufw's order, such as **Allow 22 from anywhere**: the first rule that matches a connection decides. Edit each rule's **Action** (**Allow**, **Deny** or **Limit**, which allows, but refuses an address that connects too often), **Port** and **To port** for a range, **Protocol** (**tcp**, **udp** or **any**), **From** (`any`, an IP address, or a range such as `10.0.0.0/8`) and **Comment**. **Add rule** adds one, each rule's remove button takes it out, and **Undo edits** goes back to the server's rules. A rule that can't be right says why, such as **Rule 2: the port is a number from 1 to 65535.**

<DocsScreenshot name="deploy-firewall" alt="The Firewall tab of shop-staging with ufw on, three rules (Allow 22, 80 and 443 from anywhere, for ssh, http and https), Add rule, Undo edits, Review changes and Turn off" caption="The Server page: Firewall" light-only />

**Review changes** shows the `ufw` commands that turn the server's rules into yours. **Turn on** and **Turn off** switch ufw itself. Firewall changes are **Provision** on [the safety ladder](../guide/safety.md), for the Server's own environment.

## The lockout guard

Before it shows a change set, {brand} asks the server where your SSH connection comes from, as the server sees it (your computer, or the last of the Server's jump hosts) and which port it reached, and walks your rules as ufw would. If they wouldn't let that connection in, it refuses: **These rules would block this machine's SSH connection, from 203.0.113.7 to port 22.** Add a rule that allows it first.

It warns, without refusing:

- **SSH is allowed only from some addresses: teammates elsewhere may lose access.**
- **ufw is off: these rules apply once it is on.**

Nothing turns the guard off.

## The timed revert

{brand}'s view of your connection can still be wrong, such as behind a VPN or a port forward. So applying a firewall change:

1. saves the server's rules as they are.
2. sets the server to put them back in two minutes.
3. applies your rules.
4. then {brand} opens a **new** SSH connection to the server, through its jump hosts, and only over that one tells the server to keep them. The job shows **Checking access**: **The firewall reverts at** a time **unless a fresh connection reaches** the server.

If no new connection gets through in time, the server puts the old rules back by itself, and the job ends **Reverted**: **No fresh connection reached the server, so the firewall rules were restored.** The same happens if {brand} quits or your network drops during the change. Your connection that was already open doesn't count: a firewall lets an open connection carry on, so only a new one shows you can still get in.
