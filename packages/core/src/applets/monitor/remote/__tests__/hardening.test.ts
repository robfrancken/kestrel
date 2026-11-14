import { describe, expect, it } from 'vitest';

import {
  hardeningPlan,
  parseHardeningApps,
  parseHardeningFacts,
  type HardeningApp,
  type HardeningPlan,
} from '../hardening';
import { fixture, frame, MARKER } from './framing';

// Monitor applet design §4.8 (WP 16.13): the hardening read's parses keep only what matches, and its plan only values
// that pass their patterns. The scripts themselves: packages/core/test/monitor/hardening-scripts.test.ts.

const nginxLines = (file: string, text: string): string[] =>
  text
    .split('\n')
    .slice(0, -1)
    .map((line) => frame('ngx', file, line));
const output = (lines: readonly string[]): string => `${lines.join('\n')}\n`;
const SITE = '/etc/nginx/sites-enabled/shop';
const CERT = '/etc/letsencrypt/live/shop.example.com/fullchain.pem';

const shop: HardeningApp = {
  path: '/var/www/shop',
  envFile: '/var/www/shop/shared/.env',
  name: 'shop',
  target: { projectId: 'p1', environmentKey: 'production' },
};

describe('the hardening read', () => {
  it('reads the fixed facts: ufw, the clock, display_errors, nginx’s files and Certbot’s timer', () => {
    const facts = parseHardeningFacts(
      output([
        frame('ufw', 'yes'),
        frame('ntp', 'no'),
        frame('php', '8.3', 'Off'),
        frame('php', '8.1', 'On ; a dev box'),
        frame('php', '7.4', '?'),
        frame('php', '../x', 'On'),
        ...nginxLines(SITE, fixture('ubuntu-24.04', 'nginx-site.conf') ?? ''),
        ...nginxLines('/etc/nginx/nginx.conf', 'http {\n  ssl_protocols TLSv1 TLSv1.1 TLSv1.2 TLSv1.3;\n}\n'),
        frame('ngx', 'relative/site', 'server { listen 443 ssl; }'),
        frame('timer', 'certbot', '@1794614400', 'success'),
        frame('timer', 'snap', 'n/a', 'success'),
        frame('timer', 'cron', '@1', 'success'),
      ]),
      MARKER,
    );
    expect(facts).toMatchObject({ ufw: true, ntp: false });
    expect(facts.php).toEqual([
      { version: '8.3', displayErrors: false },
      { version: '8.1', displayErrors: true },
      { version: '7.4', displayErrors: null },
    ]);
    expect([...facts.nginx.keys()]).toEqual([SITE, '/etc/nginx/nginx.conf']);
    expect(facts.servers).toHaveLength(2);
    expect(facts.servers[0]).toMatchObject({
      names: ['shop.example.com', 'www.shop.example.com'],
      tls: true,
      certificates: [CERT],
      includes: ['snippets/fastcgi-php.conf', '/etc/letsencrypt/options-ssl-nginx.conf'],
      sslProtocols: null,
    });
    expect(facts.timers).toEqual([
      { timer: 'certbot', lastRunAt: '2026-11-14T00:00:00.000Z', ok: true },
      { timer: 'snap', lastRunAt: null, ok: null },
    ]);
  });

  it('plans only values that pass their patterns, and root reads only root’s own certificate folders', () => {
    const facts = parseHardeningFacts(
      output(
        nginxLines(
          SITE,
          [
            'server { listen 443 ssl; server_name shop.example.com; root /var/www/shop/current/public;',
            `  ssl_certificate ${CERT}; }`,
            'server { listen 443 ssl; server_name *.example.com other.example.com; root "/var/www/x;rm -rf /";',
            '  ssl_certificate /etc/ssl/$(id).pem; }',
            'server { listen 80; server_name _; root /var/www/default; ssl_certificate /home/deploy/cert.pem; }',
            '',
          ].join('\n'),
        ),
      ),
      MARKER,
    );
    const plan = hardeningPlan(facts, [
      shop,
      { ...shop, path: '/var/www/odd', envFile: '/var/www/odd/../../etc/shadow' },
      { ...shop, path: '/var/www/notes', envFile: '/var/www/notes/secrets.txt' },
    ]);
    expect(plan).toEqual({
      envs: ['/var/www/shop/shared/.env'],
      // A root needs a name nginx serves it under.
      roots: [{ root: '/var/www/shop/current/public', name: 'shop.example.com', tls: true }],
      certificates: [
        { path: CERT, root: true },
        { path: '/home/deploy/cert.pem', root: false },
      ],
    });
  });

  it('keeps only the planned values’ answers', () => {
    const plan: HardeningPlan = {
      envs: ['/var/www/shop/shared/.env', '/var/www/blog/.env', '/var/www/gone/.env'],
      roots: [
        { root: '/var/www/shop/current/public', name: 'shop.example.com', tls: true },
        { root: '/var/www/blog/public', name: 'blog.example.com', tls: false },
      ],
      certificates: [{ path: CERT, root: true }],
    };
    const read = parseHardeningApps(
      output([
        frame('env', '/var/www/shop/shared/.env', '640', 'production true'),
        frame('env', '/var/www/blog/.env', '644', 'unread'),
        frame('env', '/var/www/gone/.env', 'absent'),
        frame('env', '/etc/shadow', '640', 'production true'),
        frame('git', '/var/www/shop/current/public', '200'),
        frame('git', '/var/www/blog/public', 'nocurl'),
        frame('cert', CERT, 'notAfter=Feb 10 12:00:00 2027 GMT'),
        frame('cert', CERT, "issuer=CN=R11,O=Let's Encrypt,C=US"),
        frame('cert', '/etc/ssl/other.pem', 'unreadable'),
      ]),
      MARKER,
      plan,
    );
    expect([...read.envs]).toEqual([
      ['/var/www/shop/shared/.env', { exists: true, mode: '640', appEnv: 'production', debug: true }],
      ['/var/www/blog/.env', { exists: true, mode: '644', appEnv: null, debug: null }],
      ['/var/www/gone/.env', { exists: false, mode: null, appEnv: null, debug: null }],
    ]);
    expect([...read.git]).toEqual([
      ['/var/www/shop/current/public', '200'],
      ['/var/www/blog/public', null],
    ]);
    expect([...read.certificates]).toEqual([
      [CERT, ['notAfter=Feb 10 12:00:00 2027 GMT', "issuer=CN=R11,O=Let's Encrypt,C=US"]],
    ]);
  });
});
