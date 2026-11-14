import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import {
  BackupChangeRequestSchema,
  ServerChangeRequestSchema,
  type BackupChangeRequest,
  type Server,
  type ServerProbe,
  type ServerServiceId,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { afterAll, describe, expect, it } from 'vitest';

import type { PlannedOperation } from '#core/applets/deploy/changes/area';
import { AREAS } from '#core/applets/deploy/changes/areas';
import { backup } from '#core/applets/deploy/changes/areas/backup';
import {
  BACKUP_CHECKS_HEADER,
  BACKUP_LIST_HEADER,
  backupChecksScript,
  backupListScript,
  listBackups,
  parseBackupChecks,
  parseBackupList,
  type BackupChecks,
} from '#core/applets/deploy/changes/areas/backup-read';
import { bodyHash, stampHeader } from '#core/applets/deploy/changes/header';
import type { LiveFile } from '#core/applets/deploy/changes/read';
import { buildJobScript, checkOperations } from '#core/applets/deploy/changes/script';
import { jobFiles, jobRunDir } from '#core/applets/deploy/jobs/protocol';
import {
  command,
  isManagedPath,
  managedArea,
  managedMode,
  rootFile,
} from '#core/applets/deploy/changes/templates';
import { asOperations } from '../provision/fixtures';

// Backup timers (deploy Phase 4 plan §3.4, DEPLOY-41; review focus 4): a systemd timer through the change-set engine
// that dumps one database into a root-only folder on the Server and keeps the newest `keep` dumps. A dump uses root's
// unix_socket (MySQL, MariaDB) or peer authentication as postgres, so no field, unit or script holds a credential, and
// an engine whose admin login needs a password is refused (`backupNeedsSocketAuth`).

const exe = brand.executableName;
const SERVICE = `/etc/systemd/system/${exe}-backup-nightly.service`;
const TIMER = `/etc/systemd/system/${exe}-backup-nightly.timer`;
const SCRIPT = `/usr/local/lib/${exe}/backup-nightly.sh`;
const FOLDER = `/var/backups/${exe}/nightly`;
const LIB = `/usr/local/lib/${exe}`;
const ROOT = `/var/backups/${exe}`;
const MARKER = '0123456789abcdef0123456789abcdef';

const server = { id: 'srv1', name: 'web-1', user: 'deploy', environment: 'production' } as Server;

const probeWith = (id: ServerServiceId, state: { installed: boolean; active: boolean }): ServerProbe =>
  ({
    os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
    supported: true,
    services: [{ id, version: '8.0.39', ...state }],
  }) as ServerProbe;
const mysqlUp = probeWith('mysql', { installed: true, active: true });

/** A Server where each engine dumps over its socket, has the `shop` database, and no backup folder exists yet. */
function ready(overrides: Partial<BackupChecks['engines']> = {}): BackupChecks {
  const up = { tool: true, auth: true, databases: new Set(['shop', 'mysql']) };
  return {
    engines: { mysql: up, mariadb: up, postgresql: up, ...overrides },
    folders: new Map([
      [LIB, { kind: 'absent' }],
      [ROOT, { kind: 'absent' }],
    ]),
    listed: null,
    freeKb: null,
    lastDumps: new Map(),
  };
}

/** The checks once root listed the backups folder in full and found the backup's own folder, root's alone. */
function withFolder(state: BackupChecks['folders'] extends Map<string, infer S> ? S : never): BackupChecks {
  const checks = ready();
  checks.folders.set(ROOT, { kind: 'dir', uid: 0, mode: 0o755 });
  checks.folders.set(FOLDER, state);
  checks.listed = 'yes';
  return checks;
}

const INSTALL: Extract<BackupChangeRequest, { action: 'install' }> = {
  area: 'backup',
  action: 'install',
  slug: 'nightly',
  engine: 'mysql',
  database: 'shop',
  schedule: 'daily at 03:30',
  keep: 7,
};

const file = (text: string): LiveFile => ({ kind: 'file', text, hash: bodyHash(text) });

function plan(
  request: BackupChangeRequest,
  options: { probe?: ServerProbe; checks?: BackupChecks; live?: Map<string, LiveFile> } = {},
) {
  return backup.plan({
    request,
    server,
    probe: options.probe ?? mysqlUp,
    privilege: 'sudo',
    environment: null,
    appUser: null,
    live: options.live ?? new Map(),
    inspected: options.checks ?? ready(),
  });
}

const bodies = (operations: readonly PlannedOperation[]) =>
  new Map(operations.flatMap((op) => (op.kind === 'file' ? [[op.path, op.body]] : [])));
const argvs = (operations: readonly PlannedOperation[]) =>
  operations.flatMap((op) => (op.kind === 'command' ? [op.argv.join(' ')] : []));
const reasonOf = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return (error as { code?: string; data?: { reason?: string; field?: string } }).data ?? error;
  }
  throw new Error('It planned');
};

