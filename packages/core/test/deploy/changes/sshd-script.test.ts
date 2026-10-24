import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { ServerOperation } from '@suite/contracts';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { buildJobScript, type JobGuard, type SshdGuard } from '#core/applets/deploy/changes/script';
import { checkSshdLogins, confirmScript } from '#core/applets/deploy/jobs/guard';
import type { SshSession } from '@suite/ssh';
import { jobFiles, jobRunDir, parseJobOutcome, type JobOutcome } from '#core/applets/deploy/jobs/protocol';

// sshd's lockout guard (deploy Phase 3 plan §3.5): the job script's checks, and the job run with this machine's bash.
// A fake `sudo` runs its argv as this user with every argument under /etc/ moved into a folder of the test's own; a
// fake `sshd` answers `-t` with the exit code the test sets and `-T` with the settings file the test writes; fake
// `systemctl` logs each call and whether the timed revert was armed then; `setsid -f` starts a session of its own (macOS
// has no setsid); and `cp --remove-destination` (GNU's) is played with rm and cp, as BSD cp lacks it.

const exe = brand.executableName;
const MARKER = 'fedcba9876543210fedcba9876543210';
const HARDENING = `/etc/ssh/sshd_config.d/00-${exe}-hardening.conf`;
const KEYS_DROP_IN = `/etc/ssh/sshd_config.d/00-${exe}-keys.conf`;
const KEYS = `/etc/ssh/${exe}-keys/deploy`;
const OLD_HARDENING = 'PasswordAuthentication yes\n';
const NEW_HARDENING =
  'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin prohibit-password\n';
const NEW_DROP_IN = `AuthorizedKeysFile .ssh/authorized_keys .ssh/authorized_keys2 /etc/ssh/${exe}-keys/%u\n`;
/** What `sshd -T` prints once the new files are read: the lines the guard expects, and others. */
const HARDENED =
  'port 22\npasswordauthentication no\nkbdinteractiveauthentication no\npermitrootlogin prohibit-password\n';
const EXPECT = [
  'passwordauthentication no',
  'kbdinteractiveauthentication no',
  'permitrootlogin prohibit-password',
];

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

function fileOp(target: string, before: string | null, after: string | null): ServerOperation {
  return {
    kind: 'file',
    path: target,
    owner: 'root',
    group: 'root',
    mode: '0644',
    before,
    beforeHash: before === null ? null : sha(before),
    after,
    diff: '',
    drift: before === null ? 'missing' : 'outOfDate',
  };
}

const command = (why: 'validate' | 'reload' | 'other' | 'firewall', ...argv: string[]): ServerOperation => ({
  kind: 'command',
  argv,
  sudo: true,
  why,
});

/** The `ssh` step's change set: the hardening drop-in replaced, the keys drop-in new, checked, then sshd reloaded. */
const HARDEN: ServerOperation[] = [
  fileOp(HARDENING, OLD_HARDENING, NEW_HARDENING),
  fileOp(KEYS_DROP_IN, null, NEW_DROP_IN),
  command('validate', 'sshd', '-t'),
  command('reload', 'systemctl', 'reload', 'ssh'),
];

const GUARD: SshdGuard = {
  kind: 'sshd',
  seconds: 2,
  logins: ['root', 'deploy'],
  client: '192.168.4.7',
  local: { address: '10.0.0.5', port: 22 },
  expect: EXPECT,
};

const BUILD = {
  jobId: 'job_text',
  marker: MARKER,
  files: jobFiles(jobRunDir('/home/deploy', 'job_text')),
  lockDir: `/run/lock/${exe}-server`,
  by: 'Ada',
  privilege: 'sudo' as const,
};
const build = (operations: ServerOperation[], guard?: JobGuard) => () =>
  buildJobScript({ ...BUILD, operations, ...(guard === undefined ? {} : { guard }) });

// ── The job script's checks ──────────────────────────────────────────────────────────────────────────────────

