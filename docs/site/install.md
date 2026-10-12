# Install {brand}

::: info No release yet
{brand} is in early development and has no release yet. The installers and package managers below are planned. Until the first release, you can [build it from source](./contributing/setup.md).
:::

{brand} is one app for macOS, Windows and Linux, with every feature on every platform. It's free, and there's no account to create.

## What you need

| System  | Versions                                                                                                     | Processors                            |
| ------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| macOS   | The versions supported by the current Electron release                                                       | Apple silicon (arm64) and Intel (x64) |
| Windows | 10 and 11                                                                                                    | x64 and arm64                         |
| Linux   | Ubuntu 22.04 or later, Debian 12 or later, Fedora 40 or later, and other glibc distributions of the same age | x64 and arm64                         |

{brand} works with PostgreSQL 14 to 18, MySQL 8.0, 8.4 and 9.x, MariaDB 10.11, 11.4 and 11.8, and SQLite files.

## macOS

| How                                        | Status      |
| ------------------------------------------ | ----------- |
| Disk image (`.dmg`) from the releases page | Coming soon |
| Homebrew cask                              | Coming soon |

With the disk image, open it and drag {brand} to your **Applications** folder. Releases will be signed and notarised by Apple, so macOS opens them without a warning.

## Windows

| How                                       | Status      |
| ----------------------------------------- | ----------- |
| Installer (`.exe`) from the releases page | Coming soon |
| winget                                    | Coming soon |
| Scoop                                     | Coming soon |

The installer installs {brand} for your user only and doesn't need administrator rights. You can choose the folder.

## Linux

| How                                     | Status      |
| --------------------------------------- | ----------- |
| AppImage                                | Coming soon |
| `.deb` package (Debian, Ubuntu)         | Coming soon |
| `.rpm` package (Fedora, RHEL, openSUSE) | Coming soon |

To run the AppImage, make it executable and start it:

```sh
chmod +x ./<file>.AppImage
./<file>.AppImage
```

If it closes straight away on Ubuntu 24.04 or later, see [Troubleshooting](./troubleshooting.md#the-app-closes-at-once-on-ubuntu-24-04-or-later).

Saved passwords are encrypted with your desktop's keyring, such as GNOME Keyring or KWallet. If there's none, {brand} warns you and asks for passwords each time instead. See [secret storage on Linux](./troubleshooting.md#secret-storage-on-linux).

## Updates

{brand} checks GitHub for a new version when it starts, and installs it when you agree. Downloads are checked against their signature before they install. Updates install themselves from the macOS disk image, the Windows installer and the Linux AppImage. If you installed with a package manager, update with it instead.

In **Settings → General**:

- **Check for updates** turns the check off. {brand} then never contacts GitHub.
- **Update channel** picks **Stable** or **Beta**. Beta gets new features earlier, with more risk of bugs.

## Uninstall

Remove the app the usual way for your system. Your connections, history and settings stay in {brand}'s data folder, in case you reinstall; the [FAQ](./faq.md#where-is-my-data-stored) says where it is, so you can delete it too.

## Next

[Getting started](./getting-started.md) walks you through your first connection.
