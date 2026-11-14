import { defaultMonitorRules, type MonitorKernel } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { defaultMonitorPrefs } from '#core/store/monitor-prefs';
import { evaluateRules, type RuleFacts } from '../rules';
import type { StoredService } from '../store';

// Monitor applet design §4.11: the Phase 1 rules, as pure functions of what a check read.

const NOW = Date.UTC(2026, 11, 1, 10, 0, 0);
const DAY = 86_400_000;
const rules = defaultMonitorRules();
const prefs = defaultMonitorPrefs();
const facts = (overrides: Partial<RuleFacts>): RuleFacts => ({ serverName: 'web-1', now: NOW, ...overrides });

const service = (name: string, downChecks: number, watched = true): StoredService => ({
  id: `${name}.service`,
  kind: 'systemd',
  name,
  state: downChecks > 0 ? 'failed' : 'running',
  since: null,
  restarts: null,
  memoryBytes: null,
  lastResult: null,
  watched,
  logSourceIds: [],
  downChecks,
});

const kernel = (overrides: Partial<MonitorKernel> = {}): MonitorKernel => ({
  running: '6.8.0-48-generic',
  newestInstalled: '6.8.0-48-generic',
  pending: null,
  rebootRequired: false,
  rebootPackages: [],
  livepatch: null,
  ...overrides,
});

