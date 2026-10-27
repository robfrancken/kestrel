import path from 'node:path';

import { COMPOSE_FILES, type ComposeService } from '#core/containers/compose';
import { requiresSail, sailApps } from '#core/applets/sites/services/detect';
import { isMapping, phpConstraint, readYaml, skippedEntry, type Imported, type Mapping } from './source';

// Plan §3.1.3 (WP 13.8): the folder's compose file, as recipe import reads it: parsed here, never handed to Compose.
// A Laravel Sail project's file (composer.json requires laravel/sail, and a service builds from Sail's runtimes) gives
// the recipe its compose file, every service but the app's (the app runs natively, Q2), and PHP from the runtime's
// folder name.

type ComposeEntry = Pick<ComposeService, 'name' | 'build'>;

/** The folder's compose file under its first default name: its services, or why they couldn't be read. */
export type Compose = { file: string } & (
  { services: ComposeEntry[] } | { skipped: 'unreadable' | 'invalid' }
);

const buildOf = (service: unknown): string | null => {
  const build = isMapping(service) ? service['build'] : undefined;
  const context = isMapping(build) ? build['context'] : build;
  return typeof context === 'string' && context !== '' ? context : null;
};

const servicesOf = (compose: Mapping): ComposeEntry[] =>
  Object.entries(isMapping(compose['services']) ? compose['services'] : {}).map(([name, service]) => ({
    name,
    build: buildOf(service),
  }));

/** The compose file Compose would read in `root` without `-f`, or null when the folder has none. */
export async function readCompose(root: string): Promise<Compose | null> {
  for (const file of COMPOSE_FILES) {
    const read = await readYaml(path.join(root, file));
    if (read.state === 'ok') return { file, services: servicesOf(read.value) };
    if (read.state === 'skipped') return { file, skipped: read.reason };
  }
  return null;
}

/** A Sail project's app services, or null when `compose` isn't a Sail project's file. */
async function sailAppsOf(root: string, compose: Compose | null): Promise<string[] | null> {
  if (compose === null || !('services' in compose) || !(await requiresSail(root))) return null;
  const apps = sailApps(compose.services, root);
  return apps.length > 0 ? apps : null;
}

/** Whether the folder is a Sail project: what its compose file runs is the app and its services. */
export const isSailProject = async (root: string, compose: Compose | null): Promise<boolean> =>
  (await sailAppsOf(root, compose)) !== null;

export async function importSail(root: string, compose: Compose | null): Promise<Imported | null> {
  if (compose !== null && 'skipped' in compose && (await requiresSail(root)))
    return {
      kind: 'sail',
      file: compose.file,
      section: {},
      skipped: [skippedEntry(compose.file, compose.skipped)],
    };
  const apps = await sailAppsOf(root, compose);
  if (apps === null || compose === null || !('services' in compose)) return null;
  const start = compose.services.map((service) => service.name).filter((name) => !apps.includes(name));
  // Sail's runtimes are one folder per PHP version: vendor/laravel/sail/runtimes/8.4.
  const runtime = compose.services.find((service) => service.name === apps[0])?.build;
  const php = runtime ? phpConstraint(path.basename(runtime)) : null;
  return {
    kind: 'sail',
    file: compose.file,
    section: {
      ...(php !== null && /^\d+\.\d+\.\*$/.test(php) ? { php } : {}),
      services: { compose: compose.file, ...(start.length > 0 ? { start } : {}) },
    },
    skipped: [],
  };
}
