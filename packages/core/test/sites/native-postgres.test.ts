import { describe, expect, it } from 'vitest';

import type { NativeContext } from '#core/applets/sites/native/config';
import { postgres } from '#core/applets/sites/native/postgres';

// WP 13.17a (local sites Phase 3 plan §3.3; SITES-17): a native Postgres. An empty data folder is initialised with
// initdb (trust, no password: Q10), pg_hba.conf allows only loopback, the server binds 127.0.0.1 on the instance's
// port with its socket in the instance's run folder (none on Windows), and Stop is pg_ctl's fast shutdown.

const ctx = (platform: NodeJS.Platform = 'darwin'): NativeContext => ({
  id: 'postgres-18',
  kind: 'postgres',
  line: '18',
  version: '18.6',
  bin:
    platform === 'win32'
      ? 'C:\\data\\runtimes\\postgres\\18.6\\bin\\postgres.exe'
      : '/data/runtimes/postgres/18.6/bin/postgres',
  dir: '/data/sites/services/postgres-18',
  data: '/data/sites/services/postgres-18/data',
  run: '/data/sites/services/postgres-18/run',
  log: '/data/sites/services/postgres-18/logs/postgres-18.log',
  port: 5433,
  uiPort: null,
  platform,
});

describe('postgres', () => {
  it('initialises with initdb, trust auth for the postgres user, UTF-8 and no locale', () => {
    expect(postgres.init(ctx())).toEqual([
      [
        '/data/runtimes/postgres/18.6/bin/initdb',
        '-D',
        '/data/sites/services/postgres-18/data',
        '-U',
        'postgres',
        '-A',
        'trust',
        '-E',
        'UTF8',
        '--no-locale',
        '--no-instructions',
      ],
    ]);
    expect(postgres.init(ctx('win32'))?.[0]?.[0]).toBe('C:\\data\\runtimes\\postgres\\18.6\\bin\\initdb.exe');
  });

  it('writes a pg_hba.conf with only the three loopback lines', () => {
    const [hba, ...rest] = postgres.config(ctx());
    expect(rest).toEqual([]);
    expect(hba?.file).toBe('/data/sites/services/postgres-18/data/pg_hba.conf');
    const rules = (hba?.text ?? '').split('\n').filter((line) => line !== '' && !line.startsWith('#'));
    expect(rules).toEqual([
      'local all all trust',
      'host all all 127.0.0.1/32 trust',
      'host all all ::1/128 trust',
    ]);
  });

  it('has no Unix-socket line on Windows', () => {
    const [hba] = postgres.config(ctx('win32'));
    const rules = (hba?.text ?? '').split('\n').filter((line) => line !== '' && !line.startsWith('#'));
    expect(rules).toEqual(['host all all 127.0.0.1/32 trust', 'host all all ::1/128 trust']);
  });

  it('runs bound to 127.0.0.1 on the instance’s port, its socket in the run folder', () => {
    expect(postgres.run(ctx())).toEqual([
      '/data/runtimes/postgres/18.6/bin/postgres',
      '-D',
      '/data/sites/services/postgres-18/data',
      '-c',
      'listen_addresses=127.0.0.1',
      '-c',
      'port=5433',
      '-c',
      'unix_socket_directories=/data/sites/services/postgres-18/run',
    ]);
  });

  it('runs with no socket folder on Windows', () => {
    expect(postgres.run(ctx('win32')).at(-1)).toBe('unix_socket_directories=');
  });

  it('stops with pg_ctl’s fast shutdown, waiting up to 10 s', () => {
    expect(postgres.stop(ctx())).toEqual([
      '/data/runtimes/postgres/18.6/bin/pg_ctl',
      '-D',
      '/data/sites/services/postgres-18/data',
      'stop',
      '-m',
      'fast',
      '-w',
      '-t',
      '10',
    ]);
  });

  it('listens on 5432 when it is free', () => {
    expect(postgres.standard).toEqual({ port: 5432, uiPort: null });
  });
});
