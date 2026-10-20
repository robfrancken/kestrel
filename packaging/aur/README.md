# AUR package

`PKGBUILD.tmpl` is the template for the AUR `-bin` package (WP 5.21). It repackages the release's `.deb` for `x86_64` and `aarch64`. `packaging/render.mjs` fills it in from the release's `SHA256SUMS.txt` and `packages/brand/brand.json`, and the release workflow's `aur` job pushes it. [docs/release.md](../../docs/release.md) covers the setup, the push by hand and rolling back.

The package:

- writes `pacman` into the app's `resources/package-type`, so the app never checks for updates: pacman updates it;
- links `/usr/bin/<executable>` to the app in `/opt/<product name>`, where electron-builder's `.deb` puts it;
- sets `chrome-sandbox` to mode 4755, as Arch's `chromium` package does (the `.deb`'s post-install script chooses at install time, which a PKGBUILD can't);
- leaves the `.deb`'s AppArmor profile unused (Arch doesn't enable AppArmor by default) and leaves the desktop and MIME database refresh to pacman's hooks.

`.SRCINFO` isn't kept here: `srcinfo.sh` writes it at push time with `makepkg --printsrcinfo`, in a pinned `archlinux:base-devel` container, after checking the sources and linting the PKGBUILD with `namcap`.

## Still to check on Linux

These need an Arch machine or container (WP 5.21 plan, §4.2, L2):

- `namcap` on the PKGBUILD and the built package, which settles `depends`;
- the Arch package names in `optdepends`;
- the `chrome-sandbox` mode;
- install with `makepkg -si`, then `pacman -Qkk` and `pacman -Ql`;
- the app starts on GNOME and on KDE Plasma, `<executable> ./x.sqlite` works, a double-click opens a `.sqlite` file, and a password is saved in GNOME Keyring and in KWallet;
- the Network ledger shows no GitHub host after 10 minutes.

## Host keys

`known_hosts` pins the AUR's SSH host keys for the `aur` job (`StrictHostKeyChecking=yes`). They were read with `ssh-keyscan aur.archlinux.org` on 2026-10-20 and checked against the fingerprints the AUR's home page (https://aur.archlinux.org/) publishes over HTTPS:

| Type    | Fingerprint                                          |
| ------- | ---------------------------------------------------- |
| Ed25519 | `SHA256:RFzBCUItH9LZS0cKB5UE6ceAYhBD5C8GeOBip8Z11+4` |
| ECDSA   | `SHA256:uTa/0PndEgPZTf76e1DFqXKJEXKsn7m9ivhLQtzGOCI` |
| RSA     | `SHA256:5s5cIyReIfNNVGRFdDbe3hdYiI5OelHGpw2rOUud3Q8` |

If the AUR rotates its keys, the push fails with a host key error. Check the new fingerprints on the AUR's home page before you replace this file (`ssh-keygen -lf known_hosts` prints them).
