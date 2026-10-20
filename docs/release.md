# Releasing Kestrel

How to cut a release, which secrets the release workflow uses, how to roll one back, and how to test auto-update on your own machine. The workflow is [`.github/workflows/release.yml`](../.github/workflows/release.yml); the installers come from [`apps/desktop/electron-builder.config.mjs`](../apps/desktop/electron-builder.config.mjs).

## What a release contains

| OS      | Files                                                            | Updates itself                        |
| ------- | ---------------------------------------------------------------- | ------------------------------------- |
| macOS   | DMG and ZIP, arm64 and x64 (`<exe>-<version>-mac-<arch>.*`)      | Yes (signed builds only)              |
| Windows | One NSIS installer for x64 and arm64 (`<exe>-<version>-win.exe`) | Yes                                   |
| Linux   | AppImage, `.deb` and `.rpm`, x64 and arm64                       | AppImage yes; deb and rpm notify only |
| AUR     | A `-bin` package that repackages the `.deb` (WP 5.21)            | No: pacman updates it                 |
| Flathub | Built from source by Flathub (WP 5.21, not submitted yet)        | No: Flatpak updates it                |

`<exe>` is `executableName` from `packages/brand/brand.json`. AUR and Flatpak installs never check for updates and never contact GitHub: the app sees `/.flatpak-info` in a Flatpak, and `pacman` in `resources/package-type` in an AUR install. Every release also carries `SHA256SUMS.txt`, the `latest*.yml` update feeds electron-updater reads, and `.blockmap` files for differential downloads.

Installs open `.sqlite`, `.sqlite3`, `.db` and `.db3` files on every OS (the open-request path from WP 1.8).

## Cutting a release

The version comes from the tag; `apps/desktop/package.json` stays at `0.0.0`.

### Stable

1. Make sure `main` is green locally (`pnpm test`, `pnpm lint`, `pnpm typecheck`) and holds everything you want to ship.
2. Tag and push: `git tag v1.2.0 && git push origin v1.2.0`.
3. The workflow builds macOS, Windows and Linux in parallel, writes `SHA256SUMS.txt` and creates a **draft** GitHub Release whose notes group the PR titles since the previous tag (Features, Fixes, Other changes); a stable release's notes start at the previous stable tag, so they include everything its betas shipped. The same titles refresh the What's new excerpt bundled into the app (`apps/desktop/build/whats-new.md`).
4. Download an installer or two from the draft, install, and smoke-test.
5. Edit the notes if you want, then **Publish release**. Installed apps on the stable channel see it at their next check (startup, then every 6 hours).
6. Publishing triggers the `manifests`, `winget` and `aur` jobs: they push the Homebrew cask, the Scoop manifest and the AUR package, and open a winget pull request. Each step is skipped when its token is missing.

### Beta

Tag `v1.2.0-beta.1` (then `-beta.2`, and so on). The draft is marked **prerelease**. Publish it the same way: only installs whose `updates.channel` setting is `beta` pick it up, and the package-manager jobs skip prereleases.

GitHub releases carry only `latest*.yml`: a beta install looks for `beta*.yml`, gets a 404 and reads `latest*.yml` from the newest release, prerelease or not. So beta installs move on to a stable release once it's newer than their beta. Keep `latest*.yml` in every release, betas included.

An install built from a beta tag still follows the `updates.channel` setting, which defaults to `stable`: switch it to `beta` before testing beta-to-beta updates.

## Secrets and variables

Set them under _Settings → Secrets and variables → Actions_. Every one is optional: without them the workflow still builds and uploads unsigned installers (forks get exactly that).

