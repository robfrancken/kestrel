import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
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
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { BackupChangeRequest, Server, ServerOperation, ServerProbe } from '@suite/contracts';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlannedOperation } from '#core/applets/deploy/changes/area';
import { backup } from '#core/applets/deploy/changes/areas/backup';
import type { BackupChecks } from '#core/applets/deploy/changes/areas/backup-read';
import { stampHeader } from '#core/applets/deploy/changes/header';
import type { LiveFile } from '#core/applets/deploy/changes/read';
import {
  buildJobScript,
  COMPOSER_VERIFY,
  REBOOT_ARGV,
  UPGRADE_ARGV,
  type JobScriptInput,
} from '#core/applets/deploy/changes/script';
import { jobFiles, jobRunDir, parseJobOutcome, type JobOutcome } from '#core/applets/deploy/jobs/protocol';
import { removeSecretFiles, writeSecretFiles } from '#core/applets/deploy/jobs/secrets';
import { localSession } from '../local-shell';

// The job script (deploy Phase 2 plan §3.1, review focus 3) run here with this machine's bash. A fake `sudo` runs its
// argv as this user, with every argument under /etc/, /usr/local/lib/ and /var/backups/ moved into a folder of the
// test's own, so the script's root commands land there; fake nginx and systemctl log their calls and fail when the test says. nginx's check fails while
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
printf '%s %s\\n' "$name" "$(umask)" >> "$FAKE_ROOT/umask.log"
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
  // sudo -n -- <argv>: logged as given, then run as this user with /etc/ moved under the fake root. This user can't
  // give a file to root, and BSD cp has no --remove-destination, so the fake plays both as root and GNU cp would. The
  // test can change a file as the job backs it up (`race`), and make removing the lock fail (`fail.unlock`).
  script(
    'sudo',
    `[ "$1" = -n ] && shift; [ "$1" = -- ] && shift
printf '%s\\n' "$*" >> "$FAKE_ROOT/sudo.log"
args=(); for a in "$@"; do case "$a" in /etc/*|/usr/local/lib/*|/var/backups/*|/run/systemd/*) a="$FAKE_ROOT$a" ;; esac; args+=("$a"); done
if [ "\${args[0]}" = install ]; then
  kept=(); skip=0
  for a in "\${args[@]}"; do if [ $skip = 1 ]; then skip=0; elif [ "$a" = -o ] || [ "$a" = -g ]; then skip=1; else kept+=("$a"); fi; done
  args=("\${kept[@]}")
fi
if [ "\${args[0]}" = cp ] && [ "\${args[2]}" = --remove-destination ]; then
  rm -f -- "\${args[\${#args[@]}-1]}" || exit 1; args=(cp -p -- "\${args[4]}" "\${args[5]}")
fi
if [ "$1" = cp ] && [ -f "$FAKE_ROOT/race" ] && [ "$4" = "$(cat "$FAKE_ROOT/race")" ]; then printf 'edited\\n' >> "\${args[3]}"; fi
if [ "$1" = rm ] && [ "$2" = -rf ] && [ -f "$FAKE_ROOT/fail.unlock" ]; then echo 'rm: cannot remove the lock'; exit 1; fi
exec "\${args[@]}"`,
  );
  for (const tool of ['nginx', 'systemctl', 'apt-get', 'add-apt-repository', 'certbot', 'shutdown'])
    script(tool, TOOL);
  writeFileSync(at(SITE), OLD_SITE);
});

