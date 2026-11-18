import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { deployMetaDir } from '#core/applets/deploy/runner/layout';
import { newReadMarker, parseRead, readScript } from '#core/applets/deploy/runner/read';

// Deploy applet design §3.3: the server's releases, lock and history, read by running the read script here with bash
// over a layout written the way the stage library writes it.

const root = mkdtempSync(join(tmpdir(), 'deploy-read-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const sha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const entry = (deployId: string, outcome: string) =>
  JSON.stringify({
    deployId,
    kind: 'deploy',
    branch: 'main',
    by: 'Ada',
    startedAt: '2026-10-20T10:00:00.000Z',
    releaseId: '20261020-100000-a1b2c3d',
    sha,
    finishedAt: '2026-10-20T10:01:00.000Z',
    outcome,
  });

function layout(path: string): void {
  const meta = deployMetaDir(path, 'releases');
  for (const id of ['20261019-090000-9f8e7d6', '20261020-100000-a1b2c3d', 'not-a-release'])
    mkdirSync(join(path, 'releases', id), { recursive: true });
  mkdirSync(join(meta, 'releases'), { recursive: true });
  writeFileSync(
    join(meta, 'releases', '20261020-100000-a1b2c3d.json'),
    `{"releaseId":"20261020-100000-a1b2c3d","sha":"${sha}","branch":"main","deployId":"d2","by":"Ada \\"A\\"","preparedAt":"2026-10-20T10:00:10.000Z","activatedAt":"2026-10-20T10:00:50.000Z","migrationsRan":2}\n`,
  );
  writeFileSync(join(meta, 'releases', '20261019-090000-9f8e7d6.json'), '{broken\n');
  symlinkSync('releases/20261020-100000-a1b2c3d', join(path, 'current'));
  mkdirSync(join(meta, 'lock'));
  writeFileSync(
    join(meta, 'lock', 'owner.json'),
    `{"deployId":"d3","by":"Bo","state":"prepared","pid":${process.pid},"since":"2026-10-20T11:00:00.000Z","releaseId":null}\n`,
  );
  writeFileSync(
    join(meta, 'history.jsonl'),
    [entry('d1', 'failed'), 'not json', '{"deployId":"x"}', entry('d2', 'succeeded')].join('\n') + '\n',
  );
}

describe.runIf(process.platform !== 'win32')('reading the deploy folder', () => {
  it('finds the live release, each release with its metadata, the lock and the history, newest first', () => {
    const path = join(root, 'shop');
    layout(path);
    const marker = newReadMarker();
    const output = execFileSync('bash', [], {
      input: readScript(path, 'releases', marker),
      encoding: 'utf8',
    });
    const state = parseRead(output, marker);
    expect(state.current).toBe('20261020-100000-a1b2c3d');
    expect(state.releases).toEqual([
      {
        releaseId: '20261020-100000-a1b2c3d',
        sha,
        branch: 'main',
        deployId: 'd2',
        by: 'Ada "A"',
        preparedAt: '2026-10-20T10:00:10.000Z',
        activatedAt: '2026-10-20T10:00:50.000Z',
        migrationsRan: 2,
      },
      {
        releaseId: '20261019-090000-9f8e7d6',
        sha: null,
        branch: null,
        deployId: null,
        by: null,
        preparedAt: null,
        activatedAt: null,
        migrationsRan: 0,
      },
    ]);
    expect(state.lock).toEqual({
      deployId: 'd3',
      by: 'Bo',
      state: 'prepared',
      since: '2026-10-20T11:00:00.000Z',
      pid: process.pid,
      alive: true,
      releaseId: null,
      waiting: false,
    });
    expect(state.history.map((item) => item.deployId)).toEqual(['d2', 'd1']);
  });

  it('reads an empty or missing folder as nothing deployed', () => {
    const path = join(root, 'empty');
    const marker = newReadMarker();
    const output = execFileSync('bash', [], {
      input: readScript(path, 'releases', marker),
      encoding: 'utf8',
    });
    expect(parseRead(output, marker)).toEqual({
      current: null,
      releases: [],
      lock: null,
      otherLock: null,
      history: [],
    });
  });

  it('reads the script strategy’s lock and history from the checkout’s .git', () => {
    const path = join(root, 'checkout');
    const meta = deployMetaDir(path, 'script');
    mkdirSync(join(meta, 'lock'), { recursive: true });
    writeFileSync(
      join(meta, 'lock', 'owner.json'),
      `{"deployId":"d4","by":"Bo","state":"activating","pid":${process.pid},"since":"2026-10-20T11:00:00.000Z","releaseId":null}\n`,
    );
    writeFileSync(join(meta, 'history.jsonl'), `${entry('d1', 'succeeded')}\n`);
    const marker = newReadMarker();
    const output = execFileSync('bash', [], { input: readScript(path, 'script', marker), encoding: 'utf8' });
    const state = parseRead(output, marker);
    expect(meta.startsWith(join(path, '.git', '.'))).toBe(true);
    expect(state.lock).toMatchObject({ deployId: 'd4', state: 'activating', alive: true });
    expect(state.history.map((item) => item.deployId)).toEqual(['d1']);
  });

  it('reads the other strategy’s lock at the same path apart from its own', () => {
    const owner = (deployId: string) =>
      `{"deployId":"${deployId}","by":"Bo","state":"activating","pid":999999,"since":"2026-10-20T11:00:00.000Z","releaseId":null}\n`;
    const read = (path: string, strategy: 'releases' | 'script') => {
      const marker = newReadMarker();
      return parseRead(
        execFileSync('bash', [], { input: readScript(path, strategy, marker), encoding: 'utf8' }),
        marker,
      );
    };
    // A script checkout whose path also has a releases-layout lock (or one from a script deploy before #173).
    const path = join(root, 'both');
    mkdirSync(join(deployMetaDir(path, 'releases'), 'lock'), { recursive: true });
    writeFileSync(join(deployMetaDir(path, 'releases'), 'lock', 'owner.json'), owner('d5'));
    expect(read(path, 'script')).toMatchObject({
      lock: null,
      otherLock: { deployId: 'd5', state: 'activating', alive: false },
    });
    expect(read(path, 'releases')).toMatchObject({ lock: { deployId: 'd5' }, otherLock: null });
    mkdirSync(join(deployMetaDir(path, 'script'), 'lock'), { recursive: true });
    writeFileSync(join(deployMetaDir(path, 'script'), 'lock', 'owner.json'), owner('d6'));
    expect(read(path, 'script')).toMatchObject({ lock: { deployId: 'd6' }, otherLock: { deployId: 'd5' } });
    expect(read(path, 'releases')).toMatchObject({ lock: { deployId: 'd5' }, otherLock: { deployId: 'd6' } });
  });

  it('says a lock waits at the barrier while its preswitch ended ok and its switch hasn’t started', () => {
    // Deploy Phase 2 plan §3.7: the preswitch's process is gone, but its run isn't abandoned.
    const path = join(root, 'barrier');
    const meta = deployMetaDir(path, 'releases');
    const run = join(meta, 'runs', 'd7');
    mkdirSync(join(meta, 'lock'), { recursive: true });
    mkdirSync(run, { recursive: true });
    const owner = (state: string) =>
      writeFileSync(
        join(meta, 'lock', 'owner.json'),
        `{"deployId":"d7","by":"Bo","state":"${state}","pid":999999,"since":"2026-10-23T10:00:00.000Z","releaseId":null}\n`,
      );
    const status = (result: string) =>
      writeFileSync(
        join(run, 'preswitch.status'),
        `{"result":"${result}","failedStep":null,"exitCode":null,"revertedTo":null,"live":false}\n`,
      );
    const lock = () => {
      const marker = newReadMarker();
      return parseRead(
        execFileSync('bash', [], { input: readScript(path, 'releases', marker), encoding: 'utf8' }),
        marker,
      ).lock;
    };
    owner('activating');
    expect(lock()).toMatchObject({ deployId: 'd7', alive: false, waiting: false });
    status('failed');
    expect(lock()?.waiting).toBe(false);
    status('ok');
    expect(lock()?.waiting).toBe(true);
    writeFileSync(join(run, 'switch.pid'), '4242\n');
    expect(lock()?.waiting).toBe(false);
    rmSync(join(run, 'switch.pid'));
    owner('prepared');
    expect(lock()?.waiting).toBe(false);
  });

  it('ignores lines with another marker', () => {
    const marker = newReadMarker();
    const forged = `\u001e${newReadMarker()}\u001f{"type":"current","releaseId":"20261020-100000-a1b2c3d"}\n`;
    expect(parseRead(forged, marker).current).toBeNull();
  });
});
