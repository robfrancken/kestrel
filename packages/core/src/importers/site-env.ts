import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

import {
  suiteError,
  type ConnectionDraft,
  type ConnectionFromEnv,
  type EngineId,
  type EnvConnectionField,
  type EnvConnectionReason,
  type EnvironmentTag,
  type EnvPasswordSource,
} from '@suite/contracts';

import { readTextNoFollow } from '#core/files/read';
import { proposalPassword } from '#core/mcp-bridge/database/propose';
import { parseEnv } from '#core/projects/detect';
import { isInsideDir } from '#core/runtimes/in-use';
import type { CoreServices } from '#core/services';
import type { SiteRecord } from '#core/store/types';
import { emptyDraft } from './common';

// B7 (2.72.0; WP 13.23): a {applet.database} connection form filled from a site's `.env`. The file is read in the
// core only, without following a link and size-capped, from the site's own folder. Laravel's `DB_*` keys are read,
// else `DATABASE_URL` through the engine's own URL parser. A `${VAR}` reference isn't expanded: its field is left
// blank, with a note. The password never leaves the core: the form gets a keyed hash of it (`check`), and a save or
// test reads `.env` again and uses the password only while it still matches. Nothing here saves or links anything.

/** `.env` past this is not a Laravel app's settings. */
const ENV_MAX_BYTES = 256 * 1024;
const KEYS = [
  'DB_CONNECTION',
  'DB_HOST',
  'DB_PORT',
  'DB_DATABASE',
  'DB_USERNAME',
  'DB_PASSWORD',
  'DATABASE_URL',
] as const;
/** Laravel's drivers, as {applet.database}'s engines; any other is `envUnsupported`. */
const ENGINES: Readonly<Record<string, EngineId>> = {
  mysql: 'mysql',
  mariadb: 'mariadb',
  pgsql: 'postgres',
  sqlite: 'sqlite',
};
/** Laravel's default SQLite file, `database_path('database.sqlite')`. */
const DEFAULT_SQLITE = path.join('database', 'database.sqlite');
const TEXT_MAX = 255;
// eslint-disable-next-line no-control-regex -- control characters are what it finds
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Keyed with this process's own key: a check made in another run, or by anyone else, never matches. */
const CHECK_KEY = randomBytes(32);

const refuse = (reason: EnvConnectionReason, message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason } });

/** The check of a site's password: base64url HMAC-SHA256, 43 characters. */
const checkOf = (siteId: string, password: string): string =>
  createHmac('sha256', CHECK_KEY).update(`${siteId}\u0000${password}`).digest('base64url');

/** What a read found: the form, and the password it named, which stays here. */
interface Read {
  form: ConnectionFromEnv;
  password: string | null;
}

type Fields = Pick<ConnectionDraft, 'host' | 'port' | 'database' | 'user' | 'file'>;