/** The installed files as the Server would have them after the install, each with its managed header. */
function installed(): Map<string, LiveFile> {
  return new Map(
    [...bodies(plan(INSTALL).operations)].map(([path, body]) => [
      path,
      file(stampHeader(path, body ?? '', null)),
    ]),
  );
}

describe('the backup area', () => {
  it('is the backup area of the change-set engine, and reads its three files', () => {
    expect(AREAS.backup).toBe(backup);
    expect(backup.reads(INSTALL, null)).toEqual({ paths: [SCRIPT, SERVICE, TIMER], appUser: false });
    expect(backup.reads({ area: 'backup', action: 'start', slug: 'nightly' }, null)).toEqual({
      paths: [SERVICE],
      appUser: false,
    });
  });

  it('installs the script, the service and the timer, enables the timer, and shows it as one job', () => {
    const planned = plan(INSTALL);
    expect(planned.riskClass).toBe('write');
    expect(
      planned.operations.map((op) => (op.kind === 'file' ? [op.path, op.mode] : argvs([op])[0])),
    ).toEqual([
      `install -d -m 0755 -- ${LIB}`,
      `install -d -m 0700 -- ${FOLDER}`,
      [SCRIPT, '0755'],
      [SERVICE, '0644'],
      [TIMER, '0644'],
      'systemctl daemon-reload',
      `systemctl enable --now ${exe}-backup-nightly.timer`,
    ]);
    for (const op of planned.operations)
      if (op.kind === 'file') expect([op.owner, op.group]).toEqual(['root', 'root']);
    const operations = asOperations(planned.operations);
    expect(() => checkOperations(operations)).not.toThrow();
    const job = buildJobScript({
      jobId: 'job_1',
      marker: MARKER,
      files: jobFiles(jobRunDir('/home/deploy', 'job_1')),
      lockDir: `/run/lock/${exe}-server`,
      by: 'Ada',
      privilege: 'sudo',
      operations,
    });
    // The folders are made in the files step, so the revert puts back what the files step wrote and reloads systemd.
    expect(job.steps).toEqual(['lock', 'verify', 'files', 'reload', 'commands', 'unlock']);
  });

  it('renders units hardened as §3.4 says, run as root on the schedule, writing only the backup folder', () => {
    const files = bodies(plan(INSTALL).operations);
    expect(files.get(SERVICE)).toBe(
      [
        '[Unit]',
        'Description=Backup nightly: a dump of shop',
        '',
        '[Service]',
        'Type=oneshot',
        'User=root',
        `ExecStart=/bin/bash ${SCRIPT}`,
        'Nice=10',
        'IOSchedulingClass=idle',
        'PrivateTmp=yes',
        'ProtectSystem=strict',
        'ProtectHome=yes',
        'NoNewPrivileges=yes',
        `ReadWritePaths=${FOLDER}`,
        '',
      ].join('\n'),
    );
    expect(files.get(TIMER)).toBe(
      [
        '[Unit]',
        'Description=Backup nightly: a dump of shop, daily at 03:30',
        '',
        '[Timer]',
        'OnCalendar=*-*-* 03:30:00',
        'Persistent=true',
        'RandomizedDelaySec=10min',
        '',
        '[Install]',
        'WantedBy=timers.target',
        '',
      ].join('\n'),
    );
  });

  it.each([
    ['hourly', 'OnCalendar=hourly'],
    ['daily', 'OnCalendar=daily'],
    ['daily at 00:05', 'OnCalendar=*-*-* 00:05:00'],
  ])('fires %s with %s', (schedule, line) => {
    expect(bodies(plan({ ...INSTALL, schedule }).operations).get(TIMER)).toContain(`\n${line}\n`);
  });

  it.each([
    ['mysql', 'mysqldump --single-transaction --routines --events shop'],
    ['mariadb', 'mariadb-dump --single-transaction --routines --events shop'],
    ['postgresql', 'runuser -u postgres -- pg_dump shop'],
  ] as const)(
    'dumps %s by socket or peer authentication, gzipped, renamed when whole, newest 7 kept',
    (engine, dump) => {
      const probe = probeWith(engine, { installed: true, active: true });
      const script = bodies(plan({ ...INSTALL, engine }, { probe }).operations).get(SCRIPT) ?? '';
      expect(script).toBe(
        [
          `# settings: engine=${engine} database=shop keep=7 schedule=daily at 03:30`,
          '# The dump logs in through the database’s own socket as its admin: nothing here is a secret.',
          'set -Eeuo pipefail',
          'umask 077',
          `folder=${FOLDER}`,
          'name="shop-$(date -u +%Y%m%d-%H%M%S).sql.gz"',
          `trap 'rm -f -- "$folder/.partial-$name"' EXIT`,
          `${dump} | gzip > "$folder/.partial-$name"`,
          'mv -f -- "$folder/.partial-$name" "$folder/$name"',
          `find "$folder" -maxdepth 1 -type f -name 'shop-*.sql.gz' -printf '%f\\n' | sort -r | tail -n +8 |`,
          '  while IFS= read -r old; do rm -f -- "$folder/$old"; done',
          '',
        ].join('\n'),
      );
    },
  );

  it('holds no credential: no request field takes one, and no unit or script has a password (review focus 4)', () => {
    for (const field of ['password', 'user', 'host', 'secret', 'credentials', 'url'])
      expect(BackupChangeRequestSchema.safeParse({ ...INSTALL, [field]: 'hunter2' }).success, field).toBe(
        false,
      );
    expect(ServerChangeRequestSchema.safeParse({ ...INSTALL, password: 'hunter2' }).success).toBe(false);
    for (const engine of ['mysql', 'mariadb', 'postgresql'] as const) {
      const probe = probeWith(engine, { installed: true, active: true });
      const text = [...bodies(plan({ ...INSTALL, engine }, { probe }).operations).values()].join('\n');
      expect(text, engine).not.toMatch(/passw|pgpass|mysql_pwd|--host|--user|\s-[hp](?!rintf)|@/i);
      expect(text, engine).not.toMatch(/\.my\.cnf|\.pgpass|defaults-file/);
    }
  });

  it('refuses an engine whose admin login needs a password: backupNeedsSocketAuth (review focus 4)', () => {
    const noSocket = { tool: true, auth: false, databases: new Set<string>() };
    expect(reasonOf(() => plan(INSTALL, { checks: ready({ mysql: noSocket }) }))).toEqual({
      reason: 'backupNeedsSocketAuth',
    });
    // The timer can't read root's home (ProtectHome=yes), so a password in its option file doesn't count (review of
    // #403, item 3), and the hint says so.
    let hint: unknown;
    try {
      plan(INSTALL, { checks: ready({ mysql: noSocket }) });
    } catch (error) {
      hint = (error as { hint?: unknown }).hint;
    }
    expect(hint).toContain('/root/.my.cnf');
    const postgres = probeWith('postgresql', { installed: true, active: true });
    expect(
      reasonOf(() =>
        plan(
          { ...INSTALL, engine: 'postgresql' },
          { probe: postgres, checks: ready({ postgresql: noSocket }) },
        ),
      ),
    ).toEqual({ reason: 'backupNeedsSocketAuth' });
  });

  it('refuses an engine that isn’t installed or running, a missing dump tool, and a database it doesn’t have', () => {
    expect(
      reasonOf(() => plan(INSTALL, { probe: probeWith('mysql', { installed: false, active: false }) })),
    ).toEqual({ reason: 'toolMissing' });
    expect(
      reasonOf(() => plan(INSTALL, { probe: probeWith('mysql', { installed: true, active: false }) })),
    ).toEqual({ reason: 'toolMissing' });
    expect(
      reasonOf(() => plan(INSTALL, { probe: probeWith('mariadb', { installed: true, active: true }) })),
    ).toEqual({ reason: 'toolMissing' });
    const noTool = { tool: false, auth: true, databases: new Set(['shop']) };
    expect(reasonOf(() => plan(INSTALL, { checks: ready({ mysql: noTool }) }))).toEqual({
      reason: 'toolMissing',
    });
    expect(reasonOf(() => plan({ ...INSTALL, database: 'orders' }))).toEqual({
      reason: 'backupDatabaseMissing',
    });
  });

  it.each([
    ['slug', { slug: 'nightly-fail' }],
    ['slug', { slug: 'Nightly' }],
    ['slug', { slug: '../etc' }],
    ['engine', { engine: 'oracle' }],
    ['database', { database: 'shop; rm -rf /' }],
    ['database', { database: 'shop\nExecStartPre=/bin/sh' }],
    ['schedule', { schedule: 'weekly' }],
    ['schedule', { schedule: 'daily at 24:00' }],
    ['schedule', { schedule: 'daily at 03:30\nOnCalendar=minutely' }],
    ['keep', { keep: 0 }],
    ['keep', { keep: 91 }],
    ['keep', { keep: 1.5 }],
  ])('refuses a %s it can’t write, rather than escaping it: %j', (field, change) => {
    expect(reasonOf(() => plan({ ...INSTALL, ...change } as BackupChangeRequest))).toEqual({
      reason: 'unsafeValue',
      field,
    });
  });

  it('leaves SQLite backups and restores to WP 15.28 (2.67.0)', () => {
    for (const request of [
      { ...INSTALL, engine: 'sqlite', path: '/var/www/shop/shared/database/database.sqlite' },
      {
        area: 'backup',
        action: 'restore',
        slug: 'nightly',
        dump: 'shop-20261028-033012.sql.gz',
        beforeRestore: false,
        projectId: 'p1',
        environmentKey: 'production',
        olderAnyway: false,
      },
    ] as BackupChangeRequest[])
      expect(() => plan(request)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
  });

  it.each([
    [LIB, { kind: 'link' }],
    [LIB, { kind: 'other' }],
    [LIB, { kind: 'dir', uid: 1000, mode: 0o755 }],
    [LIB, { kind: 'dir', uid: 0, mode: 0o775 }],
    [ROOT, { kind: 'link' }],
    [FOLDER, { kind: 'link' }],
    [FOLDER, { kind: 'dir', uid: 0, mode: 0o757 }],
  ] as const)('refuses %s when it is %j: root runs the script and owns the dumps (#343)', (path, state) => {
    const checks = ready();
    checks.folders.set(path, state);
    expect(reasonOf(() => plan(INSTALL, { checks }))).toEqual({ reason: 'notManaged' });
  });

  it('refuses a folder the checks couldn’t see, and takes root’s own', () => {
    const unseen = ready();
    unseen.folders.delete(LIB);
    expect(reasonOf(() => plan(INSTALL, { checks: unseen }))).toEqual({ reason: 'notManaged' });
    const ours = ready();
    for (const path of [LIB, ROOT, FOLDER]) ours.folders.set(path, { kind: 'dir', uid: 0, mode: 0o700 });
    ours.listed = 'yes';
    expect(() => plan(INSTALL, { checks: ours })).not.toThrow();
  });

  it.each(['no', 'cut', null] as const)(
    'refuses when root’s listing of the backups folder was %s: a folder it missed may be a link (review of #403)',
    (listed) => {
      const checks = withFolder({ kind: 'dir', uid: 0, mode: 0o700 });
      checks.folders.delete(FOLDER);
      checks.listed = listed;
      expect(reasonOf(() => plan(INSTALL, { checks }))).toEqual({ reason: 'notManaged' });
      checks.listed = 'yes';
      expect(() => plan(INSTALL, { checks })).not.toThrow();
    },
  );

  it('restarts the timer when it changes an installed backup, so its new schedule applies', () => {
    const changed = plan({ ...INSTALL, schedule: 'hourly' }, { live: installed() });
    expect(argvs(changed.operations).slice(-3)).toEqual([
      'systemctl daemon-reload',
      `systemctl enable --now ${exe}-backup-nightly.timer`,
      `systemctl restart ${exe}-backup-nightly.timer`,
    ]);
    expect(() => checkOperations(asOperations(changed.operations))).not.toThrow();
  });

  it('runs an installed backup now, and refuses one that isn’t there or isn’t its own', () => {
    const start = { area: 'backup', action: 'start', slug: 'nightly' } as const;
    expect(plan(start, { live: installed() })).toEqual({
      riskClass: 'execute',
      operations: [
        // --no-block: the job ends once the run starts, so the dump doesn't hold the Server's lock (review of #403,
        // item 4); the listing reports how it ended.
        {
          kind: 'command',
          argv: ['systemctl', 'start', '--no-block', `${exe}-backup-nightly.service`],
          why: 'start',
        },
      ],
    });
    expect(() => checkOperations(asOperations(plan(start, { live: installed() }).operations))).not.toThrow();
    expect(() => plan(start)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    const foreign = new Map([[SERVICE, file('[Service]\nExecStart=/bin/true\n')]]);
    expect(reasonOf(() => plan(start, { live: foreign }))).toEqual({ reason: 'notManaged' });
  });

  it('warns when the folder’s disk has less free space than twice the last dump, on an install or a run (§3.4)', () => {
    const start = { area: 'backup', action: 'start', slug: 'nightly' } as const;
    const remove = { area: 'backup', action: 'remove', slug: 'nightly', purge: false } as const;
    const checks = withFolder({ kind: 'dir', uid: 0, mode: 0o700 });
    checks.lastDumps.set(FOLDER, 6 * 1024 ** 3);
    checks.freeKb = 12 * 1024 ** 2 - 1;
    expect(plan(INSTALL, { checks }).warnings).toEqual(['backupDiskLow']);
    expect(plan(start, { checks, live: installed() }).warnings).toEqual(['backupDiskLow']);
    expect(plan(remove, { checks, live: installed() }).warnings).toEqual(['dataStays']);
    // Twice the last dump fits, the folder has no dump yet, another folder's dump, or df gave no answer: no warning.
    checks.freeKb = 12 * 1024 ** 2;
    expect(plan(INSTALL, { checks }).warnings).toBeUndefined();
    checks.freeKb = 1;
    checks.lastDumps.clear();
    checks.lastDumps.set(`${ROOT}/other`, 6 * 1024 ** 3);
    expect(plan(INSTALL, { checks }).warnings).toBeUndefined();
    checks.lastDumps.set(FOLDER, 6 * 1024 ** 3);
    checks.freeKb = null;
    expect(plan(start, { checks, live: installed() }).warnings).toBeUndefined();
  });

  it('removes a backup as its Undo: the timer off first, its files, systemd reloaded, and its dumps kept', () => {
    const removed = plan(
      { area: 'backup', action: 'remove', slug: 'nightly', purge: false },
      { live: installed() },
    );
    expect(removed.riskClass).toBe('write');
    expect(removed.warnings).toEqual(['dataStays']);
    expect(
      removed.operations.map((op) => (op.kind === 'file' ? [op.path, op.body] : argvs([op])[0])),
    ).toEqual([
      `systemctl disable --now ${exe}-backup-nightly.timer`,
      [SCRIPT, null],
      [SERVICE, null],
      [TIMER, null],
      'systemctl daemon-reload',
    ]);
    expect(() => checkOperations(asOperations(removed.operations))).not.toThrow();
  });

  it('purges the dumps only when asked, at the destructive rung', () => {
    const purged = plan(
      { area: 'backup', action: 'remove', slug: 'nightly', purge: true },
      { live: installed() },
    );
    expect(purged.riskClass).toBe('destructive');
    expect(purged.warnings).toBeUndefined();
    expect(argvs(purged.operations)).toContain(`rm -rf -- ${FOLDER}`);
    expect(() => checkOperations(asOperations(purged.operations))).not.toThrow();
  });

  it('refuses to remove a backup the Server doesn’t have', () => {
    expect(() => plan({ area: 'backup', action: 'remove', slug: 'nightly', purge: false })).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it('purges the dumps a plain remove kept: the rm -rf alone, at the destructive rung (review of #403, item 1)', () => {
    const purge = { area: 'backup', action: 'remove', slug: 'nightly', purge: true } as const;
    const kept = withFolder({ kind: 'dir', uid: 0, mode: 0o700 });
    const purged = plan(purge, { checks: kept });
    expect(purged).toEqual({
      riskClass: 'destructive',
      operations: [{ kind: 'command', argv: ['rm', '-rf', '--', FOLDER], why: 'remove' }],
    });
    expect(() => checkOperations(asOperations(purged.operations))).not.toThrow();
    // Without purge there is nothing left to remove; nor with it, once the folder is gone too.
    expect(() => plan({ ...purge, purge: false }, { checks: kept })).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    const listedEmpty = withFolder({ kind: 'dir', uid: 0, mode: 0o700 });
    listedEmpty.folders.delete(FOLDER);
    expect(() => plan(purge, { checks: listedEmpty })).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it.each([
    ['the backup’s folder is a link', withFolder({ kind: 'link' })],
    ['the backup’s folder isn’t root’s', withFolder({ kind: 'dir', uid: 1000, mode: 0o700 })],
    [
      'the backups folder is a link',
      (() => {
        const checks = withFolder({ kind: 'dir', uid: 0, mode: 0o700 });
        checks.folders.set(ROOT, { kind: 'link' });
        return checks;
      })(),
    ],
    [
      'root’s listing was cut short',
      (() => {
        const checks = withFolder({ kind: 'dir', uid: 0, mode: 0o700 });
        checks.folders.delete(FOLDER);
        checks.listed = 'cut';
        return checks;
      })(),
    ],
  ])('checks the folders before the purge’s rm -rf: refuses when %s', (_, checks) => {
    for (const live of [installed(), new Map<string, LiveFile>()])
      expect(
        reasonOf(() =>
          plan({ area: 'backup', action: 'remove', slug: 'nightly', purge: true }, { checks, live }),
        ),
      ).toEqual({ reason: 'notManaged' });
  });
});

describe.runIf(process.platform !== 'win32')('the backup scripts, as bash reads them', () => {
  const parses = (script: string) => spawnSync('bash', ['-n'], { input: script, encoding: 'utf8' });

  it('parses the dump script, the checks and the listing', () => {
    const probe = probeWith('postgresql', { installed: true, active: true });
    for (const script of [
      bodies(plan(INSTALL).operations).get(SCRIPT) ?? '',
      bodies(plan({ ...INSTALL, engine: 'postgresql' }, { probe }).operations).get(SCRIPT) ?? '',
      backupChecksScript(MARKER, 'sudo', ['mysql', 'mariadb', 'postgresql']),
      backupListScript(MARKER, 'root'),
    ])
      expect(parses(script)).toMatchObject({ status: 0, stderr: '' });
  });
});

describe('the backup files in the engine', () => {
  it('names each file’s area: backups’ and heartbeats’ service units by name, the rest by their pattern', () => {
    for (const path of [SERVICE, TIMER, SCRIPT]) {
      expect(isManagedPath(path), path).toBe(true);
      expect(managedArea(path), path).toBe('backup');
    }
    expect(managedMode(SCRIPT)).toBe('0755');
    expect(managedMode(SERVICE)).toBe('0644');
    expect(managedMode(TIMER)).toBe('0644');
    for (const path of [
      `/etc/systemd/system/${exe}-heartbeat-app.service`,
      `/etc/systemd/system/${exe}-heartbeat-app-fail.service`,
      `/etc/systemd/system/${exe}-heartbeat-app.timer`,
    ])
      expect(managedArea(path), path).toBe('heartbeat');
    expect(managedArea(`/etc/systemd/system/${exe}-swap.service`)).toBe('provision');
    for (const path of [
      `/usr/local/lib/${exe}/other.sh`,
      `/usr/local/lib/${exe}/backup-x-fail.sh`,
      '/usr/local/lib/other/backup-x.sh',
      `/etc/systemd/system/other-backup-x.timer`,
    ])
      expect(isManagedPath(path), path).toBe(false);
  });

  const other = (...argv: string[]) => asOperations([command('other', ...argv)]);

  it.each([
    ['systemctl', 'enable', '--now', `${exe}-backup-nightly.service`],
    ['systemctl', 'start', `${exe}-backup-nightly.timer`],
    ['systemctl', 'disable', '--now', 'nginx'],
    ['systemctl', 'start', `${exe}-backup-Nightly.service`],
    ['systemctl', 'start', `${exe}-backup-nightly.service`],
    ['systemctl', 'start', '--no-block', `${exe}-backup-nightly.timer`],
    ['systemctl', 'start', '--no-block', 'nginx'],
    ['systemctl', '--no-block', 'start', `${exe}-backup-nightly.service`],
    ['systemctl', 'restart', `${exe}-backup-x-fail.timer`],
    ['rm', '-rf', '--', `/var/backups/${exe}`],
    ['rm', '-rf', '--', `/var/backups/${exe}/../../etc`],
    ['rm', '-rf', `/var/backups/${exe}/nightly`],
    ['install', '-d', '-m', '0777', '--', FOLDER],
    ['install', '-d', '-m', '0755', '--', FOLDER],
    ['install', '-d', '-m', '0700', '--', `/var/backups/${exe}/a/b`],
    ['install', '-d', '-m', '0755', '--', '/usr/local/lib/other'],
  ])('allows backups only their exact argv: refuses %j', (...argv) => {
    expect(() => checkOperations(other(...argv))).toThrow(/only in the shapes/);
  });

  it('keeps the commands on one side of the files, but for the folders the files go in', () => {
    const folder = command('other', 'install', '-d', '-m', '0700', '--', FOLDER);
    const enable = command('enable', 'systemctl', 'enable', '--now', `${exe}-backup-nightly.timer`);
    const unit = rootFile(SERVICE, '');
    expect(checkOperations(asOperations([folder, unit, enable]))).toEqual(['files', 'files', 'after']);
    const stop = command('stop', 'systemctl', 'stop', 'nginx');
    expect(() => checkOperations(asOperations([stop, unit, enable]))).toThrow(/not both/);
  });

  it('reloads systemd without a validator, but nginx only after its check', () => {
    const unit = rootFile(SERVICE, '');
    const daemon = command('reload', 'systemctl', 'daemon-reload');
    const nginx = command('reload', 'systemctl', 'reload', 'nginx');
    expect(checkOperations(asOperations([unit, daemon]))).toEqual(['files', 'reload']);
    expect(() => checkOperations(asOperations([unit, daemon, nginx]))).toThrow(/validate them first/);
  });
});

describe('the backup checks', () => {
  const say = (...fields: string[]) => `\x1e${MARKER}\x1f${fields.join('\x1f')}\n`;

  it('reads only, as root, and checks only the engines the probe found', () => {
    const script = backupChecksScript(MARKER, 'sudo', ['mysql', 'postgresql']);
    expect(script.split('\n')[0]).toBe(BACKUP_CHECKS_HEADER);
    expect(script).toContain(`r() { sudo -n -- "$@"; }`);
    // Root's option files are ignored, as the timer can't read them (review of #403, item 3).
    expect(script).toContain(`mysql --no-defaults --connect-timeout=10 -NBe 'show databases'`);
    expect(backupChecksScript(MARKER, 'root', ['mariadb'])).toContain(
      `mariadb --no-defaults --connect-timeout=10 -NBe 'show databases'`,
    );
    // The backups folder is listed as root, never globbed as the login (review of #403, item 2).
    expect(script).toContain(`r find "$B" -mindepth 1 -maxdepth 1 -printf '%f\\0'`);
    expect(script).not.toContain(`for d in '${ROOT}'/*`);
    // The free space is the login's df on the backups folder, or the nearest folder above it that exists, and root
    // reads each backup folder's newest dump, without following a link (§3.4).
    expect(script).toContain(
      `say disk "$(df -Pk -- "$(nearest "$B")" 2>/dev/null | awk 'NR==2 {print $4}')"`,
    );
    expect(script).not.toContain('r df');
    expect(script).toContain(`r find "$B" -mindepth 2 -maxdepth 2 -type f -name '*.sql.gz'`);
    expect(script).toContain('runuser -u postgres -- psql -XAtq -c');
    expect(script).not.toContain('mariadb');
    expect(script).not.toMatch(/\b(?:rm|install|mkdir|chmod|chown|tee|mv)\b/);
  });

  it('parses each engine’s tool, socket login and databases, and each folder, and drops what doesn’t parse', () => {
    const checks = parseBackupChecks(
      [
        say('tool', 'mysql', 'yes'),
        say('auth', 'mysql', 'yes'),
        say('db', 'mysql', 'shop'),
        say('db', 'mysql', 'bad name'),
        say('db', 'mysql', 'x'.repeat(65)),
        say('tool', 'postgresql', ''),
        say('auth', 'postgresql', 'no'),
        say('auth', 'sqlite', 'yes'),
        say('folder', LIB, 'dir', '0 755'),
        say('folder', ROOT, 'absent'),
        say('folder', FOLDER, 'link'),
        say('folder', '/etc', 'dir', '0 755'),
        say('folder', `${ROOT}/x`, 'dir', 'zero'),
        say('listed', 'maybe'),
        say('listed', 'cut'),
        say('disk', '10485760'),
        say('dump', FOLDER, '2048'),
        say('dump', FOLDER, '4096'),
        say('dump', '/etc', '1'),
        say('dump', ROOT, '1'),
        say('dump', `${ROOT}/x`, '-1'),
        say('dump', `${ROOT}/y`, '7', 'extra'),
        'not framed\n',
      ].join(''),
      MARKER,
    );
    expect(checks.engines.mysql).toEqual({ tool: true, auth: true, databases: new Set(['shop']) });
    expect(checks.engines.postgresql).toEqual({ tool: false, auth: false, databases: new Set() });
    expect(checks.engines.mariadb).toEqual({ tool: false, auth: false, databases: new Set() });
    expect(checks.folders).toEqual(
      new Map([
        [LIB, { kind: 'dir', uid: 0, mode: 0o755 }],
        [ROOT, { kind: 'absent' }],
        [FOLDER, { kind: 'link' }],
      ]),
    );
    expect(checks.listed).toBe('cut');
    // The free space in KiB, and each backup folder's newest dump in bytes, as the first line names it.
    expect(checks.freeKb).toBe(10485760);
    expect(checks.lastDumps).toEqual(new Map([[FOLDER, 2048]]));
    expect(parseBackupChecks('', MARKER)).toMatchObject({ listed: null, freeKb: null, lastDumps: new Map() });
    for (const free of ['', '12G', '1e9', '-1', '1'.repeat(16), '10 20'])
      expect(parseBackupChecks(say('disk', free), MARKER).freeKb).toBeNull();
  });
});

describe.runIf(process.platform !== 'win32')('the backup checks’ folder listing, run by bash', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'backup-checks-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  // A fake sudo for the folder reads: the backups folder is a folder of root's, root's find lists `$ENTRIES` names
  // and exits `$FIND_EXIT`, its find of the dumps names three in b1 and b2, and the engine checks find nothing.
  writeFileSync(
    path.join(dir, 'sudo'),
    `#!/bin/bash
[ "$1" = -n ] && shift; [ "$1" = -- ] && shift
case "$1" in
  test) [ "$2" = -L ] && exit 1; exit 0 ;;
  stat) echo '0 700' ;;
  find) if [ "$3" = -mindepth ] && [ "$4" = 2 ]; then
      printf '%s\\037%s\\037%s\\n' "$2/b1" 1730000000.5 10 "$2/b1" 1730000100 20 "$2/b2" 1729999999 5; exit 0; fi
    for i in $(seq 1 "$ENTRIES"); do printf 'b%s\\0' "$i"; done; exit "$FIND_EXIT" ;;
  *) exit 1 ;;
esac
`,
  );
  chmodSync(path.join(dir, 'sudo'), 0o755);

  const listing = (entries: number, findExit = 0): BackupChecks => {
    const ran = spawnSync('bash', ['-s'], {
      input: backupChecksScript(MARKER, 'sudo', []),
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}:${process.env['PATH'] ?? ''}`,
        ENTRIES: String(entries),
        FIND_EXIT: String(findExit),
      },
    });
    expect(ran.status).toBe(0);
    return parseBackupChecks(ran.stdout, MARKER);
  };

  it('reports each folder root lists, and that the listing was whole', () => {
    const checks = listing(3);
    expect(checks.listed).toBe('yes');
    expect([...checks.folders.keys()]).toEqual([LIB, ROOT, `${ROOT}/b1`, `${ROOT}/b2`, `${ROOT}/b3`]);
    // df answers as the login, on the nearest folder that exists; each folder's newest dump is its own.
    expect(checks.freeKb).toBeGreaterThan(0);
    expect(checks.lastDumps).toEqual(
      new Map([
        [`${ROOT}/b1`, 20],
        [`${ROOT}/b2`, 5],
      ]),
    );
  });

  it('says so when the listing was cut short or failed', () => {
    expect(listing(101).listed).toBe('cut');
    expect(listing(100).listed).toBe('yes');
    expect(listing(2, 1).listed).toBe('no');
  }, 60_000); // each listed folder runs the fake sudo four times
});

describe('the backups listing', () => {
  const say = (...fields: string[]) => `\x1e${MARKER}\x1f${fields.join('\x1f')}\n`;
  const SETTINGS = 'engine=mysql database=shop keep=7 schedule=daily at 03:30';

  it('lists by root’s find in the fixed folder, reading nothing but the timers, scripts and systemd', () => {
    const script = backupListScript(MARKER, 'sudo');
    expect(script.split('\n')[0]).toBe(BACKUP_LIST_HEADER);
    expect(script).toContain(`r find "/var/backups/$X/$s" -maxdepth 1 -type f -name '*.sql.gz' -printf`);
    expect(script).not.toMatch(/\b(?:rm|install|mkdir|chmod|chown|tee|mv)\b/);
  });

  it('answers each backup with its settings, its next and last run, and its dumps newest first', () => {
    const backups = parseBackupList(
      [
        say('backup', 'nightly', SETTINGS),
        say('next', 'nightly', '@1793244600'),
        say('last', 'nightly', '@1793158200', 'success'),
        say('dump', 'nightly', 'shop-20261027-033012.sql.gz', '48213504', '1793071812.5'),
        say('dump', 'nightly', 'shop-20261028-033012.sql.gz', '48213999', '1793158212.25'),
        say('dump', 'nightly', '.partial-shop-20261028-040000.sql.gz', '12', '1761624000'),
        say('dump', 'nightly', 'shop-20261028-033012.sql.gz; rm', '1', '1'),
        say('backup', 'hourly', 'engine=postgresql database=app keep=3 schedule=hourly'),
        say('next', 'hourly', ''),
        say('last', 'hourly', '@1793156000', 'exit-code'),
        say('backup', 'broken', 'engine=mysql database=shop keep=900 schedule=daily'),
        say('backup', 'Bad', SETTINGS),
      ].join(''),
      MARKER,
    );
    expect(backups).toEqual([
      {
        slug: 'nightly',
        engine: 'mysql',
        database: 'shop',
        schedule: 'daily at 03:30',
        keep: 7,
        nextRunAt: '2026-10-29T03:30:00.000Z',
        lastRun: { at: '2026-10-28T03:30:00.000Z', ok: true },
        heartbeat: null,
        dumps: [
          { name: 'shop-20261028-033012.sql.gz', bytes: 48_213_999, at: '2026-10-28T03:30:12.250Z' },
          { name: 'shop-20261027-033012.sql.gz', bytes: 48_213_504, at: '2026-10-27T03:30:12.500Z' },
        ],
        path: null,
        beforeRestore: [],
      },
      {
        slug: 'hourly',
        engine: 'postgresql',
        database: 'app',
        schedule: 'hourly',
        keep: 3,
        nextRunAt: null,
        lastRun: { at: '2026-10-28T02:53:20.000Z', ok: false },
        heartbeat: null,
        dumps: [],
        path: null,
        beforeRestore: [],
      },
    ]);
  });

  it('caps the listing at 20 backups and 90 dumps each', () => {
    const lines = Array.from({ length: 25 }, (_, n) => say('backup', `b${n}`, SETTINGS));
    for (let n = 0; n < 120; n += 1)
      lines.push(
        say('dump', 'b0', `shop-20261028-${String(n).padStart(6, '0')}.sql.gz`, '1', String(1761600000 + n)),
      );
    const backups = parseBackupList(lines.join(''), MARKER);
    expect(backups).toHaveLength(20);
    expect(backups[0]?.dumps).toHaveLength(90);
  });

  it('reads over the session, and fails as TOOL_FAILED without the server’s own text', async () => {
    const session = (stdout: string, code: number) =>
      ({ exec: () => Promise.resolve({ stdout, stderr: 'secret stderr', code }) }) as unknown as SshSession;
    await expect(listBackups(session('', 0), 'sudo')).resolves.toEqual([]);
    await expect(listBackups(session('', 1), 'sudo')).rejects.toMatchObject({
      code: 'TOOL_FAILED',
      message: expect.not.stringContaining('secret') as unknown,
    });
  });
});
