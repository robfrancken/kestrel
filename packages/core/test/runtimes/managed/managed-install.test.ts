import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { createEgressGate, memoryLedgerSink, type AllowRule, type EgressGate } from '@suite/egress';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { InstallError, installManaged, type InstallDeps } from '#core/runtimes/managed/install';
import { loadManifest, type ManifestEntry } from '#core/runtimes/managed/manifest';
import { runProbe, type ProbeRunner } from '#core/runtimes/managed/probe';
import { fixtureServer, sha256, tarGzOf, tempFolders, type FixtureServer, type TarEntry } from './fixtures';

// Installing a managed runtime end to end (sites Phase 3 plan §3.1.3), from a loopback server that serves archives
// built in the test: the bytes are checked against the manifest before anything is unpacked, the probe runs only after
// that, and only the manifest's hosts are reachable, through one-off egress rules that end with the install.

const POSIX = process.platform !== 'win32';
const folders = tempFolders();
let server: FixtureServer;

beforeEach(async () => {
  server = await fixtureServer();
});
afterEach(async () => {
  await server.close();
  folders.cleanup();
});

/** A PHP whose `bin/php` is a script that prints `printed` (or does what `script` says). */
const phpArchive = (script = 'echo 8.4.23'): TarEntry[] => [
  { name: 'php/', type: '5' },
  { name: 'php/bin/php', body: `#!/bin/sh\n${script}\n`, mode: 0o755 },
];

function entryFor(file: string, bytes: Buffer, patch: Partial<ManifestEntry> = {}): ManifestEntry {
  const [entry] = loadManifest(
    [
      {
        kind: 'php',
        version: '8.4.23',
        line: '8.4',
        os: 'darwin',
        arch: 'arm64',
        url: server.url(file),
        hosts: ['127.0.0.1'],
        size: bytes.length,
        sha256: sha256(bytes),
        archive: 'tar.gz',
        strip: 1,
        bin: 'bin/php',
        unpackedMax: 1_000_000,
        licence: 'PHP-3.01',
        upstream: { checksums: null, signature: null },
        ...patch,
      },
    ],
    { allowLoopback: true },
  );
  return entry as ManifestEntry;
}

interface Setup {
  deps: InstallDeps;
  dataDir: string;
  allowed: AllowRule[];
  revoked: number;
  steps: string[];
  controller: AbortController;
}

function setup(patch: Partial<InstallDeps> = {}): Setup {
  const dataDir = folders.make();
  const real: EgressGate = createEgressGate({ sink: memoryLedgerSink() });
  const state = { allowed: [] as AllowRule[], revoked: 0, steps: [] as string[] };
  const gate: EgressGate = {
    ...real,
    allow(rule) {
      state.allowed.push(rule);
      const handle = real.allow(rule);
      return {
        revoke() {
          state.revoked += 1;
          handle.revoke();
        },
      };
    },
  };
  const controller = new AbortController();
  const deps: InstallDeps = {
    gate,
    dataDir,
    installId: 'install-1',
    signal: controller.signal,
    platform: 'darwin',
    onProgress: (progress) => state.steps.push(progress.step),
    freeBytes: () => Promise.resolve(10_000_000_000),
    ...patch,
  };
  return {
    deps,
    dataDir,
    controller,
    get allowed() {
      return state.allowed;
    },
    get revoked() {
      return state.revoked;
    },
    get steps() {
      return state.steps;
    },
  };
}

async function problemOf(run: Promise<unknown>): Promise<string> {
  const error = await run.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(InstallError);
  return (error as InstallError).problem;
}

/** Nothing of the install is left: no download, no half-unpacked folder, no runtime. */
function leftNothing(dataDir: string): void {
  const partial = path.join(dataDir, 'runtimes', '.partial');
  expect(existsSync(partial) ? readdirSync(partial) : []).toEqual([]);
  expect(existsSync(path.join(dataDir, 'runtimes', 'php'))).toBe(false);
}

