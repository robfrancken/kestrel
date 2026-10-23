import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DeployRepoKeySchema } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checksScript } from '#core/applets/deploy/inspect';
import {
  createRepoKey,
  createRepoKeyScript,
  readRepoKey,
  repoKeyComment,
  repoKeyScript,
  repositoryHost,
  trustHostScript,
  trustRepoHost,
} from '#core/applets/deploy/repo-key';
import { deployKeyFile, deployKeySsh, deployMetaDir } from '#core/applets/deploy/runner/layout';
import { buildStageScript } from '#core/applets/deploy/runner/script';
import type { StageInput } from '#core/applets/deploy/runner/types';
import type { UsableTarget } from '#core/applets/deploy/targets';
import { SECTION } from './service/core';
import { localSession } from './local-shell';

// Deploy Phase 2 plan §3.6 (DEPLOY-19): the deploy key is made on the Server with ssh-keygen, and only its public half
// leaves it; no script ever reads the private key. The git host is trusted only by the fingerprint the user saw: the
// host is scanned again, and only the key with that fingerprint is appended. Here the scripts run with this machine's
// bash and ssh-keygen, with ssh-keyscan and ssh replaced by stubs that answer from fixture host keys and log their
// arguments, and HOME in a temporary folder.

const posix = process.platform !== 'win32';
const root = mkdtempSync(join(tmpdir(), 'deploy-repo-key-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const home = join(root, 'home');
const bin = join(root, 'bin');
const scan = join(root, 'scan.txt');
const scanned = join(root, 'keyscan.log');
const sshLog = join(root, 'ssh.log');
const ENV = { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home };
const session = () => localSession(ENV);
let count = 0;

const HOST = { name: 'git.example.com', port: 22 };
/** Host keys the stub ssh-keyscan offers, and the fingerprints ssh-keygen gives them. */
const hostKeys: { ed25519: string; ecdsa: string; other: string } = { ed25519: '', ecdsa: '', other: '' };
const fingerprints: { ed25519: string; ecdsa: string; other: string } = { ed25519: '', ecdsa: '', other: '' };

function hostKey(type: 'ed25519' | 'ecdsa', name: string): string {
  execFileSync('ssh-keygen', ['-q', '-t', type, '-N', '', '-f', join(root, name)]);
  return readFileSync(join(root, `${name}.pub`), 'utf8')
    .split(' ')
    .slice(0, 2)
    .join(' ');
}
const fingerprintOf = (line: string): string =>
  execFileSync('ssh-keygen', ['-lf', '-'], { input: `${line}\n`, encoding: 'utf8' }).split(' ')[1] ?? '';

beforeAll(() => {
  if (!posix) return;
  mkdirSync(home);
  mkdirSync(bin);
  hostKeys.ed25519 = hostKey('ed25519', 'host_ed25519');
  hostKeys.ecdsa = hostKey('ecdsa', 'host_ecdsa');
  hostKeys.other = hostKey('ed25519', 'host_other');
  for (const type of ['ed25519', 'ecdsa', 'other'] as const)
    fingerprints[type] = fingerprintOf(`git.example.com ${hostKeys[type]}`);
  writeFileSync(join(bin, 'ssh-keyscan'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${scanned}'\ncat '${scan}'\n`, {
    mode: 0o755,
  });
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${sshLog}'\nexit 255\n`, {
    mode: 0o755,
  });
  // GNU timeout, for the checks probe on macOS.
  writeFileSync(join(bin, 'timeout'), '#!/bin/sh\nshift\nexec "$@"\n', { mode: 0o755 });
});

/** The git host offers these keys from now on. */
const offers = (...lines: string[]) =>
  writeFileSync(scan, lines.map((line) => `git.example.com ${line}\n`).join(''));

const knownHosts = () => join(home, '.ssh', 'known_hosts');

function metaDir(): string {
  count += 1;
  const dir = deployMetaDir(join(root, `app${count}`), 'releases');
  return dir;
}

