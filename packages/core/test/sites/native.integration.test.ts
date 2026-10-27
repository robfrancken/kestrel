import {
  accessSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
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
import { silentLogger, startCore, type CoreHandle } from '#core/index';
import { MANIFEST, runtimeDir, writeMarker } from '#core/runtimes/managed';
import { fakeMain } from '../runtime/fakes';

// Phase 3 plan §3.3 and §4.1 (WP 13.17a, SITES-17), on a real core with real Postgres and Mailpit binaries: an
// instance starts on 127.0.0.1 only, from {brand}'s own argv and config, with its data folder 0700; it stops, quits
// with the core (only what this core started), is re-adopted by the next core, and removes its data once its id is
// typed. Mailpit's unread count is read over loopback. Needs the binaries, from SUITE_IT_POSTGRES_BIN (initdb and
// pg_ctl beside it) and SUITE_IT_MAILPIT_BIN or the PATH; without them the suite skips. POSIX only (signals, modes).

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

    const started = await client.sites.native.start({ id: id });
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
    await first.client.sites.native.start({ id: id });
    const quitting = pidOf(first.core, id);
    quit(first.core);
    await until(() => !alive(quitting));

    const second = boot(dataDir, false);
    const kept = await second.client.sites.native.start({ id: id });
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

    const started = await client.sites.native.start({ id });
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
