import { z } from 'zod';

import type { FoundPackage } from './types';

// Monitor applet design §4.6 steps 1 and 2 (WP 16.10): Composer's packages, ecosystem `Packagist`. installed.json
// (Composer 2's `{ packages, dev-package-names }`, or Composer 1's list) marks dev packages by name; composer.lock has
// `packages` and `packages-dev`. A package is public only when its `notification-url` is Packagist's: one from a
// private Packagist, Satis, a VCS or a path repository is private.

const PACKAGIST_NOTIFY = 'https://packagist.org/downloads/';

const Package = z.looseObject({
  name: z.string(),
  version: z.string(),
  'notification-url': z.string().optional(),
});
type ComposerPackage = z.infer<typeof Package>;
const Packages = z.array(z.unknown());

const Installed = z.union([
  z.looseObject({ packages: Packages, 'dev-package-names': z.array(z.string()).optional() }),
  Packages,
]);
const Lock = z.looseObject({ packages: Packages, 'packages-dev': Packages.nullable().optional() });

/** OSV's Packagist versions carry no `v` (`v11.30.0` is `11.30.0`). */
export const withoutV = (version: string): string => (/^[vV]\d/.test(version) ? version.slice(1) : version);

function found(raw: readonly unknown[], dev: (pkg: ComposerPackage) => boolean): FoundPackage[] {
  return raw.flatMap((entry) => {
    const pkg = Package.safeParse(entry);
    if (!pkg.success) return [];
    return [
      {
        ecosystem: 'Packagist',
        name: pkg.data.name.toLowerCase(),
        version: withoutV(pkg.data.version),
        dev: dev(pkg.data),
        privateSource: pkg.data['notification-url'] !== PACKAGIST_NOTIFY,
      },
    ];
  });
}

/** vendor/composer/installed.json's packages, or null when it isn't one. */
export function parseComposerInstalled(json: unknown): FoundPackage[] | null {
  const parsed = Installed.safeParse(json);
  if (!parsed.success) return null;
  if (Array.isArray(parsed.data)) return found(parsed.data, () => false);
  const devNames = new Set(parsed.data['dev-package-names'] ?? []);
  return found(parsed.data.packages, (pkg) => devNames.has(pkg.name));
}

/** composer.lock's packages, `packages-dev` marked dev, or null when it isn't one. */
export function parseComposerLock(json: unknown): FoundPackage[] | null {
  const parsed = Lock.safeParse(json);
  if (!parsed.success) return null;
  return [
    ...found(parsed.data.packages, () => false),
    ...found(parsed.data['packages-dev'] ?? [], () => true),
  ];
}
