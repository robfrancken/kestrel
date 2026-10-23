import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { deployMetaDir } from '#core/applets/deploy/runner/layout';
import { buildStageScript } from '#core/applets/deploy/runner/script';
import { parseStageOutcome, StageStreamParser } from '#core/applets/deploy/runner/stream';
import type { StageEvent, StageInput } from '#core/applets/deploy/runner/types';

// The stage library (stage.sh) run here with this machine's bash, on the `script` strategy, which needs only bash and
// coreutils that macOS has too: locks, steps, the mask, the status file, history, cancel and the watchdog. The
// `releases` strategy (git, GNU mv -T, tail --pid, curl) runs against the Docker test environment in
// deploy-runner.integration.test.ts. Only the stages of several Servers run it here, with git and no health check.

const root = mkdtempSync(join(tmpdir(), 'deploy-stage-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const MARKER = 'abcdefabcdefabcdefabcdefabcdef12';
let count = 0;

function stage(steps: string[], extra: Partial<StageInput> = {}): { path: string; text: string } {
  count += 1;
  const path = join(root, `app${count}`);
  // A script-strategy path is the app's git checkout, so its .env sits at the top (review of #151), and its .git holds
  // the metadata folder.
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-q', '--', path]);
  writeFileSync(join(path, '.env'), 'APP_KEY=base64:supersecretvalue\nDB_PASSWORD=hunter22\n');
  const { text } = buildStageScript({
    stage: 'script',
    deployId: `d${count}`,
    marker: MARKER,
    path,
    strategy: 'script',
    recipe: {
      repository: '/srv/git/app.git',
      php: null,
      keepReleases: 5,
      shared: [],
      build: [],
      migrate: null,
      beforeSwitch: [],
      afterSwitch: [],
      healthCheck: null,
      timeoutMinutes: 5,
      steps,
    },
    environmentKey: 'staging',
    branch: 'main',
    ref: 'main',
    releaseId: null,
    sha: null,
    by: 'Ada "the first" Lovelace',
    startedAt: '2026-10-20T10:42:12.000Z',
    migrationCount: 0,
    ...extra,
  });
  return { path, text };
}

interface Ran {
  events: StageEvent[];
  code: number | null;
  meta: string;
}

function run(
  path: string,
  text: string,
  onEvent?: (event: StageEvent, pid: number) => void,
  strategy: StageInput['strategy'] = 'script',
): Promise<Ran> {
  const file = join(root, `stage-${Math.random().toString(36).slice(2)}.sh`);
  writeFileSync(file, text);
  return new Promise((resolve) => {
    const child = spawn('bash', [file], {
      cwd: path,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PATH: `${shims()}${process.env['PATH'] ?? ''}` },
    });
    const parser = new StageStreamParser(MARKER);
    const events: StageEvent[] = [];
    const take = (list: StageEvent[]) => {
      for (const event of list) {
        events.push(event);
        onEvent?.(event, child.pid ?? 0);
      }
    };
    child.stdout.on('data', (chunk: Buffer) => take(parser.push(chunk)));
    child.stderr.on('data', (chunk: Buffer) => take(parser.push(chunk)));
    child.on('close', (code) => {
      take(parser.end());
      resolve({ events, code, meta: deployMetaDir(path, strategy) });
    });
  });
}

let shimDir: string | null = null;

/**
 * A folder to put first on PATH, or '' with GNU mv. BSD mv (macOS) has no -T; its -h is the same here: deploy_switch_to
 * renames the new link over `current` instead of moving it into the release `current` points to.
 */
function shims(): string {
  if (spawnSync('mv', ['--version']).status === 0) return '';
  if (shimDir === null) {
    shimDir = join(root, 'bin');
    mkdirSync(shimDir);
    writeFileSync(
      join(shimDir, 'mv'),
      '#!/bin/bash\nargs=()\nfor a in "$@"; do if [ "$a" = -fT ]; then args+=(-fh); else args+=("$a"); fi; done\n' +
        'exec /bin/mv "${args[@]}"\n',
      { mode: 0o755 },
    );
  }
  return `${shimDir}:`;
}

const steps = (events: StageEvent[]) =>
  events.flatMap((event) => (event.type === 'step' ? [`${event.id}:${event.state}`] : []));
const output = (events: StageEvent[]) =>
  events.flatMap((event) => (event.type === 'output' ? [event.text] : [])).join('');
const outcome = (events: StageEvent[]) => {
  const last = events.at(-1);
  return last?.type === 'stage' ? last.outcome : null;
};
const history = (meta: string) =>
  readFileSync(join(meta, 'history.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe.runIf(process.platform !== 'win32')('the stage library', () => {
  it('runs each line as data in its own step, masks secrets, and records the run', async () => {
    const hostile = "'; echo injected #";
    const { path, text } = stage(['echo "key is $(grep APP_KEY .env | cut -d= -f2-) in $PWD"', hostile]);
    const ran = await run(path, text);
    // The line is one step's text: bash reads it as an unterminated quote, so the step fails and nothing runs.
    expect(steps(ran.events)).toEqual([
      'lock:running',
      'lock:ok',
      'steps:1:running',
      'steps:1:ok',
      'steps:2:running',
      'steps:2:failed',
    ]);
    const out = output(ran.events);
    expect(out).toContain(`key is **** in ${path}`);
    expect(out).not.toContain('supersecretvalue');
    expect(out).not.toContain('injected');
    expect(outcome(ran.events)?.result).toBe('failed');
    expect(outcome(ran.events)?.failedStep).toBe('steps:2');
  });

  it('succeeds, unlocks and appends one history line', async () => {
    const { path, text } = stage([
      'echo one',
      'echo "release=[$DEPLOY_RELEASE] env=$DEPLOY_ENVIRONMENT id=$DEPLOY_ID"',
    ]);
    const ran = await run(path, text);
    expect(ran.code).toBe(0);
    expect(steps(ran.events)).toEqual([
      'lock:running',
      'lock:ok',
      'steps:1:running',
      'steps:1:ok',
      'steps:2:running',
      'steps:2:ok',
      'unlock:running',
      'unlock:ok',
    ]);
    expect(output(ran.events)).toContain(`release=[] env=staging id=d${count}`);
    expect(outcome(ran.events)).toEqual({
      result: 'ok',
      failedStep: null,
      exitCode: null,
      revertedTo: null,
      live: false,
    });
    expect(existsSync(join(ran.meta, 'lock'))).toBe(false);
    const status = parseStageOutcome(
      JSON.parse(readFileSync(join(ran.meta, 'runs', `d${count}`, 'script.status'), 'utf8')),
    );
    expect(status?.result).toBe('ok');
    expect(history(ran.meta)).toEqual([
      expect.objectContaining({
        deployId: `d${count}`,
        kind: 'deploy',
        branch: 'main',
        by: 'Ada "the first" Lovelace',
        releaseId: null,
        sha: null,
        outcome: 'succeeded',
      }),
    ]);
  });

  it('keeps the lock, the run and the history in the checkout’s .git, out of its working tree', async () => {
    const { path, text } = stage(['echo one']);
    const ran = await run(path, text);
    expect(ran.code).toBe(0);
    expect(ran.meta.startsWith(join(path, '.git', '.'))).toBe(true);
    expect(existsSync(join(ran.meta, 'runs', `d${count}`, 'script.status'))).toBe(true);
    expect(history(ran.meta)).toHaveLength(1);
    // Nothing is added beside the app's own files, and git sees only the app's untracked .env.
    expect(readdirSync(path).sort()).toEqual(['.env', '.git']);
    const status = execFileSync('git', ['status', '--porcelain', '--ignored', '--untracked-files=all'], {
      cwd: path,
      encoding: 'utf8',
    });
    expect(status).toBe('?? .env\n');
  });

  it('names a failed step and its exit code, and releases the lock', async () => {
    const { path, text } = stage(['echo fine', 'echo broken >&2; exit 3', 'echo never']);
    const ran = await run(path, text);
    expect(ran.code).toBe(3);
    expect(outcome(ran.events)).toMatchObject({ result: 'failed', failedStep: 'steps:2', exitCode: 3 });
    expect(output(ran.events)).toContain('broken');
    expect(output(ran.events)).not.toContain('never');
    expect(existsSync(join(ran.meta, 'lock'))).toBe(false);
    expect(history(ran.meta)[0]?.['outcome']).toBe('failed');
  });

  it('stops at a lock another deploy holds, and leaves it alone', async () => {
    const { path, text } = stage(['echo never']);
    const meta = deployMetaDir(path, 'script');
    mkdirSync(join(meta, 'lock'), { recursive: true });
    const owner =
      '{"deployId":"other","by":"Bo","state":"activating","pid":1,"since":"2026-10-20T10:00:00.000Z","releaseId":null}\n';
    writeFileSync(join(meta, 'lock', 'owner.json'), owner);
    const ran = await run(path, text);
    expect(ran.code).toBe(75);
    expect(outcome(ran.events)).toMatchObject({ result: 'locked', failedStep: 'lock', exitCode: 75 });
    expect(readFileSync(join(meta, 'lock', 'owner.json'), 'utf8')).toBe(owner);
    expect(existsSync(join(meta, 'history.jsonl'))).toBe(false);
  });

  it('stops at the other strategy’s lock on the same path, leaves it alone and frees its own', async () => {
    const owner =
      '{"deployId":"other","by":"Bo","state":"activating","pid":1,"since":"2026-10-20T10:00:00.000Z","releaseId":null}\n';
    // A script deploy and a releases deploy (or a script deploy from before #173) at the same path.
    const { path, text } = stage(['echo never']);
    const releasesLock = join(deployMetaDir(path, 'releases'), 'lock');
    mkdirSync(releasesLock, { recursive: true });
    writeFileSync(join(releasesLock, 'owner.json'), owner);
    const ran = await run(path, text);
    expect(ran.code).toBe(75);
    expect(outcome(ran.events)).toMatchObject({ result: 'locked', failedStep: 'lock', exitCode: 75 });
    expect(output(ran.events)).toContain(releasesLock);
    expect(output(ran.events)).not.toContain('never');
    expect(readFileSync(join(releasesLock, 'owner.json'), 'utf8')).toBe(owner);
    expect(existsSync(join(ran.meta, 'lock'))).toBe(false);
    expect(existsSync(join(ran.meta, 'history.jsonl'))).toBe(false);

    // The other way round: a releases deploy while the script strategy's lock is held, with no owner yet.
    const prepare = stage([], { stage: 'prepare', strategy: 'releases' });
    const scriptLock = join(deployMetaDir(prepare.path, 'script'), 'lock');
    mkdirSync(scriptLock, { recursive: true });
    const refused = await run(prepare.path, prepare.text);
    expect(refused.code).toBe(75);
    expect(outcome(refused.events)).toMatchObject({ result: 'locked', failedStep: 'lock' });
    expect(steps(refused.events)).not.toContain('fetch:running');
    expect(readdirSync(scriptLock)).toEqual([]);
    expect(existsSync(join(deployMetaDir(prepare.path, 'releases'), 'lock'))).toBe(false);
  });

  it('ends cancelled on TERM, with the running step cancelled and the lock released', async () => {
    const { path, text } = stage(['echo started', 'sleep 30', 'echo never']);
    const ran = await run(path, text, (event, pid) => {
      if (event.type === 'step' && event.id === 'steps:2' && event.state === 'running')
        setTimeout(() => process.kill(-pid, 'SIGTERM'), 200);
    });
    expect(outcome(ran.events)).toMatchObject({ result: 'cancelled', failedStep: null });
    expect(steps(ran.events)).toContain('steps:2:cancelled');
    expect(existsSync(join(ran.meta, 'lock'))).toBe(false);
    expect(history(ran.meta)[0]?.['outcome']).toBe('cancelled');
  }, 20_000);

  it('ends `timeout` when the watchdog fires', async () => {
    const built = stage(['sleep 30']);
    // The builder allows 1–240 minutes; zero makes the watchdog fire at once.
    const text = built.text.replace('DEPLOY_TIMEOUT_MINUTES=5', 'DEPLOY_TIMEOUT_MINUTES=0');
    const ran = await run(built.path, text);
    expect(outcome(ran.events)?.result).toBe('timeout');
    expect(history(ran.meta)[0]?.['outcome']).toBe('failed');
  }, 20_000);
});

describe.runIf(process.platform !== 'win32')(
  'the stages of several Servers (deploy Phase 2 plan §3.7)',
  () => {
    const released = (events: StageEvent[]) => {
      const event = events.find((each) => each.type === 'release');
      if (event?.type !== 'release') throw new Error('prepare reported no release');
      return { releaseId: event.releaseId, sha: event.sha };
    };

    /** A repository with one commit, which each Server's prepare fetches by its path. */
    function repository(): string {
      const repo = join(root, `repo${(count += 1)}`);
      mkdirSync(repo);
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], {
          cwd: repo,
        });
      git('init', '-q', '-b', 'main');
      writeFileSync(join(repo, 'index.php'), '<?php echo "shop";\n');
      git('add', 'index.php');
      git('commit', '-q', '--no-gpg-sign', '-m', 'First');
      return repo;
    }

    /** One Server's stage on the releases strategy; `extra` sets the stage and its release, `recipe` changes lines. */
    function server(
      path: string,
      repo: string,
      extra: Partial<StageInput>,
      recipe: Partial<StageInput['recipe']> = {},
    ): string {
      mkdirSync(path, { recursive: true });
      return buildStageScript({
        stage: 'prepare',
        deployId: 'd-fleet',
        marker: MARKER,
        path,
        strategy: 'releases',
        recipe: {
          repository: repo,
          php: null,
          keepReleases: 5,
          shared: [],
          build: [],
          migrate: { run: 'echo "migrating $DEPLOY_COMMIT"', preview: 'none' },
          beforeSwitch: ['echo "before in $PWD"'],
          afterSwitch: ['echo after'],
          healthCheck: null,
          timeoutMinutes: 5,
          steps: [],
          ...recipe,
        },
        environmentKey: 'production',
        branch: 'main',
        ref: 'main',
        releaseId: null,
        sha: null,
        by: 'Ada',
        startedAt: '2026-10-23T10:00:00.000Z',
        migrationCount: 0,
        migrate: true,
        ...extra,
      }).text;
    }

    const onServer = (path: string, text: string) => run(path, text, undefined, 'releases');
    const owner = (meta: string) =>
      JSON.parse(readFileSync(join(meta, 'lock', 'owner.json'), 'utf8')) as Record<string, unknown>;

    /** Prepare then preswitch on one Server: the state the barrier waits in. */
    async function prepared(
      path: string,
      repo: string,
      extra: Partial<StageInput> = {},
      recipe: Partial<StageInput['recipe']> = {},
    ) {
      const prepare = await onServer(path, server(path, repo, extra, recipe));
      expect(outcome(prepare.events)?.result).toBe('ok');
      const at = { ...released(prepare.events), ...extra };
      const ran = await onServer(path, server(path, repo, { ...at, stage: 'preswitch' }, recipe));
      return { ran, at, meta: ran.meta };
    }

    it('runs preswitch on every Server, keeps each lock `activating` until switch, then switches', async () => {
      const repo = repository();
      const fleet = [
        { path: join(root, `fleet${count}`, 'web-1'), migrate: true },
        { path: join(root, `fleet${count}`, 'web-2'), migrate: false },
      ];
      const legs = [];
      for (const { path, migrate } of fleet) {
        const leg = await prepared(path, repo, { migrate });
        expect(outcome(leg.ran.events)).toMatchObject({ result: 'ok', live: false });
        expect(steps(leg.ran.events)).toEqual([
          ...(migrate ? ['migrate:running', 'migrate:ok'] : []),
          'beforeSwitch:1:running',
          'beforeSwitch:1:ok',
        ]);
        expect(output(leg.ran.events)).toContain(`before in ${path}/releases/${leg.at.releaseId}`);
        // Waiting at the barrier: still this deploy's lock, nothing live, and the run not over.
        expect(owner(leg.meta)).toMatchObject({ deployId: 'd-fleet', state: 'activating' });
        expect(existsSync(join(path, 'current'))).toBe(false);
        expect(existsSync(join(leg.meta, 'history.jsonl'))).toBe(false);
        legs.push({ path, ...leg });
      }
      expect(output(legs[0]?.ran.events ?? [])).toContain(`migrating ${legs[0]?.at.sha}`);

      for (const { path, at, meta } of legs) {
        const ran = await onServer(path, server(path, repo, { ...at, stage: 'switch', migrationCount: 1 }));
        expect(outcome(ran.events)).toMatchObject({ result: 'ok', live: true });
        expect(steps(ran.events)).toEqual([
          'switch:running',
          'switch:ok',
          'afterSwitch:1:running',
          'afterSwitch:1:ok',
          'prune:running',
          'prune:ok',
          'unlock:running',
          'unlock:ok',
        ]);
        expect(readlinkSync(join(path, 'current'))).toBe(`releases/${at.releaseId}`);
        expect(existsSync(join(meta, 'lock'))).toBe(false);
        const release = JSON.parse(
          readFileSync(join(meta, 'releases', `${at.releaseId}.json`), 'utf8'),
        ) as Record<string, unknown>;
        // Only the migrate Server's release records the migrations.
        expect(release).toMatchObject({
          sha: at.sha,
          deployId: 'd-fleet',
          migrationsRan: at.migrate ? 1 : 0,
        });
        expect(release['activatedAt']).toBeTypeOf('string');
        expect(history(meta)).toEqual([
          expect.objectContaining({
            deployId: 'd-fleet',
            releaseId: at.releaseId,
            sha: at.sha,
            outcome: 'succeeded',
          }),
        ]);
      }
    }, 30_000);

    it('frees the lock and ends the run when preswitch fails, with nothing switched', async () => {
      const repo = repository();
      const path = join(root, `fleet${count}`, 'web-1');
      const { ran, at } = await prepared(path, repo, {}, { beforeSwitch: ['exit 4'] });
      expect(outcome(ran.events)).toMatchObject({
        result: 'failed',
        failedStep: 'beforeSwitch:1',
        exitCode: 4,
      });
      expect(existsSync(join(ran.meta, 'lock'))).toBe(false);
      expect(existsSync(join(path, 'current'))).toBe(false);
      expect(history(ran.meta)).toEqual([
        expect.objectContaining({ releaseId: at.releaseId, sha: at.sha, outcome: 'failed' }),
      ]);
    }, 20_000);

    it('switches nothing once the lock is no longer this deploy’s (broken at the barrier)', async () => {
      const repo = repository();
      const path = join(root, `fleet${count}`, 'web-1');
      const { at, meta } = await prepared(path, repo);
      const other =
        '{"deployId":"other","by":"Bo","state":"preparing","pid":1,"since":"2026-10-23T10:05:00.000Z","releaseId":null}\n';
      writeFileSync(join(meta, 'lock', 'owner.json'), other);
      const ran = await onServer(path, server(path, repo, { ...at, stage: 'switch' }));
      expect(outcome(ran.events)).toMatchObject({ result: 'locked', live: false });
      expect(existsSync(join(path, 'current'))).toBe(false);
      expect(readFileSync(join(meta, 'lock', 'owner.json'), 'utf8')).toBe(other);
    }, 20_000);

    it('switches only after this deploy’s own preswitch ended ok, leaving the prepared lock alone (review of #279)', async () => {
      const repo = repository();
      const path = join(root, `fleet${count}`, 'web-1');
      const prepare = await onServer(path, server(path, repo, {}));
      const at = released(prepare.events);
      const meta = deployMetaDir(path, 'releases');
      const ran = await onServer(path, server(path, repo, { ...at, stage: 'switch' }));
      expect(outcome(ran.events)).toMatchObject({ result: 'failed', live: false });
      expect(output(ran.events)).toContain('preswitch did not end on this server');
      expect(existsSync(join(path, 'current'))).toBe(false);
      expect(owner(meta)).toMatchObject({ deployId: 'd-fleet', state: 'prepared' });
    }, 20_000);

    it('refuses to switch again to the release a hard-killed switch left live (review of #279)', async () => {
      const repo = repository();
      const path = join(root, `fleet${count}`, 'web-1');
      // A first deploy makes a release live, then a second goes through its preswitch.
      const first = await prepared(path, repo);
      await onServer(path, server(path, repo, { ...first.at, stage: 'switch' }));
      writeFileSync(join(repo, 'index.php'), '<?php echo "shop 2";\n');
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Ada',
          '-c',
          'user.email=ada@example.com',
          'commit',
          '-q',
          '-a',
          '--no-gpg-sign',
          '-m',
          'Second',
        ],
        { cwd: repo },
      );
      const { at, meta } = await prepared(path, repo, { deployId: 'd-fleet2' });
      // The switch stage died right after moving `current`, before anything recorded it.
      symlinkSync(`releases/${at.releaseId}`, join(path, '.current.tmp'));
      renameSync(join(path, '.current.tmp'), join(path, 'current'));
      const ran = await onServer(path, server(path, repo, { ...at, deployId: 'd-fleet2', stage: 'switch' }));
      expect(outcome(ran.events)).toMatchObject({ result: 'failed' });
      expect(output(ran.events)).toContain(`Release ${at.releaseId} is already live.`);
      expect(existsSync(join(path, 'releases', first.at.releaseId ?? ''))).toBe(true);
      expect(readlinkSync(join(path, 'current'))).toBe(`releases/${at.releaseId}`);
      expect(existsSync(join(meta, 'lock'))).toBe(false);
    }, 30_000);
  },
);
