import { brand } from '@suite/brand';
import {
  HeartbeatChangeRequestSchema,
  ServerChangeRequestSchema,
  type HeartbeatChangeRequest,
  type Server,
  type ServerProbe,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { describe, expect, it } from 'vitest';

import type { PlannedOperation } from '#core/applets/deploy/changes/area';
import { AREAS } from '#core/applets/deploy/changes/areas';
import { backup, backupService } from '#core/applets/deploy/changes/areas/backup';
import { parseBackupList, type BackupChecks } from '#core/applets/deploy/changes/areas/backup-read';
import {
  failUrl,
  heartbeat,
  heartbeatAppliedKey,
  heartbeatKey,
} from '#core/applets/deploy/changes/areas/heartbeat';
import {
  HEARTBEAT_LIST_HEADER,
  heartbeatListScript,
  listHeartbeatUnits,
  parseHeartbeatList,
} from '#core/applets/deploy/changes/areas/heartbeat-read';
import { bodyHash, stampHeader } from '#core/applets/deploy/changes/header';
import type { LiveFile } from '#core/applets/deploy/changes/read';
import {
  buildJobScript,
  checkOperations,
  isSecretFile,
  secretFileArgv,
} from '#core/applets/deploy/changes/script';
import { command, isManagedPath, rootFile } from '#core/applets/deploy/changes/templates';
import { jobFiles, jobRunDir } from '#core/applets/deploy/jobs/protocol';
import { asOperations } from '../provision/fixtures';

// Heartbeats (deploy Phase 4 plan §3.5, DEPLOY-42; review focus 5): a ping the Server's own systemd sends, every few
// minutes or after a backup, to a URL the user chose. The URL is a secret: no change set, diff, job log or record holds
// it. The area renders its units, which name only the root-only file curl reads the URL from, and hands the engine
// that file's text to write over stdin before the job (changes/plan.ts, jobs/secrets.ts).

const exe = brand.executableName;
const UNITS = '/etc/systemd/system';
const SERVICE = `${UNITS}/${exe}-heartbeat-app.service`;
const FAIL = `${UNITS}/${exe}-heartbeat-app-fail.service`;
const TIMER = `${UNITS}/${exe}-heartbeat-app.timer`;
const CONF = `/etc/${exe}/heartbeat-app.conf`;
const FAIL_CONF = `/etc/${exe}/heartbeat-app-fail.conf`;
const NIGHTLY = `${UNITS}/${exe}-backup-nightly.service`;
const WEEKLY = `${UNITS}/${exe}-backup-weekly.service`;
const PING = 'https://ping.example.com/5b2f8c1e-0d3a-4e6f-9a7b-1c2d3e4f5a6b';
const SECRET_PART = '5b2f8c1e';
const MARKER = '0123456789abcdef0123456789abcdef';

const server = { id: 'srv1', name: 'web-1', user: 'deploy', environment: 'production' } as Server;
const probe = {
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
  supported: true,
  services: [{ id: 'mysql', version: '8.0.39', installed: true, active: true }],
} as ServerProbe;

type Install = Extract<HeartbeatChangeRequest, { action: 'install' }>;
const EVERY: Install = { area: 'heartbeat', action: 'install', slug: 'app', every: 5 };
const AFTER: Install = { area: 'heartbeat', action: 'install', slug: 'app', after: 'nightly' };
const REMOVE: HeartbeatChangeRequest = { area: 'heartbeat', action: 'remove', slug: 'app' };
const START: HeartbeatChangeRequest = { area: 'heartbeat', action: 'start', slug: 'app' };

const file = (text: string): LiveFile => ({ kind: 'file', text, hash: bodyHash(text) });
const managed = (path: string, body: string): LiveFile => file(stampHeader(path, body, null));
/** A backup's service as the backup area renders it, pinging `pings` after it ends. */
const backupUnit = (slug: string, pings: string | null = null): LiveFile =>
  managed(`${UNITS}/${exe}-backup-${slug}.service`, backupService(slug, 'shop', pings));

function plan(
  request: HeartbeatChangeRequest,
  options: { url?: string | null; live?: Map<string, LiveFile>; applied?: string } = {},
) {
  const url = options.url === undefined ? PING : options.url;
  const applied =
    options.applied === undefined ? [] : [[heartbeatAppliedKey('app'), options.applied] as const];
  return heartbeat.plan({
    request,
    server,
    probe,
    privilege: 'sudo',
    environment: null,
    appUser: null,
    live: options.live ?? new Map(),
    secrets: new Map([...(url === null ? [] : [[heartbeatKey('app'), url] as const]), ...applied]),
  });
}

const bodies = (operations: readonly PlannedOperation[]) =>
  new Map(operations.flatMap((op) => (op.kind === 'file' ? [[op.path, op.body]] : [])));
const shown = (operations: readonly PlannedOperation[]) =>
  operations.map((op) =>
    op.kind === 'file'
      ? `${op.body === null ? 'remove' : 'write'} ${op.path}`
      : op.kind === 'command'
        ? op.argv.join(' ')
        : op.kind,
  );
const errorOf = (run: () => unknown): { code?: string; message?: string; data?: Record<string, unknown> } => {
  try {
    run();
  } catch (error) {
    return error as { code?: string; message?: string; data?: Record<string, unknown> };
  }
  throw new Error('It planned');
};
const jobOf = (
  operations: readonly PlannedOperation[],
  secrets: { path: string; isNew: boolean }[] = [],
  dropSecrets: string[] = [],
) =>
  buildJobScript({
    jobId: 'job_1',
    marker: MARKER,
    files: jobFiles(jobRunDir('/home/deploy', 'job_1')),
    lockDir: `/run/lock/${exe}-server`,
    by: 'Ada',
    privilege: 'sudo',
    operations: asOperations(operations),
    secrets,
    dropSecrets,
  });

describe('the heartbeat area', () => {
  it('is the heartbeat area of the engine: it reads its units, every backup’s service and its URL, never its file', () => {
    expect(AREAS.heartbeat).toBe(heartbeat);
    expect(heartbeat.reads(EVERY, null)).toEqual({
      paths: [SERVICE, FAIL, TIMER],
      appUser: false,
      backupUnits: true,
      secrets: ['heartbeat:app'],
    });
    expect(heartbeat.reads(AFTER, null).paths).toEqual([SERVICE, FAIL, TIMER, NIGHTLY]);
    expect(heartbeat.reads(START, null)).toEqual({
      paths: [SERVICE],
      appUser: false,
      secrets: ['heartbeat:app', 'heartbeat-applied:app'],
    });
    for (const path of [SERVICE, FAIL, TIMER]) expect(isManagedPath(path), path).toBe(true);
    // The files that hold the URL are never managed paths: no change set can show one.
    for (const path of [CONF, FAIL_CONF]) {
      expect(isManagedPath(path), path).toBe(false);
      expect(isSecretFile(path), path).toBe(true);
    }
  });

  it('takes no URL in its request: the contract has no field for one', () => {
    expect(ServerChangeRequestSchema.safeParse({ ...EVERY, url: PING }).success).toBe(false);
    expect(HeartbeatChangeRequestSchema.safeParse({ ...EVERY, secret: PING }).success).toBe(false);
  });

  it('refuses an install before its URL is set: heartbeatUrlMissing', () => {
    expect(errorOf(() => plan(EVERY, { url: null }))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'heartbeatUrlMissing' },
    });
  });

  it('pings every few minutes as a throwaway user, the URL only in its root-only file (review focus 5)', () => {
    const planned = plan(EVERY);
    expect(planned.riskClass).toBe('write');
    expect(shown(planned.operations)).toEqual([
      `write ${SERVICE}`,
      `write ${TIMER}`,
      'systemctl daemon-reload',
      `systemctl enable --now ${exe}-heartbeat-app.timer`,
    ]);
    const service = bodies(planned.operations).get(SERVICE) ?? '';
    for (const line of [
      'Type=oneshot',
      'DynamicUser=yes',
      `LoadCredential=ping:${CONF}`,
      // The answer goes nowhere: a custom endpoint's body never reaches the journal (security review of #416).
      'ExecStart=/usr/bin/curl --proto =https --proto-redir =https -fsS -m 10 --retry 3 -o /dev/null --config ${CREDENTIALS_DIRECTORY}/ping',
      'PrivateTmp=yes',
      'ProtectSystem=strict',
      'ProtectHome=yes',
      'NoNewPrivileges=yes',
    ])
      expect(service.split('\n'), line).toContain(line);
    expect(service).not.toMatch(/^User=/m);
    const timer = (bodies(planned.operations).get(TIMER) ?? '').split('\n');
    for (const line of [
      'OnBootSec=1min',
      'OnActiveSec=1min',
      'OnUnitActiveSec=5min',
      'WantedBy=timers.target',
    ])
      expect(timer, line).toContain(line);
    // The URL is the file's alone; the plan shows the host the Server reaches.
    expect(JSON.stringify(planned.operations)).not.toContain(SECRET_PART);
    expect(JSON.stringify(planned.operations)).not.toContain('ping.example.com');
    expect(planned.secretFiles).toEqual([{ path: CONF, text: `url = "${PING}"\n` }]);
    expect(planned.dropSecrets).toEqual([FAIL_CONF]);
    expect(planned.serverReaches).toEqual(['ping.example.com:443']);
    expect(() => checkOperations(asOperations(planned.operations))).not.toThrow();
    const job = jobOf(planned.operations, [{ path: CONF, isNew: true }], [FAIL_CONF]);
    expect(job.text).not.toContain(SECRET_PART);
    expect(job.text).toContain(`JOB_SECRETS=('${CONF}')`);
    expect(job.steps).toEqual(['lock', 'verify', 'files', 'reload', 'commands', 'unlock']);
  });

  it('names the host and port the Server reaches, never the path', () => {
    expect(plan(EVERY, { url: 'https://hc.example.net:8443/ping/abc' }).serverReaches).toEqual([
      'hc.example.net:8443',
    ]);
  });

  it('pings after a backup ends, and its fail unit pings <url>/fail when the backup fails', () => {
    const live = new Map([[NIGHTLY, backupUnit('nightly')]]);
    const planned = plan(AFTER, { live });
    expect(shown(planned.operations)).toEqual([
      `write ${SERVICE}`,
      `write ${FAIL}`,
      `write ${NIGHTLY}`,
      'systemctl daemon-reload',
    ]);
    const backupBody = bodies(planned.operations).get(NIGHTLY) ?? '';
    expect(backupBody).toBe(backupService('nightly', 'shop', 'app'));
    const unit = backupBody.split('\n');
    expect(unit.slice(0, unit.indexOf('[Service]'))).toEqual(
      expect.arrayContaining([
        `OnSuccess=${exe}-heartbeat-app.service`,
        `OnFailure=${exe}-heartbeat-app-fail.service`,
      ]),
    );
    expect(bodies(planned.operations).get(FAIL)).toContain(`LoadCredential=ping:${FAIL_CONF}`);
    expect(planned.secretFiles).toEqual([
      { path: CONF, text: `url = "${PING}"\n` },
      { path: FAIL_CONF, text: `url = "${PING}/fail"\n` },
    ]);
    expect(planned.dropSecrets).toEqual([]);
    expect(JSON.stringify(planned.operations)).not.toContain(SECRET_PART);
    expect(() => checkOperations(asOperations(planned.operations))).not.toThrow();
    // Both: a timer, and the pings after the backup.
    expect(shown(plan({ ...AFTER, every: 15 }, { live }).operations)).toEqual([
      `write ${SERVICE}`,
      `write ${FAIL}`,
      `write ${TIMER}`,
      `write ${NIGHTLY}`,
      'systemctl daemon-reload',
      `systemctl enable --now ${exe}-heartbeat-app.timer`,
    ]);
  });

  it('puts /fail at the end of the URL’s path, keeping its query', () => {
    expect(failUrl('https://hc.example.com/abc')).toBe('https://hc.example.com/abc/fail');
    expect(failUrl('https://hc.example.com/abc/')).toBe('https://hc.example.com/abc/fail');
    expect(failUrl('https://hc.example.com/abc?create=1')).toBe('https://hc.example.com/abc/fail?create=1');
  });

  it('refuses to follow a backup the Server doesn’t have, or one that isn’t {brand}’s', () => {
    expect(errorOf(() => plan(AFTER))).toMatchObject({ code: 'NOT_FOUND' });
    expect(errorOf(() => plan(AFTER, { live: new Map([[NIGHTLY, { kind: 'absent' }]]) }))).toMatchObject({
      code: 'NOT_FOUND',
    });
    const foreign = new Map([[NIGHTLY, file(backupService('nightly', 'shop', null))]]);
    expect(errorOf(() => plan(AFTER, { live: foreign }))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notManaged' },
    });
    // A unit edited past what the backup area renders: {brand} can't tell which database it dumps.
    const edited = new Map([[NIGHTLY, managed(NIGHTLY, '[Unit]\nDescription=something else\n')]]);
    expect(errorOf(() => plan(AFTER, { live: edited }))).toMatchObject({ data: { reason: 'notManaged' } });
  });

  it('moves to another backup: the one it followed stops pinging it, and another heartbeat’s stays', () => {
    const live = new Map([
      [NIGHTLY, backupUnit('nightly', 'app')],
      [WEEKLY, backupUnit('weekly')],
      [`${UNITS}/${exe}-backup-daily.service`, backupUnit('daily', 'db')],
      [SERVICE, managed(SERVICE, 'old')],
    ]);
    const planned = plan({ ...AFTER, after: 'weekly' }, { live });
    expect(bodies(planned.operations).get(NIGHTLY)).toBe(backupService('nightly', 'shop', null));
    expect(bodies(planned.operations).get(WEEKLY)).toBe(backupService('weekly', 'shop', 'app'));
    expect(bodies(planned.operations).has(`${UNITS}/${exe}-backup-daily.service`)).toBe(false);
  });

  it('stops following a backup: the backup stops pinging, and the fail unit and its file go', () => {
    const live = new Map([
      [NIGHTLY, backupUnit('nightly', 'app')],
      [SERVICE, managed(SERVICE, 'old')],
      [FAIL, managed(FAIL, 'old')],
    ]);
    const planned = plan(EVERY, { live });
    expect(shown(planned.operations)).toEqual([
      `write ${SERVICE}`,
      `remove ${FAIL}`,
      `write ${TIMER}`,
      `write ${NIGHTLY}`,
      'systemctl daemon-reload',
      `systemctl enable --now ${exe}-heartbeat-app.timer`,
    ]);
    expect(bodies(planned.operations).get(NIGHTLY)).toBe(backupService('nightly', 'shop', null));
    expect(planned.dropSecrets).toEqual([FAIL_CONF]);
  });

  it('turns its timer off before removing it, once it pings only after a backup', () => {
    const live = new Map([
      [NIGHTLY, backupUnit('nightly')],
      [SERVICE, managed(SERVICE, 'old')],
      [TIMER, managed(TIMER, 'old')],
    ]);
    const planned = plan(AFTER, { live });
    expect(shown(planned.operations)).toEqual([
      `systemctl disable --now ${exe}-heartbeat-app.timer`,
      `write ${SERVICE}`,
      `write ${FAIL}`,
      `remove ${TIMER}`,
      `write ${NIGHTLY}`,
      'systemctl daemon-reload',
    ]);
    expect(() => checkOperations(asOperations(planned.operations))).not.toThrow();
  });

  it('restarts its timer when it was there, so a new interval applies', () => {
    const live = new Map([[TIMER, managed(TIMER, 'old')]]);
    expect(shown(plan({ ...EVERY, every: 60 }, { live }).operations).slice(-2)).toEqual([
      `systemctl enable --now ${exe}-heartbeat-app.timer`,
      `systemctl restart ${exe}-heartbeat-app.timer`,
    ]);
  });

  it('removes a heartbeat as its Undo: the timer off, its units, the backup it followed, and both its files', () => {
    const live = new Map([
      [NIGHTLY, backupUnit('nightly', 'app')],
      [SERVICE, managed(SERVICE, 'old')],
      [FAIL, managed(FAIL, 'old')],
      [TIMER, managed(TIMER, 'old')],
    ]);
    const planned = plan(REMOVE, { live, url: null });
    expect(planned.riskClass).toBe('write');
    expect(shown(planned.operations)).toEqual([
      `systemctl disable --now ${exe}-heartbeat-app.timer`,
      `remove ${SERVICE}`,
      `remove ${FAIL}`,
      `remove ${TIMER}`,
      `write ${NIGHTLY}`,
      'systemctl daemon-reload',
    ]);
    expect(planned.secretFiles ?? []).toEqual([]);
    expect(planned.dropSecrets).toEqual([CONF, FAIL_CONF]);
    expect(() => checkOperations(asOperations(planned.operations))).not.toThrow();
    expect(errorOf(() => plan(REMOVE))).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('sends a test ping: its service started and waited for, at the execute rung', () => {
    const live = new Map([[SERVICE, managed(SERVICE, 'old')]]);
    const applied = plan(EVERY).keepOnSuccess?.[0]?.value ?? '';
    const planned = plan(START, { live, applied });
    expect(planned.riskClass).toBe('execute');
    expect(shown(planned.operations)).toEqual([`systemctl start ${exe}-heartbeat-app.service`]);
    expect(planned.serverReaches).toEqual(['ping.example.com:443']);
    expect(planned.keepOnSuccess).toBeUndefined();
    expect(() => checkOperations(asOperations(planned.operations))).not.toThrow();
    expect(errorOf(() => plan(START))).toMatchObject({ code: 'NOT_FOUND' });
    expect(errorOf(() => plan(START, { live: new Map([[SERVICE, file('[Service]\n')]]) }))).toMatchObject({
      data: { reason: 'notManaged' },
    });
  });

  it('keeps a salted digest of the URL an install wrote, once its job succeeds, and a remove forgets it and the URL', () => {
    const kept = plan(EVERY).keepOnSuccess;
    expect(kept).toEqual([{ key: 'heartbeat-applied:app', value: expect.any(String) as unknown }]);
    const digest = kept?.[0]?.value ?? '';
    expect(digest).not.toContain(SECRET_PART);
    expect(digest).not.toContain('example.com');
    // Salted: the same URL keeps another digest each time, so equal URLs don't look alike.
    expect(plan(EVERY).keepOnSuccess?.[0]?.value).not.toBe(digest);
    const live = new Map([[SERVICE, managed(SERVICE, 'old')]]);
    // The URL goes too once the remove succeeded (2.41.0, the review of #416), so the heartbeat leaves the list.
    expect(plan(REMOVE, { live, url: null }).keepOnSuccess).toEqual([
      { key: 'heartbeat-applied:app', value: null },
      { key: 'heartbeat:app', value: null },
    ]);
  });

  it('leaves a test ping’s hosts empty while the URL the core holds isn’t the one applied: a Replace not installed', () => {
    const live = new Map([[SERVICE, managed(SERVICE, 'old')]]);
    const applied = plan(EVERY).keepOnSuccess?.[0]?.value ?? '';
    // Replace typed a new URL, and its install was never applied.
    expect(plan(START, { live, applied, url: 'https://other.example.com/x' }).serverReaches).toEqual([]);
    // No job the core saw wrote one: it can't say where the Server pings.
    expect(plan(START, { live }).serverReaches).toEqual([]);
    expect(plan(START, { live, applied: 'not a digest' }).serverReaches).toEqual([]);
  });

  it.each([
    'http://ping.example.com/x',
    'https://ping.example.com/x"\nurl = "https://evil.example.com/',
    'https://ping.example.com/x\\y',
    'https://user:pw@ping.example.com/x',
    'https://ping.example.com/x#frag',
    'not a url',
  ])(
    'checks the stored URL again where it meets curl’s config: refuses %j, naming the field, never the value',
    (url) => {
      const error = errorOf(() => plan(EVERY, { url }));
      expect(error).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsafeValue', field: 'url' } });
      expect(JSON.stringify(error)).not.toContain('example.com/x');
      expect(JSON.stringify(error)).not.toContain('evil');
    },
  );
});

