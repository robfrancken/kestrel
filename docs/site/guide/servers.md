# Servers

A **Server** is an SSH server that every applet can use: you set it up once, with its address, how to sign in and the jump hosts on the way, and then link it to the environments of your [Projects](./projects.md). {applet.code}, for example, runs a scratchpad on the server linked to the environment you pick (see [Targets](../code/targets.md)).

Servers are saved on your computer only. They never go into a project file: each person adds their own and links it to the Project.

## Settings → Servers

Open **Settings** (<kbd>⌘,</kbd> / <kbd>Ctrl+,</kbd>) and choose **Servers**, or click **Add server** under **Servers** on [Home](./home.md).

<DocsScreenshot name="settings-servers" alt="Settings, Servers section: the server shop-prod, deploy@shop-prod.example.com via 1 jump host, tagged Production, with Test, Edit and Delete server…, and the test result Connected. Round trip in milliseconds" caption="Settings: Servers" />

Each server shows its name, its address (with **via 1 jump host** and so on when it has them) and its environment, and three buttons:

- **Test** connects to the server, through its jump hosts, and says how long the round trip took (**Connected. Round trip 11 ms.**), or **Couldn't connect** and why.
- **Edit** opens the server form.
- **Delete server…** deletes the server and its saved secrets, after asking. If a Project environment still uses it, {brand} says **This server is still in use:** and lists where: unlink it from those environments in the [Projects overview](./projects.md#links) first.

## Add a server

1. Click **New server**.
2. Give it a **Name**, and fill in its **Host**, **Port** (22 unless you change it) and **User**.
3. Choose its **Authentication**: **Automatic** tries your SSH agent, then your keys, as OpenSSH does; or choose **SSH agent**, **Key file**, **Password** or **Keyboard-interactive**. With **Automatic** or **Key file**, you can name the **Key file** to use.
4. Choose its **Environment**: local, development, testing, staging or production. It decides how careful {brand} is before risky actions on the server when it's used outside a Project. A level less careful than before shows **Looser than before**, and **Save** asks first.
5. Choose what happens to its **Secrets**, its passwords and key passphrases: **Store secrets in your system's secret storage** (the default), or **Ask every time**.
6. If you reach the server through other hosts, click **Add jump host** for each one, in the order you pass through them (up to four). A jump host takes an **SSH config alias** from your `~/.ssh/config`, or its own host, port, user and authentication. **Move up** and **Move down** change the order.
7. Click **Save**.

<DocsScreenshot name="server-form" alt="The New server form with name shop-staging, host staging.shop.example.com, port 22, user deploy, SSH agent authentication, the Staging environment, and one jump host using the SSH config alias bastion-eu" caption="New server" light-only />

You never type a password in the form. When a server needs one, {brand} asks for it at the moment it connects, and offers **Remember in your system's secret storage** if the server stores its secrets. Saved secrets are encrypted with your system's keychain, like a connection's, and never shown again.

Once a server is saved, its form also has **Test**.

## Host keys

The first time {brand} reaches a server or a jump host, it shows the server's key fingerprint and asks whether to trust it, exactly as it does for a database's SSH tunnel. A key that changes later always stops the connection. [Connections and SSH](../database/connections.md#known-hosts) explains what to do then.

## Link a server to a Project

In the [Projects overview](./projects.md#the-projects-overview), an environment with no server shows **Link one** on its **Server** row, and its **···** menu has **Link existing…**, to link a server you already have, and **Create new…**, which opens the same server form and links the new server to that environment. A server can be linked to any number of Projects and environments.
