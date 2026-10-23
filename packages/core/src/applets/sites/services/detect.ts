import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

import type { SitesProjectSection } from '@suite/contracts';

import {
  checkComposeFile,
  COMPOSE_FILES,
  envFileInside,
  MAX_COMPOSE_BYTES,
  type ComposeService,
} from '#core/containers/compose';
import { readTextNoFollow } from '#core/files/read';
import { readJsonObject } from '#core/projects/detect';
import { sitesError } from '../view';

// Plan §3.4 "The compose file" and the review of #256: which compose file describes a site's services, and whether it
// is a Laravel Sail project. The recipe's `services.compose` comes first, then the folder's default names, then the
// file {brand} generated (WP 13.10b). The folder is the repository's: its file is read only from inside it, never
// through a link, and it is checked before Compose ever reads it, since sites.services.list runs `docker compose
// config` with no approval.

export interface ComposeSource {
  kind: 'recipe' | 'project' | 'generated';
  /** Absolute, its folder's links resolved: what `-f` gets. */
  file: string;
  /** What the site view shows: relative to the site folder, or the generated file's name. */
  shown: string;
  /** Laravel Sail: composer.json requires laravel/sail and the file builds from Sail's runtimes. */
  sail: boolean;
  /** The sha-256 of the bytes checked; null for {brand}'s own generated file. A start runs only these bytes. */
  hash: string | null;
  /** The file names `env_file:`, whose paths are checked once `config` lists them unread. */
  envFiles: boolean;
}

/** The generated file's name in `<dataDir>/sites/<siteId>/compose/`. */
export const GENERATED_COMPOSE = 'compose.yaml';
const SAIL_RUNTIMES = ['vendor', 'laravel', 'sail', 'runtimes'];

const refused = (shown: string, why: string) =>
  sitesError(
    'INVALID_INPUT',
    `The compose file ${shown} ${why}`,
    'noComposeFile',
    'Services use a regular compose file inside the site folder.',
  );

async function exists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch {
    return false;
  }
}

/** `relative`'s real path, when its folder is the site folder or inside it once links are followed; null else. */
async function insideFolder(root: string, relative: string): Promise<string | null> {
  try {
    const [base, folder] = await Promise.all([
      realpath(root),
      realpath(path.dirname(path.join(root, relative))),
    ]);
    if (folder !== base && !folder.startsWith(base + path.sep)) return null;
    return path.join(folder, path.basename(relative));
  } catch {
    return null;
  }
}

async function requiresSail(root: string): Promise<boolean> {
  const composer = await readJsonObject(path.join(root, 'composer.json'), (file) =>
    readTextNoFollow(file, MAX_COMPOSE_BYTES),
  );
  const required = (key: string) => {
    const list = composer?.[key];
    return typeof list === 'object' && list !== null && 'laravel/sail' in list;
  };
  return required('require-dev') || required('require');
}

/**
 * The compose file of a site in `root`: the recipe's (INVALID_INPUT `noComposeFile` when it isn't a regular file
 * inside the folder), else the first default name in the folder, else the generated one in `composeDir`, else null.
 * A file that fails checkComposeFile, or a project whose `.env` links outside the folder, is refused (INVALID_INPUT).
 */
export async function composeFileOf(
  root: string,
  section: SitesProjectSection | null,
  composeDir: string,
): Promise<ComposeSource | null> {
  const wanted = section?.services?.compose;
  let kind: ComposeSource['kind'] = 'recipe';
  let shown = wanted;
  if (shown === undefined) {
    kind = 'project';
    for (const name of COMPOSE_FILES)
      if (await exists(path.join(root, name))) {
        shown = name;
        break;
      }
  }
  if (shown === undefined) {
    const generated = path.join(composeDir, GENERATED_COMPOSE);
    if (!(await exists(generated))) return null;
    return {
      kind: 'generated',
      file: generated,
      shown: GENERATED_COMPOSE,
      sail: false,
      hash: null,
      envFiles: false,
    };
  }
  const file = await insideFolder(root, shown);
  if (file === null) throw refused(shown, 'is not inside the site folder');
  const checked = await checkComposeFile(file);
  if (!checked.ok) throw refused(shown, checked.why);
  if (!(await envFileInside(root)))
    throw refused(shown, 'would be read with a .env that links outside the site folder');
  const sail = checked.text.includes(SAIL_RUNTIMES.join('/')) && (await requiresSail(root));
  return { kind, file, shown, sail, hash: checked.hash, envFiles: checked.envFiles };
}

/** A Sail project's app services, built from Sail's runtimes: never started, since the app runs natively (Q2). */
export function sailApps(services: readonly ComposeService[], root: string): string[] {
  const runtimes = path.join(root, ...SAIL_RUNTIMES) + path.sep;
  return services
    .filter((service) => service.build !== null && path.resolve(root, service.build).startsWith(runtimes))
    .map((service) => service.name);
}
