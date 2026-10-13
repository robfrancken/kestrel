import { describe, expect, it } from 'vitest';

import { FORBIDDEN_FILE_KEYS, ProjectFileSchema, ProjectPatchSchema } from '../index';

// Suite integration design §3.2–§3.3: the committed project file.
const example = {
  version: 1,
  name: 'shop',
  environments: [
    { key: 'local', name: 'Local', tag: 'local' },
    { key: 'staging', name: 'Staging', tag: 'staging' },
    { key: 'production', name: 'Production', tag: 'production' },
  ],
  comet: {},
  outpost: {},
  airlock: {},
};

const issuePaths = (value: unknown) =>
  ProjectFileSchema.safeParse(value).error?.issues.map((issue) => issue.path) ?? [];

describe('ProjectFileSchema', () => {
  it('accepts the spec example and keeps applet sections and unknown keys', () => {
    const file = { ...example, airlock: { run: { steps: ['composer install'] } }, 'x-custom': 1 };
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
    expect(issuePaths({ ...example, comet: { remote: { Password: 'x' } } })).toEqual([
      ['comet', 'remote', 'Password'],
    ]);
    expect(issuePaths({ ...example, outpost: { sites: [{ name: 'a' }, { token: 't' }] } })).toEqual([
      ['outpost', 'sites', 1, 'token'],
    ]);
    for (const key of FORBIDDEN_FILE_KEYS)
      expect(issuePaths({ ...example, orbit: { [key.toUpperCase()]: 1 } }), key).toEqual([
        ['orbit', key.toUpperCase()],
      ]);
  });

  it('allows hostnames inside an applet section', () => {
    expect(ProjectFileSchema.safeParse({ ...example, orbit: { hostname: 'shop.example.com' } }).success).toBe(
      true,
    );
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
