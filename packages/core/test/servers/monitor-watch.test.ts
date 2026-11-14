import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { defaultMonitorRules, type MonitorWatcherConfig } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  channelsBody,
  parseWatchConfig,
  watchConfigBody,
  watchScriptBody,
  watchServiceBody,
} from '#core/servers/monitor-watch';

// The monitor watcher (monitor applet design §4.10, MON-35–MON-37): its config's text both ways, its channels file,
// and the script, run here with this machine's bash over a made-up root (/proc, reboot-required, nginx's sites) and
// stand-ins for systemctl, df, apt-get, openssl, date, curl and sendmail. The VMs run it for real
// (test/vm/monitor-watcher.vm.test.ts).

const URL = 'https://hooks.example.com/services/T0/B0/secret-token';
const MAIL = 'ops@example.com';

const config = (change: Partial<MonitorWatcherConfig> = {}): MonitorWatcherConfig => ({
  rules: defaultMonitorRules(),
  units: ['nginx.service', 'php8.3-fpm.service'],
  sources: [{ id: 'laravel:shop', path: '/var/www/shop/storage/logs/laravel.log', kind: 'laravel' }],
  channels: { webhook: 'json', email: false },
  perHour: 6,
  ...change,
});

describe('the watcher’s config', () => {
  it('reads back exactly what it wrote, and nothing it doesn’t know', () => {
    const written = watchConfigBody(config());
    expect(written).toContain('rule\tdisk\tpct\t90\n');
    expect(written).toContain('unit\tnginx.service\n');
    expect(written).not.toContain(URL);
    expect(parseWatchConfig(`# managed header\n${written}rule\t__proto__\tenabled\ttrue\n`)).toEqual(
      config(),
    );
    expect(parseWatchConfig(written.replace('perhour\t6', 'perhour\t600'))).toBeNull();
    const sites = [
      { name: 'shop.example.com', path: '/health', tls: true, port: 443, expect: 204 },
      { name: 'blog.example.com', path: '/', tls: false, port: 80, expect: null },
    ];
    const withSites = watchConfigBody(config({ sites }));
    expect(withSites).toContain(
      'site\tshop.example.com\t/health\t1\t443\t204\nsite\tblog.example.com\t/\t0\t80\t-\n',
    );
    expect(parseWatchConfig(withSites)).toEqual(config({ sites }));
    expect(parseWatchConfig(`${written}unit\tnginx.service; reboot\n`)).toBeNull();
  });

  it('refuses a value its line can’t take, and writes a channels file only from checked addresses', () => {
    expect(() => watchConfigBody(config({ units: ['nginx;reboot.service'] }))).toThrow();
    expect(channelsBody({ webhook: URL, email: MAIL })).toBe(`webhook\t${URL}\nemail\t${MAIL}\n`);
    expect(channelsBody({ webhook: null, email: null })).toBeNull();
    expect(channelsBody({ webhook: 'https://x.example.com/a"b', email: null })).toBeNull();
    expect(channelsBody({ webhook: null, email: 'a@b.com\nBcc: x@y.com' })).toBeNull();
  });

  it('loads its channels as a credential only when one is on, and never runs as root', () => {
    expect(watchServiceBody(true)).toMatch(
      /^LoadCredential=channels:\/etc\/[\w-]+\/monitor-channels\.conf$/m,
    );
    expect(watchServiceBody(false)).not.toContain('LoadCredential');
    expect(watchServiceBody(true)).toMatch(/^User=[\w-]+-monitor$/m);
    expect(watchServiceBody(true)).toContain('NoNewPrivileges=yes');
  });
});