describe('monitor rules', () => {
  it('evaluates only the rules whose check ran', () => {
    const result = evaluateRules(facts({ services: [] }), rules, prefs);
    expect([...result.evaluated]).toEqual(['serviceDown']);
    expect(result.conditions).toEqual([]);
  });

  it('fires serviceDown for a watched service down in two checks in a row, one alert per unit', () => {
    const result = evaluateRules(
      facts({ services: [service('nginx', 2), service('redis', 1), service('cron', 5, false)] }),
      rules,
      prefs,
    );
    expect(result.conditions).toEqual([
      expect.objectContaining({
        ruleId: 'serviceDown',
        subject: 'nginx.service',
        severity: 'high',
        title: 'web-1 · nginx is down',
        data: { state: 'failed', name: 'nginx' },
      }),
    ]);
  });

  it('fires disk per mount at the threshold, critical near full, inodes too', () => {
    const disk = (mount: string, used: number, inodesPct: number | null = null) => ({
      mount,
      type: 'ext4',
      sizeBytes: 100,
      usedBytes: used,
      inodesPct,
    });
    const result = evaluateRules(
      facts({ disks: [disk('/', 89), disk('/var', 91), disk('/srv', 10, 99)] }),
      rules,
      prefs,
    );
    expect(result.conditions.map((c) => [c.subject, c.severity, c.title])).toEqual([
      ['/var', 'high', 'web-1 · /var is 91% full'],
      ['/srv', 'critical', 'web-1 · /srv is 99% full'],
    ]);
  });

  it('fires errorSpike past max(20, 3 × the median), and newErrorGroup for app sources only', () => {
    const groups = [
      { groupId: 'g1', source: 'shop laravel.log', appSource: true },
      { groupId: 'g2', source: 'nginx errors', appSource: false },
    ];
    const quiet = evaluateRules(facts({ errors: { last5: 19, median5: 1, newGroups: [] } }), rules, prefs);
    expect(quiet.conditions).toEqual([]);
    const spike = evaluateRules(
      facts({ errors: { last5: 29, median5: 10, newGroups: groups } }),
      rules,
      prefs,
    );
    expect(spike.conditions.map((c) => [c.ruleId, c.subject])).toEqual([['newErrorGroup', 'g1']]);
    const big = evaluateRules(facts({ errors: { last5: 30, median5: 10, newGroups: [] } }), rules, prefs);
    expect(big.conditions[0]).toMatchObject({
      ruleId: 'errorSpike',
      size: 30,
      title: 'web-1 · 30 errors in 5 minutes',
    });
    // A new group's alert names its source, never the line.
    expect(spike.conditions[0]).toMatchObject({ title: 'web-1 · A new error in shop laravel.log' });
  });

  it('fires securityUpdates for those waiting past the days, kernel for a reboot or a pending update', () => {
    const update = (name: string, daysAgo: number, security = true) => ({
      name,
      from: '1',
      to: '2',
      security,
      origin: 'noble-security',
      phased: false,
      firstSeenAt: new Date(NOW - daysAgo * DAY).toISOString(),
    });
    const result = evaluateRules(
      facts({
        updates: {
          pending: [update('openssl', 4), update('sudo', 3), update('curl', 1), update('vim', 9, false)],
          kernel: kernel({
            newestInstalled: '6.8.0-49-generic',
            rebootPackages: ['linux-image-6.8.0-49-generic'],
          }),
        },
      }),
      rules,
      prefs,
    );
    expect(result.conditions).toEqual([
      expect.objectContaining({
        ruleId: 'securityUpdates',
        size: 2,
        title: 'web-1 · 2 security updates waiting over 3 days',
        body: 'openssl, sudo',
      }),
      expect.objectContaining({
        ruleId: 'kernel',
        title: 'web-1 · Reboot needed for kernel 6.8.0-49-generic',
      }),
    ]);
    const pending = evaluateRules(
      facts({ updates: { pending: [], kernel: kernel({ pending: '6.8.0-50-generic' }) } }),
      rules,
      prefs,
    );
    expect(pending.conditions[0]?.title).toBe('web-1 · Kernel update pending (6.8.0-50-generic)');
  });

  it('fires unreachable after three checks, memory after its samples, and a new login address at info', () => {
    const result = evaluateRules(
      facts({
        unreachableChecks: 3,
        memoryLowSamples: 3,
        newLogins: [{ user: 'deploy', address: '198.51.100.7' }],
      }),
      rules,
      prefs,
    );
    expect(result.conditions.map((c) => [c.ruleId, c.severity])).toEqual([
      ['unreachable', 'high'],
      ['memory', 'high'],
      ['newLoginAddress', 'info'],
    ]);
    expect(
      evaluateRules(facts({ unreachableChecks: 2, memoryLowSamples: 2 }), rules, prefs).conditions,
    ).toEqual([]);
  });

  it('follows the setting and the Server’s switch, but hostKeyChanged is always on', () => {
    const off = { ...rules, serviceDown: { enabled: false } };
    expect(evaluateRules(facts({ services: [service('nginx', 2)] }), off, prefs).conditions).toEqual([]);
    const switchedOn = { ...prefs, rules: { serviceDown: true } };
    expect(
      evaluateRules(facts({ services: [service('nginx', 2)] }), off, switchedOn).conditions,
    ).toHaveLength(1);
    // Evaluated but off: its alerts resolve.
    expect([...evaluateRules(facts({ services: [] }), off, prefs).evaluated]).toEqual(['serviceDown']);
    const hostKey = evaluateRules(facts({ hostKeyChanged: true }), rules, prefs);
    expect(hostKey.conditions[0]).toMatchObject({ ruleId: 'hostKeyChanged', severity: 'critical' });
  });

  // Monitor applet design §4.9 (MON-33, 2.61.0): a reboot that didn't come back, or came back wrong.
  it('fires rebootFailed for a reboot that didn’t come back, or came back on another kernel or with services down', () => {
    const reboot = (
      state: 'done' | 'notBack' | 'checkFailed',
      kernel = '6.8.0-49-generic',
      down: string[] = [],
    ) => facts({ reboot: { state, expectedKernel: '6.8.0-49-generic', kernel, servicesDown: down } });
    expect(evaluateRules(reboot('notBack'), rules, prefs).conditions).toEqual([
      expect.objectContaining({
        ruleId: 'rebootFailed',
        subject: null,
        severity: 'high',
        title: 'web-1 · Didn’t come back after the reboot',
      }),
    ]);
    const wrong = evaluateRules(
      reboot('checkFailed', '6.8.0-48-generic', ['nginx.service', 'php8.3-fpm.service']),
      rules,
      prefs,
    );
    expect(wrong.conditions).toEqual([
      expect.objectContaining({
        ruleId: 'rebootFailed',
        title: 'web-1 · Came back from the reboot with problems',
        body: 'Running kernel 6.8.0-48-generic, not 6.8.0-49-generic. Not running: nginx.service, php8.3-fpm.service.',
        data: { kernel: '6.8.0-48-generic', servicesDown: ['nginx.service', 'php8.3-fpm.service'] },
      }),
    ]);
    // Done: evaluated, so an earlier alert resolves; off: evaluated and quiet.
    const done = evaluateRules(reboot('done'), rules, prefs);
    expect([[...done.evaluated], done.conditions]).toEqual([['rebootFailed'], []]);
    const off = { ...rules, rebootFailed: { enabled: false } };
    expect(evaluateRules(reboot('notBack'), off, prefs).conditions).toEqual([]);
  });

  it('opens siteDown after 2 checks in a row not as expected, and siteSlow over the p95 threshold (WP 16.22)', () => {
    const sites = [
      { key: 'shop.example.com/', status: 0, bad: 2, p95Ms: null },
      { key: 'shop.example.com/health', status: 503, bad: 3, p95Ms: 40 },
      { key: 'blog.example.com/', status: 200, bad: 1, p95Ms: 2500 },
      { key: 'docs.example.com/', status: 200, bad: 0, p95Ms: 2000 },
    ];
    const result = evaluateRules(facts({ sites }), rules, prefs);
    expect([...result.evaluated].sort()).toEqual(['siteDown', 'siteSlow']);
    expect(result.conditions.map((c) => [c.ruleId, c.subject, c.severity, c.title, c.body])).toEqual([
      [
        'siteDown',
        'shop.example.com/',
        'high',
        'web-1 · shop.example.com/ is down',
        'It didn’t answer in 2 checks in a row.',
      ],
      [
        'siteDown',
        'shop.example.com/health',
        'high',
        'web-1 · shop.example.com/health is down',
        'It answered 503 in 3 checks in a row.',
      ],
      [
        'siteSlow',
        'blog.example.com/',
        'info',
        'web-1 · blog.example.com/ is slow',
        'Its p95 response time over 15 minutes is 2.5 s.',
      ],
    ]);
    const off = { ...prefs, rules: { siteDown: false, siteSlow: false } };
    expect(evaluateRules(facts({ sites }), rules, off).conditions).toEqual([]);
  });

  it('opens diskForecast within its days, a warning within warnDays (WP 16.23)', () => {
    const forecasts = [
      { mount: '/', days: 5 },
      { mount: '/srv', days: 12 },
      { mount: '/var', days: 20 },
    ];
    const result = evaluateRules(facts({ forecasts }), rules, prefs);
    expect(result.conditions.map((c) => [c.subject, c.severity, c.title])).toEqual([
      ['/', 'medium', 'web-1 · / will be full in about 5 days'],
      ['/srv', 'info', 'web-1 · /srv will be full in about 12 days'],
    ]);
    expect([...evaluateRules(facts({}), rules, prefs).evaluated]).not.toContain('diskForecast');
  });
});
