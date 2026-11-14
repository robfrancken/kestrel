import { describe, expect, it } from 'vitest';

import { schemaKeys } from '#contracts/__tests__/schema-keys';
import { SECRET_NAME_PATTERN } from '#contracts/connections';
import { handoffSpec } from '#contracts/handoffs';
import {
  AUDIT_FINDING_IDS,
  BACKUP_KEEP_MAX,
  DEPLOY_EVENTS,
  DEPLOY_LOG_LINE_MAX_BYTES,
  DEPLOY_METHODS,
  DEPLOY_REASONS,
  DEPLOY_SERVER_REASONS,
  DEPLOY_CI_WORKFLOW_MAX_BYTES,
  DeployCiPlanSchema,
  DeployCiStatusSchema,
  DeployCiTimelineDataSchema,
  DeployEnvironmentSettingsSchema,
  DeployLogLineSchema,
  DeployLogSourceIdSchema,
  DeployProjectSectionSchema,
  DeployRecipeSchema,
  DeploySmokeCheckSchema,
  DeploySmokeSchema,
  HEARTBEAT_EVERY_MINUTES,
  HeartbeatUrlSchema,
  MANAGED_FILE_AREAS,
  MANAGED_PATH_PATTERNS,
  ManagedPathSchema,
  SERVER_AREAS,
  SERVER_CHANGE_WARNINGS,
  ServerAuditSchema,
  ServerBackupSchema,
  ServerChangeRequestSchema,
  ServerChangeWarningSchema,
  ServerHeartbeatSchema,
  SMOKE_CHECK_REASONS,
  SMOKE_CHECKS_MAX,
  SMOKE_TEXT_MAX_LENGTH,
  SmokeCheckResultSchema,
  SmokeRunSchema,
  SmokeRunSummarySchema,
  SmokeTimelineDataSchema,
  SshCiKeyLineSchema,
} from '#contracts/index';
import { MAIN_METHODS } from '#contracts/main';
import { TIMELINE_KINDS, TimelineEventSchema } from '#contracts/timeline';

// Deploy Phase 4 plan §5 (2.36.0; DEPLOY-38 to DEPLOY-43): smoke checks, logs, the audit, backup and heartbeat
// timers, and push-to-deploy. With the approval notes: a SQL check's result keeps no row value, and the CI key reaches
// nothing but main's clipboard.

const sql = { id: 'users', name: 'Users table answers', kind: 'sql', sql: 'select count(*) from users' };
const code = { id: 'queue', name: 'Queue config', kind: 'code', code: "return config('queue.default');" };
const recipe = { strategy: 'releases' } as const;

/** A key that names a secret; `passed` is a smoke run's count, which the pattern's bare `pass` takes too. */
const secretLike = (key: string) => key !== 'passed' && SECRET_NAME_PATTERN.test(key);

const methodsOf = (prefix: string) =>
  Object.entries(DEPLOY_METHODS).filter(([name]) => name.startsWith(prefix));

