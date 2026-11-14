# End-of-life fixtures

Test data for `packages/core/src/eol/` (monitor applet design §4.7). The tests never reach the network: the feed's tests serve these files through a fake egress gate.

## `endoflife/`

endoflife.date's answers to `GET https://endoflife.date/api/v1/products/<product>/`, one file per product, recorded on 2026-11-14 (`schema_version` 1.2.1, `generated_at` 2026-11-13). They are the answers as received, formatted by Prettier.

## `ubuntu-24.04/`

What one Ubuntu 24.04 server prints, written by hand in apt's and dpkg's exact formats (no server was recorded). The server uses Hetzner's mirror of the Ubuntu archive, so only the Release files' `o=Ubuntu` tells the archive's builds apart. Its PHP comes from the ondrej PPA, its Node from NodeSource, PostgreSQL 16 from the archive (with PGDG's newer build as the candidate) and PostgreSQL 17 from PGDG. Redis comes from `universe`.

| File                            | Command                                                                                                                      |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `dpkg-query.txt`                | `dpkg-query -W -f='${db:Status-Abbrev}\t${Package}\t${Version}\n' 'php*-common' nodejs nginx 'mysql-server*' … redis-server` |
| `apt-cache-policy-packages.txt` | `apt-cache policy <the installed packages dpkg-query listed>`                                                                |
| `apt-cache-policy.txt`          | `apt-cache policy`: the package files, each with its Release line                                                            |

## `projects/`

Local Project folders, written by hand, for what a Project asks of its runtimes (`packages/core/src/eol/project.ts`):

| Folder   | What it shows                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------ |
| `ranged` | composer.json's `require.php` (`^8.1 \|\| ^8.2`) and package.json's `engines.node` (`>=20.9 <23`): their floors    |
| `pinned` | `.tool-versions` pins PHP and Node, ahead of `.nvmrc` and composer.json                                            |
| `nvmrc`  | `.nvmrc`'s LTS codename (`lts/jod`), ahead of package.json's `engines.node`                                        |
| `broken` | a package.json whose `engines` is a list (npm's old form): not read. The test adds a composer.json that isn't JSON |
