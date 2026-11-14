import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

import { isRecord } from '#core/importers/common';
import { splitLines } from '#core/util/lines';
import type { FoundPackage } from './types';

// Monitor applet design §4.6 steps 1 and 2 (WP 16.10): the front-end lockfiles, ecosystem `npm`. package-lock.json's
// v1 `dependencies` and v2/v3 `packages`; pnpm-lock.yaml v6 to v9, parsed with `yaml` (core schema, no custom tags,
// no aliases); yarn.lock v1's text and Berry's YAML. A package is public only when its lockfile says it came from
// npm's registry: a `resolved` URL on registry.npmjs.org or registry.yarnpkg.com, a pnpm entry without a `tarball`, a
// Berry `npm:` resolution. Workspace and linked packages are the project's own and aren't listed. yarn's lockfiles
// don't say which packages are dev ones.

const REGISTRIES = ['https://registry.npmjs.org/', 'https://registry.yarnpkg.com/'];
const fromRegistry = (resolved: unknown): boolean =>
  typeof resolved === 'string' && REGISTRIES.some((registry) => resolved.startsWith(registry));
/** Nested v1 dependencies deeper than this are left out. */
const DEPTH_MAX = 64;
/** A Berry resolution longer than this names no package the inventory could keep, and is skipped unread. */
const RESOLUTION_MAX = 1024;

const npm = (name: string, version: string, dev: boolean, privateSource: boolean): FoundPackage => ({
  ecosystem: 'npm',
  name,
  version,
  dev,
  privateSource,
});

/** `name@version` at its last `@` (a scope's leading one isn't it), or null. */
function nameAt(spec: string): { name: string; version: string } | null {
  const at = spec.lastIndexOf('@');
  return at <= 0 ? null : { name: spec.slice(0, at), version: spec.slice(at + 1) };
}

const flag = (value: unknown): boolean => value === true;

// ── package-lock.json ────────────────────────────────────────────────────────────────────────────────────────────────

const PackageLock = z.looseObject({
  lockfileVersion: z.number().int().min(1).max(3),
  packages: z.record(z.string(), z.unknown()).optional(),
  dependencies: z.record(z.string(), z.unknown()).optional(),
});

/** package-lock.json's packages, or null when it isn't one. */
export function parsePackageLock(json: unknown): FoundPackage[] | null {
  const parsed = PackageLock.safeParse(json);
  if (!parsed.success) return null;
  const { packages, dependencies } = parsed.data;
  if (packages) {
    const found: FoundPackage[] = [];
    for (const [path, entry] of Object.entries(packages)) {
      // "" is the project; a path outside node_modules is a workspace's own package.
      const at = path.lastIndexOf('node_modules/');
      if (at === -1 || !isRecord(entry) || flag(entry['link'])) continue;
      const name =
        typeof entry['name'] === 'string' ? entry['name'] : path.slice(at + 'node_modules/'.length);
      if (typeof entry['version'] !== 'string') continue;
      const dev = flag(entry['dev']) || flag(entry['devOptional']);
      found.push(npm(name, entry['version'], dev, !fromRegistry(entry['resolved'])));
    }
    return found;
  }
  if (!dependencies) return null;
  const found: FoundPackage[] = [];
  const walk = (tree: Record<string, unknown>, depth: number): void => {
    if (depth > DEPTH_MAX) return;
    for (const [key, entry] of Object.entries(tree)) {
      if (!isRecord(entry) || typeof entry['version'] !== 'string') continue;
      // An alias is `npm:<name>@<version>`.
      const alias = entry['version'].startsWith('npm:') ? nameAt(entry['version'].slice(4)) : null;
      found.push(
        npm(
          alias?.name ?? key,
          alias?.version ?? entry['version'],
          flag(entry['dev']),
          !fromRegistry(entry['resolved']),
        ),
      );
      if (isRecord(entry['dependencies'])) walk(entry['dependencies'], depth + 1);
    }
  };
  walk(dependencies, 0);
  return found;
}