describe('an sshd change set’s job script', () => {
  it('checks sshd’s settings last in validate, and arms the revert before anything reloads sshd', () => {
    const { text, steps } = build(HARDEN, GUARD)();
    expect(steps).toEqual(['lock', 'verify', 'files', 'validate', 'reload', 'guard', 'unlock']);
    const body = text.slice(text.lastIndexOf('job_lock'));
    const order = ['job_end validate', 'job_sshd_check', 'job_reload_begin', 'job_sshd_arm', 'job_command 3'];
    const at = (line: string) => body.split('\n').indexOf(line);
    // validate's commands, then the check before the step ends; the reload step arms first, then reloads.
    expect(at('job_sshd_check')).toBeLessThan(at('job_end validate'));
    expect(at('job_sshd_arm')).toBe(at('job_reload_begin') + 1);
    expect(at('job_command 3')).toBeGreaterThan(at('job_sshd_arm'));
    expect(order.every((line) => at(line) >= 0)).toBe(true);
    expect(body.split('\n').at(-3)).toBe('job_sshd_guard');
    expect(text).toContain(`JOB_SSHD_LOGINS=('root' 'deploy')`);
    expect(text).toContain(`JOB_SSHD_CLIENT='192.168.4.7'`);
    expect(text).toContain(`'passwordauthentication no'`);
  });

  it('refuses sshd’s files, or a reload of sshd, without its guard (review of #318)', () => {
    expect(build([fileOp(KEYS, null, 'ssh-ed25519 AAAA ops\n')])).toThrow('/etc/ssh/');
    expect(build(HARDEN)).toThrow('/etc/ssh/');
    for (const argv of [
      ['systemctl', 'reload', 'ssh'],
      ['systemctl', 'restart', 'ssh.service'],
      ['systemctl', 'stop', 'ssh.socket'],
      ['systemctl', 'reload', 'sshd'],
    ])
      expect(build([command('other', ...argv)]), argv.join(' ')).toThrow('timed revert');
  });

  // Review of #320 (B1): nothing but the one reload, after the arm, may make sshd read its new files.
  it('refuses any other command that names sshd’s units, in any step', () => {
    const files = HARDEN.slice(0, 2);
    const check = command('validate', 'sshd', '-t');
    const reload = command('reload', 'systemctl', 'reload', 'ssh');
    for (const operations of [
      [...files, check, command('validate', 'systemctl', 'restart', 'ssh'), reload],
      [command('other', 'systemctl', 'restart', 'sshd'), ...files, check, reload],
      [...files, check, command('validate', 'systemctl', 'reload', 'ssh.socket'), reload],
      [...files, check, command('validate', 'systemctl', 'kill', 'ssh.service'), reload],
    ])
      expect(
        build(operations, GUARD),
        JSON.stringify(operations.map((op) => op.kind === 'command' && op.argv)),
      ).toThrow('sshd');
  });

  it('arms the revert flag before it starts the revert, so a cancel in between still puts things back', () => {
    const { text } = build(HARDEN, GUARD)();
    const arm = text.slice(text.indexOf('job_guard_arm() {'));
    expect(arm.indexOf('JOB_GUARD_ARMED=true')).toBeLessThan(arm.indexOf('setsid -f nohup bash'));
  });

  it('refuses an sshd change set that does anything else, or a guard it can’t keep', () => {
    const site = `/etc/nginx/sites-available/${exe}-var-www-shop.conf`;
    const rest = HARDEN.slice(1);
    for (const operations of [
      [fileOp(site, null, 'server {}\n'), ...HARDEN.slice(2)], // a file outside /etc/ssh/
      HARDEN.slice(2), // no file
      [HARDEN[0]!, HARDEN[1]!, HARDEN[3]!], // no sshd -t
      [...HARDEN.slice(0, 3), command('reload', 'systemctl', 'restart', 'ssh')],
      [
        ...HARDEN.slice(0, 3),
        command('reload', 'systemctl', 'reload', 'ssh'),
        command('reload', 'systemctl', 'reload', 'nginx'),
      ],
      [
        { kind: 'packages', install: ['openssh-server'], remove: [], sources: [] } as ServerOperation,
        ...HARDEN,
      ],
      [...HARDEN, command('other', 'systemctl', 'daemon-reload')], // a command after the reload
    ])
      expect(build(operations, GUARD), JSON.stringify(operations.map((op) => op.kind))).toThrow();
    for (const guard of [
      { ...GUARD, seconds: 0 },
      { ...GUARD, seconds: 3601 },
      { ...GUARD, logins: [] },
      { ...GUARD, logins: ['root', 'root'] },
      { ...GUARD, logins: ['Root'] },
      { ...GUARD, client: '192.168.4.0/24' },
      { ...GUARD, client: 'web-1.example.com' },
      { ...GUARD, local: { address: '10.0.0.5/8', port: 22 } },
      { ...GUARD, local: { address: '10.0.0.5', port: 0 } },
      { ...GUARD, expect: [] },
      { ...GUARD, expect: ['PasswordAuthentication no'] },
      { ...GUARD, expect: ['passwordauthentication no\nx'] },
    ])
      expect(build(HARDEN, guard), JSON.stringify(guard)).toThrow('sshd guard');
    expect(build(rest, GUARD)).not.toThrow();
  });
});

