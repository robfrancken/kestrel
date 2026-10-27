import { spawnSync } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { NativeService, PromptRequest } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { lineOf } from '#core/applets/sites/managed';
import { nativeFolders } from '#core/applets/sites/native/config';
import { runFolder } from '#core/applets/sites/native/folders';
import { silentLogger, startCore, type CoreHandle } from '#core/index';
import { MANIFEST, runtimeDir, writeMarker } from '#core/runtimes/managed';
import { fakeMain } from '../runtime/fakes';

// Phase 3 plan §3.3 and §4.1 (WP 13.17a, SITES-17), on a real core with real Postgres and Mailpit binaries: an
// instance starts on 127.0.0.1 only, from {brand}'s own argv and config, with its data folder 0700; it stops, quits
// with the core (only what this core started), is re-adopted by the next core, and removes its data once its id is
// typed. Mailpit's unread count is read over loopback. WP 13.17b: MySQL and MariaDB take root over TCP with no
// password and stop by their admin client, their socket in a run folder short enough for it; Valkey refuses CONFIG SET
// of protected configs and DEBUG. Needs the binaries, from SUITE_IT_<KIND>_BIN (postgres, mailpit, mysqld, mariadbd,
// valkey-server, each with its runtime's other programs) or the PATH, and a build of the kind in the manifest for this
// computer; without them a suite skips. POSIX only (signals, modes).

const posix = process.platform !== 'win32';