describe('smoke checks in the recipe (§3.1.1)', () => {
  it('takes SQL and code checks with their default expectations', () => {
    expect(DeploySmokeCheckSchema.parse(sql)).toMatchObject({ expect: 'rows' });
    expect(DeploySmokeCheckSchema.parse(code)).toMatchObject({ expect: 'noException' });
    expect(DeploySmokeCheckSchema.safeParse({ ...sql, expect: { op: 'gt', value: 0 } }).success).toBe(true);
    expect(DeploySmokeCheckSchema.safeParse({ ...sql, expect: { op: 'eq', value: 'redis' } }).success).toBe(
      true,
    );
    expect(DeploySmokeCheckSchema.safeParse({ ...code, expect: 'truthy' }).success).toBe(true);
  });

  it('refuses a bad id, a long or multi-line name, control characters and over-long text', () => {
    for (const id of ['Users', '1users', 'users_table', 'a'.repeat(41), ''])
      expect(DeploySmokeCheckSchema.safeParse({ ...sql, id }).success, id).toBe(false);
    expect(DeploySmokeCheckSchema.safeParse({ ...sql, name: 'a\nb' }).success).toBe(false);
    expect(DeploySmokeCheckSchema.safeParse({ ...sql, name: 'a'.repeat(81) }).success).toBe(false);
    expect(DeploySmokeCheckSchema.safeParse({ ...sql, sql: 'select 1;\u0007' }).success).toBe(false);
    expect(DeploySmokeCheckSchema.safeParse({ ...sql, sql: 'select\n\t1' }).success).toBe(true);
    expect(
      DeploySmokeCheckSchema.safeParse({ ...sql, sql: 'x'.repeat(SMOKE_TEXT_MAX_LENGTH + 1) }).success,
    ).toBe(false);
    expect(DeploySmokeCheckSchema.safeParse({ ...sql, sql: '' }).success).toBe(false);
  });

  it('compares only numbers with gt and lt, and refuses a check of the wrong kind’s fields', () => {
    expect(DeploySmokeCheckSchema.safeParse({ ...sql, expect: { op: 'gt', value: 'a' } }).success).toBe(
      false,
    );
    expect(DeploySmokeCheckSchema.safeParse({ ...sql, expect: 'truthy' }).success).toBe(false);
    expect(DeploySmokeCheckSchema.safeParse({ ...code, expect: 'rows' }).success).toBe(false);
    expect(DeploySmokeCheckSchema.safeParse({ ...sql, code: 'return 1;' }).success).toBe(false);
  });

  it('keeps at most 20 checks with unique ids, in the recipe beside the steps', () => {
    const many = Array.from({ length: SMOKE_CHECKS_MAX + 1 }, (_, i) => ({ ...sql, id: `c${i}` }));
    expect(DeploySmokeSchema.safeParse({ checks: many.slice(0, SMOKE_CHECKS_MAX) }).success).toBe(true);
    expect(DeploySmokeSchema.safeParse({ checks: many }).success).toBe(false);
    expect(DeploySmokeSchema.safeParse({ checks: [sql, { ...code, id: 'users' }] }).success).toBe(false);
    expect(DeploySmokeSchema.safeParse({ checks: [] }).success).toBe(false);
    expect(DeployRecipeSchema.parse({ ...recipe, smoke: { checks: [sql] } }).smoke?.checks).toHaveLength(1);
    expect(DeployRecipeSchema.parse(recipe).smoke).toBeUndefined();
  });

  it('runs them after a deploy only where an environment says so', () => {
    const settings = { path: '/var/www/shop' };
    expect(
      DeployEnvironmentSettingsSchema.parse({ ...settings, smokeAfterDeploy: true }).smokeAfterDeploy,
    ).toBe(true);
    expect(DeployEnvironmentSettingsSchema.safeParse({ ...settings, smokeAfterDeploy: 'yes' }).success).toBe(
      false,
    );
    expect(
      DeployProjectSectionSchema.safeParse({
        recipe: { ...recipe, smoke: { checks: [sql, code] } },
        environments: { production: { ...settings, smokeAfterDeploy: true } },
      }).success,
    ).toBe(true);
  });

  it('shows main’s "Run a program?" box every check, verbatim, under the recipe it approves', () => {
    const confirm = MAIN_METHODS['main.confirmProgram'].params;
    const box = {
      windowId: null,
      use: 'deployRecipe',
      name: '',
      program: '/var/www/shop',
      args: [],
      recipe: {
        project: 'shop',
        environment: 'Production',
        server: 'web-1',
        repository: null,
        healthCheckUrl: null,
        commands: [],
        smoke: [
          { kind: 'sql', name: sql.name, text: sql.sql },
          { kind: 'code', name: code.name, text: code.code },
        ],
      },
    };
    // A recipe whose only lines are smoke checks still has something to approve.
    expect(confirm.safeParse(box).success).toBe(true);
    expect(confirm.safeParse({ ...box, recipe: { ...box.recipe, smoke: [] } }).success).toBe(false);
  });

  it('says in the box whether the checks run after each deploy, only beside checks (2.38.0, review of #404)', () => {
    const confirm = MAIN_METHODS['main.confirmProgram'].params;
    const box = {
      windowId: null,
      use: 'deployRecipe',
      name: '',
      program: '/var/www/shop',
      args: [],
      recipe: {
        project: 'shop',
        environment: 'Production',
        server: 'web-1',
        repository: null,
        healthCheckUrl: null,
        commands: [],
        smoke: [{ kind: 'sql', name: sql.name, text: sql.sql }],
      },
    };
    for (const smokeAfterDeploy of [true, false])
      expect(confirm.safeParse({ ...box, recipe: { ...box.recipe, smokeAfterDeploy } }).success).toBe(true);
    const commandsOnly = { ...box.recipe, commands: ['composer install'], smoke: undefined };
    expect(confirm.safeParse({ ...box, recipe: { ...commandsOnly, smokeAfterDeploy: true } }).success).toBe(
      false,
    );
    expect(confirm.safeParse({ ...box, recipe: { ...commandsOnly, smokeAfterDeploy: false } }).success).toBe(
      true,
    );
    expect(confirm.safeParse({ ...box, recipe: { ...box.recipe, smokeAfterDeploy: 'yes' } }).success).toBe(
      false,
    );
  });
});

