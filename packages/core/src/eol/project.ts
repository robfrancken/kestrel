import type { MonitorEolProduct } from '@suite/contracts';
import { z } from 'zod';

import { readFileInside } from '#core/util/inside-root';
import type { InstalledProduct } from './read';
import { compareVersions, EOL_VERSION } from './releases';

// A local Project's runtimes, for end of life (monitor applet design §4.7, MON-25): the PHP and Node it asks for, read
// from its own files at the top of its folder, each only where it resolves inside the folder and at most 1 MiB:
// `.tool-versions` (asdf's and mise's pins) first, then `.nvmrc` for Node, then the constraints, composer.json's
// `require.php` and package.json's `engines.node`. A constraint names the oldest release it still allows (`^8.2` is
// 8.2, `>=18 <23` is 18, `^7.4 || ^8.0` is 7.4): the one whose end of life matters first. Nothing is run, nothing
// leaves the computer, and `.env`, `.npmrc` and `auth.json` are never read.

const FILE_MAX_BYTES = 1024 * 1024;

/** A runtime the Project asks for: `exact` for a pinned patch (8.3.14), which alone can be behind the latest one. */
export interface ProjectRuntime extends InstalledProduct {
  exact: boolean;
}

/** Node's LTS codenames, as `.nvmrc` writes them (`lts/iron`), and their major versions. */
const NODE_LTS: Readonly<Record<string, string>> = {
  argon: '4',
  boron: '6',
  carbon: '8',
  dubnium: '10',
  erbium: '12',
  fermium: '14',
  gallium: '16',
  hydrogen: '18',
  iron: '20',
  jod: '22',
  krypton: '24',
};

/** `.tool-versions`' tool names, by product. */
const TOOLS: Readonly<Record<string, MonitorEolProduct>> = { php: 'php', nodejs: 'nodejs', node: 'nodejs' };

const LEADING_VERSION = /^\d{1,6}(?:\.\d{1,6}){0,3}/;

/** The dotted version a pin or a bound starts with (`v20.11.1` → 20.11.1, `8.3.*` → 8.3), or null. */
function versionOf(text: string): string | null {
  const found = LEADING_VERSION.exec(text.replace(/^[vV](?=\d)/, ''))?.[0] ?? null;
  return found !== null && EOL_VERSION.test(found) ? found : null;
}

/**
 * The oldest version a Composer or npm constraint allows: within an alternative (`||`, or Composer's `|`), its highest
 * lower bound; across alternatives, the lowest. Null when an alternative has no lower bound (`*`, `<9`), so any old
 * release would do and nothing can be said.
 */
export function floorOf(constraint: string): string | null {
  const alternatives = constraint.split(/\|\|?/);
  let floor: string | null = null;
  for (const alternative of alternatives) {
    // A hyphen range (`8.1 - 8.3`) starts at its first version; a stability flag (`@dev`) says nothing of the version.
    const comparators = alternative
      .replace(/@\w+/g, '')
      .split(' - ')[0]!
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean);
    let lower: string | null = null;
    for (const comparator of comparators) {
      if (comparator.startsWith('<') || comparator.startsWith('!')) continue;
      const version = versionOf(comparator.replace(/^(?:\^|~|>=|>|==|=)/, ''));
      if (version !== null && (lower === null || compareVersions(version, lower) > 0)) lower = version;
    }
    if (lower === null) return null;
    if (floor === null || compareVersions(lower, floor) < 0) floor = lower;
  }
  return floor;
}

const Composer = z.looseObject({ require: z.record(z.string(), z.unknown()).optional() });
const PackageJson = z.looseObject({ engines: z.looseObject({ node: z.unknown().optional() }).optional() });

function json(text: string): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
  } catch {
    return null;
  }
}

/** `.tool-versions`' PHP and Node pins: `<tool> <version> [fallbacks]`, the first version that is one. */
export function toolVersions(text: string): Partial<Record<MonitorEolProduct, string>> {
  const pins: Partial<Record<MonitorEolProduct, string>> = {};
  for (const line of text.split('\n')) {
    const [tool, first] = line.replace(/#.*/, '').trim().split(/\s+/);
    const product = tool === undefined ? undefined : TOOLS[tool];
    const version = first === undefined ? null : versionOf(first);
    if (product !== undefined && version !== null && pins[product] === undefined) pins[product] = version;
  }
  return pins;
}

/** `.nvmrc`'s Node: a version (`20`, `v20.11.1`) or an LTS codename (`lts/iron`); null for `node`, `lts/*` and the like. */
export function nvmrc(text: string): string | null {
  const first = text.split('\n')[0]?.trim().toLowerCase() ?? '';
  const lts = /^lts\/([a-z]+)$/.exec(first)?.[1];
  if (lts === undefined) return versionOf(first);
  return Object.hasOwn(NODE_LTS, lts) ? (NODE_LTS[lts] ?? null) : null;
}

/** composer.json's `require.php` constraint, or null. */
export function composerPhp(text: string): string | null {
  const parsed = Composer.safeParse(json(text));
  const php = parsed.success ? parsed.data.require?.['php'] : undefined;
  return typeof php === 'string' ? php : null;
}

/** package.json's `engines.node` constraint, or null. */
export function enginesNode(text: string): string | null {
  const parsed = PackageJson.safeParse(json(text));
  const node = parsed.success ? parsed.data.engines?.node : undefined;
  return typeof node === 'string' ? node : null;
}

/** A pin with three parts or more names a patch. */
const isPatch = (version: string): boolean => version.split('.').length >= 3;

/** The PHP and Node the Project folder asks for, PHP first; none it doesn't name. */
export async function readProjectRuntimes(rootPath: string): Promise<ProjectRuntime[]> {
  const text = async (file: string): Promise<string | null> => {
    const read = await readFileInside(rootPath, file, FILE_MAX_BYTES);
    return read !== null && 'text' in read ? read.text : null;
  };
  const [tools, nvm, composer, pkg] = await Promise.all([
    text('.tool-versions'),
    text('.nvmrc'),
    text('composer.json'),
    text('package.json'),
  ]);
  const pins = tools === null ? {} : toolVersions(tools);
  const pinned = (product: MonitorEolProduct, version: string | null | undefined): ProjectRuntime | null =>
    version ? { product, version, origin: 'unknown', exact: isPatch(version) } : null;
  const ranged = (product: MonitorEolProduct, constraint: string | null): ProjectRuntime | null => {
    const floor = constraint === null ? null : floorOf(constraint);
    return floor === null ? null : { product, version: floor, origin: 'unknown', exact: false };
  };
  const php = pinned('php', pins.php) ?? ranged('php', composer === null ? null : composerPhp(composer));
  const node =
    pinned('nodejs', pins.nodejs) ??
    pinned('nodejs', nvm === null ? null : nvmrc(nvm)) ??
    ranged('nodejs', pkg === null ? null : enginesNode(pkg));
  return [php, node].filter((runtime): runtime is ProjectRuntime => runtime !== null);
}
