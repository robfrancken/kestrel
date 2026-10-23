import { randomBytes } from 'node:crypto';

import type { DeployEnvironmentSettings, DeployProjectSection, ServerChangeRequest } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SERVER_LOCK_DIR } from '#core/applets/deploy/changes/script';
import { managedName } from '#core/applets/deploy/changes/templates';
import { labCore, labSession, sh, shellQuote } from './deploy-lab';

// The Server page's change sets against server-lab (deploy Phase 2 plan PR 17, §3.1–§3.4; test/env/README.md,
// "server-lab"): the probe, a site nginx serves through its own PHP-FPM pool, a hand edit shown and kept, a failed
// check that restores the files, the server lock, workers under Supervisor and the scheduler and a job in cron, the CLI
// PHP, a service installed, stopped, started and removed, and a TLS issue's plan. Each test has its own deploy path,
// /srv/deploy/<id>, so its managed files are its own. The firewall and issuing a certificate can't run in a container:
// they are manual checks (e2e/manual-checks.yaml). Runs in the dev run only (`pnpm test:integration`).

const lab = labCore();
let session: SshSession;
let serverId = '';
afterAll(async () => {
  await session?.close();
  lab.close();
});
beforeAll(async () => {
  session = await labSession('server-lab');
  serverId = await lab.server('server-lab');
});

const ENVIRONMENTS = [{ key: 'dev', name: 'Dev', tag: 'development' as const }];

/** A test's own deploy path on server-lab, with a live release whose public/ answers `up` and a PHP page. */
async function deployPath(): Promise<{ id: string; path: string; domain: string; name: string }> {
  const id = `l${randomBytes(5).toString('hex')}`;
  const path = `/srv/deploy/${id}`;
  await sh(
    session,
    [
      'set -e',
      `mkdir -p ${shellQuote(`${path}/releases/r1/public`)}`,
      `printf 'ok\\n' > ${shellQuote(`${path}/releases/r1/public/up`)}`,
      `printf '%s' '<?php echo php_sapi_name();' > ${shellQuote(`${path}/releases/r1/public/index.php`)}`,
      `ln -sfn releases/r1 ${shellQuote(`${path}/current`)}`,
    ].join('\n'),
  );
  return { id, path, domain: `${id}.lab.test`, name: managedName(path) };
}

function section(path: string, settings: Partial<DeployEnvironmentSettings> = {}): DeployProjectSection {
  return {
    recipe: {
      strategy: 'releases',
      repository: '/srv/git/app.git',
      php: '8.3',
      keepReleases: 5,
      shared: [],
      build: [],
      migrate: null,
      beforeSwitch: [],
      afterSwitch: [],
      healthCheck: null,
      timeoutMinutes: 30,
      steps: [],
    },
    environments: { dev: { path, branch: 'main', ...settings } },
  };
}

/** Plans the change, applies the hash shown, and resolves the job once it ends. */
async function change(request: ServerChangeRequest) {
  const changeSet = await lab.client.deploy.changes.plan({ serverId, request });
  const { jobId } = await lab.client.deploy.changes.apply({
    changeSetId: changeSet.changeSetId,
    hash: changeSet.hash,
  });
  return { changeSet, job: await lab.finished(jobId) };
}

/** What nginx answers on server-lab for `domain`. */
const fetchSite = (domain: string, file: string) =>
  sh(session, `curl -s -H ${shellQuote(`Host: ${domain}`)} http://127.0.0.1/${file}`);

const siteFile = (name: string) => `/etc/nginx/sites-available/${name}.conf`;

