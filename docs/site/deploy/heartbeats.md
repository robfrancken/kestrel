# Heartbeats

The [Server page](./servers.md)'s **Heartbeats** tab sets up pings the server sends to a URL you choose, such as a [Healthchecks.io](https://healthchecks.io) check: every few minutes, after a [backup](./backups.md) runs, or both. The server's own systemd sends them, whether {brand} is open or not, so your monitor tells you when the server, or its backup, goes quiet. Every change is a [change set](./servers.md#review-changes), shown before anything runs.

## Add a heartbeat

1. Click **Add a heartbeat**.
2. Fill in **New heartbeat**:

   | Field                  | What it sets                                                                                                                             |
   | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
   | **Name**               | Names its timer, `<command>-heartbeat-<name>`: lowercase letters, digits and `-`, up to 32, not ending in `-fail`.                       |
   | **URL**                | The https URL to ping, such as your check's ping URL. It's a password field: see [The URL is a secret](#the-url-is-a-secret).            |
   | **It’s on my network** | Lets the URL's host be an IP address or `localhost` (see [Addresses](#addresses)).                                                       |
   | **Ping every**         | **5 minutes**, **10 minutes**, **15 minutes**, **30 minutes** or **60 minutes**, or **Not on a schedule**.                               |
   | **After backup**       | One of the Server's backups, or **No backup**. The server pings when that backup succeeds, and the URL with `/fail` added when it fails. |

   A heartbeat pings every few minutes, after a backup, or both: with neither, the form says **Ping every few minutes, after a backup, or both.**

3. Click **Review changes**, check the change set, and **Apply**.

**Review changes** first hands the URL to {brand}, which keeps it, then plans the change set. A URL it can't use is refused on its field, such as **Use an https URL with no user name, password, #, space, quote or backslash.**

The tab lists each heartbeat with its name, **•••• set ·** and the URL's host (**No URL yet** when this computer has none), and when it pings: **Every 5 minutes**, **After backup nightly, and when it fails**, **Every 5 minutes, and after backup nightly**, or **Not on the server yet**.

<DocsScreenshot name="deploy-heartbeats" alt="The Heartbeats tab of shop-staging with one heartbeat, shop: •••• set · ping.example.com, After backup shop, and when it fails, with Edit, Replace URL, Send a test ping and Remove" caption="The Server page: Heartbeats" light-only />

**Edit** opens the same form, with the URL shown as **•••• set**. Applying it rewrites the heartbeat's files, and a timer that was running takes its new interval. A heartbeat that isn't on the server offers **Install** instead.

## Every few minutes

With **Ping every**, a timer pings a minute after it starts, or after the server boots, and then every interval. A check with the same period, and a little grace time, goes down when the server stops pinging: switched off, say, or cut off from the internet.

## After a backup

With **After backup**, the backup's own service gains two lines, which the change set shows in its diff:

- `OnSuccess=` pings the URL when a run of the backup succeeds;
- `OnFailure=` pings the URL with `/fail` added (its query kept) when a run fails.

`/fail` is Healthchecks.io's failure ping: the check goes down at once, instead of after its grace time. Another service may ignore it, or count it as an ordinary ping: check what yours does.

The [Backups](./backups.md) tab then says **Pings heartbeat nightly-hb after each run**.

## The URL is a secret

Anyone with a check's URL can ping it, so {brand} treats the URL as a secret:

- **On this computer**, {brand} keeps it encrypted with your system's keychain, as saved passwords are. The form sends it once and forgets it, and from then on the tab, the form and every change set show only its host: **•••• set · hc-ping.com**. It's never in a change set, a job's log, the approval, an error or {brand}'s logs.
- **On the server**, it's written once you apply: sent over the SSH connection as the input of the command that writes it, never on a command line, into a file only root can read. The file is written beside its place and renamed in, so it's never half written. A link, or a file or folder that isn't root's alone, is refused: **… is a link, or not root’s alone: {brand} writes no heartbeat there**.
- **{brand} never calls the URL itself.** Every ping, **Send a test ping** included, comes from the server.

The change set says where the server will ping, as a host and port, never the path that names your check: **The server will reach hc-ping.com:443**.

### Addresses

The URL must be https, with no user name, password or `#`, and at most 2,048 characters. A URL whose host is an IP address, such as `https://10.0.0.5/ping`, or `localhost` (or a name ending in `.localhost`), is refused unless you turn on **It’s on my network**: **That’s an address or localhost: turn on “It’s on my network” to ping it.** Turn it on for a monitor on the server's own network.

## What it writes

Each file is root's:

- `/etc/systemd/system/<command>-heartbeat-<name>.service`: one ping. It runs `curl` as a throwaway user systemd makes for the run (`DynamicUser=`), which reads the URL from a credential systemd loads from the root-only file below (`LoadCredential=`). curl speaks https only and checks the certificate, follows no redirect, allows each try 10 seconds and retries a passing failure up to 3 times, and discards the answer (`-o /dev/null`), so nothing the monitor sends back reaches the server's journal.
- `/etc/systemd/system/<command>-heartbeat-<name>-fail.service`: the failure ping, with **After backup**.
- `/etc/systemd/system/<command>-heartbeat-<name>.timer`: the schedule, with **Ping every**.
- `/etc/<command>/heartbeat-<name>.conf`, and `heartbeat-<name>-fail.conf` with **After backup**: the URL, as curl reads it, mode 0600. The change set doesn't show these: it shows the units, which name only the file.

## Approval

**Apply** asks first, as [the safety ladder](../guide/safety.md) says:

| Change                                | Kind of action |
| ------------------------------------- | -------------- |
| Adding or editing a heartbeat, Remove | **Write**      |
| Send a test ping                      | **Run code**   |

A heartbeat is a change to the server itself, so it follows the rungs of the Server's own environment, as a [backup](./backups.md#approval) does.

The approval covers the URL the change set was planned with. If the URL changes after you review, such as with **Replace URL** in another window, **Apply** refuses before it asks, and writes nothing: **These changes are out of date. Review them again before applying.** Click **Review again**: the new change set uses the URL {brand} holds now.

## Replace URL, test and remove

- **Replace URL** opens the form for a new URL. Like adding one, **Review changes** hands it to {brand} first; applying the change set writes it on the server (see [Known limits](#known-limits)).
- **Send a test ping** pings now and waits for curl: the job fails when the URL doesn't answer with success, such as for a check you've deleted.
- **Remove** turns the timer off and removes the units, rewrites the backup it followed without its two lines, and, once the job has ended well, removes the files that hold the URL. The heartbeat stays listed, **Not on the server yet**, with its host: this computer keeps the URL, for **Install** later.

If a step of a change fails, the job puts the files back, as every change set does (see [Apply](./servers.md#apply)). A URL file the failed change created is removed; one it replaced keeps the new URL, the one you approved.

A heartbeat installed from another computer shows **No URL yet** here, since {brand} keeps the URL on the computer that set it. **Send a test ping** and **Remove** still work; to edit it, type its URL again.

## What the server needs

- Root or passwordless sudo: without it, the tab says what to add, and reads nothing.
- systemd, and a system the Server page can change (see [Overview](./servers.md#overview)).
- `curl` at `/usr/bin/curl` (`sudo apt install curl`). {brand} doesn't check for it: without it, every ping fails, and so does **Send a test ping**.
- A way out to the URL's host, on port 443 unless the URL names another.

## Known limits

- **A name that resolves to a private address isn't refused.** Only an IP address or `localhost` in the URL needs **It’s on my network**: a name such as `monitor.internal` that resolves to `10.0.0.5` is pinged without it. That's by design: the server is yours, the ping is https only, and curl follows no redirect, so it reaches only the host you named.
- **Replace URL keeps the new URL even if you don't apply.** {brand} stores it when you click **Review changes**. If you then discard the change set, the tab shows the new URL's host, while the server keeps pinging the old URL, **Send a test ping** included, until you apply a change set for the heartbeat.
- **Remove keeps the URL on this computer.** {brand} forgets it only when you remove the Server itself.
- **One heartbeat per backup.** Choosing a backup for a second heartbeat moves its pings there: the first no longer pings after it.
- **Removing a backup** leaves a heartbeat that pinged only after it on the server, where nothing starts it: edit it to ping on a schedule, or remove it.
- **{brand} doesn't watch the pings.** Your monitor tells you when they stop: the tab shows no last ping.