const runnable = (file: string): boolean => {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The program the environment variable names, else the first `name` on the PATH, links resolved; null without one. */
function executable(env: string, name: string): string | null {
  const candidates = [
    process.env[env],
    ...(process.env.PATH ?? '').split(path.delimiter).map((dir) => path.join(dir, name)),
  ];
  const found = candidates.find((file): file is string => !!file && runnable(file));
  return found === undefined ? null : realpathSync(found);
}

const postgresBin = executable('SUITE_IT_POSTGRES_BIN', 'postgres');
const hasPostgres =
  postgresBin !== null &&
  ['initdb', 'pg_ctl'].every((name) => runnable(path.join(path.dirname(postgresBin), name)));
const mailpitBin = executable('SUITE_IT_MAILPIT_BIN', 'mailpit');

/** Whether the manifest has a build of `kind` for this computer: where it doesn't, the kind isn't offered here. */
const builtHere = (kind: string) =>
  MANIFEST.some(
    (entry) => entry.kind === kind && entry.os === process.platform && entry.arch === process.arch,
  );

/** A runtime laid out as its upstream archive is (`bin/<program>`, and `need` inside its root), or null. */
function runtimeOf(env: string, program: string, kind: string, need: string[]): string | null {
  const bin = executable(env, program);
  if (bin === null || !builtHere(kind)) return null;
  const root = path.dirname(path.dirname(bin));
  return need.every((file) => runnable(path.join(root, file))) ? bin : null;
}

const mysqlBin = runtimeOf('SUITE_IT_MYSQLD_BIN', 'mysqld', 'mysql', ['bin/mysqladmin', 'bin/mysql']);
const mariadbBin = runtimeOf('SUITE_IT_MARIADBD_BIN', 'mariadbd', 'mariadb', [
  'scripts/mariadb-install-db',
  'bin/mariadb-admin',
  'bin/mariadb',
]);
const valkeyBin = runtimeOf('SUITE_IT_VALKEY_SERVER_BIN', 'valkey-server', 'redis', ['bin/valkey-cli']);

const cores: CoreHandle[] = [];
const dirs: string[] = [];
const pids: number[] = [];
afterEach(() => {
  for (const core of cores.splice(0)) core.close();
  // Whatever a failed case left running.
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Gone already.
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const temp = () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-native-it-')));
  dirs.push(dir);
  return dir;
};

/**
 * Installs `bin` (and the programs beside it that `siblings` names) as the managed runtime of the kind's newest line:
 * links in a version folder with its marker, as the installer would leave it. The folder's version is the manifest's,
 * whatever the binary's own is. Returns the instance's id.
 */
async function install(
  dataDir: string,
  kind: 'postgres' | 'mailpit',
  bin: string,
  siblings: string[],
): Promise<string> {
  const version = MANIFEST.filter((entry) => entry.kind === kind)
    .map((entry) => entry.version)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .at(-1)!;
  const dir = runtimeDir(dataDir, kind, version);
  const sub = kind === 'postgres' ? 'bin' : '';
  mkdirSync(path.join(dir, sub), { recursive: true });
  for (const name of [path.basename(bin), ...siblings])
    symlinkSync(path.join(path.dirname(bin), name), path.join(dir, sub, name));
  await writeMarker(dir, {
    sha256: '0'.repeat(64),
    size: 0,
    bin: path.join(sub, path.basename(bin)),
    installedAt: new Date().toISOString(),
  });
  return `${kind}-${lineOf(kind, version)}`;
}

/**
 * Installs the runtime whose main executable is `bin` (in `<root>/bin/`) as the kind's newest line: a version folder
 * linking each of the root's entries, with its marker. Returns the instance's id.
 */
async function installTree(
  dataDir: string,
  kind: 'mysql' | 'mariadb' | 'redis',
  bin: string,
): Promise<string> {
  const version = MANIFEST.filter((entry) => entry.kind === kind)
    .map((entry) => entry.version)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .at(-1)!;
  const root = path.dirname(path.dirname(bin));
  const dir = runtimeDir(dataDir, kind, version);
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(root)) symlinkSync(path.join(root, name), path.join(dir, name));
  await writeMarker(dir, {
    sha256: '0'.repeat(64),
    size: 0,
    bin: path.relative(root, bin),
    installedAt: new Date().toISOString(),
  });
  const id = `${kind}-${lineOf(kind, version)}`;
  // A short run folder under /tmp (folders.ts) is the instance's too: it goes with the case.
  const run = runFolder(nativeFolders(dataDir, id).run, process.platform, process.getuid?.() ?? 0);
  if (!run.startsWith(dataDir)) dirs.push(run);
  return id;
}

/** Runs one of the runtime's clients to its end: its exit code and what it printed. */
function runClient(bin: string, name: string, args: string[]): { status: number | null; output: string } {
  const result = spawnSync(path.join(path.dirname(bin), name), args, { encoding: 'utf8', timeout: 20_000 });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

const basePort = () => 30_000 + Math.floor(Math.random() * 300) * 100;

function boot(dataDir: string, stopOnQuit = true): { core: CoreHandle; client: CoreClient } {
  const core = startCore({
    parentPort: null,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: silentLogger,
    main: fakeMain().main,
    validateResults: true,
  });
  cores.push(core);
  const base = basePort();
  core.services.store.settings.set('sites.basePort', base);
  core.services.store.settings.set('sites.routerPort', base + 99);
  core.services.store.settings.set('sites.stopOnQuit', stopOnQuit);
  const [transport, server] = createMemoryPair();
  core.connect(server);
  const client = createCoreClient(transport, { windowId: 'w1', validateResults: true });
  // Confirms each box as a person would, typing what a typed one asks for.
  client.on('prompt.request', (request: PromptRequest) => {
    if (request.kind !== 'confirm') return;
    void client.prompts.respond({
      promptId: request.promptId,
      response: { kind: 'confirm', confirmed: true, typedText: request.typed?.expected },
    });
  });
  return { core, client };
}

/** Closes a core now, rather than after the case. */
function quit(core: CoreHandle): void {
  cores.splice(cores.indexOf(core), 1);
  core.close();
}

/** The pid the core's record has for `id`, kept so afterEach can end it if a case fails. */
function pidOf(core: CoreHandle, id: string): number {
  const pid = core.services.store.nativeServices.list().find((row) => row.id === id)?.pid;
  if (typeof pid !== 'number') throw new Error(`${id} has no pid`);
  pids.push(pid);
  return pid;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const answers = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
  });

/** Starts `id` and waits until it answers on its port: start itself answers while the instance is still starting. */
async function startRunning(client: CoreClient, id: string): Promise<NativeService> {
  let service = await client.sites.native.start({ id });
  await until(async () => (service = await listed(client, id)).state === 'running', 90_000);
  return service;
}

async function listed(client: CoreClient, id: string): Promise<NativeService> {
  const service = (await client.sites.native.list({})).find((entry) => entry.id === id);
  if (!service) throw new Error(`${id} isn't listed`);
  return service;
}

describe.skipIf(!posix || !hasPostgres)('native Postgres on real binaries', () => {
  it('starts on loopback with its own config and a 0700 data folder, logs, stops and removes its data', async () => {
    const dataDir = temp();
    const id = await install(dataDir, 'postgres', postgresBin!, ['initdb', 'pg_ctl']);
    const { core, client } = boot(dataDir);

    const started = await startRunning(client, id);
    expect(started).toMatchObject({ kind: 'postgres', state: 'running' });
    const port = started.port!;
    pidOf(core, id);
    expect(await answers(port)).toBe(true);

    const folders = nativeFolders(dataDir, id);
    expect(statSync(folders.data).mode & 0o777).toBe(0o700);
    const hba = readFileSync(path.join(folders.data, 'pg_hba.conf'), 'utf8');
    const hosts = hba.split('\n').filter((line) => line.startsWith('host'));
    expect(hosts.map((line) => line.split(/\s+/)[3])).toEqual(['127.0.0.1/32', '::1/128']);
    const { lines } = await client.sites.native.logs({ id: id, tail: 200 });
    expect(lines.some((line) => line.includes(`port ${port}`))).toBe(true);

    const stopped = await client.sites.native.stop({ id: id });
    expect(stopped.state).toBe('stopped');
    expect(await answers(port)).toBe(false);

    await client.sites.native.remove({ id: id, data: true, typed: id });
    expect(() => statSync(folders.dir)).toThrow();
  });

  it('stops with the core it started in, and the next core re-adopts one left running', async () => {
    const dataDir = temp();
    const id = await install(dataDir, 'postgres', postgresBin!, ['initdb', 'pg_ctl']);

    const first = boot(dataDir, true);
    await startRunning(first.client, id);
    const quitting = pidOf(first.core, id);
    quit(first.core);
    await until(() => !alive(quitting));

    const second = boot(dataDir, false);
    const kept = await startRunning(second.client, id);
    const pid = pidOf(second.core, id);
    quit(second.core);
    expect(alive(pid)).toBe(true);

    const third = boot(dataDir, true);
    const adopted = await listed(third.client, id);
    expect(adopted).toMatchObject({ state: 'running', port: kept.port });
    await third.client.sites.native.stop({ id: id });
    await until(() => !alive(pid));
  });
});

/** Sends one message to Mailpit's SMTP port, one command per reply. */
function sendMail(port: number): Promise<void> {
  const commands = [
    'EHLO localhost',
    'MAIL FROM:<shop@example.test>',
    'RCPT TO:<you@example.test>',
    'DATA',
    'Subject: Hello\r\n\r\nA test message.\r\n.',
    'QUIT',
  ];
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.setEncoding('utf8');
    socket.on('data', (reply: string) => {
      // A multi-line reply ends with a line whose code is followed by a space.
      if (!/^\d{3} /m.test(reply)) return;
      const next = commands.shift();
      if (next === undefined) socket.end();
      else socket.write(`${next}\r\n`);
    });
    socket.on('close', () => resolve());
    socket.on('error', reject);
  });
}