describe('smoke results keep no row value (approval note, PR 2)', () => {
  const base = { id: 'users', name: 'Users', status: 'passed', ms: 12, reason: null };

  it('gives a SQL check a count, a number or a boolean, and never text', () => {
    const result = { ...base, kind: 'sql', rows: 1, value: 42, matched: true, errorCode: null };
    expect(SmokeCheckResultSchema.safeParse(result).success).toBe(true);
    expect(SmokeCheckResultSchema.safeParse({ ...result, value: true }).success).toBe(true);
    expect(SmokeCheckResultSchema.safeParse({ ...result, value: 'ada@example.com' }).success).toBe(false);
    expect(SmokeCheckResultSchema.safeParse({ ...result, message: 'invalid input: "ada"' }).success).toBe(
      false,
    );
    expect(SmokeCheckResultSchema.safeParse({ ...result, preview: 'ada' }).success).toBe(false);
    expect(SmokeCheckResultSchema.safeParse({ ...result, errorCode: '22P02' }).success).toBe(true);
    expect(SmokeCheckResultSchema.safeParse({ ...result, errorCode: 'x'.repeat(33) }).success).toBe(false);
  });

  it('gives a code check a number or a boolean, the type it returned and an exception’s class, never text', () => {
    const result = { ...base, kind: 'code', valueType: 'int', value: 3, exception: null };
    expect(SmokeCheckResultSchema.safeParse(result).success).toBe(true);
    expect(SmokeCheckResultSchema.safeParse({ ...result, valueType: 'bool', value: false }).success).toBe(
      true,
    );
    expect(SmokeCheckResultSchema.safeParse({ ...result, valueType: 'string', value: null }).success).toBe(
      true,
    );
    expect(SmokeCheckResultSchema.safeParse({ ...result, valueType: 'string', value: 'redis' }).success).toBe(
      false,
    );
    expect(SmokeCheckResultSchema.safeParse({ ...result, valueType: 'bool', value: 3 }).success).toBe(false);
    expect(SmokeCheckResultSchema.safeParse({ ...result, valueType: 'int', value: true }).success).toBe(
      false,
    );
    expect(SmokeCheckResultSchema.safeParse({ ...result, preview: '"redis"' }).success).toBe(false);
    expect(SmokeCheckResultSchema.safeParse({ ...result, message: 'x' }).success).toBe(false);
    const threw = {
      ...result,
      status: 'failed',
      valueType: null,
      value: null,
      exception: 'Illuminate\\Database\\QueryException',
    };
    expect(SmokeCheckResultSchema.safeParse(threw).success).toBe(true);
    for (const exception of [
      'SQLSTATE[23000]: Duplicate entry ada@example.com',
      'class@anonymous\u0000/var/www/app/x.php:3$0',
      'A'.repeat(257),
      '',
    ])
      expect(SmokeCheckResultSchema.safeParse({ ...threw, exception }).success, exception).toBe(false);
  });

  it('records a run with its trigger and counts, and a timeline entry of ids only', () => {
    const run = {
      smokeRunId: 'smoke_1',
      deployId: 'dep_20261028-101500_ab12cd',
      projectId: 'p1',
      environmentKey: 'production',
      trigger: 'afterDeploy',
      state: 'failed',
      startedAt: '2026-10-28T10:15:00.000Z',
      finishedAt: '2026-10-28T10:15:03.000Z',
      passed: 1,
      failed: 1,
      errors: 0,
      skipped: 0,
      checks: [
        { ...base, kind: 'sql', rows: 1, value: 0, matched: false, status: 'failed', errorCode: null },
      ],
    };
    expect(SmokeRunSchema.safeParse(run).success).toBe(true);
    expect(SmokeRunSchema.safeParse({ ...run, trigger: 'link' }).success).toBe(false);
    // Ids and times are bounded (plan §5.4).
    for (const patch of [{ projectId: '' }, { projectId: 'p'.repeat(257) }, { startedAt: 't'.repeat(65) }])
      expect(SmokeRunSummarySchema.safeParse({ ...run, ...patch }).success, JSON.stringify(patch)).toBe(
        false,
      );
    expect(
      SmokeTimelineDataSchema.safeParse({
        smokeRunId: 'smoke_1',
        deployId: run.deployId,
        trigger: 'user',
        outcome: 'failed',
        passed: 1,
        failed: 1,
        errors: 0,
        skipped: 0,
        failedIds: ['users'],
      }).success,
    ).toBe(true);
  });
});

describe('logs (§3.2)', () => {
  it('names a source from the fixed list, a worker by its process name', () => {
    for (const id of ['app', 'nginxAccess', 'nginxError', 'phpFpm', 'worker:queue', 'worker:emails-2'])
      expect(DeployLogSourceIdSchema.safeParse(id).success, id).toBe(true);
    for (const id of ['/var/log/syslog', 'worker:', 'worker:../x', 'worker:Queue', 'nginx', 'app '])
      expect(DeployLogSourceIdSchema.safeParse(id).success, id).toBe(false);
  });

  it('never takes a path: the core resolves each source from the environment', () => {
    const params = methodsOf('deploy.logs.').flatMap(([name, spec]) =>
      schemaKeys(spec.params).map((key) => `${name}: ${key}`),
    );
    expect(params.filter((key) => /path|file|dir/i.test(key))).toEqual([]);
  });

  it('bounds a line, a read and a follow event', () => {
    const read = DEPLOY_METHODS['deploy.logs.read'].result;
    const line = { text: 'x', cut: false, at: null };
    expect(read.safeParse({ lines: [line], from: 0, atStart: true }).success).toBe(true);
    expect(DeployLogLineSchema.safeParse({ ...line, at: 't'.repeat(65) }).success).toBe(false);
    expect(
      read.safeParse({
        lines: [{ ...line, text: 'x'.repeat(DEPLOY_LOG_LINE_MAX_BYTES + 1) }],
        from: 0,
        atStart: true,
      }).success,
    ).toBe(false);
    const event = DEPLOY_EVENTS['deploy.logs.lines'];
    expect(event.routing).toBe('origin');
    expect(event.payload.safeParse({ followId: 'f1', lines: [line], dropped: 0, ended: null }).success).toBe(
      true,
    );
    expect(event.payload.safeParse({ followId: 'f1', lines: [], dropped: 0, ended: 'timeout' }).success).toBe(
      true,
    );
  });
});

