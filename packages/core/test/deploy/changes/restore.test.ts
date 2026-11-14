import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import { brand } from '@suite/brand';
import type {
  BackupChangeRequest,
  DeployProjectSection,
  Project,
  Server,
  ServerBackupDump,
  ServerProbe,
} from '@suite/contracts';
import { afterAll, describe, expect, it } from 'vitest';

import type { LinkedEnvironment, PlannedOperation } from '#core/applets/deploy/changes/area';
import { backup } from '#core/applets/deploy/changes/areas/backup';
import {
  backupChecksScript,
  parseBackupChecks,
  parseBackupList,
  settingsOf,
  sqliteDump,
  type BackupChecks,
} from '#core/applets/deploy/changes/areas/backup-read';
import { bodyHash, stampHeader } from '#core/applets/deploy/changes/header';
import type { LiveFile } from '#core/applets/deploy/changes/read';
import { checkOperations } from '#core/applets/deploy/changes/script';
import { command } from '#core/applets/deploy/changes/templates';
import { shellQuote } from '#core/util/shell-quote';
import { asOperations } from '../provision/fixtures';

// WP 15.28 (2.67.0): restoring a server backup, and SQLite backups. A restore is the backup area's change set: one script
// the change set shows whole, run as root, that puts the Project environment's Laravel app into maintenance mode, dumps
// the database as it is now into `before-restore/`, then empties the database and loads the dump, and loads the dump it
// just took when that fails. It refuses a dump the backup doesn't have, an older one unless told, an app with no artisan
// and a disk that can't hold the dump it takes first. A SQLite backup copies a file of the app's with sqlite3's own
// backup, as the file's owner.

const exe = brand.executableName;
const LIB = `/usr/local/lib/${exe}`;
const ROOT = `/var/backups/${exe}`;
const FOLDER = `${ROOT}/nightly`;
const SCRIPT = `${LIB}/backup-nightly.sh`;
const RESTORE = `${LIB}/restore-nightly.sh`;
const DB_FILE = '/var/www/shop/shared/database/database.sqlite';

const server = { id: 'srv1', name: 'web-1', user: 'deploy', environment: 'production' } as Server;
const probe = {
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
  supported: true,
  services: [{ id: 'mysql', version: '8.0.39', installed: true, active: true }],
} as ServerProbe;
const environment: LinkedEnvironment = {
  project: { id: 'p1', name: 'Shop' } as Project,
  environment: { key: 'production', name: 'Production', tag: 'production' },
  settings: { path: '/var/www/shop' },
  section: {
    recipe: { strategy: 'releases', php: '8.3' },
    environments: {},
  } as unknown as DeployProjectSection,
};

const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T03:15:00.000Z`;
const dumpOf = (day: number, prefix = 'shop', extension = 'sql.gz'): ServerBackupDump => ({
  name: `${prefix}-202611${String(day).padStart(2, '0')}-031500.${extension}`,
  bytes: 2048,
  at: at(day),
});
const DUMPS = [dumpOf(14), dumpOf(13), dumpOf(12)];

/** Checks where the engines dump over their socket, the folders are root's alone, and a restore found its facts. */
function checks(restore: Partial<NonNullable<BackupChecks['restore']>> = {}): BackupChecks {
  const up = { tool: true, auth: true, databases: new Set(['shop']) };
  return {
    engines: { mysql: up, mariadb: up, postgresql: up },
    folders: new Map([
      [LIB, { kind: 'dir', uid: 0, mode: 0o755 }],
      [ROOT, { kind: 'dir', uid: 0, mode: 0o755 }],
      [FOLDER, { kind: 'dir', uid: 0, mode: 0o700 }],
    ]),
    listed: 'yes',
    freeKb: 1_000_000,
    lastDumps: new Map(),
    restore: { dumps: DUMPS, beforeRestore: [], artisan: true, ...restore },
  };
}

/** The backup's live script, as an install wrote it: its settings line says its engine and database. */
function backupScript(settings: string): Map<string, LiveFile> {
  const text = stampHeader(SCRIPT, `# settings: ${settings}\nset -Eeuo pipefail\n`, null);
  return new Map([[SCRIPT, { kind: 'file', text, hash: bodyHash(text) }]]);
}
const MYSQL = 'engine=mysql database=shop keep=7 schedule=daily at 03:15';

