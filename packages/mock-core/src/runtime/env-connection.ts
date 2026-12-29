import {
  suiteError,
  type ConnectionDraft,
  type ConnectionFromEnv,
  type ConnectionLink,
  type EngineId,
  type EnvConnectionReason,
  type EnvPasswordSource,
  type EnvironmentTag,
} from '@suite/contracts';

import { proposalPassword } from './proposals';
import type { MockState } from './state';

// B7 (2.72.0; WP 13.23) in the mock: a connection form filled from a seeded site's `.env`. The mock reads no file: the
// sites applet lends each site's `.env` as a fixture (src/applets/<id>/site-env.ts, found as setting guards are, since
// code outside src/applets never imports an applet), its password never a value, only whether one is there. A form's
// `check` is the mock's own stand-in for the core's keyed hash.
// 2.84.0: a Project's root `.env` is the Project's detected `.env` database (its facts, which hold no password): a form
// from it says a password is there, linked to the Project's Local environment, else its first that isn't production.

/** A site's `.env`, as a fixture, or why a form can't be filled from it. */
export type EnvFixture =
  | {
      from: ConnectionFromEnv['from'];
      draft: Pick<ConnectionDraft, 'engine' | 'host' | 'port' | 'database' | 'user' | 'file'>;
      password: 'set' | 'reference' | 'none';
    }
  | EnvConnectionReason;

/** A site an applet knows, with its `.env`; null for one it doesn't. */
export type EnvSiteLend = (
  mock: MockState,
  siteId: string,
) => { name: string; projectId: string | null; environmentKey: string | null; env: EnvFixture } | null;

type EnvSiteModule = { default?: EnvSiteLend };

let lends: EnvSiteLend[] | null = null;

const siteOf = (mock: MockState, siteId: string) => {
  lends ??= Object.values(
    import.meta.glob<EnvSiteModule>('../applets/*/site-env.ts', { eager: true }),
  ).flatMap((module) => (module.default ? [module.default] : []));
  for (const lend of lends) {
    const found = lend(mock, siteId);
    if (found) return found;
  }
  return null;
};

/** The mock's check for a site's `.env` password: 43 characters, the same for a site while its fixture is. */
export const envCheck = (siteId: string): string =>
  `mock${siteId.replace(/[^A-Za-z0-9]/g, '')}`.padEnd(43, 'x').slice(0, 43);
/** A Project's, set apart from any site's. */
export const projectEnvCheck = (projectId: string): string => envCheck(`project${projectId}`);

/** Laravel's drivers, as the engines the form takes; any other is `envUnsupported`. */
const ENGINES: Readonly<Record<string, EngineId>> = {
  mysql: 'mysql',
  mariadb: 'mariadb',
  pgsql: 'postgres',
  sqlite: 'sqlite',
};

const refuse = (reason: EnvConnectionReason, message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason } });

export function connectionFromEnv(mock: MockState, siteId: string): ConnectionFromEnv {
  const site = siteOf(mock, siteId);
  if (!site) throw suiteError('NOT_FOUND', `No site ${siteId}`);
  const fixture = site.env;
  if (typeof fixture === 'string')
    throw refuse(fixture, `A connection can’t be made from ${site.name}’s .env`);
  const project = site.projectId === null ? undefined : mock.projectRecords.get(site.projectId);
  const environment = project?.environments.find((e) => e.key === site.environmentKey);
  const link =
    project && environment && site.environmentKey !== null
      ? { projectId: project.id, environmentKey: site.environmentKey, tag: environment.tag }
      : null;
  return formOf(site.name, fixture, link, { kind: 'env', siteId, check: envCheck(siteId) });
}

/** connections.fromEnv { projectId }: the form from the Project's detected `.env` database. */
export function connectionFromProjectEnv(mock: MockState, projectId: string): ConnectionFromEnv {
  const project = mock.projectRecords.get(projectId);
  if (!project) throw suiteError('NOT_FOUND', `No Project ${projectId}`);
  const db = project.detected.envDatabase;
  if (!db) throw refuse('envNoDatabase', `${project.name}’s .env names no database`);
  const engine = ENGINES[db.driver];
  if (engine === undefined)
    throw refuse(
      'envUnsupported',
      `${project.name}’s .env uses a database driver that can’t be connected to`,
    );
  const environment =
    project.environments.find((e) => e.tag === 'local') ??
    project.environments.find((e) => e.tag !== 'production');
  const fixture: Exclude<EnvFixture, EnvConnectionReason> = {
    from: 'laravel',
    draft:
      engine === 'sqlite'
        ? {
            engine,
            host: null,
            port: null,
            database: null,
            user: null,
            file: `${project.rootPath}/database/database.sqlite`,
          }
        : { engine, host: db.host, port: db.port, database: db.database, user: db.username, file: null },
    password: engine === 'sqlite' ? 'none' : 'set',
  };
  const link = environment ? { projectId, environmentKey: environment.key, tag: environment.tag } : null;
  return formOf(project.name, fixture, link, {
    kind: 'projectEnv',
    projectId,
    check: projectEnvCheck(projectId),
  });
}

/** The form a fixture fills, named `name`, in `link`'s environment, its password at `source` when there is one. */
function formOf(
  name: string,
  fixture: Exclude<EnvFixture, EnvConnectionReason>,
  link: ConnectionLink | null,
  source: NonNullable<ConnectionFromEnv['passwordFrom']>,
): ConnectionFromEnv {
  const tag: EnvironmentTag = link?.tag ?? 'local';
  const { engine } = fixture.draft;
  return {
    draft: {
      name,
      groupId: null,
      color: null,
      environment: tag,
      safeMode: 'default',
      socketPath: null,
      ssl: { mode: engine === 'sqlite' ? 'disable' : 'prefer', caFile: null, certFile: null, keyFile: null },
      ssh: null,
      options: {},
      secretPolicy: {},
      ...fixture.draft,
    },
    passwordFrom: fixture.password === 'set' ? source : null,
    from: fixture.from,
    notes: fixture.password === 'reference' ? [{ field: 'password', note: 'reference' }] : [],
    link,
  };
}

/**
 * The secrets a save or test uses with `passwordFrom`: the `.env` password, as a placeholder the mock never shows.
 * INVALID_INPUT `envChanged` when the check isn't the one the form was filled with.
 */
export function envSecrets(
  mock: MockState,
  draft: ConnectionDraft,
  passwordFrom: EnvPasswordSource | undefined,
): ConnectionDraft['secrets'] {
  if (passwordFrom === undefined) return draft.secrets;
  // 2.84.0: an agent's proposal (runtime/proposals.ts).
  if (passwordFrom.kind === 'proposal')
    return { ...draft.secrets, dbPassword: proposalPassword(mock, passwordFrom.proposalId) };
  const expected =
    passwordFrom.kind === 'env' ? envCheck(passwordFrom.siteId) : projectEnvCheck(passwordFrom.projectId);
  if (passwordFrom.check !== expected)
    throw refuse('envChanged', 'The .env file changed since the form was filled: fill it again');
  return { ...draft.secrets, dbPassword: 'from-env' };
}
