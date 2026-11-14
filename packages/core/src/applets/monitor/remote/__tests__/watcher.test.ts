import { defaultMonitorRules } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { MONITOR_WATCH, watchConfigBody } from '#core/servers/monitor-watch';
import { parseWatcher, watcherDrift } from '../watcher';
import { frame, framed, framedLines } from './framing';

// The monitor watcher as mon_watcher frames it (monitor applet design §4.10; WP 16.20): its files' hashes, its config,
// its last run, what it fired and its samples. Its state is the monitor login's: a line that doesn't fit is left out.

const NOW = Date.parse('2026-11-14T10:00:00Z');
const AT = NOW / 1000 - 600;
const H = 'a'.repeat(64);
const config = {
  rules: defaultMonitorRules(),
  units: ['nginx.service'],
  sources: [],
  channels: { webhook: 'slack' as const, email: false },
  perHour: 6,
};

const read = (lines: string[]) => parseWatcher(framed(lines), AT - 1, NOW);

describe('the watcher read', () => {
  it('reads its files, config, last run, sent alerts and samples', () => {
    const watcher = read([
      frame('w.user', '1'),
      frame('w.file', MONITOR_WATCH.script, H, H),
      frame('w.file', MONITOR_WATCH.conf, H, 'b'.repeat(64)),
      frame('w.file', MONITOR_WATCH.service, 'absent'),
      frame('w.file', '/etc/shadow', H, H),
      ...framedLines('wconf', `# header\n${watchConfigBody(config)}`),
      frame('w.last', String(AT)),
      ...framedLines(
        'walert',
        [
          `serviceDown\tnginx.service\thigh\tfiring\t${AT}\t${AT}\twebhook\t1\t0\t${AT}\tnginx is down`,
          `kernel\t\tmedium\tfiring\t${AT}\t\t\t1\t0\t${AT}\tReboot needed`,
          `disk\t/srv\tcritical\tresolved\t${AT}\t${AT}\temail\t1\t2\t${AT}\t/srv is 99% full`,
        ].join('\n'),
      ),
      ...framedLines(
        'wsample',
        [`${AT}\tload.1\t\t0.5`, `${AT}\tdisk.used\t/\t72`, `${AT + 300}\tmem.used\t\t61.5`].join('\n'),
      ),
    ]);
    expect(watcher).toMatchObject({
      user: true,
      sendmail: false,
      sendmailPrivileged: false,
      config,
      lastRunAt: AT * 1000,
    });
    expect(watcher.files.map((file) => file.state)).toEqual([
      { header: H, body: H },
      { header: H, body: 'b'.repeat(64) },
      'absent',
      'foreign',
    ]);
    expect(watcherDrift(watcher.files)).toEqual({ installed: true, drift: 'foreign' });
    expect(watcher.alerts).toEqual([
      {
        ruleId: 'serviceDown',
        subject: 'nginx.service',
        severity: 'high',
        state: 'firing',
        firedAt: AT * 1000,
        sentAt: AT * 1000,
        via: 'webhook',
        size: 1,
        title: 'nginx is down',
      },
      expect.objectContaining({ ruleId: 'kernel', subject: null, sentAt: null, via: null }),
      expect.objectContaining({ ruleId: 'disk', subject: '/srv', state: 'resolved', via: 'email' }),
    ]);
    expect(watcher.samples).toEqual([
      {
        at: AT,
        values: [
          { metric: 'load.1', series: null, value: 0.5 },
          { metric: 'disk.used', series: '/', value: 72 },
        ],
      },
      { at: AT + 300, values: [{ metric: 'mem.used', series: null, value: 61.5 }] },
    ]);
  });

  it('leaves out what doesn’t fit: another rule, a bad subject, a send without how, a sample from before or after', () => {
    const watcher = read([
      ...framedLines(
        'walert',
        [
          `hostKeyChanged\t\tcritical\tfiring\t${AT}\t${AT}\twebhook\t1\t0\t${AT}\tx`,
          `serviceDown\tnginx; reboot\thigh\tfiring\t${AT}\t${AT}\twebhook\t1\t0\t${AT}\tx`,
          `kernel\t\tmedium\tfiring\t${AT}\t${AT}\t\t1\t0\t${AT}\tReboot needed`,
          `disk\t/\turgent\tfiring\t${AT}\t\t\t1\t0\t${AT}\t/ is full`,
          `disk\t/\thigh\tfiring\t${AT}\t\t\t1\t0\t${AT}`,
        ].join('\n'),
      ),
      ...framedLines(
        'wsample',
        [
          `${AT - 1}\tload.1\t\t0.5`,
          `${NOW / 1000 + 60}\tload.1\t\t0.5`,
          `${AT}\tnet.rx\teth0\t5`,
          `${AT}\tload.1\t/\t0.5`,
          `${AT}\tdisk.used\t\t72`,
          `${AT}\tload.1\t\t-1`,
        ].join('\n'),
      ),
    ]);
    expect(watcher.alerts).toEqual([]);
    expect(watcher.samples).toEqual([]);
    expect(watcher.config).toBeNull();
    expect(watcherDrift(watcher.files)).toEqual({ installed: true, drift: 'foreign' });
  });

  it('takes its site checks: siteDown by the site’s key, and site samples by it, nothing else as one', () => {
    const watcher = read([
      ...framedLines(
        'walert',
        [
          `siteDown\tshop.example.com/health\thigh\tfiring\t${AT}\t${AT}\twebhook\t1\t0\t${AT}\tshop.example.com/health is down`,
          `siteDown\tshop.example.com/../x\thigh\tfiring\t${AT}\t${AT}\twebhook\t1\t0\t${AT}\tx`,
          `siteDown\t/health\thigh\tfiring\t${AT}\t${AT}\twebhook\t1\t0\t${AT}\tx`,
        ].join('\n'),
      ),
      ...framedLines(
        'wsample',
        [`${AT}\tsite.status\tshop.example.com/health\t503`, `${AT}\tsite.ms\tshop.example.com\t40`].join(
          '\n',
        ),
      ),
    ]);
    expect(watcher.alerts.map((alert) => [alert.ruleId, alert.subject])).toEqual([
      ['siteDown', 'shop.example.com/health'],
    ]);
    expect(watcher.samples).toEqual([
      { at: AT, values: [{ metric: 'site.status', series: 'shop.example.com/health', value: 503 }] },
    ]);
  });

  it('says when the sendmail there needs privileges the watcher runs without', () => {
    expect(read([frame('w.sendmail', '1'), frame('w.sendmail.privileged', '1')])).toMatchObject({
      sendmail: true,
      sendmailPrivileged: true,
    });
  });

  it('is not installed with every file absent, and missing with one gone', () => {
    const files = [MONITOR_WATCH.script, MONITOR_WATCH.conf, MONITOR_WATCH.service, MONITOR_WATCH.timer];
    expect(watcherDrift(files.map((path) => ({ path, state: 'absent' as const })))).toEqual({
      installed: false,
      drift: null,
    });
    expect(
      watcherDrift(
        files.map((path) => ({
          path,
          state: path === MONITOR_WATCH.timer ? ('absent' as const) : { header: H, body: H },
        })),
      ),
    ).toEqual({ installed: true, drift: 'missing' });
  });
});
