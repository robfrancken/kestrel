import { describe, expect, it } from 'vitest';

import {
  FORBIDDEN_FILE_KEYS,
  ProjectFileSchema,
  ProjectPatchSchema,
  SECRET_KEY_NAMES,
  keyPathsNamed,
} from '../index';

// Suite integration design §3.2–§3.3: the committed project file.
const example = {
  version: 1,
  name: 'shop',
  environments: [
    { key: 'local', name: 'Local', tag: 'local' },
    { key: 'staging', name: 'Staging', tag: 'staging' },
    { key: 'production', name: 'Production', tag: 'production' },
  ],
  code: {},
  sites: {},
  review: {},
};

const issuePaths = (value: unknown) =>
  ProjectFileSchema.safeParse(value).error?.issues.map((issue) => issue.path) ?? [];

describe('ProjectFileSchema', () => {
  it('accepts the spec example and keeps applet sections and unknown keys', () => {
    const file = { ...example, review: { run: { steps: ['composer install'] } }, 'x-custom': 1 };
    expect(ProjectFileSchema.parse(file)).toEqual(file);
  });

  it('accepts a file without a name', () => {
    const rest: Partial<typeof example> = { ...example };
    delete rest.name;
    expect(ProjectFileSchema.safeParse(rest).success).toBe(true);
  });

  it('rejects another version, duplicate keys, a malformed key and an unknown tag', () => {
    expect(ProjectFileSchema.safeParse({ ...example, version: 2 }).success).toBe(false);
    const env = { key: 'local', name: 'Local', tag: 'local' };
    expect(ProjectFileSchema.safeParse({ ...example, environments: [env, env] }).success).toBe(false);
    expect(
      ProjectFileSchema.safeParse({ ...example, environments: [{ ...env, key: 'Production' }] }).success,
    ).toBe(false);
    expect(ProjectFileSchema.safeParse({ ...example, environments: [{ ...env, tag: 'prod' }] }).success).toBe(
      false,
    );
  });

  it('rejects secret-looking keys at any depth, case-insensitively, naming the path', () => {
    expect(issuePaths({ ...example, code: { remote: { Password: 'x' } } })).toEqual([
      ['code', 'remote', 'Password'],
    ]);
    expect(issuePaths({ ...example, sites: { sites: [{ name: 'a' }, { token: 't' }] } })).toEqual([
      ['sites', 'sites', 1, 'token'],
    ]);
    for (const key of FORBIDDEN_FILE_KEYS)
      expect(issuePaths({ ...example, deploy: { [key.toUpperCase()]: 1 } }), key).toEqual([
        ['deploy', key.toUpperCase()],
      ]);
  });

  it('allows hostnames inside an applet section', () => {
    expect(
      ProjectFileSchema.safeParse({ ...example, deploy: { hostname: 'shop.example.com' } }).success,
    ).toBe(true);
  });
});

describe('keyPathsNamed', () => {
  it('finds keys by name at any depth, case-insensitively, through arrays', () => {
    expect(keyPathsNamed({ a: { b: [1, 2, { Password: 'x', ok: 1 }] } }, ['password'])).toEqual([
      ['a', 'b', 2, 'Password'],
    ]);
    expect(keyPathsNamed({ token: { password: 1 } }, ['token', 'password'])).toEqual([['token']]);
    expect(keyPathsNamed('text', ['password'])).toEqual([]);
    expect(keyPathsNamed(null, ['password'])).toEqual([]);
  });

  it('names the secret-looking keys free-form data may not hold (suite principles §6)', () => {
    expect(SECRET_KEY_NAMES).toEqual([
      'password',
      'secret',
      'token',
      'passphrase',
      'privateKey',
      'apiKey',
      'authorization',
      'cookie',
    ]);
    expect(keyPathsNamed({ headers: { Authorization: 'Bearer x', APIKEY: 'k' } }, SECRET_KEY_NAMES)).toEqual([
      ['headers', 'Authorization'],
      ['headers', 'APIKEY'],
    ]);
  });
});

describe('ProjectPatchSchema', () => {
  it('accepts a partial patch and rejects duplicate environment keys', () => {
    expect(ProjectPatchSchema.safeParse({ name: 'shop', color: null }).success).toBe(true);
    const env = { key: 'local', name: 'Local', tag: 'local' };
    expect(ProjectPatchSchema.safeParse({ environments: [env] }).success).toBe(true);
    expect(ProjectPatchSchema.safeParse({ environments: [env, { ...env, name: 'Again' }] }).success).toBe(
      false,
    );
  });
});