describe('server-lab, the Server page', () => {
  it('probes Ubuntu 24.04 with passwordless sudo, PHP 8.3-FPM, nginx, Supervisor and certbot', async () => {
    const probe = await lab.client.deploy.servers.probe({ serverId });
    expect(probe).toMatchObject({
      os: { id: 'ubuntu', version: '24.04' },
      supported: true,
      privilege: 'sudo',
    });
    expect(probe.home).toMatch(/^\/home\//);
    expect(probe.php).toContainEqual({ version: '8.3', fpm: 'active', cliDefault: true });
    expect(probe.tools.nginx).not.toBeNull();
    expect(probe.tools.supervisor).not.toBeNull();
    expect(probe.tools.certbot).not.toBeNull();
  });

  it('applies a site that nginx serves from current/public through its own PHP-FPM pool, with no drift', async () => {
    const { path, domain, name } = await deployPath();
    const projectId = await lab.project({
      environments: ENVIRONMENTS,
      deploy: section(path, { site: { domains: [domain], tls: 'none', clientMaxBodySize: '16m' } }),
      servers: [serverId],
    });
    const { changeSet, job } = await change({
      area: 'site',
      projectId,
      environmentKey: 'dev',
      action: 'apply',
    });
    expect(changeSet.riskClass).toBe('write');
    // The deploy path's owner is the test user, whom sudo lets run anything.
    expect(changeSet.warnings).toContain('appUserSudo');
    expect(job).toMatchObject({ state: 'succeeded', reverted: false });
    expect((await fetchSite(domain, 'up')).trim()).toBe('ok');
    expect(await fetchSite(domain, 'index.php')).toBe('fpm-fcgi');
    const state = await lab.client.deploy.servers.state({ serverId });
    const ours = state.files.filter((file) => file.path.includes(name));
    expect(ours.map((file) => [file.area, file.drift])).toEqual([
      ['site', 'none'],
      ['site', 'none'],
    ]);
  });

  it('shows a hand edit, and Keep live records the server’s text as it is', async () => {
    const { path, domain, name } = await deployPath();
    const projectId = await lab.project({
      environments: ENVIRONMENTS,
      deploy: section(path, { site: { domains: [domain], tls: 'none', clientMaxBodySize: '16m' } }),
      servers: [serverId],
    });
    await change({ area: 'site', projectId, environmentKey: 'dev', action: 'apply' });
    await sh(
      session,
      `printf '# tuned by hand\\n' | sudo -n tee -a ${shellQuote(siteFile(name))} >/dev/null`,
    );
    const drift = async () =>
      (await lab.client.deploy.servers.state({ serverId })).files.find((file) => file.path === siteFile(name))
        ?.drift;
    expect(await drift()).toBe('handEdited');
    const { job } = await change({ area: 'keepLive', path: siteFile(name) });
    expect(job.state).toBe('succeeded');
    expect(await drift()).toBe('none');
    expect(await sh(session, `cat ${shellQuote(siteFile(name))}`)).toContain('# tuned by hand');
  });

  it('restores the files when nginx -t fails, and reloads nothing', async () => {
    const { id, path, domain, name } = await deployPath();
    const site = { domains: [domain], tls: 'none' as const, clientMaxBodySize: '16m' };
    const projectId = await lab.project({
      environments: ENVIRONMENTS,
      deploy: section(path, { site }),
      servers: [serverId],
    });
    await change({ area: 'site', projectId, environmentKey: 'dev', action: 'apply' });
    const before = await sh(session, `sha256sum ${shellQuote(siteFile(name))}`);
    const broken = `/etc/nginx/conf.d/${id}-broken.conf`;
    await sh(session, `printf 'this is not nginx\\n' | sudo -n tee ${shellQuote(broken)} >/dev/null`);
    try {
      await lab.client.deploy.recipe.save({
        projectId,
        section: section(path, { site: { ...site, clientMaxBodySize: '32m' } }),
      });
      const { job } = await change({ area: 'site', projectId, environmentKey: 'dev', action: 'apply' });
      expect(job).toMatchObject({ state: 'reverted', failedStep: 'validate', reverted: true });
      expect(await sh(session, `sha256sum ${shellQuote(siteFile(name))}`)).toBe(before);
    } finally {
      await sh(session, `sudo -n rm -f -- ${shellQuote(broken)}`);
    }
  });

  it('waits while another change holds the server lock, then takes over the lock a gone job left', async () => {
    const { path, domain, name } = await deployPath();
    const projectId = await lab.project({
      environments: ENVIRONMENTS,
      deploy: section(path, { site: { domains: [domain], tls: 'none', clientMaxBodySize: '16m' } }),
      servers: [serverId],
    });
    // Another machine's job, as apply.sh sees one: the lock's owner.json names it, and its pid runs its job.sh.
    const pid = (
      await sh(
        session,
        [
          'set -e',
          'd=$(mktemp -d)/jobs/job_lab',
          'mkdir -p "$d" && printf "sleep 300\\n" > "$d/job.sh"',
          'sudo -n bash -c "nohup bash $d/job.sh >/dev/null 2>&1 & echo \\$!"',
        ].join('\n'),
      )
    ).trim();
    const owner = `{\n"jobId":"job_lab",\n"pid":${pid},\n"by":"Elsewhere",\n"since":"2026-10-24T09:00:00Z"\n}\n`;
    await sh(
      session,
      `sudo -n mkdir -m 0755 -p ${shellQuote(SERVER_LOCK_DIR)} && ` +
        `printf '%s' ${shellQuote(owner)} | sudo -n tee ${shellQuote(`${SERVER_LOCK_DIR}/owner.json`)} >/dev/null`,
    );
    try {
      const { job } = await change({ area: 'site', projectId, environmentKey: 'dev', action: 'apply' });
      expect(job).toMatchObject({ state: 'failed', error: { data: { reason: 'serverLocked' } } });
      expect(await sh(session, `test -e ${shellQuote(siteFile(name))} && echo there || echo absent`)).toBe(
        'absent\n',
      );
    } finally {
      await sh(session, `sudo -n kill ${pid} || true`);
    }
    // Its job is gone now: the next change takes the lock over.
    const { job } = await change({ area: 'site', projectId, environmentKey: 'dev', action: 'apply' });
    expect(job.state).toBe('succeeded');
  });

  it('runs workers under Supervisor and the scheduler and a job from cron, as the app’s user', async () => {
    const { path, name } = await deployPath();
    const settings: Partial<DeployEnvironmentSettings> = {
      workers: [{ name: 'queue', command: 'sleep 600', processes: 2 }],
      schedule: true,
      cron: [{ name: 'report', schedule: '0 3 * * 1-5', command: 'php artisan report:daily' }],
    };
    const projectId = await lab.project({
      environments: ENVIRONMENTS,
      deploy: section(path, settings),
      servers: [serverId],
    });
    // Worker and cron lines are the recipe's own shell: main's box approves them with it.
    await lab.client.deploy.recipe.approve({ projectId, environmentKey: 'dev' });
    expect(
      (await change({ area: 'workers', projectId, environmentKey: 'dev', action: 'apply' })).job.state,
    ).toBe('succeeded');
    const status = await sh(session, `sudo -n supervisorctl status ${shellQuote(`${name}-queue:*`)} || true`);
    expect(status.match(/RUNNING/g)).toHaveLength(2);
    expect(await sh(session, `ps -o user= -C sleep | sort -u`)).toContain(
      (await sh(session, 'id -un')).trim(),
    );
    expect(
      (await change({ area: 'cron', projectId, environmentKey: 'dev', action: 'apply' })).job.state,
    ).toBe('succeeded');
    const cron = await sh(session, `cat ${shellQuote(`/etc/cron.d/${name}`)}`);
    expect(cron).toContain('php artisan schedule:run');
    expect(cron).toContain('0 3 * * 1-5');
    expect(
      (await change({ area: 'workers', projectId, environmentKey: 'dev', action: 'remove' })).job.state,
    ).toBe('succeeded');
    expect(
      await sh(session, `sudo -n supervisorctl status ${shellQuote(`${name}-queue:*`)} || true`),
    ).not.toContain('RUNNING');
    await change({ area: 'cron', projectId, environmentKey: 'dev', action: 'remove' });
    expect(await sh(session, `test -e ${shellQuote(`/etc/cron.d/${name}`)} && echo there || echo gone`)).toBe(
      'gone\n',
    );
  });

  it('sets the CLI’s PHP version', async () => {
    const { job } = await change({ area: 'php', version: '8.3', action: 'cliDefault' });
    expect(job.state).toBe('succeeded');
    expect((await sh(session, 'readlink -f "$(command -v php)"')).trim()).toBe('/usr/bin/php8.3');
  });

  it('installs Redis, stops and starts it, and removes it with its data kept', async () => {
    const service = (action: 'install' | 'remove' | 'start' | 'stop' | 'restart') =>
      change({ area: 'service', service: 'redis', action });
    const redis = async () =>
      (await lab.client.deploy.servers.probe({ serverId })).services.find((s) => s.id === 'redis');
    expect((await service('install')).job.state).toBe('succeeded');
    expect(await redis()).toMatchObject({ installed: true, active: true });
    expect((await service('stop')).job.state).toBe('succeeded');
    expect(await redis()).toMatchObject({ active: false });
    expect((await service('start')).job.state).toBe('succeeded');
    expect(await redis()).toMatchObject({ active: true });
    const removed = await service('remove');
    expect(removed.changeSet.warnings).toContain('dataStays');
    expect(removed.job.state).toBe('succeeded');
    expect(await redis()).toMatchObject({ installed: false });
  }, 600_000);

  it('plans a TLS issue: certbot through the site’s ACME folder, with the port 80 and DNS warnings', async () => {
    const { path, domain, name } = await deployPath();
    const projectId = await lab.project({
      environments: ENVIRONMENTS,
      deploy: section(path, { site: { domains: [domain], tls: 'letsencrypt', clientMaxBodySize: '16m' } }),
      servers: [serverId],
    });
    await change({ area: 'site', projectId, environmentKey: 'dev', action: 'apply' });
    const changeSet = await lab.client.deploy.changes.plan({
      serverId,
      request: { area: 'tls', projectId, environmentKey: 'dev', action: 'issue', email: 'ops@example.com' },
    });
    const certbot = changeSet.operations.find((op) => op.kind === 'command' && op.why === 'issue');
    expect(certbot?.kind === 'command' ? certbot.argv : []).toEqual(
      expect.arrayContaining(['certonly', '--webroot', '--cert-name', name, '-d', domain]),
    );
    // The window never sees the email; the lab's domain resolves nowhere.
    expect(JSON.stringify(changeSet)).not.toContain('ops@example.com');
    expect(changeSet.warnings).toEqual(expect.arrayContaining(['dnsNotHere', 'acmeNeedsPort80']));
    expect(changeSet.serverReaches).toEqual(['acme-v02.api.letsencrypt.org']);
    await lab.client.deploy.changes.discard({ changeSetId: changeSet.changeSetId });
    expect((await lab.client.deploy.servers.state({ serverId })).certificates).toEqual([]);
  });
});