describe('the audit (§3.3)', () => {
  it('reports fixed findings with a subject and the module that fixes them, never free text', () => {
    const audit = {
      serverId: 's1',
      auditedAt: '2026-10-28T10:00:00.000Z',
      partial: false,
      needsSudo: [],
      findings: [
        { id: 'openPort', severity: 'high', subject: '0.0.0.0:3306/tcp', fix: 'firewall' },
        { id: 'rebootRequired', severity: 'low', subject: null, fix: null },
      ],
      ports: [{ protocol: 'tcp', address: '0.0.0.0', port: 3306, process: 'mysqld', public: true }],
      sudoUsers: [{ name: 'deploy', unprompted: true }],
      securityUpdates: 3,
    };
    expect(ServerAuditSchema.safeParse(audit).success).toBe(true);
    for (const patch of [{ serverId: '' }, { serverId: 's'.repeat(257) }, { auditedAt: 't'.repeat(65) }])
      expect(ServerAuditSchema.safeParse({ ...audit, ...patch }).success, JSON.stringify(patch)).toBe(false);
    expect(AUDIT_FINDING_IDS).toContain('passwordLogin');
    const finding = audit.findings[0]!;
    expect(ServerAuditSchema.safeParse({ ...audit, findings: [{ ...finding, id: 'other' }] }).success).toBe(
      false,
    );
    expect(ServerAuditSchema.safeParse({ ...audit, findings: [{ ...finding, fix: 'reboot' }] }).success).toBe(
      false,
    );
    expect(
      ServerAuditSchema.safeParse({ ...audit, findings: [{ ...finding, subject: 'x'.repeat(201) }] }).success,
    ).toBe(false);
    expect(
      ServerAuditSchema.safeParse({ ...audit, findings: [{ ...finding, detail: 'text' }] }).success,
    ).toBe(false);
  });

  it('runs on demand, keeps the last, and changes nothing', () => {
    expect(DEPLOY_METHODS['deploy.audit.run'].params.safeParse({ serverId: 's1' }).success).toBe(true);
    expect(DEPLOY_METHODS['deploy.audit.last'].result.safeParse(null).success).toBe(true);
  });
});

