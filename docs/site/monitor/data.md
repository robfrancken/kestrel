# Vulnerability and end-of-life data

Two switches let {applet.monitor} fetch public data: **Vulnerability data** from OSV.dev, and **End-of-life data** from endoflife.date. Both are **off** until you turn them on, from a server's [Security](./security.md) tab or under **Settings → {applet.monitor} → Data**.

They belong to this computer: they don't sync, so each computer decides its own network use. While a switch is off, {applet.monitor} makes no request to its host at all.

## What is sent

**Vulnerability data** goes to `api.osv.dev`. {applet.monitor} sends only the **ecosystem, name and version** of each public package it found, such as:

```json
{ "package": { "ecosystem": "Packagist", "name": "guzzlehttp/guzzle" }, "version": "7.4.0" }
{ "package": { "ecosystem": "Ubuntu:24.04:LTS", "name": "openssl" }, "version": "3.0.13-0ubuntu3.4" }
```

- The packages of every server and Project go in one merged list, so OSV can't tell which ones share a server.
- Then {applet.monitor} asks for each vulnerability it found by its id, such as `CVE-2026-1234`.
- Answers are kept for 24 hours.

**End-of-life data** goes to `endoflife.date`. {applet.monitor} asks for the same fixed list of products every time, whatever your servers run:

- Ubuntu, Debian, AlmaLinux and Rocky Linux;
- PHP, Node.js and nginx;
- MySQL, MariaDB, PostgreSQL and Redis;
- Laravel.

It sends nothing about your servers, not even which of those they use. The dates are refreshed weekly.

**Never sent:**

- host names, IP addresses or paths;
- the names of servers, Projects or apps;
- private packages: Composer and npm packages from other registries, names your project file lists, and a server's OS packages whose installed version doesn't come from the distribution's own archives (or Ubuntu Pro and ESM), such as one from a PPA or a company's apt repository;
- log lines;
- which packages run on which server.

## Offline matching

Under **Settings → {applet.monitor} → Data**, **More** sets **How vulnerability data is matched**. Choose **Offline** and {applet.monitor} stops asking OSV's API. Instead, it downloads OSV's whole database for each ecosystem your servers and Projects use (Ubuntu's, Packagist's, npm's and so on) from `osv-vulnerabilities.storage.googleapis.com`, at most daily, and matches on this computer.

Nothing about your packages leaves your computer. That host learns only which ecosystems' databases you download. The downloads take hundreds of MB.

## The connections

Each request goes to its one host over HTTPS, follows no redirect and carries no cookie or token. Answers are size-limited and checked before use, and their text is shown as plain text. **Settings → Network** lists every connection {applet.monitor} made.

**Refresh now** under **Settings → {applet.monitor} → Data** fetches again, and each switch says when its data was last refreshed.