describe.skipIf(!POSIX)('installing a managed runtime', () => {
  it('downloads, verifies, unpacks, probes and lands the runtime, with its marker last', async () => {
    const bytes = tarGzOf(phpArchive());
    server.serve('php.tar.gz', bytes);
    const { deps, dataDir, steps } = setup();
    const installed = await installManaged(entryFor('php.tar.gz', bytes), deps);
    const folder = path.join(dataDir, 'runtimes', 'php', '8.4.23');
    expect(installed).toEqual({
      kind: 'php',
      version: '8.4.23',
      path: folder,
      bin: path.join(folder, 'bin/php'),
    });
    expect(JSON.parse(readFileSync(path.join(folder, '.installed'), 'utf8'))).toMatchObject({
      sha256: sha256(bytes),
      size: bytes.length,
      bin: 'bin/php',
    });
    expect([...new Set(steps)]).toEqual(['download', 'verify', 'extract', 'probe']);
    expect(readdirSync(path.join(dataDir, 'runtimes', '.partial'))).toEqual([]);
    // Bytes as stored, so the size and hash are of what the manifest pinned.
    expect(server.requests[0]?.['accept-encoding']).toBe('identity');
  });

  // cloudflared's Linux build is the bare executable: it lands under its name, checked and probed the same way.
  it('lands a bare executable under the name the manifest gives it', async () => {
    const bytes = Buffer.from('#!/bin/sh\necho "cloudflared version 2026.10.7 (built 2026-10-30)"\n');
    server.serve('cloudflared-linux-amd64', bytes);
    const { deps, dataDir } = setup({ platform: 'linux' });
    const installed = await installManaged(
      entryFor('cloudflared-linux-amd64', bytes, {
        kind: 'cloudflared',
        version: '2026.10.7',
        line: '2026',
        os: 'linux',
        arch: 'x64',
        archive: 'binary',
        strip: 0,
        bin: 'cloudflared',
        licence: 'Apache-2.0',
      }),
      deps,
    );
    const folder = path.join(dataDir, 'runtimes', 'cloudflared', '2026.10.7');
    expect(installed.bin).toBe(path.join(folder, 'cloudflared'));
    expect(readdirSync(folder).sort()).toEqual(['.installed', 'cloudflared']);
    expect(readdirSync(path.join(dataDir, 'runtimes', '.partial'))).toEqual([]);
  });

  it('lets two installs of one runtime run at once: one lands it, and both give it', async () => {
    const bytes = tarGzOf(phpArchive());
    server.serve('php.tar.gz', bytes);
    const { deps, dataDir } = setup();
    const entry = entryFor('php.tar.gz', bytes);

    const [first, second] = await Promise.all([installManaged(entry, deps), installManaged(entry, deps)]);

    expect(second).toEqual(first);
    expect(readdirSync(path.join(dataDir, 'runtimes', '.partial'))).toEqual([]);
  });

  it('revokes the rules it made when a later one can’t be made', async () => {
    const bytes = tarGzOf(phpArchive());
    server.serve('php.tar.gz', bytes);
    const state = setup();
    let calls = 0;
    const gate: EgressGate = {
      ...state.deps.gate,
      allow(rule) {
        calls += 1;
        if (calls === 2) throw new Error('No more rules');
        return state.deps.gate.allow(rule);
      },
    };
    const entry = entryFor('php.tar.gz', bytes, { hosts: ['127.0.0.1', 'localhost'] });

    await expect(installManaged(entry, { ...state.deps, gate })).rejects.toBeInstanceOf(InstallError);
    expect(state.allowed).toHaveLength(1);
    expect(state.revoked).toBe(1);
    expect(server.hits).toBe(0);
  });

  it('allows each manifest host for this install only, and ends the rules with it', async () => {
    const bytes = tarGzOf(phpArchive());
    server.serve('php.tar.gz', bytes);
    const setupState = setup();
    await installManaged(entryFor('php.tar.gz', bytes), setupState.deps);
    expect(setupState.allowed).toHaveLength(1);
    expect(setupState.allowed[0]).toMatchObject({
      host: '127.0.0.1',
      protocol: 'https',
      purpose: { applet: 'sites', reason: 'download', source: { kind: 'download', jobId: 'install-1' } },
    });
    expect(Date.parse(setupState.allowed[0]?.expiresAt ?? '')).toBeGreaterThan(Date.now());
    expect(setupState.revoked).toBe(1);
  });

  it('refuses bytes that differ from the manifest, and leaves nothing', async () => {
    const bytes = tarGzOf(phpArchive());
    const other = tarGzOf(phpArchive('echo 9'));
    server.serve('php.tar.gz', other);
    const { deps, dataDir } = setup();
    expect(await problemOf(installManaged(entryFor('php.tar.gz', bytes, { size: other.length }), deps))).toBe(
      'checksumMismatch',
    );
    leftNothing(dataDir);
  });

  it('stops reading a body longer than the manifest says, and one that’s short', async () => {
    const bytes = tarGzOf(phpArchive());
    server.serve('php.tar.gz', bytes);
    const longer = setup();
    expect(
      await problemOf(
        installManaged(entryFor('php.tar.gz', bytes, { size: bytes.length - 10 }), longer.deps),
      ),
    ).toBe('sizeMismatch');
    leftNothing(longer.dataDir);
    const shorter = setup();
    expect(
      await problemOf(
        installManaged(entryFor('php.tar.gz', bytes, { size: bytes.length + 10 }), shorter.deps),
      ),
    ).toBe('sizeMismatch');
    leftNothing(shorter.dataDir);
  });

  it('never follows a redirect to a host the manifest doesn’t name', async () => {
    const bytes = tarGzOf(phpArchive());
    server.redirect('php.tar.gz', 'https://evil.example/php.tar.gz');
    const { deps, dataDir } = setup();
    expect(await problemOf(installManaged(entryFor('php.tar.gz', bytes), deps))).toBe('network');
    leftNothing(dataDir);
  });

  it('gives up on a server that stalls', async () => {
    const bytes = tarGzOf(phpArchive());
    server.stall('php.tar.gz', bytes.subarray(0, 10));
    const { deps, dataDir } = setup({ idleMs: 100 });
    expect(await problemOf(installManaged(entryFor('php.tar.gz', bytes), deps))).toBe('network');
    leftNothing(dataDir);
  });

  it('refuses before downloading when the disk is too full', async () => {
    const bytes = tarGzOf(phpArchive());
    server.serve('php.tar.gz', bytes);
    const { deps } = setup({ freeBytes: () => Promise.resolve(bytes.length * 2) });
    expect(await problemOf(installManaged(entryFor('php.tar.gz', bytes), deps))).toBe('diskFull');
    expect(server.hits).toBe(0);
  });

  it('asks for room for the download and the most it may unpack to, twice that for a tar.xz', async () => {
    const bytes = tarGzOf(phpArchive());
    server.serve('php.tar.gz', bytes);
    const entry = entryFor('php.tar.gz', bytes, { unpackedMax: 1_000_000 });
    const xz = entryFor('php.tar.gz', bytes, { archive: 'tar.xz', os: 'linux', unpackedMax: 1_000_000 });
    const room = (free: number) => setup({ freeBytes: () => Promise.resolve(free) }).deps;

    expect(await problemOf(installManaged(entry, room(bytes.length + 999_999)))).toBe('diskFull');
    expect(await problemOf(installManaged(xz, room(bytes.length + 1_999_999)))).toBe('diskFull');
    expect(server.hits).toBe(0);
    await installManaged(entry, room(bytes.length + 1_000_000));
  });

  it('never runs a binary that a chain of links leads outside the runtime folder to', async () => {
    const { deps, dataDir } = setup();
    // Where the chain leads: <dataDir>/evilbin/php, which would pass the probe, and leaves a mark if it runs.
    const mark = path.join(dataDir, 'ran');
    mkdirSync(path.join(dataDir, 'evilbin'));
    writeFileSync(path.join(dataDir, 'evilbin', 'php'), `#!/bin/sh\ntouch '${mark}'\necho 8.4.23\n`, {
      mode: 0o755,
    });
    // d1/d2/l1 → ../.. is the unpacked folder; bin's three `..` through it climb to <dataDir>. As text, both stay inside.
    const bytes = tarGzOf([
      { name: 'php/', type: '5' },
      { name: 'php/d1/', type: '5' },
      { name: 'php/d1/d2/', type: '5' },
      { name: 'php/d1/d2/l1', type: '2', linkname: '../..' },
      { name: 'php/bin', type: '2', linkname: 'd1/d2/l1/../../../evilbin' },
    ]);
    server.serve('php.tar.gz', bytes);

    expect(await problemOf(installManaged(entryFor('php.tar.gz', bytes), deps))).toBe('unsafeArchive');
    expect(existsSync(mark)).toBe(false);
    leftNothing(dataDir);
  });

  it('runs nothing from an archive that would escape its folder', async () => {
    const bytes = tarGzOf([...phpArchive(), { name: 'php/../../evil', body: 'x' }]);
    server.serve('php.tar.gz', bytes);
    const { deps, dataDir } = setup();
    expect(await problemOf(installManaged(entryFor('php.tar.gz', bytes), deps))).toBe('unsafeArchive');
    leftNothing(dataDir);
  });

  it('refuses a probe that prints another version, dies of SIGILL, or misses a library', async () => {
    const cases: [string, string][] = [
      ['echo 8.3.0', 'probeFailed'],
      ['kill -ILL $$', 'cpuUnsupported'],
      [
        'echo "php: error while loading shared libraries: libaio.so.1: cannot open shared object file" >&2; exit 127',
        'missingLibrary',
      ],
    ];
    for (const [script, problem] of cases) {
      const bytes = tarGzOf(phpArchive(script));
      server.serve('php.tar.gz', bytes);
      const { deps, dataDir } = setup();
      const error = await installManaged(entryFor('php.tar.gz', bytes), deps).catch(
        (caught: unknown) => caught,
      );
      expect((error as InstallError).problem, script).toBe(problem);
      if (problem === 'missingLibrary') expect((error as InstallError).detail).toBe('libaio.so.1');
      leftNothing(dataDir);
    }
  });

  it('checks the Authenticode signer on Windows before the probe', async () => {
    const bytes = tarGzOf(phpArchive());
    server.serve('php.tar.gz', bytes);
    const asked: { file: string; env: NodeJS.ProcessEnv | undefined }[] = [];
    const signed =
      (status: string): ProbeRunner =>
      (file, args, options) => {
        asked.push({ file, env: options.env });
        if (file.endsWith('powershell.exe'))
          return Promise.resolve({
            code: 0,
            signal: null,
            stdout: `${status}|CN=Node.js, O=OpenJS Foundation, L=San Francisco, C=US\n`,
            stderr: '',
          });
        return runProbe(file, args, options);
      };
    const entry = entryFor('php.tar.gz', bytes, { os: 'win32', arch: 'x64', signer: 'OpenJS Foundation' });
    const good = setup({ platform: 'win32', run: signed('Valid') });
    await installManaged(entry, good.deps);
    const powershell = asked.find((call) => call.file.endsWith('powershell.exe'));
    // Windows' own PowerShell by its full path, never one found on PATH; checking the file the probe then runs.
    expect(powershell?.file).toMatch(/^[A-Z]:\\.*\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
    expect(powershell?.env?.['SIG_PATH']).toMatch(/[\\/]\.partial[\\/]install-1-[^\\/]+[\\/]bin[\\/]php$/);
    expect(asked.find((call) => !call.file.endsWith('powershell.exe'))?.file).toBe(
      powershell?.env?.['SIG_PATH'],
    );
    const bad = setup({ platform: 'win32', run: signed('NotSigned') });
    expect(await problemOf(installManaged(entry, bad.deps))).toBe('signatureInvalid');
    leftNothing(bad.dataDir);
  });

  it('leaves nothing when cancelled', async () => {
    const bytes = tarGzOf(phpArchive());
    server.stall('php.tar.gz', bytes.subarray(0, 10));
    const { deps, dataDir, controller } = setup();
    const run = installManaged(entryFor('php.tar.gz', bytes), deps);
    setTimeout(() => controller.abort(), 50);
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    leftNothing(dataDir);
  });
});