const RESTORE_REQUEST: Extract<BackupChangeRequest, { action: 'restore' }> = {
  area: 'backup',
  action: 'restore',
  slug: 'nightly',
  dump: DUMPS[0]!.name,
  beforeRestore: false,
  projectId: 'p1',
  environmentKey: 'production',
  olderAnyway: false,
};

function plan(
  request: BackupChangeRequest,
  options: { checks?: BackupChecks; settings?: string; probe?: ServerProbe } = {},
) {
  const planned = backup.plan({
    request,
    server,
    probe: options.probe ?? probe,
    privilege: 'sudo',
    environment: request.action === 'restore' ? environment : null,
    appUser: request.action === 'restore' ? 'deploy' : null,
    live: backupScript(options.settings ?? MYSQL),
    inspected: options.checks ?? checks(),
  });
  checkOperations(asOperations(planned.operations));
  return planned;
}

const restoreOf = (
  overrides: Partial<typeof RESTORE_REQUEST> = {},
  options: Parameters<typeof plan>[1] = {},
) => plan({ ...RESTORE_REQUEST, ...overrides }, options);
const scriptOf = (operations: readonly PlannedOperation[]) => {
  const file = operations.find((op) => op.kind === 'file' && op.path === RESTORE);
  return file?.kind === 'file' ? (file.body ?? '') : '';
};
const reasonOf = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return (error as { data?: { reason?: string } }).data?.reason ?? error;
  }
  throw new Error('It planned');
};
const parses = (script: string) => spawnSync('bash', ['-n'], { input: script }).status === 0;