describe('a backup with a heartbeat', () => {
  const ready: BackupChecks = {
    engines: {
      mysql: { tool: true, auth: true, databases: new Set(['shop']) },
      mariadb: { tool: true, auth: true, databases: new Set() },
      postgresql: { tool: true, auth: true, databases: new Set() },
    },
    folders: new Map([
      [`/usr/local/lib/${exe}`, { kind: 'absent' }],
      [`/var/backups/${exe}`, { kind: 'absent' }],
    ]),
    listed: null,
    freeKb: null,
    lastDumps: new Map(),
  };
  const install = (live: Map<string, LiveFile>) =>
    backup.plan({
      request: {
        area: 'backup',
        action: 'install',
        slug: 'nightly',
        engine: 'mysql',
        database: 'shop',
        schedule: 'daily',
        keep: 7,
      },
      server,
      probe,
      privilege: 'sudo',
      environment: null,
      appUser: null,
      live,
      inspected: ready,
    });

  it('keeps the OnSuccess= and OnFailure= lines when the backup changes', () => {
    const live = new Map([[NIGHTLY, backupUnit('nightly', 'app')]]);
    expect(bodies(install(live).operations).get(NIGHTLY)).toBe(backupService('nightly', 'shop', 'app'));
    expect(bodies(install(new Map()).operations).get(NIGHTLY)).toBe(backupService('nightly', 'shop', null));
    expect(backupService('nightly', 'shop', null)).not.toMatch(/OnSuccess|OnFailure/);
  });

  it('lists the heartbeat its service pings after each run', () => {
    const say = (...fields: string[]) => `\u001e${MARKER}\u001f${fields.join('\u001f')}\n`;
    const settings = 'engine=mysql database=shop keep=7 schedule=daily';
    const output = [
      say('backup', 'nightly', settings),
      say('ping', 'nightly', `${exe}-heartbeat-app.service`),
      say('backup', 'weekly', settings),
      say('ping', 'weekly', 'other.service'),
    ].join('');
    expect(parseBackupList(output, MARKER).map((found) => [found.slug, found.heartbeat])).toEqual([
      ['nightly', 'app'],
      ['weekly', null],
    ]);
  });
});

