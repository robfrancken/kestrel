import { brand } from '@suite/brand';
import type {
  DeployCronJob,
  DeployEnvironmentSettings,
  DeployProjectSection,
  Project,
  Server,
  ServerChangeRequest,
  ServerProbe,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { LinkedEnvironment, PlannedFile } from '#core/applets/deploy/changes/area';
import { AREAS } from '#core/applets/deploy/changes/areas';
import { cron } from '#core/applets/deploy/changes/areas/cron';
import { stampHeader } from '#core/applets/deploy/changes/header';
import type { LiveFile } from '#core/applets/deploy/changes/read';
import { managedName } from '#core/applets/deploy/changes/templates';

// A site's cron file (deploy Phase 2 plan §3.4, §4.2, PR 12): Laravel's scheduler and the project file's cron jobs in
// /etc/cron.d, run as the app's user in `current`. cron reads `%` as a new line and a line as one job, so a command
// with `%`, a newline or NUL is refused, each schedule is five numeric fields within their ranges, and a job line is
// at most 999 bytes. A file another Project environment's header claims is never written or removed (review of #292).

const exe = brand.executableName;
const CRON = `/etc/cron.d/${managedName('/var/www/shop')}`;
const server = { id: 'srv1', name: 'web-1', user: 'deploy', environment: 'staging' } as Server;
const probe = {
  php: [],
  tools: { nginx: null, supervisor: null, certbot: null, ufw: null },
} as unknown as ServerProbe;
const BACKUP: DeployCronJob = { name: 'backup', schedule: '0 3 * * 1-5', command: 'php artisan backup:run' };

function environment(
  settings: Partial<DeployEnvironmentSettings> = {},
  recipe: Record<string, unknown> = { strategy: 'releases', php: '8.3' },
): LinkedEnvironment {
  return {
    project: { id: 'p1', name: 'Shop' } as Project,
    environment: { key: 'staging', name: 'Staging', tag: 'staging' },
    settings: { path: '/var/www/shop', schedule: true, cron: [BACKUP], ...settings },
    section: { recipe, environments: {} } as unknown as DeployProjectSection,
  };
}

const request = (action: 'apply' | 'remove'): Extract<ServerChangeRequest, { area: 'cron' }> => ({
  area: 'cron',
  projectId: 'p1',
  environmentKey: 'staging',
  action,
});

const plan = (
  action: 'apply' | 'remove',
  env = environment(),
  appUser = 'deploy',
  live = new Map<string, LiveFile>(),
) =>
  cron.plan({
    request: request(action),
    server,
    probe,
    privilege: 'sudo',
    environment: env,
    appUser,
    live,
  });

const only = (env = environment(), action: 'apply' | 'remove' = 'apply'): PlannedFile => {
  const { operations } = plan(action, env);
  expect(operations).toHaveLength(1);
  return operations[0] as PlannedFile;
};

describe('the cron area', () => {
  it('is the cron area of the change-set engine, and reads its file as the app’s user', () => {
    expect(AREAS.cron).toBe(cron);
    expect(cron.reads(request('apply'), environment())).toEqual({ paths: [CRON], appUser: true });
  });

  it('renders the scheduler and each job as root’s file, run as the app’s user, with nothing to reload', async () => {
    const planned = plan('apply');
    expect(planned).toMatchObject({ riskClass: 'write', needsApprovedRecipe: true });
    const file = only();
    expect([file.path, file.owner, file.group, file.mode]).toEqual([CRON, 'root', 'root', '0644']);
    expect(file.body).toContain(
      '* * * * * deploy cd /var/www/shop/current && php artisan schedule:run >/dev/null 2>&1\n',
    );
    expect(file.body).toContain('0 3 * * 1-5 deploy cd /var/www/shop/current && php artisan backup:run\n');
    expect(file.body).toContain(`PATH=/var/www/shop/.${exe}/bin:/usr/local/bin:/usr/bin:/bin\n`);
    await expect((file.body ?? '').replaceAll(exe, '<exe>')).toMatchFileSnapshot('golden/cron.golden');
    // The script strategy runs in its checkout, and without the recipe's PHP the PATH is the system's.
    const scripted = only(environment({}, { strategy: 'script' })).body ?? '';
    expect(scripted).toContain('0 3 * * 1-5 deploy cd /var/www/shop && php artisan backup:run\n');
    expect(scripted).toContain('PATH=/usr/local/bin:/usr/bin:/bin\n');
  });

  it('names its file without a dot, which Debian’s cron would skip', () => {
    const file = only(environment({ path: '/var/www/shop.example.com' }));
    expect(file.path.slice('/etc/cron.d/'.length)).not.toContain('.');
  });

  it('removes the file when nothing is left to run, or on remove; removing needs no approval', () => {
    expect(only(environment({ schedule: false, cron: [] })).body).toBeNull();
    const removed = plan('remove');
    expect(removed.needsApprovedRecipe).toBeUndefined();
    expect(removed.operations).toEqual([
      { kind: 'file', path: CRON, owner: 'root', group: 'root', mode: '0644', body: null },
    ]);
  });

  it('never writes or removes a file another Project environment’s header claims (review of #292)', () => {
    // /var/www/a.b and /var/www/a_b slug alike, so they'd share one file.
    const env = environment({ path: '/var/www/a_b' });
    const at = `/etc/cron.d/${managedName('/var/www/a.b')}`;
    expect(at).toBe(`/etc/cron.d/${managedName('/var/www/a_b')}`);
    const claimed = (label: { project: string; environmentKey: string } | null) =>
      new Map<string, LiveFile>([
        [at, { kind: 'file', text: stampHeader(at, '* * * * * deploy true\n', label), hash: 'h' }],
      ]);
    const theirs = claimed({ project: 'Blog', environmentKey: 'production' });
    const cases: Array<['apply' | 'remove', Partial<DeployEnvironmentSettings>]> = [
      ['apply', {}],
      ['apply', { schedule: false, cron: [] }],
      ['remove', {}],
    ];
    for (const [action, settings] of cases) {
      let caught: unknown;
      try {
        plan(action, environment({ path: '/var/www/a_b', ...settings }), 'deploy', theirs);
      } catch (error) {
        caught = error;
      }
      expect(caught).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsafeValue', field: 'path' } });
      expect((caught as Error).message).toContain('Blog · production');
    }
    // Its own header, or none, is this environment's file.
    expect(
      plan('remove', env, 'deploy', claimed({ project: 'Shop', environmentKey: 'staging' })).operations,
    ).toHaveLength(1);
    expect(plan('remove', env, 'deploy', claimed(null)).operations).toHaveLength(1);
  });

  it.each(['0 3 * * 1-5', '*/15 * * * *', '0 0 1,15 * *', '30 2 * * 7', '5-10/5 0-23/2 1-31 1-12 0-7'])(
    'takes the schedule %j',
    (schedule) => {
      expect(only(environment({ cron: [{ ...BACKUP, schedule }] })).body).toContain(`${schedule} deploy cd `);
    },
  );
});

describe('what a cron line refuses (§4.2, review focus 1)', () => {
  const refused = (field: string, env: LinkedEnvironment, appUser?: string) => {
    let caught: unknown;
    try {
      plan('apply', env, appUser);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsafeValue', field } });
  };

  it.each([
    '60 * * * *',
    '* 24 * * *',
    '* * 0 * *',
    '* * * 13 *',
    '* * * * 8',
    '* * * *',
    '@daily',
    '0 3 * * 1-5 extra',
    '*/0 * * * *',
    '0 3 * * mon',
    '0 3 * * 1\n* * * * * root id',
  ])('refuses the schedule %j', (schedule) => {
    refused('cron.0.schedule', environment({ cron: [{ ...BACKUP, schedule }] }));
  });

  it.each([
    'date +%Y-%m-%d',
    'php artisan backup:run\n* * * * * root id',
    'php artisan backup:run\u0000',
    'php artisan backup:run\u2028* * * * * root id',
    '   ',
  ])('refuses the command %j', (command) => {
    refused('cron.0.command', environment({ cron: [{ ...BACKUP, command }] }));
  });

  it('refuses a job line over 999 bytes, which Debian’s cron would cut (review of #292)', () => {
    const head = '0 3 * * 1-5 deploy cd /var/www/shop/current && ';
    const fits = 'é'.repeat((999 - head.length) / 2) + (head.length % 2 === 0 ? 'x' : '');
    expect(Buffer.byteLength(head + fits)).toBe(999);
    expect(only(environment({ cron: [{ ...BACKUP, command: fits }] })).body).toContain(`${head}${fits}\n`);
    refused('cron.0.command', environment({ cron: [{ ...BACKUP, command: `${fits}x` }] }));
  });

  it('refuses a job name, an app user and a deploy path cron would read otherwise', () => {
    refused('cron.0.name', environment({ cron: [{ ...BACKUP, name: 'Back up' }] }));
    refused('appUser', environment(), 'deploy root');
    refused('path', environment({ path: '/var/www/shop;id' }));
  });
});