| Name                                                        | Kind     | What it's for                                                                                             |
| ----------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------- |
| `MAC_CSC_LINK`                                              | secret   | Developer ID Application certificate, `.p12` as base64. Signs the macOS app.                              |
| `MAC_CSC_KEY_PASSWORD`                                      | secret   | Password of that `.p12`.                                                                                  |
| `APPLE_API_KEY_P8`                                          | secret   | App Store Connect API key (`.p8` file contents), for `notarytool`. Notarizes and staples.                 |
| `APPLE_API_KEY_ID`                                          | secret   | That key's ID.                                                                                            |
| `APPLE_API_ISSUER`                                          | secret   | The issuer ID of your App Store Connect team.                                                             |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | secret   | Entra ID app registration allowed to sign with Azure Trusted Signing.                                     |
| `AZURE_SIGNING_ENDPOINT`                                    | variable | Trusted Signing account endpoint, e.g. `https://weu.codesigning.azure.net`.                               |
| `AZURE_SIGNING_ACCOUNT`                                     | variable | Trusted Signing account name.                                                                             |
| `AZURE_SIGNING_PROFILE`                                     | variable | Certificate profile name.                                                                                 |
| `WIN_PUBLISHER_NAME`                                        | variable | The certificate's subject CN. electron-updater checks each Windows update against it.                     |
| `HOMEBREW_TAP_TOKEN`                                        | secret   | Fine-grained token with contents write access to the tap repository.                                      |
| `HOMEBREW_TAP_REPO`                                         | variable | The tap, `owner/homebrew-tap` (casks go in `Casks/`).                                                     |
| `SCOOP_BUCKET_TOKEN`                                        | secret   | Token with contents write access to the Scoop bucket repository.                                          |
| `SCOOP_BUCKET_REPO`                                         | variable | The bucket, `owner/scoop-bucket` (manifests go in `bucket/`).                                             |
| `WINGET_TOKEN`                                              | secret   | Classic token with `public_repo`, used by `wingetcreate` to fork `microsoft/winget-pkgs` and open the PR. |
| `AUR_SSH_PRIVATE_KEY`                                       | secret   | Private half of the SSH key on the AUR account that maintains the package. Pushes the AUR package.        |
| `AUR_PACKAGE`                                               | variable | The AUR package name. The `aur` job is skipped until both this and the key are set.                       |

Signing turns on per platform when its full set is present: macOS signs with `MAC_CSC_LINK` and notarizes when the three `APPLE_API_*` values are also there; Windows signs when every Azure value is there. Anything less builds unsigned rather than failing.

The update feed's owner and repository come from the repository the workflow runs in (`SUITE_RELEASE_OWNER` / `SUITE_RELEASE_REPO`). Local builds fall back to the root `package.json` `repository` field, then the brand website.

Update signatures and checksums are always verified: the config never sets `verifyUpdateCodeSignature: false`, and electron-updater checks every download's SHA-512.

## Rolling back

- **A draft is wrong:** delete the draft and the tag (`git push --delete origin v1.2.0`), fix, tag again.
- **A published release is bad:** in the release, either delete it or edit it back to a draft. Installed apps only see published releases, so new checks stop offering it at once. Apps that already updated stay on it: electron-updater never downgrades on its own.
- **Re-point the channel:** publish a higher patch (`v1.2.1`) built from the last good commit (revert on `main`, then tag). That's how everyone, including those already on the bad version, gets back to good code.
- **Package managers:** the next stable release overwrites the cask and Scoop manifest. To pull a version sooner, revert the commit in the tap and bucket; for winget, comment on or close the open PR.
- **AUR:** fix a broken PKGBUILD by pushing it by hand (below) with `pkgrel` raised to `2`. A bad app version needs the next patch release: pushing an older `pkgver` moves nobody back, because AUR helpers only offer newer versions.

## Testing updates locally

