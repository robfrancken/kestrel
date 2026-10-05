import path from 'node:path';

/**
 * Where a file sits in the repository, for boundary checks. `applet` is set for files under `src/applets/<id>/`
 * in the packages that hold applet folders (spec 01 §3.3).
 * @typedef {{ kind: 'package', name: string, area: string, applet?: string } | { kind: 'desktop' } | { kind: 'other' }} Element
 */

/** Packages with `src/applets/<id>/` folders (spec 01 §3.3). */
const APPLET_PACKAGES = new Set(['app', 'core', 'contracts', 'mock-core']);

/**
 * Path of `file` relative to `root` with forward slashes, or null when `file` is outside `root`.
 * @param {string} root
 * @param {string} file
 * @param {path.PlatformPath} [pathImpl] injectable so Windows paths can be tested on any OS
 * @returns {string | null}
 */
export function toRepoRelative(root, file, pathImpl = path) {
  const relative = pathImpl.relative(pathImpl.resolve(root), pathImpl.resolve(file));
  if (relative === '' || relative.startsWith('..') || pathImpl.isAbsolute(relative)) return null;
  return relative.split(pathImpl.sep).join('/');
}

/**
 * @param {string} relativePath repository-relative path with forward slashes
 * @returns {Element}
 */
export function classify(relativePath) {
  const parts = relativePath.split('/');
  if (parts[0] === 'apps' && parts[1] === 'desktop') return { kind: 'desktop' };
  if (parts[0] !== 'packages' || !parts[1]) return { kind: 'other' };
  const name = parts[1];
  const applet = parts[4];
  if (APPLET_PACKAGES.has(name) && parts[2] === 'src' && parts[3] === 'applets' && applet && parts[5]) {
    let appletArea = 'package';
    if (name === 'app') {
      appletArea =
        parts[5] === 'features' && parts[6] && parts[7]
          ? `feature:${applet}/${parts[6]}`
          : `applet:${applet}`;
    }
    return { kind: 'package', name, area: appletArea, applet };
  }
  let area = 'package';
  if (name === 'ui-kit' && parts[2] === 'src' && (parts[3] === 'ui' || parts[3] === 'common')) {
    area = parts[3];
  } else if (name === 'app' && parts[2] === 'src') {
    area = parts[3] === 'features' && parts[4] && parts[5] ? `feature:${parts[4]}` : 'shell';
  }
  return { kind: 'package', name, area };
}

/**
 * Test files may use test tooling and Node built-ins even in browser-safe packages.
 * @param {string} relativePath
 */
export function isTestFile(relativePath) {
  return (
    /(^|\/)(test|tests|__tests__)\//.test(relativePath) ||
    /\.(test|spec|e2e)\.[cm]?[jt]sx?$/.test(relativePath)
  );
}