function fileOp(
  target: string,
  before: string | null,
  after: string | null,
): Extract<ServerOperation, { kind: 'file' }> {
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

const command = (
  why: 'validate' | 'reload' | 'link' | 'other' | 'remove' | 'issue',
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

function run(
  operations: ServerOperation[],
  onStep?: (step: string, pid: number) => void,
  job: Pick<JobScriptInput, 'secrets' | 'dropSecrets'> = {},
): Promise<Ran> {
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
    ...job,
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
      revert: null,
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
        `install -o root -g root -m 0644 -- ${jobRunDir(path.join(root, 'home'), 'job_1')}/files/0 ${SITE}`,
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
      revert: 'restored',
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
    // A scheduled shutdown is part of the lock: it is only looked for.
    const allowed = new Set([SITE, POOL, LINK, '/run/systemd/shutdown/scheduled']);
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

  it('prints certbot’s command line without the email, and runs it with the email (review of #293)', async () => {
    const ran = await run([
      command(
        'issue',
        'certbot',
        'certonly',
        '--email',
        'ops@example.com',
        '--email=ops@example.com',
        '-d',
        'x',
      ),
      ...SITE_APPLY,
    ]);
    expect(ran.outcome?.result).toBe('ok');
    expect(ran.output).toContain('$ certbot certonly --email [not stored] --email=[not stored] -d x');
    expect(ran.output).not.toContain('ops@example.com');
    expect(calls('certbot')).toEqual([
      'certbot certonly --email ops@example.com --email=ops@example.com -d x',
    ]);
  });

  it('changes no file when certbot fails to issue the certificate the new site file names (PR 11)', async () => {
    const hook = `/etc/letsencrypt/renewal-hooks/deploy/${exe}-reload-nginx`;
    mkdirSync(path.dirname(at(hook)), { recursive: true });
    writeFileSync(at('exit.certbot'), '1\n');
    const ran = await run([
      command('issue', 'certbot', 'certonly', '--webroot', '-d', 'shop.example.com', '--non-interactive'),
      fileOp(SITE, OLD_SITE, `${NEW_SITE}# ssl_certificate\n`),
      { ...fileOp(hook, null, 'systemctl reload nginx\n'), mode: '0755' },
      command('validate', 'nginx', '-t'),
      command('reload', 'systemctl', 'reload', 'nginx'),
    ]);
    expect(ran.outcome).toMatchObject({ result: 'failed', failedStep: 'commands', reverted: false });
    expect(ran.steps).not.toContain('files:running');
    expect(read(SITE)).toBe(OLD_SITE);
    expect(read(hook)).toBeNull();
    expect(calls('nginx')).toEqual([]);
    expect(calls('systemctl')).toEqual([]);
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

describe.runIf(unix)('a backup timer through the job (deploy Phase 4 plan §3.4): its Undo', () => {
  const unit = `/etc/systemd/system/${exe}-backup-nightly`;
  const SCRIPT = `/usr/local/lib/${exe}/backup-nightly.sh`;
  const FOLDER = `/var/backups/${exe}/nightly`;
  const DUMP = `${FOLDER}/shop-20261028-033012.sql.gz`;
  const checks: BackupChecks = {
    engines: Object.fromEntries(
      (['mysql', 'mariadb', 'postgresql'] as const).map((engine) => [
        engine,
        { tool: true, auth: true, databases: new Set(['shop']) },
      ]),
    ) as BackupChecks['engines'],
    folders: new Map([
      [`/usr/local/lib/${exe}`, { kind: 'absent' }],
      [`/var/backups/${exe}`, { kind: 'absent' }],
    ]),
    listed: null,
    freeKb: null,
    lastDumps: new Map(),
  };
  const probe = {
    services: [{ id: 'mysql', installed: true, active: true, version: '8.0.39' }],
  } as unknown as ServerProbe;
  beforeEach(() => mkdirSync(at('etc/systemd/system'), { recursive: true }));

  /** The backup area's change set over the fake Server's files, as the engine would make it from what it read. */
  function planned(request: BackupChangeRequest, inspected: BackupChecks = checks): ServerOperation[] {
    const live = new Map<string, LiveFile>();
    for (const path of backup.reads(request, null).paths) {
      const text = read(path);
      live.set(path, text === null ? { kind: 'absent' } : { kind: 'file', text, hash: sha(text) });
    }
    const operations: readonly PlannedOperation[] = backup.plan({
      request,
      server: { name: 'web-1' } as Server,
      probe,
      privilege: 'sudo',
      environment: null,
      appUser: null,
      live,
      inspected,
    }).operations;
    return operations.flatMap((op): ServerOperation[] => {
      if (op.kind === 'command') return [{ ...op, sudo: true }];
      if (op.kind !== 'file') return [];
      const before = read(op.path);
      const after = op.body === null ? null : stampHeader(op.path, op.body, null);
      return before === after ? [] : [{ ...fileOp(op.path, before, after), mode: op.mode }];
    });
  }

  const INSTALL: BackupChangeRequest = {
    area: 'backup',
    action: 'install',
    slug: 'nightly',
    engine: 'mysql',
    database: 'shop',
    schedule: 'daily at 03:30',
    keep: 7,
  };

  it('puts the files back and reloads systemd when the timer can’t be enabled', async () => {
    writeFileSync(at('exit.systemctl'), '0\n1\n0\n');
    const ran = await run(planned(INSTALL));
    expect(ran.outcome).toMatchObject({ result: 'failed', failedStep: 'commands', reverted: true });
    for (const path of [SCRIPT, `${unit}.service`, `${unit}.timer`]) expect(read(path), path).toBeNull();
    expect(calls('systemctl')).toEqual([
      'systemctl daemon-reload',
      `systemctl enable --now ${exe}-backup-nightly.timer`,
      'systemctl daemon-reload',
    ]);
  });

  it('installs, then removes as its Undo: the timer off, its files gone, systemd reloaded, the dumps kept', async () => {
    const installed = await run(planned(INSTALL));
    expect(installed.outcome?.result).toBe('ok');
    expect(installed.planned).toEqual(['lock', 'verify', 'files', 'reload', 'commands', 'unlock']);
    expect(statSync(at(SCRIPT)).mode & 0o777).toBe(0o755);
    expect(statSync(at(FOLDER)).mode & 0o777).toBe(0o700);
    writeFileSync(at(DUMP), 'dump');
    const removed = await run(planned({ area: 'backup', action: 'remove', slug: 'nightly', purge: false }));
    expect(removed.outcome?.result).toBe('ok');
    for (const path of [SCRIPT, `${unit}.service`, `${unit}.timer`]) expect(read(path), path).toBeNull();
    expect(read(DUMP)).toBe('dump');
    expect(calls('systemctl')).toEqual([
      'systemctl daemon-reload',
      `systemctl enable --now ${exe}-backup-nightly.timer`,
      `systemctl disable --now ${exe}-backup-nightly.timer`,
      'systemctl daemon-reload',
    ]);
  });

  it('removes the dumps too only on purge', async () => {
    expect((await run(planned(INSTALL))).outcome?.result).toBe('ok');
    writeFileSync(at(DUMP), 'dump');
    const purged = await run(planned({ area: 'backup', action: 'remove', slug: 'nightly', purge: true }));
    expect(purged.outcome?.result).toBe('ok');
    expect(existsSync(at(FOLDER))).toBe(false);
  });

  it('purges the dumps a plain remove kept, with the rm -rf alone (review of #403, item 1)', async () => {
    expect((await run(planned(INSTALL))).outcome?.result).toBe('ok');
    writeFileSync(at(DUMP), 'dump');
    const remove = { area: 'backup', action: 'remove', slug: 'nightly', purge: false } as const;
    expect((await run(planned(remove))).outcome?.result).toBe('ok');
    expect(read(DUMP)).toBe('dump');
    // What root's checks now read: the backups folder listed in full, with the backup's folder in it.
    const kept: BackupChecks = {
      ...checks,
      folders: new Map([
        ...checks.folders,
        [`/var/backups/${exe}`, { kind: 'dir', uid: 0, mode: 0o755 }],
        [FOLDER, { kind: 'dir', uid: 0, mode: 0o700 }],
      ]),
      listed: 'yes',
    };
    const purged = await run(planned({ ...remove, purge: true }, kept));
    expect(purged.outcome?.result).toBe('ok');
    expect(existsSync(at(FOLDER))).toBe(false);
  });
});

describe.runIf(unix)('a heartbeat’s file through the job (deploy Phase 4 plan §3.5, review focus 5)', () => {
  const CONF = `/etc/${exe}/heartbeat-app.conf`;
  const FAIL_CONF = `/etc/${exe}/heartbeat-app-fail.conf`;
  const PING = 'https://ping.example.com/5b2f8c1e-0d3a-4e6f-9a7b-1c2d3e4f5a6b';
  const RELOAD = [command('reload', 'systemctl', 'daemon-reload')];
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: root, FAKE_ROOT: fake };
  const write = (file: string, text: string, mode = 0o600) => {
    mkdirSync(path.dirname(at(file)), { recursive: true });
    writeFileSync(at(file), text, { mode });
    chmodSync(at(file), mode);
  };

  it('writes the URL over stdin into a root-only file, and never on a command line', async () => {
    const files = [
      { path: CONF, text: `url = "${PING}"\n` },
      { path: FAIL_CONF, text: `url = "${PING}/fail"\n` },
    ];
    expect(await writeSecretFiles(localSession(env), 'sudo', files)).toEqual([
      { path: CONF, isNew: true },
      { path: FAIL_CONF, isNew: true },
    ]);
    expect(read(CONF)).toBe(`url = "${PING}"\n`);
    expect(read(FAIL_CONF)).toBe(`url = "${PING}/fail"\n`);
    expect(statSync(at(CONF)).mode & 0o777).toBe(0o600);
    expect(statSync(at(path.dirname(CONF))).mode & 0o777).toBe(0o755);
    // Root writes each beside it and moves it in place (security review of #416), and nothing it runs names the URL.
    const sudo = log('sudo.log');
    expect(sudo).toEqual(
      expect.arrayContaining([
        `install -d -m 0755 -- /etc/${exe}`,
        `install -m 0600 -o root -g root /dev/null ${CONF}.new`,
        `tee -- ${CONF}.new`,
        `mv -f -- ${CONF}.new ${CONF}`,
      ]),
    );
    expect(sudo.join('\n')).not.toContain('5b2f8c1e');
    expect(read(`${CONF}.new`)).toBeNull();
    // A Replace: the file was there.
    expect(await writeSecretFiles(localSession(env), 'sudo', [{ path: CONF, text: 'url = "x"\n' }])).toEqual([
      { path: CONF, isNew: false },
    ]);
    expect(read(CONF)).toBe('url = "x"\n');
  });

  it('keeps the file it would replace when the text didn’t all arrive, and leaves nothing beside it', async () => {
    write(CONF, 'url = "old"\n');
    // tee writes three bytes of it: a short write the size check catches before the move.
    script('tee', 'head -c 3 > "${@: -1}"; cat > /dev/null');
    try {
      await expect(
        writeSecretFiles(localSession(env), 'sudo', [{ path: CONF, text: `url = "${PING}"\n` }]),
      ).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    } finally {
      rmSync(path.join(bin, 'tee'));
    }
    expect(read(CONF)).toBe('url = "old"\n');
    expect(read(`${CONF}.new`)).toBeNull();
  });

  it('writes nothing through a link, or over something that isn’t a file', async () => {
    mkdirSync(at(`etc/${exe}`), { recursive: true });
    writeFileSync(at('etc/target'), 'root’s own\n');
    symlinkSync(at('etc/target'), at(CONF));
    const error = await writeSecretFiles(localSession(env), 'sudo', [
      { path: CONF, text: `url = "${PING}"\n` },
    ]).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notManaged' } });
    expect(JSON.stringify(error)).not.toContain('5b2f8c1e');
    expect(readFileSync(at('etc/target'), 'utf8')).toBe('root’s own\n');
    rmSync(at(CONF));
    mkdirSync(at(CONF));
    await expect(
      writeSecretFiles(localSession(env), 'sudo', [{ path: CONF, text: 'url = "x"\n' }]),
    ).rejects.toMatchObject({ data: { reason: 'notManaged' } });
    // Nor through a link where the new text goes first.
    rmSync(at(CONF), { recursive: true });
    symlinkSync(at('etc/target'), at(`${CONF}.new`));
    await expect(
      writeSecretFiles(localSession(env), 'sudo', [{ path: CONF, text: 'url = "x"\n' }]),
    ).rejects.toMatchObject({ data: { reason: 'notManaged' } });
    expect(readFileSync(at('etc/target'), 'utf8')).toBe('root’s own\n');
  });

  it('removes the files it made, as root, when a job couldn’t start', async () => {
    write(CONF, 'url = "new"\n');
    await removeSecretFiles(localSession(env), 'sudo', [CONF]);
    expect(read(CONF)).toBeNull();
    expect(log('sudo.log')).toContain(`rm -f -- ${CONF}`);
    await expect(removeSecretFiles(localSession(env), 'sudo', ['/etc/shadow'])).rejects.toThrow();
  });

  it('checks each file before anything changes: root’s, 0600, and never a link', async () => {
    write(CONF, 'url = "x"\n', 0o644);
    const loose = await run(RELOAD, undefined, { secrets: [{ path: CONF, isNew: false }] });
    expect(loose.outcome).toMatchObject({
      result: 'failed',
      failedStep: 'verify',
      reason: 'changedSincePlan',
    });
    expect(calls('systemctl')).toEqual([]);
    rmSync(at(CONF));
    symlinkSync(at('etc/nginx'), at(CONF));
    const linked = await run(RELOAD, undefined, { secrets: [{ path: CONF, isNew: false }] });
    expect(linked.outcome).toMatchObject({ failedStep: 'verify', reason: 'changedSincePlan' });
    rmSync(at(CONF));
    write(CONF, 'url = "x"\n');
    const ok = await run(RELOAD, undefined, { secrets: [{ path: CONF, isNew: false }] });
    expect(ok.planned).toEqual(['lock', 'verify', 'reload', 'unlock']);
    expect(ok.outcome?.result).toBe('ok');
  });

  it('removes a file it made when the job fails, and keeps one that was there', async () => {
    write(CONF, 'url = "new"\n');
    write(FAIL_CONF, 'url = "kept"\n');
    writeFileSync(at('exit.systemctl'), '1\n');
    const ran = await run(RELOAD, undefined, {
      secrets: [
        { path: CONF, isNew: true },
        { path: FAIL_CONF, isNew: false },
      ],
    });
    expect(ran.outcome).toMatchObject({ result: 'failed', failedStep: 'reload' });
    expect(read(CONF)).toBeNull();
    expect(read(FAIL_CONF)).toBe('url = "kept"\n');
  });

  it('removes the files a heartbeat no longer needs once its job is done, and only then', async () => {
    write(FAIL_CONF, 'url = "old"\n');
    writeFileSync(at('exit.systemctl'), '1\n');
    expect((await run(RELOAD, undefined, { dropSecrets: [FAIL_CONF] })).outcome?.result).toBe('failed');
    expect(read(FAIL_CONF)).toBe('url = "old"\n');
    rmSync(at('exit.systemctl'));
    expect((await run(RELOAD, undefined, { dropSecrets: [FAIL_CONF, CONF] })).outcome?.result).toBe('ok');
    expect(read(FAIL_CONF)).toBeNull();
  });
});

describe.runIf(unix)('a server’s upkeep through the job (monitor applet design §4.9)', () => {
  const OPENSSL = 'openssl=3.0.13-0ubuntu3.5';
  const LIBSSL = 'libssl3t64=3.0.13-0ubuntu3.5';
  const upgrade = (...pins: string[]): ServerOperation => ({
    kind: 'command',
    argv: [...UPGRADE_ARGV, ...pins],
    sudo: true,
    why: 'install',
  });
  /** What `apt-get -s` prints: Inst lines for each `<name>=<version>`, and any others the test adds. */
  const simulates = (lines: string[], code = 0) => {
    writeFileSync(at('apt.sim'), lines.map((line) => `${line}\n`).join(''));
    writeFileSync(at('apt.sim.exit'), String(code));
  };
  const inst = (pin: string) => {
    const [name, version] = pin.split('=');
    return `Inst ${name} [3.0.13-0ubuntu3.4] (${version} Ubuntu:24.04/noble-security [amd64])`;
  };
  const installs = () => calls('apt-get').filter((line) => !line.includes(' -s '));

  beforeEach(() => {
    // A fake apt-get: a simulation prints what the test set; anything else is logged as run.
    script(
      'apt-get',
      `printf 'apt-get %s\\n' "$*" >> "$FAKE_ROOT/calls.log"
for a in "$@"; do if [ "$a" = -s ]; then cat "$FAKE_ROOT/apt.sim"; exit "$(cat "$FAKE_ROOT/apt.sim.exit")"; fi; done
echo 'apt-get ran'`,
    );
    // A fake apt-mark: showauto names those of its packages the test listed as installed as dependencies.
    script(
      'apt-mark',
      `printf 'apt-mark %s\\n' "$*" >> "$FAKE_ROOT/calls.log"
if [ "$1" = showauto ]; then shift; for p in "$@"; do grep -qx -- "$p" "$FAKE_ROOT/auto" 2>/dev/null && echo "$p"; done; fi
exit 0`,
    );
  });

  it('simulates the updates again, then installs them pinned, with local config files kept', async () => {
    simulates(['NOTE: This is only a simulation!', inst(LIBSSL), inst(OPENSSL), `Conf ${OPENSSL}`]);
    writeFileSync(at('auto'), 'libssl3t64\nzlib1g\n');
    const ran = await run([upgrade(OPENSSL), upgrade(LIBSSL)]);
    expect(ran.outcome).toMatchObject({ result: 'ok', reason: null });
    expect(ran.steps).toEqual(ran.planned.flatMap((step) => [`${step}:running`, `${step}:ok`]));
    // The simulation names the packages only, as the plan's did, and runs without root.
    expect(calls('apt-get')[0]).toBe(
      'apt-get -s -o Debug::NoLocking=1 install --only-upgrade -o Dpkg::Options::=--force-confold openssl libssl3t64',
    );
    expect(log('sudo.log').filter((line) => line.includes('apt-get'))).toEqual(
      [OPENSSL, LIBSSL].map(
        (pin) =>
          `env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 install --only-upgrade -y -o Dpkg::Options::=--force-confold ${pin}`,
      ),
    );
    expect(ran.output).toContain(`$ ${[...UPGRADE_ARGV, OPENSSL].join(' ')}`);
    // apt marks what it upgrades by name as installed by hand: a dependency goes back to being one, once installed.
    expect(log('sudo.log').filter((line) => line.startsWith('apt-mark'))).toEqual([
      'apt-mark auto libssl3t64',
    ]);
    expect(calls('apt-mark')).toEqual(['apt-mark showauto openssl libssl3t64', 'apt-mark auto libssl3t64']);
  });

  it.each([
    ['another version', () => simulates([inst(OPENSSL.replace('3.5', '3.6'))])],
    ['another package as well', () => simulates([inst(OPENSSL), inst('curl=8.5.0-2ubuntu10.5')])],
    ['a package fewer', () => simulates([])],
    ['a removal', () => simulates([inst(OPENSSL), 'Remv libfoo1 [1.0]'])],
    ['a simulation that fails', () => simulates([inst(OPENSSL)], 100)],
  ])('refuses changedSincePlan, with nothing installed, when apt now gives %s', async (_, set) => {
    set();
    const ran = await run([upgrade(OPENSSL)]);
    expect(ran.outcome).toMatchObject({ result: 'failed', failedStep: 'verify', reverted: false });
    expect(ran.outcome?.reason).toBe('changedSincePlan');
    expect(installs()).toEqual([]);
    expect(existsSync(lockDir)).toBe(false);
  });

  it('reboots a minute out with its fixed message', async () => {
    const ran = await run([{ kind: 'command', argv: [...REBOOT_ARGV], sudo: true, why: 'other' }]);
    expect(ran.outcome).toMatchObject({ result: 'ok' });
    expect(ran.planned).toEqual(['lock', 'commands', 'unlock']);
    expect(log('sudo.log')).toContain(REBOOT_ARGV.join(' '));
  });

  it('restarts the services named', async () => {
    const ran = await run([
      { kind: 'command', argv: ['systemctl', 'restart', 'cron.service'], sudo: true, why: 'restart' },
    ]);
    expect(ran.outcome).toMatchObject({ result: 'ok' });
    expect(calls('systemctl')).toEqual(['systemctl restart cron.service']);
  });

  it('changes nothing while a reboot or a shutdown is scheduled: the server is locked until it is over', async () => {
    mkdirSync(at('run/systemd/shutdown'), { recursive: true });
    writeFileSync(at('run/systemd/shutdown/scheduled'), 'USEC=1794124860000000\nMODE=reboot\n');
    const ran = await run([
      { kind: 'command', argv: ['systemctl', 'restart', 'cron.service'], sudo: true, why: 'restart' },
    ]);
    expect(ran.outcome).toMatchObject({ result: 'failed', failedStep: 'lock', reason: 'serverLocked' });
    expect(ran.output).toContain('scheduled');
    expect(calls('systemctl')).toEqual([]);
    expect(existsSync(lockDir)).toBe(false);
  });
});

describe.runIf(unix)('the job script, hardened (review of #284)', () => {
  it('runs root commands with umask 022, and keeps its own files private', async () => {
    const ran = await run([
      { kind: 'packages', install: ['php8.3-fpm'], remove: [], sources: ['ppa:ondrej/php'] },
      ...SITE_APPLY,
    ]);
    expect(ran.outcome?.result).toBe('ok');
    const umasks = new Set(log('umask.log').map((line) => line.split(' ')[1]));
    expect(umasks).toEqual(new Set(['0022']));
    expect(log('umask.log').map((line) => line.split(' ')[0])).toEqual(
      expect.arrayContaining(['add-apt-repository', 'apt-get', 'nginx', 'systemctl']),
    );
    const staged = path.join(jobRunDir(path.join(root, 'home'), `job_${count}`), 'files', '1');
    expect(statSync(staged).mode & 0o777).toBe(0o600);
  });

  it('says the files were restored but failed their check, so nothing was reloaded', async () => {
    writeFileSync(at('exit.nginx'), '1\n1\n');
    const ran = await run(SITE_APPLY);
    expect(ran.outcome).toMatchObject({ failedStep: 'validate', reverted: true, revert: 'checkFailed' });
    expect(ran.steps).toContain('revert:failed');
    expect(ran.output).toContain('nothing was reloaded');
    expect(calls('systemctl')).toEqual([]);
    expect(read(SITE)).toBe(OLD_SITE);
  });

  it('says when reloading the restored files failed', async () => {
    writeFileSync(at('exit.systemctl'), '1\n1\n');
    const ran = await run(SITE_APPLY);
    expect(ran.outcome).toMatchObject({ failedStep: 'reload', reverted: true, revert: 'reloadFailed' });
  });

  it('says when it couldn’t put a file back', async () => {
    writeFileSync(at('slow.nginx'), '');
    const folder = at('/etc/nginx/sites-available');
    try {
      const ran = await run(SITE_APPLY, (step, pid) => {
        if (step === 'validate:running')
          setTimeout(() => {
            rmSync(at('slow.nginx'));
            chmodSync(folder, 0o555); // nothing in it can be replaced now
            process.kill(-pid, 'SIGTERM');
          }, 300);
      });
      expect(ran.outcome).toMatchObject({ result: 'cancelled', reverted: false, revert: 'restoreFailed' });
      expect(ran.steps).toContain('revert:failed');
    } finally {
      chmodSync(folder, 0o755);
    }
  });

  it('restores a file that became a link with the file itself, leaving the link’s target alone', async () => {
    writeFileSync(at('slow.nginx'), '');
    const elsewhere = at('/etc/nginx/elsewhere.conf');
    writeFileSync(elsewhere, 'not mine\n');
    const ran = await run(SITE_APPLY, (step, pid) => {
      if (step === 'validate:running')
        setTimeout(() => {
          rmSync(at('slow.nginx'));
          rmSync(at(SITE));
          symlinkSync(elsewhere, at(SITE));
          process.kill(-pid, 'SIGTERM');
        }, 300);
    });
    expect(ran.outcome).toMatchObject({ result: 'cancelled', revert: 'restored' });
    expect(lstatSync(at(SITE)).isSymbolicLink()).toBe(false);
    expect(read(SITE)).toBe(OLD_SITE);
    expect(readFileSync(elsewhere, 'utf8')).toBe('not mine\n');
  });

  it('reports what it wrote when a later file changed as it was backed up', async () => {
    const OLD_POOL = '[shop]\nuser = www-data\n';
    writeFileSync(at(POOL), OLD_POOL);
    writeFileSync(at('race'), POOL);
    const ran = await run([
      fileOp(SITE, OLD_SITE, NEW_SITE),
      fileOp(POOL, OLD_POOL, NEW_POOL),
      ...SITE_APPLY.slice(2),
    ]);
    expect(ran.outcome).toMatchObject({
      failedStep: 'files',
      reason: 'changedSincePlan',
      reverted: true,
      revert: 'restored',
    });
    expect(read(SITE)).toBe(OLD_SITE);
    expect(read(POOL)).toBe(`${OLD_POOL}edited\n`);
  });

  it('reports an unlock that failed', async () => {
    writeFileSync(at('fail.unlock'), '');
    const ran = await run(SITE_APPLY);
    expect(ran.steps).toContain('unlock:failed');
    expect(ran.output).toContain('Could not remove the lock');
  });

  it.runIf(!existsSync('/proc'))('refuses the lock when it can’t tell whether its owner runs', async () => {
    script('ps', 'exit 2\n');
    try {
      mkdirSync(lockDir);
      writeFileSync(
        path.join(lockDir, 'owner.json'),
        `{\n"jobId":"job_gone",\n"pid":999999,\n"by":"Bo"\n}\n`,
      );
      const ran = await run(SITE_APPLY);
      expect(ran.outcome).toMatchObject({ failedStep: 'lock', reason: 'serverLocked' });
      expect(existsSync(`${lockDir}.takeover-job_gone`)).toBe(false);
    } finally {
      rmSync(path.join(bin, 'ps'));
    }
  });

  it('takes over an old lock with no owner once, never when its folder can’t be told apart', async () => {
    const old = new Date(Date.now() - 5 * 60 * 1000);
    mkdirSync(lockDir);
    utimesSync(lockDir, old, old);
    expect((await run(SITE_APPLY)).outcome?.result).toBe('ok');
    mkdirSync(lockDir);
    utimesSync(lockDir, old, old);
    script('ls', 'exit 0\n'); // an inode that reads empty
    try {
      expect((await run(SITE_APPLY)).outcome?.reason).toBe('serverLocked');
      expect(existsSync(`${lockDir}.takeover-noowner-`)).toBe(false);
    } finally {
      rmSync(path.join(bin, 'ls'));
    }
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

  it('refuses a managed file that isn’t root’s, or has another mode', () => {
    expect(build([{ ...fileOp(SITE, null, 'x\n'), owner: 'deploy' }])).toThrow('root');
    expect(build([{ ...fileOp(SITE, null, 'x\n'), group: 'www-data' }])).toThrow('root');
    expect(build([{ ...fileOp(SITE, null, 'x\n'), mode: '0666' }])).toThrow('0644');
    expect(build([{ ...fileOp(SITE, null, 'x\n'), mode: '0755' }])).not.toThrow();
  });

  it('runs only the programs a change set needs, never a shell', () => {
    for (const program of ['bash', 'sh', 'env', '/bin/bash', 'python3', 'apt-get', 'curl', 'php'])
      expect(build([command('other', program, '-c', 'id')]), program).toThrow('allowed');
    const allowed = ['nginx', 'php-fpm8.3', 'supervisorctl', 'certbot', 'update-alternatives'];
    for (const program of allowed)
      expect(build([command('other', program, '--version')]), program).not.toThrow();
    // ufw runs only in a firewall change set, behind its timed revert (firewall-script.test.ts).
    expect(build([command('other', 'ufw', '--version')])).toThrow('firewall');
  });

  // Review of #318: install, rm and systemctl run as root in the exact shapes the areas and provisioning need.
  it('runs install, rm and systemctl only in the shapes the areas need', () => {
    const lib = `/var/lib/${exe}`;
    const setup = `${lib}/provision/composer-setup.php`;
    const sig = `${lib}/provision/installer.sig`;
    for (const argv of [
      ['install', '-d', '-m', '0755', lib, `${lib}/acme`], // the site's ACME folder
      ['install', '-d', '-m', '0750', '-o', 'root', '-g', 'deploy', `/var/log/${exe}/var-www-shop`],
      ['install', '-d', '-o', 'deploy', '-g', 'deploy', '-m', '0755', '--', '/var/www'],
      ['install', '-d', '-m', '0755', '--', `/etc/ssh/${exe}-keys`],
      ['install', '-d', '-m', '0755', '--', `/etc/${exe}`],
      ['install', '-d', '-m', '0755', '--', lib],
      ['install', '-d', '-m', '0700', '--', `${lib}/provision`],
      ['install', '-m', '0600', '--', '/dev/null', `${lib}/swapfile`],
      ['rm', '-f', '--', setup, sig],
      ['systemctl', 'reload', 'nginx'],
      ['systemctl', 'reload', 'php8.3-fpm'],
      ['systemctl', 'enable', '--now', 'php8.4-fpm'],
      ['systemctl', 'enable', '--now', 'mariadb'],
      ['systemctl', 'enable', '--now', 'nginx'],
      ['systemctl', 'enable', '--now', 'supervisor'],
      ['systemctl', 'enable', '--now', 'fail2ban'],
      ['systemctl', 'enable', '--now', `${exe}-swap.service`],
      ['systemctl', 'restart', 'redis-server'],
      ['systemctl', 'stop', 'postgresql'],
      ['systemctl', 'daemon-reload'],
    ])
      expect(build([command('other', ...argv)]), argv.join(' ')).not.toThrow();
    for (const argv of [
      ['install', '--version'],
      ['install', '-m', '4755', '--', '/bin/bash', '/usr/local/bin/x'],
      ['install', '-d', '-o', 'deploy', '-g', 'deploy', '-m', '0755', '--', '/etc'],
      ['install', '-d', '-o', 'root', '-g', 'root', '-m', '0755', '--', '/var/www'],
      ['install', '-d', '-o', 'deploy', '-g', 'www-data', '-m', '0755', '--', '/var/www'],
      ['install', '-d', '-o', 'deploy', '-g', 'deploy', '-m', '0777', '--', '/var/www'],
      ['install', '-d', '-m', '0755', '--', `/etc/ssh/${exe}-keys/deploy`],
      ['install', '-d', '-m', '0777', '--', `${lib}/provision`],
      ['install', '-d', '-m', '0750', '-o', 'root', '-g', 'deploy', '/etc/sudoers.d'],
      ['install', '-d', '-m', '0750', '-o', 'deploy', '-g', 'deploy', `/var/log/${exe}/var-www-shop`],
      ['install', '-m', '0644', '--', '/dev/null', `${lib}/swapfile`],
      ['install', '-m', '0600', '--', '/etc/shadow', `${lib}/swapfile`],
      ['rm', '-rf', '--', '/'],
      ['rm', '-f', '--', setup],
      ['rm', '-f', '--', '/etc/passwd', sig],
      ['systemctl', '--version'],
      ['systemctl', 'reload', 'ssh'], // only behind sshd's guard (sshd-script.test.ts)
      ['systemctl', 'enable', '--now', 'getty@tty1'],
      ['systemctl', 'enable', 'nginx'],
      ['systemctl', 'mask', 'nginx'],
      ['systemctl', 'restart', 'nginx', 'ssh'],
      ['systemctl', 'start', '../../etc/x'],
      ['systemctl', 'set-environment', 'LD_PRELOAD=/tmp/x.so'],
    ])
      expect(build([command('other', ...argv)]), argv.join(' ')).toThrow(/allowed|sshd/);
    // A site's link is made or removed only as a link command.
    expect(build([command('other', 'ln', '-sfn', '--', SITE, LINK)])).toThrow('link');
    expect(build([command('other', 'rm', '-f', '--', LINK)])).toThrow('allowed');
  });

  // Deploy Phase 3 plan §3.2: provisioning's programs, each only in the exact argv it needs.
  it('runs provisioning’s programs only in their exact shapes', () => {
    const swap = `/var/lib/${exe}/swapfile`;
    const setup = `/var/lib/${exe}/provision/composer-setup.php`;
    const sig = `/var/lib/${exe}/provision/installer.sig`;
    const curl = (to: string, url: string) => [
      'curl',
      '-fsSL',
      '--proto',
      '=https',
      '--tlsv1.2',
      '--max-time',
      '120',
      '-o',
      to,
      url,
    ];
    const useradd = ['useradd', '--create-home', '--user-group', '--shell', '/bin/bash', '--'];
    const install = ['php', setup, '--quiet', '--install-dir=/usr/local/bin', '--filename=composer'];
    for (const argv of [
      [...useradd, 'deploy'],
      ['fallocate', '-l', '2048MiB', '--', swap],
      ['fallocate', '-l', '256MiB', '--', swap],
      ['mkswap', '--', swap],
      ['timedatectl', 'set-timezone', 'Europe/Berlin'],
      ['timedatectl', 'set-timezone', 'UTC'],
      ['timedatectl', 'set-ntp', 'true'],
      ['sshd', '-t'],
      curl(setup, 'https://getcomposer.org/installer'),
      curl(sig, 'https://composer.github.io/installer.sig'),
      ['php', '-r', COMPOSER_VERIFY, '--', setup, sig],
    ])
      expect(build([command('other', ...argv)]), argv.join(' ')).not.toThrow();
    // The installer runs only after both downloads and its check (review of #318; composer.test.ts has the orders).
    const downloads = [
      command('other', ...curl(setup, 'https://getcomposer.org/installer')),
      command('other', ...curl(sig, 'https://composer.github.io/installer.sig')),
      command('other', 'php', '-r', COMPOSER_VERIFY, '--', setup, sig),
    ];
    expect(build([...downloads, command('other', ...install)])).not.toThrow();
    expect(build([command('other', ...install)])).toThrow('Composer');
    for (const argv of [
      [...useradd.slice(0, -1), 'deploy'], // no `--`
      [...useradd, 'root'],
      [...useradd, '-p'],
      ['useradd', '--create-home', '--user-group', '--shell', '/bin/bash', '-o', '-u', '0', '--', 'deploy'],
      ['fallocate', '-l', '100MiB', '--', swap],
      ['fallocate', '-l', '70000MiB', '--', swap],
      ['fallocate', '-l', '2048M', '--', swap],
      ['fallocate', '-l', '2048MiB', '--', '/etc/passwd'],
      ['mkswap', '--', '/dev/sda1'],
      ['mkswap', swap],
      ['timedatectl', 'set-timezone', '../../etc/shadow'],
      ['timedatectl', 'set-ntp', 'false'],
      ['timedatectl', 'set-time', '2020-01-01'],
      ['sshd', '-t', '-f', '/tmp/sshd_config'],
      ['sshd', '-T'],
      ['sshd'],
      curl(setup, 'https://evil.example/installer'),
      curl('/etc/passwd', 'https://getcomposer.org/installer'),
      curl(sig, 'https://getcomposer.org/installer'), // the file and its URL don't go together
      ['curl', '-fsSL', '-o', setup, 'https://getcomposer.org/installer'],
      [...curl(setup, 'https://getcomposer.org/installer'), '--insecure'],
      ['php', '-r', 'system("id");', '--', setup, sig],
      ['php', '-r', COMPOSER_VERIFY, setup, sig],
      ['php', '-r', COMPOSER_VERIFY, '--', sig, setup],
      ['php', setup, '--quiet', '--install-dir=/tmp', '--filename=composer'],
      ['php', '/tmp/x.php', ...install.slice(2)],
      [...install, '--version=1.0.0'],
    ])
      expect(build([command('other', ...argv)]), argv.join(' ')).toThrow('allowed');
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
