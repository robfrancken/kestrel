# Troubleshooting

Start with **Test** in the connection form. It tries each step in turn (every SSH hop, the TCP connection, TLS, then authentication) and shows which one failed, with a hint. For a [server](./guide/servers.md), **Test** in **Settings → Servers** does the same through its jump hosts.

<DocsScreenshot name="test-connection" alt="The connection test listing each step: two SSH hops, TCP, TLS, authentication and ready" caption="Test connection" />

## SSH

### The SSH login fails

- Check the hop's **User** and **Authentication**. **Automatic (like OpenSSH)** tries your SSH agent, then your key files (from `~/.ssh/config`, the hop's **Private key file**, or the default keys), then keyboard-interactive, then asks for a password.
- If you use a key with a passphrase, enter it in **Key passphrase**, or leave it on **Ask every time** and type it when you connect.
- If the server asks for a one-time code, choose **Keyboard-interactive**. {brand} shows each question the server asks.

### The SSH agent isn't used

- **macOS and Linux:** {brand} uses the agent in `SSH_AUTH_SOCK`. If you start {brand} from a launcher rather than a terminal, check that your desktop session sets it. Run `ssh-add -l` in a terminal to see the keys the agent holds.
- **Windows:** {brand} uses the Windows OpenSSH agent, or Pageant if it's running. Make sure the **OpenSSH Authentication Agent** service is started, and that `ssh-add -l` lists your key.

### "The server's SSH host key changed"

{brand} remembers each SSH server's host key and checks it every time. A different key always stops the connection, because it can mean someone is intercepting it.

1. Ask the server's administrator whether the key really changed, for example after a reinstall.
2. If it did, run **Manage known SSH hosts** from the command palette, find the host and choose **Remove**.
3. Connect again. {brand} shows the new fingerprint. Check it with the administrator, then choose **Accept and save**.

Keys from your own `~/.ssh/known_hosts` file are shown as read-only. {brand} never changes that file; remove the old key with `ssh-keygen -R <host>` instead.

### Several hops, or an SSH config alias

- Add one hop per jump host with **Add hop**, in the order you pass through them. The database host is reached from the last hop.
- In **SSH config alias**, type a `Host` name from `~/.ssh/config`. {brand} uses its host name, port, user, identity file and `ProxyJump` jump hosts. Fields you fill in on the hop override the alias.

### The tunnel drops

{brand} sends a keepalive on every tunnel, by default every 15 seconds, and reconnects automatically if the tunnel drops. Queries that were running when it dropped fail, and you can run them again. If a firewall cuts idle connections sooner, lower **SSH keepalive** in **Settings → Connections**.

## TLS

| Mode                                        | What it does                                                                |
| ------------------------------------------- | --------------------------------------------------------------------------- |
| **Off**                                     | No encryption.                                                              |
| **Prefer**                                  | Uses TLS when the server offers it, without checking the certificate.       |
| **Require**                                 | Always uses TLS, without checking the certificate.                          |
| **Require and verify the CA**               | Checks that the server's certificate was signed by your CA.                 |
| **Require and verify the CA and host name** | Also checks that the certificate names the host you connect to. The safest. |

- **"certificate has expired" or "self-signed certificate":** the server's certificate isn't trusted. Choose its CA file in **CA certificate**, or ask the administrator for it.
- **Host name doesn't match:** with **Require and verify the CA and host name**, the host must be the name in the certificate, not an IP address. Through an SSH tunnel, {brand} still checks the database's real host name.
- **Client certificates:** some servers need one. Choose **Client certificate** and **Client key**. The files are read when you connect, so keep them where they are.

## Secret storage on Linux

{brand} encrypts saved passwords with your desktop's keyring, such as GNOME Keyring or KWallet. Without one, Linux apps can only obfuscate secrets, which isn't real protection.

If {brand} finds no keyring:

- the connection form warns you, and new passwords are set to **Ask every time** unless you choose **Save it**;
- **Settings → Privacy and diagnostics** says the storage is weak.