// ── The job, run ─────────────────────────────────────────────────────────────────────────────────────────────

const root = mkdtempSync(path.join(tmpdir(), 'deploy-sshd-'));
const reverts: number[] = [];
afterAll(() => {
  for (const pid of reverts)
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  rmSync(root, { recursive: true, force: true });
});
const fs = path.join(root, 'fs');
const bin = path.join(root, 'bin');
const lockDir = path.join(root, 'lock', `${exe}-server`);
const unix = process.platform !== 'win32';
const at = (file: string) => path.join(fs, file);
const ENV = (runDir: string) => ({
  PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
  HOME: root,
  FAKE_ROOT: fs,
  RUN_DIR: runDir,
});

function script(name: string, text: string): void {
  writeFileSync(path.join(bin, name), `#!/bin/bash\n${text}`);
  chmodSync(path.join(bin, name), 0o755);
}

beforeEach(() => {
  rmSync(fs, { recursive: true, force: true });
  rmSync(path.join(root, 'lock'), { recursive: true, force: true });
  mkdirSync(at('etc/ssh/sshd_config.d'), { recursive: true });
  mkdirSync(at(`etc/ssh/${exe}-keys`), { recursive: true });
  mkdirSync(path.dirname(lockDir), { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(at(HARDENING), OLD_HARDENING);
  writeFileSync(at('sshd-T.txt'), HARDENED);
  // sudo -n -- <argv>: logged, then run as this user with /etc/ moved under the fake root; `install -o/-g` give
  // nothing away, since this user can't give a file to root.
  script(
    'sudo',
    `[ "$1" = -n ] && shift; [ "$1" = -- ] && shift
printf '%s\\n' "$*" >> "$FAKE_ROOT/sudo.log"
args=(); skip=0
for a in "$@"; do
  if [ $skip = 1 ]; then skip=0; continue; fi
  if [ "$1" = install ] && { [ "$a" = -o ] || [ "$a" = -g ]; }; then skip=1; continue; fi
  case "$a" in /etc/*) a="$FAKE_ROOT$a" ;; esac; args+=("$a")
done
exec "\${args[@]}"`,
  );
  script(
    'setsid',
    `[ "$1" = -f ] && shift
perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or die "exec: $!"' -- "$@" &`,
  );
  script(
    'cp',
    `args=(); remove=0
for a in "$@"; do if [ "$a" = --remove-destination ]; then remove=1; else args+=("$a"); fi; done
[ $remove = 0 ] || rm -f -- "\${args[\${#args[@]}-1]}"
exec /bin/cp "\${args[@]}"`,
  );
  script(
    'sshd',
    `printf 'sshd %s\\n' "$*" >> "$FAKE_ROOT/calls.log"
case "$1" in
  -t) exit "$(cat "$FAKE_ROOT/exit.sshd" 2>/dev/null || echo 0)" ;;
  -T) cat "$FAKE_ROOT/sshd-T.txt" ;;
  *) exit 2 ;;
esac`,
  );
  script(
    'systemctl',
    `printf 'systemctl %s\\n' "$*" >> "$FAKE_ROOT/calls.log"
if [ -s "$RUN_DIR/revert.pid" ]; then echo armed; else echo unarmed; fi >> "$FAKE_ROOT/armed.log"`,
  );
});

interface Ran {
  steps: string[];
  outcome: JobOutcome | null;
  guard: { deadline: number; seconds: number; pid: number } | null;
  runDir: string;
  code: number | null;
}

let count = 0;

function run(
  operations: ServerOperation[],
  options: {
    guard?: SshdGuard;
    onEvent?: (event: Record<string, unknown>, ran: Ran, pid: number) => void;
  } = {},
): Promise<Ran> {
  count += 1;
  const jobId = `job_${count}`;
  const runDir = jobRunDir(path.join(root, 'home'), jobId);
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const files = jobFiles(runDir);
  const { text } = buildJobScript({
    jobId,
    marker: MARKER,
    files,
    lockDir,
    by: 'Ada',
    privilege: 'sudo',
    operations,
    guard: options.guard ?? GUARD,
  });
  writeFileSync(files.script, text);
  const ran: Ran = { steps: [], outcome: null, guard: null, runDir, code: null };
  return new Promise((resolve) => {
    const child = spawn('bash', [files.script], {
      cwd: runDir,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: ENV(runDir),
    });
    let buffered = '';
    const prefix = `\u001e${MARKER}\u001f`;
    const take = (chunk: Buffer) => {
      buffered += chunk.toString('utf8');
      let end: number;
      while ((end = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        if (!line.startsWith(prefix)) continue;
        const event = JSON.parse(line.slice(prefix.length)) as Record<string, unknown>;
        if (event['type'] === 'job') ran.outcome = parseJobOutcome(event['outcome']);
        else if (event['type'] === 'guard') {
          ran.guard = event as unknown as Ran['guard'];
          reverts.push(Number(event['pid']));
        } else ran.steps.push(`${String(event['id'])}:${String(event['state'])}`);
        options.onEvent?.(event, ran, child.pid ?? 0);
      }
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('close', (code) => {
      ran.code = code;
      resolve(ran);
    });
  });
}

/** The core's new connection: jobs/guard.ts's confirm script, run with this machine's bash and the fake sudo. */
function confirm(ran: Ran): string {
  const marker = '0123456789abcdef0123456789abcdef';
  const result = spawnSync('bash', ['-c', confirmScript(marker, ran.runDir, ran.guard?.pid ?? 0)], {
    env: ENV(ran.runDir),
    encoding: 'utf8',
  });
  return result.stdout.split(`\u001e${marker}\u001f`)[1]?.trim() ?? '';
}

const read = (file: string) => (existsSync(at(file)) ? readFileSync(at(file), 'utf8') : null);
const log = (name: string) => (existsSync(at(name)) ? readFileSync(at(name), 'utf8').trim().split('\n') : []);
const alive = (pid: number | undefined) => {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitFor = async (check: () => boolean, ms = 5000) => {
  for (let waited = 0; waited < ms && !check(); waited += 50) await new Promise((r) => setTimeout(r, 50));
};
const guardWaiting = (event: Record<string, unknown>) =>
  event['id'] === 'guard' && event['state'] === 'running';

// Each case waits for real sleeps in the job and its revert: more than Vitest's 5 s when the machine is busy.
describe.runIf(unix)('an sshd change set’s job, run', { timeout: 20_000 }, () => {
  it('keeps the change once new sessions confirm it, having checked every login and armed the revert first', async () => {
    let answer = '';
    const ran = await run(HARDEN, {
      guard: { ...GUARD, seconds: 30 },
      onEvent: (event, current) => {
        if (guardWaiting(event)) answer = confirm(current);
      },
    });
    expect(answer).toBe('confirmed');
    expect(ran.outcome).toMatchObject({ result: 'ok', reverted: false, reason: null });
    expect(ran.steps).toContain('guard:ok');
    expect(read(HARDENING)).toBe(NEW_HARDENING);
    expect(read(KEYS_DROP_IN)).toBe(NEW_DROP_IN);
    // sshd -T for each kept login from this machine's address, and sshd reloaded once, with the revert armed.
    expect(log('calls.log')).toEqual([
      'sshd -t',
      'sshd -T -C user=root,host=192.168.4.7,addr=192.168.4.7,laddr=10.0.0.5,lport=22',
      'sshd -T -C user=deploy,host=192.168.4.7,addr=192.168.4.7,laddr=10.0.0.5,lport=22',
      'systemctl reload ssh',
    ]);
    expect(log('armed.log')).toEqual(['armed']);
    await waitFor(() => !alive(ran.guard?.pid));
    expect(alive(ran.guard?.pid)).toBe(false);
  });

  it('refuses `sshdOverridden` when sshd would use other settings: the files go back, and nothing reloads', async () => {
    writeFileSync(
      at('sshd-T.txt'),
      HARDENED.replace('passwordauthentication no', 'passwordauthentication yes'),
    );
    const ran = await run(HARDEN);
    expect(ran.outcome).toMatchObject({
      result: 'failed',
      failedStep: 'validate',
      reason: 'sshdOverridden',
      reverted: true,
      revert: 'restored',
    });
    expect(read(HARDENING)).toBe(OLD_HARDENING);
    expect(read(KEYS_DROP_IN)).toBeNull();
    expect(log('calls.log').filter((line) => line.startsWith('systemctl'))).toEqual([]);
    expect(ran.guard).toBeNull();
  });

  it('puts the files back, removes the new ones and reloads sshd when no new session confirms in time', async () => {
    const ran = await run(HARDEN, { guard: { ...GUARD, seconds: 1 } });
    expect(ran.outcome).toMatchObject({
      result: 'failed',
      failedStep: 'guard',
      reason: 'sshReverted',
      reverted: true,
      revert: 'restored',
    });
    expect(read(HARDENING)).toBe(OLD_HARDENING);
    expect(read(KEYS_DROP_IN)).toBeNull();
    // The job's reload, then the revert's own check and reload.
    expect(log('calls.log').filter((line) => line === 'systemctl reload ssh')).toHaveLength(2);
    expect(log('calls.log').filter((line) => line === 'sshd -t')).toHaveLength(2);
  });

  it('takes `without-password`, older sshd’s spelling, for `prohibit-password`, and reads a long answer whole', async () => {
    const filler = Array.from(
      { length: 20_000 },
      (_, n) => `subsystem${n} /usr/lib/openssh/sftp-server`,
    ).join('\n');
    writeFileSync(
      at('sshd-T.txt'),
      `${HARDENED.replace('prohibit-password', 'without-password')}${filler}\n`,
    );
    let answer = '';
    const ran = await run(HARDEN, {
      guard: { ...GUARD, seconds: 30 },
      onEvent: (event, current) => {
        if (guardWaiting(event)) answer = confirm(current);
      },
    });
    expect(answer).toBe('confirmed');
    expect(ran.outcome).toMatchObject({ result: 'ok', reason: null });
  });

  it('says `checkFailed` when the files went back but sshd -t refuses them, and reloads nothing then', async () => {
    const ran = await run(HARDEN, {
      guard: { ...GUARD, seconds: 1 },
      onEvent: (event) => {
        if (guardWaiting(event)) writeFileSync(at('exit.sshd'), '1');
      },
    });
    expect(ran.outcome).toMatchObject({ reason: 'sshReverted', reverted: true, revert: 'checkFailed' });
    expect(read(HARDENING)).toBe(OLD_HARDENING);
    expect(log('calls.log').filter((line) => line === 'systemctl reload ssh')).toHaveLength(1);
  });

  it('says so loudly when the revert couldn’t put a file back', async () => {
    const ran = await run(HARDEN, {
      guard: { ...GUARD, seconds: 1 },
      onEvent: (event, current) => {
        // The backup of the hardening drop-in (operation 0) goes missing before the revert fires.
        if (guardWaiting(event)) rmSync(path.join(current.runDir, 'backup', '0'), { force: true });
      },
    });
    expect(ran.outcome).toMatchObject({
      result: 'failed',
      failedStep: 'guard',
      reason: 'sshReverted',
      reverted: false,
      revert: 'restoreFailed',
    });
    // What it could restore, it did: the new keys drop-in is gone, and sshd was checked and reloaded.
    expect(read(KEYS_DROP_IN)).toBeNull();
    expect(log('calls.log').filter((line) => line === 'systemctl reload ssh')).toHaveLength(2);
  });

  it('puts the files back at once when cancelled while it waits', async () => {
    const ran = await run(HARDEN, {
      guard: { ...GUARD, seconds: 30 },
      onEvent: (event, _current, pid) => {
        if (guardWaiting(event)) process.kill(-pid, 'SIGTERM');
      },
    });
    expect(ran.outcome).toMatchObject({ result: 'cancelled', reverted: true, revert: 'restored' });
    expect(read(HARDENING)).toBe(OLD_HARDENING);
    expect(read(KEYS_DROP_IN)).toBeNull();
    // The timed revert, woken later, finds the change settled and changes nothing.
    expect(existsSync(path.join(ran.runDir, 'guard.settled', 'reverted'))).toBe(true);
  });

  it('puts the files back and settles the guard when the timed revert never says it started', async () => {
    script('setsid', 'exit 0');
    const ran = await run(HARDEN);
    expect(ran.outcome).toMatchObject({
      result: 'failed',
      failedStep: 'reload',
      reverted: true,
      revert: 'restored',
    });
    expect(ran.guard).toBeNull();
    expect(read(HARDENING)).toBe(OLD_HARDENING);
    expect(read(KEYS_DROP_IN)).toBeNull();
    // The change never went live: the one reload is the revert's, of the files as they were. A revert that started
    // late anyway finds guard.settled taken and changes nothing.
    expect(log('calls.log').filter((line) => line === 'systemctl reload ssh')).toHaveLength(1);
    expect(existsSync(path.join(ran.runDir, 'guard.settled', 'reverted'))).toBe(true);
  });
});

// Review of #320: the guard proves exactly the Server's own login, as `id -un` says over a new session, then the
// deploy user the change set names.
describe('the logins an sshd guard proves', () => {
  const session = (user: string, code = 0): SshSession => ({
    exec: () => Promise.resolve({ stdout: `${user}\n`, stderr: '', code }),
    spawn: () => Promise.reject(new Error('not used')),
    close: () => Promise.resolve(),
  });
  const ssh = { area: 'provision', step: 'ssh', user: 'deploy', rootLogin: 'keys' } as const;

  it('takes the Server’s login, then the deploy user', async () => {
    await expect(checkSshdLogins(session('root'), ['root', 'deploy'], ssh)).resolves.toBeUndefined();
  });

  it('refuses any other list, or a login it can’t read', async () => {
    for (const logins of [['deploy'], ['deploy', 'root'], ['root', 'deploy', 'ops'], ['ubuntu', 'deploy']])
      await expect(checkSshdLogins(session('root'), logins, ssh), logins.join(' ')).rejects.toThrow();
    await expect(checkSshdLogins(session('root', 1), ['root', 'deploy'], ssh)).rejects.toThrow();
    await expect(checkSshdLogins(session('Root;id'), ['Root;id', 'deploy'], ssh)).rejects.toThrow();
  });
});