describe('backup and heartbeat timers (§3.4, §3.5)', () => {
  const install = {
    area: 'backup',
    action: 'install',
    slug: 'shop',
    engine: 'mysql',
    database: 'shop',
    schedule: 'daily at 03:15',
    keep: 7,
  };

  it('installs a backup from checked values only, and never a credential', () => {
    expect(SERVER_AREAS).toEqual(expect.arrayContaining(['backup', 'heartbeat']));
    expect(ServerChangeRequestSchema.safeParse(install).success).toBe(true);
    for (const schedule of ['hourly', 'daily', 'daily at 00:00', 'daily at 23:59'])
      expect(ServerChangeRequestSchema.safeParse({ ...install, schedule }).success, schedule).toBe(true);
    for (const schedule of ['daily at 24:00', 'daily at 3:15', '*-*-* 03:00', 'weekly'])
      expect(ServerChangeRequestSchema.safeParse({ ...install, schedule }).success, schedule).toBe(false);
    for (const database of ['shop-db', 'shop;drop', '', 'a'.repeat(65)])
      expect(ServerChangeRequestSchema.safeParse({ ...install, database }).success, database).toBe(false);
    expect(ServerChangeRequestSchema.safeParse({ ...install, keep: 0 }).success).toBe(false);
    expect(ServerChangeRequestSchema.safeParse({ ...install, keep: BACKUP_KEEP_MAX + 1 }).success).toBe(
      false,
    );
    expect(ServerChangeRequestSchema.safeParse({ ...install, engine: 'sqlite' }).success).toBe(false);
    expect(ServerChangeRequestSchema.safeParse({ ...install, password: 'x' }).success).toBe(false);
    expect(ServerChangeRequestSchema.safeParse({ ...install, slug: 'Shop' }).success).toBe(false);
  });

  it('removes a backup, its dumps only when asked, and runs one now', () => {
    expect(ServerChangeRequestSchema.parse({ area: 'backup', action: 'remove', slug: 'shop' })).toMatchObject(
      {
        purge: false,
      },
    );
    expect(
      ServerChangeRequestSchema.safeParse({ area: 'backup', action: 'start', slug: 'shop' }).success,
    ).toBe(true);
    expect(
      ServerChangeRequestSchema.safeParse({ area: 'backup', action: 'restart', slug: 'shop' }).success,
    ).toBe(false);
  });

  it('pings a heartbeat every few minutes or after a backup, and its request never holds the URL', () => {
    const heartbeat = { area: 'heartbeat', action: 'install', slug: 'shop' };
    for (const every of HEARTBEAT_EVERY_MINUTES)
      expect(ServerChangeRequestSchema.safeParse({ ...heartbeat, every }).success).toBe(true);
    expect(ServerChangeRequestSchema.safeParse({ ...heartbeat, every: 7 }).success).toBe(false);
    expect(ServerChangeRequestSchema.safeParse({ ...heartbeat, after: 'shop' }).success).toBe(true);
    expect(ServerChangeRequestSchema.safeParse(heartbeat).success).toBe(false);
    expect(
      ServerChangeRequestSchema.safeParse({ ...heartbeat, every: 5, url: 'https://ping.example.com/x' })
        .success,
    ).toBe(false);
    // `<exe>-heartbeat-x-fail.service` is the slug `x`'s failure unit, so no slug ends in -fail.
    expect(ServerChangeRequestSchema.safeParse({ ...heartbeat, every: 5, slug: 'shop-fail' }).success).toBe(
      false,
    );
    for (const slug of ['fail', 'failover', 'shop-fails'])
      expect(ServerChangeRequestSchema.safeParse({ ...heartbeat, every: 5, slug }).success, slug).toBe(true);
    expect(
      ServerChangeRequestSchema.safeParse({ area: 'heartbeat', action: 'start', slug: 'shop' }).success,
    ).toBe(true);
  });

  // 2.63.0 (DEPLOY-42): when the Server last pinged, and whether the ping got through; never where it pinged.
  it('lists a heartbeat with its last ping, a failed backup’s too, and never its URL', () => {
    const heartbeat = {
      slug: 'shop',
      host: 'ping.example.com',
      urlSet: true,
      every: null,
      after: 'shop',
      installed: true,
      lastPing: { at: '2026-11-14T03:15:42.000Z', ok: true, fail: false },
    };
    expect(ServerHeartbeatSchema.parse(heartbeat)).toEqual(heartbeat);
    // None before the first ping (and none from a core before 2.63.0).
    const never = { ...heartbeat, lastPing: undefined };
    expect(ServerHeartbeatSchema.safeParse(never).success).toBe(true);
    const failed = { at: '2026-11-14T03:15:42.000Z', ok: false, fail: true };
    expect(ServerHeartbeatSchema.safeParse({ ...heartbeat, lastPing: failed }).success).toBe(true);
    for (const lastPing of [{ at: '2026-11-14T03:15:42.000Z', ok: true }, 'yesterday', null])
      expect(ServerHeartbeatSchema.safeParse({ ...heartbeat, lastPing }).success).toBe(false);
    expect(schemaKeys(ServerHeartbeatSchema)).not.toContain('url');
  });

  it('takes a heartbeat URL that is https, with no user, fragment, quote or backslash', () => {
    const ok = 'https://ping.example.com/0f3c5d7e-1b2a-4c3d-9e8f-7a6b5c4d3e2f';
    expect(HeartbeatUrlSchema.safeParse({ secret: ok }).success).toBe(true);
    for (const url of [
      'http://ping.example.com/x',
      'https://user:pw@ping.example.com/x',
      'https://ping.example.com/x#y',
      'https://ping.example.com/x"y',
      'https://ping.example.com/x\\y',
      'https://ping.example.com/x y',
      `https://ping.example.com/${'x'.repeat(2048)}`,
      'ftp://ping.example.com/x',
    ])
      expect(HeartbeatUrlSchema.safeParse({ secret: url }).success, url).toBe(false);
  });

  it('refuses an address or localhost unless the user says it is on their network (Q10)', () => {
    for (const url of [
      'https://10.0.0.5/ping',
      'https://[fd00::1]/ping',
      'https://localhost/ping',
      'https://localhost./ping',
      'https://app.localhost./ping',
    ]) {
      expect(HeartbeatUrlSchema.safeParse({ secret: url }).success, url).toBe(false);
      expect(HeartbeatUrlSchema.safeParse({ secret: url, onMyNetwork: true }).success, url).toBe(true);
    }
  });

  it('sets the URL write-only: nothing answers it back', () => {
    expect(DEPLOY_METHODS['deploy.heartbeats.setUrl'].result.safeParse(null).success).toBe(true);
    const heartbeats = DEPLOY_METHODS['deploy.heartbeats.list'].result;
    expect(schemaKeys(heartbeats).filter((key) => /url/i.test(key))).toEqual(['heartbeats.urlSet']);
  });

  it('warns when the backup folder’s disk has less free space than twice the last dump (2.38.0, §3.4)', () => {
    expect(SERVER_CHANGE_WARNINGS).toContain('backupDiskLow');
    expect(ServerChangeWarningSchema.safeParse('backupDiskLow').success).toBe(true);
  });

  it('lists a backup with its dumps by name and size, never their contents', () => {
    const backup = {
      slug: 'shop',
      engine: 'mysql',
      database: 'shop',
      path: null,
      schedule: 'daily',
      keep: 7,
      nextRunAt: null,
      lastRun: { at: '2026-10-28T03:15:00.000Z', ok: true },
      heartbeat: null,
      dumps: [{ name: 'shop-20261028-031500.sql.gz', bytes: 1024, at: '2026-10-28T03:15:00.000Z' }],
      beforeRestore: [],
    };
    expect(ServerBackupSchema.safeParse(backup).success).toBe(true);
    expect(
      ServerBackupSchema.safeParse({ ...backup, dumps: [{ ...backup.dumps[0], at: 't'.repeat(65) }] })
        .success,
    ).toBe(false);
    expect(ServerBackupSchema.safeParse({ ...backup, lastRun: { at: '', ok: true } }).success).toBe(false);
    expect(
      ServerBackupSchema.safeParse({ ...backup, dumps: [{ ...backup.dumps[0], name: '../shadow' }] }).success,
    ).toBe(false);
  });

  it('manages the timers and backup scripts by path, and never the heartbeat’s file', () => {
    expect(MANAGED_FILE_AREAS).toEqual(expect.arrayContaining(['backup', 'heartbeat']));
    const backupTimer = '/etc/systemd/system/suite-backup-shop.timer';
    const heartbeatTimer = '/etc/systemd/system/suite-heartbeat-shop.timer';
    for (const path of [backupTimer, heartbeatTimer, '/usr/local/lib/suite/backup-shop.sh'])
      expect(ManagedPathSchema.safeParse(path).success, path).toBe(true);
    // The core maps each pattern to one area, so a backup's timer and a heartbeat's have a pattern each.
    const index = (path: string) => MANAGED_PATH_PATTERNS.findIndex((pattern) => pattern.test(path));
    expect(index(backupTimer)).not.toBe(index(heartbeatTimer));
    expect(index(backupTimer)).toBe(index('/usr/local/lib/suite/backup-shop.sh') - 1);
    for (const path of [
      '/etc/suite/heartbeat-shop.conf',
      '/usr/local/lib/suite/other.sh',
      '/usr/local/lib/suite/backup-shop.sh/x',
      '/var/backups/suite/shop/shop-20261028-031500.sql.gz',
    ])
      expect(ManagedPathSchema.safeParse(path).success, path).toBe(false);
  });
});

