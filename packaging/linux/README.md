# Linux desktop entry, metainfo and Flatpak notes

`desktop.tmpl` and `metainfo.xml.tmpl` are the templates for {brand}'s Linux desktop entry and AppStream metainfo (WP 5.21). `packaging/render.mjs` fills them in from `packages/brand/brand.json`, and takes the MIME types from electron-builder's own `fileAssociations` and `protocols`, so the two never drift apart:

```sh
node packaging/render.mjs --linux-appdata out --version 1.2.0 [--date 2026-11-13] [--notes notes.md] [--owner o --repo r]
```

It writes `out/linux/<appId>.desktop` and `out/linux/<appId>.metainfo.xml`. `--notes` takes the release notes `packaging/release-notes.mjs` writes; their features and fixes become the release's description. The screenshots are the docs site's light-theme shots, by absolute URL from the release's tag.

The files are named after `appId`, which is also the Flatpak app id. A Flathub id can't end in `.app`, so `appId` has to change before a Flathub submission: that is a brand change for the maintainer (WP 5.21 plan, Q2).

Nothing here is a Flatpak manifest. The manifest, its generated sources and the Flathub submission are the maintainer's, written by hand: Flathub doesn't take AI-written manifests or submissions (WP 5.21 plan, §5). The `.deb` and `.rpm` keep electron-builder's own desktop entry.

## What a Flatpak of {brand} needs

Upstream notes for whoever writes the manifest: what the app does, and the permission each thing needs.

| Need                   | Why                                                                                                                                 | Permission                                                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Network                | databases, SSH, tunnels, deploys                                                                                                    | `--share=network`                                                                              |
| Display                | Electron                                                                                                                            | `--socket=wayland`, `--socket=fallback-x11`, `--share=ipc`, `--device=dri`                     |
| Secrets                | saved passwords and keys (`safeStorage`)                                                                                            | `--talk-name=org.freedesktop.secrets`; on KDE also `org.kde.kwalletd5` and `org.kde.kwalletd6` |
| Home files             | SQLite files and their WAL and journal siblings, `~/.ssh` config, keys and `known_hosts`, Projects, SQL files, connection importers | `--filesystem=home`                                                                            |
| ssh-agent              | agent sign-in                                                                                                                       | `--socket=ssh-auth`                                                                            |
| Host programs          | backup and restore tools, the pre-connect command, `git`, PHP, Node, Docker, the site services, the editor command                  | `--talk-name=org.freedesktop.Flatpak`                                                          |
| Finding host programs  | the same PATH search as on any other install                                                                                        | `--filesystem=host-os:ro` (the host's `/usr`, `/bin`, `/sbin` and `/lib*` under `/run/host`)   |
| Local database sockets | MySQL `socketPath`, Postgres `host=/run/postgresql`                                                                                 | `--filesystem=/run/postgresql:ro`, `--filesystem=/run/mysqld:ro`                               |
| Notifications          | OS notifications                                                                                                                    | `--talk-name=org.freedesktop.Notifications`                                                    |
| Reveal in folder       | `showItemInFolder`                                                                                                                  | `--talk-name=org.freedesktop.FileManager1`                                                     |

Not needed: `--socket=session-bus`, `--socket=system-bus`, `--filesystem=host`, `/tmp`, `--device=all`, `pulseaudio`. There is no updater and no update host: Flatpak updates the app, and the app never checks GitHub when it sees `/.flatpak-info`.

## How the app runs host programs

Every program the core starts goes through `packages/core/src/util/host.ts` (a lint rule keeps it that way). Inside a Flatpak, which the core recognises by `FLATPAK_ID` together with `/.flatpak-info`:

- each program runs on the host as `flatpak-spawn --host --watch-bus …`, with the same arguments as on any other install. A program name never starts with `-`, so nothing the app passes can turn into one of `flatpak-spawn`'s own options;
- the variables a program needs (a database password, say) go through a pipe (`--env-fd`), never on the command line. The inherited secrets (`PGPASSWORD`, `PGPASSFILE`, `MYSQL_PWD`) are removed on the host, as they are everywhere else;
- the core asks the host for its `PATH` once at start, and looks for programs there, seeing the host's own folders under `/run/host`. A program in another folder (`/opt`, `/snap/bin`) needs `flatpak override --filesystem=/opt:ro <appId>`, or its full path in Settings;
- cancelling a job sends SIGINT, which `flatpak-spawn` passes on to the host program's whole process group, then SIGKILL. `--watch-bus` ends every host program when the app quits, so a site's processes don't outlive it and aren't picked up again at the next start;
- the core's temp folder is `$XDG_RUNTIME_DIR/app/<appId>/suite-<pid>`, which the host sees at the same path, so a host program can read a file the core writes for it (a MySQL option file never touches the disk);
- `ps`, which checks the core's own child processes, runs inside the sandbox, where those process ids belong.

The external database drivers also run on the host: they live in the app's data folder, which the host sees at the same path.

## Data folder

Electron keeps the app's data in `~/.var/app/<appId>/config/<dataFolder>` in a Flatpak. An AppImage or `.deb` install's folder (`~/.config/<dataFolder>`) isn't moved: copy it there while the app is closed to keep connections and settings.

## Still to check on Linux

These need the maintainer's Flatpak build (WP 5.21 plan, §4.2):

- L1: the core, an Electron utility process under `zypak`, keeps the network, the session bus (`flatpak-spawn --host true` from the core) and home access;
- L3: `pg_dump` and `mysqldump` backups and a `psql` restore through the host; cancelling each leaves no host process behind (`pgrep pg_dump` is empty within 2 s); a pre-connect `node` script and `aws --version`; the code runner with host `php` and with `docker compose`; a local site; the editor command; Settings shows `/usr/bin/pg_dump` as the tool's path; the MySQL option file sits under `/run/user/<uid>/app/<appId>/` and is gone afterwards;
- L4: the Network ledger shows no GitHub host;
- L5: `desktop-file-validate` and `appstreamcli validate --pedantic` on the rendered files, and `flatpak-builder-lint` on the manifest.
