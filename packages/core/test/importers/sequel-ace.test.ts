import { describe, expect, it } from 'vitest';

import { parseKey } from '../../src/importers/common';
import { sequelAce } from '../../src/importers/sequel-ace';
import { fixture } from './helpers';

const read = (file = fixture('sequel-ace', 'Favorites.plist')) =>
  sequelAce.read(file, { includeSecrets: false });
const byName = async (name: string) => (await read()).candidates.find((c) => c.name === name);

describe('Sequel Ace importer', () => {
  it('reads favourites from the root and from nested groups', async () => {
    const { candidates } = await read();
    expect(candidates.map((c) => c.name)).toEqual([
      'Local MySQL',
      'Client via SSH',
      'Client TLS',
      'Socket',
      'Future type',
    ]);
    expect(parseKey(candidates[0]?.key ?? '').folders).toEqual([]);
    expect(parseKey(candidates[1]?.key ?? '')).toEqual({
      source: 'sequelAce',
      folders: ['Clients'],
      id: '102',
    });
  });

  it('maps a typical favourite as MySQL with its colour', async () => {
    expect((await byName('Local MySQL'))?.draft).toMatchObject({
      engine: 'mysql',
      host: '127.0.0.1',
      port: 3306,
      user: 'root',
      database: 'app',
      color: '#30A46C',
      environment: 'development',
      ssl: { mode: 'prefer' },
      secretPolicy: { dbPassword: 'ask' },
    });
  });

  it('maps SSH with a key file and an empty port as the default', async () => {
    const client = await byName('Client via SSH');
    expect(client?.draft).toMatchObject({
      host: 'db.internal',
      port: null,
      ssh: {
        hops: [
          {
            alias: null,
            host: 'ssh.example.com',
            port: 2200,
            user: 'tunnel',
            auth: 'key',
            keyFile: '/Users/me/.ssh/client_key',
          },
        ],
      },
    });
  });

  it('maps TLS with only the files that are enabled', async () => {
    expect((await byName('Client TLS'))?.draft.ssl).toEqual({
      mode: 'require',
      caFile: '/certs/ca.pem',
      certFile: '/certs/client.pem',
      keyFile: null,
    });
  });

  it('maps a socket connection', async () => {
    expect((await byName('Socket'))?.draft).toMatchObject({ socketPath: '/tmp/mysql.sock', host: null });
  });

  it('warns about an unknown connection type and treats it as TCP/IP', async () => {
    const future = await byName('Future type');
    expect(future?.draft).toMatchObject({ host: 'x.example.com', ssh: null });
    expect(future?.warnings.join(' ')).toMatch(/type 9/);
  });

  it('rejects a malformed file with INVALID_INPUT', async () => {
    await expect(read(fixture('sequel-ace', 'malformed.plist'))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(read(fixture('tableplus', 'Connections.plist'))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});
