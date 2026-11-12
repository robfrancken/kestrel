# Compare with the server

A site that works on your computer can still fail on the server: a `.env` key that's set here but missing there, another PHP version, an extension one side lacks. **Compare with the server…** sets the two side by side. It compares names and versions only: no value from either `.env` is read into {brand}'s results, shown, or logged.

## Compare a site

1. Open a site that belongs to a [Project](../guide/projects.md) with an environment that isn't local, such as production.
2. Click **Compare with the server…** in the site's **···** menu. From the [Projects overview](../guide/projects.md#the-projects-overview), **Compare a site with its server** in an environment's **···** menu does the same.
3. Choose the **Environment**. It starts on production, else the first one that isn't local.
4. Click **Compare**.

<DocsScreenshot name="sites-parity" alt="Compare shop with production: PHP 8.4.3 here and 8.3.14 there, a minor version apart, the intl and redis extensions that differ, and the .env keys table with STRIPE_KEY and STRIPE_SECRET set here and missing there" caption="Compare with server" light-only />

Opening the dialog reads nothing. **Compare** connects to the environment's server over SSH, through the server saved in [{applet.deploy}](../deploy/index.md), so its host key is checked as for every connection, and the server may ask about its host key or for a password. Comparing only reads, so it doesn't ask on the safety ladder. **Compare again** reads both sides again.

## What is compared

- **PHP:** the site's PHP here, and the server's (the deploy recipe's, else the server's own `php`), such as **PHP 8.4.3 here, 8.3.14 there: a minor version apart.**
- **Extensions:** the ones only one side has, from `php -m`, such as **intl: here only**. When either PHP is unknown, they're **not compared**.
- **`.env` keys:** each key's name, and whether it's **set**, **empty** or **missing** on each side. A row that differs shows in the warning colour. The server's `.env` is the one the environment's [deploy recipe](../deploy/index.md) names.

Values never leave either file: {brand} reads each `.env` in its core, keeps only the names and whether each has a value, and drops the values at once.

## When it can't

- **This Project has no site here to compare.**
- **No server is linked to this environment.**
- **This environment has no deploy recipe, so its .env wasn't compared. PHP still was.**
- **Couldn't read the server: its host key, the sign-in or the read failed.**
- **There's no readable .env here.**: the site has no `.env`, or {brand} won't read it (a link, or a file over 1 MiB).

## Limits

- **The first 1,000 keys** of each `.env` are listed.
- **A multi-line value without quotes**, such as a private key pasted as is, stops {brand} from reading the site's `.env` keys: quote the value.
- **One Server, one spelling.** {brand} tells that two saved Servers are the same machine by their host names as written, as {applet.deploy} does. A server saved once by its IP address and once by its DNS name counts as two machines.
