import { describe, expect, it } from 'vitest';

import {
  encodeFile,
  entityPath,
  forbiddenKeys,
  nestsDeeperThan,
  parseEntityName,
  parseManifest,
  SYNC_KDF,
  SYNC_LAYOUT,
} from '#core/sync/format';

// WP 5.20 plan §3.2: the sync folder's layout, manifest and entity envelope. Everything read from the folder is
// untrusted: names are matched before a path is built, and the manifest can't ask for more work than format 1 allows.

const SALT = 'AAAAAAAAAAAAAAAAAAAAAA';
const manifest = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    format: 'suite-sync',
    version: 1,
    createdAt: '2026-11-02T10:00:00.000Z',
    encryption: null,
    ...extra,
  });
const encryption = (kdf: Record<string, unknown> = {}) => ({
  ...SYNC_KDF,
  salt: SALT,
  verifier: 'AAAA',
  ...kdf,
});

describe('the manifest', () => {
  it('reads format 1 with no encryption, or with exactly the scrypt parameters of format 1', () => {
    expect(parseManifest(manifest(), null)).toMatchObject({ version: 1, encryption: null });
    expect(parseManifest(manifest({ encryption: encryption() }), 1)).toMatchObject({
      encryption: { kdf: 'scrypt', N: 131072, r: 8, p: 1 },
    });
  });

  it('a manifest asking for N 2^30, r 16 or p 4 is refused', () => {
    for (const kdf of [{ N: 2 ** 30 }, { r: 16 }, { p: 4 }, { kdf: 'argon2' }])
      expect(parseManifest(manifest({ encryption: encryption(kdf) }), null), JSON.stringify(kdf)).toEqual({
        reason: 'manifestInvalid',
      });
  });

  it('version 2 reads as formatTooNew', () => {
    expect(parseManifest(manifest({ version: 2 }), 1)).toEqual({ reason: 'formatTooNew' });
  });

  it('a version lower than the one pinned here, or none, is manifestInvalid', () => {
    expect(parseManifest(manifest({ version: 0 }), 1)).toEqual({ reason: 'manifestInvalid' });
    expect(parseManifest(manifest({ version: '1' }), null)).toEqual({ reason: 'manifestInvalid' });
  });

  it('refuses unknown keys, another format, broken JSON and a salt that is not 16 bytes of base64url', () => {
    for (const text of [
      manifest({ extra: true }),
      manifest({ format: 'other' }),
      '{"format":',
      manifest({ encryption: encryption({ salt: 'short' }) }),
      manifest({ encryption: encryption({ salt: `${SALT.slice(1)}/` }) }),
    ])
      expect(parseManifest(text, null), text).toEqual({ reason: 'manifestInvalid' });
  });
});

describe('names', () => {
  it('maps each kind to its folder and back, for ids SYNC_ID_PATTERN takes', () => {
    const id = '0191f0a0-0000-7000-8000-000000000001';
    for (const [kind, dir] of Object.entries(SYNC_LAYOUT)) {
      if (kind === 'setting') continue;
      expect(entityPath(kind as keyof typeof SYNC_LAYOUT, id)).toBe(`${dir}/${id}.json`);
      expect(parseEntityName(dir, `${id}.json`)).toEqual({ kind, id });
    }
  });

  it('settings are named by a key of SYNC_SETTING_KEYS, exactly', () => {
    expect(entityPath('setting', 'grid.fontSize')).toBe('settings/grid.fontSize.json');
    expect(parseEntityName('settings', 'grid.fontSize.json')).toEqual({
      kind: 'setting',
      id: 'grid.fontSize',
    });
    for (const key of ['transfer.toolPaths', 'snippets.library', 'Grid.FontSize', 'nope'])
      expect(parseEntityName('settings', `${key}.json`), key).toBeNull();
    expect(entityPath('setting', 'transfer.toolPaths')).toBeNull();
  });

  it('refuses paths, upper case, Windows device names and other extensions', () => {
    for (const name of [
      '../../x.json',
      'ABC.json',
      'con.json',
      'nul.json',
      'com1.json',
      'x.txt',
      'x.json.tmp',
      '.json',
    ])
      expect(parseEntityName('connections', name), name).toBeNull();
    expect(parseEntityName('elsewhere', 'abc.json')).toBeNull();
    expect(entityPath('connection', '../x')).toBeNull();
    expect(entityPath('connection', 'con')).toBeNull();
  });
});

describe('data', () => {
  it('names per-machine and secret keys, which make a file invalid', () => {
    expect(forbiddenKeys('connection', { name: 'prod', host: 'db' })).toEqual([]);
    expect(forbiddenKeys('connection', { name: 'prod', preConnect: [], updatedAt: 'x' }).sort()).toEqual([
      'preConnect',
      'updatedAt',
    ]);
    expect(forbiddenKeys('connection', { ssh: { hops: [{ host: 'h', password: 'p' }] } })).toEqual([
      'password',
    ]);
    // A setting's value is checked by its own schema, not by key names (keymap overrides name commands).
    expect(forbiddenKeys('setting', { 'tokens.show': { key: 'Mod+T' } })).toEqual([]);
  });
});

describe('depth', () => {
  // Review of #495, item 5: closing brackets first can't buy room for deeper nesting later.
  it('counts depth from zero, however many brackets close first', () => {
    expect(nestsDeeperThan(`${']'.repeat(100)}${'['.repeat(65)}`, 64)).toBe(true);
    expect(nestsDeeperThan(`${'['.repeat(64)}${']'.repeat(64)}`, 64)).toBe(false);
    expect(nestsDeeperThan('"[[[[" [', 2)).toBe(false);
  });
});

describe('bytes', () => {
  it('equal data gives equal bytes', () => {
    const a = encodeFile({ b: 1, a: { d: [1, 2], c: null } });
    const b = encodeFile({ a: { c: null, d: [1, 2] }, b: 1 });
    expect(a.equals(b)).toBe(true);
    expect(a.toString('utf8')).toBe('{"a":{"c":null,"d":[1,2]},"b":1}\n');
  });
});
