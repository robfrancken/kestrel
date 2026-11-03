# Sites, PHP and TLS

The [Server page](./servers.md)'s **Sites** and **PHP** tabs set up nginx and PHP-FPM for your app, and a Let's Encrypt certificate for it, from the project file. Each change is a change set you review and apply (see [Review changes](./servers.md#review-changes)).

## A site

An environment's site lives in the project file, beside its path, under `site`. In the [Recipe tab](./recipe.md#the-recipe-tab), open **Servers, site, workers and cron** for the environment and turn on **Serve a site with nginx and PHP-FPM**.

```json
"environments": {
  "production": {
    "path": "/var/www/shop",
    "site": {
      "domains": ["shop.example.com", "www.shop.example.com"],
      "tls": "letsencrypt",
      "clientMaxBodySize": "64m"
    }
  }
}
```

| Key                 | In the form                                | What it does                                                                                      |
| ------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `domains`           | **Domains**                                | The names the site answers to, one per line, lowercase, such as `shop.example.com`. No wildcards. |
| `php`               | **PHP version**                            | Such as `8.3`. Left out, the recipe's `php`, else the server's CLI default.                       |
| `tls`               | **HTTPS with a Let's Encrypt certificate** | `"letsencrypt"` once you [issue a certificate](#tls), or `"none"`.                                |
| `clientMaxBodySize` | **Upload limit**                           | The largest request nginx accepts, such as `64m` or `512k`.                                       |

### On the server

The **Sites** tab shows a card for each Project environment on this computer that's linked to the Server: **shop · production**, its settings from the project file (**Edit in recipe** opens them), what the server has (**Enabled** or **Not enabled**, **TLS** or **No TLS**, **Certificate until** a date), and its **Managed files**. **Other sites on this server** lists the sites other environments, or teammates' Projects, put there.

<DocsScreenshot name="deploy-sites" alt="The Sites tab of shop-staging with shop · staging's card: staging.shop.example.com, TLS Let's Encrypt, Upload limit 64m, Enabled, TLS, Certificate until a date, Turn off HTTPS and delete certificate, and its Managed files, the nginx file Edited on the server" caption="The Server page: Sites" light-only />

**Review changes** on a card writes two files, named after the deploy path's folders (`/var/www/shop` gives `var-www-shop`):

- the nginx site, `/etc/nginx/sites-available/<command>-var-www-shop.conf`, linked into `sites-enabled`. It serves `current/public`, so each deploy's switch is live at once with no reload, and passes PHP to the site's own pool. Its logs are `/var/log/nginx/<command>-var-www-shop.access.log` and `.error.log`.
- the site's PHP-FPM pool, `/etc/php/8.3/fpm/pool.d/<command>-var-www-shop.conf`, which runs PHP as the deploy path's owner, never as root, nginx's `www-data` or `nobody`.

Then it checks them with `nginx -t` and `php-fpm8.3 -t`, reloads PHP-FPM, then nginx. If a check fails, the files go back. Changing the site's PHP version moves its pool to the new version, and reloads the new one before nginx moves to it.

{brand} checks every value against the file it goes into, and refuses one that file can't hold, rather than escaping it: **site.domains.0 has a value the server's file can't hold safely.** It never shows the value itself. It also refuses a site whose name or domains another environment's site already has on the server.

**Remove site** takes the link out of `sites-enabled` first, then removes both files, and reloads. It's **Destructive** on the safety ladder.

## PHP versions

The **PHP** tab lists the versions on the server, with **Install**, **Remove** and **Set as CLI default**.

- **Install** adds `php8.3-fpm` and the extensions a Laravel app uses (`cli`, `mbstring`, `xml`, `curl`, `zip`, `mysql`, `pgsql`, `sqlite3`, `bcmath`, `intl`, `gd` and `redis`), from the ondrej/php PPA on Ubuntu, and starts PHP-FPM. The change set says **Adds the source ppa:ondrej/php**, and that the server will reach Launchpad and Ubuntu's mirrors. Several versions run side by side, each site on its own. Installing is **Provision** on the safety ladder.
- **Remove** removes the version's packages. It's refused while a site's pool uses it: **A site still uses this PHP version.**
- **Set as CLI default** makes it the server's `php`, with `update-alternatives`.

A site needs its version's PHP-FPM running: a site whose PHP-FPM is installed but stopped says so, with how to start it.

## TLS

A site whose `tls` is `"letsencrypt"` gets its certificate from Let's Encrypt through certbot, run on the server. Apply the site first: Let's Encrypt checks each domain through it, on port 80.

On the site's card, type a **Let's Encrypt email** if you want one (it's **Optional**), and click **Issue certificate**. certbot registers your Let's Encrypt account with that email, on the server, so Let's Encrypt can warn you before a certificate expires. {brand} never keeps the email: it isn't in the job, its record, its log or the timeline, which show **[not stored]** in its place, and closing the change set forgets it. While certbot runs, the email is on its command line, so the server's process list shows it for that long. certbot doesn't sign you up for the EFF's newsletter. Without an email, certbot registers without one.

<DocsScreenshot name="deploy-tls" alt="Review changes to shop-staging for shop · staging's certificate: its warnings, issuing the certificate with certbot, the site file's new HTTPS block, the renewal hook, and Changes here: confirm (default)" caption="Review changes, issuing a certificate" light-only />

The change set:

1. runs `certbot certonly --webroot` for the site's domains, before any file changes. If Let's Encrypt can't check a domain, the job stops there, with nothing changed.
2. rewrites the site with HTTPS: port 80 redirects to HTTPS, and port 443 serves the certificate.
3. adds the renewal hook, `/etc/letsencrypt/renewal-hooks/deploy/<command>-reload-nginx`, which reloads nginx whenever certbot's own timer renews a certificate.
4. checks nginx and reloads it.

It warns **Let's Encrypt has to reach this server on port 80.** It also asks the server whether each domain resolves to one of the server's own addresses, and warns **The domains don't resolve to this server's addresses yet, so certbot may fail.** when one doesn't. That's a warning, not a refusal: a cloud server's public address often isn't on the server itself.

The server reaches Let's Encrypt; {brand} doesn't. The certificate's private key is made on the server and stays in `/etc/letsencrypt`: {brand} never reads it. The **Sites** tab lists the certificates certbot keeps, with their domains and expiry date, from `certbot certificates`.

**Turn off HTTPS and delete certificate** asks first, naming the site's domains: the site serves plain HTTP until you issue a new certificate, the deleted one can't be restored, and the site and its files stay. It rewrites the site without HTTPS, reloads nginx, then deletes the certificate. Removing the site deletes its certificate too, so certbot's timer doesn't keep trying to renew it. A site serves HTTPS while its project file says `"letsencrypt"` and certbot has a certificate for it that covers every one of its domains: a domain you add is served over plain HTTP until you issue the certificate again, and a certificate deleted by hand on the server comes off the site the next time you apply it.

Wildcard certificates, which need a DNS check, aren't supported.