describe.skipIf(!posix || mailpitBin === null)('native Mailpit on a real binary', () => {
  it('starts SMTP and its UI on loopback, counts unread mail over loopback, and stops', async () => {
    const dataDir = temp();
    const id = await install(dataDir, 'mailpit', mailpitBin!, []);
    const { core, client } = boot(dataDir);

    const started = await startRunning(client, id);
    expect(started).toMatchObject({ state: 'running', unread: 0 });
    pidOf(core, id);
    expect(await answers(started.uiPort!)).toBe(true);

    await sendMail(started.port!);
    await until(async () => (await listed(client, id)).unread === 1);

    const stopped = await client.sites.native.stop({ id });
    expect(stopped).toMatchObject({ state: 'stopped', unread: null });
    expect(await answers(started.port!)).toBe(false);
  });
});

describe.each([
  { kind: 'mysql' as const, bin: mysqlBin, server: 'mysqld', cli: 'mysql' },
  { kind: 'mariadb' as const, bin: mariadbBin, server: 'mariadbd', cli: 'mariadb' },
])('native $kind on real binaries', ({ kind, bin, server, cli }) => {
  it.skipIf(!posix || bin === null)(
    'takes root over TCP with no password, has its socket in a short run folder, and stops by its admin client',
    async () => {
      const dataDir = temp();
      const id = await installTree(dataDir, kind, bin!);
      const { core, client } = boot(dataDir);

      const started = await startRunning(client, id);
      expect(started).toMatchObject({ kind, state: 'running' });
      pidOf(core, id);
      const port = started.port!;
      const sql = runClient(bin!, cli, [
        '--no-defaults',
        '--protocol=TCP',
        '-h',
        '127.0.0.1',
        '-P',
        String(port),
        '-u',
        'root',
        '-e',
        'SELECT 1',
      ]);
      expect(sql, sql.output).toMatchObject({ status: 0 });
      const run = runFolder(nativeFolders(dataDir, id).run, process.platform, process.getuid?.() ?? 0);
      expect(statSync(path.join(run, `${server}.sock`)).isSocket()).toBe(true);
      expect(statSync(nativeFolders(dataDir, id).data).mode & 0o777).toBe(0o700);

      const asked = Date.now();
      expect((await client.sites.native.stop({ id })).state).toBe('stopped');
      // Its admin client stopped it: the group is signalled only 10 s after a stop command that didn't.
      expect(Date.now() - asked).toBeLessThan(10_000);
      expect(await answers(port)).toBe(false);
      await client.sites.native.remove({ id, data: true, typed: id });
      expect(existsSync(nativeFolders(dataDir, id).dir)).toBe(false);
    },
  );
});

