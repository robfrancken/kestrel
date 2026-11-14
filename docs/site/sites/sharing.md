# Sharing a site

Sharing lets another device or person open a site running on your computer for a while: your phone on the same Wi-Fi, a colleague, or a webhook. Nothing is shared until you press **Share**, every share ends by itself, and while one is on, the site says so everywhere it shows.

## Share a site

1. Start the site. **Share…** appears in its **···** menu while it runs.
2. Choose **How to share**:
   - **On this network (LAN)**, the default: pick one of your computer's private addresses, shown with its network, such as **192.168.1.20 (en0)**. Devices on that network open `http://192.168.1.20:<port>/`, or scan the QR code.
   - **Cloudflare quick tunnel**: a public `https://….trycloudflare.com` address, with no account. It changes each time.
   - **ngrok**, with your own ngrok and your [token](#tokens).
   - **Expose**, with your own Expose, signed in with its own `expose token`.
3. Choose how long, **For**: **15 minutes**, **1 hour** (the default), **4 hours** or **8 hours**.
4. Leave **Require the share key** on, unless a webhook has to reach the site.
5. Tick **Record visitors** only if you want their requests in the [request inspector](./requests.md#shares).
6. Click **Share**. Sharing follows the **Deploy** rung of [the safety ladder](../guide/safety.md), which asks at least **Confirm**, even on local, with what will be shared, how, for how long and whether with a key.

<DocsScreenshot name="sites-share" alt="The Share dialog of shop, shared on this network at 192.168.1.20, with its link, Copy, the QR code and Stop sharing" caption="Share" light-only />

The dialog then shows the link, with **Copy** and its QR code, and **Stop sharing**. A way you can't use now says why, such as **ngrok wasn't found. Install it, then open this dialog again.**

### What is shared

Only the site's web process (a Node site's `dev` process), through a listener of {brand}'s that forwards to it. Not your other sites, not {brand}'s router, not Vite's development server, and not your [services](./services.md). If the page loads its scripts from Vite's development server, the dialog warns that other devices can't reach it: build the assets first, such as with `npm run build`.

A tunnel is public: anyone on the internet who has the URL can reach the site. A LAN share listens only on the address you chose.

### The share key

With **Require the share key** on (the default), the link carries `?share-key=` and a key of 32 characters, made for this share. The first visit swaps it for a cookie and removes it from the address bar. A visit without the key gets a page that says **This link needs its share key**, and nothing of the site. The key never reaches the site itself, and is never recorded.

Turn it off for a webhook: then anyone who has the URL can reach the site, and the dialog says so.

## While a site is shared

- Its header shows **Shared · 52 min left**, or with **· Recording visitors**. Click it for the link, the QR code and **Stop sharing**.
- The sidebar and Home mark it **Shared**.
- The tunnel tool's own output goes to the site's `share` log, on the [**Logs** tab](./running.md#logs).

A share ends, and its listener and tunnel stop:

- when its time is up, with a notification;
- when you press **Stop sharing**;
- when the site stops, restarts on another port, or is removed;
- when the tunnel's tool exits, or its network address goes (checked every 30 seconds);
- when {brand} quits. A share never resumes when {brand} starts again.

The dialog says why the last share ended, such as **The share ended: its time was up.**

## Tokens {#tokens}

ngrok needs your authtoken. Paste it in the Share dialog's **ngrok authtoken** field and click **Save**: {brand} keeps it encrypted, and never shows it again (**A token is saved. It is never shown again.**). **Delete saved token…** deletes it from your system's secret store, after asking. {brand} gives the token to ngrok in its environment, never on its command line, and never writes it to a log.

Expose keeps its own token, which you set with `expose token`: {brand} stores none.

## HTTPS links in Laravel

Behind a tunnel, a Laravel app sees requests from {brand}'s listener on `127.0.0.1`. Unless it trusts that proxy, its links and redirects use `http://`. While a share is on (or the site uses [HTTPS](./test-and-https.md#https)), the site's checks look at `bootstrap/app.php` (or `app/Http/Middleware/TrustProxies.php`) and warn when `127.0.0.1` isn't trusted, with the line to add: `->trustProxies(at: '127.0.0.1')`. {brand} never edits the file.

## Limits

- **cloudflared comes with a download.** With no `cloudflared` on your `PATH`, the Share dialog says {brand} will download Cloudflare's build of it, with its size and host. **Download cloudflared** asks first, as [Runtimes](./php-and-node.md#managed-runtimes) does, and checks the download before it runs. Once downloaded, {brand} uses its own build even when one is on your `PATH`. On a computer {brand} has no build for (Windows on Arm), install `cloudflared` yourself and put it on your `PATH`.
- **The tunnel's address** must appear within 30 seconds, or the share ends with **The tunnel's tool gave no public URL in time.**
- **ngrok** runs with its local request inspector off. **Expose** keeps its own request dashboard, with replay, on `127.0.0.1:4040`, and only Expose's own configuration turns it off.
- **WebSockets don't work through Expose.** It rewrites the `Host` header, so the share refuses them; pages still load. For the same reason, a Laravel app behind Expose may build links to `127.0.0.1`.
- **A shared site is never suspended** while idle (see [Idle sites](./simple-mode.md#idle-sites)), and a visit through a share never wakes a suspended one.