/** The form for `siteId`'s `.env`, with its password kept back. NOT_FOUND for an unknown site. */
async function readSite(services: Pick<CoreServices, 'store' | 'drivers'>, siteId: string): Promise<Read> {
  const site = services.store.sites.get(siteId);
  if (!site) throw suiteError('NOT_FOUND', 'No site with that id');
  const text = await readTextNoFollow(path.join(site.rootPath, '.env'), ENV_MAX_BYTES);
  if (text === null) throw refuse('envMissing', `${site.name} has no .env that can be read`);
  const env = parseEnv(text, KEYS);
  const notes: ConnectionFromEnv['notes'] = [];
  /** A value as a field takes it: blank, with a note, when it uses a reference or doesn't fit. */
  const value = (field: EnvConnectionField, raw: string | undefined): string | null => {
    if (raw === undefined || raw === '') return null;
    if (raw.includes('${')) {
      notes.push({ field, note: 'reference' });
      return null;
    }
    if (raw.length > TEXT_MAX || CONTROL.test(raw)) {
      notes.push({ field, note: 'invalid' });
      return null;
    }
    return raw;
  };
  const port = (raw: string | undefined): number | null => {
    const text = value('port', raw);
    if (text === null) return null;
    const number = /^\d{1,5}$/.test(text) ? Number(text) : 0;
    if (number >= 1 && number <= 65535) return number;
    notes.push({ field: 'port', note: 'invalid' });
    return null;
  };

  let engine: EngineId;
  let fields: Fields;
  let password: string | null;
  let from: ConnectionFromEnv['from'];
  if (env.DB_CONNECTION !== undefined && env.DB_CONNECTION !== '') {
    from = 'laravel';
    const found = ENGINES[env.DB_CONNECTION];
    if (found === undefined)
      throw refuse('envUnsupported', `${site.name}’s .env uses a database driver that can’t be connected to`);
    engine = found;
    if (engine === 'sqlite') {
      fields = {
        host: null,
        port: null,
        database: null,
        user: null,
        file: await sqliteFile(site, env.DB_DATABASE),
      };
      password = null;
    } else {
      fields = {
        host: value('host', env.DB_HOST),
        port: port(env.DB_PORT),
        database: value('database', env.DB_DATABASE),
        user: value('user', env.DB_USERNAME),
        file: null,
      };
      password = value('password', env.DB_PASSWORD);
    }
  } else if (env.DATABASE_URL !== undefined && env.DATABASE_URL !== '') {
    from = 'databaseUrl';
    ({ engine, fields, password } = fromUrl(services, site, env.DATABASE_URL, notes));
    if (engine === 'sqlite') fields = { ...fields, file: await sqliteFile(site, fields.file ?? undefined) };
  } else throw refuse('envNoDatabase', `${site.name}’s .env names no database`);

  const environment = site.projectId === null ? undefined : environmentOf(services, site);
  const tag: EnvironmentTag = environment?.tag ?? 'local';
  return {
    form: {
      draft: { ...emptyDraft(site.name, engine), ...fields, environment: tag },
      passwordFrom: password === null ? null : { kind: 'env', siteId, check: checkOf(siteId, password) },
      from,
      notes,
      link:
        environment && site.projectId !== null
          ? { projectId: site.projectId, environmentKey: environment.key, tag }
          : null,
    },
    password,
  };
}

/** The site's Project environment, if both are still there. */
function environmentOf(services: Pick<CoreServices, 'store'>, site: SiteRecord) {
  return site.projectId === null
    ? undefined
    : services.store.projects
        .get(site.projectId)
        ?.data.environments.find((environment) => environment.key === site.environmentKey);
}

/**
 * `DATABASE_URL` through the engine's own parser (what Paste URL uses), its scheme deciding the engine. A URL that uses
 * a reference can't be split safely: only its scheme is read, and every other field is left blank with a note.
 */
function fromUrl(
  services: Pick<CoreServices, 'drivers'>,
  site: SiteRecord,
  url: string,
  notes: ConnectionFromEnv['notes'],
): { engine: EngineId; fields: Fields; password: string | null } {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]?.toLowerCase();
  const info =
    scheme === undefined ? undefined : services.drivers.list().find((d) => d.urlSchemes.includes(scheme));
  const engine = info?.engine;
  if (engine === undefined || !Object.values(ENGINES).includes(engine))
    throw refuse('envUnsupported', `${site.name}’s .env has a DATABASE_URL that can’t be connected to`);
  const blank: Fields = { host: null, port: null, database: null, user: null, file: null };
  if (url.includes('${')) {
    for (const field of ['host', 'port', 'database', 'user', 'password'] as const)
      notes.push({ field, note: 'reference' });
    return { engine, fields: blank, password: null };
  }
  let parsed: ReturnType<ReturnType<CoreServices['drivers']['get']>['parseUrl']>;
  try {
    parsed = services.drivers.get(engine).parseUrl(url);
  } catch {
    // The parser's message can quote the URL, password and all: never passed on.
    throw refuse('envNoDatabase', `${site.name}’s .env has a DATABASE_URL that can’t be read`);
  }
  const { draft } = parsed;
  const text = (field: EnvConnectionField, raw: string | null | undefined): string | null => {
    if (raw === null || raw === undefined || raw === '') return null;
    if (raw.length > TEXT_MAX || CONTROL.test(raw)) {
      notes.push({ field, note: 'invalid' });
      return null;
    }
    return raw;
  };
  return {
    engine,
    fields: {
      host: text('host', draft.host),
      port: typeof draft.port === 'number' && draft.port >= 1 && draft.port <= 65535 ? draft.port : null,
      database: text('database', draft.database),
      user: text('user', draft.user),
      file: draft.file ?? null,
    },
    password: text('password', draft.secrets?.dbPassword),
  };
}