describe.runIf(process.platform !== 'win32')('the watcher’s script', { timeout: 30_000 }, () => {
  let dir = '';
  let now = 1_800_000_000;
  const at = (...parts: string[]) => path.join(dir, ...parts);
  const write = (file: string, text: string, mode?: number) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    if (mode !== undefined) chmodSync(file, mode);
  };
  const stub = (name: string, body: string) => write(at('bin', name), `#!/bin/sh\n${body}\n`, 0o755);
  const read = (file: string): string => {
    try {
      return readFileSync(file, 'utf8');
    } catch {
      return '';
    }
  };

  /** The disks df gives: each mount's use and inodes, in %. */
  function disks(rows: [mount: string, used: number, inodes: number][]) {
    const head = 'Filesystem Type 1024-blocks Used Available Capacity Mounted on\n';
    const line = (mount: string, pct: number) => `/dev/sda1 ext4 100 ${pct} 10 ${pct}% ${mount}\n`;
    write(at('stubs', 'df'), head + rows.map(([m, used]) => line(m, used)).join(''));
    write(at('stubs', 'dfi'), head + rows.map(([m, , inodes]) => line(m, inodes)).join(''));
  }

  function run(
    conf: MonitorWatcherConfig,
    channels: string | null = channelsBody({ webhook: URL, email: null }),
  ) {
    write(at('conf'), watchConfigBody(conf));
    if (channels !== null) write(at('creds', 'channels'), channels);
    else rmSync(at('creds', 'channels'), { force: true });
    const result = spawnSync('bash', [at('monitor-watch.sh'), at('conf')], {
      encoding: 'utf8',
      env: {
        PATH: `${at('bin')}:/usr/bin:/bin`,
        STUBS: at('stubs'),
        STATE_DIRECTORY: at('state'),
        CREDENTIALS_DIRECTORY: at('creds'),
        MONITOR_WATCH_ROOT: at('root'),
        MONITOR_WATCH_NOW: String(now),
      },
    });
    now += 300;
    return result;
  }
  const alerts = () =>
    read(at('state', 'alerts.tsv'))
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t'));
  const bodies = () => read(at('stubs', 'curl.body')).split('\u0000').filter(Boolean);

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'suite-monitor-watch-'));
    now = 1_800_000_000;
    write(at('monitor-watch.sh'), watchScriptBody(), 0o755);
    mkdirSync(at('state'));
    write(at('root', 'proc', 'loadavg'), '0.42 0.30 0.20 1/100 1234\n');
    write(at('root', 'proc', 'meminfo'), 'MemTotal: 4000000 kB\nMemAvailable: 1000000 kB\n');
    write(at('root', 'proc', 'stat'), 'cpu  100 0 100 800 0 0 0 0 0 0\n');
    disks([['/', 50, 10]]);
    stub('hostname', 'echo web-1.example.com');
    stub('systemctl', 'cat "$STUBS/unit-$3" 2>/dev/null || echo active');
    stub('df', 'case "$1" in *i) cat "$STUBS/dfi" ;; *) cat "$STUBS/df" ;; esac');
    stub(
      'date',
      'for a in "$@"; do case "$a" in -d) cat "$STUBS/date"; exit 0 ;; esac; done; exec /bin/date "$@"',
    );
    write(at('stubs', 'date'), '2027-01-15T08:00:00Z\n');
    // curl: its config (from -K) and its body, each kept, and its answer.
    stub(
      'curl',
      [
        // A site check (--resolve): its answer, from the site's file, else nothing answered.
        'case " $* " in *" --resolve "*) for a in "$@"; do last=$a; done',
        '  cat "$STUBS/site-$(printf %s "$last" | tr -c "A-Za-z0-9.\n" _)" 2>/dev/null || printf "000 10.000"; exit 0 ;; esac',
        'while [ "$#" -gt 0 ]; do [ "$1" = -K ] && cat "$2" >>"$STUBS/curl.conf"; shift; done',
        'cat >>"$STUBS/curl.body"; printf "\\000" >>"$STUBS/curl.body"',
        'exit "$(cat "$STUBS/curl.exit" 2>/dev/null || echo 0)"',
      ].join('\n'),
    );
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps a sample a run, tells the webhook what fired once, and never writes where it goes', () => {
    disks([['/', 95, 10]]);
    write(at('root', 'run', 'reboot-required'), '');
    write(at('stubs', 'unit-nginx.service'), 'failed\n');
    const first = run(config());
    expect(first.status).toBe(0);
    expect(read(at('state', 'samples.tsv'))).toContain(`${now - 300}\tload.1\t\t0.42\n`);
    expect(read(at('state', 'samples.tsv'))).toContain(`${now - 300}\tdisk.used\t/\t95\n`);
    // The disk and the reboot fire at once; nginx needs a second check.
    expect(
      alerts().map(([rule, subject, severity, state, , sent, via]) => [
        rule,
        subject,
        severity,
        state,
        sent,
        via,
      ]),
    ).toEqual([
      ['disk', '/', 'high', 'firing', String(now - 300), 'webhook'],
      ['kernel', '', 'medium', 'firing', String(now - 300), 'webhook'],
    ]);
    expect(JSON.parse(bodies()[0]!)).toEqual({
      server: 'web-1.example.com',
      rule: 'disk',
      severity: 'high',
      title: '/ is 95% full',
      at: '2027-01-15T08:00:00Z',
    });
    expect(read(at('stubs', 'curl.conf'))).toBe(`url = "${URL}"\nurl = "${URL}"\n`);

    run(config());
    expect(alerts().map(([rule, subject]) => `${rule}:${subject}`)).toContain('serviceDown:nginx.service');
    expect(bodies().map((body) => (JSON.parse(body) as { title: string }).title)).toEqual([
      '/ is 95% full',
      'Reboot needed',
      'nginx is down',
    ]);
    for (const file of readdirSync(at('state')))
      expect(read(at('state', file))).not.toContain('secret-token');
    expect(first.stdout + first.stderr).not.toContain('secret-token');
  });

  it('resolves an alert after two runs without it, and tells nothing then', () => {
    disks([['/', 95, 10]]);
    run(config());
    disks([['/', 40, 10]]);
    run(config());
    expect(alerts()[0]?.[3]).toBe('firing');
    run(config());
    expect(alerts()[0]?.[3]).toBe('resolved');
    expect(bodies()).toHaveLength(1);
  });

  it('sends at most its hourly limit, then one message for the rest', () => {
    disks([
      ['/', 95, 10],
      ['/srv', 96, 10],
      ['/var', 97, 10],
    ]);
    run(config({ perHour: 2, channels: { webhook: 'slack', email: false } }));
    const texts = bodies().map((body) => (JSON.parse(body) as { text: string }).text);
    expect(texts).toHaveLength(3);
    expect(texts[2]).toBe('web-1.example.com · 1 more alert on web-1.example.com');
    // The one held back isn't marked sent: the app tells it when it next checks.
    expect(alerts().filter(([, , , , , sent]) => sent === '')).toHaveLength(1);
  });

  it('mails through the Server’s sendmail, one plain address and one subject line', () => {
    write(at('root', 'usr', 'sbin', 'sendmail'), '#!/bin/sh\ncat >>"$STUBS/mail"\n', 0o755);
    disks([['/', 99, 10]]);
    run(config({ channels: { webhook: null, email: true } }), channelsBody({ webhook: null, email: MAIL }));
    expect(read(at('stubs', 'mail'))).toBe(
      `To: ${MAIL}\nSubject: web-1.example.com: / is 99% full\nContent-Type: text/plain; charset=UTF-8\n\n/ is 99% full\n/ is 99% full.\n`,
    );
    expect([alerts()[0]?.[2], alerts()[0]?.[6]]).toEqual(['critical', 'email']);
  });

  it('marks nothing sent when the webhook fails, and keeps its URL out of the journal', () => {
    write(at('stubs', 'curl.exit'), '22\n');
    disks([['/', 95, 10]]);
    const result = run(config());
    expect(alerts()[0]?.[5]).toBe('');
    expect(result.stderr).toBe('monitor-watch: the webhook failed\n');
  });

  it('asks each site as the app does, keeps its samples, and tells a site down 2 runs in a row', () => {
    const sites = [
      { name: 'shop.example.com', path: '/health', tls: true, port: 443, expect: 204 },
      { name: 'blog.example.com', path: '/', tls: false, port: 80, expect: null },
    ];
    write(at('stubs', 'site-https___shop.example.com_443_health'), '503 0.040');
    write(at('stubs', 'site-http___blog.example.com_80_'), '301 0.012');
    run(config({ sites }));
    expect(read(at('state', 'samples.tsv'))).toContain(
      `${now - 300}\tsite.status\tshop.example.com/health\t503\n`,
    );
    expect(read(at('state', 'samples.tsv'))).toContain(`${now - 300}\tsite.ms\tblog.example.com/\t12\n`);
    expect(alerts()).toEqual([]);
    run(config({ sites }));
    expect(alerts().map(([rule, subject, severity, state]) => [rule, subject, severity, state])).toEqual([
      ['siteDown', 'shop.example.com/health', 'high', 'firing'],
    ]);
    expect((JSON.parse(bodies().at(-1)!) as { title: string }).title).toBe('shop.example.com/health is down');
  });

  it('counts security updates waiting longer than the rule’s days, and the certificates nginx serves', () => {
    stub('apt-get', 'cat "$STUBS/apt"');
    write(
      at('stubs', 'apt'),
      'Inst openssl [3.0.13-0ubuntu3.1] (3.0.13-0ubuntu3.4 Ubuntu:24.04/noble-security [amd64])\n' +
        'Inst vim [2:9.1] (2:9.1.1 Ubuntu:24.04/noble-updates [amd64])\n',
    );
    write(
      at('root', 'etc', 'nginx', 'sites-enabled', 'shop'),
      'server {\n  server_name shop.example.com _;\n}\n',
    );
    stub(
      'openssl',
      [
        'case "$1" in',
        '  s_client) printf -- "-----BEGIN CERTIFICATE-----\\nAAA\\n-----END CERTIFICATE-----\\n" ;;',
        '  x509) for a in "$@"; do case "$a" in -checkhost) echo "Hostname does match certificate" ;; -enddate) echo "notAfter=Jan 1 2030" ;; esac; done ;;',
        'esac',
      ].join('\n'),
    );
    write(at('stubs', 'date'), `${now + 2 * 86_400}\n`);
    run(config());
    expect(read(at('state', 'security.tsv'))).toBe(`openssl\t${now - 300}\n`);
    expect(alerts().map(([rule, subject, severity]) => [rule, subject, severity])).toEqual([
      ['certificate', 'shop.example.com', 'critical'],
    ]);
    // Four days later the update has waited past the rule's three.
    now += 4 * 86_400;
    write(at('stubs', 'date'), `${now + 30 * 86_400}\n`);
    run(config());
    expect(alerts().map(([rule, subject, , state]) => [rule, subject, state])).toEqual([
      ['securityUpdates', '', 'firing'],
      ['certificate', 'shop.example.com', 'firing'],
    ]);
  });
});