describe('a restore', () => {
  it('runs one script of the backup’s own, as root and with no argument, at the destructive rung', () => {
    const { riskClass, operations, warnings } = restoreOf();
    expect(riskClass).toBe('destructive');
    expect(operations).toEqual([
      expect.objectContaining({ kind: 'file', path: RESTORE, mode: '0755' }),
      command('other', RESTORE),
    ]);
    expect(warnings).toEqual(['restoreLosesChanges', 'restoreAppDown']);
    expect(() =>
      checkOperations(asOperations([{ ...command('other', RESTORE), argv: [RESTORE, '--now'] }])),
    ).toThrow(/no argument/);
  });

  it('takes the app down, dumps the database first, and names nothing but checked values', () => {
    const script = scriptOf(restoreOf().operations);
    expect(script.split('\n')[0]).toBe('#!/bin/bash');
    expect(parses(script)).toBe(true);
    for (const line of [
      `folder='${FOLDER}'`,
      `dump="$folder/${DUMPS[0]!.name}"`,
      "artisan() { (cd -- '/var/www/shop/current' && runuser -u 'deploy' -- env PATH=",
      'artisan down --retry=60',
      'mysqldump --single-transaction --routines --events shop | gzip >"$before.partial"',
      'DROP DATABASE IF EXISTS \\`shop\\`',
      'load "$before"',
    ])
      expect(script, line).toContain(line);
    expect(script.indexOf('trap ')).toBeLessThan(script.indexOf('artisan down'));
    expect(script).not.toMatch(/password|passwd/i);
  });

  it('restores a dump a restore took first, from its own folder', () => {
    const before = dumpOf(15);
    const script = scriptOf(
      restoreOf({ dump: before.name, beforeRestore: true }, { checks: checks({ beforeRestore: [before] }) })
        .operations,
    );
    expect(script).toContain(`dump="$folder/before-restore/${before.name}"`);
  });

  it('restores an older dump only when told, and warns that it does', () => {
    const older = { dump: DUMPS[2]!.name };
    expect(reasonOf(() => restoreOf(older))).toBe('restoreNewerDumps');
    expect(restoreOf({ ...older, olderAnyway: true }).warnings).toEqual([
      'restoreLosesChanges',
      'restoreOlderDump',
      'restoreAppDown',
    ]);
    // A dump a restore took after it is newer too.
    expect(reasonOf(() => restoreOf({}, { checks: checks({ beforeRestore: [dumpOf(15)] }) }))).toBe(
      'restoreNewerDumps',
    );
  });

  it('refuses a dump that isn’t there, an app with no artisan, and a disk that can’t hold the first dump', () => {
    expect(reasonOf(() => restoreOf({ dump: 'shop-20200101-000000.sql.gz' }))).toBe('backupDumpMissing');
    expect(reasonOf(() => restoreOf({ beforeRestore: true }))).toBe('backupDumpMissing');
    expect(reasonOf(() => restoreOf({}, { checks: checks({ artisan: false }) }))).toBe('restoreNeedsLaravel');
    expect(reasonOf(() => restoreOf({}, { checks: { ...checks(), freeKb: 1 } }))).toBe('restoreDiskLow');
    const noDatabase = checks();
    noDatabase.engines.mysql = { tool: true, auth: true, databases: new Set() };
    expect(reasonOf(() => restoreOf({}, { checks: noDatabase }))).toBe('backupDatabaseMissing');
  });

  it('refuses a backup whose script says no engine it knows, and a backups folder others can write', () => {
    expect(() => restoreOf({}, { settings: 'engine=oracle database=shop keep=7 schedule=daily' })).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    const unsafe = checks();
    unsafe.folders.set(FOLDER, { kind: 'dir', uid: 1000, mode: 0o700 });
    expect(reasonOf(() => restoreOf({}, { checks: unsafe }))).toBe('notManaged');
  });

  it('renders each engine’s load as bash, and for MariaDB its own client', () => {
    const engines = {
      mariadb: ['engine=mariadb database=shop keep=7 schedule=daily', 'mariadb --no-defaults -- shop'],
      postgresql: [
        'engine=postgresql database=shop keep=7 schedule=daily',
        'DROP DATABASE IF EXISTS "shop" WITH (FORCE)',
      ],
      sqlite: [
        `engine=sqlite database=database keep=7 schedule=daily path=${DB_FILE}`,
        'gunzip -c -- "$1" | runuser -u "$owner" -- bash -c',
      ],
    } as const;
    for (const [engine, [settings, load]] of Object.entries(engines)) {
      const dumps = engine === 'sqlite' ? [dumpOf(14, 'database', 'sqlite3.gz')] : DUMPS;
      const script = scriptOf(
        restoreOf(
          { dump: dumps[0]!.name },
          {
            settings,
            checks: checks({ dumps }),
            probe: {
              ...probe,
              services: [{ ...probe.services[0]!, id: engine === 'sqlite' ? 'mysql' : engine }],
            },
          },
        ).operations,
      );
      expect(script, engine).toContain(load);
      expect(parses(script), engine).toBe(true);
    }
  });
});

