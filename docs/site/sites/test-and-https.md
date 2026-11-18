# .test names and HTTPS

Out of the box, a site answers at `http://shop.localhost:8180`, through {brand}'s router, and needs no change to your computer (see [Addresses](./running.md#addresses)). Three changes go further: `.test` names, HTTPS, and ports 80 and 443. Each one is off until you turn it on, shows exactly what it writes and runs first, asks before it starts, and can be undone.

They live in **System integration**, a button at the top of the sidebar.

<DocsScreenshot name="sites-system" alt="The System integration panel with .test names, HTTPS and Ports 80 and 443 all off, each with Preview and Turn on" caption="System integration" light-only />

## The System integration panel

The panel lists three rows: **.test names**, **HTTPS** and **Ports 80 and 443**. Each row shows whether the change is **Off** or **On**, how it's done on this computer, and its buttons:

- **Preview** shows the exact files, their whole contents and the commands, each marked **as administrator** or **as you**. It changes nothing.
- **Turn on…** shows the same preview, then asks. **Undo…** does the same in reverse.
- **Check** appears when you ran a change's script yourself (see [Without an administrator prompt](#manual)).

**Turn on** and **Undo** follow the **Provision** rung of [the safety ladder](../guide/safety.md), which asks at least **Confirm**, even on local. Then your computer asks once for the whole change: the macOS password dialog, Windows' User Account Control, or polkit on Linux. {brand} never asks for your password itself, and never sees it. Cancel the prompt and nothing changes.

What runs is what the preview showed. If the plan changed since you opened it, because a file changed or a site was added, {brand} shows it again as it is now instead of running it.

A row can also read:

- **Changed outside {brand}**, when something {brand} wrote was edited or removed since. **Undo** then removes only what is still {brand}'s own, and leaves the rest.
- **On, with a problem**, when the change stopped part of the way through. **Undo** removes what was set up before it stopped.

### Without an administrator prompt {#manual}

On a Linux computer without `pkexec` or a polkit agent, {brand} can't ask for administrator rights. The preview then shows the change as a script, with **Copy script**: run it in a terminal with `sudo`, then press **Check**, and {brand} records the change once it reads it back.

### Undo everything before uninstalling {#undo-everything}

Uninstalling {brand} doesn't undo these changes. While any is on, **Undo everything…** at the bottom of the panel undoes each one in reverse order: ports, then HTTPS, then names. Use it before you uninstall {brand}.

## .test names

With `.test` names on, `shop.test` reaches the site, as `shop.localhost` does. How depends on your computer:

| Computer                      | What {brand} writes                                                                                                                          | Which names                                                |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| macOS                         | `/etc/resolver/test`, which sends `.test` lookups to a small name server in {brand} on `127.0.0.1`, port 15353                               | Every `.test` name, branch sites too (`feature.shop.test`) |
| Linux with systemd-resolved   | `/etc/systemd/resolved.conf.d/60-<command>-test.conf`, the same for systemd-resolved, which is then restarted                                | Every `.test` name                                         |
| Windows, and Linux without it | A block in the hosts file, between `# BEGIN {brand} sites` and `# END {brand} sites`, with one `127.0.0.1 shop.test` line for each main site | Main sites only. A branch site keeps its `.localhost` name |

`<command>` is the name of {brand}'s program. {brand}'s name server answers only names under `test`, with `127.0.0.1`, and only to your computer. Until this change is on, the router doesn't answer to `.test` names at all, so a network's own name server can't point one at your sites.

**The hosts file.** A site added or renamed later isn't in the block yet: its header says so, such as **shop.test isn't in the hosts file yet.**, with **Update hosts file**, which previews and applies the change again. Nothing asks by itself. {brand} rewrites the file only if it hasn't changed since the preview, and keeps every other line and its line endings.

**Undo** removes the file, or the block. It removes only the lines {brand} wrote: a line of your own that you added inside the block or around it stays.

**Another tool's file.** Laravel Valet, Herd, Lerd and puma-dev ship their own `/etc/resolver/test`. {brand} never takes it over: the preview says another tool owns it, and nothing is written. If that file already sends `.test` names to `127.0.0.1`, port 15353, {brand} uses it as it is, and **Undo** leaves it.

## HTTPS

With HTTPS on, the router serves every site over HTTPS too, on port 8443, with certificates from a certificate authority {brand} makes on your computer: the **local CA**. Your computer trusts it, so browsers open the sites as secure.

