import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { SECRET_NAME_PATTERN } from '#contracts/connections';
import {
  DEPLOY_ENV_SECRET_MAX_BYTES,
  DEPLOY_METHODS,
  DeployEnvChangedSinceSchema,
  DeployEnvKeysSchema,
  DeployEnvNameSchema,
  DeployRepoKeyStateSchema,
} from '../index';

// Deploy Phase 2 plan §3.6 and §5.5: the write-only `.env` key editor and the deploy key.

const ok = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

const environment = { projectId: 'p1', environmentKey: 'staging' };
const fingerprint = `SHA256:${'A'.repeat(43)}`;

/** Every object key a zod schema accepts, at any depth, with its path. */
function schemaKeys(schema: z.ZodType, path = ''): string[] {
  const def = (schema as unknown as { _zod: { def: Record<string, unknown> } })._zod.def;
  const inner = (key: string) => schemaKeys(def[key] as z.ZodType, path);
  switch (def['type']) {
    case 'object':
      return Object.entries(def['shape'] as Record<string, z.ZodType>).flatMap(([key, value]) => [
        `${path}${key}`,
        ...schemaKeys(value, `${path}${key}.`),
      ]);
    case 'array':
      return inner('element');
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'readonly':
    case 'nonoptional':
    case 'catch':
      return inner('innerType');
    case 'pipe':
      return [...inner('in'), ...inner('out')];
    case 'union':
      return (def['options'] as z.ZodType[]).flatMap((option) => schemaKeys(option, path));
    case 'intersection':
      return [...inner('left'), ...inner('right')];
    case 'record':
      return inner('valueType');
    case 'tuple':
      return (def['items'] as z.ZodType[]).flatMap((item) => schemaKeys(item, path));
    default:
      return [];
  }
}

describe('the .env key editor', () => {
  it('takes key names as phpdotenv reads them', () => {
    for (const name of ['APP_KEY', '_X', 'a1', `A${'B'.repeat(127)}`])
      expect(ok(DeployEnvNameSchema, name), name).toBe(true);
    for (const name of ['', '1A', 'A-B', 'A B', 'A=B', 'export A', `A${'B'.repeat(128)}`, 'Ä'])
      expect(ok(DeployEnvNameSchema, name), name).toBe(false);
  });

  it('sets and removes keys by name, each value a secret of at most 16 KiB', () => {
    const set = DEPLOY_METHODS['deploy.env.set'].params;
    const changes = [
      { name: 'APP_KEY', secret: 'base64:abc=' },
      { name: 'OLD_KEY', secret: null },
    ];
    expect(ok(set, { ...environment, changes })).toBe(true);
    expect(ok(set, { ...environment, serverId: 's2', changes })).toBe(true);
    expect(ok(set, { ...environment, changes: [] })).toBe(false);
    const hundred = Array.from({ length: 100 }, (_, n) => ({ name: `K${n}`, secret: 'v' }));
    expect(ok(set, { ...environment, changes: hundred })).toBe(true);
    expect(ok(set, { ...environment, changes: [...hundred, { name: 'K100', secret: 'v' }] })).toBe(false);
    expect(
      ok(set, {
        ...environment,
        changes: [{ name: 'A', secret: 'é'.repeat(DEPLOY_ENV_SECRET_MAX_BYTES / 2) }],
      }),
    ).toBe(true);
    expect(
      ok(set, {
        ...environment,
        changes: [{ name: 'A', secret: 'é'.repeat(DEPLOY_ENV_SECRET_MAX_BYTES / 2 + 1) }],
      }),
    ).toBe(false);
    expect(ok(set, { ...environment, changes: [changes[0], changes[0]] })).toBe(false);
    expect(ok(set, { ...environment, changes: [{ name: 'A', value: 'x' }] })).toBe(false);
    expect(DEPLOY_METHODS['deploy.env.set'].result.safeParse(null).success).toBe(true);
  });

  it('lists names and emptiness only, and the keys changed since a release by name', () => {
    const keys = {
      file: '/var/www/shop/shared/.env',
      exists: true,
      keys: [{ name: 'APP_KEY', empty: false }],
      truncated: false,
    };
    expect(DeployEnvKeysSchema.parse(keys)).toEqual(keys);
    expect(ok(DeployEnvKeysSchema, { ...keys, keys: [{ name: 'APP_KEY', empty: false, value: 'x' }] })).toBe(
      true,
    ); // stripped
    expect(
      DeployEnvKeysSchema.parse({ ...keys, keys: [{ name: 'APP_KEY', empty: false, value: 'x' }] }).keys,
    ).toEqual([{ name: 'APP_KEY', empty: false }]);
    expect(ok(DeployEnvKeysSchema, { ...keys, keys: Array(501).fill({ name: 'A', empty: true }) })).toBe(
      false,
    );
    const since = {
      baseline: { releaseId: '20261020-104212-a1b2c3d', deployId: 'd-1' },
      added: ['MAIL_HOST'],
      removed: [],
      changed: ['APP_KEY'],
    };
    expect(DeployEnvChangedSinceSchema.parse(since)).toEqual(since);
    expect(ok(DeployEnvChangedSinceSchema, { baseline: null, added: [], removed: [], changed: [] })).toBe(
      true,
    );
    expect(ok(DeployEnvChangedSinceSchema, { ...since, changed: ['APP KEY'] })).toBe(false);
  });

  // §3.3: no contract field carries a sudo password, and the env editor's values are named `secret`, so the core's
  // redactor scrubs them wherever they are logged by mistake.
  it('takes no secret-looking key in any deploy.* params but deploy.env.set’s secret', () => {
    const secretKeys = Object.entries(DEPLOY_METHODS).flatMap(([name, spec]) =>
      schemaKeys(spec.params)
        .filter((path) => SECRET_NAME_PATTERN.test(path.split('.').at(-1) ?? ''))
        .map((path) => `${name}: ${path}`),
    );
    expect(secretKeys).toEqual(['deploy.env.set: changes.secret']);
  });
});

describe('the deploy key', () => {
  it('returns the public half, its fingerprint and the git host’s keys, never the private half', () => {
    const state = {
      key: {
        publicKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${'x'.repeat(43)} suite deploy key`,
        fingerprint,
        comment: 'suite deploy key web-1:/var/www/shop',
      },
      host: { name: 'github.com', port: 22, known: false, fingerprints: [{ type: 'ed25519', fingerprint }] },
    };
    expect(DeployRepoKeyStateSchema.parse(state)).toEqual(state);
    expect(ok(DeployRepoKeyStateSchema, { key: null, host: null })).toBe(true);
    expect(
      ok(DeployRepoKeyStateSchema, {
        ...state,
        key: { ...state.key, publicKey: '-----BEGIN OPENSSH PRIVATE KEY-----' },
      }),
    ).toBe(false);
    expect(ok(DeployRepoKeyStateSchema, { ...state, key: { ...state.key, fingerprint: 'MD5:aa:bb' } })).toBe(
      false,
    );
    expect(ok(DeployRepoKeyStateSchema, { ...state, key: { ...state.key, comment: 'a\nb' } })).toBe(false);
    expect(ok(DeployRepoKeyStateSchema, { ...state, host: { ...state.host, port: 0 } })).toBe(false);
  });

  it('trusts the git host only by the fingerprint the user confirmed', () => {
    const trust = DEPLOY_METHODS['deploy.repoKey.trustHost'].params;
    expect(ok(trust, { ...environment, fingerprint })).toBe(true);
    expect(ok(trust, environment)).toBe(false);
    expect(ok(trust, { ...environment, fingerprint: 'yes' })).toBe(false);
  });
});