/**
 * An SQLite file as `.env` names it (relative to the site's folder, Laravel's default when none), resolved through
 * links: INVALID_INPUT `envOutsideFolder` unless it is inside the site's folder.
 */
async function sqliteFile(site: SiteRecord, named: string | undefined): Promise<string> {
  const outside = () => refuse('envOutsideFolder', `${site.name}’s SQLite database isn’t inside its folder`);
  if (named?.includes('${') || (named !== undefined && CONTROL.test(named))) throw outside();
  let root: string;
  try {
    root = await realpath(site.rootPath);
  } catch {
    throw refuse('envMissing', `${site.name}’s folder can’t be read`);
  }
  const target = path.resolve(root, named === undefined || named === '' ? DEFAULT_SQLITE : named);
  // The file through its links when it is there; else its folder's, so a folder link can't lead out either.
  const real = await realpath(target).catch(() =>
    realpath(path.dirname(target)).then(
      (folder) => path.join(folder, path.basename(target)),
      () => target,
    ),
  );
  if (!isInsideDir(root, real)) throw outside();
  return real;
}

/** connections.fromEnv: the form, its password left in the core. */
export async function connectionFromEnv(
  services: Pick<CoreServices, 'store' | 'drivers'>,
  siteId: string,
): Promise<ConnectionFromEnv> {
  return (await readSite(services, siteId)).form;
}

/**
 * The draft a save or test uses with `passwordFrom`: its password from the site's `.env`, read again now, while it still
 * matches the check the form was filled with; INVALID_INPUT `envChanged` otherwise. Without `passwordFrom`, the draft.
 */
export async function withEnvPassword(
  services: Pick<CoreServices, 'store' | 'drivers'>,
  draft: ConnectionDraft,
  passwordFrom: EnvPasswordSource | undefined,
): Promise<ConnectionDraft> {
  if (passwordFrom === undefined) return draft;
  // 2.84.0: the password an agent proposed, held in the core (mcp-bridge/database/propose.ts).
  if (passwordFrom.kind === 'proposal')
    return {
      ...draft,
      secrets: { ...draft.secrets, dbPassword: proposalPassword(services, passwordFrom.proposalId) },
    };
  // A Project's `.env` is UNSUPPORTED until its build lands.
  if (passwordFrom.kind !== 'env')
    throw suiteError('UNSUPPORTED', `A password from ${passwordFrom.kind} is not implemented yet`);
  const changed = () =>
    refuse('envChanged', 'The .env file changed since the form was filled: fill it again from .env');
  let password: string | null;
  try {
    ({ password } = await readSite(services, passwordFrom.siteId));
  } catch {
    throw changed();
  }
  if (password === null) throw changed();
  const check = Buffer.from(checkOf(passwordFrom.siteId, password));
  const given = Buffer.from(passwordFrom.check);
  if (given.length !== check.length || !timingSafeEqual(given, check)) throw changed();
  return { ...draft, secrets: { ...draft.secrets, dbPassword: password } };
}