describe('push-to-deploy (§3.6)', () => {
  const ed25519 = `AAAAC3NzaC1lZDI1NTE5AAAAI${'A'.repeat(43)}`;
  const line = `command="/home/deploy/.suite/ci/deploy-production.sh",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty,no-user-rc ssh-ed25519 ${ed25519} suite-ci-production`;

  it('takes exactly one forced-command line for an ed25519 key', () => {
    expect(SshCiKeyLineSchema.safeParse(line).success).toBe(true);
    for (const bad of [
      line.replace(',no-pty', ''),
      line.replace('no-port-forwarding,', 'permitopen="*",no-port-forwarding,'),
      line.replace('ssh-ed25519', 'ssh-rsa'),
      line.replace('/home/deploy/.suite/ci/deploy-production.sh', '/bin/bash'),
      line.replace('deploy-production.sh', 'deploy-production.sh" x="'),
      line.replace('/home/deploy/', '/home/deploy/../root/'),
      `${line}\nssh-ed25519 ${ed25519} extra`,
    ])
      expect(SshCiKeyLineSchema.safeParse(bad).success, bad).toBe(false);
  });

  it('plans the script, the key line and the workflow for one approval, with no private key anywhere', () => {
    const plan = {
      planId: 'ci_1',
      projectId: 'p1',
      environmentKey: 'production',
      serverId: 's1',
      action: 'install',
      script: '#!/usr/bin/env bash\n',
      keyLine: line,
      fingerprint: 'SHA256:' + 'a'.repeat(43),
      keyPlace: 'home',
      workflow: {
        path: '.github/workflows/suite-deploy-production.yml',
        text: 'on: push\n',
        hash: 'b'.repeat(64),
      },
      riskClass: 'deploy',
      rung: { rung: 'confirm', source: 'default', team: null },
      warnings: [],
      hash: 'a'.repeat(64),
      createdAt: '2026-10-28T10:00:00.000Z',
      expiresAt: '2026-10-28T10:10:00.000Z',
    };
    expect(DeployCiPlanSchema.safeParse(plan).success).toBe(true);
    expect(
      DeployCiPlanSchema.safeParse({ ...plan, workflow: { ...plan.workflow, path: '../.bashrc' } }).success,
    ).toBe(false);
    expect(
      DeployCiPlanSchema.safeParse({ ...plan, workflow: { path: plan.workflow.path, text: 'on: push\n' } })
        .success,
    ).toBe(false);
    for (const patch of [{ projectId: '' }, { projectId: 'p'.repeat(257) }, { createdAt: 't'.repeat(65) }])
      expect(DeployCiPlanSchema.safeParse({ ...plan, ...patch }).success, JSON.stringify(patch)).toBe(false);
    const status = {
      projectId: 'p1',
      environmentKey: 'production',
      serverId: 's1',
      state: 'none',
      fingerprint: null,
      keyPlace: null,
      workflow: {
        path: '.github/workflows/suite-deploy-production.yml',
        state: 'absent',
        text: 'on: push\n',
        hash: 'b'.repeat(64),
      },
      ciVariable: 'SUITE_DEPLOY_KEY',
      problems: [],
    };
    expect(DeployCiStatusSchema.safeParse(status).success).toBe(true);
    expect(DeployCiStatusSchema.safeParse({ ...status, ciVariable: 'suite key' }).success).toBe(false);
    expect(DeployCiStatusSchema.safeParse({ ...status, projectId: 'p'.repeat(257) }).success).toBe(false);
  });

  it('writes the workflow the user saw: its hash, from the plan or the status (review of #394)', () => {
    const write = DEPLOY_METHODS['deploy.ci.writeWorkflow'].params;
    const dev = { projectId: 'p1', environmentKey: 'production' };
    expect(write.safeParse({ ...dev, hash: 'b'.repeat(64) }).success).toBe(true);
    expect(write.safeParse(dev).success).toBe(false);
    expect(write.safeParse({ ...dev, hash: 'not a hash' }).success).toBe(false);
  });

  it('hands the private key to main’s clipboard only (approval note, PR 10)', () => {
    const copy = MAIN_METHODS['main.copySecret'];
    expect(copy.params.safeParse({ secret: 'k' }).success).toBe(true);
    expect(copy.params.safeParse({ secret: '' }).success).toBe(false);
    expect(copy.params.safeParse({ secret: 'k'.repeat(4097) }).success).toBe(false);
    expect(copy.params.safeParse({ text: 'k' }).success).toBe(false);
    expect(copy.result.safeParse({ copied: true }).success).toBe(true);
    expect(
      DEPLOY_METHODS['deploy.ci.apply'].result.safeParse({ fingerprint: null, copied: false, jobId: null })
        .success,
    ).toBe(true);
  });
});

