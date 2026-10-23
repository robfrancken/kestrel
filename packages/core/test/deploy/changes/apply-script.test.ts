import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { ServerOperation } from '@suite/contracts';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { buildJobScript } from '#core/applets/deploy/changes/script';
import { jobFiles, jobRunDir, parseJobOutcome, type JobOutcome } from '#core/applets/deploy/jobs/protocol';

// The job script (deploy Phase 2 plan §3.1, review focus 3) run here with this machine's bash. A fake `sudo` runs its
// argv as this user, with every argument under /etc/ moved into a folder of the test's own, so the script's root
// commands land there; fake nginx and systemctl log their calls and fail when the test says. nginx's check fails while
// any site file holds the word BROKEN, as `nginx -t` would for a broken config.

const exe = brand.executableName;
const MARKER = 'fedcba9876543210fedcba9876543210';
const SITE = `/etc/nginx/sites-available/${exe}-var-www-shop.conf`;
const POOL = `/etc/php/8.3/fpm/pool.d/${exe}-var-www-shop.conf`;
const LINK = `/etc/nginx/sites-enabled/${exe}-var-www-shop.conf`;
const OLD_SITE = 'server { listen 80; }\n';
const NEW_SITE = 'server { listen 80; server_name shop.example.com; }\n';
const NEW_POOL = '[shop]\nuser = deploy\n';

