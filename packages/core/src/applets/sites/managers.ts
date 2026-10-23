import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

import type { SiteDetection } from '@suite/contracts';

import { parseEnv } from '#core/projects/detect';
import { exists } from './detect';
import { DDEV_FILE } from './recipe/import/ddev';
import { isSailProject, readCompose } from './recipe/import/sail';
import { isMapping, readJson, readSource, readYaml } from './recipe/import/source';

// Local sites design §10.3 and plan §3.1.5 (WP 13.8): the other tools on the machine that also serve a site's folder,
// shown in the site view ("Also served by Lerd at https://shop.test"). {brand} never starts, stops or edits them (D10).
// Their files are read like recipe import's (no link followed, at most 1 MB, never run), only to match the folder: what
// they hold about other sites is neither kept, sent nor logged. A URL is kept only when it is http or https with a DNS
// name, so the site view can open it through isAllowedExternalUrl.

type Manager = SiteDetection['managers'][number];

/** How many entries of another tool's lists are looked at. */
const MAX_ENTRIES = 1024;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** `scheme://host[:port]` when the host is a DNS name; null else. */
export function siteUrl(scheme: 'http' | 'https', host: string, port?: number): string | null {
  const name = host.toLowerCase();
  if (name.length > 253 || !name.split('.').every((label) => LABEL.test(label))) return null;
  try {
    return new URL(`${scheme}://${name}${port === undefined ? '' : `:${port}`}`).origin;
  } catch {
    return null;
  }
}

/** Whether a path another tool names is the site folder, or its parent, once links are followed. */
interface Match {
  folder: (candidate: unknown) => Promise<boolean>;
  parent: (candidate: unknown) => Promise<boolean>;
  name: string;
}

async function matcher(root: string, platform: NodeJS.Platform): Promise<Match | null> {
  let real: string;
  try {
    real = await realpath(root);
  } catch {
    return null;
  }
  // macOS and Windows fold case by default, so a tool may have the folder in another case.
  const fold = (value: string) =>
    platform === 'darwin' || platform === 'win32' ? value.toLowerCase() : value;
  const resolved = async (candidate: unknown): Promise<string | null> => {
    if (typeof candidate !== 'string' || !path.isAbsolute(candidate)) return null;
    return fold(await realpath(candidate).catch(() => path.resolve(candidate)));
  };
  const given = path.resolve(root);
  const folders = new Set([fold(real), fold(given)]);
  const parents = new Set([fold(path.dirname(real)), fold(path.dirname(given))]);
  return {
    folder: async (candidate) => folders.has((await resolved(candidate)) ?? ''),
    parent: async (candidate) => parents.has((await resolved(candidate)) ?? ''),
    name: path.basename(real),
  };
}

/** The link in Valet's (or Herd's) `Sites` folder that points at the site folder: its name is the site's. */
async function linkedName(sites: string, match: Match): Promise<string | null> {
  let names: string[];
  try {
    names = (await readdir(sites)).slice(0, MAX_ENTRIES);
  } catch {
    return null;
  }
  for (const name of names) {
    const link = path.join(sites, name);
    if ((await lstat(link).catch(() => null))?.isSymbolicLink() && (await match.folder(link))) return name;
  }
  return null;
}

/** Valet, or Herd (which keeps Valet's layout): a parked folder's child or a linked folder, at `<name>.<tld>`. */
async function valetSite(tool: 'valet' | 'herd', dir: string, match: Match): Promise<Manager | null> {
  const config = await readJson(path.join(dir, 'config.json'));
  if (config.state !== 'ok') return null;
  const { tld, paths } = config.value;
  let name: string | null = null;
  for (const parked of Array.isArray(paths) ? paths.slice(0, MAX_ENTRIES) : [])
    if (await match.parent(parked)) {
      name = match.name;
      break;
    }
  name ??= await linkedName(path.join(dir, 'Sites'), match);
  if (name === null) return null;
  const host = `${name.toLowerCase()}.${typeof tld === 'string' && tld !== '' ? tld : 'test'}`;
  const secured = await exists(path.join(dir, 'Certificates', `${host}.crt`));
  return { tool, url: siteUrl(secured ? 'https' : 'http', host) };
}

/** Lerd's list of sites: the entry whose `path` is the folder, at its first domain. */
async function lerdSite(home: string, match: Match): Promise<Manager | null> {
  const read = await readYaml(path.join(home, '.local', 'share', 'lerd', 'sites.yaml'));
  const sites = read.state === 'ok' ? read.value['sites'] : undefined;
  for (const site of Array.isArray(sites) ? sites.slice(0, MAX_ENTRIES) : []) {
    if (!isMapping(site) || !(await match.folder(site['path']))) continue;
    const domain = Array.isArray(site['domains']) ? (site['domains'] as unknown[])[0] : undefined;
    const scheme = site['secured'] === true ? 'https' : 'http';
    return { tool: 'lerd', url: typeof domain === 'string' ? siteUrl(scheme, domain) : null };
  }
  return null;
}

/** DDEV's project in the folder, at `https://<name>.ddev.site`. */
async function ddevSite(root: string): Promise<Manager | null> {
  const read = await readYaml(path.join(root, DDEV_FILE));
  if (read.state !== 'ok') return null;
  const name = read.value['name'];
  return { tool: 'ddev', url: typeof name === 'string' ? siteUrl('https', `${name}.ddev.site`) : null };
}

/** A Sail project, at `http://localhost:<APP_PORT>` (Sail publishes the app on 80 by default). */
async function sailSite(root: string): Promise<Manager | null> {
  if (!(await isSailProject(root, await readCompose(root)))) return null;
  const env = await readSource(path.join(root, '.env'));
  const port = Number(env.state === 'ok' ? parseEnv(env.value, ['APP_PORT']).APP_PORT : undefined);
  return {
    tool: 'sail',
    url: siteUrl('http', 'localhost', Number.isInteger(port) && port > 0 && port < 65_536 ? port : undefined),
  };
}

/** Where Herd keeps Valet's files: only macOS and Windows have Herd. */
function herdDir(home: string, platform: NodeJS.Platform): string | null {
  if (platform === 'darwin')
    return path.join(home, 'Library', 'Application Support', 'Herd', 'config', 'valet');
  if (platform === 'win32') return path.join(home, '.config', 'herd', 'config', 'valet');
  return null;
}

export async function detectManagers(
  root: string,
  home: string,
  platform: NodeJS.Platform,
): Promise<Manager[]> {
  const match = await matcher(root, platform);
  if (match === null) return [];
  const herd = herdDir(home, platform);
  const found = await Promise.all([
    herd === null ? null : valetSite('herd', herd, match),
    valetSite('valet', path.join(home, '.config', 'valet'), match),
    lerdSite(home, match),
    ddevSite(root),
    sailSite(root),
  ]);
  return found.filter((manager): manager is Manager => manager !== null);
}
