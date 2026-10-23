import type { ServerOperation } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  canChange,
  commandLine,
  diffLines,
  facts,
  isFinalJob,
  jobTone,
  sizeOf,
  uptimeOf,
} from '../composables/view';

// WP 15.15a (deploy Phase 2 plan §3.1, §3.3): what the Server page shows, as plain functions of the contract's values.

const command = (argv: string[], sudo = true): Extract<ServerOperation, { kind: 'command' }> => ({
  kind: 'command',
  argv,
  sudo,
  why: 'validate',
});

describe('commandLine', () => {
  it('shows a privileged command exactly as it runs: sudo -n -- and the argv', () => {
    expect(commandLine(command(['nginx', '-t']))).toBe('sudo -n -- nginx -t');
    expect(commandLine(command(['systemctl', 'reload', 'nginx'], false))).toBe('systemctl reload nginx');
  });

  it('quotes an argument a reader could split or misread, so the argv stays unambiguous', () => {
    expect(commandLine(command(['ufw', 'allow', 'from', '10.0.0.0/8', 'comment', 'office vpn']))).toBe(
      "sudo -n -- ufw allow from 10.0.0.0/8 comment 'office vpn'",
    );
    expect(commandLine(command(['echo', "it's", '', '$HOME;rm']))).toBe(
      `sudo -n -- echo 'it'\\''s' '' '$HOME;rm'`,
    );
  });
});

describe('diffLines', () => {
  it('marks the headers, hunks, added, removed and unchanged lines of a unified diff', () => {
    const diff = [
      '--- /etc/nginx/sites-available/a.conf',
      '+++ /etc/nginx/sites-available/a.conf',
      '@@ -1,3 +1,3 @@',
      ' server {',
      '-    add_header X-Debug 1;',
      '+    index index.php;',
      '--- not a header once the hunks began',
      '',
    ].join('\n');
    expect(diffLines(diff).map((line) => line.kind)).toEqual([
      'header',
      'header',
      'hunk',
      'context',
      'remove',
      'add',
      'remove',
    ]);
    expect(diffLines(diff)[4]?.text).toBe('-    add_header X-Debug 1;');
  });

  it('gives nothing for an empty diff', () => {
    expect(diffLines('')).toEqual([]);
  });
});

describe('facts', () => {
  it('joins the facts there are, leaving out the missing ones', () => {
    expect(facts('PHP 8.3', null, 'TLS', undefined, '', 'Enabled')).toBe('PHP 8.3 · TLS · Enabled');
    expect(facts()).toBe('');
  });
});

describe('the probe and jobs in words', () => {
  it('allows changes only as root or with passwordless sudo (§3.3)', () => {
    expect(canChange('root')).toBe(true);
    expect(canChange('sudo')).toBe(true);
    expect(canChange('sudoPassword')).toBe(false);
    expect(canChange('none')).toBe(false);
  });

  it('sizes kilobytes in the largest unit that keeps a whole number', () => {
    expect(sizeOf(80_000_000)).toEqual({ unit: 'gigabyte', value: 76.3 });
    expect(sizeOf(512_000)).toEqual({ unit: 'megabyte', value: 500 });
  });

  it('says uptime in days, then hours, then minutes', () => {
    expect(uptimeOf(1_209_600)).toEqual({ unit: 'day', value: 14 });
    expect(uptimeOf(7_200)).toEqual({ unit: 'hour', value: 2 });
    expect(uptimeOf(90)).toEqual({ unit: 'minute', value: 1 });
  });

  it('tones a job’s state, and knows which states are final', () => {
    expect(jobTone('succeeded')).toBe('success');
    expect(jobTone('reverted')).toBe('danger');
    expect(jobTone('waitingGuard')).toBe('warning');
    expect(isFinalJob('reverted')).toBe(true);
    expect(isFinalJob('waitingGuard')).toBe(false);
    expect(isFinalJob('detached')).toBe(false);
  });
});