const root = mkdtempSync(path.join(tmpdir(), 'deploy-apply-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const fake = path.join(root, 'fs');
const bin = path.join(root, 'bin');
const lockDir = path.join(root, 'lock', `${exe}-server`);
const owner = /^[a-z_][a-z0-9_-]{0,31}$/.test(userInfo().username) ? userInfo().username : 'nobody';
const group = spawnSync('id', ['-gn'], { encoding: 'utf8' }).stdout.trim();
const unix = process.platform !== 'win32';

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const at = (file: string) => path.join(fake, file);

function script(name: string, text: string): void {
  writeFileSync(path.join(bin, name), `#!/bin/bash\n${text}`);
  chmodSync(path.join(bin, name), 0o755);
}

/** A fake tool: logs its call, exits with the next code its exit file lists (0 when none), sleeps when slow. */
const TOOL = `
name=$(basename "$0")
printf '%s %s\\n' "$name" "$*" >> "$FAKE_ROOT/calls.log"
n=$(( $(cat "$FAKE_ROOT/count.$name" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$FAKE_ROOT/count.$name"
[ ! -f "$FAKE_ROOT/slow.$name" ] || sleep 5
code=$(sed -n "\${n}p" "$FAKE_ROOT/exit.$name" 2>/dev/null); code=\${code:-$(tail -n 1 "$FAKE_ROOT/exit.$name" 2>/dev/null)}
if [ "$name" = nginx ] && grep -rqs BROKEN "$FAKE_ROOT/etc/nginx"; then echo 'nginx: [emerg] unexpected "}"'; exit 1; fi
echo "$name ran"
exit "\${code:-0}"
`;

beforeEach(() => {
  rmSync(fake, { recursive: true, force: true });
  rmSync(path.join(root, 'lock'), { recursive: true, force: true });
  for (const dir of ['etc/nginx/sites-available', 'etc/nginx/sites-enabled', 'etc/php/8.3/fpm/pool.d'])
    mkdirSync(at(dir), { recursive: true });
  mkdirSync(path.dirname(lockDir), { recursive: true });
  mkdirSync(bin, { recursive: true });
  // sudo -n -- <argv>: logged as given, then run as this user with /etc/ moved under the fake root.
  script(
    'sudo',
    `[ "$1" = -n ] && shift; [ "$1" = -- ] && shift
printf '%s\\n' "$*" >> "$FAKE_ROOT/sudo.log"
args=(); for a in "$@"; do case "$a" in /etc/*) a="$FAKE_ROOT$a" ;; esac; args+=("$a"); done
exec "\${args[@]}"`,
  );
  for (const tool of ['nginx', 'systemctl', 'apt-get', 'add-apt-repository', 'certbot']) script(tool, TOOL);
  writeFileSync(at(SITE), OLD_SITE);
});

function fileOp(target: string, before: string | null, after: string | null): ServerOperation {
  return {
    kind: 'file',
    path: target,
    owner,
    group,
    mode: '0644',
    before,
    beforeHash: before === null ? null : sha(before),
    after,
    diff: '',
    drift: before === null ? 'missing' : 'outOfDate',
  };
}

const command = (
  why: 'validate' | 'reload' | 'link' | 'other' | 'remove',
  ...argv: string[]
): ServerOperation => ({
  kind: 'command',
  argv,
  sudo: true,
  why,
});

/** A site apply: the nginx file changes, the pool is new, the site is linked, validated and reloaded. */
const SITE_APPLY: ServerOperation[] = [
  fileOp(SITE, OLD_SITE, NEW_SITE),
  fileOp(POOL, null, NEW_POOL),
  command('link', 'ln', '-sfn', '--', SITE, LINK),
  command('validate', 'nginx', '-t'),
  command('reload', 'systemctl', 'reload', 'nginx'),
];

interface Ran {
  steps: string[];
  output: string;
  outcome: JobOutcome | null;
  status: JobOutcome | null;
  planned: string[];
  code: number | null;
}

let count = 0;

function run(operations: ServerOperation[], onStep?: (step: string, pid: number) => void): Promise<Ran> {
  count += 1;
  const jobId = `job_${count}`;
  const runDir = jobRunDir(path.join(root, 'home'), jobId);
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const files = jobFiles(runDir);
  const { text, steps: planned } = buildJobScript({
    jobId,
    marker: MARKER,
    files,
    lockDir,
    by: 'Ada "the first" Lovelace',
    privilege: 'sudo',
    operations,
  });
  writeFileSync(files.script, text);
  return new Promise((resolve) => {
    const child = spawn('bash', [files.script], {
      cwd: runDir,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: root, FAKE_ROOT: fake },
    });
    let buffered = '';
    const steps: string[] = [];
    let output = '';
    let outcome: JobOutcome | null = null;
    const prefix = `\u001e${MARKER}\u001f`;
    const take = (chunk: Buffer) => {
      buffered += chunk.toString('utf8');
      let end: number;
      while ((end = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        if (!line.startsWith(prefix)) {
          output += `${line}\n`;
          continue;
        }
        const event = JSON.parse(line.slice(prefix.length)) as Record<string, unknown>;
        if (event['type'] === 'job') outcome = parseJobOutcome(event['outcome']);
        else {
          steps.push(`${String(event['id'])}:${String(event['state'])}`);
          onStep?.(`${String(event['id'])}:${String(event['state'])}`, child.pid ?? 0);
        }
      }
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('close', (code) => {
      const status = existsSync(files.status)
        ? parseJobOutcome(JSON.parse(readFileSync(files.status, 'utf8')))
        : null;
      resolve({ steps, output, outcome, status, planned, code });
    });
  });
}

const read = (file: string) => (existsSync(at(file)) ? readFileSync(at(file), 'utf8') : null);
const log = (name: string) => (existsSync(at(name)) ? readFileSync(at(name), 'utf8').trim().split('\n') : []);
const calls = (tool: string) => log('calls.log').filter((line) => line.startsWith(`${tool} `));

describe.runIf(unix)('the job script', () => {
  it('locks, verifies, writes, links, validates and reloads, then unlocks', async () => {
    const ran = await run(SITE_APPLY);
    expect(ran.planned).toEqual(['lock', 'verify', 'files', 'validate', 'reload', 'unlock']);
    expect(ran.steps).toEqual(ran.planned.flatMap((step) => [`${step}:running`, `${step}:ok`]));
    expect(ran.outcome).toEqual({
      result: 'ok',
      failedStep: null,
      exitCode: null,
      reverted: false,
      reason: null,
    });
    expect(ran.status).toEqual(ran.outcome);
    expect(ran.code).toBe(0);
    expect(read(SITE)).toBe(NEW_SITE);
    expect(read(POOL)).toBe(NEW_POOL);
    expect(statSync(at(POOL)).mode & 0o777).toBe(0o644);
    expect(readlinkSync(at(LINK))).toBe(at(SITE));
    expect(calls('nginx')).toEqual(['nginx -t']);
    expect(calls('systemctl')).toEqual(['systemctl reload nginx']);
    expect(existsSync(lockDir)).toBe(false);
    // Each root command is the change set's own argv, or the script's fixed file handling.
    expect(log('sudo.log')).toEqual(
      expect.arrayContaining([
        `install -o ${owner} -g ${group} -m 0644 -- ${jobRunDir(path.join(root, 'home'), 'job_1')}/files/0 ${SITE}`,
        `ln -sfn -- ${SITE} ${LINK}`,
        'nginx -t',
        'systemctl reload nginx',
      ]),
    );
  });

  it('refuses with nothing written when a file changed on the Server since the plan', async () => {
    writeFileSync(at(SITE), 'server { listen 8080; }\n');
    const ran = await run(SITE_APPLY);
    expect(ran.outcome).toMatchObject({ result: 'failed', failedStep: 'verify', reverted: false });
    expect(ran.outcome?.reason).toBe('changedSincePlan');
    expect(ran.output).toContain(SITE);
    expect(read(SITE)).toBe('server { listen 8080; }\n');
    expect(read(POOL)).toBeNull();
    expect(existsSync(at(LINK))).toBe(false);
    expect(log('sudo.log').some((line) => line.startsWith('install -o'))).toBe(false);
    expect(existsSync(lockDir)).toBe(false);
  });

  it('refuses when a file the plan expected absent is there now', async () => {
    writeFileSync(at(POOL), '[someone else]\n');
    const ran = await run(SITE_APPLY);
    expect(ran.outcome).toMatchObject({ failedStep: 'verify', reason: 'changedSincePlan' });
    expect(read(POOL)).toBe('[someone else]\n');
    expect(read(SITE)).toBe(OLD_SITE);
  });

  it('restores every file and link when a validator fails, and checks again without reloading', async () => {
    const ran = await run([fileOp(SITE, OLD_SITE, 'server { BROKEN\n'), ...SITE_APPLY.slice(1)]);
    expect(ran.outcome).toEqual({
      result: 'failed',
      failedStep: 'validate',
      exitCode: 1,
      reverted: true,
      reason: null,
    });
    expect(ran.steps).toContain('validate:failed');
    expect(ran.steps.slice(-4)).toEqual(['revert:running', 'revert:ok', 'unlock:running', 'unlock:ok']);
    expect(read(SITE)).toBe(OLD_SITE);
    expect(read(POOL)).toBeNull();
    expect(existsSync(at(LINK)) || lstatSafe(at(LINK))).toBe(false);
    expect(calls('nginx')).toEqual(['nginx -t', 'nginx -t']);
    expect(calls('systemctl')).toEqual([]);
    expect(ran.output).toContain('[emerg]');
  });

  it('restores, validates and reloads again when a reload fails', async () => {
    writeFileSync(at('exit.systemctl'), '1\n0\n');
    const ran = await run(SITE_APPLY);
    expect(ran.outcome).toMatchObject({ result: 'failed', failedStep: 'reload', reverted: true });
    expect(read(SITE)).toBe(OLD_SITE);
    expect(read(POOL)).toBeNull();
    expect(calls('nginx')).toEqual(['nginx -t', 'nginx -t']);
    expect(calls('systemctl')).toEqual(['systemctl reload nginx', 'systemctl reload nginx']);
  });

  it('puts a link back as it was when it pointed elsewhere', async () => {
    symlinkSync(at('/etc/nginx/sites-available/other.conf'), at(LINK));
    await run([fileOp(SITE, OLD_SITE, 'BROKEN\n'), ...SITE_APPLY.slice(1)]);
    expect(readlinkSync(at(LINK))).toBe(at('/etc/nginx/sites-available/other.conf'));
  });

  it('restores the files when cancelled after it wrote them', async () => {
    writeFileSync(at('slow.nginx'), '');
    const ran = await run(SITE_APPLY, (step, pid) => {
      if (step === 'validate:running')
        setTimeout(() => {
          rmSync(at('slow.nginx')); // the revert's own check answers at once
          process.kill(-pid, 'SIGTERM');
        }, 300);
    });
    expect(ran.outcome).toMatchObject({ result: 'cancelled', reverted: true, failedStep: null });
    expect(ran.steps).toContain('validate:cancelled');
    expect(ran.steps).toContain('revert:ok');
    expect(read(SITE)).toBe(OLD_SITE);
    expect(read(POOL)).toBeNull();
    expect(existsSync(lockDir)).toBe(false);
  });

  it('ends cancelled with nothing to restore when cancelled before it wrote anything', async () => {
    writeFileSync(at('slow.apt-get'), '');
    const ops: ServerOperation[] = [
      { kind: 'packages', install: ['php8.3-fpm'], remove: [], sources: [] },
      ...SITE_APPLY,
    ];
    const ran = await run(ops, (step, pid) => {
      if (step === 'packages:running') setTimeout(() => process.kill(-pid, 'SIGTERM'), 200);
    });
    expect(ran.outcome).toMatchObject({ result: 'cancelled', reverted: false });
    expect(ran.steps).not.toContain('revert:running');
    expect(read(SITE)).toBe(OLD_SITE);
  });

  it('waits for another job that holds the lock: serverLocked, nothing touched, the lock kept', async () => {
    const other = path.join(root, 'home', `.${exe}`, 'jobs', 'job_live');
    mkdirSync(other, { recursive: true });
    writeFileSync(path.join(other, 'job.sh'), 'sleep 30\n');
    const live = spawn('bash', [path.join(other, 'job.sh')], { stdio: 'ignore' });
    try {
      mkdirSync(lockDir);
      const ownerJson = `{\n"jobId":"job_live",\n"pid":${live.pid},\n"by":"Bo",\n"since":"2026-10-24T09:00:00Z"\n}\n`;
      writeFileSync(path.join(lockDir, 'owner.json'), ownerJson);
      const ran = await run(SITE_APPLY);
      expect(ran.outcome).toMatchObject({ result: 'failed', failedStep: 'lock', reason: 'serverLocked' });
      expect(ran.output).toContain('Bo');
      expect(read(SITE)).toBe(OLD_SITE);
      expect(readFileSync(path.join(lockDir, 'owner.json'), 'utf8')).toBe(ownerJson);
      expect(ran.steps).not.toContain('unlock:running');
    } finally {
      live.kill();
    }
  });

  it('takes over a lock whose job is gone, once', async () => {
    mkdirSync(lockDir);
    writeFileSync(path.join(lockDir, 'owner.json'), `{\n"jobId":"job_gone",\n"pid":999999,\n"by":"Bo"\n}\n`);
    const ran = await run(SITE_APPLY);
    expect(ran.outcome?.result).toBe('ok');
    expect(ran.output).toContain('job_gone');
    expect(existsSync(lockDir)).toBe(false);
    // The takeover's own marker stays, so a second job that also saw the stale lock can't take it over again.
    expect(existsSync(`${lockDir}.takeover-job_gone`)).toBe(true);
    mkdirSync(lockDir);
    writeFileSync(path.join(lockDir, 'owner.json'), `{\n"jobId":"job_gone",\n"pid":999999,\n"by":"Bo"\n}\n`);
    expect((await run(SITE_APPLY)).outcome?.reason).toBe('serverLocked');
  });

  it('never takes over a lock that is a link', async () => {
    mkdirSync(path.join(root, 'lock', 'elsewhere'));
    symlinkSync(path.join(root, 'lock', 'elsewhere'), lockDir);
    const ran = await run(SITE_APPLY);
    expect(ran.outcome).toMatchObject({ failedStep: 'lock', reason: 'serverLocked' });
    expect(lstatSync(lockDir).isSymbolicLink()).toBe(true);
  });

  it('touches nothing outside the plan’s paths, its run folder and the lock', async () => {
    await run(SITE_APPLY);
    await run([fileOp(SITE, NEW_SITE, 'BROKEN\n'), ...SITE_APPLY.slice(1)]);
    const allowed = new Set([SITE, POOL, LINK]);
    const runs = path.join(root, 'home');
    for (const line of log('sudo.log'))
      for (const word of line.split(' ').filter((w) => w.startsWith('/')))
        expect(
          allowed.has(word) || word.startsWith(`${runs}/`) || word.startsWith(lockDir),
          `${word} in "${line}"`,
        ).toBe(true);
  });

  it('runs packages first, then the commands that come before the files', async () => {
    const ran = await run([
      { kind: 'packages', install: ['php8.3-fpm', 'php8.3-cli'], remove: [], sources: ['ppa:ondrej/php'] },
      command('other', 'certbot', 'certonly', '-d', 'shop.example.com'),
      ...SITE_APPLY,
    ]);
    expect(ran.planned).toEqual([
      'lock',
      'verify',
      'packages',
      'commands',
      'files',
      'validate',
      'reload',
      'unlock',
    ]);
    expect(ran.outcome?.result).toBe('ok');
    const order = log('calls.log').map((line) => line.split(' ')[0]);
    expect(order).toEqual(['add-apt-repository', 'apt-get', 'apt-get', 'certbot', 'nginx', 'systemctl']);
    expect(calls('apt-get')[1]).toBe(
      'apt-get -o DPkg::Lock::Timeout=600 -y --no-install-recommends install php8.3-fpm php8.3-cli',
    );
    expect(log('sudo.log')).toContain(
      'env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 -y --no-install-recommends install php8.3-fpm php8.3-cli',
    );
  });

  it('runs the commands that come after the reload last, and a failing one restores and reloads', async () => {
    writeFileSync(at('exit.certbot'), '1\n');
    const ran = await run([...SITE_APPLY, command('remove', 'certbot', 'delete', '--cert-name', 'x')]);
    expect(ran.planned).toEqual(['lock', 'verify', 'files', 'validate', 'reload', 'commands', 'unlock']);
    expect(ran.outcome).toMatchObject({ failedStep: 'commands', reverted: true });
    expect(read(SITE)).toBe(OLD_SITE);
    expect(calls('systemctl')).toHaveLength(2);
  });
});

function lstatSafe(file: string): boolean {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

describe('buildJobScript', () => {
  const input = {
    jobId: 'job_1',
    marker: MARKER,
    files: jobFiles(jobRunDir('/home/deploy', 'job_1')),
    lockDir: `/run/lock/${exe}-server`,
    by: 'Ada',
    privilege: 'sudo' as const,
  };
  const build = (operations: ServerOperation[]) => () => buildJobScript({ ...input, operations });

  it('refuses a file outside the managed folders, or not named for {brand}', () => {
    expect(build([fileOp('/etc/sudoers', null, 'x\n')])).toThrow('managed');
    expect(build([fileOp('/etc/nginx/sites-available/default', null, 'x\n')])).toThrow('managed');
  });

  it('refuses a link other than a managed site’s, and text the shell can’t hold', () => {
    expect(build([command('link', 'ln', '-sfn', '--', '/etc/shadow', LINK)])).toThrow('link');
    expect(build([command('link', 'ln', '-sf', SITE, LINK)])).toThrow('link');
    expect(build([command('link', 'rm', '-rf', '--', '/etc')])).toThrow('link');
    expect(build([fileOp(SITE, null, 'a\u0000b')])).toThrow('NUL');
  });

  it('refuses commands both before the files and after the reload', () => {
    expect(
      build([command('other', 'certbot', 'x'), ...SITE_APPLY, command('other', 'certbot', 'y')]),
    ).toThrow('order');
    expect(
      build([command('reload', 'systemctl', 'reload', 'nginx'), fileOp(SITE, OLD_SITE, NEW_SITE)]),
    ).toThrow('order');
  });

  it('refuses to reload written files that nothing validated', () => {
    expect(
      build([fileOp(SITE, OLD_SITE, NEW_SITE), command('reload', 'systemctl', 'reload', 'nginx')]),
    ).toThrow('validat');
  });

  it('runs root commands without sudo for root, and quotes every value', () => {
    const root = buildJobScript({
      ...input,
      privilege: 'root',
      operations: [fileOp(SITE, null, "it's $(id) `x`\n"), command('validate', 'nginx', '-t')].map((op) =>
        op.kind === 'command' ? { ...op, sudo: false } : op,
      ),
    });
    expect(root.text).toContain('JOB_SUDO=false');
    expect(root.text).toContain(`[0]='it'\\''s $(id) \`x\`\n'`);
    expect(root.steps).toEqual(['lock', 'verify', 'files', 'validate', 'unlock']);
  });
});