// ── pnpm-lock.yaml ───────────────────────────────────────────────────────────────────────────────────────────────────

/** YAML as plain data: the core schema, no custom tags, no aliases, unique keys; undefined when it isn't YAML. */
export function plainYaml(text: string): unknown {
  try {
    return parseYaml(text, {
      schema: 'core',
      customTags: [],
      maxAliasCount: 0,
      merge: false,
      uniqueKeys: true,
      logLevel: 'silent',
    });
  } catch {
    return undefined;
  }
}

const Pnpm = z.looseObject({
  lockfileVersion: z.union([z.string(), z.number()]),
  importers: z.record(z.string(), z.unknown()).optional(),
  packages: z.record(z.string(), z.unknown()).optional(),
  snapshots: z.record(z.string(), z.unknown()).optional(),
});

/** A key without its peers' suffix: `react-dom@18.3.1(react@18.3.1)` is `react-dom@18.3.1`. */
const withoutPeers = (key: string): string => key.split('(')[0] ?? key;
/** The snapshot a dependency of `name` points to: `name@<ref>`, or the ref itself for an alias (`real@1.0.0`). */
const snapshotKey = (name: string, ref: string): string =>
  withoutPeers(ref).lastIndexOf('@') > 0 ? ref : `${name}@${ref}`;

/** The dependencies an importer or a snapshot lists, by kind, as snapshot keys (links to workspaces left out). */
function refs(entry: unknown, kinds: readonly string[]): string[] {
  if (!isRecord(entry)) return [];
  return kinds.flatMap((kind) => {
    const deps = entry[kind];
    if (!isRecord(deps)) return [];
    return Object.entries(deps).flatMap(([name, value]) => {
      // An importer's entry is `{ specifier, version }`; a snapshot's is the version.
      const ref = isRecord(value) ? value['version'] : value;
      return typeof ref === 'string' && !ref.startsWith('link:') ? [snapshotKey(name, ref)] : [];
    });
  });
}

/** v9's packages that only devDependencies reach: what the importers' dependencies don't, through the snapshots. */
function pnpmDev(lock: z.infer<typeof Pnpm>): (key: string) => boolean {
  const { importers = {}, snapshots } = lock;
  if (!snapshots) return () => false;
  const reached = new Set<string>();
  const queue = Object.values(importers).flatMap((importer) =>
    refs(importer, ['dependencies', 'optionalDependencies']),
  );
  while (queue.length > 0) {
    const key = queue.pop()!;
    if (reached.has(key)) continue;
    reached.add(key);
    const snapshot = Object.hasOwn(snapshots, key) ? snapshots[key] : undefined;
    // One at a time: a spread of a huge list would throw RangeError (security review).
    for (const ref of refs(snapshot, ['dependencies', 'optionalDependencies'])) queue.push(ref);
  }
  const prod = new Set([...reached].map(withoutPeers));
  return (key) => !prod.has(key);
}

/** pnpm-lock.yaml's packages (v6 to v9), or null when it isn't one. */
export function parsePnpmLock(text: string): FoundPackage[] | null {
  const parsed = Pnpm.safeParse(plainYaml(text));
  if (!parsed.success) return null;
  const major = Number.parseInt(String(parsed.data.lockfileVersion), 10);
  if (major !== 6 && major !== 9) return null;
  const dev = major === 9 ? pnpmDev(parsed.data) : null;
  const found: FoundPackage[] = [];
  for (const [rawKey, entry] of Object.entries(parsed.data.packages ?? {})) {
    if (!isRecord(entry)) continue;
    // v6 keys start with `/`; v9's don't. A tarball's or a git checkout's entry names itself.
    const key = withoutPeers(rawKey.startsWith('/') ? rawKey.slice(1) : rawKey);
    const spec = nameAt(key);
    const name = typeof entry['name'] === 'string' ? entry['name'] : spec?.name;
    const version = typeof entry['version'] === 'string' ? entry['version'] : spec?.version;
    if (name === undefined || version === undefined) continue;
    const resolution = isRecord(entry['resolution']) ? entry['resolution'] : {};
    // A tarball, a git checkout or a folder: not npm's registry.
    const elsewhere = 'tarball' in resolution || 'type' in resolution || 'directory' in resolution;
    found.push(npm(name, version, dev ? dev(key) : flag(entry['dev']), elsewhere));
  }
  return found;
}