describe('the Phase 4 catalogue', () => {
  const phase4 = ['smoke', 'logs', 'audit', 'backups', 'heartbeats', 'ci'].flatMap((ns) =>
    methodsOf(`deploy.${ns}.`),
  );

  it('has its methods, each owned by its work package', () => {
    expect(Object.fromEntries(phase4.map(([name, spec]) => [name, spec.impl]))).toEqual({
      'deploy.smoke.run': '15.22',
      'deploy.smoke.get': '15.22',
      'deploy.smoke.list': '15.22',
      'deploy.logs.sources': '15.23',
      'deploy.logs.read': '15.23',
      'deploy.logs.follow': '15.23',
      'deploy.logs.unfollow': '15.23',
      'deploy.audit.run': '15.24',
      'deploy.audit.last': '15.24',
      'deploy.backups.list': '15.25',
      'deploy.backups.download': '15.28',
      'deploy.heartbeats.list': '15.25',
      'deploy.heartbeats.setUrl': '15.25',
      'deploy.ci.status': '15.26',
      'deploy.ci.plan': '15.26',
      'deploy.ci.apply': '15.26',
      'deploy.ci.discard': '15.26',
      'deploy.ci.writeWorkflow': '15.26',
    });
    expect(MAIN_METHODS['main.copySecret'].impl).toBe('15.26');
    expect(DEPLOY_EVENTS['deploy.smoke.changed'].routing).toBe('broadcast');
  });

  it('answers no secret: no result or event names a private key, a password or the heartbeat URL', () => {
    const shapes = [
      ...phase4.map(([name, spec]) => [name, spec.result] as const),
      ['deploy.smoke.changed', DEPLOY_EVENTS['deploy.smoke.changed'].payload] as const,
      ['deploy.logs.lines', DEPLOY_EVENTS['deploy.logs.lines'].payload] as const,
    ];
    const found = shapes.flatMap(([name, schema]) =>
      schemaKeys(schema)
        .filter((key) => {
          const last = key.split('.').at(-1) ?? '';
          return secretLike(last) || last === 'url';
        })
        .map((key) => `${name}: ${key}`),
    );
    expect(found).toEqual([]);
    // Only setUrl takes a secret, the URL, and main.copySecret the CI key, each named so the redactors scrub it from
    // any log (as deploy.env.set).
    const params = [...phase4, ['main.copySecret', MAIN_METHODS['main.copySecret']] as const].flatMap(
      ([name, spec]) =>
        schemaKeys(spec.params)
          .filter((key) => secretLike(key.split('.').at(-1) ?? ''))
          .map((key) => `${name}: ${key}`),
    );
    expect(params).toEqual(['deploy.heartbeats.setUrl: secret', 'main.copySecret: secret']);
  });

  it('opens a deploy’s smoke checks from a link, which runs nothing (§3.1.2)', () => {
    const spec = handoffSpec('deploy.runSmokeChecks')!;
    expect(spec.provisional).toBe(false);
    expect(spec.link).toBe(true);
    expect(TIMELINE_KINDS).toContain('smoke');
  });

  it('names its refusals', () => {
    expect(DEPLOY_REASONS).toEqual(
      expect.arrayContaining(['notCurrent', 'noSmokeChecks', 'followLimit', 'sourceUnavailable']),
    );
    expect(DEPLOY_SERVER_REASONS).toEqual(
      expect.arrayContaining([
        'backupNeedsSocketAuth',
        'backupDatabaseMissing',
        'heartbeatUrlMissing',
        'ciNeedsDirectSsh',
        'ciNotInstalled',
        'workflowForeign',
      ]),
    );
  });
});