describe.skipIf(!posix || valkeyBin === null)('native Valkey on a real binary', () => {
  it('refuses CONFIG SET and ACL to the default user, and DEBUG, and stops by valkey-cli', async () => {
    const dataDir = temp();
    const id = await installTree(dataDir, 'redis', valkeyBin!);
    const { core, client } = boot(dataDir);

    const started = await startRunning(client, id);
    expect(started).toMatchObject({ kind: 'redis', state: 'running' });
    pidOf(core, id);
    const cli = (...args: string[]) =>
      runClient(valkeyBin!, 'valkey-cli', ['-h', '127.0.0.1', '-p', String(started.port), ...args]).output;
    expect(cli('PING')).toContain('PONG');
    // Review of #355: the default user can't CONFIG SET at all, nor grant itself that back.
    expect(cli('CONFIG', 'SET', 'bind', '0.0.0.0')).toMatch(/NOPERM/);
    expect(cli('CONFIG', 'SET', 'dir', '/tmp')).toMatch(/NOPERM/);
    expect(cli('ACL', 'SETUSER', 'default', '+config|set')).toMatch(/NOPERM/);
    expect(cli('CONFIG', 'GET', 'bind')).toContain('127.0.0.1');
    expect(cli('DEBUG', 'SLEEP', '0')).toMatch(/not allowed/i);
    expect(cli('MODULE', 'LIST')).toMatch(/not allowed/i);

    const asked = Date.now();
    expect((await client.sites.native.stop({ id })).state).toBe('stopped');
    expect(Date.now() - asked).toBeLessThan(10_000);
  });
});
