import { createHash } from 'node:crypto';

import { appletName, brand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import { bodyHash, commentOf, parseManaged, stampHeader } from '#core/applets/deploy/changes/header';
import {
  isManagedPath,
  managedArea,
  managedMode,
  managedName,
  slug,
} from '#core/applets/deploy/changes/templates';

// Deploy Phase 2 plan §3.2 and §3.4: the managed header on the first line of every file {applet.deploy} writes, and
// the names those files get.

const exe = brand.executableName;
const NGINX = `/etc/nginx/sites-available/${exe}-var-www-shop.conf`;
const POOL = `/etc/php/8.3/fpm/pool.d/${exe}-var-www-shop.conf`;
const BODY = 'server {\n    listen 80;\n}\n';
const label = { project: 'Shop', environmentKey: 'staging' };
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('the managed header', () => {
  it('stamps the body’s hash, the Project and the environment on the first line', () => {
    const text = stampHeader(NGINX, BODY, label);
    const [first, ...rest] = text.split('\n');
    expect(first).toBe(
      `# ${exe}-managed v1 sha256:${sha(BODY)} · ${brand.name} ${appletName('deploy')} · Shop · staging · do not edit: edits show as drift`,
    );
    expect(rest.join('\n')).toBe(BODY);
    expect(parseManaged(text)).toEqual({ hash: sha(BODY), body: BODY, label });
  });

  it('uses ; in ini files and # elsewhere, and names no Project for a Server-level file', () => {
    expect(commentOf(POOL)).toBe(';');
    expect(commentOf(`/etc/supervisor/conf.d/${exe}-var-www-shop-queue.conf`)).toBe(';');
    expect(commentOf(`/etc/cron.d/${exe}-var-www-shop`)).toBe('#');
    const hook = stampHeader(`/etc/letsencrypt/renewal-hooks/deploy/${exe}-reload-nginx`, 'x\n', null);
    expect(hook.split('\n')[0]).toMatch(/· do not edit: edits show as drift$/);
    expect(parseManaged(hook)?.label).toBeNull();
    expect(stampHeader(POOL, BODY, label).startsWith(`; ${exe}-managed v1 sha256:`)).toBe(true);
  });

  it('uses // in apt’s files, and reads it back (deploy Phase 3 plan §1.2 item 13)', () => {
    const apt = `/etc/apt/apt.conf.d/${exe}-auto-upgrades`;
    const body = 'APT::Periodic::Unattended-Upgrade "1";\n';
    expect(commentOf(apt)).toBe('//');
    expect(commentOf(`/etc/apt/sources.list.d/${exe}-nodesource.sources`)).toBe('#');
    const text = stampHeader(apt, body, null);
    expect(text.startsWith(`// ${exe}-managed v1 sha256:${sha(body)} · `)).toBe(true);
    expect(parseManaged(text)).toEqual({ hash: sha(body), body, label: null });
    expect(parseManaged(`/ ${exe}-managed v1 sha256:${sha(body)}\n${body}`)).toBeNull();
    expect(parseManaged(`/// ${exe}-managed v1 sha256:${sha(body)}\n${body}`)).toBeNull();
  });

  it('hashes the body only, so a rename of the product or the Project changes no hash', () => {
    const renamed = `# ${exe}-managed v1 sha256:${sha(BODY)} · Other Name Tool · Old Shop · staging · do not edit\n${BODY}`;
    expect(parseManaged(renamed)?.hash).toBe(bodyHash(BODY));
    expect(parseManaged(stampHeader(NGINX, BODY, { ...label, project: 'Renamed' }))?.hash).toBe(
      bodyHash(BODY),
    );
  });

  it('reads a Project name with the separator in it, and keeps control characters out of the line', () => {
    const text = stampHeader(NGINX, BODY, {
      project: 'Shop · EU\nnext line\u0007',
      environmentKey: 'prod-eu',
    });
    expect(text.split('\n')[1]).toBe('server {');
    expect(parseManaged(text)?.label).toEqual({ project: 'Shop · EU next line', environmentKey: 'prod-eu' });
  });

  it('is not a header unless the first line is exactly one', () => {
    expect(parseManaged(BODY)).toBeNull();
    expect(parseManaged(`\n# ${exe}-managed v1 sha256:${sha(BODY)}\n${BODY}`)).toBeNull();
    expect(parseManaged(`# other-managed v1 sha256:${sha(BODY)}\n${BODY}`)).toBeNull();
    expect(parseManaged(`# ${exe}-managed v2 sha256:${sha(BODY)}\n${BODY}`)).toBeNull();
    expect(parseManaged(`# ${exe}-managed v1 sha256:${sha(BODY).toUpperCase()}\n${BODY}`)).toBeNull();
    expect(parseManaged(`# ${exe}-managed v1 sha256:${sha('')}`)).toEqual({
      hash: sha(''),
      body: '',
      label: null,
    });
  });
});

describe('managed names', () => {
  it('slugs the deploy path', () => {
    expect(slug('/var/www/shop')).toBe('var-www-shop');
    expect(slug('/srv/shop.example.com/app')).toBe('srv-shop_example_com-app');
    expect(managedName('/var/www/shop')).toBe(`${exe}-var-www-shop`);
  });

  it('cuts a long slug to 51 characters and 8 of the path’s hash', () => {
    const path = `/var/www/${'a'.repeat(70)}`;
    const cut = slug(path);
    expect(cut).toHaveLength(60);
    expect(cut).toBe(`${`var-www-${'a'.repeat(70)}`.slice(0, 51)}-${sha(path).slice(0, 8)}`);
    expect(slug(`/var/www/${'a'.repeat(70)}b`)).not.toBe(cut);
    expect(slug(`/var/www/${'a'.repeat(52)}`)).toHaveLength(60);
  });

  it('knows a managed path by its folder and its name', () => {
    expect(isManagedPath(NGINX)).toBe(true);
    expect(isManagedPath('/etc/nginx/sites-available/default')).toBe(false);
    expect(isManagedPath('/etc/nginx/sites-available/other-app.conf')).toBe(false);
    expect(isManagedPath(`/etc/cron.d/${exe}-var-www-shop`)).toBe(true);
    expect(isManagedPath(`/etc/cron.d/${exe}-var-www-shop.dpkg-old`)).toBe(false);
    expect(isManagedPath(`/etc/nginx/sites-enabled/${exe}-var-www-shop.conf`)).toBe(false);
    expect(managedArea(NGINX)).toBe('site');
    expect(managedArea(POOL)).toBe('site');
    expect(managedArea(`/etc/supervisor/conf.d/${exe}-x-queue.conf`)).toBe('workers');
    expect(managedArea(`/etc/cron.d/${exe}-x`)).toBe('cron');
    expect(managedArea(`/etc/letsencrypt/renewal-hooks/deploy/${exe}-reload-nginx`)).toBe('tls');
    expect(managedMode(NGINX)).toBe('0644');
    expect(managedMode(`/etc/letsencrypt/renewal-hooks/deploy/${exe}-reload-nginx`)).toBe('0755');
  });

  it('knows provisioning’s files, with each naming exception in its own folder only (deploy Phase 3 plan §3.2)', () => {
    for (const path of [
      `/etc/ssh/sshd_config.d/00-${exe}-keys.conf`,
      `/etc/ssh/sshd_config.d/00-${exe}-hardening.conf`,
      `/etc/ssh/${exe}-keys/deploy`,
      `/etc/systemd/system/${exe}-swap.service`,
      `/etc/apt/apt.conf.d/${exe}-auto-upgrades`,
      `/etc/apt/sources.list.d/${exe}-nodesource.sources`,
      `/etc/${exe}/provision.conf`,
    ]) {
      expect(isManagedPath(path), path).toBe(true);
      expect(managedArea(path), path).toBe('provision');
      expect(managedMode(path), path).toBe('0644');
    }
    for (const path of [
      '/etc/ssh/sshd_config.d/00-other.conf',
      `/etc/ssh/sshd_config.d/00-${exe}-other.conf`, // the two drop-ins by their whole names (review of #318)
      `/etc/ssh/sshd_config.d/00-${exe}-keys2.conf`,
      '/etc/ssh/sshd_config.d/50-cloud-init.conf',
      `/etc/ssh/sshd_config.d/${exe}-hardening.conf`, // sorts after 50-cloud-init.conf
      `/etc/nginx/sites-available/00-${exe}-shop.conf`, // `00-` only in sshd_config.d
      '/etc/ssh/other-keys/deploy',
      `/etc/ssh/${exe}-keys/Deploy`,
      `/etc/ssh/${exe}-keys/root`, // keys for root through %u: never (review of #320)
      `/etc/ssh/${exe}-keys/www-data`,
      '/etc/cron.d/deploy', // a bare user name only in the keys folder
      '/etc/other/provision.conf',
      `/etc/${exe}/other.conf`,
      '/etc/systemd/system/ssh.service',
      '/etc/apt/apt.conf.d/20auto-upgrades',
      '/etc/apt/sources.list.d/nodesource.sources',
    ])
      expect(isManagedPath(path), path).toBe(false);
  });
});