describe('repositoryHost', () => {
  it('finds the SSH host of an scp-like or ssh:// repository, and none for the others', () => {
    expect(repositoryHost('git@github.com:acme/shop.git')).toEqual({ name: 'github.com', port: 22 });
    expect(repositoryHost('ssh://git@Git.Example.com:2222/acme/shop.git')).toEqual({
      name: 'git.example.com',
      port: 2222,
    });
    expect(repositoryHost('ssh://git@[2001:db8::1]/shop.git')).toEqual({ name: '2001:db8::1', port: 22 });
    expect(repositoryHost('https://github.com/acme/shop.git')).toBeNull();
    expect(repositoryHost('/srv/git/shop.git')).toBeNull();
    expect(repositoryHost(null)).toBeNull();
  });
});

describe('repoKeyComment', () => {
  it('names the Server and path in the characters a public key comment takes', () => {
    expect(repoKeyComment('web 1 (eu)', '/var/www/shop')).toMatch(/ deploy key web 1 -eu-:\/var\/www\/shop$/);
    expect(DeployRepoKeySchema.shape.comment.safeParse(repoKeyComment('wéb;$(x)', '/srv/a')).success).toBe(
      true,
    );
  });
});

describe.runIf(posix)('the deploy key', () => {
  it('is created on the Server once: the private half stays there, and only the public half answers', async () => {
    const meta = metaDir();
    const keyFile = deployKeyFile(meta);
    const comment = repoKeyComment('web-1', '/var/www/shop');
    const key = await createRepoKey(session(), { keyFile, metaDir: meta, comment, checkout: null });
    expect(DeployRepoKeySchema.parse(key)).toEqual(key);
    expect(key.publicKey).toBe(readFileSync(`${keyFile}.pub`, 'utf8').trim());
    expect(key.fingerprint).toBe(fingerprintOf(key.publicKey));
    expect(key.comment).toBe(comment);
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(statSync(meta).mode & 0o777).toBe(0o700);
    const privateKey = readFileSync(keyFile, 'utf8');
    expect(JSON.stringify(key)).not.toContain(privateKey.split('\n')[1]);

    await expect(
      createRepoKey(session(), { keyFile, metaDir: meta, comment, checkout: null }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'repoKeyExists' } });
    expect(readFileSync(keyFile, 'utf8')).toBe(privateKey);
    expect(await readRepoKey(session(), { keyFile, host: null })).toEqual({ key, host: null });
  });

  it('points a script checkout’s git at the key, and refuses a path that isn’t a clone', async () => {
    count += 1;
    const checkout = join(root, `checkout${count}`);
    mkdirSync(checkout);
    const meta = deployMetaDir(checkout, 'script');
    const keyFile = deployKeyFile(meta);
    const comment = repoKeyComment('web-1', checkout);
    await expect(
      createRepoKey(session(), { keyFile, metaDir: meta, comment, checkout }),
    ).rejects.toMatchObject({
      code: 'TOOL_FAILED',
    });
    expect(existsSync(meta)).toBe(false);
    execFileSync('git', ['init', '-q', '--', checkout]);
    await createRepoKey(session(), { keyFile, metaDir: meta, comment, checkout });
    expect(
      execFileSync('git', ['-C', checkout, 'config', 'core.sshCommand'], { encoding: 'utf8' }).trim(),
    ).toBe(deployKeySsh(keyFile));
  });

  it('reads the git host’s keys on the Server, and whether the SSH user knows it', async () => {
    offers(hostKeys.ed25519, hostKeys.ecdsa);
    const state = await readRepoKey(session(), { keyFile: deployKeyFile(metaDir()), host: HOST });
    expect(state).toEqual({
      key: null,
      host: {
        ...HOST,
        known: false,
        fingerprints: [
          { type: 'ed25519', fingerprint: fingerprints.ed25519 },
          { type: 'ecdsa', fingerprint: fingerprints.ecdsa },
        ],
      },
    });
    expect(readFileSync(scanned, 'utf8').trim().split('\n').at(-1)).toBe(
      '-T 10 -p 22 -t ed25519,ecdsa,rsa -- git.example.com',
    );
  });
});

