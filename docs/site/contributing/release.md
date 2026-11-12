# Releases

A release is a `vX.Y.Z` tag. The release workflow (`.github/workflows/release.yml`) builds the installers from it, and the maintainer publishes them as a GitHub release. The full process, with every secret and the commands, is in [`docs/release.md`](https://github.com/robfrancken/kestrel/blob/main/docs/release.md) in the repository. This page is the outline.

## Versions and channels

- **Versions** follow [Semantic Versioning](https://semver.org/). The version comes from the tag; `apps/desktop/package.json` stays at `0.0.0`.
- **Stable** releases are tagged `v1.2.0`. Installed apps on the stable channel see one at their next check: at startup, then every 6 hours.
- **Betas** are tagged `v1.2.0-beta.1`, then `-beta.2`, and are marked as prereleases. Only installs whose **Update channel** is **Beta** (see [Settings](../guide/settings.md)) pick them up, and they move on to the stable release once it's newer.

## What a release contains

| OS      | Files                                      | Updates itself                        |
| ------- | ------------------------------------------ | ------------------------------------- |
| macOS   | DMG and ZIP, arm64 and x64                 | Yes, signed builds only               |
| Windows | One NSIS installer for x64 and arm64       | Yes                                   |
| Linux   | AppImage, `.deb` and `.rpm`, x64 and arm64 | AppImage yes; deb and rpm notify only |

Every release also carries `SHA256SUMS.txt` and the update feeds. Updates are checked against their signature and checksum before they install. Installs from the AUR and Flathub never update themselves: their package manager does.

## Cutting a release

1. Check that `main` holds everything to ship, and that its checks pass.
2. Push the tag. The workflow builds macOS, Windows and Linux in parallel and creates a **draft** GitHub release, with notes grouped from the pull request titles since the previous tag.
3. Install from the draft and try it.
4. Publish the release. Publishing a stable release also updates the Homebrew cask, the Scoop manifest and the AUR package, and opens a winget pull request.

Signing and the package managers need secrets set in the repository. Without them the workflow still builds unsigned installers, which is what a fork gets.

## Rolling back

Installed apps never go back a version on their own. To pull a bad release, delete it or turn it back into a draft, so new checks stop offering it, then publish a higher patch built from the last good commit: that moves everyone, including those already on the bad version, back to good code.

## Building installers yourself

`pnpm package` builds this computer's installers, unsigned, into `apps/desktop/dist`. To watch auto-update work against a local update server, follow "Testing updates locally" in `docs/release.md`.