// ── yarn.lock ────────────────────────────────────────────────────────────────────────────────────────────────────────

const unquote = (text: string): string => text.trim().replace(/^"(.*)"$/, '$1');

/** yarn.lock v1's text: a block per resolved package, its first spec naming it. */
function parseYarnV1(text: string): FoundPackage[] {
  const found: FoundPackage[] = [];
  let name: string | null = null;
  let version: string | null = null;
  let resolved: string | null = null;
  const flush = (): void => {
    if (name !== null && version !== null) found.push(npm(name, version, false, !fromRegistry(resolved)));
    name = version = resolved = null;
  };
  for (const line of splitLines(text)) {
    if (line.startsWith('#') || line.trim() === '') continue;
    if (!/^\s/.test(line)) {
      flush();
      // `"@babel/core@^7.0.0", "@babel/core@^7.1.0":`, or an alias `"wrap-ansi-cjs@npm:wrap-ansi@^7.0.0":`: a name
      // ends at its first `@` after a scope's.
      const spec = unquote(line.replace(/:\s*$/, '').split(', ')[0] ?? '');
      const at = spec.indexOf('@', 1);
      const range = at === -1 ? '' : spec.slice(at + 1);
      const alias = range.startsWith('npm:') ? range.slice(4) : null;
      const aliasAt = alias?.indexOf('@', 1) ?? -1;
      name = alias !== null && aliasAt > 0 ? alias.slice(0, aliasAt) : at > 0 ? spec.slice(0, at) : null;
      continue;
    }
    const field = /^\s{2}(version|resolved)\s+(.+)$/.exec(line);
    if (field?.[1] === 'version') version = unquote(field[2] ?? '');
    if (field?.[1] === 'resolved') resolved = unquote(field[2] ?? '');
  }
  flush();
  return found;
}

/** A Berry resolution's version from npm: `npm:4.17.21`, or a patch of one (`patch:resolve@npm%3A1.22.8#…`). */
function berryNpmVersion(ref: string): string | null {
  if (ref.startsWith('npm:')) return ref.slice(4);
  const patched = /^patch:.+?@npm%3A([^#]+)#/.exec(ref);
  return patched?.[1] ? decodeURIComponent(patched[1]) : null;
}

/** Berry's yarn.lock: each entry's `resolution`, `name@protocol:…`; a workspace is the project's own. */
function parseYarnBerry(text: string): FoundPackage[] | null {
  const lock = plainYaml(text);
  if (!isRecord(lock)) return null;
  const found: FoundPackage[] = [];
  for (const [key, entry] of Object.entries(lock)) {
    if (key === '__metadata' || !isRecord(entry) || typeof entry['resolution'] !== 'string') continue;
    const resolution = entry['resolution'];
    if (resolution.length > RESOLUTION_MAX) continue;
    const at = resolution.indexOf('@', 1);
    if (at === -1) continue;
    const name = resolution.slice(0, at);
    const ref = resolution.slice(at + 1);
    if (ref.startsWith('workspace:')) continue;
    const fromNpm = berryNpmVersion(ref);
    const version = fromNpm ?? (typeof entry['version'] === 'string' ? entry['version'] : null);
    if (version !== null) found.push(npm(name, version, false, fromNpm === null));
  }
  return found;
}

/** yarn.lock's packages, v1 or Berry, or null when it isn't one. */
export function parseYarnLock(text: string): FoundPackage[] | null {
  if (/^__metadata:/m.test(text)) return parseYarnBerry(text);
  return /^# yarn lockfile v1/m.test(text) ? parseYarnV1(text) : null;
}
