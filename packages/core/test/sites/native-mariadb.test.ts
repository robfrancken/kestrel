import { describe, expect, it } from 'vitest';

import type { NativeContext } from '#core/applets/sites/native/config';
import { mariadb } from '#core/applets/sites/native/mariadb';

// WP 13.17b (local sites Phase 3 plan §3.3; SITES-17): a native MariaDB, as MySQL without the X Protocol. The data
// folder is set up by mariadb-install-db, root with no password (Q10) and no host name looked up; on Windows by its
// own mariadb-install-db.exe. Stop is mariadb-admin's shutdown over TCP.

const ctx = (platform: NodeJS.Platform = 'linux'): NativeContext =>
  platform === 'win32'
    ? {
        id: 'mariadb-11.8',
        kind: 'mariadb',
        line: '11.8',
        version: '11.8.9',
        bin: 'C:\\data\\runtimes\\mariadb\\11.8.9\\bin\\mariadbd.exe',
        dir: 'C:\\data\\sites\\services\\mariadb-11.8',
        data: 'C:\\data\\sites\\services\\mariadb-11.8\\data',
        run: 'C:\\data\\sites\\services\\mariadb-11.8\\run',
        log: 'C:\\data\\sites\\services\\mariadb-11.8\\logs\\mariadb-11.8.log',
        port: 3306,
        uiPort: null,
        platform,
      }
    : {
        id: 'mariadb-11.8',
        kind: 'mariadb',
        line: '11.8',
        version: '11.8.9',
        bin: '/data/runtimes/mariadb/11.8.9/bin/mariadbd',
        dir: '/data/sites/services/mariadb-11.8',
        data: '/data/sites/services/mariadb-11.8/data',
        run: '/data/sites/services/mariadb-11.8/run',
        log: '/data/sites/services/mariadb-11.8/logs/mariadb-11.8.log',
        port: 3306,
        uiPort: null,
        platform,
      };

describe('mariadb', () => {
  it('initialises with mariadb-install-db: root by its normal password, none set, no host name looked up', () => {
    expect(mariadb.init(ctx())).toEqual([
      [
        '/data/runtimes/mariadb/11.8.9/scripts/mariadb-install-db',
        '--no-defaults',
        '--datadir=/data/sites/services/mariadb-11.8/data',
        '--basedir=/data/runtimes/mariadb/11.8.9',
        '--auth-root-authentication-method=normal',
        '--skip-name-resolve',
      ],
    ]);
  });

  it('initialises on Windows with its own mariadb-install-db.exe', () => {
    expect(mariadb.init(ctx('win32'))).toEqual([
      [
        'C:\\data\\runtimes\\mariadb\\11.8.9\\bin\\mariadb-install-db.exe',
        '--datadir=C:\\data\\sites\\services\\mariadb-11.8\\data',
      ],
    ]);
  });

  it('runs from a my.cnf bound to 127.0.0.1, as MySQL’s but with no X Protocol to turn off', () => {
    expect(mariadb.run(ctx())).toEqual([
      '/data/runtimes/mariadb/11.8.9/bin/mariadbd',
      '--defaults-file=/data/sites/services/mariadb-11.8/my.cnf',
    ]);
    const text = mariadb.config(ctx())[0]?.text ?? '';
    expect(text).toContain('bind-address=127.0.0.1\n');
    expect(text).toContain('socket="/data/sites/services/mariadb-11.8/run/mariadbd.sock"\n');
    expect(text).toContain('local_infile=0\n');
    expect(text).not.toContain('mysqlx');
    const windows = mariadb.config(ctx('win32'))[0]?.text ?? '';
    expect(windows).toContain('named_pipe=OFF\n');
    expect(windows).toContain('shared_memory=OFF\n');
  });

  it('stops with mariadb-admin’s shutdown over TCP', () => {
    expect(mariadb.stop(ctx())).toEqual([
      '/data/runtimes/mariadb/11.8.9/bin/mariadb-admin',
      '--no-defaults',
      '--protocol=TCP',
      '-h',
      '127.0.0.1',
      '-P',
      '3306',
      '-u',
      'root',
      'shutdown',
    ]);
  });

  it('drops the same variables MySQL does', () => {
    expect(mariadb.env?.({ PATH: '/usr/bin', MYSQL_PWD: 'secret', MARIADB_HOME: '/etc' })).toEqual({
      PATH: '/usr/bin',
    });
  });
});