describe.runIf(posix)('trusting the git host', () => {
  it('appends only the key whose fingerprint the user saw, once', async () => {
    rmSync(join(home, '.ssh'), { recursive: true, force: true });
    offers(hostKeys.ed25519, hostKeys.ecdsa);
    await trustRepoHost(session(), { host: HOST, fingerprint: fingerprints.ecdsa });
    expect(readFileSync(knownHosts(), 'utf8')).toBe(`git.example.com ${hostKeys.ecdsa}\n`);
    expect(statSync(knownHosts()).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, '.ssh')).mode & 0o777).toBe(0o700);
    await trustRepoHost(session(), { host: HOST, fingerprint: fingerprints.ecdsa });
    expect(readFileSync(knownHosts(), 'utf8')).toBe(`git.example.com ${hostKeys.ecdsa}\n`);
    const state = await readRepoKey(session(), { keyFile: deployKeyFile(metaDir()), host: HOST });
    expect(state.host?.known).toBe(true);
  });

  it('refuses a key that changed since the user saw it, and writes nothing', async () => {
    rmSync(join(home, '.ssh'), { recursive: true, force: true });
    offers(hostKeys.other);
    await expect(
      trustRepoHost(session(), { host: HOST, fingerprint: fingerprints.ed25519 }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'hostKeyChanged' } });
    expect(existsSync(knownHosts())).toBe(false);
  });

  it('refuses a host the SSH user already knows by another key of the same type', async () => {
    rmSync(join(home, '.ssh'), { recursive: true, force: true });
    mkdirSync(join(home, '.ssh'), { mode: 0o700 });
    writeFileSync(knownHosts(), `git.example.com ${hostKeys.other}\n`);
    offers(hostKeys.ed25519);
    await expect(
      trustRepoHost(session(), { host: HOST, fingerprint: fingerprints.ed25519 }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'hostKeyChanged' } });
    expect(readFileSync(knownHosts(), 'utf8')).toBe(`git.example.com ${hostKeys.other}\n`);
  });

  it('refuses a ~/.ssh or known_hosts that is a link (review of #291), and leaves its target alone', async () => {
    offers(hostKeys.ed25519);
    const elsewhere = join(root, 'elsewhere');
    rmSync(join(home, '.ssh'), { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(home, '.ssh'));
    await expect(
      trustRepoHost(session(), { host: HOST, fingerprint: fingerprints.ed25519 }),
    ).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    expect(existsSync(join(elsewhere, 'known_hosts'))).toBe(false);
    rmSync(join(home, '.ssh'));
    mkdirSync(join(home, '.ssh'), { mode: 0o700 });
    writeFileSync(join(elsewhere, 'authorized_keys'), 'kept\n');
    symlinkSync(join(elsewhere, 'authorized_keys'), knownHosts());
    await expect(
      trustRepoHost(session(), { host: HOST, fingerprint: fingerprints.ed25519 }),
    ).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    expect(readFileSync(join(elsewhere, 'authorized_keys'), 'utf8')).toBe('kept\n');
  });

  it('writes a host on another port as known_hosts names it', async () => {
    rmSync(join(home, '.ssh'), { recursive: true, force: true });
    writeFileSync(scan, `[git.example.com]:2222 ${hostKeys.ed25519}\n`);
    await trustRepoHost(session(), { host: { ...HOST, port: 2222 }, fingerprint: fingerprints.ed25519 });
    expect(readFileSync(knownHosts(), 'utf8')).toBe(`[git.example.com]:2222 ${hostKeys.ed25519}\n`);
  });
});

const target = (deployPath: string): UsableTarget => ({
  project: { id: 'p1', name: 'shop' } as UsableTarget['project'],
  environment: { key: 'staging', name: 'Staging', tag: 'staging' },
  settings: { path: deployPath },
  server: { id: 's1', name: 'web-1' },
  servers: [{ id: 's1', name: 'web-1' }],
  recipe: {
    ...SECTION.recipe,
    repository: 'ssh://git.example.com/acme/shop.git',
    php: null,
    migrate: null,
  },
  branch: 'main',
  label: `web-1:${deployPath}`,
});

