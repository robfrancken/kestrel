import { createCipheriv, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { beekeeper } from '../../src/importers/beekeeper';
import { dbeaver } from '../../src/importers/dbeaver';
import { IMPORTERS } from '../../src/importers/registry';
import { sequelAce } from '../../src/importers/sequel-ace';
import { tableplus } from '../../src/importers/tableplus';
import { beekeeperDb, fixture, place, tempDir } from './helpers';

// DBeaver's documented default key for credentials-config.json: AES-128-CBC, the IV in the file's first 16 bytes.
const DBEAVER_KEY = Buffer.from('babb4a9f774ab853c96c2d653dfe544a', 'hex');

const CREDENTIALS = {
  'postgres-jdbc-1': { '#connection': { user: 'dw', password: 'warehouse-password' } },
  'mysql8-2': {
    '#connection': { user: 'shop', password: 'shop-password' },
    'network/ssh_tunnel': { user: 'tunnel', password: 'key-passphrase' },
  },
  'mariaDB-3': { '#connection': { user: 'reader' } },
};

function encrypt(json: unknown): Buffer {
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-128-cbc', DBEAVER_KEY, iv);
  return Buffer.concat([iv, cipher.update(JSON.stringify(json), 'utf8'), cipher.final()]);
}

/** A DBeaver folder with data-sources.json and `credentials` next to it. */
function dbeaverDir(credentials: Buffer): string {
  const dir = tempDir();
  place(fixture('dbeaver', 'data-sources.json'), path.join(dir, 'data-sources.json'));
  writeFileSync(path.join(dir, 'credentials-config.json'), credentials);
  return path.join(dir, 'data-sources.json');
}

describe('DBeaver credentials', () => {
  it('imports user names and passwords from credentials-config.json when secrets are included', async () => {
    const result = await dbeaver.read(dbeaverDir(encrypt(CREDENTIALS)), { includeSecrets: true });
    const warehouse = result.candidates.find((c) => c.name === 'Warehouse');
    const shop = result.candidates.find((c) => c.name === 'Shop over SSH');

    expect(warehouse).toMatchObject({ secretsIncluded: true, draft: { user: 'dw', secretPolicy: {} } });
    expect(result.secrets.get(warehouse?.key ?? '')).toEqual({ dbPassword: 'warehouse-password' });

    expect(shop?.draft.user).toBe('shop');
    expect(shop?.draft.ssh?.hops[0]?.user).toBe('tunnel');
    expect(result.secrets.get(shop?.key ?? '')).toEqual({
      dbPassword: 'shop-password',
      'sshPassphrase:0': 'key-passphrase',
    });
    expect(shop?.warnings.join(' ')).not.toMatch(/user name/i);
  });

  it('never puts a password in a candidate', async () => {
    const result = await dbeaver.read(dbeaverDir(encrypt(CREDENTIALS)), { includeSecrets: true });
    const json = JSON.stringify(result.candidates);
    for (const secret of ['warehouse-password', 'shop-password', 'key-passphrase'])
      expect(json).not.toContain(secret);
  });

  it('reports a connection with a user name but no password as not including secrets, asking for it', async () => {
    const result = await dbeaver.read(dbeaverDir(encrypt(CREDENTIALS)), { includeSecrets: true });
    const legacy = result.candidates.find((c) => c.name === 'Legacy Maria');
    expect(legacy).toMatchObject({ secretsIncluded: false, draft: { secretPolicy: { dbPassword: 'ask' } } });
    expect(result.secrets.has(legacy?.key ?? '')).toBe(false);
  });

  it('decrypts nothing without opt-in: an unreadable credentials file goes unnoticed', async () => {
    const result = await dbeaver.read(dbeaverDir(Buffer.from('garbage that is not ciphertext')), {
      includeSecrets: false,
    });
    expect(result.secrets.size).toBe(0);
    expect(result.candidates.every((c) => !c.secretsIncluded)).toBe(true);
    expect(result.candidates.find((c) => c.name === 'Warehouse')?.draft.user).toBeNull();
    expect(result.candidates.flatMap((c) => c.warnings).join(' ')).not.toMatch(/decrypt/i);
  });

  it('warns and asks when the credentials file cannot be decrypted', async () => {
    const result = await dbeaver.read(dbeaverDir(Buffer.from('garbage that is not ciphertext')), {
      includeSecrets: true,
    });
    expect(result.secrets.size).toBe(0);
    const warehouse = result.candidates.find((c) => c.name === 'Warehouse');
    expect(warehouse?.warnings.join(' ')).toMatch(/could not be decrypted/i);
    expect(warehouse?.draft.secretPolicy).toEqual({ dbPassword: 'ask' });
  });

  it('works without a credentials file', async () => {
    const result = await dbeaver.read(fixture('dbeaver', 'data-sources.json'), { includeSecrets: true });
    expect(result.secrets.size).toBe(0);
  });
});

describe('sources that keep secrets elsewhere', () => {
  it('never imports TablePlus, Sequel Ace or Beekeeper passwords, and asks for them', async () => {
    const reads = [
      tableplus.read(fixture('tableplus', 'Connections.plist'), { includeSecrets: true }),
      sequelAce.read(fixture('sequel-ace', 'Favorites.plist'), { includeSecrets: true }),
      beekeeper.read(beekeeperDb(), { includeSecrets: true }),
    ];
    for (const result of await Promise.all(reads)) {
      expect(result.secrets.size).toBe(0);
      for (const candidate of result.candidates.filter((c) => c.engine !== 'sqlite')) {
        expect(candidate.secretsIncluded).toBe(false);
        expect(candidate.draft.secretPolicy.dbPassword).toBe('ask');
      }
    }
  });

  it('says which sources can import passwords', () => {
    expect(
      Object.values(IMPORTERS)
        .filter((i) => i.readsSecrets)
        .map((i) => i.source),
    ).toEqual(['dbeaver']);
  });
});
