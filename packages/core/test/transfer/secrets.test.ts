import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { mysqlDumpArgs } from '#core/transfer/backup/mysql';
import { pgDumpArgs } from '#core/transfer/backup/postgres';
import { runTool } from '#core/transfer/tools/run';
import {
  jobApplicationName,
  mysqlOptionFileText,
  pgEnvironment,
  withMysqlOptionFile,
} from '#core/transfer/tools/secrets';
import { setupTransfer } from './setup';

// Passwords never on a command line or in logs (WP 2.5 acceptance criterion 9): PGPASSWORD in the child's environment
// for Postgres, a 0600 option file passed with --defaults-extra-file for MySQL and MariaDB, deleted afterwards.

/** Random per run, so no other process on the machine can carry it by chance (a shell showing this file, say). */
const SECRET = randomUUID();
const PASSWORD = `pw "quoted" \\ ${SECRET}`;

const endpoint = {
  host: '127.0.0.1',
  port: 3306,
  socketPath: null,
  user: 'bob',
  password: PASSWORD,
  database: 'shop',
  ssl: { mode: 'verify-ca' as const, caFile: '/ca.pem', certFile: '/client.pem', keyFile: '/client.key' },
};

const backupOptions = {
  format: 'plain' as const,
  schemaOnly: false,
  dataOnly: false,
  includeTables: [],
  excludeTables: [],
  noOwner: false,
  noPrivileges: false,
  singleTransaction: true,
  routines: false,
  triggers: true,
  events: false,
  extraArgs: [],
};

describe('pgEnvironment', () => {
  it('passes the password, TLS settings and the job as libpq variables', () => {
    expect(pgEnvironment(endpoint, 'job-1')).toEqual({
      PGPASSWORD: PASSWORD,
      PGSSLMODE: 'verify-ca',
      PGSSLROOTCERT: '/ca.pem',
      PGSSLCERT: '/client.pem',
      PGSSLKEY: '/client.key',
      PGAPPNAME: jobApplicationName('job-1'),
    });
  });

  it("names the tool's session after its job, within Postgres's 63 bytes (WP 5.10, review of #198)", () => {
    const name = jobApplicationName('0191f0a0-0000-7000-8000-000000000001');
    expect(name).toContain('0191f0a0-0000-7000-8000-000000000001');
    expect(Buffer.byteLength(name, 'utf8')).toBeLessThanOrEqual(63);
    expect(jobApplicationName('a')).not.toBe(jobApplicationName('b'));
  });

  it('leaves the password out when there is none', () => {
    expect(
      pgEnvironment({ ...endpoint, password: null, ssl: { ...endpoint.ssl, mode: 'disable' } }, 'job-2'),
    ).toEqual({
      PGSSLMODE: 'disable',
      PGSSLROOTCERT: '/ca.pem',
      PGSSLCERT: '/client.pem',
      PGSSLKEY: '/client.key',
      PGAPPNAME: jobApplicationName('job-2'),
    });
  });
});

describe('MySQL option files', () => {
  it('quotes values and maps TLS for MySQL and MariaDB clients', () => {
    expect(mysqlOptionFileText(endpoint, 'mysql')).toBe(
      [
        '[client]',
        'user="bob"',
        `password="pw \\"quoted\\" \\\\ ${SECRET}"`,
        'host="127.0.0.1"',
        'port=3306',
        'protocol=TCP',
        'ssl-mode=VERIFY_CA',
        'ssl-ca="/ca.pem"',
        'ssl-cert="/client.pem"',
        'ssl-key="/client.key"',
        '',
      ].join('\n'),
    );
    const maria = mysqlOptionFileText(
      { ...endpoint, ssl: { ...endpoint.ssl, mode: 'verify-full' } },
      'mariadb',
    );
    expect(maria).toContain('\nssl\n');
    expect(maria).toContain('\nssl-verify-server-cert\n');
    expect(maria).not.toContain('ssl-mode');
    expect(
      mysqlOptionFileText({ ...endpoint, host: 'x', port: null, socketPath: '/run/mysqld.sock' }, 'mysql'),
    ).toContain('socket="/run/mysqld.sock"');
  });

  it('writes a 0600 file that is gone afterwards, even when the run fails', async () => {
    const { dir } = setupTransfer();
    let seen = '';
    await withMysqlOptionFile(dir, endpoint, 'mysql', (file) => {
      seen = file;
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readFileSync(file, 'utf8')).toContain(SECRET);
      return Promise.resolve();
    });
    expect(existsSync(seen)).toBe(false);
    await expect(
      withMysqlOptionFile(dir, endpoint, 'mysql', (file) => {
        seen = file;
        return Promise.reject(new Error('tool failed'));
      }),
    ).rejects.toThrow('tool failed');
    expect(existsSync(seen)).toBe(false);
  });
});

