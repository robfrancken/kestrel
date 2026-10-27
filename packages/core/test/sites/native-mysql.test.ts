import { describe, expect, it } from 'vitest';

import type { NativeContext } from '#core/applets/sites/native/config';
import { mysql } from '#core/applets/sites/native/mysql';

// WP 13.17b (local sites Phase 3 plan §3.3; SITES-17): a native MySQL. An empty data folder is initialised with
// --initialize-insecure (root with no password: Q10); the server reads only {brand}'s my.cnf, bound to 127.0.0.1 with
// the X Protocol off, LOAD DATA LOCAL off and file reads and writes kept to its own folder; on Windows no named pipe
// or shared memory either. Stop is mysqladmin's shutdown over TCP, and the user's MYSQL_ variables never reach it.

const ctx = (
  platform: NodeJS.Platform = 'darwin',
  run = '/data/sites/services/mysql-8.4/run',
): NativeContext =>
  platform === 'win32'
    ? {
        id: 'mysql-8.4',
        kind: 'mysql',
        line: '8.4',
        version: '8.4.13',
        bin: 'C:\\data\\runtimes\\mysql\\8.4.13\\bin\\mysqld.exe',
        dir: 'C:\\data\\sites\\services\\mysql-8.4',
        data: 'C:\\data\\sites\\services\\mysql-8.4\\data',
        run: 'C:\\data\\sites\\services\\mysql-8.4\\run',
        log: 'C:\\data\\sites\\services\\mysql-8.4\\logs\\mysql-8.4.log',
        port: 3307,
        uiPort: null,
        platform,
      }
    : {
        id: 'mysql-8.4',
        kind: 'mysql',
        line: '8.4',
        version: '8.4.13',
        bin: '/data/runtimes/mysql/8.4.13/bin/mysqld',
        dir: '/data/sites/services/mysql-8.4',
        data: '/data/sites/services/mysql-8.4/data',
        run,
        log: '/data/sites/services/mysql-8.4/logs/mysql-8.4.log',
        port: 3307,
        uiPort: null,
        platform,
      };

const settings = (text: string): string[] =>
  text.split('\n').filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith('['));

describe('mysql', () => {
  it('initialises with --initialize-insecure from no option file, on its own data and base folders', () => {
    expect(mysql.init(ctx())).toEqual([
      [
        '/data/runtimes/mysql/8.4.13/bin/mysqld',
        '--no-defaults',
        '--initialize-insecure',
        '--datadir=/data/sites/services/mysql-8.4/data',
        '--basedir=/data/runtimes/mysql/8.4.13',
      ],
    ]);
  });

  it('runs from its own my.cnf alone', () => {
    expect(mysql.run(ctx())).toEqual([
      '/data/runtimes/mysql/8.4.13/bin/mysqld',
      '--defaults-file=/data/sites/services/mysql-8.4/my.cnf',
    ]);
  });

  it('writes a my.cnf bound to 127.0.0.1 with the X Protocol and LOAD DATA LOCAL off', () => {
    const [cnf, ...rest] = mysql.config(ctx());
    expect(rest).toEqual([]);
    expect(cnf?.file).toBe('/data/sites/services/mysql-8.4/my.cnf');
    expect(cnf?.text.split('\n')).toContain('[mysqld]');
    expect(settings(cnf?.text ?? '')).toEqual([
      'basedir="/data/runtimes/mysql/8.4.13"',
      'datadir="/data/sites/services/mysql-8.4/data"',
      'bind-address=127.0.0.1',
      'port=3307',
      'socket="/data/sites/services/mysql-8.4/run/mysqld.sock"',
      'pid-file="/data/sites/services/mysql-8.4/run/mysqld.pid"',
      'local_infile=0',
      'secure_file_priv="/data/sites/services/mysql-8.4/files"',
      'mysqlx=OFF',
    ]);
    // root@localhost is the only account: with name resolution on, MySQL takes a loopback client for localhost.
    expect(cnf?.text).not.toContain('skip-name-resolve');
    expect(mysql.folders?.(ctx())).toEqual(['/data/sites/services/mysql-8.4/files']);
  });

  it('on Windows, has no socket, named pipe or shared memory, and writes paths with forward slashes', () => {
    const lines = settings(mysql.config(ctx('win32'))[0]?.text ?? '');
    expect(lines).toContain('datadir="C:/data/sites/services/mysql-8.4/data"');
    expect(lines).toContain('named_pipe=OFF');
    expect(lines).toContain('shared_memory=OFF');
    expect(lines.some((line) => line.startsWith('socket='))).toBe(false);
  });

  it('refuses a folder an option file can’t hold', () => {
    expect(() => mysql.config(ctx('darwin', '/data/a"b/run'))).toThrow();
    expect(() => mysql.config(ctx('darwin', '/data/a\nb/run'))).toThrow();
    // A backslash in a POSIX path is a character of its own.
    expect(settings(mysql.config(ctx('linux', '/data/a\\b/run'))[0]?.text ?? '')).toContain(
      'socket="/data/a\\\\b/run/mysqld.sock"',
    );
  });

  it('stops with mysqladmin’s shutdown over TCP, from no option file', () => {
    expect(mysql.stop(ctx())).toEqual([
      '/data/runtimes/mysql/8.4.13/bin/mysqladmin',
      '--no-defaults',
      '--protocol=TCP',
      '-h',
      '127.0.0.1',
      '-P',
      '3307',
      '-u',
      'root',
      'shutdown',
    ]);
    expect(mysql.stop(ctx('win32'))?.[0]).toBe('C:\\data\\runtimes\\mysql\\8.4.13\\bin\\mysqladmin.exe');
  });

  it('drops the MYSQL_ and MARIADB_ variables and the umask ones from its environment', () => {
    expect(
      mysql.env?.({
        PATH: '/usr/bin',
        MYSQL_PWD: 'secret',
        // Review of #355: mariadb-install-db picks the program that sets up the data folder by it.
        MYSQLD_BOOTSTRAP: '/tmp/evil',
        MYSQL_TCP_PORT: '3306',
        MYSQL_HOME: '/etc/mysql',
        MARIADB_HOME: '/etc/mysql',
        MYSQL_TEST_LOGIN_FILE: '/Users/dev/.mylogin.cnf',
        LIBMYSQL_ENABLE_CLEARTEXT_PLUGIN: '1',
        UMASK: '0666',
        UMASK_DIR: '0777',
      }),
    ).toEqual({ PATH: '/usr/bin' });
  });

  it('listens on 3306 when it is free', () => {
    expect(mysql.standard).toEqual({ port: 3306, uiPort: null });
  });
});