describe('the heartbeat commands in the engine', () => {
  const other = (...argv: string[]) => asOperations([command('other', ...argv)]);

  it.each([
    ['systemctl', 'enable', '--now', `${exe}-heartbeat-app.timer`],
    ['systemctl', 'disable', '--now', `${exe}-heartbeat-app.timer`],
    ['systemctl', 'restart', `${exe}-heartbeat-app.timer`],
    ['systemctl', 'start', `${exe}-heartbeat-app.service`],
  ])('allows %j', (...argv) => {
    expect(() => checkOperations(other(...argv))).not.toThrow();
  });

  it.each([
    ['systemctl', 'start', `${exe}-heartbeat-app.timer`],
    ['systemctl', 'start', `${exe}-heartbeat-app-fail.service`],
    ['systemctl', 'start', `${exe}-heartbeat-App.service`],
    ['systemctl', 'enable', '--now', `${exe}-heartbeat-app.service`],
    ['systemctl', 'restart', `${exe}-heartbeat-app.service`],
    ['systemctl', 'start', `${exe}-backup-nightly.service`],
    ['rm', '-f', '--', CONF],
    ['install', '-m', '0600', '-o', 'root', '-g', 'root', '/dev/null', CONF],
    ['tee', '--', CONF],
  ])('refuses %j in a change set', (...argv) => {
    expect(() => checkOperations(other(...argv))).toThrow();
  });

  it('never writes a heartbeat’s file as a managed file: the contract has no such path', () => {
    expect(() => checkOperations(asOperations([rootFile(CONF, `url = "${PING}"\n`)]))).toThrow();
  });

  it('writes a heartbeat’s file beside it, then moves it in place, and only at a heartbeat’s path', () => {
    expect(secretFileArgv(CONF)).toEqual({
      empty: ['install', '-m', '0600', '-o', 'root', '-g', 'root', '/dev/null', `${CONF}.new`],
      fill: ['tee', '--', `${CONF}.new`],
      move: ['mv', '-f', '--', `${CONF}.new`, CONF],
      discard: ['rm', '-f', '--', `${CONF}.new`],
      remove: ['rm', '-f', '--', CONF],
    });
    // The file beside it is a heartbeat's file too, but never one argv is built for.
    expect(isSecretFile(`${CONF}.new`)).toBe(true);
    expect(() => secretFileArgv(`${CONF}.new`)).toThrow();
    for (const path of [
      `/etc/${exe}/provision.conf`,
      `/etc/${exe}/heartbeat-App.conf`,
      `/etc/${exe}/heartbeat-x-fail-fail.conf`,
      `/etc/${exe}/heartbeat-../shadow.conf`,
      `/etc/${exe}/sub/heartbeat-app.conf`,
      '/etc/other/heartbeat-app.conf',
      '/etc/shadow',
      `/etc/${exe}/heartbeat-app.conf.new.new`,
      `/etc/${exe}/heartbeat-app.new`,
    ]) {
      expect(isSecretFile(path), path).toBe(false);
      expect(() => secretFileArgv(path), path).toThrow();
    }
  });

  it('checks each file the job is handed: a heartbeat’s only', () => {
    const reload = [command('reload', 'systemctl', 'daemon-reload')];
    expect(() => jobOf(reload, [{ path: '/etc/shadow', isNew: false }])).toThrow();
    expect(() => jobOf(reload, [], ['/etc/shadow'])).toThrow();
    // A Replace changes no unit: the job still checks the file the core wrote.
    expect(jobOf(reload, [{ path: CONF, isNew: false }]).steps).toEqual([
      'lock',
      'verify',
      'reload',
      'unlock',
    ]);
  });
});