| With                       | A site's address                                                                       |
| -------------------------- | -------------------------------------------------------------------------------------- |
| HTTPS only                 | `https://shop.localhost:8443`                                                          |
| HTTPS and `.test` names    | `https://shop.test:8443`                                                               |
| Both, and ports 80 and 443 | `https://shop.test`                                                                    |
| `.test` names only         | `http://shop.localhost:8180` in the header; `http://shop.test:8180` answers when typed |

### The local CA

- **Names it can sign:** only names under `test` and `localhost`, and no IP address. These limits are marked critical in both of the CA's certificates (its root and the intermediate under it), so a certificate the CA signed for `bank.example`, or for an IP address, is refused by browsers even though they trust the CA.
- **What it's trusted for:** serving websites. Both certificates name server authentication as their only use, and on macOS the trust covers SSL only.
- **Its keys:** the root's private key exists only while it signs the intermediate, then it's gone. The intermediate's key is kept encrypted, in {brand}'s secret store. On a Linux computer whose keyring can't encrypt, the row warns **The certificate's key would be stored without encryption on this system.** before you turn it on.
- **Site certificates** last 90 days, are renewed after 60, and stay in memory. Adding a site never asks again.
- The HTTPS preview shows the certificate it will trust, with its SHA-256 and SHA-1 fingerprints.

### Trust on each computer

| Computer | Where the CA goes                                                                                                                                                            | What asks                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| macOS    | Your login keychain, trusted for SSL, for your account only                                                                                                                  | macOS, for your password, in its own dialog. No administrator prompt               |
| Windows  | Your own **Trusted Root Certification Authorities** store (Current User)                                                                                                     | Windows, with its own security warning. No administrator prompt                    |
| Linux    | The system's certificate store, as a file named after {brand} (through `update-ca-certificates`, `update-ca-trust` or `trust`), then each browser's own certificate database | One polkit prompt for the system store. The browsers' databases are changed as you |

On Windows, the security warning shows the certificate's SHA-1 as its thumbprint: check that it matches the preview's SHA-1 before you say yes.

On Linux, Firefox, and Chrome on Linux, keep their own certificate databases (`~/.pki/nssdb`, each Firefox profile, the Firefox snap's and Flatpak's, and the Chromium snap's). {brand} adds the CA to each one it finds, but only with `certutil` installed: `libnss3-tools` on Debian and Ubuntu, `nss-tools` on Fedora. Without it, the row says no browser database took the certificate: install `certutil`, open each browser once, then **Undo** and turn HTTPS on again.

**Undo** removes the trust and destroys the CA's key, so the sites' HTTPS stops working. Turning HTTPS on again makes a new CA, with a new fingerprint.

**Removing the certificate yourself** (in Keychain Access or `certmgr.msc`) isn't noticed on macOS and Windows: the row still says **On**, and **Undo** still works. On Linux, removing the file from the system store shows the row as **Changed outside {brand}**.

## Ports 80 and 443

With ports 80 and 443, the router answers on the standard web ports, so addresses need no port: `http://shop.test` and `https://shop.test`.

- **macOS and Windows:** a switch, **Use ports 80 and 443**, with no system change. It changes every site's address, so it asks first. It moves the **Router port** to 80 and the HTTPS port to 443, if both are free; if not, it says **Port 80 or 443 is used by another program, often Herd, Valet or a web server.** Off moves them back to 8180 and 8443, not to the ports you had before.
- **Linux:** programs other than the administrator's can't use ports below 1024, so this is a system setting: `/etc/sysctl.d/60-<command>-sites-ports.conf`, which sets `net.ipv4.ip_unprivileged_port_start` to 80. It's system-wide: while it's on, every program on the computer can use ports from 80, not only {brand}. **Undo** removes the file and puts back the value it had before, usually 1024.

## Limits

- **Main sites only in the hosts file.** On Windows, and on Linux without systemd-resolved, branch sites have no `.test` name.
- **A large hosts file is refused:** over 64 KiB, or on Windows one too large for a single administrator prompt (about 8 KB).
- **One way at a time on Linux.** To change how `.test` names work (after installing systemd-resolved, say), **Undo** first.
- **Router ports from 81 to 1023 don't open.** {brand} opens a site in your browser on port 80, or on one from 1024 up.
- **Firefox and Chrome on Linux** trust the CA only through `certutil`, as above.
