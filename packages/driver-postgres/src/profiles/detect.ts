import { SuiteErrorException, suiteError, toPlainSuiteError } from '@suite/contracts';

import type { ProfileId, StartupPlan } from './types';

// Which profile a session gets (WP 5.6 plan §2.1), from the ParameterStatus messages the server sends while
// connecting. The saved engine's profile stands, with two exceptions. A PostgreSQL connection to CockroachDB takes
// CockroachDB's profile, whose SQL rules are the postgres dialect's. A PostgreSQL connection to Redshift, or the
// reverse, refuses to connect, since Redshift reads backslashes in strings differently. So detection never loosens
// the gate.

/** The profiles detectProfile can give a session of each engine: the engine's own, first. */
export const DETECTABLE: Readonly<Record<ProfileId, readonly ProfileId[]>> = {
  postgres: ['postgres', 'cockroachdb'],
  cockroachdb: ['cockroachdb'],
  redshift: ['redshift'],
};

const FOR_REDSHIFT = 'For Amazon Redshift, choose the Amazon Redshift engine.';
const NOT_REDSHIFT = "This server isn't Amazon Redshift. Choose the PostgreSQL engine.";

/** server_version's major: Redshift reports 8.0.2, and every PostgreSQL the driver supports 9 or later. */
function majorVersion(parameters: ReadonlyMap<string, string>): number | null {
  const match = /^\s*(\d+)/.exec(parameters.get('server_version') ?? '');
  return match ? Number(match[1]) : null;
}

/** The profile for a session of `engine`, or CONNECTION_REFUSED with a hint naming the engine to choose. */
export function detectProfile(parameters: ReadonlyMap<string, string>, engine: ProfileId): ProfileId {
  const cockroach = parameters.has('crdb_version');
  const major = majorVersion(parameters);
  switch (engine) {
    case 'cockroachdb':
      return 'cockroachdb';
    case 'redshift':
      if (cockroach || (major !== null && major >= 9))
        throw suiteError('CONNECTION_REFUSED', 'The server answered as PostgreSQL or CockroachDB.', {
          hint: NOT_REDSHIFT,
        });
      return 'redshift';
    case 'postgres':
      if (cockroach) return 'cockroachdb';
      if (major !== null && major < 9)
        throw suiteError('CONNECTION_REFUSED', 'The server answered as Amazon Redshift (PostgreSQL 8).', {
          hint: FOR_REDSHIFT,
        });
      return 'postgres';
  }
}

/** The names of the settings a startup packet carries: its `-c name=value` options, `options` and statement_timeout. */
const startupNames = (startup: StartupPlan): string[] => [
  'options',
  'statement_timeout',
  ...startup.options.map((option) => /^-c ([^=]+)=/.exec(option)?.[1] ?? '').filter(Boolean),
];

/**
 * A PostgreSQL connection's error, with the Redshift hint when it names a setting of the startup packet (review of
 * #428, item 5). Redshift may refuse Postgres's settings before detection can say which server answered.
 */
export function redshiftStartupHint(error: SuiteErrorException, startup: StartupPlan): SuiteErrorException {
  if (error.hint !== undefined) return error;
  const message = error.message.toLowerCase();
  if (!startupNames(startup).some((name) => message.includes(name.toLowerCase()))) return error;
  return new SuiteErrorException({ ...toPlainSuiteError(error), hint: FOR_REDSHIFT });
}