const stage = (path: string): StageInput => ({
  stage: 'prepare',
  deployId: 'd1',
  marker: '0123456789abcdef0123456789abcdef',
  path,
  strategy: 'releases',
  recipe: {
    repository: 'ssh://git.example.com/acme/shop.git',
    php: null,
    keepReleases: 5,
    shared: [],
    build: [],
    migrate: null,
    beforeSwitch: [],
    afterSwitch: [],
    healthCheck: null,
    timeoutMinutes: 5,
    steps: [],
  },
  environmentKey: 'production',
  branch: 'main',
  ref: 'main',
  releaseId: null,
  sha: null,
  by: 'Ada',
  startedAt: '2026-10-24T09:00:00.000Z',
  migrationCount: 0,
});

/** The ssh command lines git ran while `run` did. */
function sshCalls(run: () => void): string[] {
  rmSync(sshLog, { force: true });
  run();
  return existsSync(sshLog) ? readFileSync(sshLog, 'utf8').trim().split('\n') : [];
}

describe.runIf(posix)('git on the Server uses the deploy key once it exists', () => {
  it('in the fetch step', () => {
    count += 1;
    const path = join(root, `fetch${count}`);
    mkdirSync(path);
    const keyFile = deployKeyFile(deployMetaDir(path, 'releases'));
    const fetch = () => {
      const file = join(root, `prepare${count}.sh`);
      writeFileSync(file, buildStageScript(stage(path)).text);
      spawnSync('bash', [file], { cwd: path, env: ENV });
    };
    const without = sshCalls(fetch)[0] ?? '';
    expect(without.startsWith('-o BatchMode=yes ')).toBe(true);
    expect(without).toContain('git.example.com');
    writeFileSync(keyFile, 'not read\n', { mode: 0o600 });
    expect(sshCalls(fetch)[0]?.startsWith(`-i ${keyFile} -o IdentitiesOnly=yes -o BatchMode=yes `)).toBe(
      true,
    );
  });

  it('in the repository check', () => {
    count += 1;
    const path = join(root, `checks${count}`);
    const keyFile = deployKeyFile(deployMetaDir(path, 'releases'));
    const checks = () => {
      spawnSync('bash', ['-c', checksScript(target(path), 'f'.repeat(32))], { env: ENV });
    };
    expect(sshCalls(checks)[0]?.startsWith('-o BatchMode=yes ')).toBe(true);
    mkdirSync(deployMetaDir(path, 'releases'), { recursive: true });
    writeFileSync(keyFile, 'not read\n', { mode: 0o600 });
    expect(sshCalls(checks)[0]).toContain(`-i ${keyFile} -o IdentitiesOnly=yes -o BatchMode=yes`);
  });
});

describe('no script reads the private key', () => {
  /** Every use of the private key in a script, past its assignment: tests, ssh-keygen's -f, and ssh's -i. */
  const ALLOWED = [
    /\[ -[eLf] "\$K" \]/g,
    /ssh-keygen -q -t ed25519 -N '' -C "\$C" -f "\$K"/g,
    /"\$K\.pub"/g,
    /\[ -f "\$DEPLOY_META\/deploy_key" \]/g,
    /\[ -f "\$K" \]/g,
  ];
  const keyFile = deployKeyFile(deployMetaDir('/var/www/shop', 'releases'));

  it.each([
    ['get', repoKeyScript({ marker: 'f'.repeat(32), keyFile, host: HOST })],
    [
      'create',
      createRepoKeyScript({
        marker: 'f'.repeat(32),
        keyFile,
        metaDir: '/var/www/shop/.x',
        comment: 'c',
        checkout: '/var/www/shop',
      }),
    ],
    ['trust', trustHostScript({ host: HOST, fingerprint: `SHA256:${'A'.repeat(43)}` })],
    ['checks', checksScript(target('/var/www/shop'), 'f'.repeat(32))],
    ['prepare', buildStageScript(stage('/var/www/shop')).text],
  ])('%s', (_name, script) => {
    let rest = script.replace(/^(?:K|DEPLOY_KEY_SSH|KS)='.*'$/gm, '');
    for (const allowed of ALLOWED) rest = rest.replace(allowed, '');
    expect(rest).not.toMatch(/\$K\b|\$\{K\}|deploy_key(?!\.pub)/);
  });
});