describe('the heartbeats listing', () => {
  const say = (...fields: string[]) => `\u001e${MARKER}\u001f${fields.join('\u001f')}\n`;

  it('reads only the units, as the login: no root, and never a heartbeat’s file', () => {
    const script = heartbeatListScript(MARKER);
    expect(script.split('\n')[0]).toBe(HEARTBEAT_LIST_HEADER);
    expect(script).not.toMatch(/sudo|\.conf/);
  });

  it('answers each installed heartbeat with its interval, and the backup each pings after', () => {
    const output = [
      say('heartbeat', 'app', '5min'),
      say('heartbeat', 'db', ''),
      say('heartbeat', 'odd', '7min'),
      say('heartbeat', 'Bad', '5min'),
      say('after', 'nightly', `${exe}-heartbeat-db.service`),
      say('after', 'weekly', 'other.service'),
      say('after', 'daily', ''),
      'heartbeat app 10min',
    ].join('');
    expect(parseHeartbeatList(output, MARKER)).toEqual(
      new Map([
        ['app', { every: 5, after: null }],
        ['db', { every: null, after: 'nightly' }],
        ['odd', { every: null, after: null }],
      ]),
    );
  });

  // 2.63.0 (DEPLOY-42): when the Server last pinged, from its units' state, and whether the ping got through.
  it('reads each heartbeat’s last ping from its units’ state, as the login', () => {
    const script = heartbeatListScript(MARKER);
    expect(script).toContain('for p in ExecMainExitTimestamp Result ExecMainStatus');
    expect(script).toContain('systemctl show --timestamp=unix -P "$p" -- "$3"');
    expect(script).toContain('ran failping "$s" "$X-heartbeat-$s-fail.service"');
    expect(script).not.toMatch(/sudo|\.conf/);
  });

  it('answers the newer of the ping and the failure ping, whether it got through, and none before the first', () => {
    const output = [
      say('heartbeat', 'app', '5min'),
      say('ping', 'app', '@1794124800', 'success', '0'),
      say('failping', 'app', '', 'success', '0'),
      say('heartbeat', 'db', ''),
      say('ping', 'db', '@1794124800', 'success', '0'),
      say('failping', 'db', '@1794128400', 'exit-code', '22'),
      say('heartbeat', 'down', '5min'),
      say('ping', 'down', '@1794124800', 'exit-code', '7'),
      say('heartbeat', 'never', '5min'),
      say('ping', 'never', '', 'success', '0'),
      say('heartbeat', 'odd', '5min'),
      say('ping', 'odd', '1794124800', 'success', '0'),
    ].join('');
    const units = parseHeartbeatList(output, MARKER);
    const at = (seconds: number) => new Date(seconds * 1000).toISOString();
    expect(units.get('app')?.lastPing).toEqual({ at: at(1794124800), ok: true, fail: false });
    // A failed backup's ping, an hour later, that didn't get through either.
    expect(units.get('db')?.lastPing).toEqual({ at: at(1794128400), ok: false, fail: true });
    expect(units.get('down')?.lastPing).toEqual({ at: at(1794124800), ok: false, fail: false });
    expect(units.get('never')).toEqual({ every: 5, after: null });
    expect(units.get('odd')).toEqual({ every: 5, after: null });
  });

  it('caps the listing at 20 heartbeats', () => {
    const output = Array.from({ length: 30 }, (_, n) => say('heartbeat', `h${n}`, '5min')).join('');
    expect(parseHeartbeatList(output, MARKER).size).toBe(20);
  });

  it('reads over the session, and fails as TOOL_FAILED without the server’s own text', async () => {
    const session = {
      exec: () => Promise.resolve({ stdout: '', stderr: 'secret stderr', code: 2 }),
    } as unknown as SshSession;
    const error = await listHeartbeatUnits(session).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'TOOL_FAILED' });
    expect(JSON.stringify(error)).not.toContain('secret stderr');
  });
});
