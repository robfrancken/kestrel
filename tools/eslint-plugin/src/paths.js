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

/**
 * The workspace package a file belongs to: its folder under packages/, `desktop` for apps/desktop, or null for
 * anything else. It is also the package's subpath-import prefix, `#<name>/`.
 * @param {Element} element
 * @returns {string | null}
 */
export function packageName(element) {
  if (element.kind === 'desktop') return 'desktop';
  return element.kind === 'package' ? element.name : null;
}

/**
 * The repository folder of the package that packageName() calls `name`.
 * @param {string} name
 */
export function packageDir(name) {
  return name === 'desktop' ? 'apps/desktop' : `packages/${name}`;
}

/**
 * What a `#<name>/…` subpath import stands for: the package whose prefix it uses and the repository path it maps to
 * (`#<name>/*` → `<packageDir>/src/*`), or null for any other specifier. `..` segments are resolved, so the path is
 * where the import really lands.
 * @param {string} source
 * @returns {{ name: string, path: string } | null}
 */
export function resolveAlias(source) {
  const match = /^#([^/]+)(?:\/(.*))?$/.exec(source);
  if (!match?.[1]) return null;
  return { name: match[1], path: path.posix.join(packageDir(match[1]), 'src', match[2] ?? '') };
}

/**
 * The `#<name>/…` specifier for a relative import that climbs two or more folders to a file in the importing
 * package's src/, or null when it stays relative: it climbs at most one folder, or its target is outside that src/.
 * The specifier keeps its extension, if it has one; an import of the src/ folder itself becomes `#<name>/index`.
 * @param {string} root repository root
 * @param {string} file the importing file
 * @param {string} source the import specifier
 * @param {path.PlatformPath} [pathImpl] injectable so Windows paths can be tested on any OS
 * @returns {{ name: string, alias: string } | null}
 */
export function deepRelativeAlias(root, file, source, pathImpl = path) {
  if (!source.startsWith('../../')) return null;
  const own = toRepoRelative(root, file, pathImpl);
  const name = own === null ? null : packageName(classify(own));
  if (name === null) return null;
  const target = toRepoRelative(root, pathImpl.resolve(pathImpl.dirname(file), source), pathImpl);
  const srcDir = `${packageDir(name)}/src`;
  if (target === srcDir) return { name, alias: `#${name}/index` };
  if (target === null || !target.startsWith(`${srcDir}/`)) return null;
  return { name, alias: `#${name}/${target.slice(srcDir.length + 1)}` };
}