describe('the restore script, run', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-restore-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  /** Stubs for root's tools: runuser runs what follows `--`; each logs what it was asked; mysql can fail a load. */
  function stubs(): string {
    const bin = path.join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    const tool = (name: string, body: string) => {
      writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`);
      chmodSync(path.join(bin, name), 0o755);
    };
    tool('runuser', 'while [ "$1" != -- ]; do shift; done; shift; exec "$@"');
    // GNU stat's owner, which a Mac's stat doesn't take: the app's user.
    tool('stat', 'if [ "$1" = -c ]; then echo deploy; else exec /usr/bin/stat "$@"; fi');
    tool('php', 'echo "php $*" >>"$LOG"');
    tool('mysqldump', 'echo "-- the database now"');
    tool(
      'mysql',
      [
        'case "$2" in',
        '  -NBe) echo "utf8mb4 utf8mb4_0900_ai_ci" ;;',
        '  -e) echo "mysql -e" >>"$LOG" ;;',
        '  --) text=$(cat); echo "load $text" >>"$LOG"',
        '      if [ -n "${FAIL_ONCE:-}" ] && [ ! -e "$FAIL_ONCE" ]; then touch "$FAIL_ONCE"; exit 1; fi ;;',
        'esac',
      ].join('\n'),
    );
    return bin;
  }

  /** The planned script, with the Server's folders and the app's PATH moved under this test's own folder. */
  function runnable(work: string, bin: string, script = scriptOf(restoreOf().operations)): string {
    const binPath = /env PATH=('[^']*')/.exec(script)?.[1] ?? '';
    return script
      .replaceAll(shellQuote(DB_FILE), shellQuote(path.join(work, 'database.sqlite')))
      .replaceAll(shellQuote(FOLDER), shellQuote(path.join(work, 'folder')))
      .replaceAll(shellQuote('/var/www/shop/current/artisan'), shellQuote(path.join(work, 'app', 'artisan')))
      .replaceAll(shellQuote('/var/www/shop/current'), shellQuote(path.join(work, 'app')))
      .replaceAll(binPath, shellQuote(bin));
  }

  function run(name: string, failOnce: boolean) {
    const bin = stubs();
    const work = path.join(root, name);
    mkdirSync(path.join(work, 'folder'), { recursive: true });
    mkdirSync(path.join(work, 'app'), { recursive: true });
    writeFileSync(path.join(work, 'app', 'artisan'), '');
    writeFileSync(path.join(work, 'folder', DUMPS[0]!.name), gzipSync('-- the dump'));
    const log = path.join(work, 'log');
    writeFileSync(log, '');
    const result = spawnSync('bash', ['-c', runnable(work, bin)], {
      encoding: 'utf8',
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        LOG: log,
        ...(failOnce ? { FAIL_ONCE: path.join(work, 'failed') } : {}),
      },
    });
    const before = readdirSync(path.join(work, 'folder', 'before-restore'));
    return {
      code: result.status,
      log: readFileSync(log, 'utf8').trim().split('\n'),
      before: before.map((file) =>
        gunzipSync(readFileSync(path.join(work, 'folder', 'before-restore', file))).toString(),
      ),
      partial: before.some((file) => file.endsWith('.partial')),
    };
  }

  it('loads the dump while the app is down, after keeping the database as it was', () => {
    const { code, log, before, partial } = run('ok', false);
    expect(code).toBe(0);
    expect(log).toEqual(['php artisan down --retry=60', 'mysql -e', 'load -- the dump', 'php artisan up']);
    expect(before).toEqual(['-- the database now\n']);
    expect(partial).toBe(false);
  });

  it('loads the database as it was when loading the dump fails, and brings the app up either way', () => {
    const { code, log } = run('failed', true);
    expect(code).toBe(1);
    expect(log).toEqual([
      'php artisan down --retry=60',
      'mysql -e',
      'load -- the dump',
      'mysql -e',
      'load -- the database now',
      'php artisan up',
    ]);
  });

  const sqlite = (work: string, statement: string) =>
    spawnSync('sqlite3', [path.join(work, 'database.sqlite'), statement], { encoding: 'utf8' }).stdout;

  it('restores a SQLite file as its owner, with root only piping to it, and keeps the file as it was', () => {
    const bin = stubs();
    const work = path.join(root, 'sqlite');
    mkdirSync(path.join(work, 'folder'), { recursive: true });
    mkdirSync(path.join(work, 'app'), { recursive: true });
    writeFileSync(path.join(work, 'app', 'artisan'), '');
    sqlite(work, 'create table orders (id integer primary key); insert into orders values (1);');
    // The dump, as the timer's script takes it: the owner's backup of the file, to stdout.
    const env = { PATH: `${bin}:/usr/bin:/bin`, LOG: path.join(work, 'log') };
    const settings = `engine=sqlite database=database keep=7 schedule=daily path=${DB_FILE}`;
    const dump = dumpOf(14, 'database', 'sqlite3.gz');
    const copied = spawnSync('bash', ['-c', sqliteDump(path.join(work, 'database.sqlite'))], { env });
    expect(copied.status).toBe(0);
    writeFileSync(path.join(work, 'folder', dump.name), gzipSync(copied.stdout));
    sqlite(work, 'insert into orders values (2);');
    writeFileSync(env.LOG, '');

    const script = scriptOf(
      restoreOf({ dump: dump.name }, { settings, checks: checks({ dumps: [dump] }) }).operations,
    );
    // Root opens no file the owner can change (review of #868): nothing of root's is handed over.
    expect(script).not.toContain('chown');
    const result = spawnSync('bash', ['-c', runnable(work, bin, script)], { encoding: 'utf8', env });
    expect(result.status, result.stderr).toBe(0);
    expect(sqlite(work, 'select group_concat(id) from orders;').trim()).toBe('1');
    expect(readFileSync(env.LOG, 'utf8')).toBe('php artisan down --retry=60\nphp artisan up\n');
    // The file as it was, both orders, is the dump the restore took first.
    const [before] = readdirSync(path.join(work, 'folder', 'before-restore'));
    writeFileSync(
      path.join(work, 'before.sqlite'),
      gunzipSync(readFileSync(path.join(work, 'folder', 'before-restore', before!))),
    );
    expect(
      spawnSync('sqlite3', [path.join(work, 'before.sqlite'), 'select group_concat(id) from orders;'], {
        encoding: 'utf8',
      }).stdout.trim(),
    ).toBe('1,2');
  });

  it('changes nothing when the dump isn’t there any more', () => {
    const bin = stubs();
    const work = path.join(root, 'gone');
    mkdirSync(path.join(work, 'folder'), { recursive: true });
    const result = spawnSync('bash', ['-c', runnable(work, bin)], {
      encoding: 'utf8',
      env: { PATH: `${bin}:/usr/bin:/bin`, LOG: path.join(work, 'log') },
    });
    expect(result.status).toBe(1);
    expect(existsSync(path.join(work, 'log'))).toBe(false);
    expect(existsSync(path.join(work, 'folder', 'before-restore'))).toBe(false);
  });
});

describe('a SQLite backup', () => {
  const INSTALL: Extract<BackupChangeRequest, { action: 'install' }> = {
    area: 'backup',
    action: 'install',
    slug: 'nightly',
    engine: 'sqlite',
    database: 'database',
    path: DB_FILE,
    schedule: 'daily at 03:15',
    keep: 7,
  };
  const sqlite = (file: NonNullable<BackupChecks['sqlite']>['file'], tool = true): BackupChecks => ({
    ...checks(),
    folders: new Map([
      [LIB, { kind: 'absent' }],
      [ROOT, { kind: 'absent' }],
    ]),
    listed: null,
    sqlite: { tool, file },
  });
  const installOf = (
    request: Partial<typeof INSTALL> = {},
    file = sqlite({ owner: 'deploy', type: 'file' }),
  ) =>
    backup.plan({
      request: { ...INSTALL, ...request },
      server,
      probe,
      privilege: 'sudo',
      environment: null,
      appUser: null,
      live: new Map(),
      inspected: file,
    });
  const bodyOf = (operations: readonly PlannedOperation[], end: string) => {
    const file = operations.find((op) => op.kind === 'file' && op.path.endsWith(end));
    return file?.kind === 'file' ? (file.body ?? '') : '';
  };

  it('copies the file as its owner with sqlite3’s own backup, into .sqlite3.gz dumps', () => {
    const { operations } = installOf();
    const script = bodyOf(operations, '/backup-nightly.sh');
    expect(parses(script)).toBe(true);
    expect(script.split('\n')[0]).toBe(
      `# settings: engine=sqlite database=database keep=7 schedule=daily at 03:15 path=${DB_FILE}`,
    );
    expect(script).toContain(`runuser -u "$(stat -c %U -- '${DB_FILE}')" -- bash -c`);
    expect(script).toContain('sqlite3 -init /dev/null -- "$1" ".backup $d/copy" >/dev/null');
    // Root opens no file the owner can change (review of #868): no temporary file of root's is handed over.
    expect(script).not.toContain('chown');
    expect(script).toContain('name="database-$(date -u +%Y%m%d-%H%M%S).sqlite3.gz"');
    expect(script).toContain("-name 'database-*.sqlite3.gz'");
    expect(settingsOf(script)).toEqual({
      engine: 'sqlite',
      database: 'database',
      keep: 7,
      schedule: 'daily at 03:15',
      path: DB_FILE,
    });
    const service = bodyOf(operations, '-backup-nightly.service');
    expect(service).toContain(`ReadWritePaths=${FOLDER} /var/www/shop/shared/database`);
    expect(service).toContain('ProtectHome=yes');
  });

  it('lets a unit see a file in a home folder, read-only but for the file’s own folder', () => {
    const service = bodyOf(installOf({ path: '/home/deploy/shop/database.sqlite' }).operations, '.service');
    expect(service).toContain('ProtectHome=read-only');
    expect(service).toContain(`ReadWritePaths=${FOLDER} /home/deploy/shop`);
  });

  it('needs sqlite3 and an app’s own plain file, and takes a path only for SQLite', () => {
    expect(reasonOf(() => installOf({}, sqlite({ owner: 'deploy', type: 'file' }, false)))).toBe(
      'toolMissing',
    );
    for (const file of [
      null,
      { owner: 'root', type: 'link' },
      { owner: 'deploy', type: 'other' },
      { owner: 'root', type: 'file' },
    ] as const)
      expect(
        reasonOf(() => installOf({}, sqlite(file))),
        JSON.stringify(file),
      ).toBe('backupFileMissing');
    expect(reasonOf(() => installOf({ path: '/etc/shadow.db' }))).toBe('unsafeValue');
    expect(reasonOf(() => installOf({ engine: 'mysql', database: 'shop' }))).toBe('unsafeValue');
  });

  it('checks the file as root, never following a link, and reads the owner as text it checks', () => {
    const marker = '0123456789abcdef0123456789abcdef';
    const script = backupChecksScript(marker, 'sudo', [], { sqlite: DB_FILE });
    expect(parses(script)).toBe(true);
    expect(script).toContain(`f='${DB_FILE}'`);
    expect(script.indexOf('r test -L "$f"')).toBeLessThan(script.indexOf('r test -f "$f"'));
    expect(() => backupChecksScript(marker, 'sudo', [], { sqlite: '/etc/shadow' })).toThrow();
    const say = (...fields: string[]) => `\u001e${marker}\u001f${fields.join('\u001f')}\n`;
    expect(
      parseBackupChecks(say('sqlite', 'tool', 'yes') + say('sqlite', 'file', 'deploy', 'file'), marker)
        .sqlite,
    ).toEqual({
      tool: true,
      file: { owner: 'deploy', type: 'file' },
    });
    expect(parseBackupChecks(say('sqlite', 'file', 'r$(id)', 'file'), marker).sqlite?.file?.owner).toBe(
      'root',
    );
  });

  it('lists a SQLite backup with its file, and every backup with the dumps restores took first', () => {
    const marker = '0123456789abcdef0123456789abcdef';
    const say = (...fields: string[]) => `\u001e${marker}\u001f${fields.join('\u001f')}\n`;
    const [listed] = parseBackupList(
      say('backup', 'nightly', `engine=sqlite database=database keep=7 schedule=daily path=${DB_FILE}`) +
        say('dump', 'nightly', 'database-20261114-031500.sqlite3.gz', '2048', '1794626100') +
        say('bdump', 'nightly', 'database-20261114-120000.sqlite3.gz', '4096', '1794657600'),
      marker,
    );
    expect(listed).toMatchObject({
      engine: 'sqlite',
      path: DB_FILE,
      dumps: [{ name: 'database-20261114-031500.sqlite3.gz', bytes: 2048 }],
      beforeRestore: [{ name: 'database-20261114-120000.sqlite3.gz', bytes: 4096 }],
    });
  });
});
