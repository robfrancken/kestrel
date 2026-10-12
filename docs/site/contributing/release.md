# Releases

::: warning Not written yet
The release process (installers, signing, update channels and package managers) is being set up. Its full description will live in `docs/release.md` in the repository. Until it lands there, this page gives the outline.
:::

## The outline

- **Versions** follow [Semantic Versioning](https://semver.org/). Each release has a `vX.Y.Z` tag and an entry in `CHANGELOG.md`.
- **Channels.** The app checks for updates on the **stable** channel by default. You can switch to **beta** in Settings to get release candidates early.
- **Installers** are built for macOS, Windows and Linux, signed where the platform supports it, and published as a GitHub release. The [install page](../install.md) lists the package managers.
- **Updates** are verified with signatures and checksums before they install.
- **Before 1.0**, a beta runs for at least a week or two with no open blocker issues.
