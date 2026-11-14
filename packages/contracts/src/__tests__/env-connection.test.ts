import { describe, expect, it } from 'vitest';

import {
  ConnectionFromEnvSchema,
  CORE_METHODS,
  ENV_CONNECTION_REASONS,
  HANDOFF_CATALOGUE,
  type ConnectionDraft,
} from '#contracts/index';

// B7 (2.71.0; WP 13.23): a {applet.database} connection made from a site's `.env`. The form is filled with no secret
// in it; its password stays in the core, named by `passwordFrom` (a site and an opaque check), and a save or test takes
// it from `.env` again, never beside a typed one.

const draft: ConnectionDraft = {
  name: 'shop',
  engine: 'mysql',
  groupId: null,
  color: null,
  environment: 'local',
  safeMode: 'default',
  host: '127.0.0.1',
  port: 3306,
  socketPath: null,
  database: 'shop',
  user: 'shop',
  file: null,
  ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
};
const passwordFrom = { kind: 'env', siteId: 'site-1', check: 'A'.repeat(43) } as const;
const filled = {
  draft,
  passwordFrom,
  from: 'laravel',
  notes: [{ field: 'host', note: 'reference' }],
  link: { projectId: 'p1', environmentKey: 'local', tag: 'local' },
};

describe('a connection from a site’s .env (2.71.0)', () => {
  it('fills the form with no secret, the password named by an opaque check, linked to the site’s environment or none', () => {
    expect(ConnectionFromEnvSchema.parse(filled)).toEqual(filled);
    expect(ConnectionFromEnvSchema.safeParse({ ...filled, link: null, passwordFrom: null }).success).toBe(
      true,
    );
    const bad = (patch: Record<string, unknown>) =>
      ConnectionFromEnvSchema.safeParse({ ...filled, ...patch }).success;
    expect(bad({ draft: { ...draft, secrets: { dbPassword: 'secret' } } })).toBe(false);
    expect(bad({ passwordFrom: { ...passwordFrom, check: 'secret' } })).toBe(false);
    expect(bad({ passwordFrom: { ...passwordFrom, password: 'secret' } })).toBe(false);
    expect(bad({ notes: [{ field: 'sslKey', note: 'reference' }] })).toBe(false);
    expect(bad({ from: 'dotenv' })).toBe(false);
    expect(bad({ password: 'secret' })).toBe(false);
    expect(ENV_CONNECTION_REASONS).toEqual([
      'envMissing',
      'envNoDatabase',
      'envUnsupported',
      'envOutsideFolder',
      'envChanged',
    ]);
  });

  it('reads one site’s .env, and saves or tests with its password, never beside a typed one', () => {
    const fromEnv = CORE_METHODS['connections.fromEnv'];
    expect(fromEnv.impl).toBe('13.23');
    expect(fromEnv.params.safeParse({ siteId: 'site-1' }).success).toBe(true);
    expect(fromEnv.params.safeParse({ siteId: 'site-1', path: '/etc/passwd' }).success).toBe(false);
    for (const name of ['connections.save', 'connections.test'] as const) {
      const params = CORE_METHODS[name].params;
      expect(params.safeParse({ draft }).success, name).toBe(true);
      expect(params.safeParse({ draft, passwordFrom }).success, name).toBe(true);
      expect(
        params.safeParse({ draft: { ...draft, secrets: { 'sshPassword:0': 'x' } }, passwordFrom }).success,
      ).toBe(true);
      expect(
        params.safeParse({ draft: { ...draft, secrets: { dbPassword: 'typed' } }, passwordFrom }).success,
      ).toBe(false);
    }
  });

  it('opens the form from a site, as a hand-off that is never a link', () => {
    expect(HANDOFF_CATALOGUE['database.connectionFromEnv']).toMatchObject({
      applet: 'database',
      link: false,
      target: { applet: 'sites', kind: 'site' },
    });
    expect(HANDOFF_CATALOGUE['database.connectionFromEnv']!.payload.safeParse({}).success).toBe(true);
    expect(
      HANDOFF_CATALOGUE['database.connectionFromEnv']!.payload.safeParse({ password: 'x' }).success,
    ).toBe(false);
  });
});
