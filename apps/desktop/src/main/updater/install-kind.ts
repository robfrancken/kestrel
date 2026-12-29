import path from 'node:path';

// How this install gets updates (WP 3.4 item 4, WP 5.21). Windows (NSIS), an AppImage and a signed macOS app update
// themselves. A deb or rpm install belongs to the system package manager, and Squirrel.Mac refuses to install
// into a macOS app without a Developer ID (unsigned or signed ad hoc), so those are only told that a new version
// exists, with a link to the release. A Flatpak
// and an AUR install are updated by Flatpak and pacman, so the app never checks for them (principle 2: no traffic it
// doesn't need).

export type InstallKind = 'self-update' | 'notify-only' | 'flatpak' | 'pacman';

/** The resource electron-builder.config.mjs adds to a macOS build it signed ad hoc, for want of a Developer ID. */
export const MAC_AD_HOC_MARKER = 'mac-ad-hoc';

/** False for the installs a package manager updates: the app never checks, and never loads electron-updater. */
export const checksForUpdates = (kind: InstallKind): boolean =>
  kind === 'self-update' || kind === 'notify-only';

export function detectInstallKind(options: {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  /** True when the running .app bundle carries a Developer ID signature with sealed resources (not ad hoc). */
  macBundleSigned(): boolean;
  /** True when `file` exists and is a regular file. */
  isFile(file: string): boolean;
  /** The file's text, or null when it is missing or can't be read. */
  readText(file: string): string | null;
  resourcesPath: string;
}): InstallKind {
  if (options.platform === 'darwin') return options.macBundleSigned() ? 'self-update' : 'notify-only';
  if (options.platform !== 'linux') return 'self-update';
  // Flatpak puts this file at the sandbox's root. It comes first: an AppImage run inside a Flatpak is still a Flatpak.
  if (options.isFile('/.flatpak-info')) return 'flatpak';
  // electron-builder writes the package type (deb, rpm…) into resources/package-type; the AUR package writes pacman.
  if (options.readText(path.join(options.resourcesPath, 'package-type'))?.trim() === 'pacman')
    return 'pacman';
  // The AppImage runtime sets APPIMAGE to the image's path; electron-updater replaces that file.
  // deb, rpm or anything else (an unpacked tarball): never replace files a package manager owns.
  return options.env['APPIMAGE'] ? 'self-update' : 'notify-only';
}

/**
 * The release page for a version: the GitHub repository electron-builder wrote into `app-update.yml`, or the
 * product website when there is none.
 */
export function releasePageUrl(appUpdateYml: string | null, website: string): (version: string) => string {
  const field = (name: string): string | undefined =>
    appUpdateYml?.match(new RegExp(`^${name}:\\s*['"]?([\\w.-]+)['"]?\\s*$`, 'm'))?.[1];
  const owner = field('owner');
  const repo = field('repo');
  if (field('provider') !== 'github' || !owner || !repo) return () => website;
  return (version) => `https://github.com/${owner}/${repo}/releases/tag/v${version}`;
}
