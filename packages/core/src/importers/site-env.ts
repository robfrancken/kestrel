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
  type ProjectEnvironment,
} from '@suite/contracts';

import { readTextNoFollow } from '#core/files/read';
import { proposalPassword } from '#core/mcp-bridge/database/propose';
import { parseEnv } from '#core/projects/detect';
import { isInsideDir } from '#core/runtimes/in-use';
import type { CoreServices } from '#core/services';
import type { ProjectRecord, SiteRecord } from '#core/store/types';
import { emptyDraft } from './common';

// B7 (2.72.0; WP 13.23): a {applet.database} connection form filled from a site's `.env`. The file is read in the
// core only, without following a link and size-capped, from the site's own folder. Laravel's `DB_*` keys are read,
// else `DATABASE_URL` through the engine's own URL parser. A `${VAR}` reference isn't expanded: its field is left
// blank, with a note. The password never leaves the core: the form gets a keyed hash of it (`check`), and a save or
// test reads `.env` again and uses the password only while it still matches. Nothing here saves or links anything.
// 2.84.0: the same from a Project's root `.env` (the Project page's notice), named after the Project and linked to its
// Local environment, else its first that isn't production; its check is keyed apart from any site's.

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

/** The check of a site's password, or a Project's (`project` set apart): base64url HMAC-SHA256, 43 characters. */
const checkOf = (owner: Owner, password: string): string =>
  createHmac('sha256', CHECK_KEY)
    .update(
      owner.kind === 'site' ? `${owner.id}\u0000${password}` : `project\u0000${owner.id}\u0000${password}`,
    )
    .digest('base64url');

/** The folder whose `.env` fills the form: a site's, or a Project's root. */
interface Owner {
  kind: 'site' | 'project';
  id: string;
  name: string;
  rootPath: string;
  /** The Project environment the connection joins, or null for none. */
  link: ConnectionFromEnv['link'];
}

/** What a read found: the form, and the password it named, which stays here. */
interface Read {
  form: ConnectionFromEnv;
  password: string | null;
}

type Fields = Pick<ConnectionDraft, 'host' | 'port' | 'database' | 'user' | 'file'>;

/** A site as the owner of its `.env`. NOT_FOUND for an unknown site. */
function siteOwner(services: Pick<CoreServices, 'store'>, siteId: string): Owner {
  const site = services.store.sites.get(siteId);
  if (!site) throw suiteError('NOT_FOUND', 'No site with that id');
  const environment = site.projectId === null ? undefined : environmentOf(services, site);
  return {
    kind: 'site',
    id: site.id,
    name: site.name,
    rootPath: site.rootPath,
    link:
      environment && site.projectId !== null
        ? { projectId: site.projectId, environmentKey: environment.key, tag: environment.tag }
        : null,
  };
}

/** A Project's root as the owner of its `.env`. NOT_FOUND for an unknown Project. */
function projectOwner(services: Pick<CoreServices, 'store'>, projectId: string): Owner {
  const project = services.store.projects.get(projectId);
  if (!project) throw suiteError('NOT_FOUND', 'No Project with that id');
  const environment = joinedEnvironment(project);
  return {
    kind: 'project',
    id: project.id,
    name: project.data.name,
    rootPath: project.rootPath,
    link: environment
      ? { projectId: project.id, environmentKey: environment.key, tag: environment.tag }
      : null,
  };
}

/** The environment a connection from a Project's `.env` joins: its Local one, else its first that isn't production. */
const joinedEnvironment = (project: ProjectRecord): ProjectEnvironment | undefined =>
  project.data.environments.find((environment) => environment.tag === 'local') ??
  project.data.environments.find((environment) => environment.tag !== 'production');