/** The command lines (POSIX `ps`) that contain `text`. */
const commandLinesWith = (text: string): string[] =>
  execFileSync('ps', ['-axww', '-o', 'args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n')
    .filter((line) => line.includes(text));

/**
 * A stand-in tool: records whether it got the password its way, then waits for the test's release file, so the
 * process listing is taken while it runs.
 */
function fakeTool(dir: string, name: string, source: string): string {
  const file = path.join(dir, `${name}.cjs`);
  const release = JSON.stringify(path.join(dir, 'release'));
  writeFileSync(
    file,
    `${source}\nconst wait = setInterval(() => { if (require('fs').existsSync(${release})) clearInterval(wait); }, 20);`,
  );
  return file;
}

const release = (dir: string): void => writeFileSync(path.join(dir, 'release'), '');

describe.skipIf(process.platform === 'win32')('process listing (acceptance criterion 9)', () => {
  it('pg_dump: the password is in the environment, never in the arguments', async () => {
    const { dir } = setupTransfer();
    const report = path.join(dir, 'report.txt');
    const tool = fakeTool(
      dir,
      'pg_dump',
      `require('fs').writeFileSync(${JSON.stringify(report)}, String(process.env.PGPASSWORD))`,
    );
    const marker = `marker-${Date.now()}`;
    const args = [
      tool,
      ...pgDumpArgs({ ...endpoint, user: marker }, 'shop', backupOptions, path.join(dir, 'out.sql')),
    ];
    const lines: string[] = [];
    const running = runTool({
      command: process.execPath,
      args,
      env: pgEnvironment(endpoint, 'job-3'),
      signal: new AbortController().signal,
      secrets: [PASSWORD],
      onOutput: (line) => lines.push(line),
    });
    await expect.poll(() => existsSync(report), { timeout: 5000 }).toBe(true);
    expect(commandLinesWith(marker)).toHaveLength(1);
    expect(commandLinesWith(SECRET)).toEqual([]);
    release(dir);
    await running;
    expect(readFileSync(report, 'utf8')).toBe(PASSWORD);
  });

  it('mysqldump: the password is in a 0600 option file, never in the arguments, and the file is removed', async () => {
    const { dir } = setupTransfer();
    const report = path.join(dir, 'report.txt');
    const tool = fakeTool(
      dir,
      'mysqldump',
      `const fs = require('fs');
       const arg = process.argv.find((a) => a.startsWith('--defaults-extra-file='));
       const file = arg.slice('--defaults-extra-file='.length);
       fs.writeFileSync(${JSON.stringify(report)}, JSON.stringify({ file, mode: fs.statSync(file).mode & 0o777, text: fs.readFileSync(file, 'utf8') }));`,
    );
    const marker = `marker-${Date.now()}`;
    await withMysqlOptionFile(dir, endpoint, 'mysql', async (optionFile) => {
      const running = runTool({
        command: process.execPath,
        args: [
          tool,
          ...mysqlDumpArgs(optionFile, endpoint, marker, backupOptions, path.join(dir, 'out.sql')),
        ],
        env: {},
        signal: new AbortController().signal,
        secrets: [PASSWORD],
        onOutput: () => undefined,
      });
      await expect.poll(() => existsSync(report), { timeout: 5000 }).toBe(true);
      expect(commandLinesWith(marker)).toHaveLength(1);
      expect(commandLinesWith(SECRET)).toEqual([]);
      release(dir);
      await running;
    });
    const seen = JSON.parse(readFileSync(report, 'utf8')) as { file: string; mode: number; text: string };
    expect(seen.mode).toBe(0o600);
    expect(seen.text).toContain(SECRET);
    expect(existsSync(seen.file)).toBe(false);
  });

  it('scrubs the password from tool output before it reaches the log', async () => {
    const lines: string[] = [];
    await runTool({
      command: process.execPath,
      args: ['-e', `console.error(${JSON.stringify(`password is ${PASSWORD}`)})`],
      env: {},
      signal: new AbortController().signal,
      secrets: [PASSWORD],
      onOutput: (line) => lines.push(line),
    });
    expect(lines).toEqual(['password is ***']);
  });
});
