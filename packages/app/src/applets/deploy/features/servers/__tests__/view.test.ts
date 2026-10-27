import { brand } from '@suite/brand';
import type { ServerJob, ServerOperation } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  BLANK_RULE,
  belongsTo,
  canChange,
  commandLine,
  diffLines,
  draftOf,
  facts,
  fileRequest,
  handEditDiff,
  isFinalJob,
  jobTone,
  managedHash,
  recordedBody,
  ruleOf,
  serviceActions,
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

describe('the sections’ rules', () => {
  it('offers a service only what its state allows', () => {
    expect(serviceActions(undefined)).toEqual(['install']);
    expect(serviceActions({ installed: false, active: false })).toEqual(['install']);
    expect(serviceActions({ installed: true, active: true })).toEqual(['restart', 'stop', 'remove']);
    expect(serviceActions({ installed: true, active: false })).toEqual(['start', 'remove']);
  });

  it('matches a managed file to the environment its header names', () => {
    const file = { projectLabel: 'shop', environmentKey: 'staging' };
    expect(belongsTo(file, { projectName: 'shop', environmentKey: 'staging' })).toBe(true);
    expect(belongsTo(file, { projectName: 'shop', environmentKey: 'production' })).toBe(false);
    expect(
      belongsTo(
        { projectLabel: null, environmentKey: null },
        { projectName: 'shop', environmentKey: 'staging' },
      ),
    ).toBe(false);
  });

  it('rewrites a drifted file through its area’s apply, never a renewal hook or a stranger’s file', () => {
    const env = { projectId: 'p1', environmentKey: 'staging' };
    expect(fileRequest({ area: 'workers' }, env)).toEqual({ area: 'workers', ...env, action: 'apply' });
    expect(fileRequest({ area: 'tls' }, env)).toBeNull();
    // Deploy Phase 3 plan §3.2: provisioning's files (sshd, keys, swap, apt, the profile) come from a provisioning run.
    expect(fileRequest({ area: 'provision' }, env)).toBeNull();
    // Deploy Phase 4 plan §3.4: a backup's or a heartbeat's files come from their own timers' change sets.
    expect(fileRequest({ area: 'backup' }, env)).toBeNull();
    expect(fileRequest({ area: 'heartbeat' }, env)).toBeNull();
    expect(fileRequest({ area: 'site' }, null)).toBeNull();
  });

  it('reads a firewall rule draft with the contract’s schema, naming the first wrong field', () => {
    expect(ruleOf({ ...BLANK_RULE, port: ' 443 ', comment: ' https ' })).toEqual({
      rule: { action: 'allow', port: 443, toPort: null, proto: 'tcp', from: 'any', comment: 'https' },
    });
    expect(ruleOf({ ...BLANK_RULE, port: '' })).toEqual({ field: 'port' });
    expect(ruleOf({ ...BLANK_RULE, port: '22', from: 'nope' })).toEqual({ field: 'from' });
    expect(ruleOf({ ...BLANK_RULE, port: '6000', toPort: '5000' })).toEqual({ field: 'toPort' });
    expect(ruleOf({ ...BLANK_RULE, port: '22', comment: 'semi;colon' })).toEqual({ field: 'comment' });
    const rule = {
      action: 'limit',
      port: 22,
      toPort: null,
      proto: 'tcp',
      from: '10.0.0.0/8',
      comment: 'ssh',
    } as const;
    expect(ruleOf(draftOf(rule))).toEqual({ rule });
  });
});

describe('the hand edit Keep live keeps (the #284 review’s PR 15 follow-up)', () => {
  const exe = brand.executableName;
  const HASH = 'a'.repeat(64);
  const PATH = `/etc/nginx/sites-available/${exe}-var-www-shop.conf`;
  const stamped = (hash: string, body: string) =>
    `# ${exe}-managed v1 sha256:${hash} · Shop · staging\n${body}`;

  it('reads the hash a managed header names, and nothing else', () => {
    expect(managedHash(stamped(HASH, 'server {}\n'))).toBe(HASH);
    expect(managedHash(`; ${exe}-managed v1 sha256:${HASH} · pool\n[shop]\n`)).toBe(HASH);
    expect(managedHash('server {}\n')).toBeNull();
    expect(managedHash(`#${exe}-managed v1 sha256:${HASH}\n`)).toBeNull();
    expect(managedHash(`# other-managed v1 sha256:${HASH}\n`)).toBeNull();
    expect(managedHash(`# ${exe}-managed v1 sha256:${'A'.repeat(64)}\n`)).toBeNull();
    expect(managedHash(null)).toBeNull();
  });

  it('finds the body a job wrote under the hash the live header names', () => {
    const job = (path: string, after: string | null) =>
      ({
        changeSet: {
          operations: [
            { kind: 'command', argv: ['nginx', '-t'], sudo: true, why: 'validate' },
            {
              kind: 'file',
              path,
              owner: 'root',
              group: 'root',
              mode: '0644',
              before: null,
              beforeHash: null,
              after,
              diff: '',
              drift: null,
            },
          ],
        },
      }) as unknown as Pick<ServerJob, 'changeSet'>;
    expect(recordedBody(job(PATH, stamped(HASH, 'recorded\n')), PATH, HASH)).toBe('recorded\n');
    expect(recordedBody(job(PATH, stamped('b'.repeat(64), 'other\n')), PATH, HASH)).toBeNull();
    expect(recordedBody(job(`${PATH}.old`, stamped(HASH, 'recorded\n')), PATH, HASH)).toBeNull();
    expect(recordedBody(job(PATH, null), PATH, HASH)).toBeNull();
    expect(recordedBody(job(PATH, 'no header\n'), PATH, HASH)).toBeNull();
  });

  it('shows the edit as a unified diff with three lines of context', () => {
    const recorded = `${['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].join('\n')}\n`;
    expect(handEditDiff(recorded, recorded.replace('e\n', 'e\nX\n'))).toBe(
      '@@ -3,6 +3,7 @@\n c\n d\n e\n+X\n f\n g\n h\n',
    );
    expect(handEditDiff(recorded, recorded.replace('a\n', '').replace('j\n', 'J\n'))).toBe(
      '@@ -1,4 +1,3 @@\n-a\n b\n c\n d\n@@ -7,4 +6,4 @@\n g\n h\n i\n-j\n+J\n',
    );
    expect(handEditDiff(recorded, recorded)).toBe('');
    // Every line keeps its sign, so a removed line that starts with `--` is never read as a file header.
    expect(diffLines(handEditDiff('-- x\n', '-- y\n')).map((line) => line.kind)).toEqual([
      'hunk',
      'remove',
      'add',
    ]);
  });
});