/** The form for `owner`'s `.env`, with its password kept back. */
async function readFolder(services: Pick<CoreServices, 'drivers'>, owner: Owner): Promise<Read> {
  const text = await readTextNoFollow(path.join(owner.rootPath, '.env'), ENV_MAX_BYTES);
  if (text === null) throw refuse('envMissing', `${owner.name} has no .env that can be read`);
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
      throw refuse(
        'envUnsupported',
        `${owner.name}’s .env uses a database driver that can’t be connected to`,
      );
    engine = found;
    if (engine === 'sqlite') {
      fields = {
        host: null,
        port: null,
        database: null,
        user: null,
        file: await sqliteFile(owner, env.DB_DATABASE),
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
    ({ engine, fields, password } = fromUrl(services, owner, env.DATABASE_URL, notes));
    if (engine === 'sqlite') fields = { ...fields, file: await sqliteFile(owner, fields.file ?? undefined) };
  } else throw refuse('envNoDatabase', `${owner.name}’s .env names no database`);

  const tag: EnvironmentTag = owner.link?.tag ?? 'local';
  return {
    form: {
      draft: { ...emptyDraft(owner.name, engine), ...fields, environment: tag },
      passwordFrom: password === null ? null : sourceOf(owner, checkOf(owner, password)),
      from,
      notes,
      link: owner.link,
    },
    password,
  };
}

/** Where the form's password is: the site's `.env`, or the Project's. */
const sourceOf = (owner: Owner, check: string): NonNullable<ConnectionFromEnv['passwordFrom']> =>
  owner.kind === 'site'
    ? { kind: 'env', siteId: owner.id, check }
    : { kind: 'projectEnv', projectId: owner.id, check };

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
  owner: Pick<Owner, 'name'>,
  url: string,
  notes: ConnectionFromEnv['notes'],
): { engine: EngineId; fields: Fields; password: string | null } {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]?.toLowerCase();
  const info =
    scheme === undefined ? undefined : services.drivers.list().find((d) => d.urlSchemes.includes(scheme));
  const engine = info?.engine;
  if (engine === undefined || !Object.values(ENGINES).includes(engine))
    throw refuse('envUnsupported', `${owner.name}’s .env has a DATABASE_URL that can’t be connected to`);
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
    throw refuse('envNoDatabase', `${owner.name}’s .env has a DATABASE_URL that can’t be read`);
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
async function sqliteFile(
  owner: Pick<Owner, 'name' | 'rootPath'>,
  named: string | undefined,
): Promise<string> {
  const outside = () => refuse('envOutsideFolder', `${owner.name}’s SQLite database isn’t inside its folder`);
  if (named?.includes('${') || (named !== undefined && CONTROL.test(named))) throw outside();
  let root: string;
  try {
    root = await realpath(owner.rootPath);
  } catch {
    throw refuse('envMissing', `${owner.name}’s folder can’t be read`);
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

/** connections.fromEnv { siteId }: the form, its password left in the core. */
export async function connectionFromEnv(
  services: Pick<CoreServices, 'store' | 'drivers'>,
  siteId: string,
): Promise<ConnectionFromEnv> {
  return (await readFolder(services, siteOwner(services, siteId))).form;
}

/** connections.fromEnv { projectId }: the form from the Project root's `.env`, its password left in the core. */
export async function connectionFromProjectEnv(
  services: Pick<CoreServices, 'store' | 'drivers'>,
  projectId: string,
): Promise<ConnectionFromEnv> {
  return (await readFolder(services, projectOwner(services, projectId))).form;
}

/**
 * The draft a save or test uses with `passwordFrom`: its password from the site's or the Project's `.env`, read again
 * now, while it still matches the check the form was filled with; INVALID_INPUT `envChanged` otherwise. Without
 * `passwordFrom`, the draft.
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
  const changed = () =>
    refuse('envChanged', 'The .env file changed since the form was filled: fill it again from .env');
  let owner: Owner;
  let password: string | null;
  try {
    owner =
      passwordFrom.kind === 'env'
        ? siteOwner(services, passwordFrom.siteId)
        : projectOwner(services, passwordFrom.projectId);
    ({ password } = await readFolder(services, owner));
  } catch {
    throw changed();
  }
  if (password === null) throw changed();
  const check = Buffer.from(checkOf(owner, password));
  const given = Buffer.from(passwordFrom.check);
  if (given.length !== check.length || !timingSafeEqual(given, check)) throw changed();
  return { ...draft, secrets: { ...draft.secrets, dbPassword: password } };
}
