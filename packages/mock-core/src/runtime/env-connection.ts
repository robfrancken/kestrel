import {
  suiteError,
  type ConnectionDraft,
  type ConnectionFromEnv,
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
  const tag: EnvironmentTag = environment?.tag ?? 'local';
  const { engine } = fixture.draft;
  return {
    draft: {
      name: site.name,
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
    passwordFrom: fixture.password === 'set' ? { kind: 'env', siteId, check: envCheck(siteId) } : null,
    from: fixture.from,
    notes: fixture.password === 'reference' ? [{ field: 'password', note: 'reference' }] : [],
    link:
      project && environment && site.environmentKey !== null
        ? { projectId: project.id, environmentKey: site.environmentKey, tag }
        : null,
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
  // A Project's `.env` is UNSUPPORTED until its build gives the mock fixtures.
  if (passwordFrom.kind !== 'env')
    throw suiteError('UNSUPPORTED', `A password from ${passwordFrom.kind} is not in this mock yet`);
  if (passwordFrom.check !== envCheck(passwordFrom.siteId))
    throw refuse('envChanged', 'The .env file changed since the form was filled: fill it again');
  return { ...draft.secrets, dbPassword: 'from-env' };
}