describe('the deferred review items (2.41.0)', () => {
  const ed25519 = `AAAAC3NzaC1lZDI1NTE5AAAAI${'A'.repeat(43)}`;
  const lineFor = (script: string, comment: string) =>
    `command="/home/deploy/.suite/ci/deploy-${script}.sh",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty,no-user-rc ssh-ed25519 ${ed25519} ${comment}`;

  it('ties the key line’s forced command to the environment its comment names (#411)', () => {
    expect(SshCiKeyLineSchema.safeParse(lineFor('production', 'suite-ci-production')).success).toBe(true);
    expect(SshCiKeyLineSchema.safeParse(lineFor('prod', 'suite-ci-x-ci-prod')).success).toBe(true);
    for (const [script, comment] of [
      ['staging', 'suite-ci-production'],
      ['production', 'suite-ci-staging'],
      ['prod', 'suite-ci-production'],
      ['production', 'suite-ci-prod'],
    ])
      expect(SshCiKeyLineSchema.safeParse(lineFor(script!, comment!)).success, `${script} ${comment}`).toBe(
        false,
      );
  });

  it('records a CI key’s install, rotate and revoke on the timeline, each with its public fingerprint (#411)', () => {
    expect(TIMELINE_KINDS).toContain('ciKey');
    const data = { serverId: 's1', action: 'rotate', fingerprint: `SHA256:${'a'.repeat(43)}` };
    for (const action of ['install', 'rotate', 'revoke'])
      expect(DeployCiTimelineDataSchema.safeParse({ ...data, action }).success, action).toBe(true);
    expect(DeployCiTimelineDataSchema.safeParse({ ...data, fingerprint: null }).success).toBe(true);
    expect(DeployCiTimelineDataSchema.safeParse({ ...data, fingerprint: 'ssh-ed25519 AAAA' }).success).toBe(
      false,
    );
    expect(DeployCiTimelineDataSchema.safeParse({ ...data, keyLine: 'x' }).success).toBe(false);
    const event = {
      id: 't1',
      projectId: 'p1',
      environmentKey: 'production',
      applet: 'deploy',
      kind: 'ciKey',
      outcome: 'ok',
      summary: 'push-to-deploy rotate · web-1 · Production',
      targetRef: 's1',
      actor: { kind: 'user' },
      rung: null,
      rungSource: null,
      at: '2026-10-29T10:00:00.000Z',
      link: null,
      data,
    };
    expect(TimelineEventSchema.safeParse(event).success).toBe(true);
  });

  it('gives the CI status the workflow text its hash covers (#418)', () => {
    const status = {
      projectId: 'p1',
      environmentKey: 'production',
      serverId: 's1',
      state: 'installed',
      fingerprint: `SHA256:${'a'.repeat(43)}`,
      keyPlace: 'home',
      workflow: {
        path: '.github/workflows/suite-deploy-production.yml',
        state: 'stale',
        text: 'on: push\n',
        hash: 'b'.repeat(64),
      },
      ciVariable: 'SUITE_DEPLOY_KEY',
      problems: [],
    };
    expect(DeployCiStatusSchema.safeParse(status).success).toBe(true);
    const { path, state, hash } = status.workflow;
    expect(DeployCiStatusSchema.safeParse({ ...status, workflow: { path, state, hash } }).success).toBe(
      false,
    );
    expect(
      DeployCiStatusSchema.safeParse({
        ...status,
        workflow: { ...status.workflow, text: 'x'.repeat(DEPLOY_CI_WORKFLOW_MAX_BYTES + 1) },
      }).success,
    ).toBe(false);
  });

  it('lets a code check report that its release isn’t live any more (#415)', () => {
    expect(SMOKE_CHECK_REASONS).toContain('notCurrent');
    const skipped = {
      id: 'queue',
      name: 'Queue config',
      status: 'skipped',
      ms: null,
      reason: 'notCurrent',
      kind: 'code',
      valueType: null,
      value: null,
      exception: null,
    };
    expect(SmokeCheckResultSchema.safeParse(skipped).success).toBe(true);
  });
});