Auto-update never runs in development, test builds (`SUITE_TEST=1`) or unpackaged runs. To watch it work, build two versions that point at a local update server instead of GitHub (`SUITE_UPDATE_URL` switches the feed to electron-updater's `generic` provider):

```bash
cd apps/desktop
pnpm exec electron-vite build
for v in 0.0.1 0.0.2; do
  SUITE_UPDATE_URL=http://localhost:8765 pnpm exec electron-builder --config electron-builder.config.mjs \
    --publish never --mac zip --arm64 -c.extraMetadata.version=$v -c.directories.output=/tmp/upd/v$v
done

# Serve the newer version's files and update feed (latest-mac.yml).
(cd /tmp/upd/v0.0.2 && python3 -m http.server 8765) &

# Start the older one with throwaway data and debug logging.
SUITE_DATA_DIR=/tmp/upd/data SUITE_LOG_LEVEL=debug /tmp/upd/v0.0.1/mac-arm64/*.app/Contents/MacOS/*
```

About 10 seconds after start, `/tmp/upd/data/logs/main.log` shows `Checking for update`, `Found version 0.0.2` and the download. Then a **Restart to update** notification appears; click it and choose **Restart now**. The app restarts as 0.0.2 and shows **What's new** once.

On Windows use `--win nsis --x64` and run the installed 0.0.1; on Linux use `--linux AppImage --x64` and run the AppImage (the feeds are `latest.yml` and `latest-linux.yml`). A `.deb` or `.rpm` install only shows a notification that opens the release page.

macOS only installs updates into a **signed** app (Squirrel.Mac checks that both versions carry the same Developer ID signature). An unsigned build therefore only notifies, like a deb install; run this walkthrough with `CSC_LINK` and `CSC_KEY_PASSWORD` set to see the restart and install. Without them you can still check the startup check, the feed and the notification.

What was verified for WP 3.4 on an arm64 Mac with an unsigned build: the check about 10 s after startup, finding 0.0.2 on the local server, the download with its SHA-512 check, Squirrel.Mac refusing the unsigned bundle (which is why unsigned macOS builds now only notify), the notify-only path, and the What's new bookkeeping when 0.0.2 first ran.

## Package-manager setup (once)

- **Homebrew:** create a public `homebrew-tap` repository with a `Casks/` folder, and set `HOMEBREW_TAP_REPO` and `HOMEBREW_TAP_TOKEN`. Users install with `brew install --cask <owner>/tap/<exe>`. Check a rendered cask with `brew style` and `brew audit --cask --strict` inside the tap.
- **Scoop:** create a public bucket repository with a `bucket/` folder, and set `SCOOP_BUCKET_REPO` and `SCOOP_BUCKET_TOKEN`. Users run `scoop bucket add <name> https://github.com/<bucket repo>` then `scoop install <exe>`. The manifest's `checkver` and `autoupdate` also let Scoop's own tooling find new versions.
- **winget:** the first submission goes through Microsoft's review like any other; `WINGET_TOKEN` lets the workflow open each version's PR. Validate a rendered manifest with `winget validate --manifest <dir>` on Windows.
- **AUR:** create an AUR account, add the public half of a new SSH key to it, and set `AUR_SSH_PRIVATE_KEY`. Choose the package name only once the product name is final: the AUR's `<exe>` and `<exe>-bin` belong to an unrelated project today, which also installs `/usr/bin/<exe>`. Then set `AUR_PACKAGE` and make the first push by hand (below); the job takes over from the next stable release. The repository must be public, because makepkg downloads the `.deb` files from the release without a token. Users install with an AUR helper (`yay -S <package>`), or with `git clone https://aur.archlinux.org/<package>.git`, then `makepkg -si` in the clone. `packaging/aur/README.md` lists what still needs checking on Arch.

To render the manifests by hand for a published release:

```bash
gh release download v1.2.0 --pattern SHA256SUMS.txt --dir /tmp
node packaging/render.mjs --version v1.2.0 --sums /tmp/SHA256SUMS.txt --out /tmp/manifests
```

To push the AUR package by hand, render it with the package name, then do what the `aur` job does. `srcinfo.sh` needs Docker: it checks the sources, writes `.SRCINFO` and runs `namcap` in a pinned Arch container.

```bash
node packaging/render.mjs --version v1.2.0 --sums /tmp/SHA256SUMS.txt --out /tmp/manifests --aur-package <package>
git clone ssh://aur@aur.archlinux.org/<package>.git /tmp/aur
cp /tmp/manifests/aur/PKGBUILD /tmp/manifests/aur/LICENSE /tmp/aur/
packaging/aur/srcinfo.sh /tmp/aur
cd /tmp/aur && git add PKGBUILD LICENSE .SRCINFO && git commit -m "Update to 1.2.0" && git push origin HEAD:master
```

## Building installers locally

`pnpm package` builds this OS's installers, unsigned unless the signing variables above are set in your shell, into `apps/desktop/dist`. `pnpm package:mac`, `package:win` and `package:linux` pick one OS. Icons and the DMG background are generated from `apps/desktop/build/icon.svg` by `pnpm --filter @suite/desktop icons`; commit the output (a test fails while it's stale).