To fix it, install and unlock a keyring, then restart {brand}:

- **GNOME and most others:** install `gnome-keyring` (and `libsecret`), and make sure it unlocks when you log in.
- **KDE:** enable KWallet.
- **Window managers without a desktop:** start `gnome-keyring-daemon` from your session, or keep using **Ask every time**.

Passwords stored while the storage was weak stay obfuscated only. Save them again after setting up the keyring.

## Projects

### "The project file is invalid"

The Projects overview shows the line and the problem. Until you fix the file, the Project keeps working with the last good version of it. Common causes:

- The file isn't valid JSON: a missing comma or quote, or a comma after the last item.
- It contains something that must never be committed, such as a `password`, `token`, `user` or a connection id. Remove it: each person links their own connections and servers.
- A team floor under `safety` names an environment the file doesn't have, or a rung or kind of action {brand} doesn't know. See [Team floors](./guide/safety.md#team-floors).

### "Folder missing"

The Project's folder was moved, renamed or deleted. Click **Locate…** in the Projects overview, and choose where it is now. Until then, the Project can't be chosen in the title bar.

### An action is refused: "… doesn't allow … actions"

The [safety ladder](./guide/safety.md) blocks that kind of action in that environment, by your setting in **Settings → Protected environments** or by a team floor in the project file. The message says which. You can loosen your own setting, but never below the team's floor.

## The app

### macOS says {brand} can't be opened

The macOS beta isn't notarised by Apple yet, so the first time you open it, macOS says it can't verify that {brand} is free of malware. Click **Done**, then allow {brand} in **System Settings → Privacy & Security**, as described in [Opening the beta the first time](./install.md#opening-the-beta-the-first-time).

### The app closes at once on Ubuntu 24.04 or later

Ubuntu 24.04 restricts the sandbox that Electron apps use, so the AppImage may exit straight away. Install the `.deb` package instead, or allow unprivileged user namespaces:

```sh
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
```

### Flatpak

In a Flatpak, {brand} starts the programs it uses (backup tools, `git`, PHP, Docker, the pre-connect command, your editor) on your computer, outside the sandbox, and looks for them on your session's `PATH`.

- **A program isn't found.** {brand} sees the programs in `/usr`, `/bin` and your home folder. For one in another folder, such as `/opt` or `/snap/bin`, enter its full path in Settings, and let {brand} see the folder: `flatpak override --user --filesystem=/opt:ro <app id>`.
- **A file outside your home folder can't be opened.** Let {brand} see its folder the same way: `flatpak override --user --filesystem=/srv/data <app id>`.
- **Connections and settings are gone after switching to the Flatpak.** The Flatpak keeps its data in `~/.var/app/<app id>/config/`. With {brand} closed, copy your old folder from `~/.config/` there.

### "Reconnecting to the core…"

{brand} runs your queries in a separate background process. If it crashes, {brand} restarts it automatically: your tabs and drafts are kept, and queries that were running stop with an error, so run them again. If it keeps crashing, {brand} shows **Copy diagnostics**; please report it.

### "Please restart {brand}"

The window and the background process are different versions, usually just after an update. Quit {brand} completely and start it again.

## Logs and diagnostics

{brand} writes logs on your computer only. Secrets are never logged.

- **Settings → Privacy and diagnostics → Open logs folder** shows them. They're in the `logs` folder of [{brand}'s data folder](./faq.md#where-is-my-data-stored).
- **Log level** adds more detail. Set it to **Debug (verbose)**, restart {brand} (the level applies from the next start), reproduce the problem, then set it back.
- **Copy diagnostics** copies text for a bug report: versions, your operating system, the secret storage in use and the last log lines, with passwords and other secrets removed. Read it before you share it.

## Reporting a bug

Open a bug report on GitHub with the **Bug report** form. Say what you did, what you expected and what happened, and paste the output of **Copy diagnostics**.

Found a security problem? Don't open an issue: report it privately, as the project's `SECURITY.md` explains.
